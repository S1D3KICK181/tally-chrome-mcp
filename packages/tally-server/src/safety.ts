import { XMLParser } from "fast-xml-parser";
import type { CreateVoucherInput } from "./tdl-templates.js";

const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });

export function normalizeDate(value: string): string {
  if (typeof value !== "string") throw new Error("Date must be a string");
  const text = value.trim();
  let year: number, month: number, day: number;
  let match = /^(\d{4})(\d{2})(\d{2})$/.exec(text) || /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    [, year, month, day] = match.map(Number);
  } else {
    match = /^(\d{1,2})[-/](\d{1,2}|[A-Za-z]{3})[-/](\d{2}|\d{4})$/.exec(text);
    if (!match) throw new Error(`Invalid date '${value}'. Use YYYYMMDD, YYYY-MM-DD or DD-MM-YYYY.`);
    day = Number(match[1]);
    month = /^\d+$/.test(match[2]) ? Number(match[2]) : ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(match[2].toLowerCase()) + 1;
    year = Number(match[3]) + (match[3].length === 2 ? 2000 : 0);
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1000 || year > 9999 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`Invalid calendar date '${value}'`);
  }
  return `${year}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;
}

export function moneyUnits(value: number, scale = 100): number {
  const units = Math.round(value * scale);
  if (!Number.isFinite(value) || !Number.isSafeInteger(units) || Math.abs(value * scale - units) > 0.00001) {
    throw new Error("Amounts must be finite and have at most two decimal places");
  }
  return units;
}

export function validateVoucher(input: CreateVoucherInput): void {
  normalizeDate(input.date);
  if (!input.voucherType?.trim()) throw new Error("voucherType is required");
  const entries = input.entries || [];
  const inventory = input.inventoryEntries || [];
  if (!entries.length && !inventory.length) throw new Error("Voucher must contain ledger or inventory entries");
  for (const entry of entries) {
    if (!entry.ledgerName?.trim()) throw new Error("Every entry must have a ledgerName");
    moneyUnits(entry.amount);
    for (const bill of entry.billAllocations || []) moneyUnits(bill.amount);
  }
  for (const item of inventory) {
    if (!item.stockItemName?.trim()) throw new Error("Every inventory entry must have a stockItemName");
    moneyUnits(item.amount);
  }
  if (!inventory.length) {
    const net = entries.reduce((sum, entry) => sum + moneyUnits(Math.abs(entry.amount)) * ((entry.isDeemedPositive ?? (entry.amount >= 0)) ? -1 : 1), 0);
    if (net !== 0) throw new Error("Ledger entries must balance exactly to the paise");
  }
  const cashEntries = entries.filter(entry => entry.ledgerName.trim().toLowerCase() === "cash");
  if (cashEntries.length > 0 && /^(payment|journal|receipt)$/i.test(input.voucherType)) {
    const isPaymentType = /^payment$/i.test(input.voucherType);
    const isCashCredit = cashEntries.some(entry => entry.isDeemedPositive === false || (entry.isDeemedPositive === undefined && entry.amount < 0));
    const isCashPayment = isPaymentType || isCashCredit;

    const nonCashEntries = entries.filter(entry => entry.ledgerName.trim().toLowerCase() !== "cash");
    const byParty = new Map<string, number>();
    for (const entry of nonCashEntries) {
      const name = entry.ledgerName.trim().toLowerCase();
      byParty.set(name, (byParty.get(name) || 0) + moneyUnits(Math.abs(entry.amount)));
    }

    if (isCashPayment) {
      const nonSalaryEntries = [...byParty.entries()].filter(([name]) => !name.toLowerCase().includes("salary"));
      if (nonSalaryEntries.some(([, amount]) => amount > 1_000_000)) {
        throw new Error("Cash payment/journal amount exceeds the workspace limit of ₹10,000 per payee");
      }
    } else {
      if ([...byParty.values()].some(amount => amount > 20_000_000)) {
        throw new Error("Cash receipt amount exceeds the Section 269ST limit of ₹2,00,000 per party");
      }
    }
  }
}

export function assertUnprotected(voucherNumber: string, date: string): void {
  if (String(voucherNumber).trim() === "134" && normalizeDate(date) === "20250531") {
    throw new Error("Voucher #134 dated 31-May-2025 is protected and cannot be altered or deleted");
  }
}

export function readTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}\\b[^>]*?(?:\\s*/>|>([\\s\\S]*?)<\\/${tag}>)`, "i").exec(xml);
  if (!match) return undefined;
  if (!match[1]?.trim()) return "";
  const node = parser.parse(`<VALUE>${match[1] || ""}</VALUE>`).VALUE;
  return String(typeof node === "object" ? node?.["#text"] ?? "" : node ?? "").trim();
}

export function readTagAll(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*?(?:\\s*/>|>([\\s\\S]*?)<\\/${tag}>)`, "gi"))].map(
    match => readTag(match[0], tag) ?? ""
  );
}

export function importResult(rawXml: string, counter: "CREATED" | "ALTERED" | "DELETED", expected = 1) {
  const count = Number(readTag(rawXml, counter) ?? 0);
  const errors = Number(readTag(rawXml, "ERRORS") ?? 0);
  const lineError = readTag(rawXml, "LINEERROR");
  return {
    success: Number.isInteger(count) && count === expected && errors === 0 && !lineError,
    count,
    errors,
    lineError,
    lastVoucherId: readTag(rawXml, "LASTVCHID") || null
  };
}

export function readBalance(rawXml: string): number {
  const text = readTag(rawXml, "FCLBAL");
  if (!readTag(rawXml, "FNAME") || text === undefined) throw new Error("Ledger balance was not returned; refusing to assume a zero balance");
  return text === "" ? 0 : moneyUnits(parseTallyMoney(text));
}

export function parseTallyMoney(text: string): number {
  const cleaned = text.replace(/,/g, "").trim();
  const bracketed = /^\((\d+(?:\.\d+)?)\)\s*(Dr|Cr)?$/i.exec(cleaned);
  if (bracketed) {
    const value = -Number(bracketed[1]);
    return bracketed[2] ? Math.abs(value) * (bracketed[2].toLowerCase() === "dr" ? -1 : 1) : value;
  }
  const match = /^(-?\d+(?:\.\d+)?)\s*(Dr|Cr)?$/i.exec(cleaned);
  if (!match) throw new Error(`Unrecognized Tally amount '${text}'`);
  const value = Number(match[1]);
  return match[2] ? Math.abs(value) * (match[2].toLowerCase() === "dr" ? -1 : 1) : value;
}

export interface FoundVoucher {
  masterId: string;
  date: string;
  voucherNumber: string;
  voucherType: string;
  amount: number;
  narration: string;
}

export function readVoucherReport(rawXml: string): FoundVoucher[] {
  const fields: Record<string, string[]> = {};
  for (const tag of ["FDATE", "FMID", "FVNO", "FVTYPE", "FAMT", "FNARR"]) {
    fields[tag] = [...rawXml.matchAll(new RegExp(`<${tag}\\b[^>]*?(?:\\s*/>|>([\\s\\S]*?)<\\/${tag}>)`, "gi"))].map(match => readTag(match[0], tag) || "");
  }
  const count = fields.FMID.length;
  if (["FDATE", "FVNO", "FVTYPE", "FAMT"].some(tag => fields[tag].length !== count)) throw new Error("Incomplete voucher report; refusing to infer voucher identities");
  return fields.FMID.map((masterId, i) => {
    if (!/^\d+$/.test(masterId)) throw new Error("Invalid Master ID in voucher report");
    const amount = parseTallyMoney(fields.FAMT[i]);
    if (!Number.isFinite(amount) || fields.FAMT[i] === "") throw new Error("Missing voucher amount in report");
    return { masterId, date: normalizeDate(fields.FDATE[i]), voucherNumber: fields.FVNO[i], voucherType: fields.FVTYPE[i], amount, narration: fields.FNARR[i] || "" };
  });
}

/** A bounded construction of distinct positive amounts with an exact sum. */
export function distributeAmounts(total: number, maximum: number, requestedCount?: number, roundOff = false): number[] {
  const scale = roundOff ? 1 : 100;
  const units = moneyUnits(total, scale);
  const cap = moneyUnits(maximum, scale);
  if (units <= 0 || cap <= 0) throw new Error("totalAmount and maxAmountPerVoucher must be positive");
  let count = requestedCount ?? Math.ceil(units / cap);
  if (!Number.isInteger(count) || count < 1 || count > 31) throw new Error("voucherCount must be an integer between 1 and 31");
  while (units > count * cap - count * (count - 1) / 2 && count <= 31) {
    if (requestedCount !== undefined) throw new Error("Requested voucherCount cannot produce distinct amounts within the limit");
    count++;
  }
  if (count > 31 || units < count * (count + 1) / 2) throw new Error("Cannot distribute this total into distinct positive amounts within the month");
  const base = Math.floor((units - count * (count - 1) / 2) / count);
  const remainder = units - (count * base + count * (count - 1) / 2);
  const amounts = Array.from({ length: count }, (_, i) => base + i + (i >= count - remainder ? 1 : 0));
  if (amounts.some(amount => amount <= 0 || amount > cap) || new Set(amounts).size !== count || amounts.reduce((sum, amount) => sum + amount, 0) !== units) throw new Error("Unable to construct a valid voucher distribution");
  return amounts.map(amount => amount / scale);
}
