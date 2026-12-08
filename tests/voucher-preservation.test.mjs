import test from "node:test";
import assert from "node:assert/strict";
import { verifyVoucherPreservation as verify } from "../scripts/lib/voucher-preservation.mjs";

const expected = { entryIndex: 1, fromLedger: "Cash", toLedger: "UPI SALES", fullFetch: true, beforeSchema: "full-fetch-v1", afterSchema: "full-fetch-v1" };
function snapshots() {
  const before = { MASTERID: "59860", GUID: "company-guid-voucher-59860", DATE: "20250501", VOUCHERNUMBER: "14", VOUCHERTYPENAME: "Journal", NARRATION: "UPI receipt", PARTYLEDGERNAME: "HDFC BANK", ISINVOICE: "No", ISCANCELLED: "No", ISOPTIONAL: "No", ALTERID: "68139", VOUCHERKEY: "old", "@_VCHKEY": "old", "ALLLEDGERENTRIES.LIST": [{ LEDGERNAME: "HDFC BANK", AMOUNT: "-125.00", ISDEEMEDPOSITIVE: "Yes" }, { LEDGERNAME: "Cash", AMOUNT: "125.00", ISDEEMEDPOSITIVE: "No", "BANKALLOCATIONS.LIST": "" }] };
  const after = structuredClone(before);
  after["ALLLEDGERENTRIES.LIST"][1].LEDGERNAME = "UPI SALES";
  return { before, after };
}

test("allows exactly one ledger rename and root system identifiers without mutating snapshots", () => {
  const { before, after } = snapshots(), saved = structuredClone(before);
  after.ALTERID = "99999"; after.VOUCHERKEY = "new"; after["@_VCHKEY"] = "new";
  assert.equal(verify(before, after, expected).success, true);
  assert.deepEqual(before, saved);
});

test("normalizes scalar TYPE wrappers and empty list representations only", () => {
  const { before, after } = snapshots();
  for (const empty of ["", [], {}, null, { "@_TYPE": "Collection" }, [{}]]) {
    after.MASTERID = { "#text": "59860", "@_TYPE": "Number" };
    after["ALLLEDGERENTRIES.LIST"][0].AMOUNT = { "#text": "-125.00", "@_TYPE": "Amount" };
    after["ALLLEDGERENTRIES.LIST"][1]["BANKALLOCATIONS.LIST"] = empty;
    assert.equal(verify(before, after, expected).success, true);
  }
  delete after["ALLLEDGERENTRIES.LIST"][1]["BANKALLOCATIONS.LIST"];
  assert.equal(verify(before, after, expected).success, true);
});

test("fails closed on incomplete exports, identity, schema and selection", () => {
  for (const key of ["MASTERID", "GUID", "DATE", "NARRATION", "ALLLEDGERENTRIES.LIST"]) {
    const { before, after } = snapshots(); delete before[key]; delete after[key];
    assert.equal(verify(before, after, expected).success, false, key);
  }
  for (const patch of [{ fullFetch: false }, { afterSchema: "narrow" }, { beforeSchema: "", afterSchema: "" }, { entryIndex: 0 }, { fromLedger: "UPI SALES" }, { toLedger: "Cash" }]) {
    const { before, after } = snapshots(); assert.equal(verify(before, after, { ...expected, ...patch }).success, false);
  }
  const { before, after } = snapshots(); after.GUID = "another-guid";
  assert.ok(verify(before, after, expected).diffs.some(d => d.path === "/GUID"));
});

test("detects amounts, debit direction, narration, date, allocations and unknown fields", () => {
  const changes = [v => { v.NARRATION += " changed"; }, v => { v.DATE = "20250502"; }, v => { v["ALLLEDGERENTRIES.LIST"][0].AMOUNT = "-126.00"; }, v => { v["ALLLEDGERENTRIES.LIST"][0].ISDEEMEDPOSITIVE = "No"; }, v => { v["ALLLEDGERENTRIES.LIST"][0].LEDGERNAME = "OTHER BANK"; }, v => { v["ALLLEDGERENTRIES.LIST"][1]["BANKALLOCATIONS.LIST"] = { NAME: "bank ref" }; }, v => { v["UDF:UNKNOWN"] = "new metadata"; }];
  for (const change of changes) {
    const { before, after } = snapshots(); change(after);
    assert.equal(verify(before, after, expected).success, false);
  }
  const { before, after } = snapshots(); before["UDF:UNKNOWN"] = "preserve";
  assert.ok(verify(before, after, expected).diffs.some(d => d.path === "/UDF:UNKNOWN"));
});

test("rejects Tally-derived GST and party flags rather than whitelisting financial changes", () => {
  const { before, after } = snapshots();
  before.VCHGSTSTATUSISUNCERTAIN = "No"; after.VCHGSTSTATUSISUNCERTAIN = "Yes";
  before.VOUCHERTYPEORIGNAME = ""; after.VOUCHERTYPEORIGNAME = "Journal";
  const entry = after["ALLLEDGERENTRIES.LIST"][1];
  entry.GSTOVRDNTAXABILITY = "Taxable"; entry.GSTHSNNAME = "996331";
  entry["RATEDETAILS.LIST"] = [{ GSTRATEDUTYHEAD: "CGST", GSTRATE: "2.5" }];
  before["ALLLEDGERENTRIES.LIST"][1].ISPARTYLEDGER = "Yes"; entry.ISPARTYLEDGER = "No";
  const result = verify(before, after, expected);
  assert.equal(result.success, false);
  for (const suffix of ["VCHGSTSTATUSISUNCERTAIN", "VOUCHERTYPEORIGNAME", "GSTOVRDNTAXABILITY", "GSTHSNNAME", "RATEDETAILS.LIST", "ISPARTYLEDGER"]) assert.ok(result.diffs.some(d => d.path.endsWith(suffix)), suffix);
});

test("nested audit identifiers require explicit, restricted review with a reason", () => {
  const { before, after } = snapshots();
  after["ALLLEDGERENTRIES.LIST"][1]["OLDAUDITENTRYIDS.LIST"] = { OLDAUDITENTRYIDS: "7" };
  assert.equal(verify(before, after, expected).success, false);
  const path = "/ALLLEDGERENTRIES.LIST/1/OLDAUDITENTRYIDS.LIST";
  assert.equal(verify(before, after, { ...expected, reviewedAuditPaths: [{ path, reason: "Reviewed copied-company audit append" }] }).success, true);
  assert.equal(verify(before, after, { ...expected, reviewedAuditPaths: [{ path, reason: "" }] }).success, false);
  assert.equal(verify(before, after, { ...expected, reviewedAuditPaths: [{ path: "/GUID", reason: "Ignore" }] }).success, false);
});

test("excludes protected and manually edited vouchers, while allowing #134 on a different day", () => {
  for (const patch of [{ DATE: "20250531", VOUCHERNUMBER: "134" }, { ALTEREDBY: "User" }, { ALTEREDON: "20251001" }]) {
    const { before, after } = snapshots(); Object.assign(before, patch); Object.assign(after, patch);
    assert.equal(verify(before, after, expected).success, false);
  }
  const { before, after } = snapshots(); before.VOUCHERNUMBER = after.VOUCHERNUMBER = "134";
  assert.equal(verify(before, after, expected).success, true);
});
