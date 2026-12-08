import { TallyClient } from "./tally-client.js";
import { TdlTemplates } from "./tdl-templates.js";
import { assertUnprotected, importResult, normalizeDate, readVoucherReport } from "./safety.js";

export async function getMutationTarget(client: TallyClient, masterId: string, date: string, companyName?: string) {
  if (!/^\d+$/.test(masterId)) throw new Error("masterId must contain only digits");
  const normalizedDate = normalizeDate(date);
  const { json } = await client.sendXml(TdlTemplates.getVoucherXml(masterId, companyName));
  const collection = json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER ?? json?.ENVELOPE?.COLLECTION?.VOUCHER;
  const nodes = Array.isArray(collection) ? collection : collection ? [collection] : [];
  const scalar = (value: any) => String(value?.["#text"] ?? value ?? "");
  const matches = nodes.filter(node => scalar(node.MASTERID ?? node["@_MASTERID"] ?? node.MASTER_ID) === masterId);
  if (matches.length !== 1) throw new Error(`Unable to verify exactly one voucher with Master ID ${masterId}`);
  const voucher = matches[0];
  if (normalizeDate(scalar(voucher.DATE)) !== normalizedDate) throw new Error(`Date does not match voucher Master ID ${masterId}`);
  assertUnprotected(scalar(voucher.VOUCHERNUMBER), normalizedDate);
  return voucher;
}

export async function deleteVouchers(client: TallyClient, vouchers: Array<{ masterId: string; date: string }>, companyName?: string) {
  if (!Array.isArray(vouchers) || vouchers.length === 0) throw new Error("A non-empty vouchers array is required");
  if (new Set(vouchers.map(voucher => voucher.masterId)).size !== vouchers.length) throw new Error("Duplicate Master IDs are not allowed");
  // Verify the entire selection before deleting any voucher.
  for (const voucher of vouchers) await getMutationTarget(client, voucher.masterId, voucher.date, companyName);
  const results: any[] = [];
  for (const voucher of vouchers) {
    try {
      const { rawXml } = await client.sendXml(TdlTemplates.deleteVoucherXml(voucher.masterId, voucher.date, companyName));
      const status = importResult(rawXml, "DELETED");
      results.push({ ...voucher, ...status });
      if (!status.success) break;
    } catch (error) {
      results.push({ ...voucher, success: false, error: error instanceof Error ? error.message : String(error) });
      break;
    }
  }
  const deletedCount = results.filter(result => result.success).length;
  return { success: deletedCount === vouchers.length, deletedCount, totalRequested: vouchers.length, results };
}

export async function undoMonthVouchers(client: TallyClient, input: any) {
  const { ledgerName, year, month, voucherType = "Journal", narrationContains, dryRun = false, masterIds, companyName } = input;
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) throw new Error("Invalid year or month");
  if (!dryRun && (!Array.isArray(masterIds) || masterIds.length === 0)) throw new Error("Run dryRun first, then supply explicit masterIds of the generated vouchers to undo. An entire ledger/month cannot be deleted implicitly.");
  const prefix = `${year}${String(month).padStart(2, "0")}`;
  const fromDate = `${prefix}01`, toDate = `${prefix}${new Date(Date.UTC(year, month, 0)).getUTCDate()}`;
  const { rawXml } = await client.sendXml(TdlTemplates.findVouchersXml({ ledgerName, voucherType, fromDate, toDate, narrationContains, companyName }));
  const found = readVoucherReport(rawXml);
  if (found.some(voucher => voucher.date < fromDate || voucher.date > toDate || voucher.voucherType !== voucherType)) throw new Error("Voucher report does not match the requested period and type");
  const protectedVouchers = found.filter(voucher => voucher.voucherNumber === "134" && voucher.date === "20250531");
  const eligible = found.filter(voucher => !protectedVouchers.includes(voucher));
  if (dryRun) return { success: true, mode: "DRY_RUN", vouchers: eligible, protectedVouchers, count: eligible.length };
  if (new Set(masterIds).size !== masterIds.length || masterIds.some((id: string) => !eligible.some(voucher => voucher.masterId === id))) throw new Error("Every selected Master ID must be unique, unprotected, and belong to the requested ledger/month");
  return deleteVouchers(client, eligible.filter(voucher => masterIds.includes(voucher.masterId)), companyName);
}
