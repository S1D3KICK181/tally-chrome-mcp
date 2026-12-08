import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDate, distributeAmounts, validateVoucher, importResult, readVoucherReport, readBalance } from "../packages/tally-server/dist/safety.js";
import { TdlTemplates } from "../packages/tally-server/dist/tdl-templates.js";
import { XMLParser, XMLValidator } from "fast-xml-parser";

test("dates normalize documented formats without confusing day/month", () => {
  for (const value of ["20250531", "2025-05-31", "31-05-2025", "31/05/2025", "31-May-2025", "31-May-25"]) assert.equal(normalizeDate(value), "20250531");
  assert.equal(normalizeDate("29-Feb-2024"), "20240229");
  for (const value of ["29-Feb-2025", "20251301", "20250431", "00-01-2025", "31-Foo-2025"]) assert.throws(() => normalizeDate(value));
});

test("distinct voucher amounts at the cash cap require an extra voucher", () => {
  assert.equal(distributeAmounts(20000, 10000).length, 3);
  assert.throws(() => distributeAmounts(20000, 10000, 2), /distinct/);
});

test("amount construction satisfies exact sums, positivity, limits and uniqueness", () => {
  for (const total of [0.01, 1, 51.13, 9999.99, 10000, 10000.01, 20000, 76621.55, 240000]) {
    const amounts = distributeAmounts(total, 10000);
    assert.equal(amounts.reduce((sum, amount) => sum + Math.round(amount * 100), 0), Math.round(total * 100));
    assert.ok(amounts.every(amount => amount > 0 && amount <= 10000));
    assert.equal(new Set(amounts).size, amounts.length);
  }
  for (let count = 1; count <= 26; count++) {
    const total = 3000 * count + 17;
    const amounts = distributeAmounts(total, 10000, count, true);
    assert.ok(amounts.every(Number.isInteger));
    assert.equal(amounts.reduce((sum, amount) => sum + amount, 0), total);
    assert.equal(new Set(amounts).size, count);
  }
});

test("invalid or infeasible distributions fail promptly", () => {
  for (const [total, cap, count] of [[0, 10000], [-1, 10000], [NaN, 10000], [Infinity, 10000], [1.001, 10000], [10, 0], [0.01, 10000, 2], [10, 1, 2], [100, 10000, 1.5]]) assert.throws(() => distributeAmounts(total, cap, count));
});

const voucher = amount => ({ voucherType: "Journal", date: "20250530", entries: [{ ledgerName: "Expense", amount, isDeemedPositive: true }, { ledgerName: "Cash", amount, isDeemedPositive: false }] });
test("cash limits and balanced entries apply to voucher XML builders", () => {
  validateVoucher(voucher(10000));
  assert.throws(() => TdlTemplates.createVoucherXml(voucher(10000.01)), /10,000/);
  assert.throws(() => TdlTemplates.createVouchersBatchXml([voucher(10000.01)]), /10,000/);
  const unbalanced = voucher(10);
  unbalanced.entries[1].amount = 9.99;
  assert.throws(() => TdlTemplates.createVoucherXml(unbalanced), /balance/);
});

test("cash receipts allow amounts up to ₹2,00,000 under Section 269ST", () => {
  const receiptVoucher = amount => ({
    voucherType: "Journal",
    date: "20250530",
    entries: [
      { ledgerName: "Cash", amount, isDeemedPositive: true },
      { ledgerName: "Customer", amount, isDeemedPositive: false }
    ]
  });
  validateVoucher(receiptVoucher(50000));
  validateVoucher(receiptVoucher(200000));
  assert.throws(() => validateVoucher(receiptVoucher(200000.01)), /2,00,000/);
});

test("import results require affirmative counters and no errors", () => {
  assert.equal(importResult("<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS></RESPONSE>", "CREATED").success, true);
  for (const xml of ["<RESPONSE/>", "<RESPONSE><CREATED>0</CREATED></RESPONSE>", "<RESPONSE><CREATED>1</CREATED><ERRORS>1</ERRORS></RESPONSE>", "<RESPONSE><CREATED>1</CREATED><LINEERROR>Failed</LINEERROR></RESPONSE>"]) assert.equal(importResult(xml, "CREATED").success, false);
});

test("empty report fields preserve voucher alignment", () => {
  const rows = readVoucherReport("<ENVELOPE><FDATE>31-May-25</FDATE><FVTYPE>Journal</FVTYPE><FVNO>001</FVNO><FMID>42</FMID><FAMT>9,314.43</FAMT><FNARR/><FDATE>30-May-25</FDATE><FVTYPE>Journal</FVTYPE><FVNO>002</FVNO><FMID>99</FMID><FAMT>10.00</FAMT><FNARR>A &amp; B</FNARR></ENVELOPE>");
  assert.equal(rows[0].narration, "");
  assert.equal(rows[1].narration, "A & B");
  assert.equal(rows[1].masterId, "99");
  assert.throws(() => readVoucherReport("<ENVELOPE><FMID>42</FMID></ENVELOPE>"), /Incomplete/);
});

test("alteration identifies by original date while setting the new date", () => {
  const xml = TdlTemplates.alterVoucherXml({ ...voucher(10), masterId: "42", originalDate: "20250529" });
  assert.match(xml, /<VOUCHER DATE="20250529"/);
  assert.match(xml, /<DATE>20250530<\/DATE>/);
});

test("balance reconciliation handles signed, Dr/Cr and explicit empty zero amounts", () => {
  for (const [text, expected] of [["-1,234.56", -123456], ["1,234.56 Dr", -123456], ["1,234.56 Cr", 123456], ["", 0]]) assert.equal(readBalance(`<ENVELOPE><FNAME>Cash</FNAME><FCLBAL>${text}</FCLBAL></ENVELOPE>`), expected);
  assert.throws(() => readBalance("<ENVELOPE><FNAME>Missing</FNAME></ENVELOPE>"));
});

test("company and ledger names containing XML characters round-trip intact", () => {
  const name = 'A & "B" <C> &#38;';
  const xml = TdlTemplates.createLedgerXml({ name, parentGroup: "Sundry Debtors", address: "A & B" }, name);
  assert.equal(XMLValidator.validate(xml), true);
  const parsed = new XMLParser({ ignoreAttributes: false }).parse(xml);
  assert.equal(parsed.ENVELOPE.BODY.DATA.TALLYMESSAGE.LEDGER["@_NAME"], name);
  assert.equal(parsed.ENVELOPE.BODY.DESC.STATICVARIABLES.SVCURRENTCOMPANY, name);
});
