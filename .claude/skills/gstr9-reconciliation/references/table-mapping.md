# GSTR-9 Table Mapping, Rules & Working Paper Reference

Companion reference for [`SKILL.md`](../SKILL.md).

---

## 1. Applicability Thresholds & Deadlines (FY 2025-26)

| PAN-Basis Aggregate Turnover | GSTR-9 | GSTR-9C | Notes |
| :--- | :---: | :---: | :--- |
| Up to **₹2 Crore** | Optional* | Not required | *Exempted for FY 2025-26 per Notification No. 15/2025-CT; verify all registrations on the same PAN before skipping. |
| **> ₹2 Crore to ₹5 Crore** | Mandatory | Not required | Consolidate all 12 months + Apr–Nov spillover. |
| **> ₹5 Crore** | Mandatory | Mandatory | Self-certified GSTR-9C (statutory CA audit u/s 35(5) not required). |

- **Due Date (FY 2025-26):** `31 December 2026` (unless extended by CBIC).
- **Important Table Rule:** Tables **4 to 7** capture transactions pertaining to the target FY (e.g., FY 2025-26), except designated preceding-year rows such as **Table 6A1**.

---

## 2. Complete GSTR-9 ↔ Returns ↔ TallyPrime Mapping

| GSTR-9 Table | Description | Primary Portal Source | TallyPrime Cross-Check |
| :--- | :--- | :--- | :--- |
| **4A–4E** | B2C, B2B, Zero-rated, SEZ, Deemed exports | GSTR-1 (`B2CS`, `B2CL`, `B2B`, `EXP`) / GSTR-3B `3.1(a),(b)` | `Sales Accounts` (`Local Sales`, `INTERSTATE SALE`, rate-wise ledgers, `UPI SALES`) |
| **4F** | Advances received (tax paid, no invoice) | GSTR-1 `AT` / `TXPD` | Advance-from-customers liability ledgers |
| **4G** | Inward supplies liable to **RCM** | GSTR-3B **Table 3.1(d)** | `Rcm Payable` credits + Freight/GTA/Legal/Security/unregistered-vendor expenses |
| **4I–4J** | Credit notes & Debit notes (taxable) | GSTR-1 `CDNR` / `CDNUR` | Sales Returns / Credit Notes / Debit Notes against `Sales Accounts` |
| **4K–4L** | Amendments (+/-) to current-FY supplies | GSTR-1 `B2BA` / `B2CSA` / `CDNRA` | Adjusted invoice entries in current FY |
| **5A–5F** | Exempt, Nil-rated, Non-GST, RCM outward | GSTR-1 `EXEMP` / GSTR-3B `3.1(c),(e)` | Exempt / Nil / Non-GST sales ledgers |
| **5H–5K** | CN/DN/Amendments on non-taxable supplies | GSTR-1 `CDNR` / Amendments | Credit/Debit notes on exempt/non-GST sales |
| **6A** | Total ITC availed in GSTR-3B | Sum of GSTR-3B **Table 4(A)** | Sum of `Electronic Credit Ledger *` debits (ITC claim transfers) |
| **6A1** | Prior-FY ITC claimed in current-FY GSTR-3B | Working paper (Apr–Nov GSTR-3B breakup) | Prior-FY purchase invoices accounted in current FY |
| **6B** | Inward supplies (other than imports & RCM) | GSTR-3B `4(A)(5)` split: **Inputs / Input Services / Capital Goods** | `Purchase Accounts` (Inputs), Expense ledgers (Input Services), `Fixed Assets` (Capital Goods) |
| **6C / 6D** | RCM ITC from unregistered / registered suppliers | GSTR-3B `4(A)(3)` (compare with GSTR-2B RCM) | `Rcm Payable` / `INPUT` RCM accrual vouchers (`Voucher 2` of closing batch) |
| **6E–6H** | Import of goods/services, ISD, reclaimed ITC | GSTR-3B `4(A)(1),(2),(4)` & `4(D)(1)` | Import / ISD / reclaimed ITC ledgers |
| **6K–6L** | Transitional credit (usually nil) | TRAN-1 / TRAN-2 | N/A |
| **7A–7H** | ITC reversed (Rules 37/37A/39/42/43) & ineligible | GSTR-3B `4(B)(1)`, `4(B)(2)`, `4(D)(1)` | ITC reversal journals / `Unavailed CGST/SGST` / blocked-credit expense ledgers |
| **8A** | Total ITC available per **GSTR-2B** | Auto-populated from **GSTR-2B** | Compare vs `Purchase Accounts` GST + GSTR-2B supplier list |
| **8B** | ITC as per Table 6B + 6H (current-FY supplies) | Auto-populated from Table 6 | Must tie to current-FY `INPUT` GST claimed in GSTR-3B |
| **8C** | Target-FY ITC availed in Apr–Nov of FY+1 | FY+1 Apr–Nov GSTR-3B / GSTR-2B | FY+1 purchase invoices dated `<= 31-Mar` of target FY |
| **8D** | Difference `8A - (8B + 8C)` | Computed | Reconcile to `8E` (available but not availed) + `8F` (ineligible) + timing/CN diffs |
| **9** | Tax paid as declared in returns filed | GSTR-3B **Table 6.1** (authoritative) | `Electronic Credit Ledger *` credits (ITC set-off), `Duties & Taxes`, `Rcm Payable`, Cash/Bank challans |
| **10–11** | Target-FY outward supplies added/reduced in Apr–Nov FY+1 | FY+1 Apr–Nov GSTR-1 / GSTR-3B | Post-`31-Mar` adjustments/credit notes relating to target FY |
| **12–13** | Target-FY ITC reversed / availed in Apr–Nov FY+1 | FY+1 Apr–Nov GSTR-3B | Matches `Table 8C` (Table 13) and post-year-end reversals (Table 12) |
| **14** | Differential tax paid due to Tables 10–11 | DRC-03 / FY+1 GSTR-3B | Additional tax challans / liability ledgers |
| **15–16** | Demands/refunds & composition/deemed supplies | Portal records | Refund receivable / demand payable ledgers |
| **17–18** | Outward / Inward HSN summary | GSTR-1 HSN / Tally stock & purchase data | `tally_get_stock_items` / item-wise sales & purchase registers |

---

## 3. Common Discrepancies to Flag During Tally ↔ Portal Review

1. **GSTR-2B shows ₹0 RCM, but Tally has `Rcm Payable` / GSTR-3B shows `3.1(d)`**:
   - Expected when freight/GTA or legal services are purchased from **unregistered** suppliers (they do not file GSTR-1, so nothing populates GSTR-2B). Confirm rate (e.g., 5% GTA RCM = 2.5% CGST + 2.5% SGST), verify self-invoice/payment voucher, and check if March `Rcm Payable` remains unpaid as on `31-Mar`.
2. **Residual `Duties & Taxes` Closing Balance**:
   - Normally `INPUT`/`OUTPUT` GST clears to ₹0 monthly via the 4-voucher closing batch into `Electronic Credit Ledger *`. A non-zero balance indicates unposted March closing journals, purchase/sales rate rounding, missed credit notes, or unclaimed invoices held for next FY.
3. **`Unavailed CGST` / `Unavailed SGST` in `Indirect Expenses`**:
   - Often prior-year unclaimed ITC written off or carried wrongly as an opening Dr balance in P&L. Confirm whether it pertains to prior FY (should not sit inside current-FY Table 6B/7) or current FY (Table 8E/8F).
4. **Purchase Credit Notes Inside `Purchase Accounts`**:
   - Check Trial Balance **Credit** column on Purchase ledgers (e.g., `Purchase 18%` having credit entries for returns/discounts) — verify matching `B2B-CDNR` credit notes in GSTR-2B and ITC reversal/netting in GSTR-3B Table 4.
5. **Retail / `UPI SALES` Consolidation**:
   - Confirm that `UPI SALES` + `Local Sales` + `SALES 12%/18%/28%` + `INTERSTATE SALE` exclude GST and match `B2CS` + `B2B` in GSTR-1 and `3.1(a)` in GSTR-3B (watch for GST-inclusive entry mistakes or round-off variances).
6. **Table 6.1 vs Table 5.1 Interest/Late Fee**:
   - Always treat **Table 6.1 (*Payment of tax*)** as authoritative for Table 9; dashboard Table 5.1 may display auto-computed estimates rather than cash actually paid.
7. **Single-Company Turnover vs PAN Aggregate**:
   - If the active Tally company is under ₹2 Cr, always ask whether other companies/branches under the same PAN push aggregate turnover past ₹2 Cr (GSTR-9) or ₹5 Cr (GSTR-9C).

---

## 4. Working Paper Output Template

```markdown
## GSTR-9 Reconciliation Working Paper — <Trade Name> (<GSTIN>) — FY <YYYY-YY>

**Applicability:** Turnover ₹<X> | PAN Aggregate Check: <Confirmed / Pending> | Due Date: <DD Mon YYYY>
**Tally Company:** `<Exact Company Name>` | `Difference in Opening Balances`: ₹<0.00>

### High-Level 5-Way Summary
| Metric | GSTR-9 Draft | GSTR-1 | GSTR-3B | GSTR-2B | Tally Books | Variance & Note |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| Outward Taxable Value | | | | N/A | | |
| Outward Exempt / Nil / Non-GST | | | | N/A | | |
| Outward Tax (IGST/CGST/SGST) | | | | N/A | | |
| RCM Liability (`3.1(d)` / `4G`) | | N/A | | | | |
| ITC Claimed (`4(A)` / `6A`) | | N/A | | | | |
| ITC Available (`8A` GSTR-2B) | | N/A | N/A | | | |
| Tax Paid — Cash / ITC (`Table 9`) | | N/A | | N/A | | |
| Closing Credit Ledger (`31-Mar`) | N/A | N/A | N/A | N/A | | |

### Open Exceptions & Proposed Actions
1. ...

### Proposed TallyPrime Adjustments (Requires User Approval)
- ...
```
