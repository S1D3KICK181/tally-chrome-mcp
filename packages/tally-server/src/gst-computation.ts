import { TallyClient } from "./tally-client.js";
import { TdlTemplates } from "./tdl-templates.js";
import { normalizeDate, parseTallyMoney } from "./safety.js";

/**
 * The figures of Tally's GST > Annual Computation screen, added up from the vouchers.
 *
 * A voucher whose place in the computation is not certain is never added in silently:
 * it is left out and listed under `notCounted`.
 */

type Head = "igst" | "cgst" | "sgst" | "cess";
type Row = Record<string, string>;
interface GstVoucher { head: Row; lines: Row[] }

const HEADS: Record<string, Head> = { IGST: "igst", CGST: "cgst", SGST: "sgst", "SGST/UTGST": "sgst", UTGST: "sgst", CESS: "cess", "CESS ON QTY": "cess" };
const VOUCHER_TAGS = ["GVMID", "GVDATE", "GVNO", "GVTYPE", "GVBASE", "GVREG", "GVRCM", "GVSTATUS"];
const ITEM_TAGS = ["AMT", "SIDE", "TAX", "NAT", "VAL", "RCM", "INEL"];
const LEDGER_TAGS = [...ITEM_TAGS, "NAME", "KIND", "HEAD"];
const LISTED = 50;
/** A full year can take longer than an ordinary report. */
const MIN_TIMEOUT_MS = 180000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
// Tally marks its own values with a control character, as in "&#4; Not Applicable"; it is dropped.
const decode = (text: string) => text
  .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, dec, hex, name) => name ? ENTITIES[name.toLowerCase()] : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16)))
  .replace(/[\u0000-\u001f]+/g, " ").trim();

function readVouchers(rawXml: string): GstVoucher[] {
  const vouchers: GstVoucher[] = [];
  let row: Row | undefined;
  for (const [, tag, text] of rawXml.matchAll(/<(G[VLI][A-Z]+)\b[^>]*?(?:\/>|>([^<]*)<\/\1>)/g)) {
    if (tag === "GVMID") vouchers.push({ head: row = {}, lines: [] });
    else if (tag === "GLAMT" || tag === "GIAMT") vouchers.at(-1)?.lines.push(row = { type: tag.slice(0, 2) });
    if (!row) throw new Error("Unrecognised GST voucher layout from Tally");
    row[tag.startsWith("GV") ? tag : tag.slice(2)] = decode(text ?? "");
  }
  if (!vouchers.length && !/<ENVELOPE\s*(?:\/>|>\s*<\/ENVELOPE>)/i.test(rawXml)) throw new Error("Unrecognised GST voucher layout from Tally");
  for (const { head, lines } of vouchers) {
    const incomplete = VOUCHER_TAGS.some(tag => head[tag] === undefined)
      || lines.some(line => (line.type === "GL" ? LEDGER_TAGS : ITEM_TAGS).some(tag => line[tag] === undefined));
    if (incomplete) throw new Error(`Tally returned incomplete GST details for Master ID ${head.GVMID}; the totals would be unreliable`);
  }
  return vouchers;
}

/** Paise without a sign: Tally's "(-)" is ignored because the debit or credit side is read separately. */
const paise = (text: string) => {
  const amount = text.replace(/^\(-\)/, "");
  return amount === "" ? 0 : Math.abs(Math.round(parseTallyMoney(amount) * 100));
};
const isSet = (text: string) => text !== "" && !/^(?:no|not applicable)$/i.test(text);

class Amounts {
  taxable = 0;
  igst = 0;
  cgst = 0;
  sgst = 0;
  cess = 0;

  add(other: Amounts) {
    for (const key of ["taxable", "igst", "cgst", "sgst", "cess"] as const) this[key] += other[key];
    return this;
  }

  toJSON() {
    const { taxable, igst, cgst, sgst, cess } = this;
    return { taxableAmount: taxable / 100, igst: igst / 100, cgst: cgst / 100, sgst: sgst / 100, cess: cess / 100, taxAmount: (igst + cgst + sgst + cess) / 100 };
  }
}

type Direction = "outward" | "inward";
type Placed = { direction: Direction; taxed: Amounts; untaxed: Amounts } | { reason: string };

function place({ head, lines }: GstVoucher): Placed {
  const isDuty = (line: Row) => line.type === "GL" && line.KIND.toUpperCase() === "GST";
  const supplies = lines.filter(line => !isDuty(line) && (isSet(line.TAX) || isSet(line.NAT)));
  if (isSet(head.GVRCM) || lines.some(line => isSet(line.RCM))) return { reason: "Reverse charge" };
  if (head.GVBASE !== "Outward" && head.GVBASE !== "Inward") return { reason: "Not a sale, purchase, credit note or debit note" };

  // A credit or debit note can belong to either side, so the stored nature decides where it is known.
  const usual = head.GVBASE.toLowerCase() as Direction;
  const sides = new Set<Direction>(supplies.map(line => /purchase|inward|import/i.test(line.NAT) ? "inward" : /sale|outward|export/i.test(line.NAT) ? "outward" : usual));
  if (sides.size > 1) return { reason: "Sales and purchase lines in one voucher" };
  const direction = [...sides][0] ?? usual;
  if (direction === "inward" && supplies.some(line => isSet(line.INEL))) return { reason: "Ineligible input tax credit" };

  const signed = (line: Row, amount: number) => (line.SIDE === "Cr") === (direction === "outward") ? amount : -amount;
  const valueOf = (line: Row) => signed(line, paise(line.VAL) || paise(line.AMT));
  const total = (type: string) => supplies.filter(line => line.type === type).reduce((sum, line) => sum + valueOf(line), 0);
  if (total("GL") !== 0 && total("GL") === total("GI")) return { reason: "Stock lines may repeat the ledger lines" };

  const taxed = new Amounts(), untaxed = new Amounts();
  for (const line of supplies) {
    const taxability = `${line.TAX} ${line.NAT}`;
    if (/exempt|nil rated|non[- ]?gst/i.test(taxability)) untaxed.taxable += valueOf(line);
    else if (/taxable/i.test(taxability)) taxed.taxable += valueOf(line);
    else return { reason: "Taxability not known" };
  }
  for (const line of lines.filter(isDuty)) {
    const key = HEADS[line.HEAD.toUpperCase()];
    if (!key) return { reason: `GST ledger '${line.NAME}' has no recognised tax head` };
    taxed[key] += signed(line, paise(line.AMT));
  }
  return { direction, taxed, untaxed };
}

export async function gstAnnualComputation(client: TallyClient, period: { fromDate: string; toDate: string }, companyName?: string) {
  const fromDate = normalizeDate(period.fromDate), toDate = normalizeDate(period.toDate);
  if (fromDate > toDate) throw new Error("fromDate must not be after toDate");
  const { rawXml } = await client.sendXml(TdlTemplates.getGstVouchersXml(fromDate, toDate, companyName), { timeoutMs: Math.max(client.getTimeoutMs(), MIN_TIMEOUT_MS) });

  const sums = { outward: { taxed: new Amounts(), untaxed: new Amounts() }, inward: { taxed: new Amounts(), untaxed: new Amounts() } };
  const notCounted: object[] = [], uncertain: object[] = [];
  const registrations = new Set<string>();
  let includedVouchers = 0;
  for (const voucher of readVouchers(rawXml)) {
    const { head } = voucher;
    const date = normalizeDate(head.GVDATE);
    if (date < fromDate || date > toDate) throw new Error(`Tally returned a voucher dated ${head.GVDATE}, outside the period asked for; the totals would be unreliable`);
    const identity = { masterId: head.GVMID, date, voucherType: head.GVTYPE, voucherNumber: head.GVNO };
    if (head.GVSTATUS !== "Included") {
      uncertain.push(identity);
      continue;
    }
    includedVouchers++;
    if (head.GVREG) registrations.add(head.GVREG);
    const placed = place(voucher);
    if ("reason" in placed) {
      notCounted.push({ ...identity, reason: placed.reason });
      continue;
    }
    sums[placed.direction].taxed.add(placed.taxed);
    sums[placed.direction].untaxed.add(placed.untaxed);
  }

  const list = (items: object[]) => ({ count: items.length, vouchers: items.slice(0, LISTED) });
  return {
    period: { fromDate, toDate },
    registrations: [...registrations],
    includedVouchers,
    complete: notCounted.length === 0,
    liability: {
      taxPayable: sums.outward.taxed,
      taxNotPayable: sums.outward.untaxed,
      total: new Amounts().add(sums.outward.taxed).add(sums.outward.untaxed)
    },
    inputTaxCredit: sums.inward.taxed,
    untaxedPurchases: sums.inward.untaxed.taxable / 100,
    notCounted: list(notCounted),
    uncertain: list(uncertain)
  };
}
