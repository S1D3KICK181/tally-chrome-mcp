import { moneyUnits, normalizeDate, parseTallyMoney, validateVoucher } from "./safety.js";

/**
 * TDL XML Query templates for TallyPrime
 */

export interface DateFilter {
  fromDate?: string; // Format: YYYYMMDD or DD-MM-YYYY
  toDate?: string;
}

export interface VoucherEntryInput {
  ledgerName: string;
  amount: number;
  isDeemedPositive?: boolean;
  billAllocations?: Array<{
    billType?: "New Ref" | "Agst Ref" | "Advance" | "On Account";
    name: string;
    amount: number;
  }>;
  preservedSubListsXml?: string;
}

export interface AlterLedgerInput {
  ledgerName: string;
  newName?: string;
  parentGroup?: string;
  openingBalance?: number;
  openingBalanceType?: "Dr" | "Cr";
  pan?: string;
  gstin?: string;
  gstRegistrationType?: string;
  isTdsApplicable?: boolean;
  tdsDeducteeType?: string;
}

export interface InventoryEntryInput {
  stockItemName: string;
  amount: number;
  actualQty?: string | number;
  billedQty?: string | number;
  rate?: string | number;
  unit?: string;
  godownName?: string;
  batchName?: string;
  salesLedger?: string;
  isDeemedPositive?: boolean;
  rateDetails?: Array<{
    dutyHead: string;
    rate: number;
    valuationType?: string;
  }>;
}

export interface CreateVoucherInput {
  voucherType: "Sales" | "Purchase" | "Payment" | "Receipt" | "Journal" | "Contra" | string;
  date: string;
  voucherNumber?: string;
  narration?: string;
  companyName?: string;
  isInvoice?: boolean;
  partyLedgerName?: string;
  entries?: VoucherEntryInput[];
  inventoryEntries?: InventoryEntryInput[];
}

export interface CreateLedgerInput {
  name: string;
  parentGroup: string;
  openingBalance?: number;
  isDeemedPositive?: boolean;
  mailingName?: string;
  address?: string;
  state?: string;
  country?: string;
  pincode?: string;
  panNumber?: string;
  gstin?: string;
}

export interface CreateGroupInput {
  name: string;
  parentGroup: string;
  isSubledger?: boolean;
  dryRun?: boolean;
  companyName?: string;
}

export interface GstClosingBatchInput {
  monthDate: string; // e.g. '20250731' or '31-07-2025'
  monthName: string; // e.g. 'July 2025'
  itcClaim: {
    cgst: number;
    sgst: number;
    igst?: number;
  };
  rcmInward?: {
    cgst: number;
    sgst: number;
    igst?: number;
    totalRcmPayable?: number;
  };
  outputSetOff: {
    cgst: number;
    sgst: number;
    igst?: number;
    paidViaCreditCgst?: number;
    paidViaCreditSgst?: number;
    paidViaCreditIgst?: number;
    cashTaxPayable?: number;
  };
  cashSettlement?: {
    rcmCash?: number;
    lateFeeCgst?: number;
    lateFeeSgst?: number;
    interest?: number;
    totalCash?: number;
  };
  companyName?: string;
}

export class TdlTemplates {
  public static formatTallyDate(dateStr?: string): string {
    if (!dateStr) return "";
    return normalizeDate(dateStr);
  }

  /**
   * Export Balance Sheet
   */
  public static getBalanceSheetXml(dates?: DateFilter, companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const svTo = dates?.toDate ? `<SVTODATE>${this.formatTallyDate(dates.toDate)}</SVTODATE>` : "";
    const svFrom = dates?.fromDate ? `<SVFROMDATE>${this.formatTallyDate(dates.fromDate)}</SVFROMDATE>` : "";

    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Export Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <EXPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Balance Sheet</REPORTNAME>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
                <EXPLODEFLAG>Yes</EXPLODEFLAG>
                ${compHeader}
                ${svFrom}
                ${svTo}
              </STATICVARIABLES>
            </REQUESTDESC>
          </EXPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Export Group Summary (e.g. "Duties & Taxes", "Current Liabilities", "Sundry Debtors")
   */
  public static getGroupSummaryXml(groupName: string, dates?: DateFilter, companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const svTo = dates?.toDate ? `<SVTODATE>${this.formatTallyDate(dates.toDate)}</SVTODATE>` : "";
    const svFrom = dates?.fromDate ? `<SVFROMDATE>${this.formatTallyDate(dates.fromDate)}</SVFROMDATE>` : "";
    const escapedGroup = groupName.replace(/&/g, "&amp;");

    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Export Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <EXPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Group Summary</REPORTNAME>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
                <GROUPNAME>${escapedGroup}</GROUPNAME>
                <EXPLODEFLAG>Yes</EXPLODEFLAG>
                <ISITEMWISE>Yes</ISITEMWISE>
                ${compHeader}
                ${svFrom}
                ${svTo}
              </STATICVARIABLES>
            </REQUESTDESC>
          </EXPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Export Profit and Loss Statement
   */
  public static getProfitAndLossXml(dates?: DateFilter, companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const svFrom = dates?.fromDate ? `<SVFROMDATE>${this.formatTallyDate(dates.fromDate)}</SVFROMDATE>` : "";
    const svTo = dates?.toDate ? `<SVTODATE>${this.formatTallyDate(dates.toDate)}</SVTODATE>` : "";

    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Export Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <EXPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Profit and Loss</REPORTNAME>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
                <EXPLODEFLAG>Yes</EXPLODEFLAG>
                ${compHeader}
                ${svFrom}
                ${svTo}
              </STATICVARIABLES>
            </REQUESTDESC>
          </EXPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Export DayBook entries via lightweight MCP_Daybook Collection (supports multi-day ranges deterministically)
   */
  public static getDaybookXml(dates?: DateFilter, companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const svFrom = dates?.fromDate ? `<SVFROMDATE>${this.formatTallyDate(dates.fromDate)}</SVFROMDATE>` : "";
    const svTo = dates?.toDate ? `<SVTODATE>${this.formatTallyDate(dates.toDate)}</SVTODATE>` : "";

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Collection</TYPE>
          <ID>MCP_Daybook</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${svFrom}
              ${svTo}
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <COLLECTION NAME="MCP_Daybook" ISMODIFY="No">
                  <TYPE>Voucher</TYPE>
                  <FETCH>MasterId, AlterId, Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Narration, Amount, IsInvoice</FETCH>
                </COLLECTION>
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Export Trial Balance
   */
  public static getTrialBalanceXml(
    dates?: DateFilter & { explode?: boolean; includeOpening?: boolean; includeTransactions?: boolean },
    companyName?: string
  ): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const svFrom = dates?.fromDate ? `<SVFROMDATE>${this.formatTallyDate(dates.fromDate)}</SVFROMDATE>` : "";
    const svTo = dates?.toDate ? `<SVTODATE>${this.formatTallyDate(dates.toDate)}</SVTODATE>` : "";
    const explodeFlag = (dates?.explode ?? true) ? "Yes" : "No";
    const showOpening = dates?.includeOpening ? "<DSPSHOWOPENING>Yes</DSPSHOWOPENING>" : "";
    const showTrans = dates?.includeTransactions ? "<DSPSHOWTRANS>Yes</DSPSHOWTRANS>" : "";

    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Export Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <EXPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Trial Balance</REPORTNAME>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
                <EXPLODEFLAG>${explodeFlag}</EXPLODEFLAG>
                ${showOpening}
                ${showTrans}
                ${compHeader}
                ${svFrom}
                ${svTo}
              </STATICVARIABLES>
            </REQUESTDESC>
          </EXPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Export all loaded Companies
   */
  public static getCompaniesXml(): string {
    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Collection</TYPE>
          <ID>ListOfCompanies</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <COLLECTION NAME="ListOfCompanies" ISMODIFY="No">
                  <TYPE>Company</TYPE>
                  <FETCH>NAME, STARTINGFROM, ENDINGAT, GUID, BOOKSFROM</FETCH>
                </COLLECTION>
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Export Ledgers via explicit non-wildcard MCP_Ledgers Collection
   */
  public static getLedgersXml(
    groupName?: string,
    companyName?: string,
    options?: { fromDate?: string; toDate?: string }
  ): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const fromTag = options?.fromDate ? `<SVFROMDATE>${this.formatTallyDate(options.fromDate)}</SVFROMDATE>` : "";
    const toTag = options?.toDate ? `<SVTODATE>${this.formatTallyDate(options.toDate)}</SVTODATE>` : "";
    const escapedGroup = groupName ? this.escapeTdlStringLiteral(groupName) : "";
    const filterTag = groupName ? "<FILTERS>MCP_GroupFilter</FILTERS>" : "";
    const filterFormula = groupName
      ? `<SYSTEM TYPE="Formulae" NAME="MCP_GroupFilter">$$IsBelongsTo:"${escapedGroup}" OR $$Upper:$Parent = $$Upper:"${escapedGroup}"</SYSTEM>`
      : "";

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Collection</TYPE>
          <ID>MCP_Ledgers</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${fromTag}
              ${toTag}
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <COLLECTION NAME="MCP_Ledgers" ISMODIFY="No">
                  <TYPE>Ledger</TYPE>
                  <FETCH>Name, Parent, OpeningBalance, ClosingBalance, DebitTotals, CreditTotals, IncomeTaxNumber, PartyGSTIN, IsTDSApplicable, TdsDeducteeType, BankDetails.AccountNumber, BankDetails.IFSCCode</FETCH>
                  ${filterTag}
                </COLLECTION>
                ${filterFormula}
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Export Groups via fast non-wildcard MCP_Groups Collection
   */
  public static getGroupsXml(companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Collection</TYPE>
          <ID>MCP_Groups</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <COLLECTION NAME="MCP_Groups" ISMODIFY="No">
                  <TYPE>Group</TYPE>
                  <FETCH>Name, Parent, IsRevenue, IsDeemedPositive</FETCH>
                </COLLECTION>
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Export Stock Items
   */
  public static getStockItemsXml(companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Export Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <EXPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Stock Summary</REPORTNAME>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
                <EXPLODEFLAG>Yes</EXPLODEFLAG>
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
          </EXPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Get ledger vouchers with explosion
   */
  public static getLedgerVouchersXml(ledgerName: string, fromDate?: string, toDate?: string, companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const dateHeaders = `
      ${fromDate ? `<SVFROMDATE>${fromDate}</SVFROMDATE>` : ''}
      ${toDate ? `<SVTODATE>${toDate}</SVTODATE>` : ''}
    `;
    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Export Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <EXPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Ledger Vouchers</REPORTNAME>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
                <LEDGERNAME>${ledgerName}</LEDGERNAME>
                <EXPLODEFLAG>Yes</EXPLODEFLAG>
                ${dateHeaders}
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
          </EXPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Get vouchers by type (e.g. Journal, Sales, Purchase)
   */
  public static getVouchersByTypeXml(voucherTypeName: string, fromDate?: string, toDate?: string, companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const dateHeaders = `
      ${fromDate ? `<SVFROMDATE>${fromDate}</SVFROMDATE>` : ''}
      ${toDate ? `<SVTODATE>${toDate}</SVTODATE>` : ''}
    `;
    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Export Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <EXPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Voucher Register</REPORTNAME>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
                <VOUCHERTYPENAME>${voucherTypeName}</VOUCHERTYPENAME>
                <EXPLODEFLAG>Yes</EXPLODEFLAG>
                ${dateHeaders}
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
          </EXPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Helper to build ALLINVENTORYENTRIES.LIST XML
   */
  public static buildInventoryEntriesXml(inventoryEntries?: InventoryEntryInput[]): string {
    if (!inventoryEntries || inventoryEntries.length === 0) return "";
    return inventoryEntries
      .map((item) => {
        const isPositive = item.isDeemedPositive ?? false;
        const deemedPositiveStr = isPositive ? "Yes" : "No";
        const absAmount = Math.abs(item.amount);
        const formattedAmount = isPositive ? `-${absAmount.toFixed(2)}` : `${absAmount.toFixed(2)}`;

        const batchAllocationsXml = (item.batchName || item.godownName)
          ? `
            <BATCHALLOCATIONS.LIST>
              <GODOWNNAME>${this.escapeXml(item.godownName || "Main Location")}</GODOWNNAME>
              <BATCHNAME>${this.escapeXml(item.batchName || "Primary Batch")}</BATCHNAME>
              <AMOUNT>${formattedAmount}</AMOUNT>
              ${item.actualQty !== undefined ? `<ACTUALQTY>${item.actualQty}</ACTUALQTY>` : ""}
              ${item.billedQty !== undefined ? `<BILLEDQTY>${item.billedQty}</BILLEDQTY>` : (item.actualQty !== undefined ? `<BILLEDQTY>${item.actualQty}</BILLEDQTY>` : "")}
              ${item.rate !== undefined ? `<BATCHRATE>${item.rate}</BATCHRATE>` : ""}
            </BATCHALLOCATIONS.LIST>
          `
          : "";

        const accountingAllocationsXml = item.salesLedger
          ? `
            <ACCOUNTINGALLOCATIONS.LIST>
              <LEDGERNAME>${this.escapeXml(item.salesLedger)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>${deemedPositiveStr}</ISDEEMEDPOSITIVE>
              <AMOUNT>${formattedAmount}</AMOUNT>
            </ACCOUNTINGALLOCATIONS.LIST>
          `
          : "";

        const rateDetailsXml = item.rateDetails
          ? item.rateDetails
              .map(
                (rd) => `
            <RATEDETAILS.LIST>
              <GSTRATEDUTYHEAD>${this.escapeXml(rd.dutyHead)}</GSTRATEDUTYHEAD>
              <GSTRATEVALUATIONTYPE>${this.escapeXml(rd.valuationType || "Based on Value")}</GSTRATEVALUATIONTYPE>
              <GSTRATE>${rd.rate}</GSTRATE>
            </RATEDETAILS.LIST>
          `
              )
              .join("")
          : "";

        return `
          <ALLINVENTORYENTRIES.LIST>
            <STOCKITEMNAME>${this.escapeXml(item.stockItemName)}</STOCKITEMNAME>
            <ISDEEMEDPOSITIVE>${deemedPositiveStr}</ISDEEMEDPOSITIVE>
            ${item.rate !== undefined ? `<RATE>${item.rate}</RATE>` : ""}
            <AMOUNT>${formattedAmount}</AMOUNT>
            ${item.actualQty !== undefined ? `<ACTUALQTY>${item.actualQty}</ACTUALQTY>` : ""}
            ${item.billedQty !== undefined ? `<BILLEDQTY>${item.billedQty}</BILLEDQTY>` : (item.actualQty !== undefined ? `<BILLEDQTY>${item.actualQty}</BILLEDQTY>` : "")}
            ${batchAllocationsXml}
            ${accountingAllocationsXml}
            ${rateDetailsXml}
          </ALLINVENTORYENTRIES.LIST>
        `;
      })
      .join("");
  }

  /**
   * Get specific Voucher by voucher number, GUID, or Master ID
   */
  public static getVoucherXml(voucherNumberOrGuidOrMasterId: string, companyName?: string, lookupBy: "any" | "masterId" = "any"): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const term = voucherNumberOrGuidOrMasterId.trim();
    if (lookupBy === "masterId" && !/^[1-9]\d*$/.test(term)) throw new Error("masterId must be a positive integer");
    const isNum = /^\d+$/.test(term);
    const filterExpr = lookupBy === "masterId" ? `$MasterId = ${term}` : isNum
      ? `$VoucherNumber = ${JSON.stringify(term)} OR $Guid = ${JSON.stringify(term)} OR $MasterId = ${term}`
      : `$VoucherNumber = ${JSON.stringify(term)} OR $Guid = ${JSON.stringify(term)}`;

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Collection</TYPE>
          <ID>CustomVoucherFetch</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <COLLECTION NAME="CustomVoucherFetch" ISMODIFY="No">
                  <TYPE>Voucher</TYPE>
                  <FILTERS>VchFilter</FILTERS>
                  <FETCH>*, AllLedgerEntries.*, AllInventoryEntries.*, AllInventoryEntries.BatchAllocations.*, AllInventoryEntries.AccountingAllocations.*, AllInventoryEntries.RateDetails.*, LedgerEntries.*</FETCH>
                </COLLECTION>
                <SYSTEM TYPE="Formulae" NAME="VchFilter">
                  ${this.escapeXml(filterExpr)}
                </SYSTEM>
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Generate XML to create/post a Voucher into TallyPrime (supports accounting and item invoices)
   */
  public static createVoucherXml(input: CreateVoucherInput): string {
    validateVoucher(input);
    const compHeader = input.companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(input.companyName)}</SVCURRENTCOMPANY>` : "";
    const vchNumberTag = input.voucherNumber ? `<VOUCHERNUMBER>${this.escapeXml(input.voucherNumber)}</VOUCHERNUMBER>` : "";
    const partyLedgerTag = input.partyLedgerName ? `<PARTYLEDGERNAME>${this.escapeXml(input.partyLedgerName)}</PARTYLEDGERNAME>` : "";
    const narrationTag = input.narration ? `<NARRATION>${this.escapeXml(input.narration)}</NARRATION>` : "";

    const hasInventory = input.inventoryEntries && input.inventoryEntries.length > 0;
    const isInvoice = input.isInvoice ?? hasInventory;
    const objView = isInvoice ? "Invoice Voucher View" : "Accounting Voucher View";

    const ledgerEntriesXml = (input.entries || [])
      .map((entry) => {
        const isPositive = entry.isDeemedPositive ?? (entry.amount < 0 ? false : true);
        const deemedPositiveStr = isPositive ? "Yes" : "No";
        // In Tally: Debit amount is negative (<AMOUNT>-100</AMOUNT>), Credit is positive (<AMOUNT>100</AMOUNT>)
        const absAmount = Math.abs(entry.amount);
        const formattedAmount = isPositive ? `-${absAmount.toFixed(2)}` : `${absAmount.toFixed(2)}`;

        const billAllocationsXml = entry.billAllocations
          ? entry.billAllocations
              .map(
                (bill) => `
              <BILLALLOCATIONS.LIST>
                <NAME>${this.escapeXml(bill.name)}</NAME>
                <BILLTYPE>${bill.billType || "New Ref"}</BILLTYPE>
                <AMOUNT>${bill.amount}</AMOUNT>
              </BILLALLOCATIONS.LIST>
            `
              )
              .join("")
          : "";

        return `
          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>${this.escapeXml(entry.ledgerName)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>${deemedPositiveStr}</ISDEEMEDPOSITIVE>
            <AMOUNT>${formattedAmount}</AMOUNT>
            ${billAllocationsXml}
          </ALLLEDGERENTRIES.LIST>
        `;
      })
      .join("");

    const inventoryEntriesXml = this.buildInventoryEntriesXml(input.inventoryEntries);

    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Import Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <IMPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>All Masters</REPORTNAME>
              <STATICVARIABLES>
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
            <REQUESTDATA>
              <TALLYMESSAGE xmlns:UDF="TallyUDF">
                <VOUCHER VCHTYPE="${input.voucherType}" ACTION="Create" OBJVIEW="${objView}">
                  <DATE>${this.formatTallyDate(input.date)}</DATE>
                  <VOUCHERTYPENAME>${this.escapeXml(input.voucherType)}</VOUCHERTYPENAME>
                  ${vchNumberTag}
                  ${partyLedgerTag}
                  ${narrationTag}
                  ${inventoryEntriesXml}
                  ${ledgerEntriesXml}
                </VOUCHER>
              </TALLYMESSAGE>
            </REQUESTDATA>
          </IMPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Generate XML to batch create/post multiple Vouchers into TallyPrime in a single atomic envelope
   */
  public static createVouchersBatchXml(vouchers: CreateVoucherInput[], companyName?: string): string {
    if (!vouchers.length) throw new Error("Cannot import an empty voucher batch");
    for (const voucher of vouchers) validateVoucher(voucher);
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";

    const tallyMessagesXml = vouchers
      .map((input) => {
        const vchNumberTag = input.voucherNumber ? `<VOUCHERNUMBER>${this.escapeXml(input.voucherNumber)}</VOUCHERNUMBER>` : "";
        const partyLedgerTag = input.partyLedgerName ? `<PARTYLEDGERNAME>${this.escapeXml(input.partyLedgerName)}</PARTYLEDGERNAME>` : "";
        const narrationTag = typeof input.narration === "string" && input.narration.trim().length > 0
          ? `<NARRATION>${this.escapeXml(input.narration)}</NARRATION>`
          : "";

        const hasInventory = input.inventoryEntries && input.inventoryEntries.length > 0;
        const isInvoice = input.isInvoice ?? hasInventory;
        const objView = isInvoice ? "Invoice Voucher View" : "Accounting Voucher View";

        const ledgerEntriesXml = (input.entries || [])
          .map((entry) => {
            const isPositive = entry.isDeemedPositive ?? (entry.amount < 0 ? false : true);
            const deemedPositiveStr = isPositive ? "Yes" : "No";
            const absAmount = Math.abs(entry.amount);
            const formattedAmount = isPositive ? `-${absAmount.toFixed(2)}` : `${absAmount.toFixed(2)}`;

            const billAllocationsXml = entry.billAllocations
              ? entry.billAllocations
                  .map(
                    (bill) => `
                <BILLALLOCATIONS.LIST>
                  <NAME>${this.escapeXml(bill.name)}</NAME>
                  <BILLTYPE>${bill.billType || "New Ref"}</BILLTYPE>
                  <AMOUNT>${bill.amount}</AMOUNT>
                </BILLALLOCATIONS.LIST>
              `
                  )
                  .join("")
              : "";

            return `
              <ALLLEDGERENTRIES.LIST>
                <LEDGERNAME>${this.escapeXml(entry.ledgerName)}</LEDGERNAME>
                <ISDEEMEDPOSITIVE>${deemedPositiveStr}</ISDEEMEDPOSITIVE>
                <AMOUNT>${formattedAmount}</AMOUNT>
                ${billAllocationsXml}
              </ALLLEDGERENTRIES.LIST>
            `;
          })
          .join("");

        const inventoryEntriesXml = this.buildInventoryEntriesXml(input.inventoryEntries);

        return `
          <TALLYMESSAGE xmlns:UDF="TallyUDF">
            <VOUCHER VCHTYPE="${input.voucherType}" ACTION="Create" OBJVIEW="${objView}">
              <DATE>${this.formatTallyDate(input.date)}</DATE>
              <VOUCHERTYPENAME>${this.escapeXml(input.voucherType)}</VOUCHERTYPENAME>
              ${vchNumberTag}
              ${partyLedgerTag}
              ${narrationTag}
              ${inventoryEntriesXml}
              ${ledgerEntriesXml}
            </VOUCHER>
          </TALLYMESSAGE>
        `;
      })
      .join("");

    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Import Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <IMPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>All Masters</REPORTNAME>
              <STATICVARIABLES>
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
            <REQUESTDATA>
              ${tallyMessagesXml}
            </REQUESTDATA>
          </IMPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Generate XML to create a new Account Group or Subgroup in TallyPrime
   */
  public static createGroupXml(input: CreateGroupInput, companyName?: string): string {
    const name = input.name?.trim();
    const parentGroup = input.parentGroup?.trim();
    if (!name) throw new Error("group name is required");
    if (!parentGroup) throw new Error("parentGroup is required");
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";

    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Import Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <IMPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>All Masters</REPORTNAME>
              <STATICVARIABLES>
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
            <REQUESTDATA>
              <TALLYMESSAGE xmlns:UDF="TallyUDF">
                <GROUP NAME="${this.escapeXml(name)}" ACTION="Create">
                  <NAME>${this.escapeXml(name)}</NAME>
                  <PARENT>${this.escapeXml(parentGroup)}</PARENT>
                  <ISSUBLEDGER>${input.isSubledger ? "Yes" : "No"}</ISSUBLEDGER>
                </GROUP>
              </TALLYMESSAGE>
            </REQUESTDATA>
          </IMPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Generate XML to create a Master Ledger in TallyPrime
   */
  public static createLedgerXml(input: CreateLedgerInput, companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const mailingName = input.mailingName || input.name;
    const isPositive = input.isDeemedPositive ?? ((input.openingBalance || 0) < 0 ? false : true);
    const deemedPositiveStr = isPositive ? "Yes" : "No";

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Import</TALLYREQUEST>
          <TYPE>Data</TYPE>
          <ID>All Masters</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              ${compHeader}
            </STATICVARIABLES>
          </DESC>
          <DATA>
            <TALLYMESSAGE xmlns:UDF="TallyUDF">
              <LEDGER NAME="${this.escapeXml(input.name)}" ACTION="Create">
                <NAME>${this.escapeXml(input.name)}</NAME>
                <PARENT>${this.escapeXml(input.parentGroup)}</PARENT>
                <OPENINGBALANCE>${input.openingBalance || 0}</OPENINGBALANCE>
                <ISDEEMEDPOSITIVE>${deemedPositiveStr}</ISDEEMEDPOSITIVE>
                <MAILINGNAME>${this.escapeXml(mailingName)}</MAILINGNAME>
                ${input.address ? `<ADDRESS.LIST><ADDRESS>${this.escapeXml(input.address)}</ADDRESS></ADDRESS.LIST>` : ""}
                ${input.state ? `<STATENAME>${this.escapeXml(input.state)}</STATENAME>` : ""}
                ${input.country ? `<COUNTRYNAME>${this.escapeXml(input.country)}</COUNTRYNAME>` : ""}
                ${input.pincode ? `<PINCODE>${this.escapeXml(input.pincode)}</PINCODE>` : ""}
                ${input.panNumber ? `<INCOMETAXNUMBER>${this.escapeXml(input.panNumber)}</INCOMETAXNUMBER>` : ""}
                ${input.gstin ? `<PARTYGSTIN>${this.escapeXml(input.gstin)}</PARTYGSTIN>` : ""}
              </LEDGER>
            </TALLYMESSAGE>
          </DATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Generate array of 4 CreateVoucherInput objects for standard GST month-end closing
   */
  public static createGstClosingBatchVouchers(input: GstClosingBatchInput): CreateVoucherInput[] {
    const vouchers: CreateVoucherInput[] = [];
    const date = input.monthDate;
    const comp = input.companyName;

    // 1. ITC Claim Voucher (Dr Electronic Credit Ledger / Cr INPUT GST)
    const itcEntries: VoucherEntryInput[] = [];
    if (input.itcClaim.igst && input.itcClaim.igst > 0) {
      itcEntries.push({ ledgerName: "Electronic Credit Ledger Igst", amount: input.itcClaim.igst, isDeemedPositive: true });
    }
    if (input.itcClaim.cgst > 0) {
      itcEntries.push({ ledgerName: "Electronic Credit Ledger Cgst", amount: input.itcClaim.cgst, isDeemedPositive: true });
    }
    if (input.itcClaim.sgst > 0) {
      itcEntries.push({ ledgerName: "Electronic Credit Ledger Sgst", amount: input.itcClaim.sgst, isDeemedPositive: true });
    }
    if (input.itcClaim.igst && input.itcClaim.igst > 0) {
      itcEntries.push({ ledgerName: "INPUT IGST", amount: input.itcClaim.igst, isDeemedPositive: false });
    }
    if (input.itcClaim.cgst > 0) {
      itcEntries.push({ ledgerName: "INPUT CGST", amount: input.itcClaim.cgst, isDeemedPositive: false });
    }
    if (input.itcClaim.sgst > 0) {
      itcEntries.push({ ledgerName: "INPUT SGST", amount: input.itcClaim.sgst, isDeemedPositive: false });
    }

    if (itcEntries.length > 0) {
      vouchers.push({
        voucherType: "Journal",
        date,
        companyName: comp,
        narration: `Being transfer of eligible ITC claimed in GSTR-3B Table 4 for ${input.monthName} to Electronic Credit Ledger`,
        entries: itcEntries
      });
    }

    // 2. Inward RCM Liability & Credit Voucher (Dr INPUT GST / Cr RCM Payable)
    if (input.rcmInward && ((input.rcmInward.cgst > 0) || (input.rcmInward.sgst > 0) || ((input.rcmInward.igst || 0) > 0))) {
      const rcmEntries: VoucherEntryInput[] = [];
      let totalRcm = input.rcmInward.totalRcmPayable || 0;

      if (input.rcmInward.igst && input.rcmInward.igst > 0) {
        rcmEntries.push({ ledgerName: "INPUT IGST", amount: input.rcmInward.igst, isDeemedPositive: true });
        if (!input.rcmInward.totalRcmPayable) totalRcm += input.rcmInward.igst;
      }
      if (input.rcmInward.cgst > 0) {
        rcmEntries.push({ ledgerName: "INPUT CGST", amount: input.rcmInward.cgst, isDeemedPositive: true });
        if (!input.rcmInward.totalRcmPayable) totalRcm += input.rcmInward.cgst;
      }
      if (input.rcmInward.sgst > 0) {
        rcmEntries.push({ ledgerName: "INPUT SGST", amount: input.rcmInward.sgst, isDeemedPositive: true });
        if (!input.rcmInward.totalRcmPayable) totalRcm += input.rcmInward.sgst;
      }

      rcmEntries.push({ ledgerName: "RCM Payable", amount: totalRcm, isDeemedPositive: false });

      vouchers.push({
        voucherType: "Journal",
        date,
        companyName: comp,
        narration: `Being inward reverse charge GST liability and ITC booked for ${input.monthName} as per GSTR-3B Table 3.1(d)`,
        entries: rcmEntries
      });
    }

    // 3. Outward Tax Set-off Voucher (Dr OUTPUT GST / Cr Credit Ledger / Cr GST Payable)
    const setOffEntries: VoucherEntryInput[] = [];
    if (input.outputSetOff.igst && input.outputSetOff.igst > 0) {
      setOffEntries.push({ ledgerName: "OUTPUT IGST", amount: input.outputSetOff.igst, isDeemedPositive: true });
    }
    if (input.outputSetOff.cgst > 0) {
      setOffEntries.push({ ledgerName: "OUTPUT CGST", amount: input.outputSetOff.cgst, isDeemedPositive: true });
    }
    if (input.outputSetOff.sgst > 0) {
      setOffEntries.push({ ledgerName: "OUTPUT SGST", amount: input.outputSetOff.sgst, isDeemedPositive: true });
    }

    const creditCgst = input.outputSetOff.paidViaCreditCgst ?? input.outputSetOff.cgst;
    const creditSgst = input.outputSetOff.paidViaCreditSgst ?? input.outputSetOff.sgst;
    const creditIgst = input.outputSetOff.paidViaCreditIgst || 0;

    if (creditIgst > 0) {
      setOffEntries.push({ ledgerName: "Electronic Credit Ledger Igst", amount: creditIgst, isDeemedPositive: false });
    }
    if (creditCgst > 0) {
      setOffEntries.push({ ledgerName: "Electronic Credit Ledger Cgst", amount: creditCgst, isDeemedPositive: false });
    }
    if (creditSgst > 0) {
      setOffEntries.push({ ledgerName: "Electronic Credit Ledger Sgst", amount: creditSgst, isDeemedPositive: false });
    }
    if (input.outputSetOff.cashTaxPayable && input.outputSetOff.cashTaxPayable > 0) {
      setOffEntries.push({ ledgerName: "GST Payable", amount: input.outputSetOff.cashTaxPayable, isDeemedPositive: false });
    }

    if (setOffEntries.length > 0) {
      vouchers.push({
        voucherType: "Journal",
        date,
        companyName: comp,
        narration: `Being set off of ${input.monthName} output tax liability against Electronic Credit Ledger as per GSTR-3B Table 6.1`,
        entries: setOffEntries
      });
    }

    // 4. Cash Settlement Voucher (Dr RCM Payable, Late Fees, Interest / Cr Cash)
    if (input.cashSettlement) {
      const cashEntries: VoucherEntryInput[] = [];
      let totalCash = input.cashSettlement.totalCash || 0;

      if (input.cashSettlement.rcmCash && input.cashSettlement.rcmCash > 0) {
        cashEntries.push({ ledgerName: "RCM Payable", amount: input.cashSettlement.rcmCash, isDeemedPositive: true });
        if (!input.cashSettlement.totalCash) totalCash += input.cashSettlement.rcmCash;
      }
      if (input.cashSettlement.lateFeeCgst && input.cashSettlement.lateFeeCgst > 0) {
        cashEntries.push({ ledgerName: "Late Fee Payable Cgst", amount: input.cashSettlement.lateFeeCgst, isDeemedPositive: true });
        if (!input.cashSettlement.totalCash) totalCash += input.cashSettlement.lateFeeCgst;
      }
      if (input.cashSettlement.lateFeeSgst && input.cashSettlement.lateFeeSgst > 0) {
        cashEntries.push({ ledgerName: "Late Fee Payable Sgst", amount: input.cashSettlement.lateFeeSgst, isDeemedPositive: true });
        if (!input.cashSettlement.totalCash) totalCash += input.cashSettlement.lateFeeSgst;
      }
      if (input.cashSettlement.interest && input.cashSettlement.interest > 0) {
        cashEntries.push({ ledgerName: "Interest Payable", amount: input.cashSettlement.interest, isDeemedPositive: true });
        if (!input.cashSettlement.totalCash) totalCash += input.cashSettlement.interest;
      }

      if (cashEntries.length > 0) {
        cashEntries.push({ ledgerName: "Cash", amount: totalCash, isDeemedPositive: false });
        vouchers.push({
          voucherType: "Journal",
          date,
          companyName: comp,
          narration: `Being payment of RCM GST, late fees, and interest in cash via GSTR-3B challan for ${input.monthName}`,
          entries: cashEntries
        });
      }
    }

    return vouchers;
  }

  /**
   * Delete voucher by Master ID and Date
   */
  public static deleteVoucherXml(masterId: string, date: string, companyName?: string): string {
    if (!/^\d+$/.test(masterId)) throw new Error("Invalid voucher Master ID");
    const compHeader = companyName ? `<STATICVARIABLES><SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES>` : "";
    const dateFormatted = this.formatTallyDate(date);
    return `
      <ENVELOPE>
        <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
        <BODY>
          <IMPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>All Masters</REPORTNAME>
              ${compHeader}
            </REQUESTDESC>
            <REQUESTDATA>
              <TALLYMESSAGE xmlns:UDF="TallyUDF">
                <VOUCHER DATE="${dateFormatted}" TAGNAME="Master ID" TAGVALUE="${masterId}" ACTION="Delete">
                </VOUCHER>
              </TALLYMESSAGE>
            </REQUESTDATA>
          </IMPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  private static escapeTdlStringLiteral(text: string): string {
    return this.escapeXml(text.replace(/"/g, '\\"'));
  }

  /**
   * Escape XML special characters
   */
  public static escapeXml(text?: string): string {
    if (!text) return "";
    return text
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  /**
   * Get Ledger Monthly Summary XML (month-by-month debits, credits, closing balance)
   */
  public static getLedgerMonthlySummaryXml(
    ledgerName: string,
    fromDate?: string,
    toDate?: string,
    companyName?: string
  ): string {
    const compHeader = companyName
      ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>`
      : "";
    const fromDateTag = fromDate ? `<SVFROMDATE>${this.formatTallyDate(fromDate)}</SVFROMDATE>` : "";
    const toDateTag = toDate ? `<SVTODATE>${this.formatTallyDate(toDate)}</SVTODATE>` : "";

    return `
      <ENVELOPE>
        <HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER>
        <BODY>
          <EXPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Ledger Monthly Summary</REPORTNAME>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
                <LEDGERNAME>${this.escapeXml(ledgerName)}</LEDGERNAME>
                ${fromDateTag}
                ${toDateTag}
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
          </EXPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Get instant closing balance and movement summary for a ledger
   */
  public static getLedgerBalanceXml(
    ledgerName: string,
    asOnDate?: string,
    companyName?: string
  ): string {
    const compHeader = companyName
      ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>`
      : "";
    const dateTag = asOnDate ? `<SVTODATE>${this.formatTallyDate(asOnDate)}</SVTODATE>` : "";
    const escaped = this.escapeTdlStringLiteral(ledgerName);

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Data</TYPE>
          <ID>LedgerBalReport</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${dateTag}
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <REPORT NAME="LedgerBalReport"><FORMS>F</FORMS></REPORT>
                <FORM NAME="F"><PARTS>P</PARTS></FORM>
                <PART NAME="P"><LINES>L</LINES><REPEAT>L : C</REPEAT><SCROLLED>Vertical</SCROLLED></PART>
                <LINE NAME="L"><FIELDS>FName, FParent, FOpBal, FClBal, FDrTot, FCrTot</FIELDS></LINE>
                <FIELD NAME="FName"><SET>$Name</SET></FIELD>
                <FIELD NAME="FParent"><SET>$Parent</SET></FIELD>
                <FIELD NAME="FOpBal"><USE>Amount Field</USE><SET>$OpeningBalance</SET></FIELD>
                <FIELD NAME="FClBal"><USE>Amount Field</USE><SET>$ClosingBalance</SET></FIELD>
                <FIELD NAME="FDrTot"><SET>$DebitTotals</SET></FIELD>
                <FIELD NAME="FCrTot"><SET>$CreditTotals</SET></FIELD>
                <COLLECTION NAME="C">
                  <TYPE>Ledger</TYPE>
                  <FETCH>Name, Parent, OpeningBalance, ClosingBalance, DebitTotals, CreditTotals</FETCH>
                  <FILTER>IsTargetLedger</FILTER>
                </COLLECTION>
                <SYSTEM TYPE="Formulae" NAME="IsTargetLedger">$$Upper:$Name = $$Upper:"${escaped}" OR $Name = "${escaped}"</SYSTEM>
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Generate XML to alter an existing Master Ledger in TallyPrime (only emits specified tags)
   */
  public static alterLedgerXml(input: AlterLedgerInput, companyName?: string): string {
    if (!input.ledgerName?.trim()) throw new Error("ledgerName is required");
    if (input.newName !== undefined && input.newName.trim() === "") {
      throw new Error("newName cannot be blank or whitespace-only");
    }
    if (input.parentGroup !== undefined && input.parentGroup.trim() === "") {
      throw new Error("parentGroup cannot be blank or whitespace-only");
    }
    if (input.openingBalance !== undefined) {
      if (!Number.isFinite(input.openingBalance) || input.openingBalance < 0) {
        throw new Error("openingBalance must be a non-negative finite number");
      }
      moneyUnits(input.openingBalance);
      if (input.openingBalanceType !== "Dr" && input.openingBalanceType !== "Cr") {
        throw new Error("openingBalanceType ('Dr' or 'Cr') is required when openingBalance is provided");
      }
    }

    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const parts: string[] = [];

    if (input.newName !== undefined && input.newName.trim()) {
      parts.push(`<NAME>${this.escapeXml(input.newName.trim())}</NAME>`);
    }
    if (input.parentGroup !== undefined && input.parentGroup.trim()) {
      parts.push(`<PARENT>${this.escapeXml(input.parentGroup.trim())}</PARENT>`);
    }
    if (input.openingBalance !== undefined) {
      const signed = input.openingBalanceType === "Dr" ? -Math.abs(input.openingBalance) : Math.abs(input.openingBalance);
      parts.push(`<OPENINGBALANCE>${signed === 0 ? "0.00" : signed.toFixed(2)}</OPENINGBALANCE>`);
    }
    if (input.pan !== undefined) {
      parts.push(`<INCOMETAXNUMBER>${this.escapeXml(input.pan)}</INCOMETAXNUMBER>`);
    }
    if (input.gstin !== undefined) {
      parts.push(`<PARTYGSTIN>${this.escapeXml(input.gstin)}</PARTYGSTIN>`);
    }
    if (input.gstRegistrationType !== undefined) {
      parts.push(`<GSTREGISTRATIONTYPE>${this.escapeXml(input.gstRegistrationType)}</GSTREGISTRATIONTYPE>`);
    }
    if (input.isTdsApplicable !== undefined) {
      parts.push(`<ISTDSAPPLICABLE>${input.isTdsApplicable ? "Yes" : "No"}</ISTDSAPPLICABLE>`);
    }
    if (input.tdsDeducteeType !== undefined) {
      parts.push(`<TDSDEDUCTEETYPE>${this.escapeXml(input.tdsDeducteeType)}</TDSDEDUCTEETYPE>`);
    }

    if (parts.length === 0) {
      throw new Error("At least one ledger field to alter must be provided");
    }

    return `
      <ENVELOPE>
        <HEADER>
          <TALLYREQUEST>Import Data</TALLYREQUEST>
        </HEADER>
        <BODY>
          <IMPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>All Masters</REPORTNAME>
              <STATICVARIABLES>
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
            <REQUESTDATA>
              <TALLYMESSAGE xmlns:UDF="TallyUDF">
                <LEDGER NAME="${this.escapeXml(input.ledgerName)}" ACTION="Alter">
                  ${parts.join("\n                  ")}
                </LEDGER>
              </TALLYMESSAGE>
            </REQUESTDATA>
          </IMPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Un-truncated lightweight voucher summary Report for audit summary analytics.
   * Uses a scalar TDL REPORT instead of a full Voucher Collection export so TallyPrime
   * does not serialize nested ledger/bank sub-trees for thousands of vouchers.
   */
  public static getVoucherSummaryLightXml(dates?: DateFilter, companyName?: string): string {
    const compHeader = companyName ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>` : "";
    const svFrom = dates?.fromDate ? `<SVFROMDATE>${this.formatTallyDate(dates.fromDate)}</SVFROMDATE>` : "";
    const svTo = dates?.toDate ? `<SVTODATE>${this.formatTallyDate(dates.toDate)}</SVTODATE>` : "";

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Data</TYPE>
          <ID>MCP_VoucherSummary</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${svFrom}
              ${svTo}
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <REPORT NAME="MCP_VoucherSummary"><FORMS>F</FORMS></REPORT>
                <FORM NAME="F"><PARTS>P</PARTS></FORM>
                <PART NAME="P"><LINES>L</LINES><REPEAT>L : MCP_VoucherSummaryCol</REPEAT><SCROLLED>Vertical</SCROLLED></PART>
                <LINE NAME="L"><FIELDS>FMID, FDate, FVType, FParty</FIELDS></LINE>
                <FIELD NAME="FMID"><SET>$MasterId</SET></FIELD>
                <FIELD NAME="FDate"><SET>$Date</SET></FIELD>
                <FIELD NAME="FVType"><SET>$VoucherTypeName</SET></FIELD>
                <FIELD NAME="FParty"><SET>$PartyLedgerName</SET></FIELD>
                <COLLECTION NAME="MCP_VoucherSummaryCol" ISMODIFY="No">
                  <TYPE>Voucher</TYPE>
                  <FETCH>MasterId, Date, VoucherTypeName, PartyLedgerName</FETCH>
                </COLLECTION>
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Search / find vouchers with criteria (lightweight non-wildcard fetch + one-sided Journal amount)
   */
  public static findVouchersXml(filters: {
    ledgerName?: string;
    voucherType?: string;
    fromDate?: string;
    toDate?: string;
    narrationContains?: string;
    companyName?: string;
  }): string {
    const compHeader = filters.companyName
      ? `<SVCURRENTCOMPANY>${this.escapeXml(filters.companyName)}</SVCURRENTCOMPANY>`
      : "";
    const fromTag = filters.fromDate ? `<SVFROMDATE>${this.formatTallyDate(filters.fromDate)}</SVFROMDATE>` : "";
    const toTag = filters.toDate ? `<SVTODATE>${this.formatTallyDate(filters.toDate)}</SVTODATE>` : "";

    const formulaParts: string[] = [];
    if (filters.voucherType) {
      formulaParts.push(`$VoucherTypeName = "${this.escapeTdlStringLiteral(filters.voucherType)}"`);
    }
    if (filters.ledgerName) {
      formulaParts.push(`$$FilterCount:AllLedgerEntries:IsLedgerMatching > 0`);
    }
    if (filters.narrationContains) {
      formulaParts.push(`$Narration Contains "${this.escapeTdlStringLiteral(filters.narrationContains)}"`);
    }

    const filterExpr = formulaParts.length > 0 ? formulaParts.join(" AND ") : "Yes";
    const ledgerFilterFormula = filters.ledgerName
      ? `<SYSTEM TYPE="Formulae" NAME="IsLedgerMatching">$$Upper:$LedgerName = $$Upper:"${this.escapeTdlStringLiteral(filters.ledgerName)}" OR $LedgerName = "${this.escapeTdlStringLiteral(filters.ledgerName)}"</SYSTEM>`
      : "";

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Data</TYPE>
          <ID>FindVchReport</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${fromTag}
              ${toTag}
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <REPORT NAME="FindVchReport"><FORMS>F</FORMS></REPORT>
                <FORM NAME="F"><PARTS>P</PARTS></FORM>
                <PART NAME="P"><LINES>L</LINES><REPEAT>L : FindVchCollection</REPEAT><SCROLLED>Vertical</SCROLLED></PART>
                <LINE NAME="L"><FIELDS>FDate, FVType, FVNo, FMID, FAmt, FNarr, FAlterId, FParty</FIELDS></LINE>
                <FIELD NAME="FDate"><SET>$Date</SET></FIELD>
                <FIELD NAME="FVType"><SET>$VoucherTypeName</SET></FIELD>
                <FIELD NAME="FVNo"><SET>$VoucherNumber</SET></FIELD>
                <FIELD NAME="FMID"><SET>$MasterId</SET></FIELD>
                <FIELD NAME="FAmt"><SET>If NOT $$IsEmpty:$Amount Then $Amount Else $$FilterAmtTotal:AllLedgerEntries:IsPositiveEntry:$Amount</SET></FIELD>
                <FIELD NAME="FNarr"><SET>$Narration</SET></FIELD>
                <FIELD NAME="FAlterId"><SET>$AlterId</SET></FIELD>
                <FIELD NAME="FParty"><SET>$PartyLedgerName</SET></FIELD>
                <COLLECTION NAME="FindVchCollection">
                  <TYPE>Voucher</TYPE>
                  <FETCH>Date, VoucherTypeName, VoucherNumber, MasterId, AlterId, Amount, Narration, PartyLedgerName, LedgerEntries.LedgerName, LedgerEntries.Amount, LedgerEntries.IsDeemedPositive</FETCH>
                  <FILTER>IsMatchingVch</FILTER>
                </COLLECTION>
                <SYSTEM TYPE="Formulae" NAME="IsMatchingVch">${filterExpr}</SYSTEM>
                <SYSTEM TYPE="Formulae" NAME="IsPositiveEntry">$IsDeemedPositive</SYSTEM>
                ${ledgerFilterFormula}
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Search vouchers containing a specific stock item across date range
   */
  public static findVouchersByStockItemXml(
    stockItemName: string,
    fromDate?: string,
    toDate?: string,
    companyName?: string
  ): string {
    const compHeader = companyName
      ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>`
      : "";
    const fromTag = fromDate ? `<SVFROMDATE>${this.formatTallyDate(fromDate)}</SVFROMDATE>` : "";
    const toTag = toDate ? `<SVTODATE>${this.formatTallyDate(toDate)}</SVTODATE>` : "";
    const escaped = this.escapeTdlStringLiteral(stockItemName);

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Data</TYPE>
          <ID>FindStockVchReport</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${fromTag}
              ${toTag}
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <REPORT NAME="FindStockVchReport"><FORMS>F</FORMS></REPORT>
                <FORM NAME="F"><PARTS>P</PARTS></FORM>
                <PART NAME="P"><LINES>L</LINES><REPEAT>L : C</REPEAT><SCROLLED>Vertical</SCROLLED></PART>
                <LINE NAME="L"><FIELDS>FDate, FVType, FVNo, FMID, FAmt, FNarr, FParty</FIELDS></LINE>
                <FIELD NAME="FDate"><SET>$Date</SET></FIELD>
                <FIELD NAME="FVType"><SET>$VoucherTypeName</SET></FIELD>
                <FIELD NAME="FVNo"><SET>$VoucherNumber</SET></FIELD>
                <FIELD NAME="FMID"><SET>$MasterId</SET></FIELD>
                <FIELD NAME="FAmt"><SET>$Amount</SET></FIELD>
                <FIELD NAME="FNarr"><SET>$Narration</SET></FIELD>
                <FIELD NAME="FParty"><SET>$PartyLedgerName</SET></FIELD>
                <COLLECTION NAME="C">
                  <TYPE>Voucher</TYPE>
                  <FETCH>Date, VoucherTypeName, VoucherNumber, MasterId, Amount, Narration, PartyLedgerName, AllInventoryEntries.StockItemName</FETCH>
                  <FILTER>HasStockItem</FILTER>
                </COLLECTION>
                <SYSTEM TYPE="Formulae" NAME="HasStockItem">$$FilterCount:AllInventoryEntries:IsMatchingStockItem > 0</SYSTEM>
                <SYSTEM TYPE="Formulae" NAME="IsMatchingStockItem">$$Upper:$StockItemName = $$Upper:"${escaped}" OR $StockItemName = "${escaped}"</SYSTEM>
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Get instant stock item snapshot (Closing balance, closing rate, closing value, units, parent)
   */
  public static getStockItemBalanceXml(
    stockItemName: string,
    asOnDate?: string,
    companyName?: string
  ): string {
    const compHeader = companyName
      ? `<SVCURRENTCOMPANY>${this.escapeXml(companyName)}</SVCURRENTCOMPANY>`
      : "";
    const dateTag = asOnDate ? `<SVTODATE>${this.formatTallyDate(asOnDate)}</SVTODATE>` : "";
    const escaped = this.escapeTdlStringLiteral(stockItemName);

    return `
      <ENVELOPE>
        <HEADER>
          <VERSION>1</VERSION>
          <TALLYREQUEST>Export</TALLYREQUEST>
          <TYPE>Data</TYPE>
          <ID>StockBalReport</ID>
        </HEADER>
        <BODY>
          <DESC>
            <STATICVARIABLES>
              <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              ${dateTag}
              ${compHeader}
            </STATICVARIABLES>
            <TDL>
              <TDLMESSAGE>
                <REPORT NAME="StockBalReport"><FORMS>F</FORMS></REPORT>
                <FORM NAME="F"><PARTS>P</PARTS></FORM>
                <PART NAME="P"><LINES>L</LINES><REPEAT>L : C</REPEAT><SCROLLED>Vertical</SCROLLED></PART>
                <LINE NAME="L"><FIELDS>FName, FParent, FBaseUnits, FOpBal, FClBal, FClRate, FClVal</FIELDS></LINE>
                <FIELD NAME="FName"><SET>$Name</SET></FIELD>
                <FIELD NAME="FParent"><SET>$Parent</SET></FIELD>
                <FIELD NAME="FBaseUnits"><SET>$BaseUnits</SET></FIELD>
                <FIELD NAME="FOpBal"><SET>$OpeningBalance</SET></FIELD>
                <FIELD NAME="FClBal"><SET>$ClosingBalance</SET></FIELD>
                <FIELD NAME="FClRate"><SET>$ClosingRate</SET></FIELD>
                <FIELD NAME="FClVal"><SET>$ClosingValue</SET></FIELD>
                <COLLECTION NAME="C">
                  <TYPE>StockItem</TYPE>
                  <FETCH>Name, Parent, BaseUnits, OpeningBalance, ClosingBalance, ClosingRate, ClosingValue</FETCH>
                  <FILTER>IsTargetItem</FILTER>
                </COLLECTION>
                <SYSTEM TYPE="Formulae" NAME="IsTargetItem">$$Upper:$Name = $$Upper:"${escaped}" OR $Name = "${escaped}"</SYSTEM>
              </TDLMESSAGE>
            </TDL>
          </DESC>
        </BODY>
      </ENVELOPE>
    `.trim();
  }

  /**
   * Alter an existing voucher XML (supports both accounting and item invoices)
   */
  public static alterVoucherXml(input: CreateVoucherInput & { masterId: string; originalDate?: string }): string {
    if (!/^\d+$/.test(input.masterId)) throw new Error("Invalid voucher Master ID");
    validateVoucher(input);
    const compHeader = input.companyName
      ? `<SVCURRENTCOMPANY>${this.escapeXml(input.companyName)}</SVCURRENTCOMPANY>`
      : "";
    const dateFormatted = this.formatTallyDate(input.date);
    const narrationTag = input.narration ? `<NARRATION>${this.escapeXml(input.narration)}</NARRATION>` : "";
    const vchNumberTag = input.voucherNumber ? `<VOUCHERNUMBER>${this.escapeXml(input.voucherNumber)}</VOUCHERNUMBER>` : "";
    const partyLedgerTag = input.partyLedgerName ? `<PARTYLEDGERNAME>${this.escapeXml(input.partyLedgerName)}</PARTYLEDGERNAME>` : "";

    const hasInventory = input.inventoryEntries && input.inventoryEntries.length > 0;
    const isInvoice = input.isInvoice ?? hasInventory;
    const objView = isInvoice ? "Invoice Voucher View" : "Accounting Voucher View";
    const listTag = isInvoice ? "LEDGERENTRIES.LIST" : "ALLLEDGERENTRIES.LIST";

    const ledgerEntriesXml = (input.entries || [])
      .map((entry) => {
        const isPositive = entry.isDeemedPositive ?? (entry.amount < 0 ? false : true);
        const deemedPositiveStr = isPositive ? "Yes" : "No";
        const absAmount = Math.abs(entry.amount);
        const formattedAmount = isPositive ? `-${absAmount.toFixed(2)}` : `${absAmount.toFixed(2)}`;
        const isParty = (input.partyLedgerName && entry.ledgerName === input.partyLedgerName)
          ? "<ISPARTYLEDGER>Yes</ISPARTYLEDGER>"
          : "";

        const billAllocationsXml = entry.billAllocations
          ? entry.billAllocations
              .map(
                (bill) => `
              <BILLALLOCATIONS.LIST>
                <NAME>${this.escapeXml(bill.name)}</NAME>
                <BILLTYPE>${bill.billType || "New Ref"}</BILLTYPE>
                <AMOUNT>${bill.amount}</AMOUNT>
              </BILLALLOCATIONS.LIST>
            `
              )
              .join("")
          : "";

        return `
          <${listTag}>
            <LEDGERNAME>${this.escapeXml(entry.ledgerName)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>${deemedPositiveStr}</ISDEEMEDPOSITIVE>
            ${isParty}
            <AMOUNT>${formattedAmount}</AMOUNT>
            ${billAllocationsXml}
            ${entry.preservedSubListsXml || ""}
          </${listTag}>
        `;
      })
      .join("");

    const inventoryEntriesXml = this.buildInventoryEntriesXml(input.inventoryEntries);

    return `
      <ENVELOPE>
        <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
        <BODY>
          <IMPORTDATA>
            <REQUESTDESC>
              <REPORTNAME>Vouchers</REPORTNAME>
              <STATICVARIABLES>
                ${compHeader}
              </STATICVARIABLES>
            </REQUESTDESC>
            <REQUESTDATA>
              <TALLYMESSAGE xmlns:UDF="TallyUDF">
                <VOUCHER DATE="${this.formatTallyDate(input.originalDate || input.date)}" TAGNAME="Master ID" TAGVALUE="${input.masterId}" ACTION="Alter" OBJVIEW="${objView}">
                  <DATE>${dateFormatted}</DATE>
                  <VOUCHERTYPENAME>${this.escapeXml(input.voucherType)}</VOUCHERTYPENAME>
                  ${vchNumberTag}
                  ${partyLedgerTag}
                  <PERSISTEDVIEW>${objView}</PERSISTEDVIEW>
                  <ISINVOICE>${isInvoice ? "Yes" : "No"}</ISINVOICE>
                  ${narrationTag}
                  ${inventoryEntriesXml}
                  ${ledgerEntriesXml}
                </VOUCHER>
              </TALLYMESSAGE>
            </REQUESTDATA>
          </IMPORTDATA>
        </BODY>
      </ENVELOPE>
    `.trim();
  }
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (Array.isArray(val)) return val;
  if (val === undefined || val === null || (typeof val === "string" && val.trim() === "")) return [];
  return [val];
}

function scalarText(val: any): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "object") {
    return val["#text"] !== undefined && val["#text"] !== null ? String(val["#text"]).trim() : "";
  }
  return String(val).trim();
}

function parseMoneySafe(val: any): number {
  const text = scalarText(val);
  if (!text) return 0;
  try {
    return parseTallyMoney(text);
  } catch {
    const num = Number(text.replace(/,/g, ""));
    return Number.isFinite(num) ? num : 0;
  }
}

export interface NormalizedLedger {
  name: string;
  parent: string;
  openingBalance: string;
  openingValue: number;
  openingType: "Dr" | "Cr";
  debitTotal: string;
  debitValue: number;
  creditTotal: string;
  creditValue: number;
  closingBalance: string;
  closingValue: number;
  closingType: "Dr" | "Cr";
  pan: string;
  gstin: string;
  isTdsApplicable: boolean;
  tdsDeducteeType: string;
  bankAccountNumber: string;
  ifscCode: string;
}

export function normalizeLedgersResponse(json: any): NormalizedLedger[] {
  const direct = asArray(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.LEDGER ?? json?.ENVELOPE?.COLLECTION?.LEDGER);
  const fromDataMessages = asArray(json?.ENVELOPE?.BODY?.DATA?.TALLYMESSAGE).flatMap((m: any) =>
    m?.LEDGER ? asArray(m.LEDGER) : (m?.NAME || m?.["@_NAME"]) ? [m] : []
  );
  const fromImportMessages = asArray(json?.ENVELOPE?.BODY?.IMPORTDATA?.REQUESTDATA?.TALLYMESSAGE).flatMap((m: any) =>
    asArray(m?.LEDGER)
  );

  const rawNodes = direct.length > 0 ? direct : fromDataMessages.length > 0 ? fromDataMessages : fromImportMessages;
  const results: NormalizedLedger[] = [];

  for (const l of rawNodes) {
    if (!l || typeof l !== "object") continue;
    const name = scalarText(l.NAME) || scalarText(l["@_NAME"]) || scalarText(l["LANGUAGENAME.LIST"]?.["NAME.LIST"]?.NAME);
    if (!name) continue;
    const openingStr = scalarText(l.OPENINGBALANCE) || "0.00";
    const openingValue = parseMoneySafe(l.OPENINGBALANCE);
    const debitStr = scalarText(l.DEBITTOTALS) || "0.00";
    const debitValue = Math.abs(parseMoneySafe(l.DEBITTOTALS));
    const creditStr = scalarText(l.CREDITTOTALS) || "0.00";
    const creditValue = Math.abs(parseMoneySafe(l.CREDITTOTALS));
    const closingStr = scalarText(l.CLOSINGBALANCE) || "0.00";
    const closingValue = parseMoneySafe(l.CLOSINGBALANCE);

    const bankDetails = Array.isArray(l["BANKDETAILS.LIST"]) ? l["BANKDETAILS.LIST"][0] : l["BANKDETAILS.LIST"];

    results.push({
      name,
      parent: scalarText(l.PARENT),
      openingBalance: openingStr,
      openingValue,
      openingType: openingValue < 0 ? "Dr" : "Cr",
      debitTotal: debitStr,
      debitValue,
      creditTotal: creditStr,
      creditValue,
      closingBalance: closingStr,
      closingValue,
      closingType: closingValue < 0 ? "Dr" : "Cr",
      pan: scalarText(l.INCOMETAXNUMBER),
      gstin: scalarText(l.PARTYGSTIN),
      isTdsApplicable: /^yes$/i.test(scalarText(l.ISTDSAPPLICABLE)),
      tdsDeducteeType: scalarText(l.TDSDEDUCTEETYPE),
      bankAccountNumber: scalarText(bankDetails?.ACCOUNTNUMBER ?? l.ACCOUNTNUMBER ?? l["BANKDETAILS.ACCOUNTNUMBER"]),
      ifscCode: scalarText(bankDetails?.IFSCCODE ?? l.IFSCCODE ?? l["BANKDETAILS.IFSCCODE"])
    });
  }

  return results;
}

export interface NormalizedGroup {
  name: string;
  parent: string;
  isRevenue: boolean;
  isDeemedPositive: boolean;
}

export function normalizeGroupsResponse(json: any): NormalizedGroup[] {
  const direct = asArray(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.GROUP ?? json?.ENVELOPE?.COLLECTION?.GROUP);
  const fromImportMessages = asArray(json?.ENVELOPE?.BODY?.IMPORTDATA?.REQUESTDATA?.TALLYMESSAGE).flatMap((m: any) =>
    asArray(m?.GROUP)
  );
  const fromDataMessages = asArray(json?.ENVELOPE?.BODY?.DATA?.TALLYMESSAGE).flatMap((m: any) =>
    m?.GROUP ? asArray(m.GROUP) : []
  );

  const rawNodes = direct.length > 0 ? direct : fromImportMessages.length > 0 ? fromImportMessages : fromDataMessages;
  const results: NormalizedGroup[] = [];

  for (const g of rawNodes) {
    if (!g || typeof g !== "object") continue;
    const name =
      scalarText(g["@_NAME"]) ||
      scalarText(g.NAME) ||
      scalarText(g["LANGUAGENAME.LIST"]?.["NAME.LIST"]?.NAME);
    if (!name) continue;
    results.push({
      name,
      parent: scalarText(g.PARENT),
      isRevenue: /^yes$/i.test(scalarText(g.ISREVENUE)),
      isDeemedPositive: /^yes$/i.test(scalarText(g.ISDEEMEDPOSITIVE))
    });
  }

  return results;
}

export interface NormalizedStockItem {
  name: string;
  parent: string;
  baseUnits: string;
  openingBalance: string;
  closingBalance: string;
  closingQty: string;
  closingRate: string;
  closingValue: number;
}

export function normalizeStockItemsResponse(json: any): NormalizedStockItem[] {
  const direct = asArray(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.STOCKITEM ?? json?.ENVELOPE?.COLLECTION?.STOCKITEM);
  const fromImportMessages = asArray(json?.ENVELOPE?.BODY?.IMPORTDATA?.REQUESTDATA?.TALLYMESSAGE).flatMap((m: any) =>
    asArray(m?.STOCKITEM)
  );
  const colNodes = direct.length > 0 ? direct : fromImportMessages;
  if (colNodes.length > 0) {
    const items: NormalizedStockItem[] = [];
    for (const s of colNodes) {
      if (!s || typeof s !== "object") continue;
      const name = scalarText(s["@_NAME"]) || scalarText(s.NAME) || scalarText(s["LANGUAGENAME.LIST"]?.["NAME.LIST"]?.NAME);
      if (!name) continue;
      items.push({
        name,
        parent: scalarText(s.PARENT),
        baseUnits: scalarText(s.BASEUNITS),
        openingBalance: scalarText(s.OPENINGBALANCE),
        closingBalance: scalarText(s.CLOSINGBALANCE),
        closingQty: scalarText(s.CLOSINGBALANCE),
        closingRate: scalarText(s.CLOSINGRATE),
        closingValue: Math.abs(parseMoneySafe(s.CLOSINGVALUE))
      });
    }
    return items;
  }

  const root = json?.ENVELOPE?.BODY?.DATA ?? json?.ENVELOPE;
  const accNames = asArray(root?.DSPACCNAME);
  const stkInfos = asArray(root?.DSPSTKINFO);
  const ssBatches = asArray(root?.SSBATCH);
  if (accNames.length === 0) return [];

  const items: NormalizedStockItem[] = [];
  for (let i = 0; i < accNames.length; i++) {
    const name = scalarText(accNames[i]?.DSPDISPNAME ?? accNames[i]?.NAME ?? accNames[i]);
    if (!name) continue;
    const cl = stkInfos[i]?.DSPSTKCL ?? ssBatches[i] ?? {};
    items.push({
      name,
      parent: "",
      baseUnits: "",
      openingBalance: "",
      closingBalance: scalarText(cl.DSPCLQTY ?? cl.CLOSINGBALANCE),
      closingQty: scalarText(cl.DSPCLQTY ?? cl.CLOSINGBALANCE),
      closingRate: scalarText(cl.DSPCLRATE ?? cl.CLOSINGRATE),
      closingValue: Math.abs(parseMoneySafe(cl.DSPCLAMTA ?? cl.CLOSINGVALUE))
    });
  }
  return items;
}

export interface NormalizedDaybookVoucher {
  masterId: string;
  alterId: string;
  date: string;
  voucherType: string;
  voucherNumber: string;
  partyLedgerName: string;
  narration: string;
  amount: number;
  isInvoice: boolean;
}

export function normalizeDaybookResponse(json: any): NormalizedDaybookVoucher[] {
  const direct = asArray(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER ?? json?.ENVELOPE?.COLLECTION?.VOUCHER);
  const fromDataMessages = asArray(json?.ENVELOPE?.BODY?.DATA?.TALLYMESSAGE).flatMap((m: any) =>
    asArray(m?.VOUCHER)
  );
  const fromImportMessages = asArray(json?.ENVELOPE?.BODY?.IMPORTDATA?.REQUESTDATA?.TALLYMESSAGE).flatMap((m: any) =>
    asArray(m?.VOUCHER)
  );

  const rawNodes = direct.length > 0 ? direct : fromDataMessages.length > 0 ? fromDataMessages : fromImportMessages;
  const results: NormalizedDaybookVoucher[] = [];
  for (const v of rawNodes) {
    if (!v || typeof v !== "object") continue;
    const masterId = scalarText(v.MASTERID) || scalarText(v["@_MASTERID"]) || scalarText(v.MASTER_ID);
    const date = scalarText(v.DATE);
    const voucherType = scalarText(v.VOUCHERTYPENAME) || scalarText(v["@_VCHTYPE"]);
    if (!masterId && !date && !voucherType) continue;
    results.push({
      masterId,
      alterId: scalarText(v.ALTERID),
      date,
      voucherType,
      voucherNumber: scalarText(v.VOUCHERNUMBER),
      partyLedgerName: scalarText(v.PARTYLEDGERNAME),
      narration: scalarText(v.NARRATION),
      amount: Math.abs(parseMoneySafe(v.AMOUNT)),
      isInvoice: /^yes$/i.test(scalarText(v.ISINVOICE))
    });
  }
  return results;
}

export function normalizeVoucherSummaryResponse(json: any): Array<{
  masterId: string;
  date: string;
  voucherType: string;
  partyLedgerName: string;
}> {
  const reportRoot = json?.ENVELOPE?.BODY?.DATA ?? json?.ENVELOPE ?? {};
  const fmids = asArray(reportRoot.FMID);
  const fdates = asArray(reportRoot.FDATE);
  const fvtypes = asArray(reportRoot.FVTYPE);
  const fparties = asArray(reportRoot.FPARTY);
  if (fmids.length > 0 || fdates.length > 0 || fvtypes.length > 0) {
    const count = Math.max(fmids.length, fdates.length, fvtypes.length);
    const reportOut: Array<{ masterId: string; date: string; voucherType: string; partyLedgerName: string }> = [];
    for (let i = 0; i < count; i++) {
      const masterId = scalarText(fmids[i]);
      const date = scalarText(fdates[i]);
      const voucherType = scalarText(fvtypes[i]);
      if (!masterId && !date && !voucherType) continue;
      reportOut.push({
        masterId,
        date,
        voucherType,
        partyLedgerName: scalarText(fparties[i])
      });
    }
    return reportOut;
  }

  const direct = asArray(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER ?? json?.ENVELOPE?.COLLECTION?.VOUCHER);
  const fromImport = asArray(json?.ENVELOPE?.BODY?.IMPORTDATA?.REQUESTDATA?.TALLYMESSAGE).flatMap((m: any) =>
    asArray(m?.VOUCHER)
  );
  const rawNodes = direct.length > 0 ? direct : fromImport;
  const out: Array<{ masterId: string; date: string; voucherType: string; partyLedgerName: string }> = [];
  for (const v of rawNodes) {
    if (!v || typeof v !== "object") continue;
    const masterId = scalarText(v.MASTERID) || scalarText(v["@_MASTERID"]);
    const date = scalarText(v.DATE);
    const voucherType = scalarText(v.VOUCHERTYPENAME) || scalarText(v["@_VCHTYPE"]);
    if (!masterId && !date && !voucherType) continue;
    out.push({
      masterId,
      date,
      voucherType,
      partyLedgerName: scalarText(v.PARTYLEDGERNAME)
    });
  }
  return out;
}

export interface TrialBalanceRow {
  name: string;
  openingDr: number;
  openingCr: number;
  debit: number;
  credit: number;
  closingDr: number;
  closingCr: number;
}

export function parseTrialBalanceReport(json: any): {
  rows: TrialBalanceRow[];
  totals: { openingDr: number; openingCr: number; debit: number; credit: number; closingDr: number; closingCr: number };
  differenceInOpeningBalances: number;
} {
  const root = json?.ENVELOPE?.BODY?.DATA ?? json?.ENVELOPE ?? {};
  const names = asArray(root.DSPACCNAME);
  const infos = asArray(root.DSPACCINFO);
  const count = Math.min(names.length, infos.length);
  const rows: TrialBalanceRow[] = [];

  for (let i = 0; i < count; i++) {
    const name = scalarText(names[i]?.DSPDISPNAME ?? names[i]?.NAME ?? names[i]);
    const info: any = infos[i] || {};
    if (!name) continue;

    let openingDr = 0;
    let openingCr = 0;
    if (info.DSPOPDR !== undefined || info.DSPOPCR !== undefined || info.DSPOPENING !== undefined) {
      openingDr = Math.abs(parseMoneySafe(info.DSPOPDR?.DSPDRAMTA ?? info.DSPOPDR?.DSPOPDRAMT ?? info.DSPOPDR?.DSPOPAMTA ?? info.DSPOPENING?.DSPDRAMTA ?? info.DSPOPDR));
      openingCr = Math.abs(parseMoneySafe(info.DSPOPCR?.DSPCRAMTA ?? info.DSPOPCR?.DSPOPCRAMT ?? info.DSPOPCR?.DSPOPAMTA ?? info.DSPOPENING?.DSPCRAMTA ?? info.DSPOPCR));
    } else if (info.DSPOPAMTA !== undefined || info.DSPOPAMT !== undefined) {
      const opSigned = parseMoneySafe(info.DSPOPAMT?.DSPOPAMTA ?? info.DSPOPAMTA ?? info.DSPOPAMT);
      if (opSigned < 0) openingDr = Math.abs(opSigned);
      else if (opSigned > 0) openingCr = opSigned;
    }

    const hasExplicitClosing = info.DSPCLDR !== undefined || info.DSPCLCR !== undefined || info.DSPCLAMT !== undefined || info.DSPCLAMTA !== undefined;
    let debit = 0;
    let credit = 0;
    let closingDr = 0;
    let closingCr = 0;

    if (info.DSPTRANS !== undefined || info.DSPTRDR !== undefined || info.DSPTRCR !== undefined) {
      debit = Math.abs(parseMoneySafe(info.DSPTRANS?.DSPDRAMTA ?? info.DSPTRDR?.DSPDRAMTA ?? info.DSPTRDR));
      credit = Math.abs(parseMoneySafe(info.DSPTRANS?.DSPCRAMTA ?? info.DSPTRCR?.DSPCRAMTA ?? info.DSPTRCR));
    } else if (hasExplicitClosing && (info.DSPDRAMTA !== undefined || info.DSPCRAMTA !== undefined)) {
      debit = Math.abs(parseMoneySafe(info.DSPDRAMTA));
      credit = Math.abs(parseMoneySafe(info.DSPCRAMTA));
    }

    if (info.DSPCLDR !== undefined || info.DSPCLCR !== undefined) {
      closingDr = Math.abs(parseMoneySafe(info.DSPCLDR?.DSPDRAMTA ?? info.DSPCLDR?.DSPCLDRAMT ?? info.DSPCLDR?.DSPCLAMTA ?? info.DSPCLAMT?.DSPDRAMTA ?? info.DSPCLDR));
      closingCr = Math.abs(parseMoneySafe(info.DSPCLCR?.DSPCRAMTA ?? info.DSPCLCR?.DSPCLCRAMT ?? info.DSPCLCR?.DSPCLAMTA ?? info.DSPCLAMT?.DSPCRAMTA ?? info.DSPCLCR));
      if (closingDr === 0 && closingCr === 0 && info.DSPCLAMT !== undefined && scalarText(info.DSPCLAMT?.DSPDRAMTA) === "" && scalarText(info.DSPCLAMT?.DSPCRAMTA) === "") {
        const clSigned = parseMoneySafe(info.DSPCLAMT?.DSPCLAMTA ?? info.DSPCLAMT);
        if (clSigned < 0) closingDr = Math.abs(clSigned);
        else if (clSigned > 0) closingCr = clSigned;
      }
    } else if (info.DSPCLAMT !== undefined) {
      const clAmtDr = info.DSPCLAMT?.DSPDRAMTA;
      const clAmtCr = info.DSPCLAMT?.DSPCRAMTA;
      if (scalarText(clAmtDr) !== "" || scalarText(clAmtCr) !== "") {
        closingDr = Math.abs(parseMoneySafe(clAmtDr));
        closingCr = Math.abs(parseMoneySafe(clAmtCr));
      } else {
        const clSigned = parseMoneySafe(info.DSPCLAMT?.DSPCLAMTA ?? info.DSPCLAMT);
        if (clSigned < 0) closingDr = Math.abs(clSigned);
        else if (clSigned > 0) closingCr = clSigned;
      }
    } else if (info.DSPCLAMTA !== undefined) {
      if (typeof info.DSPCLAMTA === "object" && (info.DSPCLAMTA.DSPDRAMTA !== undefined || info.DSPCLAMTA.DSPCRAMTA !== undefined)) {
        closingDr = Math.abs(parseMoneySafe(info.DSPCLAMTA.DSPDRAMTA));
        closingCr = Math.abs(parseMoneySafe(info.DSPCLAMTA.DSPCRAMTA));
      } else {
        const clSigned = parseMoneySafe(info.DSPCLAMTA);
        if (clSigned < 0) closingDr = Math.abs(clSigned);
        else if (clSigned > 0) closingCr = clSigned;
      }
    } else if (info.DSPTRANS === undefined && info.DSPTRDR === undefined && info.DSPTRCR === undefined) {
      closingDr = Math.abs(parseMoneySafe(info.DSPDRAMTA));
      closingCr = Math.abs(parseMoneySafe(info.DSPCRAMTA));
    }

    rows.push({ name, openingDr, openingCr, debit, credit, closingDr, closingCr });
  }

  const grandTotalRow = rows.find(r => /^(grand\s*total|total)$/i.test(r.name));
  const totals = grandTotalRow
    ? {
        openingDr: grandTotalRow.openingDr,
        openingCr: grandTotalRow.openingCr,
        debit: grandTotalRow.debit,
        credit: grandTotalRow.credit,
        closingDr: grandTotalRow.closingDr,
        closingCr: grandTotalRow.closingCr
      }
    : rows.reduce(
        (acc, r) => ({
          openingDr: acc.openingDr + r.openingDr,
          openingCr: acc.openingCr + r.openingCr,
          debit: acc.debit + r.debit,
          credit: acc.credit + r.credit,
          closingDr: acc.closingDr + r.closingDr,
          closingCr: acc.closingCr + r.closingCr
        }),
        { openingDr: 0, openingCr: 0, debit: 0, credit: 0, closingDr: 0, closingCr: 0 }
      );

  const diffRow = rows.find(r => /difference in opening/i.test(r.name));
  const differenceInOpeningBalances = diffRow ? (diffRow.closingCr - diffRow.closingDr) : 0;

  return { rows, totals, differenceInOpeningBalances };
}

export interface StatementLineItem {
  name: string;
  mainAmount: number;
  subAmount: number;
  amount: number;
}

export function parseBalanceSheetReport(json: any): {
  assets: StatementLineItem[];
  liabilities: StatementLineItem[];
  differenceInOpeningBalances: number;
  rows: StatementLineItem[];
} {
  const root = json?.ENVELOPE?.BODY?.DATA ?? json?.ENVELOPE ?? {};
  const bsNames = asArray(root.BSNAME);
  const bsAmts = asArray(root.BSAMT);

  const assets: StatementLineItem[] = [];
  const liabilities: StatementLineItem[] = [];
  const rows: StatementLineItem[] = [];
  let section: "liabilities" | "assets" = "liabilities";
  let differenceInOpeningBalances = 0;

  const count = Math.min(bsNames.length, bsAmts.length);
  for (let i = 0; i < count; i++) {
    const name = scalarText(bsNames[i]?.DSPACCNAME?.DSPDISPNAME ?? bsNames[i]?.DSPDISPNAME ?? bsNames[i]?.NAME ?? bsNames[i]);
    if (!name) continue;
    const rawMain = parseMoneySafe(bsAmts[i]?.BSMAINAMT);
    const rawSub = parseMoneySafe(bsAmts[i]?.BSSUBAMT);
    const mainAmount = Math.abs(rawMain);
    const subAmount = Math.abs(rawSub);
    const amount = mainAmount > 0 ? mainAmount : subAmount;
    const item: StatementLineItem = { name, mainAmount, subAmount, amount };
    rows.push(item);

    if (/^(fixed assets|investments|current assets|misc\.? expenses)/i.test(name)) {
      section = "assets";
    } else if (/^(capital account|loans|current liabilities|branch|suspense|profit & loss|difference in opening)/i.test(name)) {
      section = "liabilities";
    }

    if (/difference in opening/i.test(name)) {
      differenceInOpeningBalances = rawMain !== 0 ? rawMain : rawSub;
    }

    if (section === "assets") assets.push(item);
    else liabilities.push(item);
  }

  return { assets, liabilities, differenceInOpeningBalances, rows };
}

export function parseProfitAndLossReport(json: any): {
  income: StatementLineItem[];
  expenses: StatementLineItem[];
  netProfitOrLoss: number;
  rows: StatementLineItem[];
} {
  const root = json?.ENVELOPE?.BODY?.DATA ?? json?.ENVELOPE ?? {};
  const plNames = asArray(root.PLNAME);
  const plAmts = asArray(root.PLAMT);
  const useBsFallback = plNames.length === 0 && asArray(root.BSNAME).length > 0;
  const names = useBsFallback ? asArray(root.BSNAME) : plNames;
  const amts = useBsFallback ? asArray(root.BSAMT) : plAmts;

  const income: StatementLineItem[] = [];
  const expenses: StatementLineItem[] = [];
  const rows: StatementLineItem[] = [];
  let section: "expenses" | "income" = "expenses";
  let netProfitOrLoss = 0;

  const count = Math.min(names.length, amts.length);
  for (let i = 0; i < count; i++) {
    const name = scalarText(names[i]?.DSPACCNAME?.DSPDISPNAME ?? names[i]?.DSPDISPNAME ?? names[i]?.NAME ?? names[i]);
    if (!name) continue;
    const rawMain = parseMoneySafe(amts[i]?.PLMAINAMT ?? amts[i]?.BSMAINAMT);
    const rawSub = parseMoneySafe(amts[i]?.PLSUBAMT ?? amts[i]?.BSSUBAMT);
    const mainAmount = Math.abs(rawMain);
    const subAmount = Math.abs(rawSub);
    const amount = mainAmount > 0 ? mainAmount : subAmount;
    const item: StatementLineItem = { name, mainAmount, subAmount, amount };
    rows.push(item);

    if (/^(sales|direct incomes|indirect incomes|closing stock)/i.test(name)) {
      section = "income";
    } else if (/^(opening stock|purchase|direct expenses|indirect expenses)/i.test(name)) {
      section = "expenses";
    }

    if (/^nett?\s*profit/i.test(name)) {
      netProfitOrLoss = amount;
      continue;
    }
    if (/^nett?\s*loss/i.test(name)) {
      netProfitOrLoss = -amount;
      continue;
    }
    if (/^(gross profit|gross loss|total)/i.test(name)) continue;

    if (section === "income") income.push(item);
    else expenses.push(item);
  }

  return { income, expenses, netProfitOrLoss, rows };
}
