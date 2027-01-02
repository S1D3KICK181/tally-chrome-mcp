import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { registerTallyTools } from "../packages/tally-server/dist/tools.js";
import { TallyClient } from "../packages/tally-server/dist/tally-client.js";

const NA = "&#4; Not Applicable";
const tags = (prefix, values) => Object.entries(values).map(([tag, value]) => `<${prefix}${tag}>${value}</${prefix}${tag}>`).join("\n");
const line = values => ({ AMT: "", SIDE: "Cr", TAX: "", NAT: "", VAL: "", RCM: "", INEL: "", ...values });
const ledger = values => tags("GL", { ...line(values), NAME: values.NAME ?? "Ledger", KIND: values.KIND ?? "Others", HEAD: values.HEAD ?? "" });
const item = values => tags("GI", line({ TAX: "Taxable", NAT: "Local Sales - Taxable", RCM: NA, ...values }));
const duty = (HEAD, AMT, SIDE) => ledger({ AMT, SIDE, KIND: "GST", HEAD, NAME: `GST ${HEAD}` });
let nextId = 1;
const voucher = (values, ...lines) => tags("GV", { MID: nextId++, DATE: "5-Apr-25", NO: "1", TYPE: "Sales", BASE: "Outward", REG: "Kerala Registration", RCM: "No", STATUS: "Included", ...values }) + lines.join("\n");
const envelope = (...vouchers) => `<ENVELOPE>${vouchers.join("\n")}</ENVELOPE>`;

async function compute(t, rawXml, args = {}) {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  tally.setDefaultCompany("Demo & Co");
  tally.calls = [];
  tally.sendXml = async (xml, options) => {
    tally.calls.push({ xml, options });
    return { rawXml, json: {} };
  };
  const server = new Server({ name: "test", version: "1" }, { capabilities: { tools: {} } });
  registerTallyTools(server, tally);
  const client = new Client({ name: "test-client", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => { await client.close(); await server.close(); });
  const result = await client.callTool({ name: "tally_get_gst_annual_computation", arguments: { fromDate: "20250401", toDate: "20260331", ...args } });
  const text = result.content[0].text;
  return { isError: result.isError, text, data: result.isError ? undefined : JSON.parse(text), calls: tally.calls };
}

test("sales, purchases and returns land in the right place with the right sign", async t => {
  const { data } = await compute(t, envelope(
    // Stock invoice; Tally shows "(-)" on a debit round-off, which carries no GST.
    voucher({}, ledger({ AMT: "1,180.00", SIDE: "Dr", NAME: "Cash" }), duty("CGST", "90.00", "Cr"), duty("SGST/UTGST", "90.00", "Cr"), ledger({ AMT: "(-)0.06", SIDE: "Dr" }), item({ AMT: "600.00" }), item({ AMT: "400.00", NAT: "&#4; System Inferred" })),
    voucher({}, duty("IGST", "30,600.00", "Cr"), item({ AMT: "1,70,000.00", NAT: "Interstate Sales - Taxable" })),
    voucher({}, ledger({ AMT: "300.00", TAX: "Exempt", NAT: "Local Sales - Exempt", VAL: "300.00", RCM: NA })),
    voucher({ TYPE: "Credit Note" }, duty("CGST", "9.00", "Dr"), duty("SGST/UTGST", "9.00", "Dr"), item({ AMT: "100.00", SIDE: "Dr" })),
    voucher({ TYPE: "Purchase", BASE: "Inward" }, ledger({ AMT: "2,000.00", SIDE: "Dr", TAX: "Taxable", NAT: "Local Purchase - Taxable", RCM: NA, INEL: NA }), duty("CGST", "180.05", "Dr"), duty("SGST/UTGST", "180.00", "Dr")),
    voucher({ TYPE: "Debit Note", BASE: "Inward" }, ledger({ AMT: "500.00", SIDE: "Cr", TAX: "Taxable", NAT: "Local Purchase - Taxable", RCM: NA, INEL: NA }), duty("CGST", "45.00", "Cr"), duty("SGST/UTGST", "45.00", "Cr"))
  ));
  assert.equal(data.includedVouchers, 6);
  assert.equal(data.complete, true);
  assert.deepEqual(data.registrations, ["Kerala Registration"]);
  assert.deepEqual(data.liability.taxPayable, { taxableAmount: 170900, igst: 30600, cgst: 81, sgst: 81, cess: 0, taxAmount: 30762 });
  assert.equal(data.liability.taxNotPayable.taxableAmount, 300);
  assert.equal(data.liability.total.taxableAmount, 171200);
  assert.deepEqual(data.inputTaxCredit, { taxableAmount: 1500, igst: 0, cgst: 135.05, sgst: 135, cess: 0, taxAmount: 270.05 });
});

test("vouchers whose place is not certain are listed, never added in", async t => {
  const purchase = { AMT: "100.00", SIDE: "Dr", TAX: "Taxable", NAT: "Local Purchase - Taxable" };
  const { data } = await compute(t, envelope(
    voucher({ MID: "11", RCM: "Yes", TYPE: "Purchase", BASE: "Inward" }, ledger(purchase)),
    voucher({ MID: "12", TYPE: "Purchase", BASE: "Inward" }, ledger({ ...purchase, INEL: "Applicable" })),
    voucher({ MID: "13", TYPE: "Journal", BASE: "Other" }, ledger(purchase)),
    voucher({ MID: "14" }, item({ AMT: "100.00", TAX: "", NAT: "&#4; System Inferred" })),
    voucher({ MID: "15" }, item({ AMT: "100.00" }), duty("", "9.00", "Cr")),
    voucher({ MID: "16" }, item({ AMT: "100.00" }), ledger({ AMT: "100.00", TAX: "Taxable", NAT: "Local Sales - Taxable" })),
    voucher({ MID: "17" }, item({ AMT: "100.00" }), ledger(purchase)),
    voucher({ MID: "18", STATUS: "Uncertain" }, item({ AMT: "100.00" }))
  ));
  assert.equal(data.includedVouchers, 7);
  assert.equal(data.complete, false);
  assert.deepEqual(data.notCounted.vouchers.map(v => v.masterId), ["11", "12", "13", "14", "15", "16", "17"]);
  assert.match(data.notCounted.vouchers[0].reason, /Reverse charge/);
  assert.match(data.notCounted.vouchers[1].reason, /Ineligible/);
  assert.deepEqual(data.uncertain, { count: 1, vouchers: [{ masterId: "18", date: "20250405", voucherType: "Sales", voucherNumber: "1" }] });
  assert.equal(data.liability.total.taxableAmount, 0);
  assert.equal(data.inputTaxCredit.taxAmount, 0);
});

test("a debit note on a sale adds to sales", async t => {
  const { data } = await compute(t, envelope(voucher({ TYPE: "Debit Note", BASE: "Inward" }, item({ AMT: "100.00" }), duty("IGST", "18.00", "Cr"))));
  assert.equal(data.liability.taxPayable.taxableAmount, 100);
  assert.equal(data.liability.taxPayable.igst, 18);
  assert.equal(data.inputTaxCredit.taxAmount, 0);
});

test("unusable replies are errors, and a period without GST vouchers is a real zero", async t => {
  assert.equal((await compute(t, "<ENVELOPE><OTHER>1</OTHER></ENVELOPE>")).isError, true);
  assert.match((await compute(t, envelope(voucher({}, item({ AMT: "1.00" })).replace(/<GISIDE>.*?<\/GISIDE>/, "")))).text, /incomplete/);
  assert.match((await compute(t, envelope(voucher({ DATE: "5-Apr-24" }, item({ AMT: "1.00" }))))).text, /outside the period/);
  const { data } = await compute(t, "<ENVELOPE></ENVELOPE>");
  assert.equal(data.includedVouchers, 0);
  assert.equal(data.liability.total.taxableAmount, 0);
});

test("the request is a dated read-only export, and bad periods never reach Tally", async t => {
  const { calls } = await compute(t, "<ENVELOPE></ENVELOPE>");
  assert.equal(calls.length, 1);
  assert.match(calls[0].xml, /<TALLYREQUEST>Export<\/TALLYREQUEST>/);
  assert.match(calls[0].xml, /<SVFROMDATE TYPE="Date">20250401<\/SVFROMDATE>/);
  assert.match(calls[0].xml, /<SVTODATE TYPE="Date">20260331<\/SVTODATE>/);
  assert.match(calls[0].xml, /Demo &amp; Co/);
  assert.ok(calls[0].options.timeoutMs >= 180000);
  for (const args of [{ fromDate: "20260401" }, { fromDate: "20251301" }]) {
    const result = await compute(t, "<ENVELOPE></ENVELOPE>", args);
    assert.equal(result.isError, true);
    assert.equal(result.calls.length, 0);
  }
});
