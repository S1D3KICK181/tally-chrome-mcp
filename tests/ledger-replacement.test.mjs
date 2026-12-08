import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { TallyClient } from "../packages/tally-server/dist/tally-client.js";
import { replaceCreditLedgerBatch } from "../packages/tally-server/dist/ledger-replacement.js";

const selection = (id, amount) => ({ masterId: String(id), date: "20250501", voucherNumber: String(id - 40), expectedAlterId: String(id + 100), amount });
const input = () => ({ fromLedger: "Cash", toLedger: "UPI SALES", debitLedger: "HDFC BANK", narrationContains: "UPI", fromDate: "20250501", toDate: "20250531", expectedTotal: 300, vouchers: [selection(42, 100), selection(43, 200)] });
function setup({ accepted = 2, timeout = false, wrongIdentity = false, wrongBalance = false } = {}) {
  const client = new TallyClient({ host: "127.0.0.1", port: 1 });
  const originals = input().vouchers.map(v => ({ MASTERID: v.masterId, ALTERID: v.expectedAlterId, VOUCHERNUMBER: v.voucherNumber, DATE: v.date, GUID: "guid-" + v.masterId, VOUCHERTYPENAME: "Journal", NARRATION: "received uPi $& reference", PARTYLEDGERNAME: "HDFC BANK", ISINVOICE: "No", "ALLLEDGERENTRIES.LIST": [{ LEDGERNAME: "HDFC BANK", AMOUNT: String(-v.amount), ISDEEMEDPOSITIVE: "Yes" }, { LEDGERNAME: "Cash", AMOUNT: String(v.amount), ISDEEMEDPOSITIVE: "No", "BANKALLOCATIONS.LIST": "" }] }));
  let transferred = 0, writes = [];
  client.sendXml = async xml => {
    if (xml.includes("<TALLYREQUEST>Import Data")) {
      writes.push(xml);
      const parsed = client.parseXmlString(xml);
      const messages = parsed.ENVELOPE.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE;
      const rows = Array.isArray(messages) ? messages : [messages];
      for (const row of rows.slice(0, accepted)) {
        const target = originals.find(v => v.MASTERID === row.VOUCHER["@_TAGVALUE"]);
        assert.ok(target);
        target["ALLLEDGERENTRIES.LIST"] = row.VOUCHER["ALLLEDGERENTRIES.LIST"];
        target.ALTERID = String(Number(target.ALTERID) + 1);
        target.NARRATION = row.VOUCHER.NARRATION;
        if (wrongIdentity) target.GUID = "wrong-guid";
        transferred += Number(target["ALLLEDGERENTRIES.LIST"][1].AMOUNT);
      }
      if (timeout) throw new Error("HTTP timeout after partial acceptance");
      const rawXml = `<RESPONSE><ALTERED>${Math.min(accepted, rows.length)}</ALTERED><ERRORS>${accepted < rows.length ? 1 : 0}</ERRORS></RESPONSE>`;
      return { rawXml, json: client.parseXmlString(rawXml) };
    }
    if (xml.includes("ScopedReplacementBalances")) {
      const values = { "HDFC BANK": -500, Cash: -1000 - transferred, "UPI SALES": 50 + transferred + (wrongBalance && transferred ? 1 : 0) };
      return { rawXml: "", json: { ENVELOPE: { BODY: { DATA: { COLLECTION: { LEDGER: Object.entries(values).map(([name, value]) => ({ "@_NAME": name, CLOSINGBALANCE: { "#text": String(value), "@_TYPE": "Amount" } })) } } } } } };
    }
    return { rawXml: "", json: { ENVELOPE: { BODY: { DATA: { COLLECTION: { VOUCHER: structuredClone(originals) } } } } } };
  };
  return { client, originals, writes };
}

test("batch defaults to preview and requires no writes", async () => {
  const { client, writes } = setup();
  const result = await replaceCreditLedgerBatch(client, "Demo", input());
  assert.equal(result.dryRun, true);
  assert.equal(result.count, 2);
  assert.equal(result.total, 300);
  assert.equal(writes.length, 0);
});

test("batch performs one import and verifies exact IDs, unchanged narration and balances", async () => {
  const { client, writes, originals } = setup();
  const result = await replaceCreditLedgerBatch(client, "Demo", { ...input(), dryRun: false, expectedBalances: { "HDFC BANK": -500, Cash: -1000, "UPI SALES": 50 } });
  assert.equal(writes.length, 1);
  assert.equal(result.success, true);
  assert.equal(result.countVerified, 2);
  assert.equal(result.verifiedTotal, 300);
  assert.equal(result.balanceMatches, true);
  assert.deepEqual(result.afterSignedBalances, { "HDFC BANK": -500, Cash: -1300, "UPI SALES": 350 });
  assert.ok(originals.every(v => v.NARRATION === "received uPi $& reference"));
  assert.ok(!/ACTION="(?:Delete|Create)"/.test(writes[0]));
});

test("all targets are preflighted and protected or edited vouchers prevent every write", async () => {
  for (const change of [v => { v.ALTERID = "999"; }, v => { v.ALTEREDBY = "User"; }, v => { v.DATE = "20250531"; v.VOUCHERNUMBER = "134"; }, v => { v["ALLLEDGERENTRIES.LIST"][0]["BANKALLOCATIONS.LIST"] = { NAME: "keep" }; }, v => { v["ALLLEDGERENTRIES.LIST"][0].AMOUNT = "200"; }, v => { v.NARRATION = "cash receipt"; }]) {
    const { client, writes, originals } = setup();
    change(originals[1]);
    await assert.rejects(replaceCreditLedgerBatch(client, "Demo", { ...input(), dryRun: false }));
    assert.equal(writes.length, 0);
  }
});

test("stale balances, duplicate IDs and incorrect totals are refused before import", async () => {
  for (const patch of [{ expectedBalances: { "HDFC BANK": -501, Cash: -1000, "UPI SALES": 50 } }, { expectedTotal: 299 }, { vouchers: [selection(42, 100), selection(42, 200)] }, { toDate: "20250630" }]) {
    const { client, writes } = setup();
    await assert.rejects(replaceCreditLedgerBatch(client, "Demo", { ...input(), ...patch, dryRun: false }));
    assert.equal(writes.length, 0);
  }
});

test("partial imports and timeouts report verified changes without retrying", async () => {
  for (const timeout of [false, true]) {
    const { client, writes } = setup({ accepted: 1, timeout });
    const result = await replaceCreditLedgerBatch(client, "Demo", { ...input(), dryRun: false });
    assert.equal(result.success, false);
    assert.equal(result.retrySafe, false);
    assert.equal(result.countVerified, 1);
    assert.equal(result.verifiedTotal, 100);
    assert.deepEqual(result.results.map(v => v.status), ["verified", "unchanged"]);
    assert.equal(result.balanceMatches, true);
    assert.equal(writes.length, 1);
  }
});

test("unexpected voucher identity or ledger balance fails verification", async () => {
  for (const options of [{ wrongIdentity: true }, { wrongBalance: true }]) {
    const { client } = setup(options);
    const result = await replaceCreditLedgerBatch(client, "Demo", { ...input(), dryRun: false });
    assert.equal(result.success, false);
    assert.equal(result.retrySafe, false);
  }
});

test("stage timings distinguish exports and import, including previews and timeouts", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const options of [{ preview: true }, {}, { accepted: 1, timeout: true }, { verificationFailure: true }]) {
    now = 0;
    const { client } = setup(options);
    const sendXml = client.sendXml;
    const durations = [11, 13, 17, 19, 23];
    let calls = 0;
    client.sendXml = async xml => {
      now += durations[calls++];
      if (options.verificationFailure && calls === 4) throw new Error("verification export failed");
      return sendXml(xml);
    };
    const result = await replaceCreditLedgerBatch(client, "Demo", { ...input(), dryRun: options.preview === true });
    assert.deepEqual(result.timingsMs, {
      preflightVouchers: 11,
      beforeBalances: 13,
      import: options.preview ? 0 : 17,
      verificationVouchers: options.preview ? 0 : 19,
      afterBalances: options.preview || options.verificationFailure ? 0 : 23,
      total: options.preview ? 24 : options.verificationFailure ? 60 : 83
    });
    if (options.verificationFailure) assert.equal(result.verificationError, "verification export failed");
    if (options.timeout) assert.equal(result.importStatus.success, false);
  }
});
