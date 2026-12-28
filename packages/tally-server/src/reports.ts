import { TallyClient } from "./tally-client.js";
import { TdlTemplates, asArray, normalizeGroupsResponse, normalizeLedgersResponse, normalizeVoucherSummaryResponse, scalarText, type NormalizedGroup } from "./tdl-templates.js";
import { normalizeDate, parseTallyMoney, readBalance, readTag, readTagAll } from "./safety.js";

/**
 * Parsers and queries behind the read-only report tools.
 *
 * A layout that is not recognised is an error. Returning zeros for it would look
 * like a genuine, empty report. Amounts are added up in paise.
 */

export interface Period {
  fromDate?: string;
  toDate?: string;
}

const paise = (value: unknown): number => {
  const text = scalarText(value);
  return text === "" ? 0 : Math.round(parseTallyMoney(text) * 100);
};
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isPrimary = (parent: string) => /^(?:&#4;|\u0004)?\s*primary$/i.test(parent.trim()) || parent.trim() === "";
const reportRoot = (json: any) => json?.ENVELOPE?.BODY?.DATA ?? json?.ENVELOPE ?? {};
const accountName = (node: any) => scalarText(node?.DSPACCNAME?.DSPDISPNAME ?? node?.DSPDISPNAME ?? node?.NAME ?? node);

function asDate(text: string): string {
  try { return normalizeDate(text); } catch { return text; }
}

function assertPeriod({ fromDate, toDate }: Period): Period {
  const from = fromDate ? normalizeDate(fromDate) : undefined;
  const to = toDate ? normalizeDate(toDate) : undefined;
  if (from && to && from > to) throw new Error("fromDate must not be after toDate");
  return { fromDate: from, toDate: to };
}

function columns(rawXml: string, idTag: string, tags: string[]): Record<string, string[]> {
  const ids = readTagAll(rawXml, idTag);
  const result: Record<string, string[]> = { [idTag]: ids };
  for (const tag of tags) {
    result[tag] = readTagAll(rawXml, tag);
    if (result[tag].length !== ids.length) throw new Error(`Tally returned ${result[tag].length} ${tag} values for ${ids.length} rows; refusing to guess which row each belongs to`);
  }
  return result;
}

export function page<T>(items: T[], limit: number, offset = 0) {
  const slice = items.slice(offset, offset + limit);
  const next = offset + slice.length;
  return { total: items.length, count: slice.length, truncated: next < items.length, ...(next < items.length ? { nextOffset: next } : {}), slice };
}

// ---------------------------------------------------------------- Vouchers

export interface VoucherSearch extends Period {
  ledgerName?: string;
  voucherType?: string;
  narrationContains?: string;
  stockItemName?: string;
  companyName?: string;
}

export async function findVouchers(client: TallyClient, search: VoucherSearch) {
  const { fromDate, toDate } = assertPeriod(search);
  const { ledgerName, voucherType, narrationContains, stockItemName, companyName } = search;
  if (stockItemName && ledgerName) throw new Error("Search by stockItemName or ledgerName, not both");
  const { rawXml } = await client.sendXml(stockItemName
    ? TdlTemplates.findVouchersByStockItemXml(stockItemName, fromDate, toDate, companyName)
    : TdlTemplates.findVouchersXml({ ledgerName, voucherType, fromDate, toDate, narrationContains, companyName }));
  const c = columns(rawXml, "FMID", ["FDATE", "FVTYPE", "FVNO", "FAMT"]);
  // Absent in some layouts; used only when there is one value per voucher.
  const optional = (tag: string) => {
    const values = readTagAll(rawXml, tag);
    return values.length === c.FMID.length ? values : undefined;
  };
  const narrations = optional("FNARR"), alterIds = optional("FALTERID"), parties = optional("FPARTY");
  if (!narrations && readTagAll(rawXml, "FNARR").length) throw new Error("Tally returned an incomplete narration column; refusing to guess which voucher each belongs to");
  return c.FMID.map((masterId, i) => ({
    masterId,
    date: asDate(c.FDATE[i]),
    voucherType: c.FVTYPE[i],
    voucherNumber: c.FVNO[i],
    amount: Math.abs(paise(c.FAMT[i])) / 100,
    ...(parties?.[i] ? { partyLedgerName: parties[i] } : {}),
    narration: narrations?.[i] ?? "",
    ...(alterIds?.[i] ? { alterId: alterIds[i] } : {})
  })).filter(voucher =>
    // Tally ignores the period for some query types, so it is enforced here as well.
    (!/^\d{8}$/.test(voucher.date) || ((!fromDate || voucher.date >= fromDate) && (!toDate || voucher.date <= toDate))) &&
    (!stockItemName || ((!voucherType || sameName(voucher.voucherType, voucherType)) && (!narrationContains || voucher.narration.toLowerCase().includes(narrationContains.toLowerCase())))));
}

/** Calendar months from one YYYYMMDD date to another, the last one ending on the end date. */
function months(fromDate: string, toDate: string): Array<{ start: string; end: string }> {
  const result: Array<{ start: string; end: string }> = [];
  for (let year = Number(fromDate.slice(0, 4)), month = Number(fromDate.slice(4, 6)); ; month === 12 ? (year++, month = 1) : month++) {
    const prefix = `${year}${String(month).padStart(2, "0")}`;
    const last = `${prefix}${new Date(year, month, 0).getDate()}`;
    result.push({ start: `${prefix}01`, end: last < toDate ? last : toDate });
    if (last >= toDate) return result;
  }
}

export async function ledgerStatement(client: TallyClient, ledgerName: string, period: Period, companyName?: string) {
  const { fromDate, toDate } = assertPeriod(period);
  if (!fromDate || !toDate) throw new Error("fromDate and toDate are both required for a ledger statement");
  const entries: Array<{ date: string; particulars: string; voucherType: string; debit: number; credit: number }> = [];
  // Tally's Ledger Vouchers report returns only the last month of a longer period, so each month is read separately.
  for (const { start, end } of months(fromDate, toDate)) {
    const { rawXml } = await client.sendXml(TdlTemplates.getLedgerVouchersXml(ledgerName, start, end, companyName));
    const c = columns(rawXml, "DSPVCHDATE", ["DSPVCHLEDACCOUNT", "DSPVCHTYPE", "DSPVCHDRAMT", "DSPVCHCRAMT"]);
    if (!c.DSPVCHDATE.length && !/<ENVELOPE\s*(?:\/>|>\s*<\/ENVELOPE>)/i.test(rawXml)) throw new Error("Unrecognised Ledger Vouchers layout from Tally");
    c.DSPVCHDATE.forEach((text, i) => {
      const date = asDate(text);
      if (!/^\d{8}$/.test(date) || date > end) throw new Error(`Tally returned an entry dated ${text} for ${start} to ${end}; the statement would be unreliable`);
      // For a month without entries, Tally repeats an earlier month.
      if (date < start || date < fromDate) return;
      entries.push({
        date,
        particulars: c.DSPVCHLEDACCOUNT[i],
        voucherType: c.DSPVCHTYPE[i],
        debit: Math.abs(paise(c.DSPVCHDRAMT[i])) / 100,
        credit: Math.abs(paise(c.DSPVCHCRAMT[i])) / 100
      });
    });
  }
  return {
    entries,
    totalDebit: sum(entries.map(entry => Math.round(entry.debit * 100))) / 100,
    totalCredit: sum(entries.map(entry => Math.round(entry.credit * 100))) / 100
  };
}

// ----------------------------------------------------------- Trial Balance

export interface TrialBalanceRow {
  name: string;
  openingDr: number;
  openingCr: number;
  debit: number;
  credit: number;
  closingDr: number;
  closingCr: number;
}
type TrialBalanceAmounts = Omit<TrialBalanceRow, "name">;
const AMOUNT_KEYS = ["openingDr", "openingCr", "debit", "credit", "closingDr", "closingCr"] as const;

function leaves(node: any, path: string[] = []): Array<{ path: string[]; text: string }> {
  if (node === null || typeof node !== "object") {
    const text = scalarText(node);
    return text ? [{ path, text }] : [];
  }
  if (Array.isArray(node)) return node.flatMap(item => leaves(item, path));
  return Object.entries(node).flatMap(([key, value]) => key.startsWith("@_") ? [] : leaves(value, key === "#text" ? path : [...path, key]));
}

/**
 * Column tags differ between Tally releases and options (DSPCLDRAMT/DSPCLDRAMTA,
 * DSPCLDR/DSPDRAMTA, DSPCLAMTA...). They all name the column (OP, CL or neither)
 * and the side (DR, CR or a signed amount), so they are read by that pattern.
 */
function trialBalanceAmounts(info: any): TrialBalanceAmounts {
  const result = { openingDr: 0, openingCr: 0, debit: 0, credit: 0, closingDr: 0, closingCr: 0 };
  const cells = leaves(info);
  const hasOther = Object.keys(info ?? {}).some(key => /^DSP(OP|CL|TR)/.test(key));
  for (const { path, text } of cells) {
    if (!path.some(tag => /^DSP/.test(tag))) continue;
    const value = paise(text) / 100;
    const column = path.some(tag => /^DSPOP/.test(tag)) ? "opening" : path.some(tag => /^DSPCL/.test(tag)) || !hasOther ? "closing" : "movement";
    const side = [...path].reverse().map(tag => /^DSP(?:OP|CL|TR)?(DR|CR)/.exec(tag)?.[1]).find(Boolean) ?? (value < 0 ? "DR" : "CR");
    const key = column === "movement" ? (side === "DR" ? "debit" : "credit") : `${column}${side === "DR" ? "Dr" : "Cr"}` as const;
    result[key] = Math.abs(value);
  }
  return result;
}

export function parseTrialBalanceReport(json: any, groups: NormalizedGroup[] = []) {
  const root = reportRoot(json);
  const names = asArray<any>(root.DSPACCNAME), infos = asArray<any>(root.DSPACCINFO);
  if (names.length !== infos.length) throw new Error(`Unrecognised Trial Balance layout: ${names.length} names for ${infos.length} amounts`);
  const rows: TrialBalanceRow[] = names.map((name, i) => ({ name: accountName(name), ...trialBalanceAmounts(infos[i]) })).filter(row => row.name);
  if (rows.length && !rows.some(row => AMOUNT_KEYS.some(key => row[key] !== 0))) throw new Error("Unrecognised Trial Balance layout: no amounts could be read");

  // An exploded report lists a group and then what is inside it. Only top-level rows may be added up.
  const primary = groups.filter(group => isPrimary(group.parent));
  const topLevel = rows.filter(row => primary.some(group => sameName(group.name, row.name)) || /^(profit & loss a\/c|difference in opening)/i.test(row.name));
  const grandTotal = rows.find(row => /^(grand\s*total|total)$/i.test(row.name));
  const counted = grandTotal ? [grandTotal] : primary.length ? topLevel : rows;
  const totals = Object.fromEntries(AMOUNT_KEYS.map(key => [key, sum(counted.map(row => Math.round(row[key] * 100))) / 100])) as unknown as TrialBalanceAmounts;
  const difference = rows.find(row => /difference in opening/i.test(row.name));
  return { rows, totals, differenceInOpeningBalances: difference ? Math.round((difference.closingCr - difference.closingDr) * 100) / 100 : 0 };
}

export async function trialBalance(client: TallyClient, options: Period & { explode?: boolean; includeOpening?: boolean; includeTransactions?: boolean }, companyName?: string, knownGroups?: NormalizedGroup[]) {
  const { json } = await client.sendXml(TdlTemplates.getTrialBalanceXml({ ...options, ...assertPeriod(options) }, companyName));
  const groups = knownGroups ?? await loadGroups(client, companyName);
  return { ...parseTrialBalanceReport(json, groups), groups };
}

// --------------------------------------------- Balance Sheet, Profit & Loss

export interface StatementGroup {
  name: string;
  amount: number;
  items: Array<{ name: string; amount: number }>;
  itemsOmitted?: number;
  /** False when the listed items do not add up to the group: use the group amount. */
  itemsReconcile?: boolean;
}
interface RawGroup { name: string; units: number; items: Array<{ name: string; units: number }> }

/** Tag order survives only in the raw XML: the parsed JSON collects equal tags into separate lists. */
function tagOrder(rawXml: string, tags: string[]): string[] {
  return [...rawXml.matchAll(new RegExp(`<(${tags.join("|")})\\b[^>]*?(?:/>|>[\\s\\S]*?</\\1>)`, "g"))].map(match => match[1]);
}

function readStatement(json: any, rawXml: string, isKnownGroup: RegExp): RawGroup[] {
  const root = reportRoot(json);
  const nameTags = ["DSPACCNAME", "PLNAME", "BSNAME"], amountTags = ["PLAMT", "BSAMT"];
  const lists = Object.fromEntries([...nameTags, ...amountTags].map(tag => [tag, asArray<any>(root[tag])]));
  const position: Record<string, number> = {};
  const next = (tag: string) => lists[tag][position[tag] = (position[tag] ?? -1) + 1];
  const separateHeads = lists.DSPACCNAME.length > 0;
  const groups: RawGroup[] = [];
  let pending: { tag: string; name: string } | undefined;
  for (const tag of tagOrder(rawXml, [...nameTags, ...amountTags])) {
    if (nameTags.includes(tag)) {
      if (pending) throw new Error(`Unrecognised statement layout from Tally: '${pending.name}' has no amount`);
      pending = { tag, name: accountName(next(tag)) };
      continue;
    }
    const cell = next(tag);
    if (!pending) throw new Error("Unrecognised statement layout from Tally: an amount has no account name");
    const { name, tag: nameTag } = pending;
    pending = undefined;
    if (!name) continue;
    const main = paise(cell?.PLMAINAMT ?? cell?.BSMAINAMT), sub = paise(cell?.PLSUBAMT ?? cell?.BSSUBAMT);
    const current = groups.at(-1);
    const isHead = separateHeads ? nameTag === "DSPACCNAME" : main !== 0 || !current || (sub === 0 && isKnownGroup.test(name) && !sameName(current.name, name));
    if (isHead) groups.push({ name, units: main || sub, items: [] });
    else current ? current.items.push({ name, units: sub || main }) : groups.push({ name, units: sub || main, items: [] });
  }
  if (pending) throw new Error(`Unrecognised statement layout from Tally: '${pending.name}' has no amount`);
  return groups;
}

function presentGroup(group: RawGroup, sign: 1 | -1, itemsPerGroup: number): StatementGroup {
  const nonZero = group.items.filter(item => item.units !== 0).sort((a, b) => Math.abs(b.units) - Math.abs(a.units));
  const shown = nonZero.slice(0, itemsPerGroup);
  return {
    name: group.name,
    amount: group.units * sign / 100,
    items: shown.map(item => ({ name: item.name, amount: item.units * sign / 100 })),
    ...(nonZero.length > shown.length ? { itemsOmitted: nonZero.length - shown.length } : {}),
    ...(nonZero.length && sum(nonZero.map(item => item.units)) !== group.units ? { itemsReconcile: false } : {})
  };
}

const ASSET_GROUP = /^(fixed assets|investments|current assets|misc\.? expenses)/i;
const LIABILITY_GROUP = /^(capital account|loans \(liability\)|current liabilities|branch|suspense a\/c|profit & loss a\/c|difference in opening)/i;

/** Amounts are positive on a group's own side; a negative amount is a contra balance. */
export function parseBalanceSheetReport(json: any, rawXml: string, itemsPerGroup = 50) {
  const groups = readStatement(json, rawXml, new RegExp(`${ASSET_GROUP.source}|${LIABILITY_GROUP.source}`, "i"));
  const isAsset = (group: RawGroup) => ASSET_GROUP.test(group.name) || (!LIABILITY_GROUP.test(group.name) && group.units < 0);
  const assets = groups.filter(isAsset), liabilities = groups.filter(group => !isAsset(group));
  const totalAssets = -sum(assets.map(group => group.units)), totalLiabilities = sum(liabilities.map(group => group.units));
  return {
    liabilities: liabilities.map(group => presentGroup(group, 1, itemsPerGroup)),
    assets: assets.map(group => presentGroup(group, -1, itemsPerGroup)),
    totalLiabilities: totalLiabilities / 100,
    totalAssets: totalAssets / 100,
    isBalanced: totalAssets === totalLiabilities,
    differenceInOpeningBalances: (groups.find(group => /difference in opening/i.test(group.name))?.units ?? 0) / 100
  };
}

const INCOME_GROUP = /\bsales\b|\bincomes?\b|closing stock/i;
const EXPENSE_GROUP = /\bexpenses?\b|\bpurchases?\b|opening stock/i;

/** Amounts are positive on a group's own side; a negative amount reduces it, such as a sales return. */
export function parseProfitAndLossReport(json: any, rawXml: string, itemsPerGroup = 50) {
  const clean = (name: string) => name.replace(/^(add|less)\s*:\s*/i, "").replace(/\s*:\s*$/, "").trim();
  const all = readStatement(json, rawXml, new RegExp(`^(sales accounts|purchase accounts|(in)?direct (incomes|expenses)|opening stock|closing stock|gross (profit|loss)|nett?\\s*(profit|loss))`, "i"))
    .map(group => ({ ...group, name: clean(group.name) }));
  const stated = all.find(group => /^nett?\s*(profit|loss)/i.test(group.name));
  // "Cost of Sales" and gross profit repeat amounts that are listed separately.
  const groups = all.filter(group => !/^(cost of sales|gross\s|nett?\s|total)/i.test(group.name));
  const isIncome = (group: RawGroup) => INCOME_GROUP.test(group.name) || (!EXPENSE_GROUP.test(group.name) && group.units > 0);
  const income = groups.filter(isIncome), expenses = groups.filter(group => !isIncome(group));
  const totalIncome = sum(income.map(group => group.units)), totalExpenses = -sum(expenses.map(group => group.units));
  const net = totalIncome - totalExpenses;
  const statedNet = stated && Math.abs(stated.units) * (/loss/i.test(stated.name) ? -1 : 1);
  return {
    income: income.map(group => presentGroup(group, 1, itemsPerGroup)),
    expenses: expenses.map(group => presentGroup(group, -1, itemsPerGroup)),
    totalIncome: totalIncome / 100,
    totalExpenses: totalExpenses / 100,
    netProfitOrLoss: net / 100,
    ...(statedNet !== undefined && statedNet !== net ? { warning: `Tally states a net result of ${statedNet / 100}, which differs from income less expenses` } : {})
  };
}

// ----------------------------------------------------------------- Ledgers

export async function loadGroups(client: TallyClient, companyName?: string): Promise<NormalizedGroup[]> {
  return normalizeGroupsResponse((await client.sendXml(TdlTemplates.getGroupsXml(companyName))).json);
}

/** Names and parents only. Balances for every ledger at once can freeze Tally for many minutes. */
export async function loadLedgerNames(client: TallyClient, companyName?: string) {
  const { rawXml } = await client.sendXml(TdlTemplates.getLedgerNamesXml(companyName));
  const c = columns(rawXml, "FNAME", ["FPARENT"]);
  return c.FNAME.map((name, i) => ({ name, parent: isPrimary(c.FPARENT[i]) ? "Primary" : c.FPARENT[i] }));
}

export function groupWithSubgroups(groupName: string, groups: NormalizedGroup[]): Set<string> {
  const root = groups.find(group => sameName(group.name, groupName.trim()));
  if (!root) throw new Error(`Group '${groupName}' does not exist in Tally; see tally_get_groups`);
  const found = new Set([root.name.toLowerCase()]);
  for (let size = 0; size !== found.size;) {
    size = found.size;
    for (const group of groups) if (found.has(group.parent.toLowerCase())) found.add(group.name.toLowerCase());
  }
  return found;
}

export const MAX_DETAILED_LEDGERS = 50;

export async function listLedgers(client: TallyClient, input: Period & { groupName?: string; nameContains?: string; includeDetails?: boolean; limit?: number; offset?: number }, companyName?: string) {
  const { groupName, nameContains, includeDetails = false, limit = 200, offset = 0 } = input;
  if (includeDetails && !groupName) throw new Error("includeDetails needs a groupName. For one ledger, use tally_get_ledger_balance.");
  const inGroup = groupName ? groupWithSubgroups(groupName, await loadGroups(client, companyName)) : undefined;
  const matches = (name: string) => !nameContains || name.toLowerCase().includes(nameContains.toLowerCase());
  const members = (await loadLedgerNames(client, companyName)).filter(ledger => !inGroup || inGroup.has(ledger.parent.toLowerCase()));
  if (!includeDetails) {
    const { slice, ...paging } = page(members.filter(ledger => matches(ledger.name)), limit, offset);
    return { ...paging, ledgers: slice };
  }
  if (members.length > MAX_DETAILED_LEDGERS) throw new Error(`'${groupName}' has ${members.length} ledgers. Details are limited to groups of ${MAX_DETAILED_LEDGERS}, because larger requests can freeze Tally. Choose a smaller group, or use tally_get_trial_balance or tally_get_ledger_balance.`);
  const { json } = await client.sendXml(TdlTemplates.getLedgersXml(groupName, companyName, assertPeriod(input)));
  const { slice, ...paging } = page(normalizeLedgersResponse(json).filter(ledger => matches(ledger.name)), limit, offset);
  return {
    ...paging,
    ledgers: slice.map(ledger => ({
      name: ledger.name, parent: ledger.parent,
      opening: Math.abs(ledger.openingValue), openingType: ledger.openingType,
      debit: ledger.debitValue, credit: ledger.creditValue,
      closing: Math.abs(ledger.closingValue), closingType: ledger.closingType,
      ...(ledger.pan ? { pan: ledger.pan } : {}), ...(ledger.gstin ? { gstin: ledger.gstin } : {}),
      ...(ledger.isTdsApplicable ? { isTdsApplicable: true, tdsDeducteeType: ledger.tdsDeducteeType } : {}),
      ...(ledger.bankAccountNumber ? { bankAccountNumber: ledger.bankAccountNumber, ifscCode: ledger.ifscCode } : {})
    }))
  };
}

export async function ledgerBalance(client: TallyClient, ledgerName: string, asOnDate?: string, companyName?: string) {
  const { rawXml } = await client.sendXml(TdlTemplates.getLedgerBalanceXml(ledgerName, asOnDate, companyName));
  // Throws when the ledger is missing, so an unknown name never reads as zero.
  const closing = readBalance(rawXml) / 100;
  const opening = paise(readTag(rawXml, "FOPBAL")) / 100;
  return {
    ledgerName: readTag(rawXml, "FNAME")!,
    parentGroup: readTag(rawXml, "FPARENT") ?? "",
    opening: Math.abs(opening), openingType: opening < 0 ? "Dr" : "Cr",
    debit: Math.abs(paise(readTag(rawXml, "FDRTOT"))) / 100,
    credit: Math.abs(paise(readTag(rawXml, "FCRTOT"))) / 100,
    closing: Math.abs(closing), closingType: closing < 0 ? "Dr" : "Cr"
  };
}

export async function ledgerMonthlySummary(client: TallyClient, ledgerName: string, financialYearStart?: string, companyName?: string, today = new Date()) {
  // The Indian financial year starts in April, so January to March belong to the previous start year.
  const year = financialYearStart ? Number(financialYearStart) : today.getFullYear() - (today.getMonth() < 3 ? 1 : 0);
  const { rawXml } = await client.sendXml(TdlTemplates.getLedgerMonthlySummaryXml(ledgerName, `${year}0401`, `${year + 1}0331`, companyName));
  const c = columns(rawXml, "DSPPERIOD", ["DSPDRAMTA", "DSPCRAMTA", "DSPCLAMTA"]);
  if (!c.DSPPERIOD.length) throw new Error(`Tally returned no monthly summary for '${ledgerName}'; check the exact ledger name with tally_get_ledgers`);
  return {
    ledgerName,
    financialYear: `${year}-${String(year + 1).slice(2)}`,
    months: c.DSPPERIOD.map((month, i) => {
      const closing = paise(c.DSPCLAMTA[i]) / 100;
      return { month, debit: Math.abs(paise(c.DSPDRAMTA[i])) / 100, credit: Math.abs(paise(c.DSPCRAMTA[i])) / 100, closing: Math.abs(closing), closingType: closing < 0 ? "Dr" : "Cr" };
    })
  };
}

// ----------------------------------------------------------- Audit summary

const MAX_BALANCE_LOOKUPS = 20;

/** Built only from bounded queries: native reports, name lists, and single-ledger balances. */
export async function contractorAuditSummary(client: TallyClient, input: Period, companyName?: string) {
  const period = assertPeriod(input);
  const groups = await loadGroups(client, companyName);
  const ledgers = await loadLedgerNames(client, companyName);
  const vouchers = normalizeVoucherSummaryResponse((await client.sendXml(TdlTemplates.getVoucherSummaryLightXml(period, companyName))).json)
    .map(voucher => ({ ...voucher, date: asDate(voucher.date) }))
    .filter(voucher => !/^\d{8}$/.test(voucher.date) || ((!period.fromDate || voucher.date >= period.fromDate) && (!period.toDate || voucher.date <= period.toDate)));

  const inGroup = (name: string) => {
    const members = groups.some(group => sameName(group.name, name)) ? groupWithSubgroups(name, groups) : new Set([name.toLowerCase()]);
    return ledgers.filter(ledger => members.has(ledger.parent.toLowerCase()));
  };
  const balances = async (members: Array<{ name: string }>) => {
    const result = [];
    for (const { name } of members.slice(0, MAX_BALANCE_LOOKUPS)) {
      const { ledgerName, opening, openingType, closing, closingType } = await ledgerBalance(client, name, period.toDate, companyName);
      result.push({ name: ledgerName, opening, openingType, closing, closingType });
    }
    return result;
  };
  const cashLedgers = inGroup("Cash-in-Hand"), bankLedgers = [...inGroup("Bank Accounts"), ...inGroup("Bank OD A/c")];
  const cashAccounts = await balances(cashLedgers), bankAccounts = await balances(bankLedgers);
  // Last, because Tally answers nothing else while a slow report is running.
  let tb: Awaited<ReturnType<typeof trialBalance>> | undefined;
  let tbError: string | undefined;
  try {
    tb = await trialBalance(client, { ...period, explode: false }, companyName, groups);
    if (!tb.rows.length) { tb = undefined; tbError = "Tally returned an empty Trial Balance"; }
  } catch (error) {
    tbError = error instanceof Error ? error.message : String(error);
  }
  const isNegativeCash = cashAccounts.some(ledger => ledger.closing > 0 && ledger.closingType === "Cr");

  const byVoucherType: Record<string, number> = {}, byMonth: Record<string, number> = {};
  for (const voucher of vouchers) {
    const type = voucher.voucherType || "Unknown";
    const month = /^\d{8}$/.test(voucher.date) ? `${voucher.date.slice(0, 4)}-${voucher.date.slice(4, 6)}` : "Unknown";
    byVoucherType[type] = (byVoucherType[type] || 0) + 1;
    byMonth[month] = (byMonth[month] || 0) + 1;
  }
  const journalCount = vouchers.filter(voucher => /^journal$/i.test(voucher.voucherType)).length;
  const cashPartyCount = vouchers.filter(voucher => sameName(voucher.partyLedgerName, "cash")).length;
  const journalSharePct = vouchers.length ? Math.round(journalCount / vouchers.length * 10000) / 100 : 0;

  const matching = (pattern: RegExp) => ledgers.filter(ledger => pattern.test(ledger.name) || pattern.test(ledger.parent)).map(ledger => ledger.name);
  const statutoryLedgers = Object.fromEntries(Object.entries({
    tdsReceivable: /tds\s*(receivable|194|deducted|asset)/i,
    tdsPayable194C: /tds\s*(payable|194c|liability|duties)/i,
    gstLedgers: /\b(cgst|sgst|igst|gst|rcm)\b/i,
    contractReceipts: /contract\s*receipt|works?\s*contract|sales\s*account|direct\s*incomes/i,
    subcontractorCharges: /sub\s*-?\s*contract|labour|direct\s*expenses|works?\s*expense/i,
    capitalAccount: /capital\s*account|proprietor/i,
    loans: /\bloans?\b|\bemi\b/i,
    drawings: /drawing/i
  }).map(([key, pattern]) => {
    const matched = matching(pattern);
    return [key, { present: matched.length > 0, count: matched.length, ledgers: matched.slice(0, 10) }];
  }));

  const auditFlags: string[] = [];
  if (!tb) auditFlags.push("OPENING_BALANCE_NOT_CHECKED");
  else if (tb.differenceInOpeningBalances !== 0) auditFlags.push("OPENING_IMBALANCE");
  if (isNegativeCash) auditFlags.push("NEGATIVE_CASH_IN_HAND");
  if (vouchers.length && journalSharePct >= 75) auditFlags.push("HIGH_JOURNAL_CONCENTRATION");
  if (["tdsReceivable", "capitalAccount", "contractReceipts"].some(key => !statutoryLedgers[key].present)) auditFlags.push("MISSING_STATUTORY_LEDGERS");

  return {
    companyName: companyName || "Active",
    period: { fromDate: period.fromDate ?? null, toDate: period.toDate ?? null },
    auditFlags,
    openingBalanceCheck: tb
      ? { isBalanced: tb.differenceInOpeningBalances === 0, differenceInOpeningBalances: tb.differenceInOpeningBalances }
      : { isBalanced: null, error: tbError },
    cashInHandCheck: { cashLedgerFound: cashLedgers.length > 0, isNegativeCash, cashAccounts, ...(cashLedgers.length > cashAccounts.length ? { notChecked: cashLedgers.length - cashAccounts.length } : {}) },
    bankAccounts,
    ...(bankLedgers.length > bankAccounts.length ? { bankAccountsNotShown: bankLedgers.length - bankAccounts.length } : {}),
    voucherSummary: { totalVouchers: vouchers.length, byVoucherType, byMonth, journalCount, journalSharePct, cashPartyCount, blanketSuspenseFlag: journalSharePct >= 75 || cashPartyCount > 0 },
    statutoryLedgers,
    totalLedgers: ledgers.length,
    trialBalanceTotals: tb?.totals ?? null
  };
}
