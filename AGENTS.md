# Agent Operational Guidelines & Rules

These rules apply to all AI agents operating within this workspace.

---

## 1. Tool Preference: Use Native MCP Tools
- **Never create temporary or one-off Python scripts** for tasks that are supported by native MCP tools:
  - Generating distributed vouchers: Use `tally_create_distributed_vouchers`.
  - Undoing/rolling back month vouchers: Use `tally_undo_month_vouchers`.
  - Batch deleting vouchers: Use `tally_delete_vouchers_batch`.
  - Modifying vouchers: Use `tally_alter_voucher`.
  - Inspecting ledger summaries: Use `tally_get_ledger_monthly_summary`.
  - Checking ledger balances: Use `tally_get_ledger_balance`.
  - Searching vouchers: Use `tally_find_vouchers`.
  - Finding ledgers and vouchers, and all reports: Use the `tally_get_*` tools.
- For the GST portal, use your own built-in browser, following the `gst-portal-automation` skill. The user signs in; never enter their password or CAPTCHA.
- Writing external scripts should only be done if an entirely new, unmapped workflow is needed.

---

## 2. Income Tax Compliance: Section 40A(3) Cash Limits
- Any cash payment or journal voucher involving `Cash` and an expense/creditor ledger must **never exceed ₹10,000.00** per day per payee.
- Each voucher in a distributed batch must have a distinct, non-repetitive amount.
- Never post multiple vouchers for the same ledger on the same date.
- Vouchers must be spaced across valid calendar working days of the specified month.

---

## 3. Data Integrity & User Preservation
- **Never touch or overwrite user manually edited vouchers.** Specifically:
  - Voucher #134 dated 31-May-2025 for **₹9,314.43** was manually altered by the user in Tally and must remain untouched.
- When performing month rollbacks or batch operations, ensure existing user vouchers or other periods are strictly excluded from deletion.

---

## 4. Verification Protocol
- Before posting any voucher batch, inspect the current closing balance using `tally_get_ledger_balance`.
- After posting, immediately re-verify the closing balance and confirm that:
  $$\text{New Balance} = \text{Old Balance} \pm \text{Aggregate Total}$$
- Always report the created voucher details (dates, amounts, voucher numbers/Master IDs) clearly to the user.
