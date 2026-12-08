import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { TallyClient } from "./tally-client.js";
import {
  TdlTemplates,
  normalizeDaybookResponse,
  normalizeGroupsResponse,
  normalizeLedgersResponse,
  normalizeStockItemsResponse,
  normalizeVoucherSummaryResponse,
  parseBalanceSheetReport,
  parseProfitAndLossReport,
  parseTrialBalanceReport
} from "./tdl-templates.js";
import { createDistributedVouchers } from "./distributed-vouchers.js";
import { deleteVouchers, getMutationTarget, undoMonthVouchers } from "./mutations.js";
import { importResult, moneyUnits, parseTallyMoney, readBalance, readTag, readTagAll } from "./safety.js";
import { postVouchers } from "./post-vouchers.js";
import { normalizeReadArguments } from "./compatibility.js";
import { reclassifyBankSuspenseBatch, replaceCreditLedgerBatch } from "./ledger-replacement.js";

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
      description:
        "Check connection to TallyPrime XML Server, verify if Tally is running, and get active company info.",
      inputSchema: {
        type: "object",
        properties: {}
      }
    },
    {
      name: "tally_get_companies",
      description: "Get a list of all currently loaded/opened companies in TallyPrime.",
      inputSchema: {
        type: "object",
        properties: {}
      }
    },
    {
      name: "tally_get_ledgers",
      description:
        "Retrieve ledgers from TallyPrime with balances, parent group, and statutory/bank info. Can optionally filter by group and date range.",
      inputSchema: {
        type: "object",
        properties: {
          groupName: {
            type: "string",
            description: "Optional parent group to filter by (e.g., 'Sundry Debtors', 'Sundry Creditors', 'Bank Accounts', 'Direct Expenses')"
          },
          fromDate: {
            type: "string",
            description: "Optional start date in YYYYMMDD format (e.g., '20250401')"
          },
          toDate: {
            type: "string",
            description: "Optional end date in YYYYMMDD format (e.g., '20260331')"
          },
          companyName: {
            type: "string",
            description: "Optional specific company name if multiple companies are open"
          }
        }
      }
    },
    {
      name: "tally_get_groups",
      description: "Retrieve all Account Groups in TallyPrime.",
      inputSchema: {
        type: "object",
        properties: {
          companyName: {
            type: "string",
            description: "Optional specific company name"
          }
        }
      }
    },
    {
      name: "tally_get_stock_items",
      description:
        "Retrieve inventory stock items with closing balance, base units, closing rate, and closing value.",
      inputSchema: {
        type: "object",
        properties: {
          companyName: {
            type: "string",
            description: "Optional specific company name"
          }
        }
      }
    },
    {
      name: "tally_get_daybook",
      description:
        "Retrieve Day Book vouchers for a specified date or date range with pagination.",
      inputSchema: {
        type: "object",
        properties: {
          fromDate: {
            type: "string",
            description: "Start date in YYYYMMDD format (e.g., '20260401') or DD-MM-YYYY"
          },
          toDate: {
            type: "string",
            description: "End date in YYYYMMDD format (e.g., '20260430') or DD-MM-YYYY"
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 5000,
            default: 500,
            description: "Maximum number of vouchers to return (default: 500)"
          },
          offset: {
            type: "integer",
            minimum: 0,
            default: 0,
            description: "Number of vouchers to skip before returning results (default: 0)"
          },
          companyName: {
            type: "string",
            description: "Optional specific company name"
          }
        }
      }
    },
    {
      name: "tally_get_trial_balance",
      description: "Retrieve the Trial Balance report from TallyPrime with structured rows and totals.",
      inputSchema: {
        type: "object",
        properties: {
          fromDate: {
            type: "string",
            description: "Start date in YYYYMMDD format (e.g., '20260401')"
          },
          toDate: {
            type: "string",
            description: "End date in YYYYMMDD format (e.g., '20260430')"
          },
          explode: {
            type: "boolean",
            default: true,
            description: "Explode groups into child ledgers (default: true)"
          },
          includeOpening: {
            type: "boolean",
            description: "Include Opening Balance columns (DSPSHOWOPENING)"
          },
          includeTransactions: {
            type: "boolean",
            description: "Include Debit/Credit Transactions columns (DSPSHOWTRANS)"
          },
          companyName: {
            type: "string",
            description: "Optional specific company name"
          }
        }
      }
    },
    {
      name: "tally_get_balance_sheet",
      description: "Retrieve the Balance Sheet report from TallyPrime.",
      inputSchema: {
        type: "object",
        properties: {
          toDate: {
            type: "string",
            description: "As on date in YYYYMMDD format (e.g., '20260331')"
          },
          companyName: {
            type: "string",
            description: "Optional specific company name"
          }
        }
      }
    },
    {
      name: "tally_get_profit_and_loss",
      description: "Retrieve the Profit & Loss statement from TallyPrime.",
      inputSchema: {
        type: "object",
        properties: {
          fromDate: {
            type: "string",
            description: "Start date in YYYYMMDD format (e.g., '20260401')"
          },
          toDate: {
            type: "string",
            description: "End date in YYYYMMDD format (e.g., '20260331')"
          },
          companyName: {
            type: "string",
            description: "Optional specific company name"
          }
        }
      }
    },
    {
      name: "tally_get_voucher",
      description: "Fetch full voucher details (including inventory items, batch allocations, tax rates, and ledger entries). Use masterId for an exact Master ID lookup, e.g. { masterId: 18248 }, or voucherNumberOrGuid for a voucher number/GUID/legacy ID search. Supply one selector.",
      inputSchema: {
        type: "object",
        properties: {
          voucherNumberOrGuid: {
            type: "string",
            minLength: 1,
            pattern: "\\S",
            description: "The voucher number, GUID, or Master ID to search"
          },
          masterId: {
            anyOf: [
              { type: "string", pattern: "^[1-9][0-9]*$" },
              { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
            ],
            description: "Exact Master ID returned by tally_find_vouchers, as a positive integer or digit string. Supply this instead of voucherNumberOrGuid."
          },
          companyName: {
            type: "string",
            description: "Optional specific company name"
          }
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
          openingBalance: {
            type: "number",
            description: "Optional opening balance"
          },
          isDeemedPositive: {
            type: "boolean",
            description: "True if Debit balance, False if Credit balance"
          },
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
      description: "Get detailed voucher transactions for a specific ledger account with explosion of counter-ledgers and date filtering.",
      inputSchema: {
        type: "object",
        properties: {
          ledgerName: {
            type: "string",
            description: "Name of the ledger in Tally (e.g. 'INPUT CGST', 'OUTPUT CGST', 'Cash')"
          },
          fromDate: {
            type: "string",
            description: "Optional start date in YYYYMMDD format (e.g. '20250401')"
          },
          toDate: {
            type: "string",
            description: "Optional end date in YYYYMMDD format (e.g. '20250430')"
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
      name: "tally_get_vouchers_by_type",
      description: "Get all vouchers of a specific voucher type (e.g. 'Journal', 'Sales', 'Purchase', 'Payment', 'Receipt') for a date range.",
      inputSchema: {
        type: "object",
        properties: {
          voucherType: {
            type: "string",
            description: "Name of the voucher type in Tally (e.g. 'Journal', 'Purchase', 'Sales')"
          },
          fromDate: {
            type: "string",
            description: "Optional start date in YYYYMMDD format (e.g. '20250401')"
          },
          toDate: {
            type: "string",
            description: "Optional end date in YYYYMMDD format (e.g. '20250430')"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["voucherType"]
      }
    },
    {
      name: "tally_post_gst_closing_batch",
      description:
        "Post the complete standard 4-voucher month-end GST closing batch into TallyPrime (1: Eligible ITC Claim, 2: Inward RCM Accrual, 3: Output Tax Set-off, 4: Statutory Cash Settlement).",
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
          }
        },
        required: ["monthDate", "monthName", "itcClaim", "outputSetOff"]
      }
    },
    {
      name: "tally_delete_voucher",
      description: "Delete an existing voucher in TallyPrime by its Master ID and Date.",
      inputSchema: {
        type: "object",
        properties: {
          masterId: {
            type: "string",
            description: "The Master ID of the voucher to delete (e.g. '555')"
          },
          date: {
            type: "string",
            description: "Date of the voucher in YYYYMMDD format (e.g. '20251031')"
          },
          companyName: {
            type: "string",
            description: "Optional specific company name"
          }
        },
        required: ["masterId", "date"]
      }
    },
    {
      name: "tally_post_gst_month_closing",
      description: "Post GST closing journals from a GSTR-3B payload. Validates the complete plan first, verifies balances, stops on failure, and reports partial results. This operation is not transactional.",
      inputSchema: {
        type: "object",
        properties: {
          companyName: {
            type: "string",
            description: "TallyPrime company name"
          },
          periodDate: {
            type: "string",
            description: "Posting date for month-end in YYYYMMDD format (e.g. '20250531')"
          },
          monthName: {
            type: "string",
            description: "Month name (e.g. 'May 2025')"
          },
          gstr3bPayload: {
            type: "object",
            description: "The complete result object from chrome_fetch_gstr3b_period (contains gstr3b and table61Matrix)"
          }
        },
        required: ["companyName", "periodDate", "monthName", "gstr3bPayload"]
      }
    },
    {
      name: "tally_execute_tdl_xml",
      description:
        "Run a custom read-only XML/TDL export. Use { xmlPayload: '<ENVELOPE>...</ENVELOPE>' }; tdlXml and xml are also accepted. XML export format is supplied when omitted. Imports must use native mutation tools.",
      inputSchema: {
        type: "object",
        properties: {
          xmlPayload: {
            type: "string",
            minLength: 1,
            description: "The raw XML string to post to TallyPrime"
          },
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
      description: "Delete multiple vouchers in a single batch call by their Master IDs and dates.",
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
        "Alter a verified existing voucher in place. Alternatively supply ledgerReplacementBatch for up to 100 explicitly selected simple Journal credit-ledger replacements, with Alter ID preconditions and balance reconciliation. Batch mode previews by default. Protected vouchers are refused; no delete-and-recreate fallback is used.",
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
        "Get month-by-month financial summary (Debits, Credits, and Closing Balance) for any ledger account in TallyPrime.",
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
            description: "Starting year of financial year (e.g. '2025' for FY 2025-26, or '2026' for FY 2026-27). Defaults to current year."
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
      description:
        "Get instant snapshot balance (Closing Balance, Debit/Credit status, Opening Balance, Period Totals) of any ledger as of any date.",
      inputSchema: {
        type: "object",
        properties: {
          ledgerName: {
            type: "string",
            description: "Exact name of the ledger (e.g. 'Cash', 'BALOT PHARMACEUTICALS PRIVATE LIMITED')"
          },
          asOnDate: {
            type: "string",
            description: "As on date in YYYYMMDD format (e.g. '20260331'). Defaults to today."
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
      name: "tally_find_vouchers",
      description:
        "Search and filter vouchers in TallyPrime by ledger, voucher type, date range, and narration keyword, returning structured records with Master IDs.",
      inputSchema: {
        type: "object",
        properties: {
          ledgerName: {
            type: "string",
            description: "Optional ledger involved in the voucher"
          },
          voucherType: {
            type: "string",
            description: "Optional voucher type (e.g. 'Journal', 'Payment', 'Sales', 'Purchase')"
          },
          fromDate: {
            type: "string",
            description: "Start date in YYYYMMDD format (e.g. '20250401')"
          },
          toDate: {
            type: "string",
            description: "End date in YYYYMMDD format (e.g. '20260331')"
          },
          narrationContains: {
            type: "string",
            description: "Keyword in narration to filter by"
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 5000,
            description: "Optional maximum number of matching vouchers to return"
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Optional number of matching vouchers to skip"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        }
      }
    },
    {
      name: "tally_select_company",
      description:
        "Select or switch the active default company in TallyPrime for subsequent tool operations, or inspect the currently selected company and all open companies.",
      inputSchema: {
        type: "object",
        properties: {
          companyName: {
            type: "string",
            description: "The exact name of the company to set as default. If omitted, returns the current default and loaded companies."
          }
        }
      }
    },
    {
      name: "tally_find_vouchers_by_stock_item",
      description: "Search and retrieve all vouchers containing a specific stock item across a date range.",
      inputSchema: {
        type: "object",
        properties: {
          stockItemName: {
            type: "string",
            description: "Exact name of the stock item to search"
          },
          fromDate: {
            type: "string",
            description: "Start date in YYYYMMDD format (e.g. '20250401') or DD-MM-YYYY"
          },
          toDate: {
            type: "string",
            description: "End date in YYYYMMDD format (e.g. '20260331') or DD-MM-YYYY"
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["stockItemName"]
      }
    },
    {
      name: "tally_get_stock_item_balance",
      description:
        "Get instant closing balance, closing rate, closing value, base units, and parent group for any stock item in TallyPrime.",
      inputSchema: {
        type: "object",
        properties: {
          stockItemName: {
            type: "string",
            description: "Exact name of the stock item in Tally"
          },
          asOnDate: {
            type: "string",
            description: "Optional as-on date in YYYYMMDD format (e.g. '20260331'). Defaults to current date."
          },
          companyName: {
            type: "string",
            description: "Optional target company name"
          }
        },
        required: ["stockItemName"]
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
            description: "Optional new name to rename the ledger to"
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
        "Run a fast read-only contractor audit readiness summary: checks opening balance equality, negative Cash-in-Hand, Journal/Cash suspense concentration, statutory TDS/GST/Capital/Loan ledgers, and monthly voucher counts.",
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
  let mutationQueue = Promise.resolve();
  let shuttingDown = false;
  let activeCalls = 0;
  let resolveDrained: (() => void) | undefined;
  let drainPromise: Promise<void> | undefined;

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools };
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
      switch (name) {
        case "tally_check_connection": {
          const res = await tallyClient.checkConnection();
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(res, null, 2)
              }
            ]
          };
        }

        case "tally_get_companies": {
          const xml = TdlTemplates.getCompaniesXml();
          const { json, rawXml } = await tallyClient.sendXml(xml);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, companies: json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.COMPANY || json }, null, 2)
              }
            ]
          };
        }

        case "tally_get_ledgers": {
          const { groupName, fromDate, toDate, companyName } = (args || {}) as {
            groupName?: string;
            fromDate?: string;
            toDate?: string;
            companyName?: string;
          };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getLedgersXml(groupName, comp, { fromDate, toDate });
          const { json } = await tallyClient.sendXml(xml);
          const ledgers = normalizeLedgersResponse(json);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, count: ledgers.length, ledgers, raw: json }, null, 2)
              }
            ]
          };
        }

        case "tally_get_groups": {
          const { companyName } = (args || {}) as { companyName?: string };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getGroupsXml(comp);
          const { json } = await tallyClient.sendXml(xml);
          const groups = normalizeGroupsResponse(json);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, count: groups.length, groups }, null, 2)
              }
            ]
          };
        }

        case "tally_get_stock_items": {
          const { companyName } = (args || {}) as { companyName?: string };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getStockItemsXml(comp);
          const { json } = await tallyClient.sendXml(xml);
          const stockItems = normalizeStockItemsResponse(json);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, count: stockItems.length, stockItems }, null, 2)
              }
            ]
          };
        }

        case "tally_get_daybook": {
          const { fromDate, toDate, limit = 500, offset = 0, companyName } = (args || {}) as {
            fromDate?: string;
            toDate?: string;
            limit?: number;
            offset?: number;
            companyName?: string;
          };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getDaybookXml({ fromDate, toDate }, comp);
          const { json } = await tallyClient.sendXml(xml);
          const allVouchers = normalizeDaybookResponse(json);
          const totalReturned = allVouchers.length;
          const vouchers = allVouchers.slice(offset, offset + limit);
          const truncated = offset + vouchers.length < totalReturned;
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, count: vouchers.length, totalReturned, truncated, offset, limit, vouchers }, null, 2)
              }
            ]
          };
        }

        case "tally_get_trial_balance": {
          const { fromDate, toDate, explode, includeOpening, includeTransactions, companyName } = (args || {}) as {
            fromDate?: string;
            toDate?: string;
            explode?: boolean;
            includeOpening?: boolean;
            includeTransactions?: boolean;
            companyName?: string;
          };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getTrialBalanceXml({ fromDate, toDate, explode, includeOpening, includeTransactions }, comp);
          const { json } = await tallyClient.sendXml(xml);
          const parsed = parseTrialBalanceReport(json);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, ...parsed, report: json }, null, 2)
              }
            ]
          };
        }

        case "tally_get_balance_sheet": {
          const { toDate, companyName } = (args || {}) as { toDate?: string; companyName?: string };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getBalanceSheetXml({ toDate }, comp);
          const { json } = await tallyClient.sendXml(xml);
          const parsed = parseBalanceSheetReport(json);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, ...parsed, report: json }, null, 2)
              }
            ]
          };
        }

        case "tally_get_profit_and_loss": {
          const { fromDate, toDate, companyName } = (args || {}) as {
            fromDate?: string;
            toDate?: string;
            companyName?: string;
          };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getProfitAndLossXml({ fromDate, toDate }, comp);
          const { json } = await tallyClient.sendXml(xml);
          const parsed = parseProfitAndLossReport(json);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, ...parsed, report: json }, null, 2)
              }
            ]
          };
        }

        case "tally_get_voucher": {
          const { voucherNumberOrGuid, masterId, companyName } = (args || {}) as {
            voucherNumberOrGuid?: string;
            masterId?: string | number;
            companyName?: string;
          };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getVoucherXml(masterId !== undefined ? String(masterId) : voucherNumberOrGuid!, comp, masterId !== undefined ? "masterId" : "any");
          const { json } = await tallyClient.sendXml(xml);
          const vchCol = json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER || json?.ENVELOPE?.COLLECTION?.VOUCHER;
          const nodes = Array.isArray(vchCol) ? vchCol : vchCol ? [vchCol] : [];
          if (nodes.length > 1) throw new Error("Multiple vouchers match this lookup; use a unique masterId from tally_find_vouchers");
          const vchNode = nodes[0];
          const parsed = parseVoucherDetails(vchNode);
          if (masterId !== undefined && parsed?.masterId !== String(masterId)) {
            throw new Error(`Unable to verify exactly one voucher with Master ID ${masterId}`);
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success: !!vchNode,
                  voucher: parsed || vchNode || null,
                  rawVoucher: vchNode || json
                }, null, 2)
              }
            ]
          };
        }

        case "tally_create_voucher": {
          const result = await postVouchers(tallyClient, [args], args.companyName);
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        case "tally_create_ledger": {
          const input = args as any;
          const targetComp = input.companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.createLedgerXml(input, targetComp);
          const { rawXml, json } = await tallyClient.sendXml(xml);
          const responseNode = json?.RESPONSE || json?.ENVELOPE?.BODY?.DATA || json;
          const status = importResult(rawXml, "CREATED");
          return {
            isError: !status.success,
            content: [
              {
                type: "text",
                text: JSON.stringify({ ...status, response: responseNode, rawXmlResponse: rawXml }, null, 2)
              }
            ]
          };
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

          const comp = input.companyName || tallyClient.getDefaultCompany();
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
                  }, null, 2)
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
                  }, null, 2)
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
                }, null, 2)
              }
            ]
          };
        }

        case "tally_get_ledger_vouchers": {
          const { ledgerName, fromDate, toDate, companyName } = (args || {}) as {
            ledgerName: string;
            fromDate?: string;
            toDate?: string;
            companyName?: string;
          };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getLedgerVouchersXml(ledgerName, fromDate, toDate, comp);
          const { rawXml, json } = await tallyClient.sendXml(xml);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, ledgerName, report: json, rawXmlSnippet: rawXml.slice(0, 5000) }, null, 2)
              }
            ]
          };
        }

        case "tally_get_vouchers_by_type": {
          const { voucherType, fromDate, toDate, companyName } = (args || {}) as {
            voucherType: string;
            fromDate?: string;
            toDate?: string;
            companyName?: string;
          };
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getVouchersByTypeXml(voucherType, fromDate, toDate, comp);
          const { rawXml, json } = await tallyClient.sendXml(xml);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, voucherType, report: json, rawXmlSnippet: rawXml.slice(0, 5000) }, null, 2)
              }
            ]
          };
        }

        case "tally_post_gst_closing_batch": {
          const input = args as any;
          if (!input.companyName && tallyClient.getDefaultCompany()) {
            input.companyName = tallyClient.getDefaultCompany();
          }
          const vouchersToCreate = TdlTemplates.createGstClosingBatchVouchers(input);
          const result = await postVouchers(tallyClient, vouchersToCreate, args.companyName);
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        case "tally_delete_voucher": {
          const input = args as any;
          const result = await deleteVouchers(tallyClient, [{ masterId: input.masterId, date: input.date }], input.companyName || tallyClient.getDefaultCompany());
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        case "tally_post_gst_month_closing": {
          const { companyName, periodDate, monthName, gstr3bPayload } = args as any;
          const comp = companyName || tallyClient.getDefaultCompany();
          const gstr3b = gstr3bPayload?.gstr3b || gstr3bPayload;
          const m61 = gstr3bPayload?.table61Matrix || {};

          // Extract figures
          const itc = gstr3b?.table4_eligible_itc || { cgst: 0, sgst: 0, igst: 0 };
          const rcm = gstr3b?.table31d_inward_rcm || { cgst: 0, sgst: 0, igst: 0 };
          const outward = gstr3b?.table31_outward_supplies || { cgst: 0, sgst: 0, igst: 0 };

          const igstSetoff = (m61?.centralTax?.paidThroughItc?.igst || 0) + (m61?.stateTax?.paidThroughItc?.igst || 0) + (m61?.integratedTax?.paidThroughItc?.igst || 0);
          const cgstSetoff = m61?.centralTax?.paidThroughItc?.cgst || outward.cgst || 0;
          const sgstSetoff = m61?.stateTax?.paidThroughItc?.sgst || outward.sgst || 0;

          const rcmCash = m61?.totals?.totalRcmCash || ((rcm.cgst || 0) + (rcm.sgst || 0) + (rcm.igst || 0));
          const lateFeeCash = m61?.totals?.totalLateFeeCash || 0;
          const interestCash = m61?.totals?.totalInterestCash || 0;
          const totalCash = m61?.totals?.totalCashPaid || (rcmCash + lateFeeCash + interestCash);

          const batchInput: any = {
            companyName: comp,
            monthDate: periodDate,
            monthName,
            itcClaim: {
              cgst: itc.cgst || 0,
              sgst: itc.sgst || 0,
              igst: itc.igst || 0
            },
            rcmInward: (rcm.cgst > 0 || rcm.sgst > 0 || (rcm.igst || 0) > 0) ? {
              cgst: rcm.cgst || 0,
              sgst: rcm.sgst || 0,
              igst: rcm.igst || 0,
              totalRcmPayable: (rcm.cgst || 0) + (rcm.sgst || 0) + (rcm.igst || 0)
            } : undefined,
            outputSetOff: {
              cgst: outward.cgst || 0,
              sgst: outward.sgst || 0,
              igst: outward.igst || 0,
              paidViaCreditIgst: igstSetoff > 0 ? igstSetoff : undefined,
              paidViaCreditCgst: cgstSetoff,
              paidViaCreditSgst: sgstSetoff
            },
            cashSettlement: (totalCash > 0) ? {
              rcmCash: rcmCash > 0 ? rcmCash : undefined,
              lateFeeCgst: m61?.centralTax?.lateFee || 0,
              lateFeeSgst: m61?.stateTax?.lateFee || 0,
              interest: interestCash > 0 ? interestCash : undefined,
              totalCash
            } : undefined
          };

          const vouchersToCreate = TdlTemplates.createGstClosingBatchVouchers(batchInput);
          const result = await postVouchers(tallyClient, vouchersToCreate, args.companyName);
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        case "tally_execute_tdl_xml": {
          const { xmlPayload } = (args || {}) as { xmlPayload: string };
          const requestType = tallyClient.parseXmlString(xmlPayload)?.ENVELOPE?.HEADER?.TALLYREQUEST;
          if (!/^export(?: data)?$/i.test(String(requestType || "")) || /<(?:IMPORTDATA|REQUESTDATA)\b|\bACTION\s*=\s*["'](?:Create|Alter|Delete)/i.test(xmlPayload)) {
            throw new Error("Raw XML imports are refused; use the native voucher tools so validation and protection checks apply");
          }
          const { rawXml, json } = await tallyClient.sendXml(xmlPayload);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, json, rawXml }, null, 2)
              }
            ]
          };
        }

        case "tally_create_distributed_vouchers": {
          return await createDistributedVouchers(tallyClient, args || {});
        }

        case "tally_undo_month_vouchers": {
          const result = await undoMonthVouchers(tallyClient, { ...args, companyName: (args as any)?.companyName || tallyClient.getDefaultCompany() });
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        case "tally_delete_vouchers_batch": {
          const input = args as any;
          const result = await deleteVouchers(tallyClient, input.vouchers, input.companyName || tallyClient.getDefaultCompany());
          return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }

        case "tally_alter_voucher": {
          if (args.ledgerReplacementBatch) {
            if (Object.keys(args).some(key => !["ledgerReplacementBatch", "companyName"].includes(key))) throw new Error("Do not mix batch and single-voucher arguments");
            const result = await replaceCreditLedgerBatch(tallyClient, args.companyName, args.ledgerReplacementBatch);
            return { isError: !result.success, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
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

          const comp = companyName || tallyClient.getDefaultCompany();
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
                  rawResponse: alterRes.slice(0, 1000)
                }, null, 2)
              }
            ]
          };
        }

        case "tally_get_ledger_monthly_summary": {
          const { ledgerName, financialYearStart, companyName } = (args || {}) as any;
          if (!ledgerName) throw new Error("ledgerName is required");

          const fy = financialYearStart ? parseInt(financialYearStart, 10) : new Date().getFullYear();
          const fromDate = `${fy}0401`;
          const toDate = `${fy + 1}0331`;
          const comp = companyName || tallyClient.getDefaultCompany();

          const xml = TdlTemplates.getLedgerMonthlySummaryXml(ledgerName, fromDate, toDate, comp);
          const { rawXml } = await tallyClient.sendXml(xml);

          const periods = Array.from(rawXml.matchAll(/<DSPPERIOD>(.*?)<\/DSPPERIOD>/g)).map(m => m[1]);
          const drs = Array.from(rawXml.matchAll(/<DSPDRAMTA>(.*?)<\/DSPDRAMTA>/g)).map(m => m[1]);
          const crs = Array.from(rawXml.matchAll(/<DSPCRAMTA>(.*?)<\/DSPCRAMTA>/g)).map(m => m[1]);
          const cls = Array.from(rawXml.matchAll(/<DSPCLAMTA>(.*?)<\/DSPCLAMTA>/g)).map(m => m[1]);

          const summary = periods.map((p, i) => {
            const dr = drs[i] ? Math.abs(parseFloat(drs[i].replace(/,/g, ""))) : 0;
            const cr = crs[i] ? parseFloat(crs[i].replace(/,/g, "")) : 0;
            const clRaw = cls[i] ? parseFloat(cls[i].replace(/,/g, "")) : 0;
            return {
              period: p,
              debit: dr,
              credit: cr,
              closingBalance: Math.abs(clRaw),
              balanceType: clRaw < 0 ? "Dr" : "Cr"
            };
          });

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success: true,
                  ledgerName,
                  financialYear: `${fy}-${fy + 1}`,
                  summary
                }, null, 2)
              }
            ]
          };
        }

        case "tally_get_ledger_balance": {
          const { ledgerName, asOnDate, companyName } = (args || {}) as any;
          if (!ledgerName) throw new Error("ledgerName is required");

          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getLedgerBalanceXml(ledgerName, asOnDate, comp);
          const { rawXml } = await tallyClient.sendXml(xml);

          const parsedName = readTag(rawXml, "FNAME");
          const parsedParent = readTag(rawXml, "FPARENT") ?? "";
          const opStr = readTag(rawXml, "FOPBAL") ?? "0.00";
          const clBalStr = readTag(rawXml, "FCLBAL") ?? "0.00";
          const drStr = readTag(rawXml, "FDRTOT") ?? "0.00";
          const crStr = readTag(rawXml, "FCRTOT") ?? "0.00";

          const clVal = readBalance(rawXml) / 100;
          const opVal = opStr === "" ? 0 : parseTallyMoney(opStr);
          const drVal = drStr === "" ? 0 : Math.abs(parseTallyMoney(drStr));
          const crVal = crStr === "" ? 0 : Math.abs(parseTallyMoney(crStr));

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success: true,
                  ledgerName: parsedName || ledgerName,
                  parentGroup: parsedParent,
                  asOnDate: asOnDate || "Current",
                  openingBalance: opStr || "0.00",
                  openingValue: opVal,
                  openingType: opVal < 0 ? "Dr" : "Cr",
                  closingBalance: clBalStr,
                  closingValue: Math.abs(clVal),
                  balanceType: clVal < 0 ? "Dr" : "Cr",
                  debitTotal: drStr || "0.00",
                  debitValue: drVal,
                  creditTotal: crStr || "0.00",
                  creditValue: crVal
                }, null, 2)
              }
            ]
          };
        }

        case "tally_find_vouchers": {
          const { ledgerName, voucherType, fromDate, toDate, narrationContains, limit, offset, companyName } = (args || {}) as any;
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.findVouchersXml({
            ledgerName,
            voucherType,
            fromDate,
            toDate,
            narrationContains,
            companyName: comp
          });
          const { rawXml } = await tallyClient.sendXml(xml);

          const dates = readTagAll(rawXml, "FDATE");
          const types = readTagAll(rawXml, "FVTYPE");
          const vnos = readTagAll(rawXml, "FVNO");
          const mids = readTagAll(rawXml, "FMID");
          const amts = readTagAll(rawXml, "FAMT");
          const narrs = readTagAll(rawXml, "FNARR");
          const alterIds = readTagAll(rawXml, "FALTERID");
          const parties = readTagAll(rawXml, "FPARTY");

          const allVouchers = mids.map((m, i) => ({
            masterId: m,
            date: dates[i] ?? "",
            voucherType: types[i] ?? "",
            voucherNumber: vnos[i] ?? "",
            amount: amts[i] ?? "",
            narration: narrs[i] ?? "",
            ...(alterIds.length === mids.length && alterIds[i] ? { alterId: alterIds[i] } : {}),
            ...(parties.length === mids.length && parties[i] ? { partyLedgerName: parties[i] } : {})
          }));

          const totalMatched = allVouchers.length;
          const start = offset ?? 0;
          const vouchers = limit !== undefined
            ? allVouchers.slice(start, start + limit)
            : start > 0
              ? allVouchers.slice(start)
              : allVouchers;
          const truncated = start + vouchers.length < totalMatched;

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success: true,
                  totalFound: totalMatched,
                  totalMatched,
                  count: vouchers.length,
                  truncated,
                  vouchers
                }, null, 2)
              }
            ]
          };
        }

        case "tally_select_company": {
          const { companyName } = (args || {}) as { companyName?: string };
          if (companyName && companyName.trim()) {
            tallyClient.setDefaultCompany(companyName.trim());
          }
          const conn = await tallyClient.checkConnection();
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    success: true,
                    selectedCompany: tallyClient.getDefaultCompany(),
                    loadedCompanies: conn.loadedCompanies
                  },
                  null,
                  2
                )
              }
            ]
          };
        }

        case "tally_find_vouchers_by_stock_item": {
          const { stockItemName, fromDate, toDate, companyName } = (args || {}) as any;
          if (!stockItemName) throw new Error("stockItemName is required");
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.findVouchersByStockItemXml(stockItemName, fromDate, toDate, comp);
          const { rawXml } = await tallyClient.sendXml(xml);

          const dates = Array.from(rawXml.matchAll(/<FDATE>(.*?)<\/FDATE>/g)).map((m) => m[1]);
          const types = Array.from(rawXml.matchAll(/<FVTYPE>(.*?)<\/FVTYPE>/g)).map((m) => m[1]);
          const vnos = Array.from(rawXml.matchAll(/<FVNO>(.*?)<\/FVNO>/g)).map((m) => m[1]);
          const mids = Array.from(rawXml.matchAll(/<FMID>(.*?)<\/FMID>/g)).map((m) => m[1]);
          const amts = Array.from(rawXml.matchAll(/<FAMT>(.*?)<\/FAMT>/g)).map((m) => m[1]);
          const narrs = Array.from(rawXml.matchAll(/<FNARR>(.*?)<\/FNARR>/g)).map((m) => m[1]);
          const parties = Array.from(rawXml.matchAll(/<FPARTY>(.*?)<\/FPARTY>/g)).map((m) => m[1]);

          const vouchers = mids.map((m, i) => ({
            masterId: m,
            date: dates[i],
            voucherType: types[i],
            voucherNumber: vnos[i],
            amount: amts[i],
            partyLedgerName: parties[i] || undefined,
            narration: narrs[i]
          }));

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    success: true,
                    stockItemName,
                    totalFound: vouchers.length,
                    vouchers
                  },
                  null,
                  2
                )
              }
            ]
          };
        }

        case "tally_get_stock_item_balance": {
          const { stockItemName, asOnDate, companyName } = (args || {}) as any;
          if (!stockItemName) throw new Error("stockItemName is required");
          const comp = companyName || tallyClient.getDefaultCompany();
          const xml = TdlTemplates.getStockItemBalanceXml(stockItemName, asOnDate, comp);
          const { rawXml } = await tallyClient.sendXml(xml);

          const nameMatch = rawXml.match(/<FNAME>(.*?)<\/FNAME>/);
          const parentMatch = rawXml.match(/<FPARENT>(.*?)<\/FPARENT>/);
          const unitMatch = rawXml.match(/<FBASEUNITS>(.*?)<\/FBASEUNITS>/);
          const opMatch = rawXml.match(/<FOPBAL>(.*?)<\/FOPBAL>/);
          const clMatch = rawXml.match(/<FCLBAL>(.*?)<\/FCLBAL>/);
          const rateMatch = rawXml.match(/<FCLRATE>(.*?)<\/FCLRATE>/);
          const valMatch = rawXml.match(/<FCLVAL>(.*?)<\/FCLVAL>/);

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    success: true,
                    stockItemName: nameMatch ? nameMatch[1] : stockItemName,
                    parentGroup: parentMatch ? parentMatch[1] : "",
                    baseUnits: unitMatch ? unitMatch[1] : "",
                    asOnDate: asOnDate || "Current",
                    openingBalance: opMatch ? opMatch[1] : "",
                    closingBalance: clMatch ? clMatch[1] : "0",
                    closingRate: rateMatch ? rateMatch[1] : "",
                    closingValue: valMatch ? valMatch[1] : "0"
                  },
                  null,
                  2
                )
              }
            ]
          };
        }

        case "tally_alter_ledger": {
          const input = args as any;
          const comp = input.companyName || tallyClient.getDefaultCompany();
          if (input.openingBalance !== undefined && input.openingBalanceType !== "Dr" && input.openingBalanceType !== "Cr") {
            throw new Error("openingBalanceType ('Dr' or 'Cr') is required when openingBalance is provided");
          }
          const alterXml = TdlTemplates.alterLedgerXml(input, comp);

          const beforeRaw = (await tallyClient.sendXml(TdlTemplates.getLedgerBalanceXml(input.ledgerName, undefined, comp))).rawXml;
          const beforeName = readTag(beforeRaw, "FNAME");
          if (!beforeName) {
            throw new Error(`Ledger '${input.ledgerName}' does not exist in Tally; use tally_create_ledger to create it`);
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
                  text: JSON.stringify({ success: true, dryRun: true, before, xmlPlan: alterXml }, null, 2)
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
                  text: JSON.stringify({ success: false, altered: status.count, before, importStatus: status, rawXmlResponse: alterRaw.slice(0, 1000) }, null, 2)
                }
              ]
            };
          }

          const verifyTarget = input.newName?.trim() || input.ledgerName;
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
          const verified = openingMatches && parentMatches;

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
                  verification: { openingMatches, parentMatches }
                }, null, 2)
              }
            ]
          };
        }

        case "tally_reclassify_ledger_batch": {
          const comp = args.companyName || tallyClient.getDefaultCompany();
          const result = await reclassifyBankSuspenseBatch(tallyClient, comp, args);
          return {
            isError: !result.success,
            content: [
              {
                type: "text",
                text: JSON.stringify(result, null, 2)
              }
            ]
          };
        }

        case "tally_get_contractor_audit_summary": {
          const { fromDate, toDate, companyName } = (args || {}) as {
            fromDate?: string;
            toDate?: string;
            companyName?: string;
          };
          const comp = companyName || tallyClient.getDefaultCompany();
          const ledgersRes = await tallyClient.sendXml(
            TdlTemplates.getLedgersXml(undefined, comp, { fromDate, toDate })
          );
          const vchRes = await tallyClient.sendXml(
            TdlTemplates.getVoucherSummaryLightXml({ fromDate, toDate }, comp)
          );
          let tb: ReturnType<typeof parseTrialBalanceReport> = {
            rows: [],
            totals: { openingDr: 0, openingCr: 0, debit: 0, credit: 0, closingDr: 0, closingCr: 0 },
            differenceInOpeningBalances: 0
          };
          try {
            const tbRes = await tallyClient.sendXml(
              TdlTemplates.getTrialBalanceXml(
                { fromDate, toDate, includeOpening: true, includeTransactions: false, explode: false },
                comp
              )
            );
            tb = parseTrialBalanceReport(tbRes.json);
          } catch {
            // Fall back to ledger-level opening balance diff if Trial Balance report times out in TallyPrime 7.2
          }

          const ledgers = normalizeLedgersResponse(ledgersRes.json);
          const vouchers = normalizeVoucherSummaryResponse(vchRes.json);

          const openingDrPaise = ledgers.reduce((sum, l) => sum + (l.openingValue < 0 ? Math.round(Math.abs(l.openingValue) * 100) : 0), 0);
          const openingCrPaise = ledgers.reduce((sum, l) => sum + (l.openingValue > 0 ? Math.round(l.openingValue * 100) : 0), 0);
          const totalOpeningDr = openingDrPaise / 100;
          const totalOpeningCr = openingCrPaise / 100;
          const ledgerOpeningDiff = Math.round((openingCrPaise - openingDrPaise)) / 100;
          const effectiveOpeningDiff = ledgerOpeningDiff !== 0 ? ledgerOpeningDiff : tb.differenceInOpeningBalances;

          const cashLedgers = ledgers.filter(l => l.name.toLowerCase() === "cash" || l.parent.toLowerCase() === "cash-in-hand");
          const primaryCash = cashLedgers.find(l => l.name.toLowerCase() === "cash") ?? cashLedgers[0];
          const isNegativeCash = cashLedgers.some(l => l.closingValue > 0 && l.closingType === "Cr");

          const byVoucherType: Record<string, number> = {};
          const byMonth: Record<string, number> = {};
          let journalCount = 0;
          let cashPartyCount = 0;
          for (const v of vouchers) {
            const vType = v.voucherType || "Unknown";
            byVoucherType[vType] = (byVoucherType[vType] || 0) + 1;
            if (/^journal$/i.test(vType)) journalCount++;
            if (v.partyLedgerName.toLowerCase() === "cash") cashPartyCount++;
            let ym = "Unknown";
            if (/^\d{8}$/.test(v.date)) {
              ym = `${v.date.slice(0, 4)}-${v.date.slice(4, 6)}`;
            } else {
              const m = /^\d{1,2}-([A-Za-z]{3})-(\d{2,4})$/.exec(v.date.trim());
              if (m) {
                const months: Record<string, string> = {
                  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
                  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12"
                };
                const mm = months[m[1].toLowerCase()];
                const yyyy = m[2].length === 2 ? `20${m[2]}` : m[2];
                if (mm) ym = `${yyyy}-${mm}`;
              }
            }
            byMonth[ym] = (byMonth[ym] || 0) + 1;
          }
          const totalVouchers = vouchers.length;
          const journalSharePct = totalVouchers > 0 ? Math.round((journalCount / totalVouchers) * 10000) / 100 : 0;

          const matchLedgers = (patterns: RegExp[]) =>
            ledgers.filter(l => patterns.some(p => p.test(l.name) || p.test(l.parent))).map(l => l.name);

          const statutoryLedgers = {
            tdsReceivable: (() => {
              const matched = matchLedgers([/tds\s*(receivable|194|deducted|asset)/i]);
              return { present: matched.length > 0, matchedLedgers: matched };
            })(),
            tdsPayable194C: (() => {
              const matched = matchLedgers([/tds\s*(payable|194c|liability|duties)/i]);
              return { present: matched.length > 0, matchedLedgers: matched };
            })(),
            gstLedgers: (() => {
              const matched = matchLedgers([/\b(cgst|sgst|igst|gst|rcm)\b/i]);
              return { present: matched.length > 0, matchedLedgers: matched };
            })(),
            contractReceipts: (() => {
              const matched = matchLedgers([/contract\s*receipt|works?\s*contract|sales\s*account|direct\s*incomes/i]);
              return { present: matched.length > 0, matchedLedgers: matched };
            })(),
            subcontractorCharges: (() => {
              const matched = matchLedgers([/sub\s*-?\s*contract|labour|direct\s*expenses|works?\s*expense/i]);
              return { present: matched.length > 0, matchedLedgers: matched };
            })(),
            capitalAccount: (() => {
              const matched = matchLedgers([/capital\s*account|proprietor/i]);
              return { present: matched.length > 0, matchedLedgers: matched };
            })(),
            loans: (() => {
              const matched = matchLedgers([/loan|emi/i]);
              return { present: matched.length > 0, matchedLedgers: matched };
            })(),
            drawings: (() => {
              const matched = matchLedgers([/drawing/i]);
              return { present: matched.length > 0, matchedLedgers: matched };
            })()
          };

          const auditFlags: string[] = [];
          if (Math.abs(effectiveOpeningDiff) > 0.005) auditFlags.push("OPENING_IMBALANCE");
          if (isNegativeCash) auditFlags.push("NEGATIVE_CASH_IN_HAND");
          if (journalSharePct >= 75 && totalVouchers > 0) auditFlags.push("HIGH_JOURNAL_CONCENTRATION");
          if (!statutoryLedgers.tdsReceivable.present || !statutoryLedgers.capitalAccount.present || !statutoryLedgers.contractReceipts.present) {
            auditFlags.push("MISSING_STATUTORY_LEDGERS");
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success: true,
                  companyName: comp || "Active",
                  period: { fromDate: fromDate || null, toDate: toDate || null },
                  openingBalanceCheck: {
                    totalOpeningDr,
                    totalOpeningCr,
                    openingDifference: effectiveOpeningDiff,
                    isBalanced: Math.abs(effectiveOpeningDiff) <= 0.005,
                    differenceInOpeningBalancesReport: tb.differenceInOpeningBalances
                  },
                  cashInHandCheck: {
                    cashLedgerFound: Boolean(primaryCash),
                    cashOpeningBalance: primaryCash?.openingValue ?? 0,
                    cashClosingBalance: primaryCash?.closingValue ?? 0,
                    cashClosingType: primaryCash?.closingType ?? "Dr",
                    isNegativeCash
                  },
                  voucherSummary: {
                    totalVouchers,
                    byVoucherType,
                    byMonth,
                    journalCount,
                    journalSharePct,
                    cashPartyCount,
                    blanketSuspenseFlag: journalSharePct >= 75 || cashPartyCount > 0
                  },
                  statutoryLedgers,
                  ledgersSummary: {
                    totalLedgers: ledgers.length,
                    nonZeroLedgers: ledgers.filter(l => Math.abs(l.closingValue) > 0 || l.debitValue > 0 || l.creditValue > 0).length,
                    bankAccounts: ledgers.filter(l => /bank/i.test(l.parent)).map(l => ({ name: l.name, closingValue: l.closingValue, closingType: l.closingType })),
                    cashAccounts: cashLedgers.map(l => ({ name: l.name, closingValue: l.closingValue, closingType: l.closingType }))
                  },
                  trialBalanceTotals: tb.totals,
                  auditFlags
                }, null, 2)
              }
            ]
          };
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
