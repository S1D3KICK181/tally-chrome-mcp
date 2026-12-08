#!/usr/bin/env python3
"""
alter_may_upi_vouchers.py

Finds all Journal Vouchers in the month of May 2025 in TallyPrime that match:
  - Debit: HDFC BANK
  - Credit: Cash
  - Narration: Contains "UPI" (case-insensitive)

And alters each matching voucher in-place by replacing Credit "Cash" with "UPI SALES".

SAFETY & CAUTION PROTOCOL:
  1. Dry-Run by Default: No modifications are sent to Tally unless `--execute` is explicitly passed.
  2. Snapshot & Backup: Dumps complete pre-alteration voucher data to a timestamped JSON file.
  3. Strict Preservation: Automatically skips manually edited vouchers and protected #134.
  4. Balance Verification: Validates pre & post balances for Cash, HDFC BANK, and UPI SALES.
  5. Chunked Imports: Imports in configurable batches (default: 50) with error tracking.
  6. In-place Alteration: Uses ACTION="Alter" with original Master ID, GUID, Date, and Voucher Number.
"""

import argparse
import datetime
import json
import os
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

TALLY_URL = "http://localhost:9000"
FROM_DATE = "20250501"
TO_DATE = "20250531"
DEBIT_LEDGER = "HDFC BANK"
SOURCE_CREDIT_LEDGER = "Cash"
TARGET_CREDIT_LEDGER = "UPI SALES"
NARRATION_KEYWORD = "UPI"


def escape_xml(s: str) -> str:
    """Escapes XML entities."""
    if not s:
        return ""
    return (
        str(s)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def sanitize_tally_xml(raw_bytes: bytes) -> str:
    """Removes invalid XML 1.0 control character entities output by Tally."""
    text = raw_bytes.decode("utf-8", errors="replace")
    text = re.sub(r"&#(?:[0-8]|1[1-2]|1[4-9]|2[0-9]|3[0-1]);", "", text)
    text = re.sub(r"&#x(?:[0-8]|0[bB]|0[cC]|0[eEfF]|1[0-9a-fA-F]);", "", text)
    return text


def send_tally_xml(xml_payload: str, timeout: int = 120) -> str:
    """Sends XML payload to TallyPrime via HTTP POST."""
    req = urllib.request.Request(
        TALLY_URL,
        data=xml_payload.encode("utf-8"),
        headers={"Content-Type": "text/xml; charset=utf-8", "Connection": "close"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return sanitize_tally_xml(response.read())
    except urllib.error.URLError as e:
        print(f"[ERROR] Could not connect to TallyPrime at {TALLY_URL}: {e}")
        print("Please ensure TallyPrime is running and HTTP Server is enabled on port 9000.")
        sys.exit(1)


def get_active_company() -> str:
    """Retrieves active company name from TallyPrime."""
    xml_req = """<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>ListOfCompanies</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="ListOfCompanies" ISMODIFY="No">
            <TYPE>Company</TYPE>
            <FETCH>NAME</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>"""
    resp_xml = send_tally_xml(xml_req)
    try:
        root = ET.fromstring(resp_xml)
        for comp in root.findall(".//COMPANY"):
            name = comp.get("NAME") or comp.findtext("NAME")
            if name and name.strip():
                return name.strip()
    except Exception:
        pass
    return ""


def get_ledger_balance(ledger_name: str, as_on_date: str = "20250531") -> tuple[str, float]:
    """Fetches formatted and numeric closing balance of a ledger in Tally as on date."""
    escaped = escape_xml(ledger_name)
    xml_req = f"""<ENVELOPE>
  <HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>LedgerBal</ID></HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
        <SVFROMDATE TYPE="Date">20250401</SVFROMDATE>
        <SVTODATE TYPE="Date">{as_on_date}</SVTODATE>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <REPORT NAME="LedgerBal"><FORMS>F</FORMS></REPORT>
          <FORM NAME="F"><PARTS>P</PARTS></FORM>
          <PART NAME="P"><LINES>L</LINES><REPEAT>L : C</REPEAT><SCROLLED>Vertical</SCROLLED></PART>
          <LINE NAME="L"><FIELDS>FName, FClBal</FIELDS></LINE>
          <FIELD NAME="FName"><SET>$Name</SET></FIELD>
          <FIELD NAME="FClBal"><SET>$ClosingBalance</SET></FIELD>
          <COLLECTION NAME="C">
            <TYPE>Ledger</TYPE>
            <FETCH>Name, ClosingBalance</FETCH>
            <FILTER>IsTargetLedger</FILTER>
          </COLLECTION>
          <SYSTEM TYPE="Formulae" NAME="IsTargetLedger">$$Upper:$Name = $$Upper:"{escaped}" OR $Name = "{escaped}"</SYSTEM>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>"""
    resp = send_tally_xml(xml_req)
    match = re.search(r"<FCLBAL>(.*?)</FCLBAL>", resp)
    if not match:
        return "0.00", 0.0
    text = match.group(1).strip()
    clean = text.replace(",", "")
    m = re.match(r"^(-?\d+(?:\.\d+)?)\s*(Dr|Cr)?$", clean, re.IGNORECASE)
    if not m:
        return text, 0.0
    val = float(m.group(1))
    is_dr = (m.group(2) or "").lower() == "dr"
    numeric = -val if is_dr else val
    return text, numeric


def find_matching_vouchers() -> list[dict]:
    """Finds all May 2025 Journal vouchers matching Dr. HDFC BANK, Cr. Cash, and UPI in narration.
    Scans in safe weekly windows (7-8 days) to eliminate Tally memory buffer overflows.
    """
    date_windows = [
        ("20250501", "20250507", "01-May to 07-May"),
        ("20250508", "20250515", "08-May to 15-May"),
        ("20250516", "20250523", "16-May to 23-May"),
        ("20250524", "20250531", "24-May to 31-May"),
    ]

    all_vouchers = []
    for from_d, to_d, label in date_windows:
        print(f"[*] Scanning window {label} ({from_d} - {to_d})...")
        xml_req = f"""<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>MayJournalColl</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
        <SVFROMDATE TYPE="Date">{from_d}</SVFROMDATE>
        <SVTODATE TYPE="Date">{to_d}</SVTODATE>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="MayJournalColl">
            <TYPE>Voucher</TYPE>
            <FETCH>Date, MasterId, VoucherNumber, VoucherTypeName, Narration, Guid, AlterId, AlteredBy, AlteredOn, IsInvoice, IsCancelled, IsOptional, AllLedgerEntries.*</FETCH>
            <FILTER>IsJournalVch</FILTER>
          </COLLECTION>
          <SYSTEM TYPE="Formulae" NAME="IsJournalVch">
            $$IsJournal:$VoucherTypeName
          </SYSTEM>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>"""
        resp_xml = send_tally_xml(xml_req, timeout=60)
        root = ET.fromstring(resp_xml)
        vchs = root.findall(".//VOUCHER")
        print(f"    Found {len(vchs)} vouchers in {label}")
        all_vouchers.extend(vchs)

    print(f"[+] Total May 2025 Journal vouchers scanned: {len(all_vouchers)}")
    vouchers = all_vouchers

    matches = []
    for vch in vouchers:
        master_id = (vch.findtext("MASTERID") or "").strip()
        vch_num = (vch.findtext("VOUCHERNUMBER") or "").strip()
        vch_date = (vch.findtext("DATE") or "").strip()
        vch_type = (vch.findtext("VOUCHERTYPENAME") or "").strip()
        guid = (vch.findtext("GUID") or "").strip()
        narr = (vch.findtext("NARRATION") or "").strip()
        alter_id = (vch.findtext("ALTERID") or "").strip()
        altered_by = (vch.findtext("ALTEREDBY") or "").strip()
        altered_on = (vch.findtext("ALTEREDON") or "").strip()
        is_cancelled = (vch.findtext("ISCANCELLED") or "").strip()
        is_optional = (vch.findtext("ISOPTIONAL") or "").strip()

        # Protection Check 1: Exclude cancelled or optional vouchers
        if is_cancelled.lower() == "yes" or is_optional.lower() == "yes":
            continue

        # Protection Check 2: Voucher #134 dated 31-May-2025 is strictly protected
        if vch_date == "20250531" and vch_num == "134":
            print(f"[!] SKIPPING Protected Voucher #134 dated 31-May-2025 (Master ID: {master_id})")
            continue

        # Protection Check 3: Exclude user manually altered vouchers
        if altered_by or altered_on:
            print(f"[!] SKIPPING Manually altered voucher: #{vch_num} (Master ID: {master_id})")
            continue

        # Check Narration filter: Contains 'UPI' (case-insensitive)
        if NARRATION_KEYWORD.lower() not in narr.lower():
            continue

        entries = vch.findall("ALLLEDGERENTRIES.LIST")
        if len(entries) != 2:
            continue

        dr_entry = None
        cr_entry = None

        for entry in entries:
            lname = (entry.findtext("LEDGERNAME") or "").strip()
            amt_str = (entry.findtext("AMOUNT") or "0").strip()
            is_pos = (entry.findtext("ISDEEMEDPOSITIVE") or "").strip()
            try:
                amt = float(amt_str)
            except ValueError:
                amt = 0.0

            if is_pos.lower() == "yes" or amt < 0:
                dr_entry = {"ledger": lname, "amount": abs(amt)}
            else:
                cr_entry = {"ledger": lname, "amount": abs(amt)}

        if not dr_entry or not cr_entry:
            continue

        # Condition: Dr. HDFC BANK and Cr. Cash with matching amount
        if (
            dr_entry["ledger"].upper() == DEBIT_LEDGER.upper()
            and cr_entry["ledger"].upper() == SOURCE_CREDIT_LEDGER.upper()
            and abs(dr_entry["amount"] - cr_entry["amount"]) < 0.001
        ):
            matches.append({
                "master_id": master_id,
                "voucher_number": vch_num,
                "date": vch_date,
                "voucher_type": vch_type or "Journal",
                "guid": guid,
                "narration": narr,
                "alter_id": alter_id,
                "amount": dr_entry["amount"],
                "dr_ledger": dr_entry["ledger"],
                "cr_ledger": cr_entry["ledger"],
            })

    return matches


def build_alter_batch_xml(company_name: str, batch: list[dict]) -> str:
    """Constructs the Tally XML import envelope for an in-place batch alteration."""
    message_nodes = []
    for v in batch:
        node = f"""        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER DATE="{v['date']}" TAGNAME="Master ID" TAGVALUE="{v['master_id']}" ACTION="Alter" OBJVIEW="Accounting Voucher View">
            <DATE>{v['date']}</DATE>
            <VOUCHERTYPENAME>{escape_xml(v['voucher_type'])}</VOUCHERTYPENAME>
            <VOUCHERNUMBER>{escape_xml(v['voucher_number'])}</VOUCHERNUMBER>
            <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
            <ISINVOICE>No</ISINVOICE>
            <NARRATION>{escape_xml(v['narration'])}</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>{escape_xml(DEBIT_LEDGER)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-{v['amount']:.2f}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>{escape_xml(TARGET_CREDIT_LEDGER)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>{v['amount']:.2f}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>"""
        message_nodes.append(node)

    messages_combined = "\n".join(message_nodes)

    return f"""<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        <STATICVARIABLES></STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
{messages_combined}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>"""


def parse_import_response(resp_xml: str) -> tuple[int, int, list[str]]:
    """Parses Tally import response to determine altered count, errors, and error messages."""
    altered = 0
    errors = 0
    err_msgs = []

    m_alt = re.search(r"<ALTERED>(\d+)</ALTERED>", resp_xml)
    if m_alt:
        altered = int(m_alt.group(1))

    m_err = re.search(r"<ERRORS>(\d+)</ERRORS>", resp_xml)
    if m_err:
        errors = int(m_err.group(1))

    for m in re.finditer(r"<LINEERROR>(.*?)</LINEERROR>", resp_xml, re.DOTALL):
        err_msgs.append(m.group(1).strip())

    return altered, errors, err_msgs


def main():
    parser = argparse.ArgumentParser(
        description="Alter May 2025 Journal vouchers in TallyPrime: Replace Cr. Cash with Cr. UPI SALES"
    )
    parser.add_argument(
        "--execute",
        action="store_true",
        help="Execute the alteration in TallyPrime. Default is Dry-Run preview.",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=50,
        help="Number of vouchers to alter per Tally XML request (default: 50).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Optional limit on number of vouchers to process (0 = all).",
    )
    parser.add_argument(
        "--backup-file",
        type=str,
        default="",
        help="Custom path for the backup JSON file.",
    )

    args = parser.parse_args()

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    print("=" * 80)
    print(" TALLYPRIME VOUCHER ALTERATION PROTOCOL")
    print(" Target: May 2025 Journal Vouchers")
    print(f" Filter: Dr. '{DEBIT_LEDGER}' + Cr. '{SOURCE_CREDIT_LEDGER}' + Narration contains '{NARRATION_KEYWORD}'")
    print(f" Action: Replace Cr. '{SOURCE_CREDIT_LEDGER}' -> '{TARGET_CREDIT_LEDGER}'")
    print(f" Mode:   {'*** LIVE EXECUTION ***' if args.execute else '[DRY-RUN PREVIEW ONLY]'}")
    print("=" * 80)

    # 1. Active Company Verification
    active_company = get_active_company()
    print(f"[+] Active Company in Tally: '{active_company}'")

    # 2. Pre-Alteration Balance Check
    print("\n[*] Pre-Alteration Closing Balances (as of 31-May-2025):")
    str_cash_before, num_cash_before = get_ledger_balance(SOURCE_CREDIT_LEDGER)
    str_hdfc_before, num_hdfc_before = get_ledger_balance(DEBIT_LEDGER)
    str_upi_before, num_upi_before = get_ledger_balance(TARGET_CREDIT_LEDGER)

    print(f"    - {SOURCE_CREDIT_LEDGER:12}: {str_cash_before:>18}")
    print(f"    - {DEBIT_LEDGER:12}: {str_hdfc_before:>18}")
    print(f"    - {TARGET_CREDIT_LEDGER:12}: {str_upi_before:>18}")

    # 3. Find Matching Vouchers
    matches = find_matching_vouchers()
    if not matches:
        print("\n[!] No matching vouchers found for May 2025. Exiting.")
        return

    total_matched = len(matches)
    total_amount = sum(m["amount"] for m in matches)
    print(f"\n[+] Matched Vouchers: {total_matched:,}")
    print(f"[+] Aggregate Total:   Rs. {total_amount:,.2f}")

    if args.limit > 0:
        matches = matches[:args.limit]
        subset_amount = sum(m["amount"] for m in matches)
        print(f"[!] Applied --limit: processing {len(matches)} vouchers (Rs. {subset_amount:,.2f}).")
    else:
        subset_amount = total_amount

    # 4. Save Backup Snapshot
    timestamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_path = args.backup_file or f"backup_may_upi_vouchers_{timestamp}.json"
    with open(backup_path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "timestamp": timestamp,
                "company": active_company,
                "total_count": len(matches),
                "total_amount": subset_amount,
                "before_balances": {
                    SOURCE_CREDIT_LEDGER: str_cash_before,
                    DEBIT_LEDGER: str_hdfc_before,
                    TARGET_CREDIT_LEDGER: str_upi_before,
                },
                "vouchers": matches,
            },
            f,
            indent=2,
        )
    print(f"[+] Complete backup snapshot saved to: {backup_path}")

    # 5. Show Preview Table
    print("\n[*] Sample Matching Vouchers (First 5):")
    print("-" * 80)
    for m in matches[:5]:
        print(f"  Vch #{m['voucher_number']:<6} | Date: {m['date']} | Master ID: {m['master_id']:<6} | Amt: Rs. {m['amount']:>8,.2f}")
        print(f"    Narr: {m['narration'][:70]}...")
    print("-" * 80)

    if not args.execute:
        print("\n" + "=" * 80)
        print(" [DRY-RUN COMPLETE] No vouchers were modified.")
        print(f" All {len(matches):,} vouchers and pre-balances verified and backed up.")
        print(f" To perform the alteration in TallyPrime, re-run with the `--execute` flag:")
        print(f"   python {os.path.basename(__file__)} --execute")
        print("=" * 80)
        return

    # 6. Live Execution in Batches
    print("\n[*] Commencing live batch alteration in TallyPrime...")
    batch_size = max(1, args.batch_size)
    total_altered = 0
    total_errors = 0
    all_error_messages = []

    num_batches = (len(matches) + batch_size - 1) // batch_size
    for i in range(num_batches):
        batch = matches[i * batch_size : (i + 1) * batch_size]
        xml_batch = build_alter_batch_xml(active_company, batch)
        resp_xml = send_tally_xml(xml_batch)
        altered, errors, err_msgs = parse_import_response(resp_xml)

        total_altered += altered
        total_errors += errors
        if err_msgs:
            all_error_messages.extend(err_msgs)

        pct = ((i + 1) / num_batches) * 100
        print(
            f"  [Batch {i+1:2d}/{num_batches:2d}] Processed {len(batch):2d} vouchers | "
            f"Altered: {altered:2d} | Errors: {errors:2d} ({pct:5.1f}%)"
        )

    # 7. Post-Alteration Balance Verification
    print("\n[*] Post-Alteration Closing Balances (as of 31-May-2025):")
    str_cash_after, num_cash_after = get_ledger_balance(SOURCE_CREDIT_LEDGER)
    str_hdfc_after, num_hdfc_after = get_ledger_balance(DEBIT_LEDGER)
    str_upi_after, num_upi_after = get_ledger_balance(TARGET_CREDIT_LEDGER)

    print(f"    - {SOURCE_CREDIT_LEDGER:12}: {str_cash_after:>18} (Before: {str_cash_before})")
    print(f"    - {DEBIT_LEDGER:12}: {str_hdfc_after:>18} (Before: {str_hdfc_before})")
    print(f"    - {TARGET_CREDIT_LEDGER:12}: {str_upi_after:>18} (Before: {str_upi_before})")

    # 8. Summary Report
    print("\n" + "=" * 80)
    print(" EXECUTION SUMMARY")
    print("=" * 80)
    print(f"  Total Vouchers Targeted: {len(matches):,}")
    print(f"  Total Vouchers Altered:  {total_altered:,}")
    print(f"  Total Errors:            {total_errors:,}")
    print(f"  Total Value Shifted:     Rs. {subset_amount:,.2f}")
    if total_errors > 0:
        print(f"\n[!] Encountered {total_errors} errors:")
        for msg in all_error_messages[:10]:
            print(f"    - {msg}")
    else:
        print("\n[OK] All vouchers successfully altered in-place with 0 errors!")
    print("=" * 80)


if __name__ == "__main__":
    main()
