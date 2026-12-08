/**
 * OFFLINE gate for copied-company benchmarks, not authorisation to write to Tally.
 * Both snapshots MUST use the same full-fetch export schema. Callers attest this
 * explicitly: omitted fields cannot be recovered or proven preserved here.
 * All nonempty fields, including unknown UDFs and GST metadata, are compared.
 */
const ROOT_AUDIT_PATHS = ["/ALTERID", "/VOUCHERKEY", "/@_VCHKEY"];
const AUDIT_NAMES = new Set(["ALTERID", "VOUCHERKEY", "@_VCHKEY", "OLDAUDITENTRYIDS.LIST"]);
const REQUIRED = ["MASTERID", "GUID", "DATE", "VOUCHERNUMBER", "VOUCHERTYPENAME", "NARRATION", "PARTYLEDGERNAME", "ISINVOICE", "ISCANCELLED", "ISOPTIONAL"];
const own = (o, k) => Object.hasOwn(o, k);
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
const escape = s => s.replace(/~/g, "~0").replace(/\//g, "~1");
const empty = v => v === "" || v === null || v === undefined || (Array.isArray(v) && !v.length) || (record(v) && !Object.keys(v).length);

function normalize(value, list = false) {
  if (list) {
    const items = Array.isArray(value) ? value : [value];
    return items.map(v => normalize(v)).filter(v => !empty(v));
  }
  if (Array.isArray(value)) return value.map(v => normalize(v));
  if (!record(value)) return value == null ? "" : String(value);
  const keys = Object.keys(value).filter(k => k !== "@_TYPE");
  if (!keys.length) return "";
  if (keys.length === 1 && keys[0] === "#text") return normalize(value["#text"]);
  const result = Object.create(null);
  for (const key of keys) {
    const v = normalize(value[key], key.endsWith(".LIST"));
    // Missing and present-but-empty collections carry the same information.
    if (key.endsWith(".LIST") && empty(v)) continue;
    result[key] = v;
  }
  return result;
}

/**
 * expectation: {entryIndex, fromLedger, toLedger, fullFetch: true,
 *   beforeSchema, afterSchema, reviewedAuditPaths?: [{path, reason}]}
 * Schema strings identify the exact export definition, ideally its SHA-256.
 * Only explicitly reviewed audit fields can be added to the default exclusions.
 */
export function verifyVoucherPreservation(before, after, expectation = {}) {
  const diffs = [], ignoredPaths = new Set(ROOT_AUDIT_PATHS);
  const fail = (path, reason, oldValue, newValue) => diffs.push({ path, reason, before: oldValue, after: newValue });
  const finish = () => ({ success: diffs.length === 0, diffs, allowedAuditPaths: [...ignoredPaths] });
  const e = expectation;
  if (!record(e) || e.fullFetch !== true || typeof e.beforeSchema !== "string" || !e.beforeSchema.trim() || e.beforeSchema !== e.afterSchema) {
    fail("", "Same full-fetch schema must be explicitly attested for both snapshots");
    return finish();
  }
  if (!record(before) || !record(after)) {
    fail("", "Both complete raw voucher objects are required");
    return finish();
  }
  if (!Number.isSafeInteger(e.entryIndex) || e.entryIndex < 0 || typeof e.fromLedger !== "string" || !e.fromLedger.trim() || typeof e.toLedger !== "string" || !e.toLedger.trim() || e.fromLedger === e.toLedger) {
    fail("", "An exact entry index and distinct source/destination ledger names are required");
    return finish();
  }
  if (e.reviewedAuditPaths !== undefined && !Array.isArray(e.reviewedAuditPaths)) {
    fail("", "reviewedAuditPaths must be an array of explicit audit reviews");
    return finish();
  }
  for (const review of e.reviewedAuditPaths ?? []) {
    const leaf = typeof review?.path === "string" ? review.path.split("/").at(-1) : "";
    if (!review?.path?.startsWith("/") || !AUDIT_NAMES.has(leaf) || typeof review.reason !== "string" || !review.reason.trim()) {
      fail(review?.path ?? "", "Only named audit identifiers with an explicit review reason can be excluded");
    } else ignoredPaths.add(review.path);
  }
  const a = normalize(before), b = normalize(after);
  if (!record(a) || !record(b)) {
    fail("", "Snapshots cannot be empty or scalar wrappers");
    return finish();
  }
  for (const [side, voucher] of [["before", a], ["after", b]]) {
    for (const key of REQUIRED) {
      if (!own(voucher, key) || typeof voucher[key] !== "string") fail(`/${key}`, `${side}: missing or nonscalar required field`);
    }
    for (const key of ["MASTERID", "GUID", "DATE", "VOUCHERNUMBER", "VOUCHERTYPENAME"]) {
      if (typeof voucher[key] !== "string" || !voucher[key].trim()) fail(`/${key}`, `${side}: nonempty identity/header required`);
    }
    if (!/^[1-9]\d*$/.test(voucher.MASTERID ?? "")) fail("/MASTERID", `${side}: invalid Master ID`);
    if (!/^\d{8}$/.test(voucher.DATE ?? "")) fail("/DATE", `${side}: expected YYYYMMDD date`);
    if (voucher.DATE === "20250531" && voucher.VOUCHERNUMBER?.trim() === "134") fail("", `${side}: voucher #134 dated 31-May-2025 is protected`);
    for (const key of ["ALTEREDBY", "ALTEREDON"]) {
      if (own(voucher, key) && !empty(voucher[key])) fail(`/${key}`, `${side}: manually edited voucher requires exclusion`);
    }
    const entries = voucher["ALLLEDGERENTRIES.LIST"];
    if (!Array.isArray(entries) || entries.length < 2) {
      fail("/ALLLEDGERENTRIES.LIST", `${side}: complete ledger entries required`);
      continue;
    }
    entries.forEach((entry, index) => {
      const path = `/ALLLEDGERENTRIES.LIST/${index}`;
      if (!record(entry) || typeof entry.LEDGERNAME !== "string" || !entry.LEDGERNAME.trim() || !/^-?\d+(\.\d+)?$/.test(entry.AMOUNT ?? "") || !["Yes", "No"].includes(entry.ISDEEMEDPOSITIVE)) fail(path, `${side}: incomplete ledger entry`);
    });
  }
  const entries = a["ALLLEDGERENTRIES.LIST"], afterEntries = b["ALLLEDGERENTRIES.LIST"];
  const changePath = `/ALLLEDGERENTRIES.LIST/${e.entryIndex}/LEDGERNAME`;
  if (!Array.isArray(entries) || !record(entries[e.entryIndex]) || entries[e.entryIndex].LEDGERNAME !== e.fromLedger) fail(changePath, "Selected before entry does not match the source ledger");
  if (!Array.isArray(afterEntries) || !record(afterEntries[e.entryIndex]) || afterEntries[e.entryIndex].LEDGERNAME !== e.toLedger) fail(changePath, "Selected after entry does not match the destination ledger");
  // Compare the entire expected voucher, after changing exactly one method.
  if (Array.isArray(entries) && record(entries[e.entryIndex])) entries[e.entryIndex].LEDGERNAME = e.toLedger;
  function compare(oldValue, newValue, path) {
    if (ignoredPaths.has(path)) return;
    if (Array.isArray(oldValue) && Array.isArray(newValue)) {
      if (oldValue.length !== newValue.length) fail(path, "Collection length changed", oldValue.length, newValue.length);
      for (let i = 0; i < Math.max(oldValue.length, newValue.length); i++) compare(oldValue[i], newValue[i], `${path}/${i}`);
    } else if (record(oldValue) && record(newValue)) {
      for (const key of new Set([...Object.keys(oldValue), ...Object.keys(newValue)])) {
        const next = `${path}/${escape(key)}`;
        if (ignoredPaths.has(next)) continue;
        if (!own(oldValue, key) || !own(newValue, key)) fail(next, "Field missing from one snapshot", oldValue[key], newValue[key]);
        else compare(oldValue[key], newValue[key], next);
      }
    } else if (oldValue !== newValue) fail(path, "Unintended value or representation change", oldValue, newValue);
  }
  compare(a, b, "");
  return finish();
}
