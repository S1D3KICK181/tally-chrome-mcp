---
name: gstr9-reconciliation
description: >-
  End-to-end read-only workflow for preparing Form GSTR-9 (Annual Return) and reconciling
  it against TallyPrime books using the tally-prime MCP server and the agent's
  built-in browser. Use when the user asks to prepare, verify, audit, or
  reconcile GSTR-9, compare GSTR-1/GSTR-2B/GSTR-3B against TallyPrime for a financial year,
  check freight/GTA RCM discrepancies between GSTR-2B and books, or build an annual GST
  reconciliation working paper.
---

# GSTR-9 Preparation & TallyPrime Reconciliation Skill

Guides AI agents through preparing **Form GSTR-9** (Annual Return) and confirming every table against **TallyPrime** via `@mcp-bridge/tally-server` and a built-in browser session in which the user has signed in.

For the full table-by-table mapping (Tables 4–19), FY 2025-26 threshold notes, common discrepancy causes, and the working-paper template, read [references/table-mapping.md](./references/table-mapping.md).

---

## 1. Non-Negotiable Safety & Guardrails

- **Strictly Read-Only Reconciliation**: Never click `SAVE`, `PROCEED TO FILE`, `COMPUTE LIABILITIES`, `FILE`, or answer `Yes` to the Nil-return prompt on the GST Portal. Final GSTR-9 filing (DSC/EVC) is always performed by the user.
- **Multi-Company Safety**: Always call `tally_check_connection` first and pass an explicit `companyName` on every Tally call whenever more than one company is loaded. Never read or mutate a different company by mistake.
- **Single-Threaded Tally XML Server**: TallyPrime processes HTTP XML requests serially on the UI thread. Run heavy Tally calls **one at a time** (do not fire several calls in parallel, or later queries will hit the 60s timeout). If `tally_check_connection` times out, pause and ask the user to check TallyPrime for an open modal dialog or hung request.
- **Session & CAPTCHA Handling**: Never attempt to solve or bypass a CAPTCHA. If the GST Portal displays `Access Denied!` or redirects to login, pause and ask the user to re-authenticate.
- **No Ad-Hoc Scripts**: Use native MCP tools only (`tally_*`) and your built-in browser rather than creating temporary Python/JS scripts.
- **Post-Reconciliation Tally Mutations (Only If Explicitly Approved)**:
  - Never touch protected manually edited vouchers (e.g., **Voucher #134** dated `31-May-2025` for `₹9,314.43`).
  - Respect Section 40A(3) cash limit (`<= ₹10,000.00` per payee per day).
  - Verify `tally_get_ledger_balance` before and after any approved adjustment and check `New Balance = Old Balance +/- Aggregate Total`.

---

## 2. Phase 1 — Applicability & Pre-Flight Checks

1. **Confirm Target Entity & Financial Year**:
   - Note the exact **GSTIN**, **Legal Name**, **Trade Name**, and **Financial Year** (e.g., `2025-26`, dates `20250401`–`20260331`).
2. **Check TallyPrime Connectivity (Sequentially)**:
   - Call `tally_check_connection`; it lists the open companies.
   - Select the exact matching company name (e.g., pass `companyName: "<exact name>"` on every subsequent call).
3. **Evaluate Filing Applicability (PAN Basis)**:
   - Aggregate turnover is calculated across **all GST registrations under the same PAN**.
   - Up to **₹2 Cr**: GSTR-9 optional (check the active FY's CBIC exemption notification; e.g., FY 2025-26 Notification No. 15/2025-CT).
   - **> ₹2 Cr to ₹5 Cr**: GSTR-9 mandatory; GSTR-9C not required.
   - **> ₹5 Cr**: Both GSTR-9 and self-certified GSTR-9C mandatory.
   - Flag immediately if the single company's turnover is below ₹2 Cr so the user can confirm whether other registrations on the same PAN push aggregate turnover above the threshold.

---

## 3. Phase 2 — Extract GST Portal Data (Read-Only)

Use your built-in browser, with the user signed in. For moving around the portal and closing dialogs, also follow `gst-portal-automation`.

Collect in order:

1. **Annual Return (`Services > Returns > Annual Return`)**:
   - Select the target FY and click `SEARCH`.
   - Record GSTR-9 / GSTR-9C status, due date, and available summary downloads.
   - Open `PREPARE ONLINE` strictly read-only (choose `No` **only** if asked whether to file Nil return and needed to view auto-populated tiles; never click `SAVE`).
   - Capture every auto-populated value in **Tables 4, 5, 6 (including `6A1` if present), 7, 8 (especially `8A` from GSTR-2B), 9, 10–14, 15–16, and 17–18**.
2. **All 12 Monthly GSTR-3B Returns (Apr–Mar)**:
   - Using the read-only `VIEW` button, record filing status/date and exact paise-level figures for:
     - **Table 3.1** `(a)`–`(e)` (especially `(d)` inward RCM) and **Table 3.2**
     - **Table 4** `(A)(1)`–`(A)(5)`, `(B)(1)`–`(B)(2)`, `(C)` Net ITC, `(D)(1)`–`(D)(2)`
     - **Table 5.1** (interest/late fee) and **Table 6.1** payment matrix (authoritative source for ITC set-off, RCM cash, interest cash, late fee cash — never rely on dashboard Table 5.1 estimates alone)
3. **All 12 Monthly GSTR-2B Statements (Apr–Mar)**:
   - Record generation status/date and Summary totals for:
     - **ITC Available -> Part A -> I (All other ITC)** and **III (Inward supplies liable for reverse charge)**
     - **ITC Available -> Part B** (credit notes — forward charge vs reverse charge)
     - **ITC Not Available** (`4(D)(2)` / RCM), **ITC Reversal**, and **ITC Rejected**
   - Inspect `All tables` (`B2B`, `B2BA`, `B2B-CDNR`, `B2B-CDNRA`) for any month with non-zero RCM or to spot-check `Supply Attract Reverse Charge` and freight/GTA/transport supplier names.
4. **All 12 Monthly GSTR-1 Returns (Apr–Mar)**:
   - Record filing status/date, outward taxable value, IGST/CGST/SGST/Cess, B2B/B2C/CDNR/Exempt/Nil/Non-GST breakdown, and HSN summary (or verify against the GSTR-9 system-computed GSTR-1 summary).
5. **Next-FY Spillover Window (Apr–Nov of FY+1)**:
   - Check Returns Dashboard for Apr–Nov of the following FY (e.g., Apr–Nov 2026 for FY 2025-26):
     - GSTR-1 `B2BA` / `CDNRA` / `B2CSA` amendments referencing target-FY invoices (feeds **Tables 10–11**).
     - GSTR-3B / GSTR-2B invoices dated on or before `31-Mar` of target FY claimed during Apr–Nov of FY+1 (feeds **Table 8C** / **Table 13**).
6. **Electronic Cash & Credit Ledger Balances**:
   - Note closing balances as of `31-Mar` (IGST, CGST, SGST, Cess) for reconciling against Tally's `Electronic Credit Ledger *` / `Cash` ledgers.

---

## 4. Phase 3 — Extract TallyPrime Books Data (Read-Only, Sequential)

Pass the explicit `companyName` on every call and run calls **sequentially** (1 call at a time for heavy reports):

1. `tally_get_balance_sheet` (`toDate: "YYYY0331"`) — Verify `differenceInOpeningBalances == 0`; capture `Duties & Taxes`, `Rcm Payable`, `Electronic Credit Ledger *`, `Closing Stock`, `Sundry Creditors/Debtors`, `Fixed Assets`, `Cash-in-hand`, `Bank Accounts`.
2. `tally_get_profit_and_loss` (`fromDate: "YYYY0401"`, `toDate: "YYYY0331"`) — Capture all Sales ledgers, Purchase ledgers, Direct/Indirect Incomes, and Indirect Expenses (especially freight, GTA, transport, labour, legal, security, rent, depreciation, and any `Unavailed CGST/SGST` write-offs).
3. `tally_get_trial_balance` (`includeOpening: true`, `includeTransactions: true`, `explode: true`, `fromDate: "YYYY0401"`, `toDate: "YYYY0331"`) — Capture opening/period debit/credit/closing for every group and ledger (spot purchase returns/credits inside Purchase ledgers, residual `Duties & Taxes`, `Rcm Payable` movements, and opening `Unavailed` GST).
4. **Targeted Ledger Drill-Downs** (only after Trial Balance, one call at a time):
   - `tally_get_gst_annual_computation` (`fromDate: "YYYY0401"`, `toDate: "YYYY0331"`) — Taxable value and tax on sales (Table 4) and input tax credit (Table 6) as on Tally's Annual Computation screen. Check `complete`, and account for everything in `notCounted` and `uncertain`; reverse charge is always listed there, not in the totals.
   - `tally_get_ledgers` (`groupName: "Duties & Taxes"`, with date range) — Split `Duties & Taxes` into `INPUT`/`OUTPUT` CGST/SGST/IGST, `Late Fee`, `Interest`, and `GST Payable`.
   - `tally_get_ledger_monthly_summary` (`financialYearStart: "YYYY"`) — Run for key ledgers (`Rcm Payable`, `Electronic Credit Ledger Cgst/Sgst/IGST`, `OUTPUT`/`INPUT` GST, `Sales` ledgers, `Freight`/GTA expense ledgers).
   - `tally_get_ledger_vouchers` or `tally_find_vouchers` — Drill into `Rcm Payable`, purchase credit notes, opening `Unavailed` GST ledgers, or any month showing a variance.
   - `tally_get_stock_items` — Optional check for HSN/closing stock summary (Tables 17–18).

---

## 5. Phase 4 — 6-Point Reconciliation & Working Paper

Cross-check all five data sources (**GSTR-9 Draft**, **GSTR-1**, **GSTR-3B**, **GSTR-2B**, **TallyPrime**) across these six checks (full table mapping in [references/table-mapping.md](./references/table-mapping.md)):

1. **Outward Supplies & Turnover (Tables 4 & 5)**:
   - Compare Tally `Sales Accounts` (including `UPI SALES` / `Local Sales` / `INTERSTATE SALE` / rate-wise ledgers) vs GSTR-1 vs GSTR-3B Table `3.1(a)–(c),(e)`.
   - Separate taxable vs exempt/nil-rated/non-GST, credit/debit notes, advances, and prior/next-FY amendments (Tables 10–11).
2. **RCM Liability & Credit (Tables 4G, 6C, 6D)**:
   - Compare Tally `Rcm Payable` accruals/payments and Freight/GTA/Legal/Security expenses vs GSTR-3B Table `3.1(d)` & `4(A)(3)` vs GSTR-2B RCM.
   - Remember: **unregistered GTA/freight RCM never appears in GSTR-2B** — reconcile it against GSTR-3B Table `3.1(d)` and books. Flag any unpaid `Rcm Payable` closing balance (e.g., March accrual unsettled at year-end).
3. **ITC Bifurcation & Prior-Year Credit (Tables 6 & 7)**:
   - Split GSTR-3B Table `4(A)` into **Inputs**, **Input Services**, and **Capital Goods** using Tally purchase & fixed-asset ledgers.
   - Isolate prior-FY ITC claimed during the current FY in **Table 6A1** so current-year figures remain clean.
   - Reconcile reversals/ineligible ITC (Table 7; Rule 37/37A/42/43; Sec 17(5)) and verify any `Unavailed CGST/SGST` expense ledgers in Tally.
4. **Table 8 ITC Matching (8A–8F)**:
   - Match **Table 8A (GSTR-2B auto-populated)** against **Table 8B** (ITC claimed on current-FY supplies in GSTR-3B), **Table 8C** (current-FY invoices claimed in Apr–Nov of FY+1), and Tally `INPUT` / `Electronic Credit Ledger` totals.
   - Explain residual differences (`8D = 8A - (8B + 8C)`): ineligible ITC (`8E`), lapsed/unavailed (`8F`), timing differences, or credit notes.
5. **Tax Paid & Cash/Credit Closings (Table 9)**:
   - Reconcile GSTR-3B **Table 6.1** (paid through ITC vs paid in cash: tax, RCM, interest, late fee) against Tally `Electronic Credit Ledger *` debits/credits, `Duties & Taxes`, `Rcm Payable`, and bank/cash challans.
   - Confirm `Electronic Credit Ledger` closing balance in Tally as of `31-Mar` matches the GST Portal closing balance (exact to paise).
6. **HSN Summary (Tables 17 & 18)**:
   - Reconcile GSTR-1 outward HSN summary against Tally sales/stock records; confirm inward HSN requirements based on turnover slab.

---

## 6. Phase 5 — Deliverable & Sign-Off Checklist

Present the reconciliation using the working-paper format in [references/table-mapping.md](./references/table-mapping.md), always reporting:
1. Applicability check (PAN-basis turnover vs ₹2 Cr / ₹5 Cr thresholds + due date).
2. Side-by-side totals (`GSTR-9 Draft` vs `GSTR-1` vs `GSTR-3B` vs `GSTR-2B` vs `Tally Books` vs `Variance`).
3. Month-by-month exception register for any variance, missing/late filing, or RCM difference.
4. Exact proposed figures for every GSTR-9 table before the user edits the portal.
5. Proposed TallyPrime adjustment entries (for explicit user approval only; execute via native tools such as `tally_post_gst_closing_batch` or `tally_create_voucher` with pre/post balance verification).

### Sign-Off Criteria
- [ ] `differenceInOpeningBalances == 0` in TallyPrime Balance Sheet
- [ ] All 12 months of GSTR-1, GSTR-2B, and GSTR-3B accounted for (or gaps explicitly listed)
- [ ] Apr–Nov FY+1 spillover returns checked for Tables 10–13 / 8C
- [ ] Turnover variance explained (`Tally == GSTR-1 == GSTR-3B ± disclosed timing/amendments`)
- [ ] RCM in `Rcm Payable` + freight/GTA ledgers reconciled to GSTR-3B `3.1(d)` & `4(A)(3)` (noting GSTR-2B gap for unregistered GTA)
- [ ] Table 8A (GSTR-2B) reconciled to 8B + 8C + 8E/8F and Tally `Electronic Credit Ledger`
- [ ] Table 9 cash/ITC paid matches GSTR-3B Table 6.1 and `31-Mar` portal Electronic Credit Ledger closing
- [ ] Zero unapproved writes performed on GST Portal or TallyPrime
