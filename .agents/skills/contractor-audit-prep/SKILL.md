---
name: contractor-audit-prep
description: >-
  End-to-end workflow for preparing works/civil contractor books in TallyPrime for
  Indian Income Tax Audit (Sec 44AB) or Presumptive Taxation (Sec 44AD): read-only pre-flight
  safety, prior-year ITR continuity & opening balance reconciliation, bank statement
  truncation checks, 26AS/AIS/GST turnover reconciliation, blanket Cash-suspense bank
  reclassification via tally_reclassify_ledger_batch, and year-end contractor closing adjustments.
---

# Contractor Audit Preparation Skill (TallyPrime & Statutory Reconciliation)

This skill guides AI agents through auditing and preparing works/civil contractor books (e.g., NIC Business Code `06002`) in TallyPrime via `@mcp-bridge/tally-server` (and `@mcp-bridge/chrome-server` for GST portal data). It is designed so an agent can execute a full financial-year (Apr–Mar) readiness review or phased cleanup safely without corrupting live books.

---

## 1. Applicability & Triggers

Use this skill whenever the user asks to:
- Prepare or review a proprietorship, partnership, or entity works/civil contractor's TallyPrime company for **Tax Audit (Sec 44AB)** or **Presumptive Taxation (Sec 44AD)** filing.
- Reconcile prior-year **ITR-4 / ITR-3 (`Schedule BP` / Balance Sheet)** closing balances against current-year TallyPrime opening balances.
- Diagnose and clean up **blanket `Cash` / Suspense bank imports** (where bank debits and credits were imported as Journal vouchers against `Cash`, creating negative `Cash-in-Hand`).
- Reconcile **Form 26AS (Sec 194C / 194N)**, **AIS / TIS (SFT-016 interest, IT refunds)**, **bank statements**, and **GSTR-1 / GSTR-3B / GSTR-2B** turnover and credits.
- Produce a contractor audit-readiness report, missing-documents checklist, or post verified year-end adjustments.

---

## 2. Pre-Flight Safety & Read-Only First Rule

### Mandatory Read-Only Diagnostic Sequence
Before proposing or executing **any** TallyPrime mutation, always run the following read-only tools first:
1. `tally_check_connection` — Verify TallyPrime XML server connectivity and loaded company.
2. `tally_get_companies` — Confirm active company name, `STARTINGFROM`, `ENDINGAT`, and `GUID` (call `tally_select_company` if multiple companies are open).
3. `tally_get_contractor_audit_summary` — Run fast pre-audit health diagnostics (opening balance imbalance, negative `Cash-in-Hand`, Journal/Cash suspense concentration, statutory ledger presence, monthly voucher counts).
4. `tally_get_ledgers` — Inspect all existing ledgers, parent groups, opening/closing balances, PAN, GSTIN, and TDS flags.
5. `tally_get_trial_balance` (with `includeOpening: true`, `includeTransactions: true`, `explode: true`) — Inspect group- and ledger-level Opening, Debit, Credit, and Closing balances.

### Non-Negotiable Guardrails & Deferral Policy
- **Pause on Incomplete Evidence**: Never post mutations, opening adjustments, or bank reclassifications if full-year bank statements (`01-Apr` to `31-Mar`), Form 26AS/AIS, GST returns, or user classification decisions (e.g., business vs. personal accounts, Sec 44AB vs. 44AD election) are missing. Deliver a **reconciliation report + missing-documents request** first and ask the user for confirmation.
- **Native MCP Tools Only**: Never write temporary Python/JS scripts for tasks covered by native MCP tools (`tally_create_distributed_vouchers`, `tally_reclassify_ledger_batch`, `tally_alter_ledger`, `tally_alter_voucher`, `tally_get_ledger_balance`, `tally_find_vouchers`, `chrome_fetch_gstr3b_period`, `chrome_smart_extract`).
- **Protected User Vouchers**: Never modify, overwrite, or delete manually edited vouchers (e.g., **Voucher #134** dated `31-May-2025` for `₹9,314.43`). Automated safety checks reject protected vouchers by `VOUCHERNUMBER` + `DATE`.
- **Section 40A(3) Cash Limit**: Any single-day cash payment/journal involving `Cash` and an expense or creditor ledger must **never exceed ₹10,000.00** per day per payee.
- **Section 269ST Cash Receipt Limit**: Any single-day cash receipt (`Cash` debit) of **₹2,00,000.00 or more** is prohibited and blocked by safety validation.
- **Verification Protocol**: For every ledger/voucher mutation, inspect `tally_get_ledger_balance` before and after and verify:
  $$\text{New Balance} = \text{Old Balance} \pm \text{Aggregate Total}$$

---

## 3. Native MCP Tools Quick Reference

| Phase | Tool Name | Purpose |
| :--- | :--- | :--- |
| **Pre-Flight** | `tally_get_contractor_audit_summary` | Read-only audit diagnostics: opening diff, negative cash, suspense concentration, statutory ledgers, monthly counts. |
| **Pre-Flight / Recon** | `tally_get_ledgers`, `tally_get_groups`, `tally_get_trial_balance` | Full COA inventory with normalized `Dr`/`Cr` opening, period totals, closing balances, PAN/GSTIN/TDS metadata. |
| **Pre-Flight / Recon** | `tally_get_balance_sheet`, `tally_get_profit_and_loss`, `tally_get_daybook` | Structured BS (`assets`, `liabilities`, `differenceInOpeningBalances`), P&L (`income`, `expenses`, `netProfitOrLoss`), and range Daybook. |
| **Voucher Inspection** | `tally_find_vouchers`, `tally_get_voucher`, `tally_get_ledger_monthly_summary` | Fast search by ledger/type/date/narration (`limit`/`offset` supported), full single-voucher inspection, and month-wise summary. |
| **Phase 1 (COA/Opening)** | `tally_create_group`, `tally_create_ledger`, `tally_alter_ledger` | Create subgroups (e.g., `TDS Receivable` under `Current Assets`) and missing statutory/loan/expense ledgers; update opening balances, parent groups, PAN, GSTIN, or TDS flags. |
| **Phase 4 (Cleanup)** | `tally_reclassify_ledger_batch` | Reclassify blanket `Cash` contra lines on imported bank vouchers (both `debit` & `credit` sides) while preserving `BANKALLOCATIONS.LIST`. |
| **Phase 5 (Adjustments)** | `tally_create_voucher`, `tally_alter_voucher`, `tally_post_gst_closing_batch` | Post verified year-end accrual, WIP, TDS, GST, loan interest, and depreciation entries. |
| **GST Portal** | `chrome_fetch_gstr3b_period`, `chrome_smart_extract` | Extract GSTR-3B summaries & Table 6.1 payment matrix directly from GST Portal via CDP. |

---

## 4. Phase 1 — Prior Year Continuity & Opening Balance Reconciliation

**Objective**: Ensure the current FY opening Trial Balance (`01-Apr`) reconciles 100% with the previous year's filed ITR (`ITR-4` / `ITR-3` `Schedule BP` / Balance Sheet) and actual bank/loan statements as of `31-Mar` of the prior year.

### Step-by-Step Procedure
1. **Extract Prior-Year Closing Figures**:
   - Read prior-year ITR JSON/PDF (`Schedule BP` `FinPartOfBuss` for ITR-4, or `PART A-BS` for ITR-3), computation of income, and Form 26AS.
   - Check prior-year closing: `CashInHand`, `BalWithBanks`, `FixedAssets`, `Inventories` (WIP/Stock), `SundryDebtors`, `TDS Refund Receivable` (26AS TDS minus tax payable if refund was received in the current FY), `CapitalAccount`, `SecuredLoans` (e.g., vehicle/machinery loans), `UnSecuredLoans` (gold loans, OD), and `SundryCreditors`.
   - **Common ITR-4 Pitfall**: ITR-4 filers frequently report `BalWithBanks: 0` or omit vehicle/gold loans in `Schedule BP` despite holding active bank balances as on `31-Mar`. Always verify `Schedule BP` against actual `31-Mar` bank statement closing balances and loan statements; flag any omitted opening bank/loan/capital figure for user confirmation before adjusting `Capital Account`.
2. **Compare Against Tally Opening Trial Balance**:
   - Inspect `tally_get_trial_balance` (`includeOpening: true`) and `tally_get_balance_sheet`.
   - Verify:
     - `Total Opening Dr == Total Opening Cr` (`Difference in Opening Balances == 0`).
     - `Cash-in-Hand` opening equals prior-year `CashInHand` (and is $\ge 0$).
     - Every bank ledger opening equals the `31-Mar` closing balance on that bank's statement.
     - Prior-year TDS refund received in the current FY (e.g., principal + Sec 244A interest) is tracked cleanly (`Income Tax Refund Receivable` opening vs. `Interest on Income Tax Refund` in current FY).
3. **Apply Opening Corrections Safely (Only After User Confirmation)**:
   - Create any missing balance-sheet ledgers via `tally_create_ledger` (e.g., `Capital Account`, `Income Tax Refund Receivable`, `Car Loan`).
   - Update opening balances or statutory metadata via `tally_alter_ledger` (**always preview with `dryRun: true` first**, even though `dryRun` defaults to `false`).
   - **Sign Convention Rule for `tally_alter_ledger`**: Pass `openingBalance` as a non-negative number (`>= 0`) paired with `openingBalanceType: "Dr" | "Cr"`. The tool automatically converts `"Dr"` to negative XML `<OPENINGBALANCE>` and `"Cr"` to positive XML `<OPENINGBALANCE>` and verifies the altered balance post-import.
   ```json
   {
     "ledgerName": "Cash",
     "openingBalance": 3500,
     "openingBalanceType": "Dr",
     "dryRun": true
   }
   ```

---

## 5. Phase 2 — Bank Statement Completeness & Silent PDF Truncation Check

**Objective**: Confirm that every bank/OD/loan account active in AIS or Tally has complete, unbroken transaction coverage from `01-Apr` to `31-Mar` before trusting any Tally balance.

### Silent PDF Truncation & Split-Statement Checks
Bank portal PDF exports and Excel converters frequently truncate large annual statements silently (for example, stopping mid-day at row `1,545` even though the PDF header claims `"01-04-2025 to 31-03-2026"`). Always perform these four checks on **every** bank account:
1. **Header vs. Last Row Date Check**: Compare the statement header's stated end date (`31-Mar-YYYY`) against the actual date of the **last transaction row** and the closing balance date.
2. **Transaction Count & Summary Check**: Reconcile `Debit Count + Credit Count` and `Total Debits` / `Total Credits` on the PDF summary page against the extracted Excel/CSV/Tally import rows.
3. **Opening + Net = Closing Identity**: Verify mathematically for each bank statement:
   $$\text{Opening Balance} + \text{Total Credits (Deposits)} - \text{Total Debits (Withdrawals)} = \text{31-Mar Closing Balance}$$
4. **Tally Bank Balance vs. Statement Closing Check**: Compare `tally_get_ledger_balance` as on `31-Mar` for each bank ledger against the full-year statement's `31-Mar` closing balance.
   - Any variance indicates missing tail transactions, duplicate rows, reversed Dr/Cr signs during import, or missing mid-year pages.
   - Also cross-check **all** bank accounts listed in **AIS (SFT-016 Savings Interest)** and **Form 26AS (Sec 194N)**; request missing passbooks/statements for any secondary/dormant accounts before finalizing books.

---

## 6. Phase 3 — Turnover, Sec 44AB vs 44AD Threshold & 26AS/AIS Reconciliation

**Objective**: Determine the applicable audit/filing regime and reconcile statutory third-party data (`26AS`, `AIS`, `GSTR-1/3B`) against bank credits.

### 1. Reconcile Form 26AS & AIS Against Bank Credits
- **Sec 194C (Contract Receipts)**: Tabulate party-wise gross receipts and TDS deducted in Form 26AS (`Part A`). Match against NEFT/RTGS/cheque credits in all bank accounts.
  - Explain any variance (`Bank Credits` vs `26AS Net = Gross - TDS`): common causes in works contracts include **GST charged on RA bills** (TDS u/s 194C is deducted on the *excluding-GST* value if GST is shown separately on invoice), **prior-year retention/debtor recoveries**, **mobilization advances**, or **unbooked March RA bills** where client deducted 194C on `31-Mar` (`accrual`) but paid in April.
- **Sec 194N / 194NF (Cash Withdrawal TDS)**: Reconcile any `194N`/`194NF` entries in 26AS (`2%` or `5%` on cash withdrawals exceeding ₹20L/₹1Cr depending on 3-year ITR filing status) against ATM/self-cheque cash withdrawals in the bank statement. Book TDS deducted as `TDS Receivable u/s 194N` (`Current Assets`) rather than netting it off or losing the tax credit.
- **AIS SFT-016 (Bank/PO Interest) & IT Refund (Part B4)**:
  - Compare AIS savings/FD interest across **all** bank accounts against actual quarterly bank credits.
  - Split any Income Tax Refund received (`AIS Part B4`) into **Principal Refund** (against `Income Tax Refund Receivable` / `Capital Account`) and **Interest u/s 244A** (under `Indirect Incomes`).

### 2. Reconcile GST Turnover (`GSTR-1` / `GSTR-3B`)
- If the contractor is GST-registered (or crossed threshold turnover), pull `GSTR-3B` / `GSTR-1` via `chrome_fetch_gstr3b_period` / `chrome_smart_extract` or exported portal JSON/PDFs.
- Reconcile **Taxable Value (GSTR-1 / GSTR-3B Table 3.1(a))** against **26AS Sec 194C Gross Receipts** and **Contract Revenue in P&L**.
- Confirm GST registration requirement if aggregate turnover exceeds threshold (₹20L services / ₹40L goods; works contract is treated as a **supply of service** under Schedule II of CGST Act -> **₹20L threshold**, or ₹10L in special category states).

### 3. Evaluate Sec 44AB (Tax Audit) vs. Sec 44AD (Presumptive)
Evaluate and document the exact turnover & cash-transaction tests before finalizing the books:
- **Sec 44AD Eligibility & Ceiling**:
  - Standard turnover cap: **₹2 Crore**; enhanced cap: **₹3 Crore** *only if* cash receipts do not exceed **5% of total gross receipts** during the FY.
  - **Sec 44AD(4) 5-Year Lock-In Trap**: If the assessee opted for Sec 44AD in any earlier year and declares profit **below** 8%/6% in a subsequent eligible year (within 5 years), they lose Sec 44AD eligibility for the next **5 assessment years** and trigger mandatory Tax Audit u/s **44AB(e)** if total income exceeds the basic exemption limit.
- **Sec 44AB(a) Mandatory Tax Audit Threshold**:
  - Standard business audit threshold: **₹1 Crore**.
  - Enhanced **₹10 Crore** threshold applies *only if* **both**:
    1. Aggregate **cash receipts** $\le 5\%$ of total receipts during the FY; **AND**
    2. Aggregate **cash payments** $\le 5\%$ of total payments during the FY.
  - **Contractor Warning**: Heavy ATM/self-cheque withdrawals (`Cash` drawings/site labour payouts) or unsubstantiated cash payments frequently breach the **5% cash payment limit**, bringing turnover above ₹1 Cr directly under **mandatory Sec 44AB(a) Tax Audit** (Form 3CB-3CD).

---

## 7. Phase 4 — Reclassifying Blanket `Cash` / Suspense Bank Imports

**Objective**: Eliminate negative `Cash-in-Hand` and classify every imported bank transaction into its true accounting bucket without altering bank balances or breaking `BANKALLOCATIONS.LIST`.

### Classification Buckets for Contractor Bank Statements
Before executing any batch, map every `Cash` contra transaction into one of these explicit buckets:

| Direction in Bank | Typical Narration / Pattern | Target Ledger & Group | Statutory / Audit Check |
| :--- | :--- | :--- | :--- |
| **Bank Deposit (`Dr Bank / Cr Cash`)** | NEFT/RTGS from principal/clients (e.g., `WF Kaivalya`, `Warrier`) | Client Debtor / `Contract Receipts` (or `Mobilization Advance`) | Reconcile against 26AS 194C gross & GST invoice value. |
| **Bank Deposit / Withdrawal (`Bank <-> Bank`)** | NEFT/IMPS/UPI between assessee's own bank accounts | `Contra` / counterparty Bank Ledger | Must net to zero across both banks; never book as revenue or expense. |
| **Bank Withdrawal (`Dr Cash / Cr Bank`)** | ATM withdrawals, Self-cheques (`ATM WDL`, `CASH CHQ`) | **`Cash`** (keep as genuine Cash withdrawal; consider re-typing to `Contra` if needed) | Track against genuine site cash disbursements; check Sec 194N TDS threshold & 5% cash limit u/s 44AB(a). |
| **Bank Withdrawal (`Dr Party/Exp / Cr Bank`)** | NEFT/RTGS/Cheque to subcontractors, earthmovers, material suppliers | Subcontractor / Supplier (`Sundry Creditors` or `Direct Expenses`) | **Sec 194C**: Flag if single payment $> ₹30,000$ or FY aggregate $> ₹1,00,000$ without TDS deduction. **Sec 40A(3)**: Ensure no cash expense $> ₹10,000$/day. |
| **Bank Withdrawal (`Dr Loan / Cr Bank`)** | Auto-debit / ECS / `DIRECT DR` for Car Loan, Equipment Loan, Gold Loan | `Car Loan` / `Term Loan` (`Loans (Liability)`) | Split total EMI into **Principal** (reduces loan liability) and **Interest** (`Indirect/Direct Expense`) per bank amortization schedule. |
| **Bank Withdrawal (`Dr Card / Cr Bank`)** | Credit card bill payments (`AUTOPAY`, `CC PAYMENT`) | `Credit Card Payable` (or `Drawings` if personal) | Do **not** expense the card payment directly if underlying card bills contain personal expenses or GST-eligible business purchases; vouch underlying statement. |
| **Bank Withdrawal / Deposit (Personal)** | Family transfers, personal UPI, retail/non-contract inflows | `Drawings` / `Capital Account` (or separate business ledger if distinct business) | Confirm with assessee whether retail/QR inflows belong to a separate business (e.g., canteen/shop) or personal funds. |

### Safe Batch Execution via `tally_reclassify_ledger_batch`
Use `tally_reclassify_ledger_batch` (never `tally_alter_voucher` `ledgerReplacementBatch` for bank-allocated or multi-month/debit-side entries):
- **Key Capabilities**:
  - Handles **both** `"debit"` (`Dr Cash / Cr Bank`) and `"credit"` (`Dr Bank / Cr Cash`) sides in the same or separate batches.
  - Supports **multi-month date ranges** within a single Indian Financial Year (`Apr 01` to `Mar 31`, e.g., `20250401` to `20260331`).
  - Preserves existing `BANKALLOCATIONS.LIST` XML on the counterparty bank line intact, ensuring the bank ledger's balance never shifts.
  - Enforces exact `masterId`, `expectedAlterId`, `date`, `voucherNumber`, `amount`, no duplicate `masterId`s, protection of **Voucher #134**, `expectedTotal`, and optimistic `expectedBalances` locking across `fromLedger`, `counterpartyBankLedger`, and every `toLedger`.
  - Checks **Sec 40A(3)** (`> ₹10,000` cash expense) and **Sec 269ST** (`>= ₹2,00,000` cash receipt) rules.
- **Mandatory Dry-Run & Verification Workflow**:
  1. **Limit per batch**: Maximum **`100` vouchers** per call (`vouchers.maxItems: 100`). Split larger months/categories into sequential batches of $\le 100$.
  2. **Always preview first (`dryRun: true`, which is the default)**:
     ```json
     {
       "fromLedger": "Cash",
       "counterpartyBankLedger": "State Bank of India",
       "fromDate": "20250401",
       "toDate": "20260331",
       "dryRun": true,
       "expectedTotal": 428000,
       "expectedBalances": {
         "Cash": 87358.39,
         "State Bank of India": -159601.47,
         "WF Kaivalya Holistic Pvt Ltd": 0
       },
       "vouchers": [
         {
           "masterId": "101",
           "date": "20250502",
           "voucherNumber": "12",
           "expectedAlterId": "55",
           "amount": 428000,
           "toLedger": "WF Kaivalya Holistic Pvt Ltd",
           "side": "credit",
           "narrationAppend": "[26AS-194C matched]"
         }
       ]
     }
     ```
     *(Note: In `expectedBalances`, follow the tool's signed rupee convention: negative for Debit, positive for Credit, matching `tally_get_ledger_balance`.)*
  3. **Execute (`dryRun: false`)** only after inspecting the preview and confirming zero preflight warnings/errors.
  4. **Never Blindly Auto-Retry (`retrySafe: false`)**: Tally `Import Data` batches are non-atomic. If a batch fails mid-way or times out, inspect `tally_find_vouchers` and `tally_get_ledger_balance` for all affected ledgers before constructing a new batch with only the remaining unaltered vouchers.

---

## 8. Phase 5 — Year-End Contractor Adjustments & Audit Sign-Off Checklist

After all bank statements are completely imported and reclassified, post verified `31-Mar` closing journal entries (via `tally_create_voucher` / `tally_post_gst_closing_batch`) for:

1. **Revenue, Accrued TDS & Unbilled / Retention Adjustments**:
   - **Accrued Contract Revenue & TDS 194C**: Ensure `Contract Receipts` (excluding GST) matches certified RA bills; book `Dr. TDS Receivable 194C` against `Cr. Client / Contract Receipts` for any TDS deducted by clients in 26AS not yet accounted.
   - **Sec 194N TDS**: Book `Dr. TDS Receivable 194N` against `Cr. Capital Account / Bank` (if deducted directly from bank account) so full tax credit is claimed in ITR.
   - **Retention Money & Unbilled Revenue (AS 7 / ICDS III)**: Record retention receivables held by principals separately under `Current Assets` (`Retention Money Receivable`) and recognize work-in-progress / unbilled revenue per percentage-of-completion or certified measurement book.
2. **Closing Work-in-Progress (WIP) & Site Material Stock**:
   - Value closing unused cement, steel, aggregates, and uncertified site WIP as on `31-Mar` (`at lower of cost or NRV`) and book closing stock/WIP so gross margin reflects true contract cost.
3. **Subcontractor & Expense Accruals + Statutory Compliance**:
   - Account for `31-Mar` payable labour/subcontractor bills (`Sundry Creditors` / `Outstanding Expenses`).
   - Verify **Sec 194C TDS Payable** on subcontractor/labour-contract payments exceeding `₹30,000` single or `₹1,00,000` aggregate in the FY (`1%` individual/HUF, `2%` others); flag any non-deduction for **30% disallowance u/s 40(a)(ia)**.
   - Verify **Sec 40A(3)** compliance across all `Cash` payments (`<= ₹10,000` per day per payee).
4. **GST Reconciliation & Year-End Closing (`GSTR-1`, `GSTR-3B`, `GSTR-2B`)**:
   - Reconcile `GSTR-1` outward supplies vs. `Contract Receipts` in P&L.
   - Reconcile `Input CGST/SGST/IGST` in books vs. `GSTR-2B` eligible ITC and `Table 4` / `Table 6.1` of `GSTR-3B` (use `tally_post_gst_closing_batch` / `tally_post_gst_month_closing` for monthly set-offs).
   - Check **Reverse Charge Mechanism (RCM)** liability on GTA/freight or notified services.
5. **Fixed Assets, Loans & Section 32 Depreciation**:
   - Capitalize vehicles (e.g., Car bought on loan), site machinery, centering/shuttering materials, and tools under `Fixed Assets`; record **Sec 32 Income Tax WDV Depreciation** (`15%` plant/machinery/motor cars, `40%` computers, half-rate if put to use `< 180 days` after `03-Oct`).
   - Reconcile `31-Mar` closing principal of Car Loan / Machinery Loan / Gold Loans against bank loan confirmation certificates, and book accrued interest up to `31-Mar`.
6. **Final Verification Protocol**:
   - Re-run `tally_get_contractor_audit_summary`, `tally_get_trial_balance`, `tally_get_balance_sheet`, and `tally_get_profit_and_loss`.
   - Confirm:
     - `Difference in Opening Balances == 0`
     - `Cash-in-Hand` closing balance $\ge 0$ (no negative cash on any date of the year; check via `tally_get_ledger_monthly_summary`)
     - Every bank ledger closing == `31-Mar` bank statement closing
     - `New Balance = Old Balance +/- Aggregate Total` verified on every mutated ledger.

---

### Contractor Audit Sign-Off Checklist

| # | Audit Domain | Mandatory Verification Item | Pass Criteria |
| :-: | :--- | :--- | :--- |
| 1 | **Opening Continuity** | Prior-year ITR `Schedule BP` / BS vs. Tally `01-Apr` Opening | `Opening Dr == Opening Cr`; `Diff in Opening == 0`; Bank & Cash openings verified. |
| 2 | **Bank Completeness** | All AIS/active banks have `01-Apr` to `31-Mar` unbroken txns | No silent PDF truncation; `Opening + Cr - Dr == 31-Mar Closing`; matches Tally. |
| 3 | **Cash & Suspense** | Blanket `Cash` contra lines reclassified; no negative daily cash | `Cash` monthly & closing $\ge 0$; `Journal` suspense cleared; `BANKALLOCATIONS` intact. |
| 4 | **Turnover & 26AS/AIS** | `194C` receipts, `194N` TDS, AIS interest & IT refund reconciled | Contract revenue + GST + advances tie out to 26AS & bank credits; all TDS booked. |
| 5 | **Subcontractors & 40A(3)** | Sec 194C TDS & Sec 40A(3) `₹10,000` cash limit checked | No cash expense $> ₹10,000$/day; 194C deducted or 40(a)(ia) exposure flagged. |
| 6 | **GST Compliance** | `GSTR-1`, `GSTR-3B`, `GSTR-2B`, and RCM reconciled to books | Outward tax, ITC, and Electronic Cash/Credit Ledger closing balances match portal. |
| 7 | **44AB vs 44AD Regime** | Turnover (`₹1Cr/₹10Cr` vs `₹2Cr/₹3Cr`), 5% cash rule & 44AD(4) tested | Written audit applicability determination (Tax Audit Form 3CB-3CD vs ITR-4). |
| 8 | **Year-End Closing** | Closing WIP/Stock, Retention, Loan Interest, Sec 32 Depreciation | P&L gross/net margin reasonable; Balance Sheet tallies (`Diff == 0`). |
