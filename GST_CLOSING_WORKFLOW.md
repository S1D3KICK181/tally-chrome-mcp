# 📘 GST Month-End Closing & TallyPrime Automation Guide

This guide documents the complete accounting architecture, GST Portal data extraction rules, TallyPrime XML import conventions, and MCP tooling for automating monthly GST closing journal entries in **TallyPrime**.

---

## 📑 Table of Contents
1. [Architecture Overview](#1-architecture-overview)
2. [The Standard 4-Voucher Month-End Closing Lifecycle](#2-the-standard-4-voucher-month-end-closing-lifecycle)
3. [GSTR-3B to Tally Ledger Mapping Matrix](#3-gstr-3b-to-tally-ledger-mapping-matrix)
4. [TallyPrime Double-Entry XML Specifications](#4-tallyprime-double-entry-xml-specifications)
5. [GST Portal Navigation & CDP Best Practices](#5-gst-portal-navigation--cdp-best-practices)
6. [MCP Tooling Reference](#6-mcp-tooling-reference)
7. [Step-by-Step Execution Playbook for Any Month / Quarter](#7-step-by-step-execution-playbook-for-any-month--quarter)
8. [Historical Reference: FY 2025-26 (Q1 & Q2 Complete Register)](#8-historical-reference-fy-2025-26-q1--q2-complete-register)

---

## 1. Architecture Overview

```mermaid
flowchart TD
    A[GST Portal - Chrome CDP] -->|Extract Table 3.1, 4, 5.1, 6.1| B[MCP Chrome Bridge]
    B -->|Normalized Financial JSON| C[Agent / Automation Engine]
    C -->|Calculate 4 Closing Entries| D[MCP Tally Bridge]
    D -->|Post TDL XML via HTTP Port 9000| E[TallyPrime Company Ledger]
    E -->|Balanced Balance Sheet & Duties| F[Reconciled Accounts]
```

* **GST Portal (Chrome)**: Source of truth for filed GSTR-3B tax figures (Eligible ITC, Inward RCM, Outward Tax Liability, Set-off via ITC, and Cash Paid).
* **TallyPrime (Port 9000)**: Target accounting software holding `INPUT`, `OUTPUT`, `Electronic Credit Ledger`, `RCM Payable`, and `Cash` accounts.
* **MCP Bridge (`@mcp-bridge/chrome-server` & `@mcp-bridge/tally-server`)**: The bidirectional interface handling automated extraction, calculation, and posting.

---

## 2. The Standard 4-Voucher Month-End Closing Lifecycle

At the end of every calendar month (dated the last day of the month, e.g., `30-Apr`, `31-May`, `30-Jun`, `31-Jul`, `31-Aug`, `30-Sep`), exactly **4 Journal Vouchers** must be recorded in TallyPrime:

### 🔹 Voucher 1: Eligible ITC Claim (Transfer to Credit Ledger)
* **Source:** GSTR-3B **Table 4 (Eligible ITC)**
* **Purpose:** Transfers input tax credit accumulated on purchases from the interim `INPUT` accounts to the statutory `Electronic Credit Ledger`.
* **Accounting Entry:**
  ```text
  Dr. Electronic Credit Ledger CGST   [Table 4 CGST]
  Dr. Electronic Credit Ledger SGST   [Table 4 SGST]
  Dr. Electronic Credit Ledger IGST   [Table 4 IGST (if any)]
      Cr. INPUT CGST                  [Table 4 CGST]
      Cr. INPUT SGST                  [Table 4 SGST]
      Cr. INPUT IGST                  [Table 4 IGST (if any)]
  ```
* **Narration:** `Being transfer of eligible ITC claimed in GSTR-3B Table 4 for <Month Year> to Electronic Credit Ledger`

---

### 🔹 Voucher 2: Inward Reverse Charge (RCM) Accrual
* **Source:** GSTR-3B **Table 3.1(d) (Inward supplies liable to reverse charge)**
* **Purpose:** Recognizes inward RCM liability as a payable to the Government while simultaneously claiming eligible input tax credit into `INPUT` accounts.
* **Accounting Entry:**
  ```text
  Dr. INPUT CGST                      [Table 3.1d CGST]
  Dr. INPUT SGST                      [Table 3.1d SGST]
  Dr. INPUT IGST                      [Table 3.1d IGST (if any)]
      Cr. RCM Payable                 [Total RCM Tax (CGST + SGST + IGST)]
  ```
* **Narration:** `Being inward reverse charge GST liability and ITC booked for <Month Year> as per GSTR-3B Table 3.1(d)`

---

### 🔹 Voucher 3: Outward Output Tax Set-off against Credit Ledger
* **Source:** GSTR-3B **Table 6.1 (Payment of tax – Paid through ITC / Cash)**
* **Purpose:** Sets off sales output tax liability (`OUTPUT CGST/SGST/IGST`) against the accumulated `Electronic Credit Ledger` balance. Any excess liability that cannot be covered by ITC is credited to `GST Payable`.
* **Accounting Entry:**
  ```text
  Dr. OUTPUT CGST                     [Table 3.1a / 6.1 Output CGST]
  Dr. OUTPUT SGST                     [Table 3.1a / 6.1 Output SGST]
  Dr. OUTPUT IGST                     [Table 3.1a / 6.1 Output IGST]
      Cr. Electronic Credit Ledger CGST   [Table 6.1 Col 9 / 10 Paid via ITC]
      Cr. Electronic Credit Ledger SGST   [Table 6.1 Col 9 / 10 Paid via ITC]
      Cr. GST Payable                     [Table 6.1 Col 12 Paid in Cash (if any)]
  ```
* **Narration:** `Being set off of <Month Year> output tax liability against Electronic Credit Ledger as per GSTR-3B Table 6.1`

---

### 🔹 Voucher 4: Government Statutory Dues Cash Settlement
* **Source:** GSTR-3B **Table 6.1 (Paid through Cash)**
* **Purpose:** Records the payment of statutory government dues (RCM cash dues, late filing fees, interest penalties) settled in cash via the GST PMT-06 challan.
* **Accounting Entry:**
  ```text
  Dr. RCM Payable                     [Table 6.1 Col 13 RCM Cash Paid]
  Dr. Late Fee Payable CGST           [Table 6.1 Col 17 Central Late Fee Paid]
  Dr. Late Fee Payable SGST           [Table 6.1 Col 17 State Late Fee Paid]
  Dr. Interest Payable                [Table 6.1 Col 15 Interest Paid in Cash (if any)]
  Dr. GST Payable                     [Table 6.1 Col 12 Output Tax Cash Paid (if any)]
      Cr. Cash / Bank                 [Table 6.1 Total Cash Paid via Challan]
  ```
* **Narration:** `Being payment of RCM GST, late fees, and interest in cash via GSTR-3B challan for <Month Year>`

> [!IMPORTANT]
> **Authoritative Source Rule**: Always extract settlement figures directly from **Table 6.1 (*Payment of tax*)**:
> - **Columns 8, 9, 10**: Actual Output Tax set off against ITC (Voucher 3).
> - **Column 13**: Actual RCM Tax paid in Cash (Voucher 4).
> - **Column 17**: Actual Late Fee paid in Cash (Voucher 4).
> - **Column 15**: Actual Interest paid in Cash (Voucher 4).
> Do not use Tile 5.1 dashboard cards as they may show auto-calculated interest estimates that were not actually declared or paid in Table 6.1.

---

## 3. GSTR-3B to Tally Ledger Mapping Matrix

### 📌 Table 6.1 Column-by-Column Authoritative Mapping:

| Column No. | Column Header in Table 6.1 | Source Type | Target Tally Ledger | Entry Type |
| :---: | :--- | :--- | :--- | :---: |
| **Col 8** | *Paid through ITC (Integrated Tax)* | Credit Set-off | `Electronic Credit Ledger IGST` | **Credit** (Vch 3) |
| **Col 9** | *Paid through ITC (Central Tax)* | Credit Set-off | `Electronic Credit ledger CGST` | **Credit** (Vch 3) |
| **Col 10** | *Paid through ITC (State/UT Tax)* | Credit Set-off | `Electronic Credit ledger SGST` | **Credit** (Vch 3) |
| **Col 12** | *Other than reverse charge Tax paid in Cash* | Cash Tax | `GST Payable` / `Cash` | **Debit / Credit** (Vch 4) |
| **Col 13** | *Reverse charge Tax to be paid in Cash* | RCM Cash | `RCM Payable` | **Debit** (Vch 4) |
| **Col 15** | *Interest to be paid in cash* | Interest Paid | `Interest Payable` | **Debit** (Vch 4) |
| **Col 17** | *Late Fee to be paid in cash* | Late Fee Paid | `Late Fee Payable Cgst` / `Sgst` | **Debit** (Vch 4) |
| **Total** | *Total Cash Paid via Challan* | Total Cash | `Cash` / Bank Account | **Credit** (Vch 4) |

---

### 📋 General GSTR-3B to Tally Ledger Reference:

| GSTR-3B Section | Description | Tally Ledger Account | Group in Tally |
| :--- | :--- | :--- | :--- |
| **Table 3.1(a)** | Outward Taxable Supplies | `OUTPUT CGST` / `OUTPUT SGST` | Duties & Taxes |
| **Table 3.1(d)** | Inward supplies (Reverse Charge) | `RCM Payable` | Current Liabilities / Duties |
| **Table 4(A)** | Eligible ITC (Purchases/Services) | `INPUT CGST` / `INPUT SGST` | Duties & Taxes |
| **Table 4 Balance** | Claimed Credit in Portal | `Electronic Credit Ledger Cgst` / `Sgst` | Current Assets / Bank/Cash |
| **Table 6.1 (Col 17)** | Central / State Late Fees Paid | `Late Fee Payable Cgst` / `Sgst` | Indirect Expenses / Liabilities |
| **Table 6.1 (Col 15)** | Interest Paid in Cash | `Interest Payable` | Indirect Expenses / Liabilities |
| **Table 6.1 (Total)** | Total Paid through Cash | `Cash` or Bank Account | Cash-in-hand / Bank Accounts |

---

## 4. TallyPrime Double-Entry XML Specifications

When posting vouchers to TallyPrime over XML HTTP (Port 9000), strict TDL formatting rules apply:

### ⚠️ Critical Rule: Debit & Credit Amount Signs in Tally XML
* **Debit Entry (`Dr`):** Must specify negative amount (`-5703.28`) with `<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`.
* **Credit Entry (`Cr`):** Must specify positive amount (`5703.28`) with `<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>`.

### Standard Import XML Template:
```xml
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>All Masters</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>Company Name</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="Journal" ACTION="Create" OBJVIEW="Accounting Voucher View">
            <DATE>YYYYMMDD</DATE>
            <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>
            <NARRATION>Your Narration Here</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Debit Ledger Name</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-5703.28</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Credit Ledger Name</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>5703.28</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>
```

---

## 5. GST Portal Navigation & CDP Best Practices

1. **SPA Session Preservation:**
   * Do **NOT** use `page.goto('https://return.gst.gov.in/returns/auth/dashboard')` from external domains. Direct cross-origin navigation resets Angular session state causing `Access Denied`.
   * Use in-page UI buttons (`RETURN DASHBOARD`, `FILE RETURNS`, or header navigation `Dashboard > Returns`) to transition between screens seamlessly.

2. **Popup Modal Dismissal:**
   * GSTR-3B displays informational modals on opening (e.g. system generated summaries).
   * Call `chrome_dismiss_modals` (or simulate `Escape` key + close buttons) before reading tiles.

3. **Re-authentication Workflow:**
   * If session times out, navigate to `https://services.gst.gov.in/services/login`.
   * Pre-fill `#username`, screenshot `#imgCaptcha` for the user, and resume upon confirmation.

---

## 6. MCP Tooling Reference

### In `@mcp-bridge/tally-server`:
* `tally_post_gst_closing_batch`: Validates the planned month-end journals, posts them sequentially, stops on failure, and reports results and balance verification. Partial posting is possible; inspect the result before retrying.
  ```json
  {
    "monthDate": "20250731",
    "monthName": "July 2025",
    "itcClaim": { "cgst": 5703.28, "sgst": 5703.28 },
    "rcmInward": { "cgst": 432.0, "sgst": 432.0, "totalRcmPayable": 864.0 },
    "outputSetOff": { "cgst": 5223.0, "sgst": 5223.0 },
    "cashSettlement": { "rcmCash": 864.0, "lateFeeCgst": 100.0, "lateFeeSgst": 100.0, "interest": 2.0, "totalCash": 1066.0 }
  }
  ```
* `tally_get_vouchers_by_type`: Query all vouchers of a type (e.g. `voucherType: "Journal"`) for a date range (`fromDate`, `toDate`).
* `tally_get_ledger_vouchers`: Get detailed transactions for a specific ledger (`ledgerName: "INPUT CGST"`).
* `tally_execute_tdl_xml`: Send raw custom TDL XML queries to Tally.

### In `@mcp-bridge/chrome-server`:
* `chrome_extract_gstr3b_data`: Directly extracts normalized financial numbers from open GSTR-3B summary.
* `chrome_extract_tables`: Extracts all HTML tables/grids on the page into structured JSON.
* `chrome_click_by_text`: Clicks any button or panel matching target visible text.
* `chrome_dismiss_modals`: Closes any open dialogs or overlays.

---

## 7. Step-by-Step Execution Playbook for Any Month / Quarter

To close any future month (e.g., October 2025, November 2025, etc.):

1. **Open & Navigate Chrome to GSTR-3B:**
   * In Returns Dashboard, select **Financial Year**, **Quarter**, and **Month**.
   * Click **`SEARCH`** $\rightarrow$ Click **`VIEW GSTR3B`**.
2. **Extract GSTR-3B Figures:**
   * Call `chrome_extract_gstr3b_data` or read tiles:
     * $T_4$ = Table 4 Eligible ITC (`CGST`, `SGST`, `IGST`).
     * $RCM$ = Table 3.1(d) Inward Reverse Charge.
     * $Out$ = Table 6.1 Set-off via ITC.
     * $Cash$ = Table 6.1 Cash Paid (Breakdown of RCM + Late Fees + Interest).
3. **Execute Batch Posting in Tally:**
   * Call `tally_post_gst_closing_batch` with the extracted numbers.
4. **Verify Ledger Balances in Tally:**
   * Call `tally_get_vouchers_by_type` for the month date range.
   * Confirm that `Duties & Taxes` and `Cash` match the return exactly with 0 discrepancy.

---

## 8. Historical Reference: FY 2025-26 (Q1 & Q2 Complete Register)

| Vch No | Date | Month | Type | Main Debit Entries | Main Credit Entries | Total (₹) |
| :---: | :---: | :---: | :---: | :--- | :--- | :---: |
| **V1** | 30-Apr-2025 | April 2025 | Output Set-off | `OUTPUT CGST/SGST (₹8,022 x 2)` | `Credit Ledger (₹7,279 x 2) + GST Payable (₹1,486)` | ₹16,044.00 |
| **V2** | 30-Apr-2025 | April 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹7,279.14 x 2)` | `INPUT CGST/SGST (₹7,279.14 x 2)` | ₹14,558.28 |
| **V3** | 30-Apr-2025 | April 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V4** | 30-Apr-2025 | April 2025 | Cash Payment | `RCM (₹864) + Late Fee (₹25 x 2)` | `Cash (₹914)` | ₹914.00 |
| **V5** | 30-May-2025 | May 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹14,779.14 x 2)` | `INPUT CGST/SGST (₹14,779.14 x 2)` | ₹29,558.28 |
| **V6** | 30-May-2025 | May 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V7** | 30-May-2025 | May 2025 | Cash Payment | `RCM (₹864) + Late Fee (₹425 x 2) + Int (₹20)` | `Cash (₹1,734)` | ₹1,734.00 |
| **V8** | 31-May-2025 | May 2025 | Output Set-off | `OUTPUT CGST/SGST (₹8,977 x 2)` | `Credit Ledger CGST/SGST (₹8,977 x 2)` | ₹17,954.00 |
| **V9** | 30-Jun-2025 | June 2025 | Output Set-off | `OUTPUT CGST/SGST (₹11,196 x 2)` | `Credit Ledger CGST/SGST (₹11,196 x 2)` | ₹22,392.00 |
| **V10** | 30-Jun-2025 | June 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹12,192.40 x 2)` | `INPUT CGST/SGST (₹12,192.40 x 2)` | ₹24,384.80 |
| **V11** | 30-Jun-2025 | June 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V12** | 30-Jun-2025 | June 2025 | Cash Payment | `RCM (₹864) + Late Fee (₹25 x 2)` | `Cash (₹914)` | ₹914.00 |
| **V13** | 31-Jul-2025 | July 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹5,703.28 x 2)` | `INPUT CGST/SGST (₹5,703.28 x 2)` | ₹11,406.56 |
| **V14** | 31-Jul-2025 | July 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V15** | 31-Jul-2025 | July 2025 | Output Set-off | `OUTPUT CGST/SGST (₹5,223 x 2)` | `Credit Ledger CGST/SGST (₹5,223 x 2)` | ₹10,446.00 |
| **V16** | 31-Jul-2025 | July 2025 | Cash Payment | `RCM (₹864) + Late Fee (₹100 x 2) + Int (₹2)` | `Cash (₹1,066)` | ₹1,066.00 |
| **V17** | 31-Aug-2025 | August 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹11,431.74 x 2)` | `INPUT CGST/SGST (₹11,431.74 x 2)` | ₹22,863.48 |
| **V18** | 31-Aug-2025 | August 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V19** | 31-Aug-2025 | August 2025 | Output Set-off | `OUTPUT CGST/SGST (₹12,038 x 2)` | `Credit Ledger CGST/SGST (₹12,038 x 2)` | ₹24,076.00 |
| **V20** | 31-Aug-2025 | August 2025 | Cash Payment | `RCM (₹864) + Late Fee (₹50 x 2)` | `Cash (₹964)` | ₹964.00 |
| **V21** | 30-Sep-2025 | Sept 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹14,641.58 x 2)` | `INPUT CGST/SGST (₹14,641.58 x 2)` | ₹29,283.16 |
| **V22** | 30-Sep-2025 | Sept 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V23** | 30-Sep-2025 | Sept 2025 | Output Set-off | `OUTPUT CGST/SGST (₹10,759 x 2)` | `Credit Ledger CGST/SGST (₹10,759 x 2)` | ₹21,518.00 |
| **V24** | 30-Sep-2025 | Sept 2025 | Cash Payment | `RCM (₹864)` | `Cash (₹864)` | ₹864.00 |
| **V25** | 31-Oct-2025 | Oct 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹9,932.80 x 2)` | `INPUT CGST/SGST (₹9,932.80 x 2)` | ₹19,865.60 |
| **V26** | 31-Oct-2025 | Oct 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V27** | 31-Oct-2025 | Oct 2025 | Output Set-off | `OUTPUT CGST/SGST (₹9,928 x 2)` | `Credit Ledger CGST/SGST (₹9,928 x 2)` | ₹19,856.00 |
| **V28** | 31-Oct-2025 | Oct 2025 | Cash Payment | `RCM (₹864) + Late Fee (₹225 x 2) + Int (₹4)` | `Cash (₹1,318)` | ₹1,318.00 |
| **V29** | 30-Nov-2025 | Nov 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹16,378.66 x 2)` | `INPUT CGST/SGST (₹16,378.66 x 2)` | ₹32,757.32 |
| **V30** | 30-Nov-2025 | Nov 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V31** | 30-Nov-2025 | Nov 2025 | Output Set-off | `OUTPUT CGST/SGST (₹14,837 x 2)` | `Credit Ledger CGST/SGST (₹14,837 x 2)` | ₹29,674.00 |
| **V32** | 30-Nov-2025 | Nov 2025 | Cash Payment | `RCM (₹864) + Late Fee (₹275 x 2) + Int (₹4)` | `Cash (₹1,418)` | ₹1,418.00 |
| **V33** | 31-Dec-2025 | Dec 2025 | ITC Claim | `Credit Ledger CGST/SGST (₹7,566.40 x 2)` | `INPUT CGST/SGST (₹7,566.40 x 2)` | ₹15,132.80 |
| **V34** | 31-Dec-2025 | Dec 2025 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V35** | 31-Dec-2025 | Dec 2025 | Output Set-off | `OUTPUT CGST/SGST (₹10,611 x 2)` | `Credit Ledger CGST/SGST (₹10,611 x 2)` | ₹21,222.00 |
| **V36** | 31-Dec-2025 | Dec 2025 | Cash Payment | `RCM (₹864)` | `Cash (₹864)` | ₹864.00 |
| **V37** | 31-Jan-2026 | Jan 2026 | ITC Claim | `Credit Ledger CGST/SGST (₹13,173.11 x 2)` | `INPUT CGST/SGST (₹13,173.11 x 2)` | ₹26,346.22 |
| **V38** | 31-Jan-2026 | Jan 2026 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V39** | 31-Jan-2026 | Jan 2026 | Output Set-off | `OUTPUT CGST/SGST (₹10,774 x 2)` | `Credit Ledger CGST/SGST (₹10,774 x 2)` | ₹21,548.00 |
| **V40** | 31-Jan-2026 | Jan 2026 | Cash Payment | `RCM (₹864)` | `Cash (₹864)` | ₹864.00 |
| **V41** | 28-Feb-2026 | Feb 2026 | ITC Claim | `Credit Ledger CGST/SGST (₹7,936.21 x 2)` | `INPUT CGST/SGST (₹7,936.21 x 2)` | ₹15,872.42 |
| **V42** | 28-Feb-2026 | Feb 2026 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V43** | 28-Feb-2026 | Feb 2026 | Output Set-off | `OUTPUT CGST/SGST (₹11,628 x 2)` | `Credit Ledger CGST/SGST (₹11,628 x 2)` | ₹23,256.00 |
| **V44** | 28-Feb-2026 | Feb 2026 | Cash Payment | `RCM (₹864)` | `Cash (₹864)` | ₹864.00 |
| **V45** | 31-Mar-2026 | Mar 2026 | ITC Claim | `Credit Ledger CGST/SGST (₹8,048.59 x 2)` | `INPUT CGST/SGST (₹8,048.59 x 2)` | ₹16,097.18 |
| **V46** | 31-Mar-2026 | Mar 2026 | RCM Accrual | `INPUT CGST/SGST (₹432 x 2)` | `RCM Payable (₹864)` | ₹864.00 |
| **V47** | 31-Mar-2026 | Mar 2026 | Output Set-off | `OUTPUT CGST/SGST (₹8,332 x 2)` | `Credit Ledger CGST/SGST (₹8,332 x 2)` | ₹16,664.00 |
| **V48** | 31-Mar-2026 | Mar 2026 | Cash Payment | `RCM (₹864)` | `Cash (₹864)` | ₹864.00 |

---
*Generated & maintained by the Antigravity Tally-Chrome MCP Automation Bridge.*
