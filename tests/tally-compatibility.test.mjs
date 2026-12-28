import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { registerTallyTools } from "../packages/tally-server/dist/tools.js";
import { TallyClient } from "../packages/tally-server/dist/tally-client.js";
import { TdlTemplates } from "../packages/tally-server/dist/tdl-templates.js";
import { withXmlExportFormat } from "../packages/tally-server/dist/xml-export.js";

const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
const rawQuery = await readFile(new URL("./fixtures/agy-sales-query.xml", import.meta.url), "utf8");
const allSalesQuery = await readFile(new URL("./fixtures/agy-all-sales-query.xml", import.meta.url), "utf8");
const rawTool = "tally_execute_tdl_xml";
const voucherTool = "tally_get_voucher";
const monthlyTool = "tally_get_ledger_monthly_summary";
const variables = xml => {
  const body = parser.parse(xml).ENVELOPE.BODY;
  return (body.DESC ?? body.EXPORTDATA.REQUESTDESC).STATICVARIABLES;
};
const monthlyResponse = "<ENVELOPE><DSPPERIOD>April</DSPPERIOD><DSPDRAMTA>0</DSPDRAMTA><DSPCRAMTA>100</DSPCRAMTA><DSPCLAMTA>100</DSPCLAMTA></ENVELOPE>";
const voucherNode = (masterId = "18248", number = "39/25-26") => `<VOUCHER><MASTERID TYPE="Number">${masterId}</MASTERID><DATE>20251201</DATE><VOUCHERNUMBER>${number}</VOUCHERNUMBER><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME></VOUCHER>`;
const voucherResponse = nodes => `<ENVELOPE><BODY><DATA><COLLECTION>${nodes}</COLLECTION></DATA></BODY></ENVELOPE>`;

async function connect(t, respond) {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  const calls = [];
  tally.sendRawXml = async xml => {
    calls.push(xml);
    assert.equal(variables(xml).SVEXPORTFORMAT, "$$SysName:XML");
    if (respond) return respond(xml);
    return xml.includes("Ledger Monthly Summary") ? monthlyResponse : "<ENVELOPE/>";
  };
  const server = new Server({ name: "test", version: "1" }, { capabilities: { tools: {} } });
  registerTallyTools(server, tally);
  const client = new Client({ name: "agy-replay", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => { await client.close(); await server.close(); });
  return { client, calls };
}

test("all custom built-in report templates explicitly select XML", () => {
  for (const xml of [TdlTemplates.findVouchersXml({}), TdlTemplates.getLedgerBalanceXml("Cash"), TdlTemplates.findVouchersByStockItemXml("Paint"), TdlTemplates.getStockItemBalanceXml("Paint")]) {
    assert.equal(variables(xml).SVEXPORTFORMAT, "$$SysName:XML");
    assert.equal(withXmlExportFormat(xml), xml);
  }
});

test("the captured agy report gets XML format without changing its TDL or dates", () => {
  const result = withXmlExportFormat(rawQuery);
  assert.equal(XMLValidator.validate(result), true);
  const before = parser.parse(rawQuery).ENVELOPE.BODY.DESC;
  const after = parser.parse(result).ENVELOPE.BODY.DESC;
  assert.deepEqual(after.TDL, before.TDL);
  assert.deepEqual(after.STATICVARIABLES, { ...before.STATICVARIABLES, SVEXPORTFORMAT: "$$SysName:XML" });
});

test("export normalization preserves entities, CDATA, comments and repeated field order", () => {
  const xml = rawQuery.replace("<STATICVARIABLES>", '<!-- <STATICVARIABLES/> --><STATICVARIABLES><SVCURRENTCOMPANY>A &amp; B &#38; C</SVCURRENTCOMPANY>')
    .replace('$VoucherTypeName = "Sales"', '<![CDATA[$VoucherTypeName = "Sales" AND 1 < 2]]>');
  const result = withXmlExportFormat(xml);
  assert.match(result, /<!-- <STATICVARIABLES\/> -->/);
  assert.match(result, /A &amp; B &#38; C/);
  assert.match(result, /<!\[CDATA\[\$VoucherTypeName = "Sales" AND 1 < 2\]\]>/);
  assert.deepEqual(parser.parse(result).ENVELOPE.BODY.DESC.TDL, parser.parse(xml).ENVELOPE.BODY.DESC.TDL);
});

test("exports with absent or empty static variables get XML, while imports are untouched", () => {
  for (const body of ["<DESC/>", "<DESC><STATICVARIABLES/></DESC>", "<DESC><STATICVARIABLES></STATICVARIABLES></DESC>"]) {
    const xml = `<ENVELOPE><HEADER><TALLYREQUEST>Export</TALLYREQUEST></HEADER><BODY>${body}</BODY></ENVELOPE>`;
    assert.equal(variables(withXmlExportFormat(xml)).SVEXPORTFORMAT, "$$SysName:XML");
  }
  const exportData = "<ENVELOPE><HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER><BODY><EXPORTDATA><REQUESTDESC><REPORTNAME>Day Book</REPORTNAME></REQUESTDESC></EXPORTDATA></BODY></ENVELOPE>";
  assert.equal(variables(withXmlExportFormat(exportData)).SVEXPORTFORMAT, "$$SysName:XML");
  const importData = '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDATA><VOUCHER ACTION="Create"/></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>';
  assert.equal(withXmlExportFormat(importData), importData);
  assert.throws(() => withXmlExportFormat("<ENVELOPE><BROKEN></ENVELOPE>"), /Invalid XML request/);
  assert.throws(() => withXmlExportFormat(rawQuery.replace("<STATICVARIABLES>", "<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:HTML</SVEXPORTFORMAT>")), /set SVEXPORTFORMAT/);
});

test("raw XML alias and observed nested agy envelopes reach the same read-only query", async t => {
  const { client, calls } = await connect(t);
  const routed = { ServerName: "tally-prime", ToolName: rawTool, Arguments: { xmlPayload: rawQuery } };
  for (const args of [{ xmlPayload: rawQuery }, { tdlXml: rawQuery }, { xml: rawQuery }, { xml: rawQuery, tdlXml: rawQuery }, routed, { ...routed, Arguments: routed }, { ...routed, Arguments: JSON.stringify({ xml: rawQuery }) }]) {
    const result = await client.callTool({ name: rawTool, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result));
  }
  assert.equal(calls.length, 7);
  assert.ok(calls.every(xml => xml === calls[0]));
});

test("financialYear aliases preserve the intended April-to-March report period", async t => {
  const { client, calls } = await connect(t);
  for (const financialYear of ["2025", "2025-26", "2025-2026"]) {
    const result = await client.callTool({ name: monthlyTool, arguments: { ledgerName: "Sales @ Nil", financialYear } });
    assert.ok(!result.isError, JSON.stringify(result));
    const values = variables(calls.at(-1));
    assert.equal(values.SVFROMDATE, "20250401");
    assert.equal(values.SVTODATE, "20260331");
  }
});

test("published tool schemas accept both canonical names and supported aliases", async t => {
  const { client } = await connect(t);
  const { tools } = await client.listTools();
  const validator = new AjvJsonSchemaValidator();
  for (const [name, args] of [[rawTool, { xmlPayload: rawQuery }], [rawTool, { tdlXml: rawQuery }], [rawTool, { xml: rawQuery }], [voucherTool, { masterId: 18248 }], [voucherTool, { masterId: "18248" }], [voucherTool, { voucherNumberOrGuid: "39/25-26" }], [monthlyTool, { ledgerName: "Sales @ Nil", financialYear: "2025-2026" }]]) {
    assert.equal(validator.getValidator(tools.find(tool => tool.name === name).inputSchema)(args).valid, true);
  }
});

test("compatibility rejects conflicting, unknown or wrongly routed arguments before contacting Tally", async t => {
  const { client, calls } = await connect(t);
  for (const [name, args] of [
    [rawTool, { xmlPayload: rawQuery, tdlXml: "different" }],
    [rawTool, { xmlPayload: rawQuery, xml: "different" }],
    [rawTool, { tdlXml: rawQuery, xml: "different" }],
    [rawTool, { Arguments: { xmlPayload: rawQuery }, ToolName: "tally_delete_vouchers_batch" }],
    [rawTool, { Arguments: { xmlPayload: rawQuery }, ServerName: "another-server" }],
    [rawTool, { Arguments: { xmlPayload: rawQuery }, companyName: "Must not be ignored" }],
    [rawTool, { Arguments: "invalid JSON" }],
    [rawTool, { Arguments: [] }],
    [rawTool, { Arguments: { Arguments: { Arguments: { Arguments: { xmlPayload: rawQuery } } } } }],
    [rawTool, { tdlXml: rawQuery, unknown: true }],
    // Selector rules are not published in the schemas, so the server must enforce them.
    [rawTool, {}],
    ["tally_alter_voucher", {}],
    ["tally_alter_voucher", { masterId: "42", date: "20250530" }],
    ["tally_alter_voucher", { masterId: "42", date: "20250530", voucherType: "Journal", ledgerReplacementBatch: {} }],
    [voucherTool, {}],
    [voucherTool, { masterId: 18248, voucherNumberOrGuid: "18248" }],
    [voucherTool, { masterId: 18248.5 }],
    [voucherTool, { masterId: 0 }],
    [voucherTool, { masterId: -18248 }],
    [voucherTool, { masterId: Number.MAX_SAFE_INTEGER + 1 }],
    [voucherTool, { masterId: "18248 OR Yes" }],
    [voucherTool, { masterId: 18248, unknown: true }],
    [monthlyTool, { ledgerName: "Sales @ Nil", financialYear: "2025-2027" }],
    [monthlyTool, { ledgerName: "Sales @ Nil", financialYear: "2025-24" }],
    [monthlyTool, { ledgerName: "Sales @ Nil", financialYear: 2025 }],
    [monthlyTool, { ledgerName: "Sales @ Nil", financialYear: "2025-26", financialYearStart: "2024" }],
    [monthlyTool, { ledgerName: "Sales @ Nil", financialYearStart: "2025garbage" }],
    ["tally_find_vouchers", { ledger: "Sales @ Nil" }],
    ["tally_delete_vouchers_batch", { Arguments: { vouchers: [{ masterId: "42", date: "20250530" }] } }]
  ]) {
    assert.equal((await client.callTool({ name, arguments: args })).isError, true, JSON.stringify(args));
  }
  assert.equal(calls.length, 0);
});

test("aliased and wrapped raw imports still cannot bypass mutation protection", async t => {
  const { client, calls } = await connect(t);
  const xml = "<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER></ENVELOPE>";
  for (const args of [{ tdlXml: xml }, { xml }, { Arguments: { xml } }]) {
    const result = await client.callTool({ name: rawTool, arguments: args });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Raw XML imports/);
  }
  assert.equal(calls.length, 0);
});

test("numeric and string masterId lookups only select and return the exact ID", async t => {
  const { client, calls } = await connect(t, xml => {
    const formula = parser.parse(xml).ENVELOPE.BODY.DESC.TDL.TDLMESSAGE.SYSTEM["#text"].trim();
    // A number/GUID OR search would return a different voucher sharing this number.
    return voucherResponse(formula === "$MasterId = 18248" ? voucherNode() : voucherNode("42", "18248"));
  });
  for (const masterId of [18248, "18248"]) {
    const response = await client.callTool({ name: voucherTool, arguments: { masterId, companyName: "Demo" } });
    assert.ok(!response.isError, JSON.stringify(response));
    const result = JSON.parse(response.content[0].text);
    assert.equal(result.success, true);
    assert.equal(result.voucher.masterId, "18248");
    assert.equal(result.voucher.voucherNumber, "39/25-26");
    assert.equal(variables(calls.at(-1)).SVCURRENTCOMPANY, "Demo");
  }
});

test("missing, mismatched or ambiguous voucher responses cannot report the wrong voucher", async t => {
  for (const nodes of ["", voucherNode("42", "18248"), voucherNode() + voucherNode("42", "18248")]) {
    const { client } = await connect(t, () => voucherResponse(nodes));
    const response = await client.callTool({ name: voucherTool, arguments: { masterId: 18248 } });
    assert.equal(response.isError, true);
  }
});

test("existing voucher-number lookup remains supported", async t => {
  const { client } = await connect(t, () => voucherResponse(voucherNode()));
  const response = await client.callTool({ name: voucherTool, arguments: { voucherNumberOrGuid: "39/25-26" } });
  assert.ok(!response.isError, JSON.stringify(response));
  assert.equal(JSON.parse(response.content[0].text).voucher.masterId, "18248");
});

test("fresh stdio server replays agy calls against an HTTP server requiring XML format", { timeout: 15000 }, async t => {
  const received = [];
  const http = createServer(async (req, res) => {
    let xml = "";
    for await (const chunk of req) xml += chunk;
    received.push(xml);
    let format;
    try { format = variables(xml).SVEXPORTFORMAT; } catch { /* malformed request */ }
    res.setHeader("Content-Type", "text/xml");
    res.end(format === "$$SysName:XML" ? (xml.includes("Ledger Monthly Summary") ? monthlyResponse : xml.includes("CustomVoucherFetch") ? voucherResponse(voucherNode()) : "<ENVELOPE/>") : "?Non-XML export");
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  t.after(() => new Promise((done, reject) => http.close(err => err ? reject(err) : done())));
  const client = new Client({ name: "agy-stdio-replay", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve("packages/tally-server/dist/index.js")], env: { TALLY_HOST: "127.0.0.1", TALLY_PORT: String(http.address().port) }, stderr: "pipe" });
  try {
    await client.connect(transport);
    for (const [name, args] of [[rawTool, { tdlXml: rawQuery }], [rawTool, { xml: allSalesQuery }], [voucherTool, { masterId: 18248 }], ["tally_find_vouchers", { ledgerName: "Sales @ Nil", fromDate: "20251001", toDate: "20251130" }], [monthlyTool, { ledgerName: "Sales @ Nil", financialYear: "2025-2026" }]]) {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result));
    }
    assert.equal(received.length, 5);
  } finally { await client.close(); }
});
