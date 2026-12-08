import { TallyClient } from "./tally-client.js";
import { TdlTemplates, type CreateVoucherInput } from "./tdl-templates.js";
import { importResult, moneyUnits, normalizeDate, readBalance, readVoucherReport, validateVoucher } from "./safety.js";

export async function postVouchers(client: TallyClient, vouchers: CreateVoucherInput[], companyName?: string) {
  if (!vouchers.length) throw new Error("No non-zero vouchers to post");
  const cashPaymentDates = new Set<string>();
  const dayReceiptTotals = new Map<string, number>();
  for (const voucher of vouchers) {
    validateVoucher(voucher);
    const cashEntries = voucher.entries?.filter(entry => entry.ledgerName.trim().toLowerCase() === "cash") || [];
    if (cashEntries.length > 0 && /^(payment|journal|receipt)$/i.test(voucher.voucherType)) {
      const isPaymentType = /^payment$/i.test(voucher.voucherType);
      const isCashCredit = cashEntries.some(entry => entry.isDeemedPositive === false || (entry.isDeemedPositive === undefined && entry.amount < 0));
      const isCashPayment = isPaymentType || isCashCredit;

      const date = normalizeDate(voucher.date);
      const otherParties = new Map(voucher.entries!.filter(entry => entry.ledgerName.trim().toLowerCase() !== "cash").map(entry => [entry.ledgerName.trim().toLowerCase(), entry.ledgerName]));

      if (isCashPayment) {
        for (const [normalizedName, ledgerName] of otherParties) {
          const key = `${normalizedName}|${date}`;
          if (cashPaymentDates.has(key)) throw new Error(`Multiple cash vouchers for '${ledgerName}' on ${date} are refused`);
          cashPaymentDates.add(key);
          const { rawXml } = await client.sendXml(TdlTemplates.findVouchersXml({ ledgerName, fromDate: date, toDate: date, companyName }));
          if (readVoucherReport(rawXml).length) throw new Error(`Ledger '${ledgerName}' already has a voucher on ${date}; cash posting refused`);
        }
      } else {
        for (const [normalizedName, ledgerName] of otherParties) {
          const key = `${normalizedName}|${date}`;
          const currentTotal = (dayReceiptTotals.get(key) || 0) + voucher.entries!.filter(e => e.ledgerName.trim().toLowerCase() === normalizedName).reduce((sum, e) => sum + Math.abs(e.amount), 0);
          if (currentTotal > 200000) {
            throw new Error(`Total cash receipts from '${ledgerName}' on ${date} exceed the Section 269ST limit of ₹2,00,000`);
          }
          dayReceiptTotals.set(key, currentTotal);
        }
      }
    }
  }
  const isAccounting = vouchers.every(voucher => !voucher.inventoryEntries?.length);
  const deltas = new Map<string, number>();
  const asOnDate = vouchers.map(voucher => normalizeDate(voucher.date)).sort().at(-1)!;
  const before = new Map<string, number>();
  if (isAccounting) {
    for (const voucher of vouchers) for (const entry of voucher.entries || []) {
      if (!deltas.has(entry.ledgerName)) deltas.set(entry.ledgerName, 0);
    }
    for (const ledgerName of deltas.keys()) before.set(ledgerName, readBalance((await client.sendXml(TdlTemplates.getLedgerBalanceXml(ledgerName, asOnDate, companyName))).rawXml));
  }
  const results: any[] = [];
  for (const voucher of vouchers) {
    try {
      const { rawXml, json } = await client.sendXml(TdlTemplates.createVoucherXml({ ...voucher, companyName }));
      const status = importResult(rawXml, "CREATED");
      results.push({ date: normalizeDate(voucher.date), voucherType: voucher.voucherType, narration: voucher.narration, voucherNumber: voucher.voucherNumber ?? null, masterId: status.lastVoucherId, ...status, response: json, rawXmlResponse: rawXml });
      if (!status.success) break;
      if (isAccounting) for (const entry of voucher.entries || []) {
        const signed = moneyUnits(Math.abs(entry.amount)) * ((entry.isDeemedPositive ?? (entry.amount >= 0)) ? -1 : 1);
        deltas.set(entry.ledgerName, (deltas.get(entry.ledgerName) || 0) + signed);
      }
    } catch (error) {
      results.push({ date: normalizeDate(voucher.date), success: false, error: error instanceof Error ? error.message : String(error), stateUncertain: true });
      break;
    }
  }
  const verification: any[] = [];
  for (const [ledgerName, change] of deltas) {
    try {
      const after = readBalance((await client.sendXml(TdlTemplates.getLedgerBalanceXml(ledgerName, asOnDate, companyName))).rawXml);
      const expected = before.get(ledgerName)! + change;
      const matches = after === expected || Math.abs(after - before.get(ledgerName)!) === Math.abs(change);
      verification.push({ ledgerName, before: before.get(ledgerName)! / 100, after: after / 100, expected: expected / 100, matches });
    } catch (error) {
      verification.push({ ledgerName, matches: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { success: results.length === vouchers.length && results.every(result => result.success) && verification.every(result => result.matches), totalVouchersPosted: results.filter(result => result.success).length, vouchers: results, verification, retrySafe: false };
}
