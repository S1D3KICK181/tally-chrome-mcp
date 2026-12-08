# Native bulk ledger replacement: reviewed design

Status: **UNVALIDATED PROTOTYPE — DO NOT EXECUTE AGAINST THE LIVE COMPANY.**
This document adds no MCP dispatch hook, installed TDL, startup event, or runnable script.
The TDL below illustrates documented primitives; the assembled function, field availability,
target-context behavior, persistence, and performance still require isolated integration tests.

## Objective and expected source of improvement

Alter the existing Cash credit entry to UPI SALES in eligible Journal vouchers without
reconstructing the voucher. Discover and snapshot candidates once; address each existing
voucher by MasterID; change one field inside Tally; verify compact rows in bulk.
This removes repeated month scans and full voucher export/import from the mutation loop.
XML import already batches database writes. Native batch posting alone does not establish
a speedup; no throughput or completion-time claim is verified for this design.

## Preconditions for a future native MCP implementation

- Keep the operation under `tally_alter_voucher`, with a fixed server-owned template.
- Bind an immutable, hashed manifest to company identity, period, operation, and run ID.
- Manifest rows contain MasterID, GUID, AlterID, date, number, exact narration, amount,
  original complete snapshot, and verified debit/credit entry indices.
- Require a restorable company backup and an exclusive maintenance window. Exclude known
  manually edited vouchers, including #134 dated 31-May-2025, regardless of amount.
- Plan only Journal, non-invoice, non-cancelled, non-optional vouchers with exactly two
  ledger entries: HDFC BANK debit and Cash credit, equal positive magnitude, and UPI in
  narration, case-insensitive. Reject inventory, foreign currency, nonempty allocations,
  unsupported fields, and unknown structural variants until separately validated.
- Check the current company and existence/type of all three ledgers. Obtain signed balances
  for an explicit fiscal-year start and period end; never inherit the open report's dates.
- Preflight every row before starting a chunk; repeat identity/revision/entry checks against
  direct voucher context immediately before alteration. Do not mutate a filtered collection
  while relying on that changing collection to define the remaining work.

## Illustrative direct-ID function

The guard compares narration with the already filtered manifest, preserving its exact text.
The caller must perform all preconditions above: this excerpt is not a complete validator.
`LedgerEntries` versus `AllLedgerEntries` equivalence must be demonstrated for supported
Journal fixtures. An absent/missing method must fail validation, not be treated as zero/false.
The only `SET VALUE` statement deliberately changes `LedgerName`.

```tdl
;; UNVALIDATED: review and test only in a separate disposable company.
[Function : CodexRenameCreditPrototype]
Parameter : pMasterID : Number
Parameter : pGUID : String
Parameter : pAlterID : Number
Parameter : pDate : Date
Parameter : pNumber : String
Parameter : pNarration : String
Parameter : pAmount : Amount
Parameter : pDebitIndex : Number
Parameter : pCreditIndex : Number
Returns   : String
Object    : Voucher : "ID:" + $$String:##pMasterID

001 : IF : $MasterID != ##pMasterID OR $GUID != ##pGUID OR $AlterID != ##pAlterID
002 : RETURN : "rejected: identity or revision"
003 : END IF
004 : IF : $Date != ##pDate OR $VoucherNumber != ##pNumber OR $Narration != ##pNarration
005 : RETURN : "rejected: content changed"
006 : END IF
007 : IF : $Date = $$Date:"31-May-2025" AND $VoucherNumber = "134"
008 : RETURN : "rejected: protected voucher"
009 : END IF
010 : IF : $VoucherTypeName != "Journal" OR $IsInvoice OR $IsCancelled OR $IsOptional
011 : RETURN : "rejected: voucher mode"
012 : END IF
013 : IF : NOT $$IsEmpty:$AlteredBy OR NOT $$IsEmpty:$AlteredOn
014 : RETURN : "rejected: recorded edit"
015 : END IF
016 : IF : $$NumItems:LedgerEntries != 2 OR ##pAmount <= 0
017 : RETURN : "rejected: entry count or amount"
018 : END IF
019 : IF : ##pDebitIndex < 1 OR ##pDebitIndex > 2 OR ##pCreditIndex != (3 - ##pDebitIndex)
020 : RETURN : "rejected: entry indices"
021 : END IF
022 : IF : $LedgerEntries[##pDebitIndex].LedgerName != "HDFC BANK" OR $LedgerEntries[##pCreditIndex].LedgerName != "Cash"
023 : RETURN : "rejected: ledger pair"
024 : END IF
025 : IF : NOT $LedgerEntries[##pDebitIndex].IsDeemedPositive OR $LedgerEntries[##pCreditIndex].IsDeemedPositive
026 : RETURN : "rejected: debit/credit direction"
027 : END IF
028 : IF : $LedgerEntries[##pDebitIndex].Amount != -##pAmount OR $LedgerEntries[##pCreditIndex].Amount != ##pAmount
029 : RETURN : "rejected: entry amounts"
030 : END IF
031 : SET TARGET
032 : SET TARGET : LedgerEntries[##pCreditIndex]
033 : SET VALUE : LedgerName : "UPI SALES"
034 : SET TARGET : ..
035 : ALTER TARGET
036 : RETURN : $$LastError
```

The controller brackets one bounded immutable manifest chunk with `START BATCH POST : N`
and `END BATCH POST` in the **same function**. It invokes this function once per approved
row, records each returned error, and stops submitting rows on a rejection/error.
An empty returned error is only an immediate observation, not proof of a committed write.
The parent target restoration at line 034 and the one-field preservation behavior require
explicit fixture tests before any live implementation. Never substitute `SAVE TARGET`,
`CREATE TARGET`, insertion, or deletion if an existing object cannot be resolved.

## Partial commits, stopping, and concurrent changes

Batch posting is not documented as an all-or-nothing transaction. A function ending can
implicitly end/flush its batch; `RETURN` is not rollback. Capture durable intent before
dispatch and determine committed rows by independent read-back after `END BATCH POST`.
A timeout/disconnection leaves an uncertain result: reconcile IDs and never blindly retry.
Graceful stop finishes and verifies the in-flight chunk and dispatches no next chunk.
Do not kill Tally to interrupt a write; size chunks to bound stop latency.
An AlterID check followed by alteration is not documented as atomic compare-and-set.
Exclusive access is required until concurrency/locking behavior is proven; a revision
manifest alone does not close this time-of-check/time-of-use race.

## Preservation and benchmark gate

1. Use a separate company copy on a separately identified test endpoint; verify its identity
   before every write. Never benchmark by changing and reverting live vouchers.
2. Test missing IDs, duplicate rows, stale revisions, manually edited/protected rows,
   bank-credit vouchers, multiple matching credits, unsupported allocations, and interruption.
3. Compare complete before/after snapshots for every test voucher. Only the selected credit
   ledger name and explicitly reviewed Tally-maintained revision/audit fields may differ.
   Check GUID, date, number, narration, entry order, amounts, all flags, and all subcollections.
4. Verify every changed ID, unchanged excluded IDs, unchanged HDFC balance, source/destination
   signed balance deltas, and unchanged voucher count. Retain an actual-results CSV and log.
5. Benchmark 100, 500, 1,000, then larger bounded chunks only if useful. Measure discovery,
   snapshots, guards, writes, verification, and total time on the same fixture and endpoint.
   Compare with existing XML batch import and optimized reads; publish measured results.
6. Enable a production path only after all integrity tests pass and a meaningful total-time
   improvement is measured. Prepare the exact production manifest before execution.

## Transport boundary and official references

`Export/Function` can invoke code; an Export header alone is not a read-only guarantee.
A future mutation transport must be private to the validated native tool. Do not expose
arbitrary function names, TDL bodies, actions, or event handlers through raw read-only XML.

- [Voucher identity by MasterID](https://help.tallysolutions.com/docs/td9rel54/faq/6191.html)
- [Set Target, Set Value, Alter Target](https://help.tallysolutions.com/developer-reference/actions-events-buttons/what-are-procedural-object-collection-related-actions-in-tdl/)
- [Official LedgerEntries target/rename example](https://help.tallysolutions.com/article/DeveloperReference/tdlreference/release_3_0.htm)
- [Parent target restoration and function errors](https://help.tallysolutions.com/docs/td9rel54/tdlreference/user_defined_functions.htm)
- [Batch posting, implicit flush, locks, and backup](https://help.tallysolutions.com/what-are-procedural-file-i-o-related-actions-in-tdl/)
- [XML function requests and embedded TDL](https://help.tallysolutions.com/understanding-tally-xml-tags/)
- [Efficient collections and aggregation](https://help.tallysolutions.com/how-to-choose-the-right-approach-from-tdl/)
