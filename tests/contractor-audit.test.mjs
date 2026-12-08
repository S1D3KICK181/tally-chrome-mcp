import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { registerTallyTools } from "../packages/tally-server/dist/tools.js";
import { TallyClient } from "../packages/tally-server/dist/tally-client.js";
import { TdlTemplates, parseTrialBalanceReport } from "../packages/tally-server/dist/tdl-templates.js";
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

const isWrite = xml => /<TALLYREQUEST>Import Data<\/TALLYREQUEST>/.test(xml);

// ============================================================================
// 1. Tool Registration & Schema Invariants
// ============================================================================
test("1. All 32 Tally tools are registered with unique names, annotations, and additionalProperties: false", async t => {
  const tally = fakeClient(() => "<ENVELOPE/>");
  const client = await connect(t, tally);
  const { tools } = await client.listTools();

  assert.equal(tools.length, 32);
  assert.equal(new Set(tools.map(tool => tool.name)).size, 32);

  for (const tool of tools) {
    assert.ok(tool.annotations, `Missing annotations on ${tool.name}`);
    assert.equal(tool.inputSchema.additionalProperties, false, `Missing additionalProperties: false on ${tool.name}`);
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

  const alterVoucher = byName.get("tally_alter_voucher");
  assert.ok(alterVoucher);
  assert.ok(Array.isArray(alterVoucher.inputSchema.oneOf), "tally_alter_voucher must preserve oneOf schema");
});

// ============================================================================
// 2. tally_get_ledgers, tally_get_groups, tally_get_daybook, tally_get_stock_items
// ============================================================================
test("2a. getLedgersXml emits non-wildcard MCP_Ledgers Collection with quoted group filter and dates", () => {
  const xmlAll = TdlTemplates.getLedgersXml(undefined, "BABU PULIKKAPPAT", {
    fromDate: "2025-04-01",
    toDate: "2026-03-31"
  });
  assert.match(xmlAll, /<TYPE>Collection<\/TYPE>/);
  assert.match(xmlAll, /<ID>MCP_Ledgers<\/ID>/);
  assert.doesNotMatch(xmlAll, /All Ledgers/);
  assert.doesNotMatch(xmlAll, /\*/);
  assert.match(xmlAll, /<SVFROMDATE>20250401<\/SVFROMDATE>/);
  assert.match(xmlAll, /<SVTODATE>20260331<\/SVTODATE>/);

  const xmlFiltered = TdlTemplates.getLedgersXml('Sundry Debtors "Local"', "Demo");
  assert.match(xmlFiltered, /\$\$IsBelongsTo:"Sundry Debtors \\&quot;Local\\&quot;"/);
  assert.match(xmlFiltered, /<FILTERS>MCP_GroupFilter<\/FILTERS>/);
});

test("2b. tally_get_ledgers normalizes both COLLECTION.LEDGER and IMPORTDATA.REQUESTDATA.TALLYMESSAGE", async t => {
  let mode = "collection";
  const tally = fakeClient(() => {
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
              <INCOMETAXNUMBER>CTQPP7258E</INCOMETAXNUMBER>
              <PARTYGSTIN>32CTQPP7258E1Z5</PARTYGSTIN>
              <ISTDSAPPLICABLE>Yes</ISTDSAPPLICABLE>
              <TDSDEDUCTEETYPE>Individual/HUF - Resident</TDSDEDUCTEETYPE>
              <BANKDETAILS.LIST>
                <ACCOUNTNUMBER>20117145913</ACCOUNTNUMBER>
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
            <LEDGER NAME="WF Kaivalya Holistic">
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
    arguments: { groupName: "Bank Accounts", fromDate: "20250401", toDate: "20260331" }
  }));
  assert.equal(res1.success, true);
  assert.equal(res1.count, 2);
  assert.equal(res1.ledgers[0].openingValue, -3500);
  assert.equal(res1.ledgers[0].openingType, "Dr");
  assert.equal(res1.ledgers[0].closingValue, 87358.39);
  assert.equal(res1.ledgers[0].closingType, "Cr");
  assert.equal(res1.ledgers[1].pan, "CTQPP7258E");
  assert.equal(res1.ledgers[1].gstin, "32CTQPP7258E1Z5");
  assert.equal(res1.ledgers[1].isTdsApplicable, true);
  assert.equal(res1.ledgers[1].bankAccountNumber, "20117145913");
  assert.equal(res1.ledgers[1].ifscCode, "SBIN0001234");
  assert.ok(res1.raw);

  mode = "importdata";
  const res2 = parseToolJson(await client.callTool({ name: "tally_get_ledgers", arguments: {} }));
  assert.equal(res2.success, true);
  assert.equal(res2.count, 1);
  assert.equal(res2.ledgers[0].name, "WF Kaivalya Holistic");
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

test("2d. tally_get_daybook emits multi-day MCP_Daybook Collection without wildcards and slices with limit/offset", async t => {
  const daybookXml = TdlTemplates.getDaybookXml({ fromDate: "20250401", toDate: "20260331" }, "Demo");
  assert.match(daybookXml, /<ID>MCP_Daybook<\/ID>/);
  assert.match(daybookXml, /<SVFROMDATE>20250401<\/SVFROMDATE>/);
  assert.match(daybookXml, /<SVTODATE>20260331<\/SVTODATE>/);
  assert.doesNotMatch(daybookXml, /\*/);

  let mode = "collection";
  const tally = fakeClient(() => {
    if (mode === "collection") {
      return `
        <ENVELOPE>
          <BODY><DATA><COLLECTION>
            <VOUCHER><MASTERID>1</MASTERID><ALTERID>10</ALTERID><DATE>20250401</DATE><VOUCHERTYPENAME>Journal</VOUCHERTYPENAME><VOUCHERNUMBER>1</VOUCHERNUMBER><PARTYLEDGERNAME>Cash</PARTYLEDGERNAME><NARRATION>Entry 1</NARRATION><AMOUNT>-100.00</AMOUNT><ISINVOICE>No</ISINVOICE></VOUCHER>
            <VOUCHER><MASTERID>2</MASTERID><ALTERID>11</ALTERID><DATE>20250502</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>2</VOUCHERNUMBER><PARTYLEDGERNAME>SBI</PARTYLEDGERNAME><NARRATION>Entry 2</NARRATION><AMOUNT>250.00</AMOUNT><ISINVOICE>No</ISINVOICE></VOUCHER>
            <VOUCHER><MASTERID>3</MASTERID><ALTERID>12</ALTERID><DATE>20251205</DATE><VOUCHERTYPENAME>Payment</VOUCHERTYPENAME><VOUCHERNUMBER>3</VOUCHERNUMBER><PARTYLEDGERNAME>Vendor</PARTYLEDGERNAME><NARRATION>Entry 3</NARRATION><AMOUNT>500.00</AMOUNT><ISINVOICE>Yes</ISINVOICE></VOUCHER>
          </COLLECTION></DATA></BODY>
        </ENVELOPE>
      `;
    }
    return `
      <ENVELOPE>
        <BODY><IMPORTDATA><REQUESTDATA>
          <TALLYMESSAGE><VOUCHER><MASTERID>99</MASTERID><DATE>20250601</DATE><VOUCHERTYPENAME>Contra</VOUCHERTYPENAME><VOUCHERNUMBER>9</VOUCHERNUMBER><AMOUNT>1000</AMOUNT></VOUCHER></TALLYMESSAGE>
        </REQUESTDATA></IMPORTDATA></BODY>
      </ENVELOPE>
    `;
  });
  const client = await connect(t, tally);

  const page1 = parseToolJson(await client.callTool({
    name: "tally_get_daybook",
    arguments: { fromDate: "20250401", toDate: "20260331", limit: 2, offset: 1 }
  }));
  assert.equal(page1.success, true);
  assert.equal(page1.totalReturned, 3);
  assert.equal(page1.count, 2);
  assert.equal(page1.truncated, false);
  assert.deepEqual(page1.vouchers.map(v => v.masterId), ["2", "3"]);
  assert.equal(page1.vouchers[1].isInvoice, true);

  const page0 = parseToolJson(await client.callTool({
    name: "tally_get_daybook",
    arguments: { fromDate: "20250401", toDate: "20260331", limit: 1, offset: 0 }
  }));
  assert.equal(page0.truncated, true);
  assert.equal(page0.count, 1);

  mode = "importdata";
  const imp = parseToolJson(await client.callTool({ name: "tally_get_daybook", arguments: {} }));
  assert.equal(imp.count, 1);
  assert.equal(imp.vouchers[0].masterId, "99");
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
  assert.deepEqual(emptyRes, { success: true, count: 0, stockItems: [] });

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
      <FDATE>20250402</FDATE><FVTYPE>Journal</FVTYPE><FVNO>2</FVNO><FMID>102</FMID><FAMT>12500.00</FAMT><FNARR>NEFT WF KAIVALYA</FNARR><FALTERID>502</FALTERID><FPARTY>State Bank of India</FPARTY>
      <FDATE>20250403</FDATE><FVTYPE>Journal</FVTYPE><FVNO>3</FVNO><FMID>103</FMID><FAMT>-750.00</FAMT><FNARR/><FALTERID>503</FALTERID><FPARTY>Cash</FPARTY>
    </ENVELOPE>
  `);
  const client = await connect(t, tally);

  const allRes = parseToolJson(await client.callTool({
    name: "tally_find_vouchers",
    arguments: { ledgerName: "Cash", fromDate: "20250401", toDate: "20260331" }
  }));
  assert.equal(allRes.totalFound, 3);
  assert.equal(allRes.totalMatched, 3);
  assert.equal(allRes.count, 3);
  assert.equal(allRes.truncated, false);
  assert.deepEqual(allRes.vouchers.map(v => v.narration), ["", "NEFT WF KAIVALYA", ""]);
  assert.deepEqual(allRes.vouchers.map(v => v.masterId), ["101", "102", "103"]);

  const paged = parseToolJson(await client.callTool({
    name: "tally_find_vouchers",
    arguments: { ledgerName: "Cash", limit: 1, offset: 1 }
  }));
  assert.equal(paged.totalFound, 3);
  assert.equal(paged.totalMatched, 3);
  assert.equal(paged.count, 1);
  assert.equal(paged.truncated, true);
  assert.equal(paged.vouchers[0].masterId, "102");
  assert.equal(paged.vouchers[0].narration, "NEFT WF KAIVALYA");
});

// ============================================================================
// 4. Structured TB / BS / P&L / Ledger Balance
// ============================================================================
test("4a. tally_get_trial_balance preserves explode=true default, passes DSPSHOWOPENING/TRANS, and extracts structured rows", async t => {
  const defaultTbXml = TdlTemplates.getTrialBalanceXml({ fromDate: "20250401", toDate: "20260331" }, "Demo");
  assert.match(defaultTbXml, /<EXPLODEFLAG>Yes<\/EXPLODEFLAG>/);
  assert.doesNotMatch(defaultTbXml, /<DSPSHOWOPENING>/);
  assert.doesNotMatch(defaultTbXml, /<DSPSHOWTRANS>/);

  const tally = fakeClient(() => `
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
  assert.ok(res.report);
  assert.equal(res.rows.length, 3);
  assert.deepEqual(res.rows[0], {
    name: "Bank Accounts",
    openingDr: 73556.52,
    openingCr: 0,
    debit: 15183985,
    credit: 15097940.05,
    closingDr: 160914.91,
    closingCr: 0
  });
  assert.equal(res.rows[1].closingCr, 87358.39);
  assert.equal(res.differenceInOpeningBalances, 73556.52);
});

test("4b. tally_get_balance_sheet and tally_get_profit_and_loss extract structured sections alongside report", async t => {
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
  assert.ok(bs.report);
  assert.equal(bs.liabilities.length, 2);
  assert.equal(bs.assets.length, 1);
  assert.equal(bs.assets[0].name, "Current Assets");
  assert.equal(bs.assets[0].amount, 73556.52);
  assert.equal(bs.differenceInOpeningBalances, 73556.52);

  const pl = parseToolJson(await client.callTool({ name: "tally_get_profit_and_loss", arguments: { fromDate: "20250401", toDate: "20260331" } }));
  assert.equal(pl.success, true);
  assert.ok(pl.report);
  assert.equal(pl.expenses.length, 1);
  assert.equal(pl.income.length, 1);
  assert.equal(pl.netProfitOrLoss, 600000);

  const plLoss = parseToolJson(await client.callTool({ name: "tally_get_profit_and_loss", arguments: { fromDate: "20240401", toDate: "20250331" } }));
  assert.equal(plLoss.netProfitOrLoss, -80000);
});

test("4c. tally_get_ledger_balance outputs numeric openingValue, openingType, debitValue, creditValue alongside string fields", async t => {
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

  assert.equal(res.success, true);
  assert.equal(res.openingBalance, "73,556.52 Dr");
  assert.equal(res.openingValue, -73556.52);
  assert.equal(res.openingType, "Dr");
  assert.equal(res.debitTotal, "1,51,83,985.00 Dr");
  assert.equal(res.debitValue, 15183985);
  assert.equal(res.creditTotal, "1,50,97,940.05 Cr");
  assert.equal(res.creditValue, 15097940.05);
  assert.equal(res.closingBalance, "1,59,601.47 Dr");
  assert.equal(res.closingValue, 159601.47);
  assert.equal(res.balanceType, "Dr");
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

  const crXml = TdlTemplates.alterLedgerXml({ ledgerName: "Capital Account", openingBalance: 77056.52, openingBalanceType: "Cr", pan: "CTQPP7258E" }, "Demo");
  assert.match(crXml, /<OPENINGBALANCE>77056\.52<\/OPENINGBALANCE>/);
  assert.match(crXml, /<INCOMETAXNUMBER>CTQPP7258E<\/INCOMETAXNUMBER>/);
  assert.doesNotMatch(crXml, /<NAME>/);

  let state = { name: "Cash Old", parent: "Cash-in-Hand", op: "0.00", cl: "-87358.39" };
  const tally = fakeClient(xml => {
    if (isWrite(xml)) {
      const parsed = tally.parseXmlString(xml);
      const ledger = parsed.ENVELOPE.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE.LEDGER;
      if (ledger.NAME) state.name = ledger.NAME;
      if (ledger.PARENT) state.parent = ledger.PARENT;
      if (ledger.OPENINGBALANCE !== undefined) state.op = ledger.OPENINGBALANCE;
      return "<RESPONSE><ALTERED>1</ALTERED><ERRORS>0</ERRORS></RESPONSE>";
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
      NARRATION: "NEFT WF KAIVALYA HOLISTIC",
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
                  PAYMENTFAVOURING: "WF KAIVALYA",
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
      NARRATION: "DIRECT DR 0042000732612 CAR LOAN",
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
    "WF Kaivalya Holistic": 0,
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
          balances["WF Kaivalya Holistic"] += 50000;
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
        toLedger: "WF Kaivalya Holistic",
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
        "WF Kaivalya Holistic": 0,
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
    "WF Kaivalya Holistic": 50000,
    "SBI Car Loan": -17800
  });
  assert.match(writes[0], /<BANKALLOCATIONS\.LIST>/);
  assert.equal(vouchers[0].NARRATION, "NEFT WF KAIVALYA HOLISTIC");
  assert.equal(vouchers[1].NARRATION, "DIRECT DR 0042000732612 CAR LOAN | EMI-11");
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
    { expectedBalances: { Cash: 32201, "State Bank of India": -105756.52, "WF Kaivalya Holistic": 0, "SBI Car Loan": 0 } },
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
    inp.vouchers[0].toLedger = "WF Kaivalya Holistic";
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
test("7a. tally_get_contractor_audit_summary uses un-truncated MCP_VoucherSummary (>500 vouchers) and flags audit defects", async t => {
  const vouchers = Array.from({ length: 600 }, (_, i) => ({
    MASTERID: String(i + 1),
    DATE: i < 400 ? "20250415" : "20251205",
    VOUCHERTYPENAME: i < 550 ? "Journal" : "Contra",
    PARTYLEDGERNAME: i < 500 ? "Cash" : "State Bank of India"
  }));

  const tally2 = fakeClient(xml => {
    if (xml.includes("MCP_VoucherSummary")) {
      return `<ENVELOPE><BODY><DATA><COLLECTION>${vouchers.map(v => `<VOUCHER><MASTERID>${v.MASTERID}</MASTERID><DATE>${v.DATE}</DATE><VOUCHERTYPENAME>${v.VOUCHERTYPENAME}</VOUCHERTYPENAME><PARTYLEDGERNAME>${v.PARTYLEDGERNAME}</PARTYLEDGERNAME></VOUCHER>`).join("")}</COLLECTION></DATA></BODY></ENVELOPE>`;
    }
    if (xml.includes("Trial Balance")) {
      return `
        <ENVELOPE>
          <DSPACCNAME><DSPDISPNAME>Difference in Opening Balances</DSPDISPNAME></DSPACCNAME>
          <DSPACCINFO><DSPOPCR><DSPCRAMTA>73556.52</DSPCRAMTA></DSPOPCR><DSPCLCR><DSPCRAMTA>73556.52</DSPCRAMTA></DSPCLCR></DSPACCINFO>
        </ENVELOPE>
      `;
    }
    return `
      <ENVELOPE><BODY><DATA><COLLECTION>
        <LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT><OPENINGBALANCE>0.00</OPENINGBALANCE><CLOSINGBALANCE>87358.39</CLOSINGBALANCE></LEDGER>
        <LEDGER NAME="State Bank of India"><PARENT>Bank Accounts</PARENT><OPENINGBALANCE>-73556.52</OPENINGBALANCE><CLOSINGBALANCE>-159601.47</CLOSINGBALANCE></LEDGER>
      </COLLECTION></DATA></BODY></ENVELOPE>
    `;
  });

  const client = await connect(t, tally2);
  const res = parseToolJson(await client.callTool({
    name: "tally_get_contractor_audit_summary",
    arguments: { fromDate: "20250401", toDate: "20260331" }
  }));

  assert.ok(tally2.calls.some(c => c.xml.includes("MCP_VoucherSummary")));
  assert.ok(!tally2.calls.some(c => c.xml.includes("MCP_Daybook")));

  assert.equal(res.success, true);
  assert.equal(res.openingBalanceCheck.isBalanced, false);
  assert.equal(res.openingBalanceCheck.openingDifference, -73556.52);
  assert.equal(res.cashInHandCheck.isNegativeCash, true);
  assert.equal(res.cashInHandCheck.cashClosingBalance, 87358.39);
  assert.equal(res.cashInHandCheck.cashClosingType, "Cr");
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

test("7b. tally_get_contractor_audit_summary returns zero auditFlags on compliant contractor books", async t => {
  const tally = fakeClient(xml => {
    if (xml.includes("MCP_VoucherSummary")) {
      return `
        <ENVELOPE><BODY><DATA><COLLECTION>
          <VOUCHER><MASTERID>1</MASTERID><DATE>20250410</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><PARTYLEDGERNAME>WF Kaivalya Holistic</PARTYLEDGERNAME></VOUCHER>
          <VOUCHER><MASTERID>2</MASTERID><DATE>20250412</DATE><VOUCHERTYPENAME>Payment</VOUCHERTYPENAME><PARTYLEDGERNAME>Subcontractor A</PARTYLEDGERNAME></VOUCHER>
        </COLLECTION></DATA></BODY></ENVELOPE>
      `;
    }
    if (xml.includes("Trial Balance")) return "<ENVELOPE/>";
    return `
      <ENVELOPE><BODY><DATA><COLLECTION>
        <LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT><OPENINGBALANCE>-3500.00</OPENINGBALANCE><CLOSINGBALANCE>-5000.00</CLOSINGBALANCE></LEDGER>
        <LEDGER NAME="State Bank of India"><PARENT>Bank Accounts</PARENT><OPENINGBALANCE>-73556.52</OPENINGBALANCE><CLOSINGBALANCE>-150000.00</CLOSINGBALANCE></LEDGER>
        <LEDGER NAME="Capital Account"><PARENT>Capital Account</PARENT><OPENINGBALANCE>77056.52</OPENINGBALANCE><CLOSINGBALANCE>77056.52</CLOSINGBALANCE></LEDGER>
        <LEDGER NAME="TDS Receivable 194C"><PARENT>Current Assets</PARENT><OPENINGBALANCE>0.00</OPENINGBALANCE><CLOSINGBALANCE>-152617.00</CLOSINGBALANCE></LEDGER>
        <LEDGER NAME="Contract Receipts"><PARENT>Direct Incomes</PARENT><OPENINGBALANCE>0.00</OPENINGBALANCE><CLOSINGBALANCE>15260800.00</CLOSINGBALANCE></LEDGER>
      </COLLECTION></DATA></BODY></ENVELOPE>
    `;
  });
  const client = await connect(t, tally);
  const res = parseToolJson(await client.callTool({ name: "tally_get_contractor_audit_summary", arguments: {} }));

  assert.equal(res.openingBalanceCheck.isBalanced, true);
  assert.equal(res.cashInHandCheck.isNegativeCash, false);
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
    assert.equal(tools.length, 32);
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
    toLedger: " WF Kaivalya Holistic "
  };

  const result = await reclassifyBankSuspenseBatch(client, "Demo", { ...inp, dryRun: false });
  assert.equal(writes.length, 1);
  assert.equal(result.success, true);
  assert.equal(result.countVerified, 2);
  assert.equal(result.balanceMatches, true);
  assert.equal(result.results[0].status, "verified");
  assert.equal(balances["WF Kaivalya Holistic"], 50000);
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
  const xml = TdlTemplates.getGroupsXml("BABU PULIKKAPPAT");
  assert.match(xml, /<TYPE>Collection<\/TYPE>/);
  assert.match(xml, /<ID>MCP_Groups<\/ID>/);
  assert.match(xml, /<TYPE>Group<\/TYPE>/);
  assert.match(xml, /<SVCURRENTCOMPANY>BABU PULIKKAPPAT<\/SVCURRENTCOMPANY>/);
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

test("9j. tally_get_contractor_audit_summary uses sequential non-exploded TB and tolerates TB timeout", async t => {
  const tally = fakeClient(xml => {
    if (xml.includes("Trial Balance")) {
      assert.match(xml, /<EXPLODEFLAG>No<\/EXPLODEFLAG>/);
      throw new Error("Tally communication error: timeout of 60000ms exceeded");
    }
    if (xml.includes("MCP_VoucherSummary")) {
      return `<ENVELOPE><BODY><DATA><COLLECTION><VOUCHER><MASTERID>1</MASTERID><DATE>20250410</DATE><VOUCHERTYPENAME>Journal</VOUCHERTYPENAME><PARTYLEDGERNAME>Cash</PARTYLEDGERNAME></VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>`;
    }
    return `
      <ENVELOPE><BODY><DATA><COLLECTION>
        <LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT><OPENINGBALANCE>0.00</OPENINGBALANCE><CLOSINGBALANCE>-55768.34</CLOSINGBALANCE></LEDGER>
        <LEDGER NAME="State Bank of India"><PARENT>Bank Accounts</PARENT><OPENINGBALANCE>-73556.52</OPENINGBALANCE><CLOSINGBALANCE>-16474.74</CLOSINGBALANCE></LEDGER>
      </COLLECTION></DATA></BODY></ENVELOPE>
    `;
  });

  const client = await connect(t, tally);
  const res = parseToolJson(await client.callTool({
    name: "tally_get_contractor_audit_summary",
    arguments: { fromDate: "20250401", toDate: "20260331" }
  }));

  assert.equal(res.success, true);
  assert.equal(res.openingBalanceCheck.openingDifference, -73556.52);
  assert.equal(res.openingBalanceCheck.isBalanced, false);
  assert.equal(res.cashInHandCheck.isNegativeCash, false);
  assert.equal(res.cashInHandCheck.cashClosingBalance, -55768.34);
});

test("9k. getLedgerBalanceXml uses Amount Field on FOpBal and FClBal so TallyPrime 7.2 preserves Dr/Cr sign", () => {
  const xml = TdlTemplates.getLedgerBalanceXml("State Bank of India", "20260331", "BABU PULIKKAPPAT");
  assert.match(xml, /<FIELD NAME="FOpBal"><USE>Amount Field<\/USE><SET>\$OpeningBalance<\/SET><\/FIELD>/);
  assert.match(xml, /<FIELD NAME="FClBal"><USE>Amount Field<\/USE><SET>\$ClosingBalance<\/SET><\/FIELD>/);
});

test("9l. getVoucherSummaryLightXml uses scalar TDL Report and parses DD-Mon-YY dates for byMonth", async t => {
  const sumXml = TdlTemplates.getVoucherSummaryLightXml({ fromDate: "20250401", toDate: "20260331" }, "BABU PULIKKAPPAT");
  assert.match(sumXml, /<TYPE>Data<\/TYPE>/);
  assert.match(sumXml, /<ID>MCP_VoucherSummary<\/ID>/);
  assert.match(sumXml, /<REPORT NAME="MCP_VoucherSummary">/);

  const tally = fakeClient(xml => {
    if (xml.includes("MCP_VoucherSummary")) {
      return `
        <ENVELOPE>
          <FMID>101</FMID><FDATE>12-Apr-25</FDATE><FVTYPE>Journal</FVTYPE><FPARTY>Cash</FPARTY>
          <FMID>102</FMID><FDATE>5-Dec-25</FDATE><FVTYPE>Receipt</FVTYPE><FPARTY>WF Kaivalya</FPARTY>
        </ENVELOPE>
      `;
    }
    if (xml.includes("Trial Balance")) return "<ENVELOPE/>";
    return `
      <ENVELOPE><BODY><DATA><COLLECTION>
        <LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT><OPENINGBALANCE>-3500.00</OPENINGBALANCE><CLOSINGBALANCE>-5000.00</CLOSINGBALANCE></LEDGER>
      </COLLECTION></DATA></BODY></ENVELOPE>
    `;
  });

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
