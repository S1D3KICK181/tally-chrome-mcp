import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TallyClient } from "../packages/tally-server/dist/tally-client.js";
import { registerTallyTools } from "../packages/tally-server/dist/tools.js";

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test("shutdown finishes active mutation verification and rejects queued and new calls", { timeout: 10000 }, async t => {
  const importEntered = deferred(), finishImport = deferred();
  const verificationEntered = deferred(), finishVerification = deferred();
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  let altered = false, writes = 0, balanceReads = 0;
  tally.sendXml = async xml => {
    if (xml.includes("<TALLYREQUEST>Import Data")) {
      writes++;
      importEntered.resolve();
      await finishImport.promise;
      altered = true;
      const rawXml = "<RESPONSE><ALTERED>1</ALTERED><ERRORS>0</ERRORS></RESPONSE>";
      return { rawXml, json: tally.parseXmlString(rawXml) };
    }
    if (xml.includes("ScopedReplacementBalances")) {
      balanceReads++;
      const values = { "HDFC BANK": -500, Cash: altered ? -1100 : -1000, "UPI SALES": altered ? 150 : 50 };
      return { rawXml: "", json: { ENVELOPE: { BODY: { DATA: { COLLECTION: { LEDGER: Object.entries(values).map(([name, balance]) => ({ "@_NAME": name, CLOSINGBALANCE: String(balance) })) } } } } } };
    }
    if (altered) {
      verificationEntered.resolve();
      await finishVerification.promise;
    }
    return { rawXml: "", json: { ENVELOPE: { BODY: { DATA: { COLLECTION: { VOUCHER: {
      MASTERID: "42", ALTERID: altered ? "143" : "142", DATE: "20250501", VOUCHERNUMBER: "2", GUID: "voucher-guid", VOUCHERTYPENAME: "Journal", NARRATION: "UPI receipt", PARTYLEDGERNAME: "HDFC BANK", ISINVOICE: "No",
      "ALLLEDGERENTRIES.LIST": [{ LEDGERNAME: "HDFC BANK", AMOUNT: "-100", ISDEEMEDPOSITIVE: "Yes" }, { LEDGERNAME: altered ? "UPI SALES" : "Cash", AMOUNT: "100", ISDEEMEDPOSITIVE: "No" }]
    } } } } } } };
  };
  const server = new Server({ name: "shutdown-test", version: "1" }, { capabilities: { tools: {} } });
  const lifecycle = registerTallyTools(server, tally);
  const client = new Client({ name: "shutdown-client", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => { finishImport.resolve(); finishVerification.resolve(); await client.close(); await server.close(); });
  const request = { name: "tally_alter_voucher", arguments: { companyName: "Demo", ledgerReplacementBatch: {
    fromLedger: "Cash", toLedger: "UPI SALES", debitLedger: "HDFC BANK", narrationContains: "upi", fromDate: "20250501", toDate: "20250531", expectedTotal: 100, dryRun: false,
    vouchers: [{ masterId: "42", date: "20250501", voucherNumber: "2", expectedAlterId: "142", amount: 100 }]
  } } };
  const active = client.callTool(request);
  await importEntered.promise;
  const queued = client.callTool(request);
  // Deliver the second request to the mutation queue before asking to drain.
  await nextTurn();
  let drained = false;
  const shutdown = lifecycle.requestShutdown().then(() => { drained = true; });
  const repeatedShutdown = lifecycle.requestShutdown();
  const rejectedNew = await client.callTool({ name: "tally_check_connection", arguments: {} });
  assert.equal(rejectedNew.isError, true);
  assert.match(rejectedNew.content[0].text, /shutting down/);
  assert.equal(drained, false);
  finishImport.resolve();
  await verificationEntered.promise;
  assert.equal(drained, false, "shutdown must wait for post-import verification");
  finishVerification.resolve();
  const [activeResult, queuedResult] = await Promise.all([active, queued]);
  await Promise.all([shutdown, repeatedShutdown]);
  assert.equal(activeResult.isError, false);
  const verified = JSON.parse(activeResult.content[0].text);
  assert.equal(verified.balanceMatches, true);
  assert.equal(verified.countVerified, 1);
  assert.equal(queuedResult.isError, true);
  assert.match(queuedResult.content[0].text, /queued mutation was not started/);
  assert.equal(writes, 1);
  assert.equal(balanceReads, 2);
  assert.equal(drained, true);
});
