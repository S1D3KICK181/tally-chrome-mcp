---
name: gst-portal-automation
description: >-
  Procedures and automated toolflows for GST Portal interactions via Chrome DevTools Protocol (CDP):
  retrieving GSTR-3B return tiles, deep-extracting Table 6.1 Payment Matrix, handling dynamic popups/modals,
  and posting accurate month-end GST closing journal voucher batches into TallyPrime.
---

# GST Portal Automation & Reconciliation Skill

This skill provides step-by-step procedures for AI agents to interact with the Indian GST Portal (`return.gst.gov.in`) via Chrome remote debugging and synchronize tax data into TallyPrime.

---

## Chrome Remote Debugging Prerequisites

- Google Chrome must be started with remote debugging enabled:
  ```cmd
  chrome.exe --remote-debugging-port=9222 --user-data-dir="C:\Users\HP\AppData\Local\Google\Chrome\User Data"
  ```
  Or using the workspace helper: `launch_chrome_debug.bat`.
- The user must be authenticated on the GST Portal before automated extraction.

---

## Native Tools Reference

| Operation | Tool Name | Description |
| :--- | :--- | :--- |
| **All-in-One Fetch** | `chrome_fetch_gstr3b_period` | End-to-end extraction: navigates dashboard, selects FY/quarter/period, opens GSTR-3B, dismisses modals, extracts summary & Table 6.1 matrix, and returns to dashboard. |
| **GSTR-3B Summary** | `chrome_extract_gstr3b_data` | Extracts Table 3.1 (Outward Tax), Table 4 (Eligible ITC), Table 5.1 (Late Fee/Interest), and Table 6.1 (Summary Cash & Credit). |
| **Table 6.1 Matrix** | `chrome_extract_table61_matrix` | Deep-extracts ITC set-off breakdown (IGST/CGST/SGST), RCM cash, late fees, and interest per tax head. |
| **Dismiss Modals** | `chrome_dismiss_modals` | Dismisses blocking dialogs, warning popups, or backdrops. |
| **Smart Extract** | `chrome_smart_extract` | Extracts structured inputs, dropdowns, buttons, cards, and tables without raw script injection. |
| **Key Press** | `chrome_press_key` | Presses keys (Enter, Tab, Escape, etc.) with optional modifiers. |
| **Wait for Selector** | `chrome_wait_for_selector` | Waits for asynchronous AJAX UI updates. |
| **Post Closing Batch** | `tally_post_gst_closing_batch` | Posts the 4-step closing journal voucher batch into TallyPrime based on extracted matrix data. |

---

## Standard GST Closing Voucher Structure (4 Steps)

Each month-end closing consists of 4 distinct journal vouchers dated on the last calendar day of the return month:

### Entry 1: Table 4 Eligible ITC Recognition
Recognizes input tax credits available for the month:
- **Dr.** `Input IGST` (Table 4 ITC Integrated Tax)
- **Dr.** `Input CGST` (Table 4 ITC Central Tax)
- **Dr.** `Input SGST` (Table 4 ITC State Tax)
- **Cr.** `GST Expense / Purchase Clearing` (Total ITC Available)

### Entry 2: Table 6.1 ITC Set-off
Offsets output tax liabilities using available electronic credit ledger balances:
- **Dr.** `Output IGST / CGST / SGST`
- **Cr.** `Input IGST / CGST / SGST` (per cross-utilization rules: IGST first against IGST, then CGST/SGST)

### Entry 3: Table 6.1 Cash Payment Settlement
Records tax paid through cash ledger / bank:
- **Dr.** `Output Tax / RCM Tax Payable` (RCM Cash amount)
- **Dr.** `Interest on GST` (Table 6.1 Interest paid)
- **Dr.** `Late Fee on GST` (Table 6.1 Late fee paid)
- **Cr.** `Electronic Cash Ledger` / `Bank Account`

### Entry 4: RCM Input Tax Credit Reclaim
Claims ITC on tax paid under reverse charge mechanism:
- **Dr.** `Input CGST / SGST` (RCM amount paid in cash)
- **Cr.** `RCM Tax Paid / Clearing`

---

## Best Practices & Troubleshooting

1. **Modal Blocking:** The GST portal frequently displays informational dialogs (e.g. "Auto-drafted details", "Save request"). Always call `chrome_dismiss_modals` or use `chrome_press_key` with `"Escape"` before attempting element clicks.
2. **Tab Selection:** If multiple tabs are open, use `chrome_list_tabs` to confirm the tab index containing `return.gst.gov.in`.
3. **Number Formatting:** Portal figures may contain commas and currency symbols. The native tools `chrome_extract_table61_matrix` and `chrome_fetch_gstr3b_period` automatically sanitize and parse these into standard floating-point numbers.
