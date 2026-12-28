---
name: gst-portal-automation
description: >-
  How to read GSTR-3B from the Indian GST portal with the AI agent's own built-in browser
  (summary tiles and the Table 6.1 payment table) and post the month-end GST closing journals
  into TallyPrime. Use for month-end GST closing or when GSTR-3B figures are needed.
---

# GST Portal & Month-End Closing Skill

Use your own built-in browser to read the portal (`return.gst.gov.in`), and the `tally-prime` MCP server to post into TallyPrime.

---

## 1. Rules

- **Read only.** On the portal, never click `SAVE`, `SUBMIT`, `PROCEED TO FILE`, `MAKE PAYMENT`, `OFFSET LIABILITY` or `FILE`.
- **The user signs in.** Ask them to log in and solve the CAPTCHA in the browser. Never enter their password or a CAPTCHA. If the page shows `Access Denied` or the login screen, stop and ask them to sign in again.
- **Never guess a figure.** If a value cannot be read, say so. Do not treat it as 0.

## 2. Read GSTR-3B

1. Go to `Services > Returns > Returns Dashboard` using the portal's own menus. Opening the dashboard address directly can end the session.
2. Choose the financial year, quarter and month, click `SEARCH`, then `VIEW GSTR3B`.
3. Close any information dialog before reading.
4. Check that the GSTIN, financial year and return period printed on the page are the ones wanted.
5. From the summary tiles, record IGST, CGST and SGST for:
   - **3.1** Tax on outward supplies
   - **4** Eligible ITC
   - **5.1** Interest and late fee
6. Open **6.1 Payment of tax**. This table is the authority for what was paid. For each tax head record: ITC used (IGST, CGST, SGST columns), tax paid in cash, reverse-charge tax paid in cash, interest paid and late fee paid. Reverse charge is not on the summary tiles.
7. Read the figures as page text where possible, not from a screenshot, and keep the paise.
8. Check: ITC used + tax paid in cash = tax payable, for every head. If it does not agree, read the table again.

## 3. Post the closing in TallyPrime

Use `tally_post_gst_closing_batch`, dated the last day of the month. It creates up to four journals:

| # | Debit | Credit | Source |
| :--- | :--- | :--- | :--- |
| 1. ITC claim | `Electronic Credit Ledger Igst / Cgst / Sgst` | `INPUT IGST / CGST / SGST` | Table 4 |
| 2. Reverse charge | `INPUT IGST / CGST / SGST` | `RCM Payable` | Table 6.1, reverse-charge cash |
| 3. Output set-off | `OUTPUT IGST / CGST / SGST` | `Electronic Credit Ledger ...`, `GST Payable` | Table 6.1 |
| 4. Cash settlement | `RCM Payable`, late fees, interest | `Cash` | Table 6.1 |

1. Check with `tally_find_vouchers` (`voucherType: "Journal"`, that month) that the closing has not already been posted.
2. Note the current balances with `tally_get_ledger_balance`.
3. Call the tool with `dryRun: true`. Give the credit used for every tax head, including 0: an omitted CGST or SGST credit is taken as the full liability.
4. Show the user the vouchers. Post without `dryRun` once they agree.
5. Check the `verification` in the reply. If posting stopped part-way, look at what was created before trying again.

See [GST_CLOSING_WORKFLOW.md](../../../GST_CLOSING_WORKFLOW.md) for the accounting behind each voucher.
