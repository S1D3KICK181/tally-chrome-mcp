import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { registerTallyTools } from "../packages/tally-server/dist/tools.js";
import { TallyClient } from "../packages/tally-server/dist/tally-client.js";
import { createDistributedVouchers } from "../packages/tally-server/dist/distributed-vouchers.js";
import { postVouchers } from "../packages/tally-server/dist/post-vouchers.js";

function fakeClient(respond) {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  tally.setDefaultCompany("Demo");
  tally.calls = [];
  tally.sendXml = async xml => {
    tally.calls.push(xml);
    const rawXml = await respond(xml);
    return { rawXml, json: tally.parseXmlString(rawXml) };
  };
  return tally;
}

async function connect(t, tally) {
  const server = new Server({ name: "test", version: "1" }, { capabilities: { tools: {} } });
  registerTallyTools(server, tally);
  const client = new Client({ name: "test-client", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => { await client.close(); await server.close(); });
  return client;
}

const original = (number = "134", masterId = "999", date = "20250531") => `<ENVELOPE><BODY><DATA><COLLECTION><VOUCHER><MASTERID>${masterId}</MASTERID><DATE>${date}</DATE><VOUCHERNUMBER>${number}</VOUCHERNUMBER></VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>`;
const entries = [{ ledgerName: "Expense", amount: 10, isDeemedPositive: true }, { ledgerName: "Cash", amount: 10, isDeemedPositive: false }];
const isWrite = xml => /<TALLYREQUEST>Import Data<\/TALLYREQUEST>/.test(xml);

test("both built stdio servers initialize and publish their tools", { timeout: 15000 }, async t => {
  for (const name of ["tally", "chrome"]) {
    const client = new Client({ name: "smoke", version: "1" });
    const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(`packages/${name}-server/dist/index.js`)], stderr: "pipe" });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      assert.ok(tools.length >= 19);
      assert.ok(tools.some(tool => tool.name === `${name}_check_connection`));
      assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);
      assert.ok(client.getInstructions()?.length > 0);
      assert.ok(tools.every(tool => tool.annotations && tool.inputSchema.additionalProperties === false));
    } finally { await client.close(); }
  }
});

test("invalid arguments are rejected before contacting Tally", async t => {
  const tally = fakeClient(() => { throw new Error("Must not be contacted"); });
  const client = await connect(t, tally);
  for (const args of [{}, { debitLedger: "Expense", creditLedger: "Cash", totalAmount: 20, year: 2025, month: 13 }, { ledgerName: "Expense", asOfDate: "20250531" }]) {
    const name = "ledgerName" in args ? "tally_get_ledger_balance" : "tally_create_distributed_vouchers";
    assert.equal((await client.callTool({ name, arguments: args })).isError, true);
  }
  assert.equal(tally.calls.length, 0);
});

test("protection uses actual voucher number, not its Master ID", async t => {
  const tally = fakeClient(() => original());
  const client = await connect(t, tally);
  for (const [name, args] of [
    ["tally_delete_voucher", { masterId: "999", date: "20250531" }],
    ["tally_delete_vouchers_batch", { vouchers: [{ masterId: "999", date: "20250531" }] }],
    ["tally_alter_voucher", { masterId: "999", date: "20250531", voucherType: "Journal", entries }]
  ]) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /protected/);
  }
  assert.ok(tally.calls.every(xml => !isWrite(xml)));
});

test("a protected voucher later in a delete selection prevents all deletes", async t => {
  const tally = fakeClient(xml => xml.includes("$MasterId = 42") ? original("12", "42", "20250530") : original());
  const client = await connect(t, tally);
  const result = await client.callTool({ name: "tally_delete_vouchers_batch", arguments: { vouchers: [{ masterId: "42", date: "20250530" }, { masterId: "999", date: "20250531" }] } });
  assert.equal(result.isError, true);
  assert.ok(tally.calls.every(xml => !isWrite(xml)));
});

test("month undo requires an explicit voucher selection", async t => {
  const tally = fakeClient(() => { throw new Error("Unexpected request"); });
  const client = await connect(t, tally);
  const result = await client.callTool({ name: "tally_undo_month_vouchers", arguments: { ledgerName: "Expense", year: 2025, month: 5 } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /masterIds/);
  assert.equal(tally.calls.length, 0);
});

test("failed alteration leaves the original intact", async t => {
  const tally = fakeClient(xml => isWrite(xml) ? "<RESPONSE><ALTERED>0</ALTERED><ERRORS>1</ERRORS></RESPONSE>" : original("12", "42", "20250530"));
  const client = await connect(t, tally);
  const result = await client.callTool({ name: "tally_alter_voucher", arguments: { masterId: "42", date: "20250530", voucherType: "Journal", entries } });
  assert.equal(result.isError, true);
  assert.equal(tally.calls.filter(isWrite).length, 1);
  assert.ok(!tally.calls.some(xml => xml.includes('ACTION="Delete"') || xml.includes('ACTION="Create"')));
});

test("an absent ledger balance is an error, not a zero balance", async t => {
  const client = await connect(t, fakeClient(() => "<ENVELOPE/>"));
  assert.equal((await client.callTool({ name: "tally_get_ledger_balance", arguments: { ledgerName: "Missing" } })).isError, true);
});

test("raw XML cannot bypass native mutation checks", async t => {
  const tally = fakeClient(() => { throw new Error("Unexpected write"); });
  const client = await connect(t, tally);
  const result = await client.callTool({ name: "tally_execute_tdl_xml", arguments: { xmlPayload: "<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER></ENVELOPE>" } });
  assert.equal(result.isError, true);
  assert.equal(tally.calls.length, 0);
});

test("a rejected single voucher is reported as an error despite a valid XML response", async t => {
  const tally = fakeClient(xml => {
    if (xml.includes("FindVchReport")) return "<ENVELOPE/>";
    if (xml.includes("LedgerBalReport")) return "<ENVELOPE><FNAME>Ledger</FNAME><FCLBAL>100.00</FCLBAL></ENVELOPE>";
    return "<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS></RESPONSE>";
  });
  const client = await connect(t, tally);
  const result = await client.callTool({ name: "tally_create_voucher", arguments: { voucherType: "Journal", date: "20250530", entries } });
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).totalVouchersPosted, 0);
});

test("split ledger lines within one voucher are permitted and reconciled", async () => {
  let posted = false;
  const tally = fakeClient(xml => {
    if (xml.includes("FindVchReport")) return "<ENVELOPE/>";
    if (xml.includes("LedgerBalReport")) {
      const change = !posted ? 0 : xml.includes('$$Upper:"Expense"') ? -10 : 10;
      return `<ENVELOPE><FNAME>Ledger</FNAME><FCLBAL>${100 + change}</FCLBAL></ENVELOPE>`;
    }
    posted = true;
    return "<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS><LASTVCHID>77</LASTVCHID></RESPONSE>";
  });
  const result = await postVouchers(tally, [{ voucherType: "Journal", date: "20250530", entries: [{ ledgerName: "Expense", amount: 6, isDeemedPositive: true }, { ledgerName: "Expense", amount: 4, isDeemedPositive: true }, entries[1]] }], "Demo");
  assert.equal(result.success, true);
  assert.ok(result.verification.every(balance => balance.matches));
});

test("the Tally transport rejects malformed XML and preserves identifier strings", async () => {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  const request = "<ENVELOPE><HEADER><TALLYREQUEST>Export</TALLYREQUEST></HEADER></ENVELOPE>";
  tally.sendRawXml = async () => "<ENVELOPE><BROKEN></ENVELOPE>";
  await assert.rejects(tally.sendXml(request), /Invalid XML response/);
  tally.sendRawXml = async () => "<ENVELOPE><VOUCHERNUMBER>000134</VOUCHERNUMBER></ENVELOPE>";
  assert.equal((await tally.sendXml(request)).json.ENVELOPE.VOUCHERNUMBER, "000134");
});

const row = (date, id, amount, narration = "Being payment to Expense") => `<FDATE>${date}</FDATE><FVTYPE>Journal</FVTYPE><FVNO>${id}</FVNO><FMID>${id}</FMID><FAMT>${amount}</FAMT><FNARR>${narration}</FNARR>`;
const input = { debitLedger: "Expense", creditLedger: "Cash", totalAmount: 20000, year: 2025, month: 5, randomizeDates: false, companyName: "Demo" };

test("distributed posting refuses a failed existing-date query", async () => {
  const tally = fakeClient(() => { throw new Error("Query failed"); });
  await assert.rejects(createDistributedVouchers(tally, input), /Query failed/);
  assert.ok(tally.calls.every(xml => !isWrite(xml)));
});

test("a crowded month never relaxes occupied dates", async () => {
  const tally = fakeClient(() => `<ENVELOPE>${Array.from({ length: 31 }, (_, i) => row(`202505${String(i + 1).padStart(2, "0")}`, i + 1, 1)).join("")}</ENVELOPE>`);
  await assert.rejects(createDistributedVouchers(tally, input), /unoccupied working days/);
  assert.ok(tally.calls.every(xml => !isWrite(xml)));
});

test("distributed preview preserves totals, working days and occupied dates", async () => {
  const tally = fakeClient(() => `<ENVELOPE>${row("20250501", "1", 1)}</ENVELOPE>`);
  const result = JSON.parse((await createDistributedVouchers(tally, { ...input, dryRun: true })).content[0].text);
  assert.equal(result.scheduledTotal, 20000);
  assert.equal(result.count, 3);
  assert.ok(result.schedule.every(voucher => voucher.date !== "20250501" && new Date(`${voucher.date.slice(0, 4)}-${voucher.date.slice(4, 6)}-${voucher.date.slice(6, 8)}T00:00:00Z`).getUTCDay() !== 0));
  assert.ok(tally.calls.every(xml => !isWrite(xml)));
});

test("cash receipt distributed vouchers allow up to ₹2,00,000 per voucher and custom amounts", async () => {
  const tally = fakeClient(() => "<ENVELOPE/>");
  const receiptInput = {
    debitLedger: "Cash",
    creditLedger: "Customer",
    totalAmount: 95000,
    maxAmountPerVoucher: 50000,
    customAmounts: [50000, 45000],
    year: 2025,
    month: 5,
    dryRun: true,
    companyName: "Demo"
  };
  const result = JSON.parse((await createDistributedVouchers(tally, receiptInput)).content[0].text);
  assert.equal(result.scheduledTotal, 95000);
  assert.equal(result.count, 2);
  assert.equal(result.schedule[0].debitLedger, "Cash");
  assert.equal(result.schedule[0].creditLedger, "Customer");
});

test("partial imports return real nonconsecutive IDs and verify posted balances", async () => {
  let created = [];
  const tally = fakeClient(xml => {
    if (xml.includes("FindVchReport")) return `<ENVELOPE>${created.map(voucher => row(voucher.date, voucher.id, voucher.amount)).join("")}</ENVELOPE>`;
    if (xml.includes("LedgerBalReport")) {
      const posted = created.reduce((sum, voucher) => sum + Math.round(voucher.amount * 100), 0) / 100;
      const balance = xml.includes('$$Upper:"Expense"') ? -100000 - posted : 100000 + posted;
      return `<ENVELOPE><FNAME>Ledger</FNAME><FCLBAL>${balance.toFixed(2)}</FCLBAL></ENVELOPE>`;
    }
    if (isWrite(xml)) {
      const parsed = tally.parseXmlString(xml);
      const messages = parsed.ENVELOPE.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE;
      created = messages.slice(0, 2).map((message, index) => ({ date: message.VOUCHER.DATE, amount: Math.abs(Number(message.VOUCHER["ALLLEDGERENTRIES.LIST"][0].AMOUNT)), id: index === 0 ? "41" : "99" }));
      return "<RESPONSE><CREATED>2</CREATED><ERRORS>1</ERRORS><LASTVCHID>99</LASTVCHID></RESPONSE>";
    }
    throw new Error("Unexpected XML");
  });
  const response = await createDistributedVouchers(tally, input);
  const result = JSON.parse(response.content[0].text);
  assert.equal(response.isError, true);
  assert.equal(result.countCreated, 2);
  assert.equal(result.countVerified, 2);
  assert.deepEqual(result.vouchers.map(voucher => voucher.masterId), ["41", "99", null]);
  assert.ok(result.verification.every(balance => balance.matches));
  assert.equal(result.retrySafe, false);
});
