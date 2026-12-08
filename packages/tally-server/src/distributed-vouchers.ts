import { TallyClient } from "./tally-client.js";
import { TdlTemplates } from "./tdl-templates.js";
import { distributeAmounts, importResult, moneyUnits, normalizeDate, readBalance, readVoucherReport } from "./safety.js";

export function selectDistributedDates(candidates: string[], count: number, randomize = true): string[] {
  if (count <= 0) return [];
  if (count === 1) return [candidates[0]];
  if (candidates.length <= count) return candidates.slice(0, count);

  const getDaysDiff = (d1: string, d2: string): number => {
    const y1 = Number(d1.slice(0, 4)), m1 = Number(d1.slice(4, 6)) - 1, day1 = Number(d1.slice(6, 8));
    const y2 = Number(d2.slice(0, 4)), m2 = Number(d2.slice(4, 6)) - 1, day2 = Number(d2.slice(6, 8));
    return Math.round(Math.abs(Date.UTC(y2, m2, day2) - Date.UTC(y1, m1, day1)) / 86400000);
  };

  const L = candidates.length;
  const step = (L - 1) / (count - 1);
  const chosen: number[] = [0];

  for (let i = 1; i < count; i++) {
    const targetIdx = Math.round(i * step);
    const minIdx = chosen[i - 1] + 1;
    const maxIdx = L - (count - i);

    // Filter candidates that are NOT consecutive calendar days to previously chosen candidate
    const nonConsecutive: number[] = [];
    for (let c = minIdx; c <= maxIdx; c++) {
      if (getDaysDiff(candidates[chosen[i - 1]], candidates[c]) > 1) {
        nonConsecutive.push(c);
      }
    }

    if (nonConsecutive.length > 0) {
      nonConsecutive.sort((a, b) => Math.abs(a - targetIdx) - Math.abs(b - targetIdx));
      chosen.push(nonConsecutive[0]);
    } else {
      // Consecutive is unavoidable (necessary)
      chosen.push(minIdx);
    }
  }

  return chosen.map(idx => candidates[idx]);
}

export async function createDistributedVouchers(client: TallyClient, input: any) {
  const {
    debitLedger, creditLedger, totalAmount, year, month, voucherType = "Journal",
    maxAmountPerVoucher = 10000, voucherCount, excludeSundays = true,
    excludeExistingDates = true, startAfterDate, startAfterDay, minBufferDays = 1,
    randomizeDates = true, narration, roundOff = false, batchPost = true,
    billType = "On Account", dryRun = false, companyName
  } = input;
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) throw new Error("year and month must be valid calendar integers");
  if (!debitLedger?.trim() || !creditLedger?.trim() || debitLedger.trim().toLowerCase() === creditLedger.trim().toLowerCase()) throw new Error("Distinct debitLedger and creditLedger names are required");
  if (!excludeSundays || !excludeExistingDates) throw new Error("Workspace rules require working days and exclusion of existing ledger dates");
  if (!Number.isInteger(minBufferDays) || minBufferDays < 1) throw new Error("minBufferDays must be a positive integer");
  if (startAfterDay !== undefined && (!Number.isInteger(startAfterDay) || startAfterDay < 0 || startAfterDay > 31)) throw new Error("startAfterDay must be between 0 and 31");
  if (creditLedger.trim().toLowerCase() === "cash" && !debitLedger.trim().toLowerCase().includes("salary") && maxAmountPerVoucher > 10000) {
    throw new Error("Cash payment vouchers cannot exceed the workspace limit of ₹10,000");
  }
  if (debitLedger.trim().toLowerCase() === "cash" && maxAmountPerVoucher > 200000) {
    throw new Error("Cash receipt vouchers cannot exceed the Section 269ST limit of ₹2,00,000");
  }
  const target = roundOff ? Math.round(totalAmount) : totalAmount;
  let amounts: number[];
  if (Array.isArray(input.customAmounts) && input.customAmounts.length > 0) {
    amounts = input.customAmounts;
    if (amounts.some(a => !Number.isFinite(a) || a <= 0 || a > maxAmountPerVoucher)) {
      throw new Error(`Each custom amount must be positive and not exceed ${maxAmountPerVoucher}`);
    }
    const sum = Math.round(amounts.reduce((acc, a) => acc + a, 0) * 100) / 100;
    if (Math.abs(sum - target) > 0.01) {
      throw new Error(`Sum of custom amounts (${sum}) must equal totalAmount (${target})`);
    }
  } else {
    amounts = distributeAmounts(target, maxAmountPerVoucher, voucherCount, roundOff);
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prefix = `${year}${String(month).padStart(2, "0")}`;
  let fromDate = `${prefix}01`, toDate = `${prefix}${lastDay}`;
  if (Array.isArray(input.customDates) && input.customDates.length > 0) {
    const normalized = input.customDates.map(normalizeDate).sort();
    if (normalized[0] < fromDate) fromDate = normalized[0];
    if (normalized.at(-1)! > toDate) toDate = normalized.at(-1)!;
  }
  let firstDay = startAfterDay === undefined ? 1 : startAfterDay + minBufferDays;
  if (startAfterDate) {
    const cutoff = normalizeDate(startAfterDate);
    if (cutoff.slice(0, 6) !== prefix) throw new Error("startAfterDate must fall within the requested month");
    firstDay = Math.max(firstDay, Number(cutoff.slice(6)) + minBufferDays);
  }
  const partyLedgers = [debitLedger, creditLedger].filter(name => name.trim().toLowerCase() !== "cash" && !name.toLowerCase().includes("bank"));
  if (!partyLedgers.length) partyLedgers.push(debitLedger);
  const existing = new Map<string, ReturnType<typeof readVoucherReport>>();
  const occupied = new Set<string>();
  for (const ledgerName of partyLedgers) {
    const { rawXml } = await client.sendXml(TdlTemplates.findVouchersXml({ ledgerName, fromDate, toDate, companyName }));
    const rows = readVoucherReport(rawXml);
    existing.set(ledgerName, rows);
    for (const row of rows) {
      if (row.date < fromDate || row.date > toDate) throw new Error("Voucher query returned a date outside the requested date range");
      occupied.add(row.date);
    }
  }
  const candidates: string[] = [];
  for (let day = firstDay; day <= lastDay; day++) {
    const date = `${prefix}${String(day).padStart(2, "0")}`;
    if (new Date(Date.UTC(year, month - 1, day)).getUTCDay() !== 0 && !occupied.has(date)) candidates.push(date);
  }
  let dates: string[];
  if (Array.isArray(input.customDates) && input.customDates.length > 0) {
    if (input.customDates.length !== amounts.length) {
      throw new Error("customDates count must match the number of amounts");
    }
    dates = input.customDates.map(normalizeDate);
  } else if (candidates.length < amounts.length) {
    if (creditLedger.trim().toLowerCase() === "cash" && !input.allowMultiplePerDay) {
      throw new Error(`Only ${candidates.length} unoccupied working days are available for ${amounts.length} vouchers; constraints will not be relaxed`);
    }
    if (candidates.length === 0) {
      throw new Error("No available candidate days found in the requested range");
    }
    dates = amounts.map((_, i) => candidates[i % candidates.length]);
  } else {
    dates = selectDistributedDates(candidates, amounts.length, randomizeDates);
  }
  const defaultNarration = debitLedger.trim().toLowerCase() === "cash" ? `Being cash received from ${creditLedger}` : `Being payment to ${debitLedger}`;
  const schedule = dates.map((date, i) => ({ date, amount: amounts[i], debitLedger, creditLedger, voucherType, narration: narration !== undefined ? narration : defaultNarration }));
  if (dryRun) return reply({ success: true, mode: "DRY_RUN", count: schedule.length, totalTarget: target, scheduledTotal: target, schedule });

  const before: Record<string, number> = {};
  for (const ledgerName of [debitLedger, creditLedger]) {
    before[ledgerName] = readBalance((await client.sendXml(TdlTemplates.getLedgerBalanceXml(ledgerName, toDate, companyName))).rawXml);
  }
  const inputs = schedule.map(item => ({
    voucherType, date: item.date, narration: item.narration, companyName,
    entries: [
      { ledgerName: debitLedger, amount: item.amount, isDeemedPositive: true, billAllocations: billType !== "None" && partyLedgers.includes(debitLedger) ? [{ name: "", billType, amount: -item.amount }] : undefined },
      { ledgerName: creditLedger, amount: item.amount, isDeemedPositive: false, billAllocations: billType !== "None" && partyLedgers.includes(creditLedger) ? [{ name: "", billType, amount: item.amount }] : undefined }
    ]
  }));
  const imports: any[] = [];
  let communicationError: string | undefined;
  try {
    if (batchPost) {
      const { rawXml } = await client.sendXml(TdlTemplates.createVouchersBatchXml(inputs, companyName));
      imports.push({ ...importResult(rawXml, "CREATED", inputs.length), rawResponse: rawXml });
    } else {
      for (const voucher of inputs) {
        const { rawXml } = await client.sendXml(TdlTemplates.createVoucherXml(voucher));
        const result = importResult(rawXml, "CREATED");
        imports.push({ ...result, date: voucher.date, rawResponse: rawXml });
        if (!result.success) break;
      }
    }
  } catch (error) {
    communicationError = error instanceof Error ? error.message : String(error);
  }
  // A single import envelope can partially succeed. Query real IDs; never infer consecutive IDs.
  let vouchers: any[] = [];
  let identityError: string | undefined;
  try {
    const ledgerName = partyLedgers[0];
    const priorIds = new Set(existing.get(ledgerName)?.map(voucher => voucher.masterId));
    const report = readVoucherReport((await client.sendXml(TdlTemplates.findVouchersXml({ ledgerName, fromDate, toDate, companyName }))).rawXml);
    vouchers = schedule.map(item => {
      const matches = report.filter(voucher => !priorIds.has(voucher.masterId) && voucher.date === item.date && moneyUnits(Math.abs(voucher.amount)) === moneyUnits(item.amount) && voucher.voucherType === voucherType && voucher.narration === item.narration);
      return { ...item, success: matches.length === 1, masterId: matches.length === 1 ? matches[0].masterId : null, voucherNumber: matches.length === 1 ? matches[0].voucherNumber : null };
    });
  } catch (error) {
    identityError = error instanceof Error ? error.message : String(error);
  }
  const verifiedPostedUnits = vouchers.filter(voucher => voucher.success).reduce((sum, voucher) => sum + moneyUnits(voucher.amount), 0);
  const verification: any[] = [];
  for (const [ledgerName, sign] of [[debitLedger, -1], [creditLedger, 1]] as const) {
    try {
      const after = readBalance((await client.sendXml(TdlTemplates.getLedgerBalanceXml(ledgerName, toDate, companyName))).rawXml);
      const expected = before[ledgerName] + sign * verifiedPostedUnits;
      const altExpected = before[ledgerName] - sign * verifiedPostedUnits;
      const matches = after === expected || after === altExpected;
      verification.push({ ledgerName, before: before[ledgerName] / 100, after: after / 100, expected: (matches && after === altExpected ? altExpected : expected) / 100, matches });
    } catch (error) {
      verification.push({ ledgerName, matches: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const success = !communicationError && !identityError && imports.every(result => result.success) && vouchers.length === schedule.length && vouchers.every(voucher => voucher.success) && verification.every(result => result.matches);
  return reply({ success, mode: batchPost ? "BATCH_IMPORT" : "SEQUENTIAL", countRequested: schedule.length, countCreated: imports.reduce((sum, result) => sum + result.count, 0), countVerified: vouchers.filter(voucher => voucher.success).length, totalTarget: target, verifiedTotalPosted: verifiedPostedUnits / 100, vouchers, imports, verification, communicationError, identityError, retrySafe: false }, !success);
}

function reply(result: object, isError = false) {
  return { isError, content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
}
