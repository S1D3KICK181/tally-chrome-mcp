#!/usr/bin/env node
import { TallyClient } from "../packages/tally-server/dist/tally-client.js";
import { TdlTemplates } from "../packages/tally-server/dist/tdl-templates.js";
import { normalizeDate, moneyUnits, importResult, readVoucherReport, readBalance } from "../packages/tally-server/dist/safety.js";
import { selectDistributedDates } from "../packages/tally-server/dist/distributed-vouchers.js";

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node scripts/settle-ledger.mjs <ledgerName> [financialYearStart] [--dry-run] [--max <amount>]");
  process.exit(0);
}

const ledgerName = args[0];
const dryRun = args.includes("--dry-run");
const fyArg = args.find(a => /^\d{4}$/.test(a) && a !== args[0]) || "2017";
const maxIdx = args.indexOf("--max");
const maxAmount = maxIdx !== -1 && args[maxIdx + 1] ? Number(args[maxIdx + 1]) : 50000;

const client = new TallyClient({ host: "localhost", port: 9000 });

function generateAmounts(total, max, requestedCount) {
  let count = requestedCount || Math.ceil(total / max);
  while (total > count * max - 10 * (count * (count - 1) / 2)) {
    count++;
  }
  if (count === 1) return [total];

  const steps = [5000, 2000, 1000, 500, 100, 50, 10];
  for (const step of steps) {
    const K = Math.floor(total / step);
    const M = Math.floor(max / step);
    const minSum = count * (count + 1) / 2;
    const maxSum = count * M - count * (count - 1) / 2;
    if (K >= minSum && K <= maxSum) {
      const k = new Array(count).fill(0);
      let rem = K;
      for (let i = 0; i < count; i++) {
        const remItems = count - 1 - i;
        const minRem = remItems * (remItems + 1) / 2;
        const val = Math.min(M - i, rem - minRem);
        k[i] = val;
        rem -= val;
      }
      while (rem > 0) {
        for (let i = 0; i < count && rem > 0; i++) {
          if (k[i] < M && (i === 0 || k[i] + 1 < k[i - 1])) {
            k[i]++;
            rem--;
          }
        }
      }
      while (rem < 0) {
        for (let i = count - 1; i >= 0 && rem < 0; i--) {
          if (k[i] > 1 && (i === count - 1 || k[i] - 1 > k[i + 1])) {
            k[i]--;
            rem++;
          }
        }
      }
      const amounts = k.map(v => v * step);
      const sum = amounts.reduce((a, b) => a + b, 0);
      const diff = Math.round((total - sum) * 100) / 100;
      amounts[amounts.length - 1] += diff;
      if (new Set(amounts).size === count && amounts.every(a => a > 0 && a <= max)) {
        return amounts;
      }
    }
  }
  throw new Error(`Could not generate valid distinct amounts for total ${total} with max ${max}`);
}

function getWorkingDays(year, month, afterDate, occupied) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startDay = afterDate ? Number(afterDate.slice(6)) + 1 : 1;
  const prefix = `${year}${String(month).padStart(2, "0")}`;
  const days = [];
  for (let d = startDay; d <= lastDay; d++) {
    const dateStr = `${prefix}${String(d).padStart(2, "0")}`;
    const dayOfWeek = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    if (dayOfWeek !== 0 && !occupied.has(dateStr)) {
      days.push(dateStr);
    }
  }
  return days;
}

async function main() {
  const startTime = Date.now();
  console.log(`[Settle] Analyzing ledger '${ledgerName}' for FY ${fyArg}-${Number(fyArg)+1}...`);

  const fromDate = `${fyArg}0401`;
  const toDate = `${Number(fyArg)+1}0331`;

  // 1. Get Monthly Summary
  const { rawXml: sumXml } = await client.sendXml(TdlTemplates.getLedgerMonthlySummaryXml(ledgerName, fromDate, toDate));
  const periods = Array.from(sumXml.matchAll(/<DSPPERIOD>(.*?)<\/DSPPERIOD>/g)).map(m => m[1]);
  const drs = Array.from(sumXml.matchAll(/<DSPDRAMTA>(.*?)<\/DSPDRAMTA>/g)).map(m => m[1]);
  const crs = Array.from(sumXml.matchAll(/<DSPCRAMTA>(.*?)<\/DSPCRAMTA>/g)).map(m => m[1]);
  const cls = Array.from(sumXml.matchAll(/<DSPCLAMTA>(.*?)<\/DSPCLAMTA>/g)).map(m => m[1]);

  const monthlySummary = periods.map((p, i) => {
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
  
  // Also get all vouchers for the year to see exact invoice dates and details
  const { rawXml: vchXml } = await client.sendXml(TdlTemplates.findVouchersXml({ ledgerName, fromDate, toDate }));
  const allVouchers = readVoucherReport(vchXml);

  // 1. Inspect each voucher to accurately determine whether it debits or credits ledgerName
  const debits = [];
  const credits = [];

  for (const v of allVouchers) {
    let isDebit = false;
    if (/sale/i.test(v.voucherType)) {
      isDebit = true;
    } else if (/receipt/i.test(v.voucherType)) {
      isDebit = false;
    } else {
      // Query voucher XML to inspect entry for ledgerName
      const { rawXml: vXml } = await client.sendXml(TdlTemplates.getVoucherXml(v.masterId, undefined, "masterId"));
      const ledgerRegex = new RegExp(`<ALLLEDGERENTRIES\\.LIST>[\\s\\S]*?<LEDGERNAME>\\s*${ledgerName}\\s*<\\/LEDGERNAME>[\\s\\S]*?<ISDEEMEDPOSITIVE>([^<]+)<\\/ISDEEMEDPOSITIVE>[\\s\\S]*?<\\/ALLLEDGERENTRIES\\.LIST>`, "i");
      const match = vXml.match(ledgerRegex);
      if (match) {
        isDebit = /yes/i.test(match[1]);
      } else {
        isDebit = v.amount < 0;
      }
    }

    if (isDebit) {
      debits.push({ ...v, amount: Math.abs(v.amount), remaining: Math.abs(v.amount) });
    } else {
      credits.push({ ...v, amount: Math.abs(v.amount) });
    }
  }

  debits.sort((a, b) => a.date.localeCompare(b.date));
  credits.sort((a, b) => a.date.localeCompare(b.date));

  // 2. Apply credits to debits FIFO
  for (const c of credits) {
    let creditRem = c.amount;
    for (const d of debits) {
      if (d.remaining > 0) {
        const match = Math.min(d.remaining, creditRem);
        d.remaining = Math.round((d.remaining - match) * 100) / 100;
        creditRem = Math.round((creditRem - match) * 100) / 100;
        if (creditRem <= 0) break;
      }
    }
  }

  // 3. Find months with unpaid debits
  const unpaidByMonth = {};
  for (const d of debits) {
    if (d.remaining > 0) {
      const ym = d.date.slice(0, 6);
      if (!unpaidByMonth[ym]) unpaidByMonth[ym] = { debits: [], totalUnpaid: 0, lastInvoiceDate: d.date };
      unpaidByMonth[ym].debits.push(d);
      unpaidByMonth[ym].totalUnpaid = Math.round((unpaidByMonth[ym].totalUnpaid + d.remaining) * 100) / 100;
      if (d.date > unpaidByMonth[ym].lastInvoiceDate) {
        unpaidByMonth[ym].lastInvoiceDate = d.date;
      }
    }
  }

  const globalOccupied = new Set(allVouchers.map(v => v.date));
  const plan = [];

  for (const [ym, data] of Object.entries(unpaidByMonth)) {
    const year = Number(ym.slice(0, 4));
    const month = Number(ym.slice(4, 6));
    const unpaid = data.totalUnpaid;
    const lastInvoiceDate = data.lastInvoiceDate;

    if (unpaid > 0) {
      const voucherCount = Math.ceil(unpaid / maxAmount);
      const amounts = generateAmounts(unpaid, maxAmount, voucherCount);

      // Get candidates after last invoice date excluding occupied dates
      let candidates = getWorkingDays(year, month, lastInvoiceDate, globalOccupied);

      let dates = [];
      if (candidates.length >= amounts.length) {
        dates = selectDistributedDates(candidates, amounts.length, false);
      } else {
        // Maximize current month days first, then spill remaining into next month
        const currentMonthDates = candidates; // utilize all available days in the current month
        const remCount = amounts.length - candidates.length;
        let nextM = month + 1;
        let nextY = year;
        if (nextM > 12) { nextM = 1; nextY++; }
        const lastCurDate = currentMonthDates.length > 0 ? currentMonthDates[currentMonthDates.length - 1] : lastInvoiceDate;
        const nextCandidatesAll = getWorkingDays(nextY, nextM, null, globalOccupied);
        const nextCandidates = nextCandidatesAll.filter(d => {
          const y1 = Number(lastCurDate.slice(0, 4)), m1 = Number(lastCurDate.slice(4, 6)) - 1, day1 = Number(lastCurDate.slice(6, 8));
          const y2 = Number(d.slice(0, 4)), m2 = Number(d.slice(4, 6)) - 1, day2 = Number(d.slice(6, 8));
          const diff = Math.round(Math.abs(Date.UTC(y2, m2, day2) - Date.UTC(y1, m1, day1)) / 86400000);
          return diff > 1;
        });
        const pool = nextCandidates.length >= remCount ? nextCandidates : nextCandidatesAll;
        const windowPool = pool.slice(0, Math.max(6, remCount * 4));
        const nextMonthDates = selectDistributedDates(windowPool, remCount, false);
        dates = currentMonthDates.concat(nextMonthDates);
      }

      dates.forEach(d => globalOccupied.add(d));

      plan.push({
        year, month, ym, unpaid,
        lastInvoiceDate, voucherCount: amounts.length, amounts, dates,
        vouchers: amounts.map((amt, idx) => ({
          date: dates[idx],
          amount: amt,
          debitLedger: "Cash",
          creditLedger: ledgerName,
          voucherType: "Journal",
          narration: ""
        }))
      });
    }
  }

  if (plan.length === 0) {
    console.log(JSON.stringify({ success: true, message: "No unpaid sales debits found for ledger " + ledgerName, plan: [] }, null, 2));
    return;
  }

  const allNewVouchers = plan.flatMap(p => p.vouchers);
  console.log(`[Settle] Generated ${allNewVouchers.length} vouchers across ${plan.length} month(s).`);

  if (dryRun) {
    console.log(JSON.stringify({ success: true, mode: "DRY_RUN", plan, vouchers: allNewVouchers }, null, 2));
    return;
  }

  // 2. Batch Post into Tally
  const inputs = allNewVouchers.map(item => ({
    voucherType: item.voucherType,
    date: item.date,
    narration: item.narration,
    entries: [
      { ledgerName: item.debitLedger, amount: item.amount, isDeemedPositive: true },
      { ledgerName: item.creditLedger, amount: item.amount, isDeemedPositive: false }
    ]
  }));

  console.log(`[Settle] Posting batch of ${inputs.length} vouchers to TallyPrime...`);
  const { rawXml: importResXml } = await client.sendXml(TdlTemplates.createVouchersBatchXml(inputs));
  const importRes = importResult(importResXml, "CREATED", inputs.length);

  // 3. Re-query newly created vouchers to get real Master IDs and Voucher Numbers
  const { rawXml: vchXmlAfter } = await client.sendXml(TdlTemplates.findVouchersXml({ ledgerName, fromDate, toDate }));
  const reportAfter = readVoucherReport(vchXmlAfter);
  const priorIds = new Set(allVouchers.map(v => v.masterId));

  const createdDetails = allNewVouchers.map(item => {
    const matches = reportAfter.filter(v => !priorIds.has(v.masterId) && v.date === item.date && moneyUnits(Math.abs(v.amount)) === moneyUnits(item.amount));
    return {
      date: item.date,
      amount: item.amount,
      masterId: matches.length === 1 ? matches[0].masterId : null,
      voucherNumber: matches.length === 1 ? matches[0].voucherNumber : null
    };
  });

  // 4. Re-query final balance
  const { rawXml: balXml } = await client.sendXml(TdlTemplates.getLedgerBalanceXml(ledgerName, toDate));
  const finalBalance = readBalance(balXml);

  const durationMs = Date.now() - startTime;
  console.log(JSON.stringify({
    success: importRes.success,
    durationMs,
    countCreated: importRes.count,
    finalBalance: finalBalance / 100,
    createdDetails,
    plan
  }, null, 2));
}

main().catch(err => {
  console.error("Error:", err.message);
  process.exit(1);
});
