import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { TallyClient } from "./tally-client.js";
import { TdlTemplates, asArray, normalizeGroupsResponse, normalizeStockItemsResponse } from "./tdl-templates.js";
import { contractorAuditSummary, findVouchers, ledgerBalance, ledgerMonthlySummary, ledgerStatement, listLedgers, loadGroups, page, parseBalanceSheetReport, parseProfitAndLossReport, trialBalance } from "./reports.js";
import { gstAnnualComputation } from "./gst-computation.js";
import { createDistributedVouchers } from "./distributed-vouchers.js";
import { deleteVouchers, getMutationTarget, undoMonthVouchers } from "./mutations.js";
import { importResult, moneyUnits, parseTallyMoney, readBalance, readTag, validateVoucher } from "./safety.js";
import { postVouchers } from "./post-vouchers.js";
import { normalizeReadArguments } from "./compatibility.js";
import { reclassifyBankSuspenseBatch, replaceCreditLedgerBatch } from "./ledger-replacement.js";

/** Replies are compact JSON: indentation alone added about a third to their size. */
function reply(result: object, isError = false) {
  return { isError, content: [{ type: "text" as const, text: JSON.stringify(result) }] };
}

function parseVoucherDetails(vchNode: any) {
  if (!vchNode) return null;
  const masterId = vchNode?.["@_MASTERID"] || vchNode?.MASTERID?.["#text"] || vchNode?.MASTERID || vchNode?.MASTER_ID?.["#text"] || vchNode?.MASTER_ID;
  const date = vchNode?.DATE?.["#text"] || vchNode?.DATE;
  const voucherType = vchNode?.VOUCHERTYPENAME?.["#text"] || vchNode?.VOUCHERTYPENAME || vchNode?.["@_VCHTYPE"];
  const voucherNumber = vchNode?.VOUCHERNUMBER?.["#text"] || vchNode?.VOUCHERNUMBER;
  const guid = vchNode?.GUID?.["#text"] || vchNode?.GUID;
  const narration = vchNode?.NARRATION?.["#text"] || vchNode?.NARRATION || "";
  const partyLedgerName = vchNode?.PARTYLEDGERNAME?.["#text"] || vchNode?.PARTYLEDGERNAME;
  const amount = vchNode?.AMOUNT?.["#text"] || vchNode?.AMOUNT;

  // Ledger entries
  const rawLedgerList = vchNode?.["ALLLEDGERENTRIES.LIST"] || vchNode?.["LEDGERENTRIES.LIST"] || [];
  const ledgerArr = Array.isArray(rawLedgerList) ? rawLedgerList : rawLedgerList ? [rawLedgerList] : [];
  const ledgerEntries = ledgerArr.map((le: any) => {
    const rawAmt = le?.AMOUNT?.["#text"] || le?.AMOUNT || 0;
    const numAmt = typeof rawAmt === "number" ? rawAmt : parseFloat(String(rawAmt).replace(/,/g, "")) || 0;
    const isDeemedPos = le?.ISDEEMEDPOSITIVE?.["#text"] || le?.ISDEEMEDPOSITIVE;
    return {
      ledgerName: le?.LEDGERNAME?.["#text"] || le?.LEDGERNAME || "",
      amount: Math.abs(numAmt),
      isDeemedPositive: isDeemedPos === "Yes" || isDeemedPos === true || numAmt < 0,
      billAllocations: le?.["BILLALLOCATIONS.LIST"]
        ? (Array.isArray(le["BILLALLOCATIONS.LIST"]) ? le["BILLALLOCATIONS.LIST"] : [le["BILLALLOCATIONS.LIST"]]).map((b: any) => ({
            name: b?.NAME?.["#text"] || b?.NAME,
            billType: b?.BILLTYPE?.["#text"] || b?.BILLTYPE,
            amount: parseFloat(String(b?.AMOUNT?.["#text"] || b?.AMOUNT || 0).replace(/,/g, "")) || 0
          }))
        : undefined
    };
  });

  // Inventory entries
  const rawInvList = vchNode?.["ALLINVENTORYENTRIES.LIST"] || vchNode?.["INVENTORYENTRIES.LIST"] || [];
  const invArr = Array.isArray(rawInvList) ? rawInvList : rawInvList ? [rawInvList] : [];
  const inventoryEntries = invArr.map((ie: any) => {
    const rawAmt = ie?.AMOUNT?.["#text"] || ie?.AMOUNT || 0;
    const numAmt = typeof rawAmt === "number" ? rawAmt : parseFloat(String(rawAmt).replace(/,/g, "")) || 0;
    const isDeemedPos = ie?.ISDEEMEDPOSITIVE?.["#text"] || ie?.ISDEEMEDPOSITIVE;

    const rawBatch = ie?.["BATCHALLOCATIONS.LIST"];
    const batchArr = Array.isArray(rawBatch) ? rawBatch : rawBatch ? [rawBatch] : [];

    const rawAcc = ie?.["ACCOUNTINGALLOCATIONS.LIST"];
    const accArr = Array.isArray(rawAcc) ? rawAcc : rawAcc ? [rawAcc] : [];

    const rawRate = ie?.["RATEDETAILS.LIST"];
    const rateArr = Array.isArray(rawRate) ? rawRate : rawRate ? [rawRate] : [];

    return {
      stockItemName: ie?.STOCKITEMNAME?.["#text"] || ie?.STOCKITEMNAME || "",
      actualQty: ie?.ACTUALQTY?.["#text"] || ie?.ACTUALQTY,
      billedQty: ie?.BILLEDQTY?.["#text"] || ie?.BILLEDQTY,
      rate: ie?.RATE?.["#text"] || ie?.RATE,
      amount: Math.abs(numAmt),
      isDeemedPositive: isDeemedPos === "Yes" || isDeemedPos === true || numAmt < 0,
      batchAllocations: batchArr.map((b: any) => ({
        godownName: b?.GODOWNNAME?.["#text"] || b?.GODOWNNAME,
        batchName: b?.BATCHNAME?.["#text"] || b?.BATCHNAME,
        amount: parseFloat(String(b?.AMOUNT?.["#text"] || b?.AMOUNT || 0).replace(/,/g, "")) || 0,
        actualQty: b?.ACTUALQTY?.["#text"] || b?.ACTUALQTY,
        billedQty: b?.BILLEDQTY?.["#text"] || b?.BILLEDQTY
      })),
      accountingAllocations: accArr.map((a: any) => ({
        ledgerName: a?.LEDGERNAME?.["#text"] || a?.LEDGERNAME,
        amount: parseFloat(String(a?.AMOUNT?.["#text"] || a?.AMOUNT || 0).replace(/,/g, "")) || 0
      })),
      rateDetails: rateArr.map((r: any) => ({
        dutyHead: r?.GSTRATEDUTYHEAD?.["#text"] || r?.GSTRATEDUTYHEAD,
        rate: parseFloat(String(r?.GSTRATE?.["#text"] || r?.GSTRATE || 0)) || 0,
        valuationType: r?.GSTRATEVALUATIONTYPE?.["#text"] || r?.GSTRATEVALUATIONTYPE
      }))
    };
  });

  return {
    masterId: masterId ? String(masterId) : undefined,
    date,
    voucherType,
    voucherNumber,
    guid,
    partyLedgerName,
    amount: typeof amount === "number" ? amount : parseFloat(String(amount || 0).replace(/,/g, "")) || 0,
    narration,
    isInvoice: inventoryEntries.length > 0,
    ledgerEntries,
    inventoryEntries
  };
}

export function registerTallyTools(server: Server, tallyClient: TallyClient) {
  const tools: Tool[] = [
    {
      name: "tally_check_connection",
      description: "Check that TallyPrime is reachable. Lists the open companies and shows which one the tools will use.",
      inputSchema: {
        type: "object",
        properties: {}
      }
    },
    {
      name: "tally_get_ledgers",
      description: "List ledgers with their parent group, to find exact ledger names. groupName includes its subgroups. Set includeDetails with a groupName of up to 50 ledgers to add opening, debit, credit and closing balances, PAN, GSTIN, TDS and bank details.",
      inputSchema: {
        type: "object",
        properties: {
          groupName: { type: "string", description: "Group, e.g. 'Sundry Debtors' or 'Duties & Taxes'" },
          nameContains: { type: "string", description: "Part of the ledger name" },
          includeDetails: { type: "boolean", description: "Add balances and statutory details (needs groupName)" },
          fromDate: { type: "string", description: "Start date for the balances, YYYYMMDD" },
          toDate: { type: "string", description: "End date for the balances, YYYYMMDD" },
          limit: { type: "integer", minimum: 1, maximum: 1000, description: "Rows per reply (default 200)" },
          offset: { type: "integer", minimum: 0, description: "Rows to skip; use nextOffset from the previous reply" },
          companyName: { type: "string", description: "Company, if several are open" }
        }
      }
    },
    {
      name: "tally_get_groups",
      description: "List all account groups with their parent group.",
      inputSchema: {
        type: "object",
        properties: {
          companyName: { type: "string", description: "Company, if several are open" }
        }
      }
    },
    {
      name: "tally_get_stock_items",
      description: "List stock items with unit, closing quantity, rate and value. Give stockItemName for one item as on a date.",
      inputSchema: {
        type: "object",
        properties: {
          stockItemName: { type: "string", description: "Exact stock item name" },
          asOnDate: { type: "string", description: "Date for a single item, YYYYMMDD" },
          limit: { type: "integer", minimum: 1, maximum: 1000, description: "Rows per reply (default 200)" },
          offset: { type: "integer", minimum: 0, description: "Rows to skip; use nextOffset from the previous reply" },
          companyName: { type: "string", description: "Company, if several are open" }
        }
      }
    },
    {
      name: "tally_get_trial_balance",
      description: "Trial Balance with correct totals. Rows marked group:true contain the rows after them; totals count each amount once. Columns that are zero are left out.",
      inputSchema: {
        type: "object",
        properties: {
          fromDate: { type: "string", description: "Start date, YYYYMMDD" },
          toDate: { type: "string", description: "End date, YYYYMMDD" },
          explode: { type: "boolean", description: "Show what is inside each primary group (default true)" },
          includeOpening: { type: "boolean", description: "Add opening balances" },
          includeTransactions: { type: "boolean", description: "Add debit and credit movement" },
          limit: { type: "integer", minimum: 1, maximum: 2000, description: "Rows per reply (default 300)" },
          offset: { type: "integer", minimum: 0, description: "Rows to skip; use nextOffset from the previous reply" },
          companyName: { type: "string", description: "Company, if several are open" }
        }
      }
    },
    {
      name: "tally_get_balance_sheet",
      description: "Balance Sheet as groups with their largest items, totals for both sides, and any difference in opening balances. A negative amount is a contra balance.",
      inputSchema: {
        type: "object",
        properties: {
          toDate: { type: "string", description: "As on date, YYYYMMDD" },
          itemsPerGroup: { type: "integer", minimum: 0, maximum: 1000, description: "Largest items listed in each group (default 50). Group totals always cover everything." },
          companyName: { type: "string", description: "Company, if several are open" }
        }
      }
    },
    {
      name: "tally_get_profit_and_loss",
      description: "Profit & Loss as income and expense groups with their ledgers, totals, and net profit (negative for a loss).",
      inputSchema: {
        type: "object",
        properties: {
          fromDate: { type: "string", description: "Start date, YYYYMMDD" },
          toDate: { type: "string", description: "End date, YYYYMMDD" },
          itemsPerGroup: { type: "integer", minimum: 0, maximum: 1000, description: "Largest items listed in each group (default 50). Group totals always cover everything." },
          companyName: { type: "string", description: "Company, if several are open" }
        }
      }
    },
    {
      name: "tally_get_gst_annual_computation",
      description: "GST Annual Computation: taxable value, IGST, CGST, SGST and cess on sales, and input tax credit, added up from the vouchers Tally includes in GST returns. Reverse charge, ineligible credit, journals and anything unclear are left out and listed in notCounted; complete is false when there are any. uncertain lists vouchers Tally itself leaves out until corrected. Tally is busy while it runs, for a full year up to a minute or more.",
      inputSchema: {
        type: "object",
        properties: {
          fromDate: { type: "string", description: "Start date, YYYYMMDD (1 April for a full year)" },
          toDate: { type: "string", description: "End date, YYYYMMDD" },
          companyName: { type: "string", description: "Company, if several are open" }
        },
        required: ["fromDate", "toDate"]
      }
    },
    {
      name: "tally_get_voucher",
      description: "Full details of one voucher: ledger entries, bill references, stock items and tax rates. Supply exactly one of masterId (from tally_find_vouchers) or voucherNumberOrGuid.",
      inputSchema: {
        type: "object",
        properties: {
          masterId: {
            anyOf: [{ type: "string", pattern: "^[1-9][0-9]*$" }, { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }],
            description: "Master ID. Always identifies a single voucher."
          },
          voucherNumberOrGuid: { type: "string", minLength: 1, pattern: "\\S", description: "Voucher number or GUID. Fails if several vouchers share the number." },
          includeRaw: { type: "boolean", description: "Also return every Tally field (large)" },
          companyName: { type: "string", description: "Company, if several are open" }
        },
        oneOf: [{ required: ["voucherNumberOrGuid"] }, { required: ["masterId"] }]
      }
    },
    {
      name: "tally_create_voucher",
      description:
        "Create and post a voucher (Payment, Receipt, Sales, Purchase, Journal, Contra) into TallyPrime. Supports both accounting vouchers and item invoices.",
      inputSchema: {
        type: "object",
        properties: {
          voucherType: {
            type: "string",
            description: "Type of voucher: 'Payment', 'Receipt', 'Sales', 'Purchase', 'Journal', 'Contra', etc."
          },
          date: {
            type: "string",
            description: "Voucher date in YYYYMMDD format (e.g. '20260401')"
          },
          voucherNumber: {
            type: "string",
            description: "Optional voucher number / invoice number"
          },
          partyLedgerName: {
            type: "string",
            description: "Optional party ledger name (e.g. for sales/purchase invoices)"
          },
          isInvoice: {
            type: "boolean",
            description: "Optional flag; set to true for item invoices"
          },
          narration: {
            type: "string",
            description: "Optional narration or remarks for the voucher"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          },
          entries: {
            type: "array",
            description: "List of ledger entries for debit and credit sides",
            items: {
              type: "object",
              properties: {
                ledgerName: {
                  type: "string",
                  description: "Exact name of the ledger in Tally"
                },
                amount: {
                  type: "number",
                  description: "Amount (positive number; specify isDeemedPositive or follow standard double-entry)"
                },
                isDeemedPositive: {
                  type: "boolean",
                  description: "True for Debit, False for Credit"
                },
                billAllocations: {
                  type: "array",
                  description: "Optional bill reference allocations for sundry debtors/creditors",
                  items: {
                    type: "object",
                    properties: {
                      name: { type: "string", description: "Bill ref name/number" },
                      billType: {
                        type: "string",
                        enum: ["New Ref", "Agst Ref", "Advance", "On Account"],
                        description: "Bill reference type"
                      },
                      amount: { type: "number", description: "Amount for this bill" }
                    },
                    required: ["name", "amount"]
                  }
                }
              },
              required: ["ledgerName", "amount"]
            }
          },
          inventoryEntries: {
            type: "array",
            description: "Optional inventory stock item entries for item invoices",
            items: {
              type: "object",
              properties: {
                stockItemName: { type: "string", description: "Exact stock item name in Tally" },
                amount: { type: "number", description: "Item amount (taxable / net)" },
                actualQty: { type: ["string", "number"], description: "Actual quantity (e.g. '10 Nos' or 10)" },
                billedQty: { type: ["string", "number"], description: "Billed quantity (e.g. '10 Nos' or 10)" },
                rate: { type: ["string", "number"], description: "Rate per unit (e.g. '50/Nos')" },
                unit: { type: "string", description: "Unit of measure" },
                godownName: { type: "string", description: "Godown / Location" },
                batchName: { type: "string", description: "Batch name" },
                salesLedger: { type: "string", description: "Associated sales/purchase ledger" },
                isDeemedPositive: { type: "boolean" },
                rateDetails: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      dutyHead: { type: "string" },
                      rate: { type: "number" },
                      valuationType: { type: "string" }
                    },
                    required: ["dutyHead", "rate"]
                  }
                }
              },
              required: ["stockItemName", "amount"]
            }
          }
        },
        required: ["voucherType", "date"]
      }
    },
    {
      name: "tally_create_ledger",
      description: "Create a new Master Ledger in TallyPrime.",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Name of the ledger to create"
          },
          parentGroup: {
            type: "string",
            description: "Parent group (e.g. 'Sundry Debtors', 'Sundry Creditors', 'Bank Accounts', 'Indirect Expenses')"
          },
          openingBalance: { type: "number", minimum: 0, description: "Opening balance amount; needs openingBalanceType" },
          openingBalanceType: { type: "string", enum: ["Dr", "Cr"], description: "Side of the opening balance" },
          mailingName: {
            type: "string",
            description: "Optional mailing name"
          },
          address: {
            type: "string",
            description: "Optional street address"
          },
          state: {
            type: "string",
            description: "Optional state name (e.g. 'Maharashtra', 'Karnataka')"
          },
          country: {
            type: "string",
            description: "Optional country name (default: 'India')"
          },
          pincode: {
            type: "string",
            description: "Optional PIN code"
          },
          panNumber: {
            type: "string",
            description: "Optional PAN number"
          },
          gstin: {
            type: "string",
            description: "Optional GSTIN / UIN"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["name", "parentGroup"]
      }
    },
    {
      name: "tally_create_group",
      description: "Create a new Account Group or Subgroup under an existing TallyPrime group (with duplicate/parent preflight and optional dryRun preview).",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      },
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            minLength: 1,
            description: "Name of the group/subgroup to create (e.g. 'TDS Receivable')"
          },
          parentGroup: {
            type: "string",
            minLength: 1,
            description: "Existing parent group name (e.g. 'Current Assets', 'Indirect Expenses', 'Loans (Liability)')"
          },
          isSubledger: {
            type: "boolean",
            default: false,
            description: "Whether the group behaves as a subledger (default: false)"
          },
          dryRun: {
            type: "boolean",
            default: false,
            description: "If true, validates preflight checks and returns XML plan without creating the group"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["name", "parentGroup"]
      }
    },
    {
      name: "tally_get_ledger_vouchers",
      description: "Statement of one ledger: date, opposite account, debit and credit for each entry, with totals. For Master IDs or narrations use tally_find_vouchers with ledgerName.",
      inputSchema: {
        type: "object",
        properties: {
          ledgerName: { type: "string", minLength: 1, description: "Exact ledger name" },
          fromDate: { type: "string", description: "Start date, YYYYMMDD" },
          toDate: { type: "string", description: "End date, YYYYMMDD" },
          limit: { type: "integer", minimum: 1, maximum: 2000, description: "Rows per reply (default 200)" },
          offset: { type: "integer", minimum: 0, description: "Rows to skip; use nextOffset from the previous reply" },
          companyName: { type: "string", description: "Company, if several are open" }
        },
        required: ["ledgerName", "fromDate", "toDate"]
      }
    },
    {
      name: "tally_post_gst_closing_batch",
      description:
        "Post the complete standard 4-voucher month-end GST closing batch into TallyPrime (1: Eligible ITC Claim, 2: Inward RCM Accrual, 3: Output Tax Set-off, 4: Statutory Cash Settlement). Give the credit used for each tax head explicitly, including 0; an omitted CGST or SGST credit is taken as the full liability. Use dryRun first.",
      inputSchema: {
        type: "object",
        properties: {
          monthDate: {
            type: "string",
            description: "Date of the month-end vouchers in YYYYMMDD format (e.g. '20250731')"
          },
          monthName: {
            type: "string",
            description: "Human readable month name (e.g. 'July 2025')"
          },
          itcClaim: {
            type: "object",
            description: "Table 4 Eligible ITC amounts to claim into Electronic Credit Ledger",
            properties: {
              cgst: { type: "number" },
              sgst: { type: "number" },
              igst: { type: "number" }
            },
            required: ["cgst", "sgst"]
          },
          rcmInward: {
            type: "object",
            description: "Table 3.1(d) Inward reverse charge liability & ITC accrual",
            properties: {
              cgst: { type: "number" },
              sgst: { type: "number" },
              igst: { type: "number" },
              totalRcmPayable: { type: "number" }
            }
          },
          outputSetOff: {
            type: "object",
            description: "Table 6.1 Output tax liability set-off against Electronic Credit Ledger",
            properties: {
              cgst: { type: "number" },
              sgst: { type: "number" },
              igst: { type: "number" },
              paidViaCreditIgst: { type: "number" },
              paidViaCreditCgst: { type: "number" },
              paidViaCreditSgst: { type: "number" },
              cashTaxPayable: { type: "number" }
            },
            required: ["cgst", "sgst"]
          },
          cashSettlement: {
            type: "object",
            description: "Table 6.1 Cash payment for RCM, Late Fees, and Interest",
            properties: {
              rcmCash: { type: "number" },
              lateFeeCgst: { type: "number" },
              lateFeeSgst: { type: "number" },
              interest: { type: "number" },
              totalCash: { type: "number" }
            }
          },
          companyName: {
            type: "string",
            description: "Optional target company name in Tally"
          },
          dryRun: { type: "boolean", description: "Preview the vouchers without posting" }
        },
        required: ["monthDate", "monthName", "itcClaim", "outputSetOff"]
      }
    },
    {
      name: "tally_execute_tdl_xml",
      description:
        "Run a custom read-only XML/TDL export. Use { xmlPayload: '<ENVELOPE>...</ENVELOPE>' }; tdlXml and xml are also accepted, and one of them is required. Only for reports the other tools do not cover; imports are refused. Long replies are cut to maxChars.",
      inputSchema: {
        type: "object",
        properties: {
          xmlPayload: {
            type: "string",
            minLength: 1,
            description: "The raw XML string to post to TallyPrime"
          },
          maxChars: { type: "integer", minimum: 1000, maximum: 1000000, description: "Longest reply (default 40000)" },
          tdlXml: {
            type: "string",
            minLength: 1,
            description: "Compatibility alias for xmlPayload; prefer xmlPayload"
          },
          xml: {
            type: "string",
            minLength: 1,
            description: "Compatibility alias for xmlPayload; prefer xmlPayload"
          }
        },
        anyOf: [{ required: ["xmlPayload"] }, { required: ["tdlXml"] }, { required: ["xml"] }]
      }
    },
    {
      name: "tally_create_distributed_vouchers",
      description:
        "Generate and post a distributed batch of cash or bank vouchers across a month, respecting maximum amount limits (e.g. ₹10,000 for Section 40A(3)), uniqueness of amounts, calendar working days (excluding Sundays and existing entry dates), and minimum voucher count.",
      inputSchema: {
        type: "object",
        properties: {
          debitLedger: {
            type: "string",
            description: "Exact name of the Ledger to debit (e.g. 'BALOT PHARMACEUTICALS PRIVATE LIMITED')"
          },
          creditLedger: {
            type: "string",
            description: "Exact name of the Ledger to credit (e.g. 'Cash' or bank ledger)"
          },
          totalAmount: {
            type: "number",
            description: "Exact aggregate total amount to post (e.g. 76621.55)"
          },
          year: {
            type: "number",
            description: "Calendar year (e.g. 2025, 2026)"
          },
          month: {
            type: "number",
            description: "Month number (1 to 12)"
          },
          voucherType: {
            type: "string",
            description: "Voucher type to create: 'Journal', 'Payment', 'Receipt', etc. (default: 'Journal')"
          },
          maxAmountPerVoucher: {
            type: "number",
            description: "Maximum allowed amount per voucher (default: 10000)"
          },
          voucherCount: {
            type: "number",
            description: "Optional explicit number of vouchers to generate (defaults to mathematical minimum: ceil(totalAmount / maxAmountPerVoucher))"
          },
          excludeSundays: {
            type: "boolean",
            description: "Whether to exclude Sundays (default: true)"
          },
          excludeExistingDates: {
            type: "boolean",
            description: "Whether to query Tally and avoid dates that already have transactions for this ledger (default: true)"
          },
          narration: {
            type: "string",
            description: "Optional base narration. Defaults to 'Being cash payment to {debitLedger}'. Pass empty string \"\" for no narration."
          },
          roundOff: {
            type: "boolean",
            description: "If true, distributes exact whole rupee integers without paise/decimals (default: false)"
          },
          batchPost: {
            type: "boolean",
            description: "If true, posts all vouchers in one XML envelope. Tally may partially accept the batch; results and actual IDs are verified (default: true)."
          },
          billType: {
            type: "string",
            description: "Optional bill allocation type for the debit party ledger (e.g. 'On Account', 'New Ref', or 'None'). Defaults to 'On Account'."
          },
          startAfterDate: {
            type: "string",
            description: "Optional date after which vouchers should start (e.g. '20250402' or '2-Apr-2025'). All vouchers will be scheduled strictly after this date."
          },
          startAfterDay: {
            type: "number",
            description: "Optional day of the month after which vouchers should start (e.g. 2 to start on or after the 3rd)."
          },
          minBufferDays: {
            type: "number",
            description: "Optional minimum number of days buffer after the invoice/cutoff date before vouchers start (default: 1, e.g. 2 to allow at least 2 days credit period)."
          },
          randomizeDates: {
            type: "boolean",
            description: "Whether to randomize/jitter voucher dates within available month windows instead of rigid deterministic day+1 spacing (default: true)."
          },
          dryRun: {
            type: "boolean",
            description: "If true, preview the generated schedule without posting into Tally (default: false)"
          },
          companyName: {
            type: "string",
            description: "Optional target company name in Tally"
          },
          customAmounts: {
            type: "array",
            items: { type: "number" },
            description: "Optional explicit list of voucher amounts summing to totalAmount"
          },
          customDates: {
            type: "array",
            items: { type: "string" },
            description: "Optional explicit list of voucher dates matching customAmounts length"
          },
          allowMultiplePerDay: {
            type: "boolean",
            description: "Optional flag to allow multiple vouchers per day (e.g. for cash receipts when days < vouchers)"
          }
        },
        required: ["debitLedger", "creditLedger", "totalAmount", "year", "month"]
      }
    },
    {
      name: "tally_undo_month_vouchers",
      description:
        "Preview vouchers for a ledger/month with dryRun, then undo only explicitly selected generated voucher masterIds. Protected vouchers and other periods are excluded.",
      inputSchema: {
        type: "object",
        properties: {
          ledgerName: {
            type: "string",
            description: "Exact name of the ledger (e.g. 'BALOT PHARMACEUTICALS PRIVATE LIMITED')"
          },
          year: {
            type: "number",
            description: "Calendar year (e.g. 2025, 2026)"
          },
          month: {
            type: "number",
            description: "Month number (1 to 12)"
          },
          voucherType: {
            type: "string",
            description: "Optional voucher type filter (e.g. 'Journal', 'Payment')"
          },
          masterIds: {
            type: "array",
            items: { type: "string", pattern: "^\\d+$" },
            minItems: 1,
            uniqueItems: true,
            description: "Explicit Master IDs selected from the dry-run preview; required for deletion"
          },
          narrationContains: {
            type: "string",
            description: "Optional narration keyword filter (e.g. 'cash payment' or 'BALOT')"
          },
          dryRun: {
            type: "boolean",
            description: "If true, only lists matching vouchers without deleting them (default: false)"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["ledgerName", "year", "month"]
      }
    },
    {
      name: "tally_delete_vouchers_batch",
      description: "Delete one or more vouchers by Master ID and date. Every voucher is checked before the first is deleted; protected vouchers are refused.",
      inputSchema: {
        type: "object",
        properties: {
          vouchers: {
            type: "array",
            description: "List of vouchers to delete",
            items: {
              type: "object",
              properties: {
                masterId: { type: "string", description: "Master ID of the voucher" },
                date: { type: "string", description: "Voucher date in YYYYMMDD format" }
              },
              required: ["masterId", "date"]
            }
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["vouchers"]
      }
    },
    {
      name: "tally_alter_voucher",
      description:
        "Alter a verified existing voucher in place: masterId, date and voucherType are required. Alternatively supply only ledgerReplacementBatch for up to 100 explicitly selected simple Journal credit-ledger replacements, with Alter ID preconditions and balance reconciliation. Batch mode previews by default. Protected vouchers are refused; no delete-and-recreate fallback is used.",
      inputSchema: {
        type: "object",
        properties: {
          masterId: {
            type: "string",
            description: "Master ID of the voucher to alter"
          },
          ledgerReplacementBatch: {
            type: "object",
            additionalProperties: false,
            description: "Safe batch credit-ledger replacement for two-entry Journal vouchers without allocations. Do not combine with single-voucher arguments.",
            properties: {
              fromLedger: { type: "string", minLength: 1 },
              toLedger: { type: "string", minLength: 1 },
              debitLedger: { type: "string", minLength: 1 },
              narrationContains: { type: "string", minLength: 1 },
              fromDate: { type: "string" },
              toDate: { type: "string" },
              expectedTotal: { type: "number", minimum: 0.01 },
              expectedBalances: { type: "object", additionalProperties: { type: "number" }, description: "Signed balances in rupees at the previous checkpoint (debit negative, credit positive) for all three ledgers" },
              dryRun: { type: "boolean", default: true },
              vouchers: {
                type: "array", minItems: 1, maxItems: 100,
                items: {
                  type: "object", additionalProperties: false,
                  properties: { masterId: { type: "string", pattern: "^[1-9][0-9]*$" }, date: { type: "string" }, voucherNumber: { type: "string" }, expectedAlterId: { type: "string", pattern: "^[1-9][0-9]*$" }, amount: { type: "number", minimum: 0.01 } },
                  required: ["masterId", "date", "voucherNumber", "expectedAlterId", "amount"]
                }
              }
            },
            required: ["fromLedger", "toLedger", "debitLedger", "narrationContains", "fromDate", "toDate", "expectedTotal", "vouchers"]
          },
          date: {
            type: "string",
            description: "Current date of the voucher in YYYYMMDD format"
          },
          voucherType: {
            type: "string",
            description: "Voucher type: 'Journal', 'Payment', 'Receipt', 'Sales', 'Purchase', etc."
          },
          voucherNumber: {
            type: "string",
            description: "Optional voucher number"
          },
          partyLedgerName: {
            type: "string",
            description: "Optional party ledger name (for sales/purchase invoices)"
          },
          isInvoice: {
            type: "boolean",
            description: "Optional flag; set to true if altering an Item Invoice"
          },
          entries: {
            type: "array",
            description: "Replacement ledger entries for the voucher (optional if inventoryEntries is provided)",
            items: {
              type: "object",
              properties: {
                ledgerName: { type: "string" },
                amount: { type: "number" },
                isDeemedPositive: { type: "boolean", description: "True for Debit, False for Credit" },
                billAllocations: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      name: { type: "string" },
                      billType: { type: "string", enum: ["New Ref", "Agst Ref", "Advance", "On Account"] },
                      amount: { type: "number" }
                    },
                    required: ["name", "amount"]
                  }
                }
              },
              required: ["ledgerName", "amount"]
            }
          },
          inventoryEntries: {
            type: "array",
            description: "Replacement inventory/stock item entries for item invoices",
            items: {
              type: "object",
              properties: {
                stockItemName: { type: "string", description: "Name of the stock item" },
                amount: { type: "number", description: "Item amount (taxable / net)" },
                actualQty: { type: ["string", "number"], description: "Actual quantity (e.g. '10 Nos' or 10)" },
                billedQty: { type: ["string", "number"], description: "Billed quantity (e.g. '10 Nos' or 10)" },
                rate: { type: ["string", "number"], description: "Rate per unit (e.g. '100/Nos')" },
                unit: { type: "string", description: "Unit of measure" },
                godownName: { type: "string", description: "Godown / Location" },
                batchName: { type: "string", description: "Batch number" },
                salesLedger: { type: "string", description: "Associated sales/purchase ledger" },
                isDeemedPositive: { type: "boolean" },
                rateDetails: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      dutyHead: { type: "string" },
                      rate: { type: "number" },
                      valuationType: { type: "string" }
                    },
                    required: ["dutyHead", "rate"]
                  }
                }
              },
              required: ["stockItemName", "amount"]
            }
          },
          newDate: {
            type: "string",
            description: "Optional new date if moving voucher date"
          },
          narration: {
            type: "string",
            description: "Optional updated narration"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        oneOf: [{ required: ["masterId", "date", "voucherType"] }, { required: ["ledgerReplacementBatch"] }]
      }
    },
    {
      name: "tally_get_ledger_monthly_summary",
      description:
        "Debit, credit and closing balance of one ledger for each month of a financial year (April to March).",
      inputSchema: {
        type: "object",
        properties: {
          ledgerName: {
            type: "string",
            description: "Exact name of the ledger in Tally"
          },
          financialYearStart: {
            type: "string",
            pattern: "^[1-9][0-9]{3}$",
            description: "Starting year of financial year (e.g. '2025' for FY 2025-26, or '2026' for FY 2026-27). Defaults to the current financial year."
          },
          financialYear: {
            type: "string",
            description: "Compatibility alias for financialYearStart, e.g. '2025-2026' or '2025-26'"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["ledgerName"]
      }
    },
    {
      name: "tally_get_ledger_balance",
      description: "Opening, debit, credit and closing balance of one ledger as on a date. An unknown ledger is an error, not zero.",
      inputSchema: {
        type: "object",
        properties: {
          ledgerName: { type: "string", minLength: 1, description: "Exact ledger name" },
          asOnDate: { type: "string", description: "Date, YYYYMMDD; opening, debit and credit then run from 1 April of that year. Without it, the figures cover whatever period is open on Tally's screen." },
          companyName: { type: "string", description: "Company, if several are open" }
        },
        required: ["ledgerName"]
      }
    },
    {
      name: "tally_find_vouchers",
      description: "Find vouchers by any mix of date range, voucher type, ledger, narration text or stock item. With only dates it works as the day book. Returns Master IDs, the total amount of all matches, and one page of vouchers.",
      inputSchema: {
        type: "object",
        properties: {
          fromDate: { type: "string", description: "Start date, YYYYMMDD" },
          toDate: { type: "string", description: "End date, YYYYMMDD" },
          voucherType: { type: "string", description: "Exact type, e.g. 'Journal' or 'Payment'" },
          ledgerName: { type: "string", description: "Exact name of a ledger in the voucher" },
          narrationContains: { type: "string", description: "Text in the narration" },
          stockItemName: { type: "string", description: "Exact stock item name (not together with ledgerName)" },
          limit: { type: "integer", minimum: 1, maximum: 5000, description: "Rows per reply (default 100)" },
          offset: { type: "integer", minimum: 0, description: "Rows to skip; use nextOffset from the previous reply" },
          companyName: { type: "string", description: "Company, if several are open" }
        }
      }
    },
    {
      name: "tally_select_company",
      description: "Choose which open company the other tools use by default. The company must already be open in Tally.",
      inputSchema: {
        type: "object",
        properties: {
          companyName: { type: "string", minLength: 1, description: "Name of an open company" }
        },
        required: ["companyName"]
      }
    },
    {
      name: "tally_alter_ledger",
      description:
        "Safely alter an existing Master Ledger in TallyPrime (opening balance with explicit Dr/Cr sign, parent group, rename, PAN, GSTIN, TDS flags). Preflights ledger existence and verifies updated balance after alteration.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      },
      inputSchema: {
        type: "object",
        properties: {
          ledgerName: {
            type: "string",
            minLength: 1,
            description: "Exact name of the existing ledger in TallyPrime"
          },
          newName: {
            type: "string",
            minLength: 1,
            description: "Optional new name to rename the ledger to. Tally shows it only after the company is shut and reopened."
          },
          parentGroup: {
            type: "string",
            minLength: 1,
            description: "Optional new parent group (e.g. 'Capital Account', 'Cash-in-Hand')"
          },
          openingBalance: {
            type: "number",
            minimum: 0,
            description: "Non-negative opening balance amount; must be paired with openingBalanceType"
          },
          openingBalanceType: {
            type: "string",
            enum: ["Dr", "Cr"],
            description: "Opening balance side ('Dr' or 'Cr'); required whenever openingBalance is provided"
          },
          pan: {
            type: "string",
            description: "Optional PAN (INCOMETAXNUMBER)"
          },
          gstin: {
            type: "string",
            description: "Optional GSTIN (PARTYGSTIN)"
          },
          gstRegistrationType: {
            type: "string",
            description: "Optional GST registration type (e.g. 'Regular', 'Composition', 'Unregistered')"
          },
          isTdsApplicable: {
            type: "boolean",
            description: "Optional TDS applicability flag (ISTDSAPPLICABLE)"
          },
          tdsDeducteeType: {
            type: "string",
            description: "Optional TDS deductee type (TDSDEDUCTEETYPE)"
          },
          dryRun: {
            type: "boolean",
            default: false,
            description: "If true, previews the alteration plan without writing to Tally (default: false)"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["ledgerName"]
      }
    },
    {
      name: "tally_reclassify_ledger_batch",
      description:
        "Safely reclassify both debit (Dr Cash / Cr Bank) and credit (Dr Bank / Cr Cash) suspense entries across a single Indian FY (Apr–Mar) into distinct target ledgers, preserving BANKALLOCATIONS.LIST and verifying per-ledger balances. Previews by default (dryRun: true).",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      },
      inputSchema: {
        type: "object",
        properties: {
          fromLedger: {
            type: "string",
            minLength: 1,
            description: "Blanket/suspense ledger to replace (e.g. 'Cash')"
          },
          counterpartyBankLedger: {
            type: "string",
            minLength: 1,
            description: "Counterparty bank ledger that must remain unchanged (e.g. 'State Bank of India')"
          },
          fromDate: {
            type: "string",
            description: "Start date in YYYYMMDD format (within a single Indian FY Apr–Mar)"
          },
          toDate: {
            type: "string",
            description: "End date in YYYYMMDD format (within the same Indian FY Apr–Mar)"
          },
          expectedTotal: {
            type: "number",
            minimum: 0.01,
            description: "Exact sum of selected voucher amounts in rupees"
          },
          expectedBalances: {
            type: "object",
            additionalProperties: { type: "number" },
            description: "Optional signed checkpoint balances in rupees (Dr negative, Cr positive) for fromLedger, counterpartyBankLedger, and every toLedger"
          },
          dryRun: {
            type: "boolean",
            default: true,
            description: "If true, validates all preflight checks without altering Tally (default: true)"
          },
          allowUserEdited: {
            type: "boolean",
            default: false,
            description: "If true, allows altering vouchers that carry ALTEREDBY/ALTEREDON metadata (default: false)"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          },
          vouchers: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                masterId: { type: "string", pattern: "^[1-9][0-9]*$" },
                date: { type: "string" },
                voucherNumber: { type: "string" },
                expectedAlterId: { type: "string", pattern: "^[1-9][0-9]*$" },
                amount: { type: "number", minimum: 0.01 },
                toLedger: { type: "string", minLength: 1 },
                side: { type: "string", enum: ["debit", "credit"] },
                narrationAppend: { type: "string" }
              },
              required: ["masterId", "date", "voucherNumber", "expectedAlterId", "amount", "toLedger", "side"]
            }
          }
        },
        required: ["fromLedger", "counterpartyBankLedger", "fromDate", "toDate", "expectedTotal", "vouchers"]
      }
    },
    {
      name: "tally_get_contractor_audit_summary",
      description:
        "Audit readiness check for a contractor's books: opening balance difference, negative cash, bank balances, share of journals and cash-party vouchers, statutory ledgers present, and voucher counts by month.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      },
      inputSchema: {
        type: "object",
        properties: {
          fromDate: {
            type: "string",
            description: "Optional start date in YYYYMMDD format (e.g. '20250401')"
          },
          toDate: {
            type: "string",
            description: "Optional end date in YYYYMMDD format (e.g. '20260331')"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        }
      }
    }
  ];

  const schemaValidator = new AjvJsonSchemaValidator();
  const validators = new Map(tools.map(tool => {
    tool.inputSchema.additionalProperties = false;
    const properties = tool.inputSchema.properties as Record<string, any> | undefined;
    for (const [key, minimum, maximum] of [["year", 1000, 9999], ["month", 1, 12], ["voucherCount", 1, 31], ["startAfterDay", 0, 31], ["minBufferDays", 1, 31]] as const) {
      if (properties?.[key]) Object.assign(properties[key], { type: "integer", minimum, maximum });
    }
    if (properties?.totalAmount) properties.totalAmount.minimum = 0.01;
    if (properties?.maxAmountPerVoucher) properties.maxAmountPerVoucher.minimum = 0.01;
    const readOnly = /^tally_(get_|find_|check_)/.test(tool.name);
    tool.annotations = tool.annotations ?? { readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: false };
    return [tool.name, schemaValidator.getValidator(tool.inputSchema)] as const;
  }));
  // The Anthropic API rejects top-level unions, so Claude Code drops tools that publish them.
  // Calls are still validated above against the full schema, including these rules.
  const publishedTools = tools.map(tool => {
    const { oneOf, anyOf, allOf, ...inputSchema } = tool.inputSchema;
    return { ...tool, inputSchema };
  });
  let mutationQueue = Promise.resolve();
  let shuttingDown = false;
  let activeCalls = 0;
  let resolveDrained: (() => void) | undefined;
  let drainPromise: Promise<void> | undefined;

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: publishedTools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name } = request.params;
    let args = { ...request.params.arguments } as any;
    let releaseMutation: (() => void) | undefined;
    let counted = false;

    try {
      if (shuttingDown) throw new Error("Server is shutting down; no new tool requests are accepted");
      activeCalls++;
      counted = true;
      const validate = validators.get(name);
      if (!validate) throw new Error(`Unknown tool name: ${name}`);
      args = normalizeReadArguments(name, args);
      const validation = validate(args);
      if (!validation.valid) throw new Error(`Invalid arguments: ${validation.errorMessage}`);
      if (!/^tally_(get_|find_|check_)/.test(name)) {
        const previous = mutationQueue;
        mutationQueue = new Promise<void>(resolve => { releaseMutation = resolve; });
        await previous;
        if (shuttingDown) throw new Error("Server is shutting down; queued mutation was not started");
        if (name !== "tally_select_company" && name !== "tally_execute_tdl_xml") {
          if (!args.companyName && !tallyClient.getDefaultCompany()) await tallyClient.checkConnection();
          args.companyName ||= tallyClient.getDefaultCompany();
          if (!args.companyName) throw new Error("Select a companyName before writing; no company or multiple companies are open");
        }
      }
      const comp = args.companyName || tallyClient.getDefaultCompany();
      switch (name) {
        case "tally_check_connection": {
          const { connected, activeCompany, loadedCompanies, rawResponse } = await tallyClient.checkConnection();
          if (!connected) throw new Error(rawResponse);
          return reply({ connected, activeCompany, loadedCompanies });
        }

        case "tally_get_ledgers": {
          return reply({ success: true, ...await listLedgers(tallyClient, args, comp) });
        }

        case "tally_get_groups": {
          const groups = await loadGroups(tallyClient, comp);
          return reply({ success: true, count: groups.length, groups });
        }

        case "tally_get_stock_items": {
          const { stockItemName, asOnDate, limit = 200, offset = 0 } = args;
          if (!stockItemName) {
            if (asOnDate) throw new Error("asOnDate needs a stockItemName");
            const { json } = await tallyClient.sendXml(TdlTemplates.getStockItemsXml(comp));
            const { slice, ...paging } = page(normalizeStockItemsResponse(json), limit, offset);
            return reply({ success: true, ...paging, stockItems: slice });
          }
          const { rawXml } = await tallyClient.sendXml(TdlTemplates.getStockItemBalanceXml(stockItemName, asOnDate, comp));
          const name = readTag(rawXml, "FNAME");
          if (!name) throw new Error(`Stock item '${stockItemName}' was not found`);
          const field = (tag: string) => readTag(rawXml, tag) ?? "";
          return reply({ success: true, stockItemName: name, parentGroup: field("FPARENT"), baseUnits: field("FBASEUNITS"), openingBalance: field("FOPBAL"), closingBalance: field("FCLBAL"), closingRate: field("FCLRATE"), closingValue: field("FCLVAL") });
        }

        case "tally_get_trial_balance": {
          const { limit = 300, offset = 0, ...options } = args;
          const { rows, totals, differenceInOpeningBalances, groups } = await trialBalance(tallyClient, options, comp);
          const groupNames = new Set(groups.map(group => group.name.toLowerCase()));
          const compact = rows.map(({ name, ...amounts }) => ({ name, ...(groupNames.has(name.toLowerCase()) ? { group: true } : {}), ...Object.fromEntries(Object.entries(amounts).filter(([, amount]) => amount !== 0)) }));
          const { slice, ...paging } = page(compact, limit, offset);
          return reply({ success: true, totals, differenceInOpeningBalances, ...paging, rows: slice });
        }

        case "tally_get_balance_sheet": {
          const { json, rawXml } = await tallyClient.sendXml(TdlTemplates.getBalanceSheetXml({ toDate: args.toDate }, comp));
          return reply({ success: true, ...parseBalanceSheetReport(json, rawXml, args.itemsPerGroup) });
        }

        case "tally_get_profit_and_loss": {
          const { json, rawXml } = await tallyClient.sendXml(TdlTemplates.getProfitAndLossXml({ fromDate: args.fromDate, toDate: args.toDate }, comp));
          return reply({ success: true, ...parseProfitAndLossReport(json, rawXml, args.itemsPerGroup) });
        }

        case "tally_get_gst_annual_computation": {
          return reply({ success: true, ...await gstAnnualComputation(tallyClient, { fromDate: args.fromDate, toDate: args.toDate }, comp) });
        }

        case "tally_get_voucher": {
          const { voucherNumberOrGuid, masterId, includeRaw } = args;
          const { json } = await tallyClient.sendXml(TdlTemplates.getVoucherXml(masterId !== undefined ? String(masterId) : voucherNumberOrGuid, comp, masterId !== undefined ? "masterId" : "any"));
          const nodes = asArray<any>(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER ?? json?.ENVELOPE?.COLLECTION?.VOUCHER);
          if (nodes.length > 1) throw new Error("Multiple vouchers match this lookup; use a unique masterId from tally_find_vouchers");
          if (!nodes.length) throw new Error(`No voucher matches '${masterId ?? voucherNumberOrGuid}'`);
          const voucher = parseVoucherDetails(nodes[0])!;
          if (masterId !== undefined && voucher.masterId !== String(masterId)) throw new Error(`Unable to verify exactly one voucher with Master ID ${masterId}`);
          return reply({ success: true, voucher, ...(includeRaw ? { rawVoucher: nodes[0] } : {}) });
        }

        case "tally_create_voucher": {
          const result = await postVouchers(tallyClient, [args], args.companyName);
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result) }] };
        }

        case "tally_create_ledger": {
          const existing = (await tallyClient.sendXml(TdlTemplates.getLedgerBalanceXml(args.name, undefined, comp))).rawXml;
          // Tally treats Create on an existing name as an alteration.
          if (readTag(existing, "FNAME")) throw new Error(`Ledger '${readTag(existing, "FNAME")}' already exists; use tally_alter_ledger to change it`);
          const { rawXml } = await tallyClient.sendXml(TdlTemplates.createLedgerXml(args, comp));
          const status = importResult(rawXml, "CREATED");
          if (!status.success) return reply({ ...status, rawResponse: rawXml.slice(0, 1000) }, true);
          const ledger = await ledgerBalance(tallyClient, args.name, undefined, comp);
          const expected = args.openingBalance ? (args.openingBalanceType === "Dr" ? -1 : 1) * moneyUnits(args.openingBalance) : 0;
          const verification = {
            openingMatches: Math.round(ledger.opening * 100) * (ledger.openingType === "Dr" ? -1 : 1) === expected || (expected === 0 && ledger.opening === 0),
            parentMatches: ledger.parentGroup.toLowerCase() === args.parentGroup.trim().toLowerCase()
          };
          const success = verification.openingMatches && verification.parentMatches;
          return reply({ success, created: status.count, ledger, verification }, !success);
        }

        case "tally_create_group": {
          const input = (args || {}) as {
            name?: string;
            parentGroup?: string;
            isSubledger?: boolean;
            dryRun?: boolean;
            companyName?: string;
          };
          const trimmedName = input.name?.trim();
          const trimmedParent = input.parentGroup?.trim();
          if (!trimmedName) throw new Error("name is required");
          if (!trimmedParent) throw new Error("parentGroup is required");

          const beforeJson = (await tallyClient.sendXml(TdlTemplates.getGroupsXml(comp))).json;
          const existingGroups = normalizeGroupsResponse(beforeJson);

          const duplicate = existingGroups.find(g => g.name.toLowerCase() === trimmedName.toLowerCase());
          if (duplicate) {
            throw new Error(`Group '${duplicate.name}' already exists under '${duplicate.parent}'`);
          }

          const isPrimaryParent = /^(?:&#4;\s*)?primary$/i.test(trimmedParent);
          const matchedParent = existingGroups.find(g => g.name.toLowerCase() === trimmedParent.toLowerCase());
          if (!isPrimaryParent && !matchedParent) {
            throw new Error(`Parent group '${trimmedParent}' does not exist in Tally`);
          }
          const canonicalParent = isPrimaryParent ? "Primary" : matchedParent!.name;

          const xml = TdlTemplates.createGroupXml(
            { name: trimmedName, parentGroup: canonicalParent, isSubledger: input.isSubledger },
            comp
          );

          if (input.dryRun === true) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    success: true,
                    dryRun: true,
                    group: { name: trimmedName, parentGroup: canonicalParent, isSubledger: Boolean(input.isSubledger) },
                    xmlPlan: xml
                  })
                }
              ]
            };
          }

          const { rawXml } = await tallyClient.sendXml(xml);
          const status = importResult(rawXml, "CREATED", 1);
          if (!status.success) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    success: false,
                    created: status.count,
                    importStatus: status,
                    rawXmlResponse: rawXml.slice(0, 1000)
                  })
                }
              ]
            };
          }

          const afterJson = (await tallyClient.sendXml(TdlTemplates.getGroupsXml(comp))).json;
          const afterGroups = normalizeGroupsResponse(afterJson);
          const verifiedGroup = afterGroups.find(g => g.name.toLowerCase() === trimmedName.toLowerCase());
          if (!verifiedGroup) {
            throw new Error(`Post-create verification failed: group '${trimmedName}' was not found`);
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success: true,
                  created: status.count,
                  group: verifiedGroup,
                  verification: {
                    found: true,
                    parentMatches: verifiedGroup.parent.toLowerCase() === canonicalParent.toLowerCase()
                  }
                })
              }
            ]
          };
        }

        case "tally_get_ledger_vouchers": {
          const { ledgerName, limit = 200, offset = 0 } = args;
          const { entries, ...totals } = await ledgerStatement(tallyClient, ledgerName, args, comp);
          const { slice, ...paging } = page(entries, limit, offset);
          return reply({ success: true, ledgerName, ...totals, ...paging, entries: slice });
        }

        case "tally_post_gst_closing_batch": {
          const input = args as any;
          if (!input.companyName && tallyClient.getDefaultCompany()) {
            input.companyName = tallyClient.getDefaultCompany();
          }
          const vouchersToCreate = TdlTemplates.createGstClosingBatchVouchers(input);
          if (input.dryRun) {
            for (const voucher of vouchersToCreate) validateVoucher(voucher);
            return reply({ success: true, dryRun: true, vouchers: vouchersToCreate });
          }
          const result = await postVouchers(tallyClient, vouchersToCreate, args.companyName);
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result) }] };
        }

        case "tally_execute_tdl_xml": {
          const { xmlPayload, maxChars = 40000 } = args;
          const requestType = tallyClient.parseXmlString(xmlPayload)?.ENVELOPE?.HEADER?.TALLYREQUEST;
          if (!/^export(?: data)?$/i.test(String(requestType || "")) || /<(?:IMPORTDATA|REQUESTDATA)\b|\bACTION\s*=\s*["'](?:Create|Alter|Delete)/i.test(xmlPayload)) {
            throw new Error("Raw XML imports are refused; use the native voucher tools so validation and protection checks apply");
          }
          const { rawXml } = await tallyClient.sendXml(xmlPayload);
          return reply({ success: true, totalChars: rawXml.length, truncated: rawXml.length > maxChars, rawXml: rawXml.slice(0, maxChars) });
        }

        case "tally_create_distributed_vouchers": {
          return await createDistributedVouchers(tallyClient, args || {});
        }

        case "tally_undo_month_vouchers": {
          const result = await undoMonthVouchers(tallyClient, { ...args, companyName: (args as any)?.companyName || tallyClient.getDefaultCompany() });
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result) }] };
        }

        case "tally_delete_vouchers_batch": {
          const input = args as any;
          const result = await deleteVouchers(tallyClient, input.vouchers, input.companyName || tallyClient.getDefaultCompany());
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result) }] };
        }

        case "tally_alter_voucher": {
          if (args.ledgerReplacementBatch) {
            if (Object.keys(args).some(key => !["ledgerReplacementBatch", "companyName"].includes(key))) throw new Error("Do not mix batch and single-voucher arguments");
            const result = await replaceCreditLedgerBatch(tallyClient, args.companyName, args.ledgerReplacementBatch);
            return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result) }] };
          }
          const {
            masterId,
            date,
            voucherType,
            entries,
            inventoryEntries,
            partyLedgerName,
            isInvoice,
            voucherNumber,
            newDate,
            narration,
            companyName
          } = (args || {}) as any;

          if (!masterId || !date || !voucherType) {
            throw new Error("Missing required arguments: masterId, date, voucherType");
          }
          if ((!entries || entries.length === 0) && (!inventoryEntries || inventoryEntries.length === 0)) {
            throw new Error("Either entries or inventoryEntries must be provided");
          }

          const original = await getMutationTarget(tallyClient, masterId, date, comp);
          const alterXml = TdlTemplates.alterVoucherXml({
            masterId,
            originalDate: date,
            date: newDate || date,
            voucherType,
            voucherNumber: voucherNumber ?? String(original.VOUCHERNUMBER ?? ""),
            partyLedgerName,
            isInvoice,
            entries,
            inventoryEntries,
            narration,
            companyName: comp
          });
          const { rawXml: alterRes } = await tallyClient.sendXml(alterXml);
          const success = importResult(alterRes, "ALTERED").success;



          return {
            isError: !success,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success,
                  masterId,
                  date: newDate || date,
                  voucherType,
                  entriesCount: entries?.length || 0,
                  inventoryCount: inventoryEntries?.length || 0,
                  status: success ? "UPDATED" : "FAILED",
                  ...(success ? {} : { rawResponse: alterRes.slice(0, 1000) })
                })
              }
            ]
          };
        }

        case "tally_get_ledger_monthly_summary": {
          return reply({ success: true, ...await ledgerMonthlySummary(tallyClient, args.ledgerName, args.financialYearStart, comp) });
        }

        case "tally_get_ledger_balance": {
          return reply({ success: true, asOnDate: args.asOnDate ?? "period open on Tally's screen", ...await ledgerBalance(tallyClient, args.ledgerName, args.asOnDate, comp) });
        }

        case "tally_find_vouchers": {
          const { limit = 100, offset = 0 } = args;
          const vouchers = await findVouchers(tallyClient, { ...args, companyName: comp });
          const totalAmount = vouchers.reduce((total, voucher) => total + Math.round(voucher.amount * 100), 0) / 100;
          const { slice, ...paging } = page(vouchers, limit, offset);
          return reply({ success: true, totalAmount, ...paging, vouchers: slice });
        }

        case "tally_select_company": {
          const { connected, loadedCompanies = [], rawResponse } = await tallyClient.checkConnection();
          if (!connected) throw new Error(rawResponse);
          const selected = loadedCompanies.find(name => name.toLowerCase() === args.companyName.trim().toLowerCase());
          if (!selected) throw new Error(`'${args.companyName}' is not open in Tally. Open companies: ${loadedCompanies.join(", ") || "none"}`);
          tallyClient.setDefaultCompany(selected);
          return reply({ success: true, selectedCompany: selected, loadedCompanies });
        }

        case "tally_alter_ledger": {
          const input = args as any;
          if (input.openingBalance !== undefined && input.openingBalanceType !== "Dr" && input.openingBalanceType !== "Cr") {
            throw new Error("openingBalanceType ('Dr' or 'Cr') is required when openingBalance is provided");
          }
          let alterXml = TdlTemplates.alterLedgerXml(input, comp);
          const newName = input.newName?.trim();
          const savedNames = async (ledger: string) =>
            [...(await tallyClient.sendXml(TdlTemplates.getLedgerAliasesXml(ledger, comp))).rawXml.matchAll(/<NAME>[^<]*<\/NAME>/g)]
              .map(match => readTag(match[0], "NAME") ?? "");

          const beforeRaw = (await tallyClient.sendXml(TdlTemplates.getLedgerBalanceXml(input.ledgerName, undefined, comp))).rawXml;
          const beforeName = readTag(beforeRaw, "FNAME");
          if (!beforeName) {
            throw new Error(`Ledger '${input.ledgerName}' does not exist in Tally; use tally_create_ledger to create it`);
          }
          if (newName) {
            const takenBy = readTag((await tallyClient.sendXml(TdlTemplates.getLedgerBalanceXml(newName, undefined, comp))).rawXml, "FNAME");
            if (takenBy && takenBy !== beforeName) throw new Error(`'${newName}' is already used by ledger '${takenBy}'`);
            const aliases = (await savedNames(beforeName)).filter(name => name && name !== beforeName && name !== newName);
            alterXml = TdlTemplates.alterLedgerXml({ ...input, ledgerName: beforeName }, comp, aliases);
          }
          const beforeOpStr = readTag(beforeRaw, "FOPBAL") ?? "0.00";
          const beforeOpVal = beforeOpStr === "" ? 0 : parseTallyMoney(beforeOpStr);
          const beforeClVal = readBalance(beforeRaw) / 100;
          const before = {
            ledgerName: beforeName,
            parentGroup: readTag(beforeRaw, "FPARENT") ?? "",
            openingBalance: beforeOpStr || "0.00",
            openingValue: beforeOpVal,
            openingType: beforeOpVal < 0 ? "Dr" : "Cr",
            closingBalance: readTag(beforeRaw, "FCLBAL") ?? "0.00",
            closingValue: Math.abs(beforeClVal),
            balanceType: beforeClVal < 0 ? "Dr" : "Cr"
          };

          if (input.dryRun === true) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ success: true, dryRun: true, before, xmlPlan: alterXml })
                }
              ]
            };
          }

          const { rawXml: alterRaw } = await tallyClient.sendXml(alterXml);
          const status = importResult(alterRaw, "ALTERED", 1);
          if (!status.success) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ success: false, altered: status.count, before, importStatus: status, rawXmlResponse: alterRaw.slice(0, 1000) })
                }
              ]
            };
          }

          const verifyTarget = newName || input.ledgerName;
          const afterRaw = (await tallyClient.sendXml(TdlTemplates.getLedgerBalanceXml(verifyTarget, undefined, comp))).rawXml;
          const afterName = readTag(afterRaw, "FNAME");
          if (!afterName) {
            throw new Error(`Post-alter verification failed: unable to read ledger '${verifyTarget}'`);
          }
          const afterOpStr = readTag(afterRaw, "FOPBAL") ?? "0.00";
          const afterOpVal = afterOpStr === "" ? 0 : parseTallyMoney(afterOpStr);
          const afterClVal = readBalance(afterRaw) / 100;
          const afterParent = readTag(afterRaw, "FPARENT") ?? "";
          const after = {
            ledgerName: afterName,
            parentGroup: afterParent,
            openingBalance: afterOpStr || "0.00",
            openingValue: afterOpVal,
            openingType: afterOpVal < 0 ? "Dr" : "Cr",
            closingBalance: readTag(afterRaw, "FCLBAL") ?? "0.00",
            closingValue: Math.abs(afterClVal),
            balanceType: afterClVal < 0 ? "Dr" : "Cr"
          };

          const expectedSignedOpening = input.openingBalance !== undefined
            ? (input.openingBalanceType === "Dr" ? -Math.abs(input.openingBalance) : Math.abs(input.openingBalance))
            : undefined;
          const openingMatches = expectedSignedOpening === undefined || moneyUnits(afterOpVal) === moneyUnits(expectedSignedOpening);
          const parentMatches = input.parentGroup === undefined || afterParent.toLowerCase() === input.parentGroup.trim().toLowerCase();
          const reopenNeeded = Boolean(newName) && afterName !== newName;
          const nameMatches = !reopenNeeded || (await savedNames(afterName))[0] === newName;
          const verified = openingMatches && parentMatches && nameMatches;

          return {
            isError: !verified,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success: verified,
                  altered: status.count,
                  before,
                  after,
                  verification: { openingMatches, parentMatches, nameMatches },
                  ...(!nameMatches ? { error: `Not renamed: Tally did not save '${newName}'. Rename the ledger in Tally's Alter screen.` }
                    : reopenNeeded ? { note: `'${newName}' is saved, but Tally shows '${afterName}' until the company is shut and reopened. Reopen it before posting to this ledger.` } : {})
                })
              }
            ]
          };
        }

        case "tally_reclassify_ledger_batch": {
          const result = await reclassifyBankSuspenseBatch(tallyClient, comp, args);
          return {
            isError: !result.success,
            content: [
              {
                type: "text",
                text: JSON.stringify(result)
              }
            ]
          };
        }

        case "tally_get_contractor_audit_summary": {
          return reply({ success: true, ...await contractorAuditSummary(tallyClient, args, comp) });
        }

        default:
          throw new Error(`Unknown tool name: ${name}`);
      }
    } catch (error: any) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error executing ${name}: ${error.message || String(error)}`
          }
        ]
      };
    } finally {
      releaseMutation?.();
      if (counted && --activeCalls === 0) resolveDrained?.();
    }
  });

  return {
    // The active call completes all native verification. Mutations waiting in
    // the queue are rejected when they acquire the lock, before touching Tally.
    requestShutdown(): Promise<void> {
      shuttingDown = true;
      if (activeCalls === 0) return Promise.resolve();
      return drainPromise ??= new Promise<void>(resolve => { resolveDrained = resolve; });
    }
  };
}
