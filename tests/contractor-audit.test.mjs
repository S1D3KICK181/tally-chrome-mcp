import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { registerTallyTools } from "../packages/tally-server/dist/tools.js";
import { TallyClient } from "../packages/tally-server/dist/tally-client.js";
import { TdlTemplates } from "../packages/tally-server/dist/tdl-templates.js";
import { ledgerStatement } from "../packages/tally-server/dist/reports.js";
import { ledgerMonthlySummary, parseTrialBalanceReport } from "../packages/tally-server/dist/reports.js";
import { postVouchers } from "../packages/tally-server/dist/post-vouchers.js";
import { parseTallyMoney } from "../packages/tally-server/dist/safety.js";
import { reclassifyBankSuspenseBatch } from "../packages/tally-server/dist/ledger-replacement.js";

function fakeClient(respond) {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  tally.setDefaultCompany("Demo Contractor");
  tally.calls = [];
  tally.sendXml = async (xml, options) => {
    tally.calls.push({ xml, options });
    const rawXml = await respond(xml, options);
    return { rawXml, json: tally.parseXmlString(rawXml) };
  };
  return tally;
}

async function connect(t, tally) {
  const server = new Server({ name: "test-tally", version: "1.0.0" }, { capabilities: { tools: {} } });
  registerTallyTools(server, tally);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

function parseToolJson(result) {
  assert.ok(result.content?.[0]?.text, "Expected text content from tool response");
  return JSON.parse(result.content[0].text);
}

const GROUPS = '<ENVELOPE><BODY><DATA><COLLECTION><GROUP NAME="Current Assets"><PARENT>Primary</PARENT></GROUP><GROUP NAME="Bank Accounts"><PARENT>Current Assets</PARENT></GROUP><GROUP NAME="Cash-in-Hand"><PARENT>Current Assets</PARENT></GROUP></COLLECTION></DATA></BODY></ENVELOPE>';

/** Answers the small queries the audit summary is built from; anything heavier fails the test. */
function auditBooks({ ledgers, vouchers = "", trialBalance }) {
  return xml => {
    if (xml.includes("MCP_Groups")) return GROUPS;
    if (xml.includes("MCP_LedgerNames")) return `<ENVELOPE>${ledgers.map(([name, parent]) => `<FNAME>${name}</FNAME><FPARENT>${parent}</FPARENT>`).join("")}</ENVELOPE>`;
    if (xml.includes("MCP_VoucherSummary")) return `<ENVELOPE>${vouchers}</ENVELOPE>`;
    if (xml.includes("Trial Balance")) {
      assert.match(xml, /<EXPLODEFLAG>No<\/EXPLODEFLAG>/);
      return trialBalance();
    }
    const ledger = ledgers.find(([name]) => xml.includes(`"${name}"`));
    if (!ledger || xml.includes("<ID>MCP_Ledgers</ID>")) throw new Error("Unexpected query in the audit summary");
    const [name, parent, opening = "0.00", closing = "0.00"] = ledger;
    return `<ENVELOPE><FNAME>${name}</FNAME><FPARENT>${parent}</FPARENT><FOPBAL>${opening}</FOPBAL><FCLBAL>${closing}</FCLBAL></ENVELOPE>`;
  };
}
const voucherRow = (id, date, type, party) => `<FMID>${id}</FMID><FDATE>${date}</FDATE><FVTYPE>${type}</FVTYPE><FPARTY>${party}</FPARTY>`;
const tbRow = (name, dr, cr) => `<DSPACCNAME><DSPDISPNAME>${name}</DSPDISPNAME></DSPACCNAME><DSPACCINFO><DSPCLDRAMT><DSPCLDRAMTA>${dr}</DSPCLDRAMTA></DSPCLDRAMT><DSPCLCRAMT><DSPCLCRAMTA>${cr}</DSPCLCRAMTA></DSPCLCRAMT></DSPACCINFO>`;

const isWrite = xml => /<TALLYREQUEST>Import Data<\/TALLYREQUEST>/.test(xml);

// ============================================================================
// 1. Tool Registration & Schema Invariants
// ============================================================================
test("1. All 26 Tally tools are registered with unique names, annotations, and additionalProperties: false", async t => {
  const tally = fakeClient(() => "<ENVELOPE/>");
  const client = await connect(t, tally);
  const { tools } = await client.listTools();

  assert.equal(tools.length, 26);
  assert.equal(new Set(tools.map(tool => tool.name)).size, 26);

  for (const tool of tools) {
    assert.ok(tool.annotations, `Missing annotations on ${tool.name}`);
    assert.equal(tool.inputSchema.additionalProperties, false, `Missing additionalProperties: false on ${tool.name}`);
    for (const union of ["oneOf", "anyOf", "allOf"]) assert.ok(!(union in tool.inputSchema), `${tool.name} publishes top-level ${union}, which Claude Code drops`);
  }

  const byName = new Map(tools.map(tool => [tool.name, tool]));

  const auditSummary = byName.get("tally_get_contractor_audit_summary");
  assert.ok(auditSummary);
  assert.deepEqual(auditSummary.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  });

  const alterLedger = byName.get("tally_alter_ledger");
  assert.ok(alterLedger);
  assert.deepEqual(alterLedger.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  });

  const reclassify = byName.get("tally_reclassify_ledger_batch");
  assert.ok(reclassify);
  assert.deepEqual(reclassify.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false
  });
  assert.equal(reclassify.inputSchema.properties.vouchers.items.additionalProperties, false);

  assert.ok(byName.has("tally_alter_voucher"));
});

// ============================================================================
// 2. tally_get_ledgers, tally_get_groups, tally_find_vouchers, tally_get_stock_items
// ============================================================================
test("2a. getLedgersXml emits non-wildcard MCP_Ledgers Collection with quoted group filter and dates", () => {
  const xmlAll = TdlTemplates.getLedgersXml(undefined, "DEMO CONTRACTOR", {
    fromDate: "2025-04-01",
    toDate: "2026-03-31"
  });
  assert.match(xmlAll, /<TYPE>Collection<\/TYPE>/);
  assert.match(xmlAll, /<ID>MCP_Ledgers<\/ID>/);
  assert.doesNotMatch(xmlAll, /All Ledgers/);
  assert.doesNotMatch(xmlAll, /\*/);
  assert.match(xmlAll, /<SVFROMDATE TYPE="Date">20250401<\/SVFROMDATE>/);
  assert.match(xmlAll, /<SVTODATE TYPE="Date">20260331<\/SVTODATE>/);

  const xmlFiltered = TdlTemplates.getLedgersXml('Sundry Debtors "Local"', "Demo");
  assert.match(xmlFiltered, /\$\$IsBelongsTo:"Sundry Debtors \\&quot;Local\\&quot;"/);
  assert.match(xmlFiltered, /<FILTERS>MCP_GroupFilter<\/FILTERS>/);
});

test("2b. tally_get_ledgers normalizes both COLLECTION.LEDGER and IMPORTDATA.REQUESTDATA.TALLYMESSAGE", async t => {
  let mode = "collection";
  const tally = fakeClient(xml => {
    if (xml.includes("MCP_Groups")) return GROUPS;
    if (xml.includes("MCP_LedgerNames")) return "<ENVELOPE><FNAME>Cash</FNAME><FPARENT>Cash-in-Hand</FPARENT><FNAME>State Bank of India</FNAME><FPARENT>Bank Accounts</FPARENT></ENVELOPE>";
    if (mode === "collection") {
      return `
        <ENVELOPE>
          <BODY><DATA><COLLECTION>
            <LEDGER NAME="Cash">
              <NAME>Cash</NAME>
              <PARENT>Cash-in-Hand</PARENT>
              <OPENINGBALANCE>-3500.00</OPENINGBALANCE>
              <DEBITTOTALS>15183985.00</DEBITTOTALS>
              <CREDITTOTALS>15271343.39</CREDITTOTALS>
              <CLOSINGBALANCE>87358.39</CLOSINGBALANCE>
            </LEDGER>
            <LEDGER NAME="State Bank of India">
              <NAME>State Bank of India</NAME>
              <PARENT>Bank Accounts</PARENT>
              <OPENINGBALANCE>-73556.52</OPENINGBALANCE>
              <DEBITTOTALS>15183985.00</DEBITTOTALS>
              <CREDITTOTALS>15097940.05</CREDITTOTALS>
              <CLOSINGBALANCE>-159601.47</CLOSINGBALANCE>
              <INCOMETAXNUMBER>ABCDE1234F</INCOMETAXNUMBER>
              <PARTYGSTIN>32ABCDE1234F1Z5</PARTYGSTIN>
              <ISTDSAPPLICABLE>Yes</ISTDSAPPLICABLE>
              <TDSDEDUCTEETYPE>Individual/HUF - Resident</TDSDEDUCTEETYPE>
              <BANKDETAILS.LIST>
                <ACCOUNTNUMBER>00000012345</ACCOUNTNUMBER>
                <IFSCCODE>SBIN0001234</IFSCCODE>
              </BANKDETAILS.LIST>
            </LEDGER>
          </COLLECTION></DATA></BODY>
        </ENVELOPE>
      `;
    }
    return `
      <ENVELOPE>
        <BODY><IMPORTDATA><REQUESTDATA>
          <TALLYMESSAGE>
            <LEDGER NAME="Sample Client">
              <PARENT>Sundry Debtors</PARENT>
              <OPENINGBALANCE>0.00</OPENINGBALANCE>
              <CLOSINGBALANCE>-50000.00</CLOSINGBALANCE>
              <ISTDSAPPLICABLE>No</ISTDSAPPLICABLE>
            </LEDGER>
          </TALLYMESSAGE>
        </REQUESTDATA></IMPORTDATA></BODY>
      </ENVELOPE>
    `;
  });
  const client = await connect(t, tally);

  const res1 = parseToolJson(await client.callTool({
    name: "tally_get_ledgers",
    arguments: { groupName: "Current Assets", includeDetails: true, fromDate: "20250401", toDate: "20260331" }
  }));
  assert.equal(res1.success, true);
  assert.equal(res1.count, 2);
  assert.equal(res1.ledgers[0].opening, 3500);
  assert.equal(res1.ledgers[0].openingType, "Dr");
  assert.equal(res1.ledgers[0].closing, 87358.39);
  assert.equal(res1.ledgers[0].closingType, "Cr");
  assert.equal(res1.ledgers[1].pan, "ABCDE1234F");
  assert.equal(res1.ledgers[1].gstin, "32ABCDE1234F1Z5");
  assert.equal(res1.ledgers[1].isTdsApplicable, true);
  assert.equal(res1.ledgers[1].bankAccountNumber, "00000012345");
  assert.equal(res1.ledgers[1].ifscCode, "SBIN0001234");
  assert.equal(res1.raw, undefined);

  mode = "importdata";
  const res2 = parseToolJson(await client.callTool({ name: "tally_get_ledgers", arguments: { groupName: "Current Assets", includeDetails: true } }));
  assert.equal(res2.success, true);
  assert.equal(res2.count, 1);
  assert.equal(res2.ledgers[0].name, "Sample Client");
  assert.equal(res2.ledgers[0].parent, "Sundry Debtors");
  assert.equal(res2.ledgers[0].closingType, "Dr");
});

test("2c. tally_get_groups parses IMPORTDATA.REQUESTDATA.TALLYMESSAGE[].GROUP and COLLECTION.GROUP", async t => {
  let mode = "importdata";
  const tally = fakeClient(() => {
    if (mode === "importdata") {
      return `
        <ENVELOPE>
          <BODY><IMPORTDATA><REQUESTDATA>
            <TALLYMESSAGE>
              <GROUP NAME="Bank Accounts">
                <PARENT>Current Assets</PARENT>
                <ISREVENUE>No</ISREVENUE>
                <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              </GROUP>
            </TALLYMESSAGE>
            <TALLYMESSAGE>
              <GROUP NAME="Direct Incomes">
                <PARENT>Primary</PARENT>
                <ISREVENUE>Yes</ISREVENUE>
                <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              </GROUP>
            </TALLYMESSAGE>
          </REQUESTDATA></IMPORTDATA></BODY>
        </ENVELOPE>
      `;
    }
    return `
      <ENVELOPE>
        <BODY><DATA><COLLECTION>
          <GROUP NAME="Capital Account">
            <PARENT>Primary</PARENT>
            <ISREVENUE>No</ISREVENUE>
            <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
          </GROUP>
        </COLLECTION></DATA></BODY>
      </ENVELOPE>
    `;
  });
  const client = await connect(t, tally);

  const res1 = parseToolJson(await client.callTool({ name: "tally_get_groups", arguments: {} }));
  assert.equal(res1.success, true);
  assert.equal(res1.count, 2);
  assert.deepEqual(res1.groups[0], { name: "Bank Accounts", parent: "Current Assets", isRevenue: false, isDeemedPositive: true });
  assert.deepEqual(res1.groups[1], { name: "Direct Incomes", parent: "Primary", isRevenue: true, isDeemedPositive: false });

  mode = "collection";
  const res2 = parseToolJson(await client.callTool({ name: "tally_get_groups", arguments: {} }));
  assert.equal(res2.count, 1);
  assert.equal(res2.groups[0].name, "Capital Account");
});

test("2d. tally_find_vouchers with only dates is the day book, and enforces the period itself", async t => {
  const row = (id, date, type, amount) => `<FDATE>${date}</FDATE><FVTYPE>${type}</FVTYPE><FVNO>${id}</FVNO><FMID>${id}</FMID><FAMT>${amount}</FAMT><FNARR>Entry ${id}</FNARR>`;
  // Tally ignored the period in some queries: voucher 9 is outside it.
  const tally = fakeClient(() => `<ENVELOPE>${row(1, "1-May-25", "Journal", "-100.10")}${row(9, "1-Apr-25", "Journal", "-999.00")}${row(2, "2-May-25", "Receipt", "250.20")}${row(3, "31-May-25", "Payment", "500.00")}</ENVELOPE>`);
  const client = await connect(t, tally);
  const args = { fromDate: "20250501", toDate: "20250531", limit: 2 };
  const first = parseToolJson(await client.callTool({ name: "tally_find_vouchers", arguments: args }));
  assert.equal(first.total, 3);
  assert.equal(first.totalAmount, 850.3);
  assert.deepEqual(first.vouchers.map(v => v.masterId), ["1", "2"]);
  assert.equal(first.truncated, true);
  assert.equal(first.nextOffset, 2);
  const rest = parseToolJson(await client.callTool({ name: "tally_find_vouchers", arguments: { ...args, offset: first.nextOffset } }));
  assert.deepEqual(rest.vouchers.map(v => v.masterId), ["3"]);
  assert.equal(rest.truncated, false);
  assert.equal(rest.nextOffset, undefined);
});

test("2e. tally_get_stock_items handles empty company cleanly and parses STOCKITEM collections", async t => {
  let mode = "empty";
  const tally = fakeClient(() => {
    if (mode === "empty") return `<ENVELOPE></ENVELOPE>`;
    if (mode === "collection") {
      return `
        <ENVELOPE><BODY><DATA><COLLECTION>
          <STOCKITEM NAME="Cement Bags">
            <PARENT>Raw Materials</PARENT>
            <BASEUNITS>Bags</BASEUNITS>
            <OPENINGBALANCE>10 Bags</OPENINGBALANCE>
            <CLOSINGBALANCE>25 Bags</CLOSINGBALANCE>
            <CLOSINGRATE>400.00/Bags</CLOSINGRATE>
            <CLOSINGVALUE>-10000.00</CLOSINGVALUE>
          </STOCKITEM>
        </COLLECTION></DATA></BODY></ENVELOPE>
      `;
    }
    return `
      <ENVELOPE><BODY><IMPORTDATA><REQUESTDATA><TALLYMESSAGE>
        <STOCKITEM NAME="Steel TMT"><PARENT>Primary</PARENT><BASEUNITS>Kg</BASEUNITS><CLOSINGBALANCE>100 Kg</CLOSINGBALANCE><CLOSINGVALUE>6500</CLOSINGVALUE></STOCKITEM>
      </TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>
    `;
  });
  const client = await connect(t, tally);

  const emptyRes = parseToolJson(await client.callTool({ name: "tally_get_stock_items", arguments: {} }));
  assert.deepEqual(emptyRes, { success: true, total: 0, count: 0, truncated: false, stockItems: [] });

  mode = "collection";
  const colRes = parseToolJson(await client.callTool({ name: "tally_get_stock_items", arguments: {} }));
  assert.equal(colRes.count, 1);
  assert.equal(colRes.stockItems[0].name, "Cement Bags");
  assert.equal(colRes.stockItems[0].closingValue, 10000);

  mode = "import";
  const impRes = parseToolJson(await client.callTool({ name: "tally_get_stock_items", arguments: {} }));
  assert.equal(impRes.count, 1);
  assert.equal(impRes.stockItems[0].name, "Steel TMT");
});

// ============================================================================
// 3. tally_find_vouchers Performance & Parsing Fixes
// ============================================================================
test("3. findVouchersXml removes AllLedgerEntries.* wildcard, uses one-sided FAMT, and handles self-closing <FNARR/> and pagination", async t => {
  const queryXml = TdlTemplates.findVouchersXml({
    ledgerName: "Cash",
    voucherType: "Journal",
    fromDate: "20250401",
    toDate: "20260331",
    narrationContains: "NEFT",
    companyName: "Demo"
  });

  assert.match(queryXml, /<ID>FindVchReport<\/ID>/);
  assert.match(queryXml, /<COLLECTION NAME="FindVchCollection">/);
  assert.doesNotMatch(queryXml, /AllLedgerEntries\.\*/);
  assert.doesNotMatch(queryXml, /\*/);
  assert.doesNotMatch(queryXml, /\$\$CollAmtTotal/);
  assert.match(queryXml, /\$\$FilterAmtTotal:AllLedgerEntries:IsPositiveEntry:\$Amount/);
  assert.match(queryXml, /\$\$FilterCount:AllLedgerEntries:IsLedgerMatching > 0/);
  assert.match(queryXml, /NAME="FDate"/);
  assert.match(queryXml, /NAME="FVType"/);
  assert.match(queryXml, /NAME="FVNo"/);
  assert.match(queryXml, /NAME="FMID"/);
  assert.match(queryXml, /NAME="FAmt"/);
  assert.match(queryXml, /NAME="FNarr"/);

  const tally = fakeClient(() => `
    <ENVELOPE>
      <FDATE>20250401</FDATE><FVTYPE>Journal</FVTYPE><FVNO>1</FVNO><FMID>101</FMID><FAMT>-5000.00</FAMT><FNARR/><FALTERID>501</FALTERID><FPARTY>Cash</FPARTY>
      <FDATE>20250402</FDATE><FVTYPE>Journal</FVTYPE><FVNO>2</FVNO><FMID>102</FMID><FAMT>12500.00</FAMT><FNARR>NEFT SAMPLE CLIENT</FNARR><FALTERID>502</FALTERID><FPARTY>State Bank of India</FPARTY>
      <FDATE>20250403</FDATE><FVTYPE>Journal</FVTYPE><FVNO>3</FVNO><FMID>103</FMID><FAMT>-750.00</FAMT><FNARR/><FALTERID>503</FALTERID><FPARTY>Cash</FPARTY>
    </ENVELOPE>
  `);
  const client = await connect(t, tally);

  const allRes = parseToolJson(await client.callTool({
    name: "tally_find_vouchers",
    arguments: { ledgerName: "Cash", fromDate: "20250401", toDate: "20260331" }
  }));
  assert.equal(allRes.total, 3);
  assert.equal(allRes.count, 3);
  assert.equal(allRes.truncated, false);
  assert.deepEqual(allRes.vouchers.map(v => v.narration), ["", "NEFT SAMPLE CLIENT", ""]);
  assert.deepEqual(allRes.vouchers.map(v => v.masterId), ["101", "102", "103"]);

  const paged = parseToolJson(await client.callTool({
    name: "tally_find_vouchers",
    arguments: { ledgerName: "Cash", limit: 1, offset: 1 }
  }));
  assert.equal(paged.total, 3);
  assert.equal(paged.count, 1);
  assert.equal(paged.truncated, true);
  assert.equal(paged.vouchers[0].masterId, "102");
  assert.equal(paged.vouchers[0].narration, "NEFT SAMPLE CLIENT");
});

// ============================================================================
// 4. Structured TB / BS / P&L / Ledger Balance
// ============================================================================
test("4a. tally_get_trial_balance preserves explode=true default, passes DSPSHOWOPENING/TRANS, and extracts structured rows", async t => {
  const defaultTbXml = TdlTemplates.getTrialBalanceXml({ fromDate: "20250401", toDate: "20260331" }, "Demo");
  assert.match(defaultTbXml, /<EXPLODEFLAG>Yes<\/EXPLODEFLAG>/);
  assert.doesNotMatch(defaultTbXml, /<DSPSHOWOPENING>/);
  assert.doesNotMatch(defaultTbXml, /<DSPSHOWTRANS>/);

  const tally = fakeClient(xml => xml.includes("MCP_Groups") ? GROUPS : `
    <ENVELOPE>
      <DSPACCNAME><DSPDISPNAME>Bank Accounts</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPOPDR><DSPDRAMTA>-73556.52</DSPDRAMTA></DSPOPDR>
        <DSPOPCR><DSPCRAMTA>0.00</DSPCRAMTA></DSPOPCR>
        <DSPTRANS><DSPDRAMTA>-15183985.00</DSPDRAMTA><DSPCRAMTA>15097940.05</DSPCRAMTA></DSPTRANS>
        <DSPCLDR><DSPDRAMTA>-160914.91</DSPDRAMTA></DSPCLDR>
        <DSPCLCR><DSPCRAMTA>0.00</DSPCRAMTA></DSPCLCR>
      </DSPACCINFO>
      <DSPACCNAME><DSPDISPNAME>Cash-in-Hand</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPOPDR><DSPDRAMTA>0.00</DSPDRAMTA></DSPOPDR>
        <DSPOPCR><DSPCRAMTA>0.00</DSPCRAMTA></DSPOPCR>
        <DSPTRANS><DSPDRAMTA>-15097940.05</DSPDRAMTA><DSPCRAMTA>15185298.44</DSPCRAMTA></DSPTRANS>
        <DSPCLDR><DSPDRAMTA>0.00</DSPDRAMTA></DSPCLDR>
        <DSPCLCR><DSPCRAMTA>87358.39</DSPCRAMTA></DSPCLCR>
      </DSPACCINFO>
      <DSPACCNAME><DSPDISPNAME>Difference in Opening Balances</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPOPDR><DSPDRAMTA>0.00</DSPDRAMTA></DSPOPDR>
        <DSPOPCR><DSPCRAMTA>73556.52</DSPCRAMTA></DSPOPCR>
        <DSPTRANS><DSPDRAMTA>0.00</DSPDRAMTA><DSPCRAMTA>0.00</DSPCRAMTA></DSPTRANS>
        <DSPCLDR><DSPDRAMTA>0.00</DSPDRAMTA></DSPCLDR>
        <DSPCLCR><DSPCRAMTA>73556.52</DSPCRAMTA></DSPCLCR>
      </DSPACCINFO>
    </ENVELOPE>
  `);
  const client = await connect(t, tally);

  const res = parseToolJson(await client.callTool({
    name: "tally_get_trial_balance",
    arguments: { fromDate: "20250401", toDate: "20260331", includeOpening: true, includeTransactions: true }
  }));

  assert.match(tally.calls[0].xml, /<EXPLODEFLAG>Yes<\/EXPLODEFLAG>/);
  assert.match(tally.calls[0].xml, /<DSPSHOWOPENING>Yes<\/DSPSHOWOPENING>/);
  assert.match(tally.calls[0].xml, /<DSPSHOWTRANS>Yes<\/DSPSHOWTRANS>/);

  assert.equal(res.success, true);
  assert.equal(res.report, undefined);
  assert.equal(res.rows.length, 3);
  assert.deepEqual(res.rows[0], {
    name: "Bank Accounts",
    group: true,
    openingDr: 73556.52,
    debit: 15183985,
    credit: 15097940.05,
    closingDr: 160914.91
  });
  assert.equal(res.rows[1].closingCr, 87358.39);
  assert.equal(res.differenceInOpeningBalances, 73556.52);
});

test("4b. tally_get_balance_sheet and tally_get_profit_and_loss return compact structured sections", async t => {
  const tally = fakeClient(xml => {
    if (xml.includes("Balance Sheet")) {
      return `
        <ENVELOPE>
          <BSNAME><DSPACCNAME><DSPDISPNAME>Capital Account</DSPDISPNAME></DSPACCNAME></BSNAME>
          <BSAMT><BSSUBAMT>0.00</BSSUBAMT><BSMAINAMT>0.00</BSMAINAMT></BSAMT>
          <BSNAME><DSPACCNAME><DSPDISPNAME>Difference in Opening Balances</DSPDISPNAME></DSPACCNAME></BSNAME>
          <BSAMT><BSSUBAMT>0.00</BSSUBAMT><BSMAINAMT>73556.52</BSMAINAMT></BSAMT>
          <BSNAME><DSPACCNAME><DSPDISPNAME>Current Assets</DSPDISPNAME></DSPACCNAME></BSNAME>
          <BSAMT><BSSUBAMT>0.00</BSSUBAMT><BSMAINAMT>-73556.52</BSMAINAMT></BSAMT>
        </ENVELOPE>
      `;
    }
    if (xml.includes("20240401")) {
      return `
        <ENVELOPE>
          <PLNAME><DSPACCNAME><DSPDISPNAME>Direct Expenses</DSPDISPNAME></DSPACCNAME></PLNAME>
          <PLAMT><PLSUBAMT>0.00</PLSUBAMT><PLMAINAMT>-200000.00</PLMAINAMT></PLAMT>
          <PLNAME><DSPACCNAME><DSPDISPNAME>Direct Incomes</DSPDISPNAME></DSPACCNAME></PLNAME>
          <PLAMT><PLSUBAMT>0.00</PLSUBAMT><PLMAINAMT>120000.00</PLMAINAMT></PLAMT>
          <PLNAME><DSPACCNAME><DSPDISPNAME>Nett Loss</DSPDISPNAME></DSPACCNAME></PLNAME>
          <PLAMT><PLSUBAMT>0.00</PLSUBAMT><PLMAINAMT>80000.00</PLMAINAMT></PLAMT>
        </ENVELOPE>
      `;
    }
    return `
      <ENVELOPE>
        <PLNAME><DSPACCNAME><DSPDISPNAME>Direct Expenses</DSPDISPNAME></DSPACCNAME></PLNAME>
        <PLAMT><PLSUBAMT>0.00</PLSUBAMT><PLMAINAMT>-900000.00</PLMAINAMT></PLAMT>
        <PLNAME><DSPACCNAME><DSPDISPNAME>Direct Incomes</DSPDISPNAME></DSPACCNAME></PLNAME>
        <PLAMT><PLSUBAMT>0.00</PLSUBAMT><PLMAINAMT>1500000.00</PLMAINAMT></PLAMT>
        <PLNAME><DSPACCNAME><DSPDISPNAME>Nett Profit</DSPDISPNAME></DSPACCNAME></PLNAME>
        <PLAMT><PLSUBAMT>0.00</PLSUBAMT><PLMAINAMT>600000.00</PLMAINAMT></PLAMT>
      </ENVELOPE>
    `;
  });
  const client = await connect(t, tally);

  const bs = parseToolJson(await client.callTool({ name: "tally_get_balance_sheet", arguments: { toDate: "20260331" } }));
  assert.equal(bs.success, true);
  assert.equal(bs.report, undefined);
  assert.equal(bs.liabilities.length, 2);
  assert.equal(bs.assets.length, 1);
  assert.equal(bs.assets[0].name, "Current Assets");
  assert.equal(bs.assets[0].amount, 73556.52);
  assert.equal(bs.differenceInOpeningBalances, 73556.52);

  const pl = parseToolJson(await client.callTool({ name: "tally_get_profit_and_loss", arguments: { fromDate: "20250401", toDate: "20260331" } }));
  assert.equal(pl.success, true);
  assert.equal(pl.report, undefined);
  assert.equal(pl.expenses.length, 1);
  assert.equal(pl.income.length, 1);
  assert.equal(pl.netProfitOrLoss, 600000);

  const plLoss = parseToolJson(await client.callTool({ name: "tally_get_profit_and_loss", arguments: { fromDate: "20240401", toDate: "20250331" } }));
  assert.equal(plLoss.netProfitOrLoss, -80000);
});

test("4c. tally_get_ledger_balance outputs plain amounts with their Dr/Cr side", async t => {
  const tally = fakeClient(() => `
    <ENVELOPE>
      <FNAME>State Bank of India</FNAME>
      <FPARENT>Bank Accounts</FPARENT>
      <FOPBAL>73,556.52 Dr</FOPBAL>
      <FDRTOT>1,51,83,985.00 Dr</FDRTOT>
      <FCRTOT>1,50,97,940.05 Cr</FCRTOT>
      <FCLBAL>1,59,601.47 Dr</FCLBAL>
    </ENVELOPE>
  `);
  const client = await connect(t, tally);
  const res = parseToolJson(await client.callTool({ name: "tally_get_ledger_balance", arguments: { ledgerName: "State Bank of India" } }));

  assert.deepEqual(res, {
    success: true, asOnDate: "period open on Tally's screen", ledgerName: "State Bank of India", parentGroup: "Bank Accounts",
    opening: 73556.52, openingType: "Dr", debit: 15183985, credit: 15097940.05, closing: 159601.47, closingType: "Dr"
  });
});

// ============================================================================
// 5. tally_alter_ledger
// ============================================================================
test("5a. tally_alter_ledger fails preflight cleanly on missing ledger or missing openingBalanceType with zero writes", async t => {
  const tally = fakeClient(() => "<ENVELOPE/>");
  const client = await connect(t, tally);
  const res = await client.callTool({
    name: "tally_alter_ledger",
    arguments: { ledgerName: "Missing Ledger", openingBalance: 3500, openingBalanceType: "Dr" }
  });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /does not exist/);

  const missingSide = await client.callTool({
    name: "tally_alter_ledger",
    arguments: { ledgerName: "Cash", openingBalance: 3500 }
  });
  assert.equal(missingSide.isError, true);
  assert.match(missingSide.content[0].text, /openingBalanceType/);

  assert.equal(tally.calls.filter(c => isWrite(c.xml)).length, 0);
});

test("5b. tally_alter_ledger sign conventions, partial tag omission, dryRun preview, and post-alter rename verification", async t => {
  const drXml = TdlTemplates.alterLedgerXml({ ledgerName: "Cash", openingBalance: 3500, openingBalanceType: "Dr" }, "Demo");
  assert.match(drXml, /<OPENINGBALANCE>-3500\.00<\/OPENINGBALANCE>/);
  assert.doesNotMatch(drXml, /<PARENT>/);
  assert.doesNotMatch(drXml, /<PARTYGSTIN>/);
  assert.doesNotMatch(drXml, /<ISTDSAPPLICABLE>/);

  const crXml = TdlTemplates.alterLedgerXml({ ledgerName: "Capital Account", openingBalance: 77056.52, openingBalanceType: "Cr", pan: "ABCDE1234F" }, "Demo");
  assert.match(crXml, /<OPENINGBALANCE>77056\.52<\/OPENINGBALANCE>/);
  assert.match(crXml, /<INCOMETAXNUMBER>ABCDE1234F<\/INCOMETAXNUMBER>/);
  assert.doesNotMatch(crXml, /<NAME>/);

  let state = { name: "Cash Old", aliases: ["Petty & Till"], parent: "Cash-in-Hand", op: "0.00", cl: "-87358.39" };
  const tally = fakeClient(xml => {
    if (isWrite(xml)) {
      const parsed = tally.parseXmlString(xml);
      const ledger = parsed.ENVELOPE.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE.LEDGER;
      const names = ledger["LANGUAGENAME.LIST"]?.["NAME.LIST"]?.NAME;
      if (names) [state.name, ...state.aliases] = [names].flat();
      if (ledger.PARENT) state.parent = ledger.PARENT;
      if (ledger.OPENINGBALANCE !== undefined) state.op = ledger.OPENINGBALANCE;
      return "<RESPONSE><ALTERED>1</ALTERED><ERRORS>0</ERRORS></RESPONSE>";
    }
    if (xml.includes("<ID>LedgerAliases</ID>")) {
      const names = [state.name, ...state.aliases].map(name => `<NAME>${name.replace("&", "&amp;")}</NAME>`).join("");
      return `<ENVELOPE><LEDGER NAME="${state.name}"><LANGUAGENAME.LIST><NAME.LIST TYPE="String">${names}</NAME.LIST></LANGUAGENAME.LIST></LEDGER></ENVELOPE>`;
    }
    if (xml.includes(`"${state.name}"`)) {
      return `<ENVELOPE><FNAME>${state.name}</FNAME><FPARENT>${state.parent}</FPARENT><FOPBAL>${state.op}</FOPBAL><FCLBAL>${state.cl}</FCLBAL></ENVELOPE>`;
    }
    return "<ENVELOPE/>";
  });
  const client = await connect(t, tally);

  // dryRun: true emits zero writes
  const preview = parseToolJson(await client.callTool({
    name: "tally_alter_ledger",
    arguments: { ledgerName: "Cash Old", openingBalance: 3500, openingBalanceType: "Dr", dryRun: true }
  }));
  assert.equal(preview.dryRun, true);
  assert.equal(tally.calls.filter(c => isWrite(c.xml)).length, 0);

  // Default dryRun: false performs write + verifies under newName ?? ledgerName
  const applied = parseToolJson(await client.callTool({
    name: "tally_alter_ledger",
    arguments: { ledgerName: "Cash Old", newName: "Cash", openingBalance: 3500, openingBalanceType: "Dr" }
  }));
  assert.equal(applied.success, true);
  assert.equal(applied.altered, 1);
  assert.equal(applied.before.ledgerName, "Cash Old");
  assert.equal(applied.after.ledgerName, "Cash");
  assert.equal(applied.after.openingValue, -3500);
  assert.equal(applied.after.openingType, "Dr");
  assert.equal(applied.verification.openingMatches, true);
  assert.equal(tally.calls.filter(c => isWrite(c.xml)).length, 1);
  // Last query must have targeted the newName ("Cash")
  assert.match(tally.calls[tally.calls.length - 1].xml, /"Cash"/);
  assert.equal(applied.verification.nameMatches, true);
  assert.deepEqual(state.aliases, ["Petty & Till"]);
});

test("5c. tally_alter_ledger says when a rename needs the company reopened, fails one Tally did not save, and refuses a name another ledger uses", async t => {
  const balance = name => `<ENVELOPE><FNAME>${name}</FNAME><FPARENT>Suspense A/c</FPARENT><FOPBAL>0.00</FOPBAL><FCLBAL>-100.00</FCLBAL></ENVELOPE>`;
  let saved = "Old Name";
  const tally = fakeClient(xml => {
    if (isWrite(xml)) return "<RESPONSE><ALTERED>1</ALTERED><ERRORS>0</ERRORS></RESPONSE>";
    if (xml.includes("<ID>LedgerAliases</ID>")) return `<ENVELOPE><NAME.LIST TYPE="String"><NAME>${saved}</NAME></NAME.LIST></ENVELOPE>`;
    return balance(xml.includes('"Taken"') ? "Taken" : "Old Name");
  });
  const client = await connect(t, tally);

  const taken = await client.callTool({ name: "tally_alter_ledger", arguments: { ledgerName: "Old Name", newName: "Taken" } });
  assert.equal(taken.isError, true);
  assert.match(taken.content[0].text, /already used/);
  assert.equal(tally.calls.filter(c => isWrite(c.xml)).length, 0);

  const notSaved = await client.callTool({ name: "tally_alter_ledger", arguments: { ledgerName: "Old Name", newName: "New Name" } });
  assert.equal(notSaved.isError, true);
  assert.equal(JSON.parse(notSaved.content[0].text).verification.nameMatches, false);

  saved = "New Name";
  const renamed = parseToolJson(await client.callTool({ name: "tally_alter_ledger", arguments: { ledgerName: "Old Name", newName: "New Name" } }));
  assert.equal(renamed.success, true);
  assert.match(renamed.note, /until the company is shut and reopened/);
});

// ============================================================================
// 6. tally_reclassify_ledger_batch (reclassifyBankSuspenseBatch)
// ============================================================================
function setupReclassify({
  accepted = 2,
  timeout = false,
  wrongBalance = false,
  withBankAllocations = true
} = {}) {
  const client = new TallyClient({ host: "127.0.0.1", port: 1 });
  client.setDefaultCompany("Demo");
  const bankName = "State Bank of India";
  const vouchers = [
    // Credit Cash (Dr Bank / Cr Cash) in Apr 2025 -> Contract Receipt
    {
      MASTERID: "201",
      ALTERID: "1001",
      VOUCHERNUMBER: "J-1",
      DATE: "20250415",
      GUID: "guid-201",
      VOUCHERTYPENAME: "Journal",
      NARRATION: "NEFT SAMPLE CLIENT",
      PARTYLEDGERNAME: bankName,
      ISINVOICE: "No",
      "ALLLEDGERENTRIES.LIST": [
        {
          LEDGERNAME: bankName,
          AMOUNT: "-50000.00",
          ISDEEMEDPOSITIVE: "Yes",
          ...(withBankAllocations
            ? {
                "BANKALLOCATIONS.LIST": {
                  DATE: "20250415",
                  INSTRUMENTDATE: "20250415",
                  TRANSACTIONTYPE: "Inter Bank Transfer",
                  PAYMENTFAVOURING: "SAMPLE CLIENT",
                  AMOUNT: "-50000.00"
                }
              }
            : {})
        },
        {
          LEDGERNAME: "Cash",
          AMOUNT: "50000.00",
          ISDEEMEDPOSITIVE: "No"
        }
      ]
    },
    // Debit Cash (Dr Cash / Cr Bank) in Feb 2026 -> SBI Car Loan EMI (multi-month within same Indian FY!)
    {
      MASTERID: "202",
      ALTERID: "1002",
      VOUCHERNUMBER: "J-2",
      DATE: "20260210",
      GUID: "guid-202",
      VOUCHERTYPENAME: "Journal",
      NARRATION: "DIRECT DR 0000000012345 CAR LOAN",
      PARTYLEDGERNAME: bankName,
      ISINVOICE: "No",
      "ALLLEDGERENTRIES.LIST": [
        {
          LEDGERNAME: "Cash",
          AMOUNT: "-17800.00",
          ISDEEMEDPOSITIVE: "Yes"
        },
        {
          LEDGERNAME: bankName,
          AMOUNT: "17800.00",
          ISDEEMEDPOSITIVE: "No",
          ...(withBankAllocations
            ? {
                "BANKALLOCATIONS.LIST": {
                  DATE: "20260210",
                  TRANSACTIONTYPE: "Others",
                  AMOUNT: "17800.00"
                }
              }
            : {})
        }
      ]
    }
  ];

  const balances = {
    Cash: 32200, // e.g. net Cr before reclassification
    [bankName]: -105756.52,
    "Sample Client": 0,
    "SBI Car Loan": 0
  };
  const writes = [];

  client.sendXml = async xml => {
    if (xml.includes("<TALLYREQUEST>Import Data")) {
      writes.push(xml);
      const parsed = client.parseXmlString(xml);
      const msgs = parsed.ENVELOPE.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE;
      const rows = Array.isArray(msgs) ? msgs : [msgs];
      for (const row of rows.slice(0, accepted)) {
        const target = vouchers.find(v => v.MASTERID === row.VOUCHER["@_TAGVALUE"]);
        assert.ok(target);
        const newEntries = Array.isArray(row.VOUCHER["ALLLEDGERENTRIES.LIST"])
          ? row.VOUCHER["ALLLEDGERENTRIES.LIST"]
          : [row.VOUCHER["ALLLEDGERENTRIES.LIST"]];
        target["ALLLEDGERENTRIES.LIST"] = newEntries;
        target.ALTERID = String(Number(target.ALTERID) + 1);
        target.NARRATION = row.VOUCHER.NARRATION;

        if (target.MASTERID === "201") {
          balances.Cash -= 50000;
          balances["Sample Client"] += 50000;
        } else if (target.MASTERID === "202") {
          balances.Cash += 17800;
          balances["SBI Car Loan"] -= 17800;
        }
      }
      if (timeout) throw new Error("HTTP timeout after partial import");
      const rawXml = `<RESPONSE><ALTERED>${Math.min(accepted, rows.length)}</ALTERED><ERRORS>${accepted < rows.length ? 1 : 0}</ERRORS></RESPONSE>`;
      return { rawXml, json: client.parseXmlString(rawXml) };
    }

    if (xml.includes("ScopedReplacementBalances")) {
      const ledgerNodes = Object.entries(balances).map(([name, val]) => ({
        "@_NAME": name,
        CLOSINGBALANCE: { "#text": String(val + (wrongBalance && name === "Cash" && writes.length > 0 ? 1 : 0)), "@_TYPE": "Amount" }
      }));
      return { rawXml: "", json: { ENVELOPE: { BODY: { DATA: { COLLECTION: { LEDGER: ledgerNodes } } } } } };
    }

    return { rawXml: "", json: { ENVELOPE: { BODY: { DATA: { COLLECTION: { VOUCHER: structuredClone(vouchers) } } } } } };
  };

  const baseInput = () => ({
    fromLedger: "Cash",
    counterpartyBankLedger: bankName,
    fromDate: "20250401",
    toDate: "20260331",
    expectedTotal: 67800,
    vouchers: [
      {
        masterId: "201",
        date: "20250415",
        voucherNumber: "J-1",
        expectedAlterId: "1001",
        amount: 50000,
        toLedger: "Sample Client",
        side: "credit"
      },
      {
        masterId: "202",
        date: "20260210",
        voucherNumber: "J-2",
        expectedAlterId: "1002",
        amount: 17800,
        toLedger: "SBI Car Loan",
        side: "debit",
        narrationAppend: "EMI-11"
      }
    ]
  });

  return { client, vouchers, balances, writes, baseInput };
}

test("6a. tally_reclassify_ledger_batch defaults to dryRun: true with 0 writes", async t => {
  const { client, writes, baseInput } = setupReclassify();
  const mcpClient = await connect(t, client);

  const result = parseToolJson(await mcpClient.callTool({
    name: "tally_reclassify_ledger_batch",
    arguments: baseInput()
  }));

  assert.equal(result.success, true);
  assert.equal(result.dryRun, true);
  assert.equal(result.count, 2);
  assert.equal(result.total, 67800);
  assert.equal(writes.length, 0);
});

test("6b. tally_reclassify_ledger_batch handles mixed debit+credit across single FY, preserves BANKALLOCATIONS.LIST, checks narration and balances", async t => {
  const { client, vouchers, writes, baseInput } = setupReclassify();
  const mcpClient = await connect(t, client);

  const result = parseToolJson(await mcpClient.callTool({
    name: "tally_reclassify_ledger_batch",
    arguments: {
      ...baseInput(),
      dryRun: false,
      expectedBalances: {
        Cash: 32200,
        "State Bank of India": -105756.52,
        "Sample Client": 0,
        "SBI Car Loan": 0
      }
    }
  }));

  assert.equal(writes.length, 1);
  assert.equal(result.success, true);
  assert.equal(result.retrySafe, false);
  assert.equal(result.countVerified, 2);
  assert.equal(result.verifiedTotal, 67800);
  assert.equal(result.balanceMatches, true);
  assert.deepEqual(result.afterSignedBalances, {
    Cash: 0, // 32200 + (17800 debit - 50000 credit)
    "State Bank of India": -105756.52, // counterparty bank unchanged
    "Sample Client": 50000,
    "SBI Car Loan": -17800
  });
  assert.match(writes[0], /<BANKALLOCATIONS\.LIST>/);
  assert.equal(vouchers[0].NARRATION, "NEFT SAMPLE CLIENT");
  assert.equal(vouchers[1].NARRATION, "DIRECT DR 0000000012345 CAR LOAN | EMI-11");
  assert.ok(vouchers.every(v => v["ALLLEDGERENTRIES.LIST"].some(e => e.LEDGERNAME === "State Bank of India" && e["BANKALLOCATIONS.LIST"])));
});

test("6c. reclassifyBankSuspenseBatch rejects protected #134, stale ALTERID, ALTEREDBY, stale balances, duplicates, >100 items, non-distinct ledgers, and cross-FY", async () => {
  // Voucher #134 on 20250531
  {
    const { client, vouchers, writes, baseInput } = setupReclassify();
    vouchers[0].DATE = "20250531";
    vouchers[0].VOUCHERNUMBER = "134";
    const inp = baseInput();
    inp.vouchers[0].date = "20250531";
    inp.vouchers[0].voucherNumber = "134";
    await assert.rejects(reclassifyBankSuspenseBatch(client, "Demo", { ...inp, dryRun: false }), /protected/);
    assert.equal(writes.length, 0);
  }

  // Stale ALTERID and ALTEREDBY
  for (const mutate of [v => { v.ALTERID = "9999"; }, v => { v.ALTEREDBY = "User"; }]) {
    const { client, vouchers, writes, baseInput } = setupReclassify();
    mutate(vouchers[1]);
    await assert.rejects(reclassifyBankSuspenseBatch(client, "Demo", { ...baseInput(), dryRun: false }));
    assert.equal(writes.length, 0);
  }

  // Stale expectedBalances, duplicate masterIds, non-distinct ledgers, >100 items, cross-FY range
  const badPatches = [
    { expectedBalances: { Cash: 32201, "State Bank of India": -105756.52, "Sample Client": 0, "SBI Car Loan": 0 } },
    { vouchers: [setupReclassify().baseInput().vouchers[0], { ...setupReclassify().baseInput().vouchers[0], amount: 17800 }] },
    { counterpartyBankLedger: "Cash" },
    { toDate: "20260401" },
    {
      vouchers: Array.from({ length: 101 }, (_, i) => ({
        masterId: String(300 + i),
        date: "20250415",
        voucherNumber: `J-${i}`,
        expectedAlterId: "1",
        amount: 100,
        toLedger: "Expense",
        side: "debit"
      })),
      expectedTotal: 10100
    }
  ];

  for (const patch of badPatches) {
    const { client, writes, baseInput } = setupReclassify();
    await assert.rejects(reclassifyBankSuspenseBatch(client, "Demo", { ...baseInput(), ...patch, dryRun: false }));
    assert.equal(writes.length, 0);
  }

  // Distinct check against toLedger === counterpartyBankLedger
  {
    const { client, writes, baseInput } = setupReclassify();
    const inp = baseInput();
    inp.vouchers[0].toLedger = "State Bank of India";
    await assert.rejects(reclassifyBankSuspenseBatch(client, "Demo", { ...inp, dryRun: false }), /distinct/);
    assert.equal(writes.length, 0);
  }

  // Section 40A(3) >10000 to Cash credit and Section 269ST >=200000 to Cash debit rejections
  {
    const { client, vouchers, writes, baseInput } = setupReclassify();
    vouchers[0]["ALLLEDGERENTRIES.LIST"][1].LEDGERNAME = "Suspense";
    const inp = baseInput();
    inp.fromLedger = "Suspense";
    inp.vouchers[0].toLedger = "Cash";
    await assert.rejects(reclassifyBankSuspenseBatch(client, "Demo", { ...inp, dryRun: false }), /Section 40A\(3\)/);
    assert.equal(writes.length, 0);
  }
  {
    const { client, vouchers, writes, baseInput } = setupReclassify();
    vouchers[1]["ALLLEDGERENTRIES.LIST"][0].LEDGERNAME = "Suspense";
    vouchers[1]["ALLLEDGERENTRIES.LIST"][0].AMOUNT = "-200000.00";
    vouchers[1]["ALLLEDGERENTRIES.LIST"][1].AMOUNT = "200000.00";
    const inp = baseInput();
    inp.fromLedger = "Suspense";
    inp.vouchers[1].amount = 200000;
    inp.vouchers[1].toLedger = "Cash";
    inp.expectedTotal = 250000;
    inp.vouchers[0].toLedger = "Sample Client";
    vouchers[0]["ALLLEDGERENTRIES.LIST"][1].LEDGERNAME = "Suspense";
    await assert.rejects(reclassifyBankSuspenseBatch(client, "Demo", { ...inp, dryRun: false }), /Section 269ST/);
    assert.equal(writes.length, 0);
  }
});

test("6d. reclassifyBankSuspenseBatch returns retrySafe: false on partial/timeout failure or unexpected balance without retrying", async () => {
  for (const timeout of [false, true]) {
    const { client, writes, baseInput } = setupReclassify({ accepted: 1, timeout });
    const result = await reclassifyBankSuspenseBatch(client, "Demo", { ...baseInput(), dryRun: false });
    assert.equal(result.success, false);
    assert.equal(result.retrySafe, false);
    assert.equal(result.countVerified, 1);
    assert.equal(result.verifiedTotal, 50000);
    assert.deepEqual(result.results.map(r => r.status), ["verified", "unchanged"]);
    assert.equal(result.balanceMatches, true);
    assert.equal(writes.length, 1);
  }

  const { client, writes, baseInput } = setupReclassify({ wrongBalance: true });
  const badBal = await reclassifyBankSuspenseBatch(client, "Demo", { ...baseInput(), dryRun: false });
  assert.equal(badBal.success, false);
  assert.equal(badBal.retrySafe, false);
  assert.equal(badBal.balanceMatches, false);
  assert.equal(writes.length, 1);
});

// ============================================================================
// 7. tally_get_contractor_audit_summary
// ============================================================================
test("7a. tally_get_contractor_audit_summary counts more than 500 vouchers and flags audit defects", async t => {
  const vouchers = Array.from({ length: 600 }, (_, i) => voucherRow(i + 1, i < 400 ? "15-Apr-25" : "5-Dec-25", i < 550 ? "Journal" : "Contra", i < 500 ? "Cash" : "State Bank of India")).join("");
  const tally = fakeClient(auditBooks({
    ledgers: [["Cash", "Cash-in-Hand", "0.00", "87358.39"], ["State Bank of India", "Bank Accounts", "-73556.52", "-159601.47"]],
    vouchers,
    trialBalance: () => `<ENVELOPE>${tbRow("Current Assets", "-73556.52", "")}${tbRow("Difference in Opening Balances", "", "73556.52")}</ENVELOPE>`
  }));
  const client = await connect(t, tally);
  const res = parseToolJson(await client.callTool({
    name: "tally_get_contractor_audit_summary",
    arguments: { fromDate: "20250401", toDate: "20260331" }
  }));

  assert.ok(tally.calls.some(c => c.xml.includes("MCP_VoucherSummary")));

  assert.equal(res.success, true);
  assert.equal(res.openingBalanceCheck.isBalanced, false);
  assert.equal(res.openingBalanceCheck.differenceInOpeningBalances, 73556.52);
  assert.equal(res.cashInHandCheck.isNegativeCash, true);
  assert.equal(res.cashInHandCheck.cashAccounts[0].closing, 87358.39);
  assert.equal(res.cashInHandCheck.cashAccounts[0].closingType, "Cr");
  assert.equal(res.voucherSummary.totalVouchers, 600);
  assert.deepEqual(res.voucherSummary.byMonth, { "2025-04": 400, "2025-12": 200 });
  assert.equal(res.voucherSummary.byVoucherType.Journal, 550);
  assert.equal(res.voucherSummary.byVoucherType.Contra, 50);
  assert.equal(res.voucherSummary.blanketSuspenseFlag, true);
  assert.equal(res.statutoryLedgers.tdsReceivable.present, false);
  assert.equal(res.statutoryLedgers.gstLedgers.present, false);
  assert.equal(res.statutoryLedgers.capitalAccount.present, false);
  assert.equal(res.statutoryLedgers.loans.present, false);
  assert.ok(res.auditFlags.includes("OPENING_IMBALANCE"));
  assert.ok(res.auditFlags.includes("NEGATIVE_CASH_IN_HAND"));
  assert.ok(res.auditFlags.includes("HIGH_JOURNAL_CONCENTRATION"));
  assert.ok(res.auditFlags.includes("MISSING_STATUTORY_LEDGERS"));
});

const CLEAN_LEDGERS = [
  ["Cash", "Cash-in-Hand", "-3500.00", "-5000.00"], ["State Bank of India", "Bank Accounts", "-73556.52", "-150000.00"],
  ["Capital Account", "Capital Account"], ["TDS Receivable 194C", "Current Assets"], ["Contract Receipts", "Direct Incomes"]
];

test("7b. tally_get_contractor_audit_summary returns zero auditFlags on compliant contractor books", async t => {
  const tally = fakeClient(auditBooks({
    ledgers: CLEAN_LEDGERS,
    vouchers: voucherRow(1, "10-Apr-25", "Receipt", "Customer A") + voucherRow(2, "12-Apr-25", "Payment", "Subcontractor A"),
    trialBalance: () => `<ENVELOPE>${tbRow("Current Assets", "-155000.00", "")}${tbRow("Capital Account", "", "155000.00")}</ENVELOPE>`
  }));
  const client = await connect(t, tally);
  const res = parseToolJson(await client.callTool({ name: "tally_get_contractor_audit_summary", arguments: {} }));

  assert.equal(res.openingBalanceCheck.isBalanced, true);
  assert.equal(res.cashInHandCheck.isNegativeCash, false);
  assert.equal(res.bankAccounts[0].closing, 150000);
  assert.deepEqual(res.auditFlags, []);
});

// ============================================================================
// 8. TallyClient Timeout Configurability
// ============================================================================
test("8. TallyClient defaults timeoutMs to 60000, supports constructor & per-call overrides, and honors TALLY_TIMEOUT_MS env", { timeout: 15000 }, async () => {
  const defaultClient = new TallyClient({ host: "127.0.0.1", port: 9000 });
  assert.equal(defaultClient.getTimeoutMs(), 60000);

  const customClient = new TallyClient({ host: "127.0.0.1", port: 9000, timeoutMs: 25000 });
  assert.equal(customClient.getTimeoutMs(), 25000);

  const seenTimeouts = [];
  customClient.client = {
    defaults: { baseURL: "http://127.0.0.1:9000" },
    post: async (_url, _body, config) => {
      seenTimeouts.push(config.timeout);
      return { data: "<ENVELOPE><OK>1</OK></ENVELOPE>" };
    }
  };

  await customClient.sendRawXml("<ENVELOPE/>");
  await customClient.sendRawXml("<ENVELOPE/>", 45000);
  await customClient.sendXml("<ENVELOPE><HEADER><TALLYREQUEST>Export</TALLYREQUEST></HEADER></ENVELOPE>");
  await customClient.sendXml("<ENVELOPE><HEADER><TALLYREQUEST>Export</TALLYREQUEST></HEADER></ENVELOPE>", { timeoutMs: 90000 });

  assert.deepEqual(seenTimeouts, [25000, 45000, 25000, 90000]);

  // Verify TALLY_TIMEOUT_MS env override works in built entrypoint
  const client = new Client({ name: "env-timeout-check", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("packages/tally-server/dist/index.js")],
    env: { ...process.env, TALLY_TIMEOUT_MS: "75000" },
    stderr: "pipe"
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 26);
  } finally {
    await client.close();
  }
});

// ============================================================================
// 9. Gate 2 Challenger Regression Tests
// ============================================================================
test("9a. reclassifyBankSuspenseBatch handles mixed-case toLedger across batch items with canonical balance shifts", async () => {
  const { client, vouchers, balances, writes, baseInput } = setupReclassify();
  // Make both vouchers debit-side cash withdrawals to "Office Expenses" vs "office expenses"
  vouchers[0]["ALLLEDGERENTRIES.LIST"] = [
    { LEDGERNAME: "Cash", AMOUNT: "-100.00", ISDEEMEDPOSITIVE: "Yes" },
    { LEDGERNAME: "State Bank of India", AMOUNT: "100.00", ISDEEMEDPOSITIVE: "No" }
  ];
  vouchers[1]["ALLLEDGERENTRIES.LIST"] = [
    { LEDGERNAME: "Cash", AMOUNT: "-200.00", ISDEEMEDPOSITIVE: "Yes" },
    { LEDGERNAME: "State Bank of India", AMOUNT: "200.00", ISDEEMEDPOSITIVE: "No" }
  ];
  balances["Office Expenses"] = 0;

  const baseSendXml = client.sendXml;
  client.sendXml = async xml => {
    if (xml.includes("<TALLYREQUEST>Import Data")) {
      writes.push(xml);
      const parsed = client.parseXmlString(xml);
      const msgs = parsed.ENVELOPE.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE;
      const rows = Array.isArray(msgs) ? msgs : [msgs];
      for (const row of rows) {
        const target = vouchers.find(v => v.MASTERID === row.VOUCHER["@_TAGVALUE"]);
        assert.ok(target);
        target["ALLLEDGERENTRIES.LIST"] = row.VOUCHER["ALLLEDGERENTRIES.LIST"];
        target.ALTERID = String(Number(target.ALTERID) + 1);
        target.NARRATION = row.VOUCHER.NARRATION;
      }
      balances.Cash += 300;
      balances["Office Expenses"] -= 300;
      const rawXml = `<RESPONSE><ALTERED>${rows.length}</ALTERED><ERRORS>0</ERRORS></RESPONSE>`;
      return { rawXml, json: client.parseXmlString(rawXml) };
    }
    return baseSendXml(xml);
  };

  const inp = baseInput();
  inp.expectedTotal = 300;
  inp.vouchers[0] = { ...inp.vouchers[0], amount: 100, side: "debit", toLedger: "Office Expenses" };
  inp.vouchers[1] = { ...inp.vouchers[1], amount: 200, side: "debit", toLedger: "office expenses" };

  const result = await reclassifyBankSuspenseBatch(client, "Demo", { ...inp, dryRun: false });
  assert.equal(writes.length, 1);
  assert.equal(result.success, true);
  assert.equal(result.balanceMatches, true);
  assert.equal(result.afterSignedBalances["Office Expenses"], -300);
  assert.equal(result.expectedSignedBalances["Office Expenses"], -300);
  assert.equal(result.afterSignedBalances.Cash, 32500);
});

test("9b. parseTrialBalanceReport preserves transaction totals with empty <DSPCLDR/>/<DSPCLCR/> and parses nested DSPOPAMTA/DSPCLAMTA", () => {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  const parsed = tally.parseXmlString(`
    <ENVELOPE>
      <DSPACCNAME><DSPDISPNAME>Bank Accounts</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPCLDR/>
        <DSPCLCR/>
        <DSPDRAMTA>-5000.00</DSPDRAMTA>
        <DSPCRAMTA>2000.00</DSPCRAMTA>
      </DSPACCINFO>
      <DSPACCNAME><DSPDISPNAME>Sundry Debtors</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPOPDR><DSPOPAMTA>-1000.00</DSPOPAMTA></DSPOPDR>
        <DSPOPCR><DSPOPAMTA>0</DSPOPAMTA></DSPOPCR>
        <DSPTRANS><DSPDRAMTA>-4000.00</DSPDRAMTA><DSPCRAMTA>1500.00</DSPCRAMTA></DSPTRANS>
        <DSPCLDR><DSPCLAMTA>-3500.00</DSPCLAMTA></DSPCLDR>
        <DSPCLCR><DSPCLAMTA>0</DSPCLAMTA></DSPCLCR>
      </DSPACCINFO>
    </ENVELOPE>
  `);

  const tb = parseTrialBalanceReport(parsed);
  assert.deepEqual(tb.rows[0], {
    name: "Bank Accounts",
    openingDr: 0,
    openingCr: 0,
    debit: 5000,
    credit: 2000,
    closingDr: 0,
    closingCr: 0
  });
  assert.deepEqual(tb.rows[1], {
    name: "Sundry Debtors",
    openingDr: 1000,
    openingCr: 0,
    debit: 4000,
    credit: 1500,
    closingDr: 3500,
    closingCr: 0
  });
});

test("9c. tally_alter_ledger rejects >2 decimal openingBalance and whitespace-only newName before any Import Data write", async t => {
  const tally = fakeClient(() => {
    throw new Error("Should not send XML on validation failure");
  });
  const client = await connect(t, tally);

  const badDecimals = await client.callTool({
    name: "tally_alter_ledger",
    arguments: { ledgerName: "Cash", openingBalance: 100.123, openingBalanceType: "Dr" }
  });
  assert.equal(badDecimals.isError, true);
  assert.match(badDecimals.content[0].text, /two decimal places/);

  const blankRename = await client.callTool({
    name: "tally_alter_ledger",
    arguments: { ledgerName: "Cash", newName: "   " }
  });
  assert.equal(blankRename.isError, true);
  assert.match(blankRename.content[0].text, /blank or whitespace-only/);

  assert.equal(tally.calls.filter(c => isWrite(c.xml)).length, 0);
  assert.equal(tally.calls.length, 0);
});

test("9d. findVouchersXml and getLedgerBalanceXml escape inner double quotes in TDL string literals", () => {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });

  const findXml = TdlTemplates.findVouchersXml({
    ledgerName: 'M/s "ABC" Traders',
    voucherType: 'Journal "Special"',
    narrationContains: 'ref "123"'
  });
  assert.match(findXml, /M\/s \\&quot;ABC\\&quot; Traders/);
  assert.match(findXml, /Journal \\&quot;Special\\&quot;/);
  assert.match(findXml, /ref \\&quot;123\\&quot;/);
  const parsedFind = tally.parseXmlString(findXml);
  const formulas = parsedFind.ENVELOPE.BODY.DESC.TDL.TDLMESSAGE.SYSTEM;
  const matchingVch = formulas.find(f => f["@_NAME"] === "IsMatchingVch")["#text"];
  const ledgerMatch = formulas.find(f => f["@_NAME"] === "IsLedgerMatching")["#text"];
  assert.ok(matchingVch.includes('"Journal \\"Special\\""'));
  assert.ok(matchingVch.includes('"ref \\"123\\""'));
  assert.ok(ledgerMatch.includes('"M/s \\"ABC\\" Traders"'));

  const balXml = TdlTemplates.getLedgerBalanceXml('M/s "ABC" Traders');
  assert.match(balXml, /M\/s \\&quot;ABC\\&quot; Traders/);
  const parsedBal = tally.parseXmlString(balXml);
  const isTarget = parsedBal.ENVELOPE.BODY.DESC.TDL.TDLMESSAGE.SYSTEM["#text"];
  assert.ok(isTarget.includes('"M/s \\"ABC\\" Traders"'));
});

test("9e. parseTallyMoney and parseTrialBalanceReport parse bracketed negative amounts like (87,358.39)", () => {
  assert.equal(parseTallyMoney("(87,358.39)"), -87358.39);
  assert.equal(parseTallyMoney("(500.00) Dr"), -500);
  assert.equal(parseTallyMoney("(1,234.50) Cr"), 1234.5);

  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  const parsed = tally.parseXmlString(`
    <ENVELOPE>
      <DSPACCNAME><DSPDISPNAME>Cash-in-Hand</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPOPAMTA>(87,358.39)</DSPOPAMTA>
        <DSPCLAMTA>(87,358.39)</DSPCLAMTA>
      </DSPACCINFO>
      <DSPACCNAME><DSPDISPNAME>Difference in Opening Balances</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPCLAMTA>(10,000.00)</DSPCLAMTA>
      </DSPACCINFO>
    </ENVELOPE>
  `);
  const tb = parseTrialBalanceReport(parsed);
  assert.equal(tb.rows[0].openingDr, 87358.39);
  assert.equal(tb.rows[0].openingCr, 0);
  assert.equal(tb.rows[0].closingDr, 87358.39);
  assert.equal(tb.rows[0].closingCr, 0);
  assert.equal(tb.differenceInOpeningBalances, -10000);
});

test("9f. reclassifyBankSuspenseBatch trims toLedger consistently between balance queries, XML generation, and post-import verification", async () => {
  const { client, balances, writes, baseInput } = setupReclassify();
  const inp = baseInput();
  inp.vouchers[0] = {
    ...inp.vouchers[0],
    toLedger: " Sample Client "
  };

  const result = await reclassifyBankSuspenseBatch(client, "Demo", { ...inp, dryRun: false });
  assert.equal(writes.length, 1);
  assert.equal(result.success, true);
  assert.equal(result.countVerified, 2);
  assert.equal(result.balanceMatches, true);
  assert.equal(result.results[0].status, "verified");
  assert.equal(balances["Sample Client"], 50000);
});

test("9g. parseTrialBalanceReport handles DSPCLAMT containing DSPCLAMTA or scalar signed amount", () => {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  const parsed = tally.parseXmlString(`
    <ENVELOPE>
      <DSPACCNAME><DSPDISPNAME>Current Assets</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPCLAMT><DSPCLAMTA>-73556.52</DSPCLAMTA></DSPCLAMT>
      </DSPACCINFO>
      <DSPACCNAME><DSPDISPNAME>Capital Account</DSPDISPNAME></DSPACCNAME>
      <DSPACCINFO>
        <DSPCLAMT>73556.52</DSPCLAMT>
      </DSPACCINFO>
    </ENVELOPE>
  `);

  const tb = parseTrialBalanceReport(parsed);
  assert.equal(tb.rows[0].closingDr, 73556.52);
  assert.equal(tb.rows[0].closingCr, 0);
  assert.equal(tb.rows[1].closingDr, 0);
  assert.equal(tb.rows[1].closingCr, 73556.52);
});

test("9h. getGroupsXml emits non-wildcard MCP_Groups Collection", () => {
  const xml = TdlTemplates.getGroupsXml("DEMO CONTRACTOR");
  assert.match(xml, /<TYPE>Collection<\/TYPE>/);
  assert.match(xml, /<ID>MCP_Groups<\/ID>/);
  assert.match(xml, /<TYPE>Group<\/TYPE>/);
  assert.match(xml, /<SVCURRENTCOMPANY>DEMO CONTRACTOR<\/SVCURRENTCOMPANY>/);
  assert.doesNotMatch(xml, /<REPORTNAME>List of Accounts<\/REPORTNAME>/);
});

test("9i. TallyClient serializes concurrent sendRawXml calls FIFO and recovers after error", async () => {
  const tally = new TallyClient({ host: "127.0.0.1", port: 1 });
  let inFlight = 0;
  let maxInFlight = 0;
  const order = [];

  tally.client = {
    defaults: { baseURL: "http://127.0.0.1:1" },
    post: async (_url, body) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(`start:${body}`);
      await new Promise(resolve => setTimeout(resolve, 15));
      order.push(`end:${body}`);
      inFlight--;
      if (body === "req2") {
        throw new Error("simulated timeout");
      }
      return { data: `<OK>${body}</OK>` };
    }
  };

  const results = await Promise.allSettled([
    tally.sendRawXml("req1"),
    tally.sendRawXml("req2"),
    tally.sendRawXml("req3")
  ]);

  assert.equal(maxInFlight, 1);
  assert.deepEqual(order, [
    "start:req1", "end:req1",
    "start:req2", "end:req2",
    "start:req3", "end:req3"
  ]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[0].value, "<OK>req1</OK>");
  assert.equal(results[1].status, "rejected");
  assert.equal(results[2].status, "fulfilled");
  assert.equal(results[2].value, "<OK>req3</OK>");
});

test("9j. a failed Trial Balance leaves the opening balance check unknown, never 'balanced'", async t => {
  for (const trialBalance of [() => { throw new Error("Tally communication error: timeout of 60000ms exceeded"); }, () => "<ENVELOPE/>"]) {
    const tally = fakeClient(auditBooks({ ledgers: CLEAN_LEDGERS, vouchers: voucherRow(1, "10-Apr-25", "Receipt", "Customer A"), trialBalance }));
    const client = await connect(t, tally);
    const res = parseToolJson(await client.callTool({ name: "tally_get_contractor_audit_summary", arguments: { fromDate: "20250401", toDate: "20260331" } }));
    assert.equal(res.openingBalanceCheck.isBalanced, null);
    assert.ok(res.openingBalanceCheck.error);
    assert.deepEqual(res.auditFlags, ["OPENING_BALANCE_NOT_CHECKED"]);
    assert.equal(res.cashInHandCheck.isNegativeCash, false);
  }
});

test("9k. getLedgerBalanceXml uses Amount Field on FOpBal and FClBal so TallyPrime 7.2 preserves Dr/Cr sign", () => {
  const xml = TdlTemplates.getLedgerBalanceXml("State Bank of India", "20260331", "DEMO CONTRACTOR");
  assert.match(xml, /<FIELD NAME="FOpBal"><USE>Amount Field<\/USE><SET>\$OpeningBalance<\/SET><\/FIELD>/);
  assert.match(xml, /<FIELD NAME="FClBal"><USE>Amount Field<\/USE><SET>\$ClosingBalance<\/SET><\/FIELD>/);
});

test("9l. getVoucherSummaryLightXml uses scalar TDL Report and parses DD-Mon-YY dates for byMonth", async t => {
  const sumXml = TdlTemplates.getVoucherSummaryLightXml({ fromDate: "20250401", toDate: "20260331" }, "DEMO CONTRACTOR");
  assert.match(sumXml, /<TYPE>Data<\/TYPE>/);
  assert.match(sumXml, /<ID>MCP_VoucherSummary<\/ID>/);
  assert.match(sumXml, /<REPORT NAME="MCP_VoucherSummary">/);

  const tally = fakeClient(auditBooks({
    ledgers: [["Cash", "Cash-in-Hand", "-3500.00", "-5000.00"]],
    vouchers: voucherRow(101, "12-Apr-25", "Journal", "Cash") + voucherRow(102, "5-Dec-25", "Receipt", "Customer A"),
    trialBalance: () => `<ENVELOPE>${tbRow("Current Assets", "-5000.00", "")}</ENVELOPE>`
  }));

  const client = await connect(t, tally);
  const res = parseToolJson(await client.callTool({ name: "tally_get_contractor_audit_summary", arguments: {} }));
  assert.equal(res.voucherSummary.totalVouchers, 2);
  assert.deepEqual(res.voucherSummary.byMonth, { "2025-04": 1, "2025-12": 1 });
  assert.equal(res.voucherSummary.cashPartyCount, 1);
});

test("9m. reclassifyBankSuspenseBatch verifies debit vouchers when Tally updates PARTYLEDGERNAME from fromLedger to counterpartyBankLedger or toLedger", async () => {
  const { client, vouchers, writes, baseInput } = setupReclassify();
  vouchers[1].PARTYLEDGERNAME = "Cash";
  const origSendXml = client.sendXml.bind(client);
  client.sendXml = async xml => {
    const res = await origSendXml(xml);
    if (xml.includes("Import Data")) {
      // Simulate TallyPrime 7.2 shifting PARTYLEDGERNAME from replaced 'Cash' to 'State Bank of India'
      vouchers[1].PARTYLEDGERNAME = "State Bank of India";
    }
    return res;
  };

  const inp = baseInput();
  const result = await reclassifyBankSuspenseBatch(client, "Demo", { ...inp, dryRun: false });
  assert.equal(writes.length, 1);
  assert.equal(result.success, true);
  assert.equal(result.countVerified, 2);
  assert.equal(result.results[0].status, "verified");
  assert.equal(result.results[1].status, "verified");
  assert.equal(result.balanceMatches, true);
});

test("9n. tally_create_group validates parent/duplicate groups, supports dryRun, and verifies post-create group", async t => {
  const groups = [
    { name: "Current Assets", parent: "Primary", isRevenue: false, isDeemedPositive: true }
  ];
  let writes = 0;
  const tally = fakeClient(xml => {
    if (xml.includes("MCP_Groups")) {
      return `<ENVELOPE><BODY><DATA><COLLECTION>${groups.map(g => `<GROUP NAME="${g.name}"><PARENT>${g.parent}</PARENT><ISREVENUE>${g.isRevenue ? "Yes" : "No"}</ISREVENUE><ISDEEMEDPOSITIVE>${g.isDeemedPositive ? "Yes" : "No"}</ISDEEMEDPOSITIVE></GROUP>`).join("")}</COLLECTION></DATA></BODY></ENVELOPE>`;
    }
    if (isWrite(xml)) {
      writes++;
      groups.push({ name: "TDS Receivable", parent: "Current Assets", isRevenue: false, isDeemedPositive: true });
      return "<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>1</CREATED><ERRORS>0</ERRORS></IMPORTRESULT></DATA></BODY></ENVELOPE>";
    }
    return "<ENVELOPE/>";
  });

  const client = await connect(t, tally);

  // Reject missing parent group with zero writes
  const badParent = await client.callTool({
    name: "tally_create_group",
    arguments: { name: "TDS Receivable", parentGroup: "Nonexistent Group" }
  });
  assert.equal(badParent.isError, true);
  assert.equal(writes, 0);

  // dryRun preview
  const preview = parseToolJson(await client.callTool({
    name: "tally_create_group",
    arguments: { name: "TDS Receivable", parentGroup: "current assets", dryRun: true }
  }));
  assert.equal(preview.success, true);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.group.parentGroup, "Current Assets");
  assert.equal(writes, 0);

  // Live create & post-verify
  const created = parseToolJson(await client.callTool({
    name: "tally_create_group",
    arguments: { name: "TDS Receivable", parentGroup: "current assets" }
  }));
  assert.equal(created.success, true);
  assert.equal(created.created, 1);
  assert.equal(created.group.name, "TDS Receivable");
  assert.equal(created.verification.parentMatches, true);
  assert.equal(writes, 1);

  // Reject duplicate group
  const dup = await client.callTool({
    name: "tally_create_group",
    arguments: { name: "tds receivable", parentGroup: "Current Assets" }
  });
  assert.equal(dup.isError, true);
  assert.equal(writes, 1);
});

// ============================================================================
// 10. Report accuracy (layouts taken from TallyPrime, amounts invented)
// ============================================================================
const head = (name, sub, main) => `<DSPACCNAME><DSPDISPNAME>${name}</DSPDISPNAME></DSPACCNAME><PLAMT><PLSUBAMT>${sub}</PLSUBAMT><BSMAINAMT>${main}</BSMAINAMT></PLAMT>`;
const item = (name, amount) => `<BSNAME><DSPACCNAME><DSPDISPNAME>${name}</DSPDISPNAME></DSPACCNAME></BSNAME><BSAMT><BSSUBAMT>${amount}</BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>`;

test("10a. Profit & Loss puts ledgers under their group, on the right side, with the right net result", async t => {
  const books = net => `<ENVELOPE>${head("Sales Accounts", "", "1000.00")}${item("Contract Receipts", "1000.00")}${head("Cost of Sales :", "", "-650.00")}${head("Purchase Accounts", "-250.00", "")}${head("Direct Expenses", "-400.00", "")}${item("Fuel", "-100.00")}${item("Labour", "-300.00")}${head("Indirect Incomes", "", "20.00")}${item("Scrap", "20.00")}${head("Indirect Expenses", "", "-70.00")}${item("Interest", "-90.00")}${item("Discount income", "20.00")}${net}</ENVELOPE>`;
  let reply = books("");
  const client = await connect(t, fakeClient(() => reply));
  const run = async (args = {}) => parseToolJson(await client.callTool({ name: "tally_get_profit_and_loss", arguments: args }));
  const pl = await run();
  assert.deepEqual(pl.income, [
    { name: "Sales Accounts", amount: 1000, items: [{ name: "Contract Receipts", amount: 1000 }] },
    { name: "Indirect Incomes", amount: 20, items: [{ name: "Scrap", amount: 20 }] }
  ]);
  assert.deepEqual(pl.expenses.map(g => [g.name, g.amount]), [["Purchase Accounts", 250], ["Direct Expenses", 400], ["Indirect Expenses", 70]]);
  assert.deepEqual(pl.expenses[2].items, [{ name: "Interest", amount: 90 }, { name: "Discount income", amount: -20 }]);
  assert.equal(pl.netProfitOrLoss, 300);
  assert.equal(pl.warning, undefined);
  assert.equal((await run({ itemsPerGroup: 1 })).expenses[1].itemsOmitted, 1);

  reply = books(head("Nett Profit", "", "999.00"));
  assert.match((await run()).warning, /999/);

  reply = "<ENVELOPE><DSPACCNAME><DSPDISPNAME>Sales Accounts</DSPDISPNAME></DSPACCNAME></ENVELOPE>";
  assert.equal((await client.callTool({ name: "tally_get_profit_and_loss", arguments: {} })).isError, true);
});

test("10b. Balance Sheet keeps ledgers with group-like names inside their own group", async t => {
  const group = (name, amount) => `<BSNAME><DSPACCNAME><DSPDISPNAME>${name}</DSPDISPNAME></DSPACCNAME></BSNAME><BSAMT><BSSUBAMT></BSSUBAMT><BSMAINAMT>${amount}</BSMAINAMT></BSAMT>`;
  const client = await connect(t, fakeClient(() => `<ENVELOPE>${group("Capital Account", "500.00")}${item("Owner", "500.00")}${group("Current Assets", "-500.00")}${item("Loans to staff", "-200.00")}${item("Investments held", "-300.00")}${item("Unused", "0.00")}</ENVELOPE>`));
  const bs = parseToolJson(await client.callTool({ name: "tally_get_balance_sheet", arguments: {} }));
  assert.deepEqual(bs.assets, [{ name: "Current Assets", amount: 500, items: [{ name: "Investments held", amount: 300 }, { name: "Loans to staff", amount: 200 }] }]);
  assert.equal(bs.liabilities.length, 1);
  assert.equal(bs.isBalanced, true);
});

test("10c. an exploded Trial Balance counts each amount once", async t => {
  const groups = GROUPS.replace("<COLLECTION>", '<COLLECTION><GROUP NAME="Capital Account"><PARENT>&#4; Primary</PARENT></GROUP>');
  const client = await connect(t, fakeClient(xml => xml.includes("MCP_Groups") ? groups
    : `<ENVELOPE>${tbRow("Capital Account", "", "500.00")}${tbRow("Owner", "", "500.00")}${tbRow("Current Assets", "-500.00", "")}${tbRow("Bank Accounts", "-500.00", "")}</ENVELOPE>`));
  const tb = parseToolJson(await client.callTool({ name: "tally_get_trial_balance", arguments: {} }));
  assert.equal(tb.totals.closingDr, 500);
  assert.equal(tb.totals.closingCr, 500);
  assert.deepEqual(tb.rows.map(row => !!row.group), [true, false, true, true]);
});

test("10d. ledger lists stay light: names for all ledgers, details only for a small group", async t => {
  const names = Array.from({ length: 60 }, (_, i) => `<FNAME>Party ${i}</FNAME><FPARENT>Bank Accounts</FPARENT>`).join("");
  const tally = fakeClient(xml => xml.includes("MCP_Groups") ? GROUPS : `<ENVELOPE>${names}</ENVELOPE>`);
  const client = await connect(t, tally);
  const list = parseToolJson(await client.callTool({ name: "tally_get_ledgers", arguments: { groupName: "Current Assets", nameContains: "party 5" } }));
  assert.equal(list.total, 11);
  for (const args of [{ includeDetails: true }, { groupName: "Bank Accounts", includeDetails: true }, { groupName: "No such group" }]) {
    assert.equal((await client.callTool({ name: "tally_get_ledgers", arguments: args })).isError, true);
  }
  assert.ok(tally.calls.every(call => !call.xml.includes("<ID>MCP_Ledgers</ID>")));
});

test("10e. the default financial year follows the Indian calendar", async () => {
  const tally = fakeClient(() => "<ENVELOPE><DSPPERIOD>April</DSPPERIOD><DSPDRAMTA/><DSPCRAMTA>10.00</DSPCRAMTA><DSPCLAMTA>10.00</DSPCLAMTA></ENVELOPE>");
  const january = await ledgerMonthlySummary(tally, "Sales", undefined, "Demo", new Date(2026, 0, 15));
  assert.equal(january.financialYear, "2025-26");
  assert.deepEqual(january.months, [{ month: "April", debit: 0, credit: 10, closing: 10, closingType: "Cr" }]);
  assert.equal((await ledgerMonthlySummary(tally, "Sales", undefined, "Demo", new Date(2026, 3, 1))).financialYear, "2026-27");
});

test("10f. creating a ledger never overwrites one, and its opening balance is read back", async t => {
  const isImport = xml => /<TALLYREQUEST>Import<\/TALLYREQUEST>/.test(xml);
  let ledger;
  const tally = fakeClient(xml => {
    if (!isImport(xml)) return ledger ? `<ENVELOPE><FNAME>${ledger.name}</FNAME><FPARENT>${ledger.parent}</FPARENT><FOPBAL>${ledger.opening}</FOPBAL><FCLBAL>${ledger.opening}</FCLBAL></ENVELOPE>` : "<ENVELOPE/>";
    ledger = { name: "New Party", parent: "Sundry Debtors", opening: /<OPENINGBALANCE>(.*?)</.exec(xml)[1] };
    return "<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS></RESPONSE>";
  });
  const client = await connect(t, tally);
  const create = args => client.callTool({ name: "tally_create_ledger", arguments: { name: "New Party", parentGroup: "Sundry Debtors", ...args } });
  assert.equal((await create({ openingBalance: 50 })).isError, true);
  assert.equal(tally.calls.filter(c => isImport(c.xml)).length, 0);
  const made = parseToolJson(await create({ openingBalance: 50, openingBalanceType: "Dr" }));
  assert.equal(made.success, true);
  assert.equal(ledger.opening, "-50.00");
  assert.match((await create({})).content[0].text, /already exists/);
  assert.equal(tally.calls.filter(c => isImport(c.xml)).length, 1);
});

test("10g. posting is not reported as verified when Tally moved a balance the wrong way", async t => {
  let posted = false;
  const tally = fakeClient(xml => {
    if (isWrite(xml)) { posted = true; return "<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS><LASTVCHID>5</LASTVCHID></RESPONSE>"; }
    // Expense should become a debit (negative) and Bank a credit; both come back reversed.
    const name = xml.includes('"Expense"') ? "Expense" : "Bank";
    return `<ENVELOPE><FNAME>${name}</FNAME><FCLBAL>${posted ? (name === "Expense" ? "10.00" : "-10.00") : "0.00"}</FCLBAL></ENVELOPE>`;
  });
  const result = await postVouchers(tally, [{ voucherType: "Journal", date: "20250530", entries: [{ ledgerName: "Expense", amount: 10, isDeemedPositive: true }, { ledgerName: "Bank", amount: 10, isDeemedPositive: false }] }], "Demo");
  assert.equal(posted, true);
  assert.equal(result.success, false);
  assert.ok(result.verification.every(check => check.matches === false));
});

test("10h. after a timeout nothing more is sent until Tally answers again", async t => {
  let busy = true;
  const bodies = [];
  const http = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.method === "POST") bodies.push(body);
    if (!busy) res.end("<ENVELOPE/>");
  });
  await new Promise(done => http.listen(0, "127.0.0.1", done));
  t.after(() => { http.closeAllConnections(); http.close(); });
  const client = new TallyClient({ host: "127.0.0.1", port: http.address().port, timeoutMs: 200 });
  await assert.rejects(client.sendRawXml("<ENVELOPE><A/></ENVELOPE>"), /do not repeat it/);
  await assert.rejects(client.sendRawXml("<ENVELOPE><B/></ENVELOPE>"), /Nothing was sent/);
  assert.equal(bodies.length, 1);
  busy = false;
  assert.equal(await client.sendRawXml("<ENVELOPE><C/></ENVELOPE>"), "<ENVELOPE/>");
  assert.equal(bodies.length, 2);
});

test("a ledger statement reads every month, because Tally returns only the last month of a period", async () => {
  const asked = [];
  const client = { sendXml: async xml => {
    const [from, to] = ["SVFROMDATE", "SVTODATE"].map(tag => new RegExp(`<${tag}[^>]*>(\\d{8})`).exec(xml)[1]);
    asked.push([from, to]);
    const row = date => `<DSPVCHDATE>${date}</DSPVCHDATE><DSPVCHLEDACCOUNT>Bank</DSPVCHLEDACCOUNT><DSPVCHTYPE>Jrnl</DSPVCHTYPE><DSPVCHDRAMT>-10.50</DSPVCHDRAMT><DSPVCHCRAMT></DSPVCHCRAMT>`;
    return { rawXml: `<ENVELOPE>${row(`${to.slice(0, 6)}01`)}${row(to)}</ENVELOPE>` };
  } };
  const statement = await ledgerStatement(client, "Purchases", { fromDate: "20251215", toDate: "20260210" });
  assert.deepEqual(asked, [["20251201", "20251231"], ["20260101", "20260131"], ["20260201", "20260210"]]);
  assert.deepEqual(statement.entries.map(entry => entry.date), ["20251231", "20260101", "20260131", "20260201", "20260210"]);
  assert.equal(statement.totalDebit, 52.5);
  await assert.rejects(ledgerStatement(client, "Purchases", { toDate: "20260210" }), /both required/);
  const always = month => ({ sendXml: () => client.sendXml(`<SVFROMDATE>${month}01</SVFROMDATE><SVTODATE>${month}28</SVTODATE>`) });
  const january = { fromDate: "20260101", toDate: "20260131" };
  assert.deepEqual((await ledgerStatement(always("202511"), "Purchases", january)).entries, [], "Tally repeats an earlier month when the month is empty");
  await assert.rejects(ledgerStatement(always("202602"), "Purchases", january), /unreliable/);
});

test("dated balances start on 1 April, not at the period open on Tally's screen", () => {
  for (const [date, start] of [["20260331", "20250401"], ["20260401", "20260401"], ["20250510", "20250401"]]) {
    assert.match(TdlTemplates.getLedgerBalanceXml("Cash", date), new RegExp(`<SVFROMDATE TYPE="Date">${start}</SVFROMDATE><SVTODATE TYPE="Date">${date}</SVTODATE>`));
    assert.match(TdlTemplates.getLedgersXml("Bank Accounts", undefined, { toDate: date }), new RegExp(`<SVFROMDATE TYPE="Date">${start}</SVFROMDATE>`));
  }
});
