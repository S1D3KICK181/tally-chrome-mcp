import { TallyClient } from "./tally-client.js";
import { TdlTemplates } from "./tdl-templates.js";
import { assertUnprotected, importResult, moneyUnits, normalizeDate } from "./safety.js";
import { performance } from "node:perf_hooks";

export interface LedgerReplacementBatch {
  fromLedger: string;
  toLedger: string;
  debitLedger: string;
  narrationContains: string;
  fromDate: string;
  toDate: string;
  expectedTotal: number;
  expectedBalances?: Record<string, number>;
  dryRun?: boolean;
  vouchers: Array<{ masterId: string; date: string; voucherNumber: string; expectedAlterId: string; amount: number }>;
}

export interface BankReclassificationItem {
  masterId: string;
  date: string;
  voucherNumber: string;
  expectedAlterId: string;
  amount: number;
  toLedger: string;
  side: "debit" | "credit";
  narrationAppend?: string;
}

export interface BankReclassificationBatch {
  fromLedger: string;
  counterpartyBankLedger: string;
  fromDate: string;
  toDate: string;
  expectedTotal: number;
  expectedBalances?: Record<string, number>;
  dryRun?: boolean;
  allowUserEdited?: boolean;
  vouchers: BankReclassificationItem[];
}

const scalar = (v: any): string => String(v && typeof v === "object" ? v["#text"] ?? "" : v ?? "");
const array = (v: any): any[] => Array.isArray(v) ? v : v ? [v] : [];
const escape = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const amount = (v: any) => moneyUnits(Number(scalar(v).replace(/,/g, "") || "0"));

function collectionXml(company: string, name: string, type: string, fetch: string, filter: string, from: string, to: string): string {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${name}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT><SVCURRENTCOMPANY>${escape(company)}</SVCURRENTCOMPANY><SVFROMDATE TYPE="Date">${from}</SVFROMDATE><SVTODATE TYPE="Date">${to}</SVTODATE></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="${name}"><TYPE>${type}</TYPE><FETCH>${fetch}</FETCH><FILTER>ScopedReplacementFilter</FILTER></COLLECTION><SYSTEM TYPE="Formulae" NAME="ScopedReplacementFilter">${escape(filter)}</SYSTEM></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

export async function replaceCreditLedgerBatch(client: TallyClient, company: string, input: LedgerReplacementBatch) {
  const startedAt = performance.now();
  const stageTimings = { preflightVouchers: 0, beforeBalances: 0, import: 0, verificationVouchers: 0, afterBalances: 0 };
  async function timed<T>(stage: keyof typeof stageTimings, work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try { return await work(); }
    finally { stageTimings[stage] += performance.now() - started; }
  }
  const timings = () => ({ ...stageTimings, total: performance.now() - startedAt });
  if (!company?.trim()) throw new Error("companyName is required for batch alteration");
  const from = normalizeDate(input.fromDate), to = normalizeDate(input.toDate);
  if (from > to || from.slice(0, 6) !== to.slice(0, 6)) throw new Error("Batch scope must stay within one calendar month");
  const names = [input.debitLedger, input.fromLedger, input.toLedger];
  if (names.some(n => !n?.trim()) || new Set(names.map(n => n.toLowerCase())).size !== 3 || !input.narrationContains?.trim()) throw new Error("Supply three distinct ledgers and a narration filter");
  if (!input.vouchers.length || input.vouchers.length > 100) throw new Error("Batch must contain 1–100 explicitly selected vouchers");
  const ids = input.vouchers.map(v => v.masterId);
  if (ids.some(id => !/^[1-9]\d*$/.test(id)) || new Set(ids).size !== ids.length) throw new Error("Master IDs must be unique positive digit strings");
  for (const v of input.vouchers) {
    const date = normalizeDate(v.date);
    if (date < from || date > to || !/^[1-9]\d*$/.test(v.expectedAlterId) || moneyUnits(v.amount) <= 0) throw new Error(`Invalid selection for ${v.masterId}`);
    assertUnprotected(v.voucherNumber, date);
  }
  const total = input.vouchers.reduce((n, v) => n + moneyUnits(v.amount), 0);
  if (total !== moneyUnits(input.expectedTotal)) throw new Error("Selected voucher amounts do not match expectedTotal");
  const voucherXml = collectionXml(company, "ScopedReplacementVouchers", "Voucher", "*, AllLedgerEntries.*, AllInventoryEntries.*", ids.map(id => `$MasterId = ${id}`).join(" OR "), from, to);
  async function readVouchers() {
    const { json } = await client.sendXml(voucherXml);
    const nodes = array(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER);
    if (nodes.length !== ids.length || new Set(nodes.map(n => scalar(n.MASTERID))).size !== ids.length || nodes.some(n => !ids.includes(scalar(n.MASTERID)))) throw new Error("Voucher export does not exactly match selected IDs");
    return new Map(nodes.map(n => [scalar(n.MASTERID), n]));
  }
  const fiscalYear = Number(from.slice(0, 4)) - (Number(from.slice(4, 6)) < 4 ? 1 : 0);
  const balanceXml = collectionXml(company, "ScopedReplacementBalances", "Ledger", "Name, ClosingBalance", names.map(n => `$Name = ${JSON.stringify(n)}`).join(" OR "), `${fiscalYear}0401`, to);
  async function readBalances() {
    const { json } = await client.sendXml(balanceXml);
    const nodes = array(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.LEDGER);
    const result: Record<string, number> = {};
    for (const name of names) {
      const matches = nodes.filter(n => scalar(n["@_NAME"]) === name);
      if (matches.length !== 1 || !("CLOSINGBALANCE" in matches[0])) throw new Error(`Unable to read balance of ${name}`);
      result[name] = amount(matches[0].CLOSINGBALANCE);
    }
    return result;
  }
  const originals = await timed("preflightVouchers", readVouchers);
  const prepared = input.vouchers.map(v => {
    const original = originals.get(v.masterId)!;
    const date = scalar(original.DATE), number = scalar(original.VOUCHERNUMBER);
    assertUnprotected(number, date);
    if (date !== normalizeDate(v.date) || number !== v.voucherNumber || scalar(original.ALTERID) !== v.expectedAlterId) throw new Error(`Voucher ${v.masterId} changed since inspection; re-read before altering`);
    if (scalar(original.VOUCHERTYPENAME) !== "Journal" || !scalar(original.NARRATION).toLowerCase().includes(input.narrationContains.toLowerCase())) throw new Error(`Voucher ${v.masterId} does not match Journal/narration scope`);
    if (scalar(original.ALTEREDBY) || scalar(original.ALTEREDON) || ["ISCANCELLED", "ISOPTIONAL", "ISDELETED", "ISINVOICE"].some(k => scalar(original[k]) === "Yes") || array(original["ALLINVENTORYENTRIES.LIST"]).length) throw new Error(`Voucher ${v.masterId} has protected edits or unsupported status/inventory`);
    const entries = array(original["ALLLEDGERENTRIES.LIST"]);
    const debit = entries.filter(e => scalar(e.LEDGERNAME) === input.debitLedger && amount(e.AMOUNT) < 0 && scalar(e.ISDEEMEDPOSITIVE) === "Yes");
    const credit = entries.filter(e => scalar(e.LEDGERNAME) === input.fromLedger && amount(e.AMOUNT) > 0 && scalar(e.ISDEEMEDPOSITIVE) === "No");
    if (entries.length !== 2 || debit.length !== 1 || credit.length !== 1 || amount(credit[0].AMOUNT) !== moneyUnits(v.amount) || amount(debit[0].AMOUNT) !== -moneyUnits(v.amount)) throw new Error(`Voucher ${v.masterId} is not the expected two-entry debit/credit pair`);
    for (const entry of entries) {
      if (scalar(entry.NARRATION) || Object.entries(entry).some(([key, value]) => key.endsWith(".LIST") && key !== "OLDAUDITENTRYIDS.LIST" && !!value)) throw new Error(`Voucher ${v.masterId} has allocations or entry narration requiring individual preservation`);
    }
    const changedEntries = entries.map(e => ({ ledgerName: scalar(e.LEDGERNAME) === input.fromLedger ? input.toLedger : input.debitLedger, amount: v.amount, isDeemedPositive: amount(e.AMOUNT) < 0 }));
    const xml = TdlTemplates.alterVoucherXml({ masterId: v.masterId, originalDate: date, date, voucherType: "Journal", voucherNumber: number, narration: scalar(original.NARRATION), partyLedgerName: scalar(original.PARTYLEDGERNAME), isInvoice: false, entries: changedEntries, companyName: company });
    return { selection: v, original, changedEntries, xml };
  });
  const before = await timed("beforeBalances", readBalances);
  if (input.expectedBalances && (Object.keys(input.expectedBalances).length !== 3 || names.some(n => !Object.hasOwn(input.expectedBalances!, n) || before[n] !== moneyUnits(input.expectedBalances![n])))) throw new Error("Ledger balances changed since the previous checkpoint; no vouchers altered");
  if (input.dryRun !== false) return { success: true, dryRun: true, count: prepared.length, total: total / 100, beforeSignedBalances: Object.fromEntries(names.map(n => [n, before[n] / 100])), timingsMs: timings() };

  // All selections have passed before the first write. Tally imports are not atomic.
  const messages = prepared.map(p => {
    const m = p.xml.match(/<REQUESTDATA>([\s\S]*?)<\/REQUESTDATA>/);
    if (!m) throw new Error("Unable to build alteration envelope");
    return m[1];
  }).join("");
  const xml = prepared[0].xml.replace(/<REQUESTDATA>[\s\S]*?<\/REQUESTDATA>/, () => `<REQUESTDATA>${messages}</REQUESTDATA>`);
  let importStatus: any;
  try {
    const { rawXml } = await timed("import", () => client.sendXml(xml));
    importStatus = importResult(rawXml, "ALTERED", prepared.length);
  } catch (error) {
    // Never retry an uncertain import. Read back every selected ID instead.
    importStatus = { success: false, error: error instanceof Error ? error.message : String(error) };
  }
  try {
    const afterVouchers = await timed("verificationVouchers", readVouchers);
    const results = prepared.map(p => {
      const v = afterVouchers.get(p.selection.masterId)!;
      const entries = array(v["ALLLEDGERENTRIES.LIST"]).map(e => ({ ledgerName: scalar(e.LEDGERNAME), amount: Math.abs(amount(e.AMOUNT)) / 100, isDeemedPositive: amount(e.AMOUNT) < 0 }));
      const identityMatches = ["GUID", "DATE", "VOUCHERNUMBER", "VOUCHERTYPENAME", "NARRATION", "PARTYLEDGERNAME", "ISINVOICE"].every(k => scalar(v[k]) === scalar(p.original[k]));
      const originalEntries = array(p.original["ALLLEDGERENTRIES.LIST"]).map(e => ({ ledgerName: scalar(e.LEDGERNAME), amount: Math.abs(amount(e.AMOUNT)) / 100, isDeemedPositive: amount(e.AMOUNT) < 0 }));
      const status = identityMatches && JSON.stringify(entries) === JSON.stringify(p.changedEntries) ? "verified" : identityMatches && JSON.stringify(entries) === JSON.stringify(originalEntries) && scalar(v.ALTERID) === p.selection.expectedAlterId ? "unchanged" : "unexpected";
      return { masterId: p.selection.masterId, voucherNumber: p.selection.voucherNumber, date: p.selection.date, amount: p.selection.amount, status, alterId: scalar(v.ALTERID) };
    });
    const verifiedTotal = results.filter(r => r.status === "verified").reduce((n, r) => n + moneyUnits(r.amount), 0);
    const after = await timed("afterBalances", readBalances);
    const expected = { ...before, [input.fromLedger]: before[input.fromLedger] - verifiedTotal, [input.toLedger]: before[input.toLedger] + verifiedTotal };
    const balanceMatches = names.every(n => after[n] === expected[n]);
    return { success: importStatus.success && results.every(r => r.status === "verified") && balanceMatches, retrySafe: false, countVerified: results.filter(r => r.status === "verified").length, verifiedTotal: verifiedTotal / 100, importStatus, results, balanceMatches, beforeSignedBalances: Object.fromEntries(names.map(n => [n, before[n] / 100])), afterSignedBalances: Object.fromEntries(names.map(n => [n, after[n] / 100])), timingsMs: timings() };
  } catch (error) {
    return { success: false, retrySafe: false, importStatus, verificationError: error instanceof Error ? error.message : String(error), inspectMasterIds: ids, timingsMs: timings() };
  }
}

function hasNonEmptySubList(value: any): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(item => hasNonEmptySubList(item));
  if (typeof value === "object") {
    return Object.entries(value).some(([k, v]) => !k.startsWith("@_") && hasNonEmptySubList(v));
  }
  return true;
}

function indianFyStartYear(yyyymmdd: string): number {
  return Number(yyyymmdd.slice(0, 4)) - (Number(yyyymmdd.slice(4, 6)) < 4 ? 1 : 0);
}

export async function reclassifyBankSuspenseBatch(client: TallyClient, company: string, input: BankReclassificationBatch) {
  const startedAt = performance.now();
  const stageTimings = { preflightVouchers: 0, beforeBalances: 0, import: 0, verificationVouchers: 0, afterBalances: 0 };
  async function timed<T>(stage: keyof typeof stageTimings, work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try { return await work(); }
    finally { stageTimings[stage] += performance.now() - started; }
  }
  const timings = () => ({ ...stageTimings, total: performance.now() - startedAt });

  if (!company?.trim()) throw new Error("companyName is required for batch reclassification");
  const from = normalizeDate(input.fromDate), to = normalizeDate(input.toDate);
  if (from > to || indianFyStartYear(from) !== indianFyStartYear(to)) {
    throw new Error("Batch scope must stay within one Indian financial year (Apr–Mar)");
  }
  if (!input.fromLedger?.trim() || !input.counterpartyBankLedger?.trim()) {
    throw new Error("fromLedger and counterpartyBankLedger are required");
  }
  if (input.fromLedger.trim().toLowerCase() === input.counterpartyBankLedger.trim().toLowerCase()) {
    throw new Error("fromLedger and counterpartyBankLedger must be distinct");
  }
  if (!Array.isArray(input.vouchers) || !input.vouchers.length || input.vouchers.length > 100) {
    throw new Error("Batch must contain 1–100 explicitly selected vouchers");
  }

  const ids = input.vouchers.map(v => v.masterId);
  if (ids.some(id => !/^[1-9]\d*$/.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error("Master IDs must be unique positive digit strings");
  }

  const distinctToLedgers: string[] = [];
  const seenToLower = new Set<string>();
  const fromLower = input.fromLedger.trim().toLowerCase();
  const bankLower = input.counterpartyBankLedger.trim().toLowerCase();

    const canonicalToLedger = new Map<string, string>();
    for (const v of input.vouchers) {
    const date = normalizeDate(v.date);
    if (date < from || date > to || !/^[1-9]\d*$/.test(v.expectedAlterId) || moneyUnits(v.amount) <= 0) {
      throw new Error(`Invalid selection for ${v.masterId}`);
    }
    if (v.side !== "debit" && v.side !== "credit") {
      throw new Error(`Invalid side '${v.side}' for ${v.masterId}; expected 'debit' or 'credit'`);
    }
    const trimmedTo = v.toLedger?.trim();
    if (!trimmedTo) throw new Error(`toLedger is required for ${v.masterId}`);
    const toLower = trimmedTo.toLowerCase();
    if (toLower === fromLower || toLower === bankLower) {
      throw new Error(`toLedger '${trimmedTo}' for ${v.masterId} must be distinct from fromLedger and counterpartyBankLedger`);
    }
    if (!seenToLower.has(toLower)) {
      seenToLower.add(toLower);
      canonicalToLedger.set(toLower, trimmedTo);
      distinctToLedgers.push(trimmedTo);
    }
    assertUnprotected(v.voucherNumber, date);
  }

  const total = input.vouchers.reduce((n, v) => n + moneyUnits(v.amount), 0);
  if (total !== moneyUnits(input.expectedTotal)) {
    throw new Error("Selected voucher amounts do not match expectedTotal");
  }

  const allLedgers = [input.fromLedger, input.counterpartyBankLedger, ...distinctToLedgers];
  const voucherXml = collectionXml(
    company,
    "ScopedReplacementVouchers",
    "Voucher",
    "*, AllLedgerEntries.*, AllInventoryEntries.*",
    ids.map(id => `$MasterId = ${id}`).join(" OR "),
    from,
    to
  );

  async function readVouchers() {
    const { json } = await client.sendXml(voucherXml);
    const nodes = array(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER);
    if (nodes.length !== ids.length || new Set(nodes.map(n => scalar(n.MASTERID))).size !== ids.length || nodes.some(n => !ids.includes(scalar(n.MASTERID)))) {
      throw new Error("Voucher export does not exactly match selected IDs");
    }
    return new Map(nodes.map(n => [scalar(n.MASTERID), n]));
  }

  const fiscalYear = indianFyStartYear(from);
  const balanceXml = collectionXml(
    company,
    "ScopedReplacementBalances",
    "Ledger",
    "Name, ClosingBalance",
    allLedgers.map(n => `$Name = ${JSON.stringify(n)}`).join(" OR "),
    `${fiscalYear}0401`,
    to
  );

  async function readBalances() {
    const { json } = await client.sendXml(balanceXml);
    const nodes = array(json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.LEDGER);
    const result: Record<string, number> = {};
    for (const name of allLedgers) {
      const matches = nodes.filter(n => scalar(n["@_NAME"]) === name || scalar(n.NAME) === name);
      if (matches.length !== 1 || !("CLOSINGBALANCE" in matches[0])) {
        throw new Error(`Unable to read balance of ${name}`);
      }
      result[name] = amount(matches[0].CLOSINGBALANCE);
    }
    return result;
  }

  const originals = await timed("preflightVouchers", readVouchers);
  const complianceWarnings: string[] = [];

  const prepared = input.vouchers.map(v => {
    const original = originals.get(v.masterId)!;
    const date = scalar(original.DATE), number = scalar(original.VOUCHERNUMBER);
    assertUnprotected(number, date);
    if (date !== normalizeDate(v.date) || number !== v.voucherNumber || scalar(original.ALTERID) !== v.expectedAlterId) {
      throw new Error(`Voucher ${v.masterId} changed since inspection; re-read before altering`);
    }
    if (!input.allowUserEdited && (scalar(original.ALTEREDBY) || scalar(original.ALTEREDON))) {
      throw new Error(`Voucher ${v.masterId} has manual user edits (ALTEREDBY/ALTEREDON)`);
    }
    if (["ISCANCELLED", "ISOPTIONAL", "ISDELETED", "ISINVOICE"].some(k => scalar(original[k]) === "Yes") || array(original["ALLINVENTORYENTRIES.LIST"]).length) {
      throw new Error(`Voucher ${v.masterId} has unsupported status or inventory entries`);
    }

    const entries = array(original["ALLLEDGERENTRIES.LIST"]);
    if (entries.length < 2) {
      throw new Error(`Voucher ${v.masterId} must have at least two ledger entries`);
    }

    const expectedFromDeemedPositive = v.side === "debit";
    const fromMatches = entries.filter(e =>
      scalar(e.LEDGERNAME) === input.fromLedger &&
      (expectedFromDeemedPositive ? amount(e.AMOUNT) < 0 && scalar(e.ISDEEMEDPOSITIVE) === "Yes" : amount(e.AMOUNT) > 0 && scalar(e.ISDEEMEDPOSITIVE) === "No")
    );
    if (fromMatches.length !== 1 || Math.abs(amount(fromMatches[0].AMOUNT)) !== moneyUnits(v.amount)) {
      throw new Error(`Voucher ${v.masterId} does not have an unambiguous ${v.side} '${input.fromLedger}' entry of ${v.amount}`);
    }

    const expectedBankDeemedPositive = !expectedFromDeemedPositive;
    const bankMatches = entries.filter(e =>
      scalar(e.LEDGERNAME) === input.counterpartyBankLedger &&
      (expectedBankDeemedPositive ? amount(e.AMOUNT) < 0 && scalar(e.ISDEEMEDPOSITIVE) === "Yes" : amount(e.AMOUNT) > 0 && scalar(e.ISDEEMEDPOSITIVE) === "No")
    );
    if (bankMatches.length === 0 || (entries.length === 2 && (bankMatches.length !== 1 || Math.abs(amount(bankMatches[0].AMOUNT)) !== moneyUnits(v.amount)))) {
      throw new Error(`Voucher ${v.masterId} does not match expected counterparty bank '${input.counterpartyBankLedger}'`);
    }

    for (const entry of entries) {
      if (scalar(entry.NARRATION)) {
        throw new Error(`Voucher ${v.masterId} has entry-level narration requiring individual preservation`);
      }
      const unsupported = Object.entries(entry).some(
        ([key, value]) =>
          key.endsWith(".LIST") &&
          key !== "OLDAUDITENTRYIDS.LIST" &&
          key !== "BANKALLOCATIONS.LIST" &&
          key !== "BILLALLOCATIONS.LIST" &&
          hasNonEmptySubList(value)
      );
      if (unsupported) {
        throw new Error(`Voucher ${v.masterId} has unsupported sub-allocations requiring individual alteration`);
      }
    }

    // Section 40A(3) / 269ST compliance checks
    const trimmedTo = v.toLedger.trim();
    const toLower = trimmedTo.toLowerCase();
    if (toLower === "cash" && v.side === "credit" && moneyUnits(v.amount) > 1_000_000) {
      throw new Error(`Voucher ${v.masterId}: reclassifying ₹${v.amount} to Cash credit violates Section 40A(3) ₹10,000 limit`);
    }
    if (toLower === "cash" && v.side === "debit" && moneyUnits(v.amount) >= 20_000_000) {
      throw new Error(`Voucher ${v.masterId}: reclassifying ₹${v.amount} to Cash debit triggers Section 269ST ₹2,00,000 limit`);
    }
    if (moneyUnits(v.amount) > 1_000_000 && v.side === "debit" && bankLower === "cash") {
      throw new Error(`Voucher ${v.masterId}: Cash payment of ₹${v.amount} exceeds Section 40A(3) ₹10,000 limit`);
    }
    if (moneyUnits(v.amount) > 1_000_000 && v.side === "debit" && toLower === "cash") {
      complianceWarnings.push(`Voucher ${v.masterId} (${v.voucherNumber}): ATM/Cash withdrawal of ₹${v.amount} — verify cash book utilization under Sec 40A(3)`);
    }

    const origNarration = scalar(original.NARRATION);
    const appendText = v.narrationAppend?.trim();
    const expectedNarration = appendText
      ? (origNarration ? `${origNarration} | ${appendText}` : appendText)
      : origNarration;

    let bankLineHasAllocations = false;
    const changedEntries = entries.map(e => {
      const isTargetLine = e === fromMatches[0];
      const entryAmtUnits = Math.abs(amount(e.AMOUNT));
      const isDeemedPos = amount(e.AMOUNT) < 0;
      const subLists: string[] = [];
      if (hasNonEmptySubList(e["BANKALLOCATIONS.LIST"])) {
        if (!isTargetLine && scalar(e.LEDGERNAME) === input.counterpartyBankLedger) {
          bankLineHasAllocations = true;
        }
        subLists.push(client.jsonToXml({ "BANKALLOCATIONS.LIST": e["BANKALLOCATIONS.LIST"] }).trim());
      }
      if (hasNonEmptySubList(e["BILLALLOCATIONS.LIST"])) {
        subLists.push(client.jsonToXml({ "BILLALLOCATIONS.LIST": e["BILLALLOCATIONS.LIST"] }).trim());
      }
      return {
        ledgerName: isTargetLine ? trimmedTo : scalar(e.LEDGERNAME),
        amount: entryAmtUnits / 100,
        isDeemedPositive: isDeemedPos,
        preservedSubListsXml: subLists.length > 0 ? subLists.join("\n") : undefined
      };
    });

    const voucherType = scalar(original.VOUCHERTYPENAME);
    const origParty = scalar(original.PARTYLEDGERNAME);
    const nextParty = origParty && origParty.toLowerCase() === input.fromLedger.trim().toLowerCase()
      ? trimmedTo
      : origParty || undefined;
    const xml = TdlTemplates.alterVoucherXml({
      masterId: v.masterId,
      originalDate: date,
      date,
      voucherType,
      voucherNumber: number,
      narration: expectedNarration,
      partyLedgerName: nextParty,
      isInvoice: false,
      entries: changedEntries,
      companyName: company
    });

    const comparableChangedEntries = changedEntries.map(({ ledgerName, amount: amt, isDeemedPositive }) => ({
      ledgerName,
      amount: amt,
      isDeemedPositive
    }));

    return {
      selection: v,
      original,
      changedEntries: comparableChangedEntries,
      expectedNarration,
      bankLineHasAllocations,
      xml
    };
  });

  const before = await timed("beforeBalances", readBalances);
  if (input.expectedBalances) {
    if (allLedgers.some(n => !Object.hasOwn(input.expectedBalances!, n) || before[n] !== moneyUnits(input.expectedBalances![n]))) {
      throw new Error("Ledger balances changed since the previous checkpoint; no vouchers altered");
    }
  }

  if (input.dryRun !== false) {
    return {
      success: true,
      dryRun: true,
      count: prepared.length,
      total: total / 100,
      fromLedger: input.fromLedger,
      counterpartyBankLedger: input.counterpartyBankLedger,
      toLedgers: distinctToLedgers,
      complianceWarnings,
      beforeSignedBalances: Object.fromEntries(allLedgers.map(n => [n, before[n] / 100])),
      timingsMs: timings()
    };
  }

  const messages = prepared.map(p => {
    const m = p.xml.match(/<REQUESTDATA>([\s\S]*?)<\/REQUESTDATA>/);
    if (!m) throw new Error("Unable to build alteration envelope");
    return m[1];
  }).join("");
  const xml = prepared[0].xml.replace(/<REQUESTDATA>[\s\S]*?<\/REQUESTDATA>/, () => `<REQUESTDATA>${messages}</REQUESTDATA>`);

  let importStatus: any;
  try {
    const { rawXml } = await timed("import", () => client.sendXml(xml));
    importStatus = importResult(rawXml, "ALTERED", prepared.length);
  } catch (error) {
    // Never retry an uncertain import. Read back every selected ID instead.
    importStatus = { success: false, error: error instanceof Error ? error.message : String(error) };
  }

  try {
    const afterVouchers = await timed("verificationVouchers", readVouchers);
    const results = prepared.map(p => {
      const v = afterVouchers.get(p.selection.masterId)!;
      const rawEntries = array(v["ALLLEDGERENTRIES.LIST"]);
      const entries = rawEntries.map(e => ({
        ledgerName: scalar(e.LEDGERNAME),
        amount: Math.abs(amount(e.AMOUNT)) / 100,
        isDeemedPositive: amount(e.AMOUNT) < 0
      }));
      const origParty = scalar(p.original.PARTYLEDGERNAME);
      const actualParty = scalar(v.PARTYLEDGERNAME);
      const baseIdentityMatches = ["GUID", "DATE", "VOUCHERNUMBER", "VOUCHERTYPENAME", "ISINVOICE"].every(
        k => scalar(v[k]) === scalar(p.original[k])
      );
      const partyMatchesForVerified = origParty.toLowerCase() === input.fromLedger.trim().toLowerCase()
        ? (actualParty === p.selection.toLedger.trim() || actualParty === input.counterpartyBankLedger)
        : actualParty === origParty;
      const identityMatches = baseIdentityMatches && partyMatchesForVerified;
      const unchangedIdentity = baseIdentityMatches && actualParty === origParty;
      const narrationMatches = scalar(v.NARRATION) === p.expectedNarration;
      const bankAllocOk = !p.bankLineHasAllocations || rawEntries.some(
        e => scalar(e.LEDGERNAME) === input.counterpartyBankLedger && hasNonEmptySubList(e["BANKALLOCATIONS.LIST"])
      );
      const originalEntries = array(p.original["ALLLEDGERENTRIES.LIST"]).map(e => ({
        ledgerName: scalar(e.LEDGERNAME),
        amount: Math.abs(amount(e.AMOUNT)) / 100,
        isDeemedPositive: amount(e.AMOUNT) < 0
      }));

      const afterAlterId = scalar(v.ALTERID);
      const alterIdIncremented = /^\d+$/.test(afterAlterId) && /^\d+$/.test(p.selection.expectedAlterId)
        ? Number(afterAlterId) > Number(p.selection.expectedAlterId)
        : afterAlterId !== p.selection.expectedAlterId;

      const status = identityMatches && narrationMatches && bankAllocOk && alterIdIncremented && JSON.stringify(entries) === JSON.stringify(p.changedEntries)
        ? "verified"
        : unchangedIdentity && scalar(v.NARRATION) === scalar(p.original.NARRATION) && JSON.stringify(entries) === JSON.stringify(originalEntries) && afterAlterId === p.selection.expectedAlterId
          ? "unchanged"
          : "unexpected";

      return {
        masterId: p.selection.masterId,
        voucherNumber: p.selection.voucherNumber,
        date: p.selection.date,
        side: p.selection.side,
        toLedger: p.selection.toLedger.trim(),
        amount: p.selection.amount,
        status,
        alterId: afterAlterId
      };
    });

    const verifiedRows = results.filter(r => r.status === "verified");
    let verifiedDebitUnits = 0;
    let verifiedCreditUnits = 0;
    const toLedgerShifts: Record<string, number> = Object.fromEntries(distinctToLedgers.map(n => [n, 0]));

    for (const r of verifiedRows) {
      const units = moneyUnits(r.amount);
      const canonical = canonicalToLedger.get(r.toLedger.trim().toLowerCase())!;
      if (r.side === "debit") {
        verifiedDebitUnits += units;
        toLedgerShifts[canonical] -= units;
      } else {
        verifiedCreditUnits += units;
        toLedgerShifts[canonical] += units;
      }
    }

    const expected: Record<string, number> = {
      ...before,
      [input.fromLedger]: before[input.fromLedger] + (verifiedDebitUnits - verifiedCreditUnits),
      [input.counterpartyBankLedger]: before[input.counterpartyBankLedger]
    };
    for (const n of distinctToLedgers) {
      expected[n] = before[n] + toLedgerShifts[n];
    }

    const after = await timed("afterBalances", readBalances);
    const balanceMatches = allLedgers.every(n => after[n] === expected[n]);
    const verifiedTotal = verifiedRows.reduce((n, r) => n + moneyUnits(r.amount), 0);

    return {
      success: importStatus.success && results.every(r => r.status === "verified") && balanceMatches,
      retrySafe: false,
      countVerified: verifiedRows.length,
      verifiedTotal: verifiedTotal / 100,
      importStatus,
      results,
      balanceMatches,
      complianceWarnings,
      beforeSignedBalances: Object.fromEntries(allLedgers.map(n => [n, before[n] / 100])),
      afterSignedBalances: Object.fromEntries(allLedgers.map(n => [n, after[n] / 100])),
      expectedSignedBalances: Object.fromEntries(allLedgers.map(n => [n, expected[n] / 100])),
      timingsMs: timings()
    };
  } catch (error) {
    return {
      success: false,
      retrySafe: false,
      importStatus,
      verificationError: error instanceof Error ? error.message : String(error),
      inspectMasterIds: ids,
      timingsMs: timings()
    };
  }
}
