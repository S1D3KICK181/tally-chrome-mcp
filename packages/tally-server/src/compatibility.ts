/** Normalize only the argument variants observed in agy-cli read-only calls. */
export function normalizeReadArguments(name: string, input: Record<string, unknown>): Record<string, unknown> {
  let args = { ...input };
  if (name === "tally_execute_tdl_xml") {
    // agy-cli sometimes forwards its call_mcp_tool routing envelope as Arguments.
    // Never discard real arguments, redirect to another tool, or unwrap mutations.
    for (let depth = 0; "Arguments" in args; depth++) {
      if (depth >= 3) throw new Error("Too many nested Arguments; pass { xmlPayload: '...' } directly");
      if (Object.keys(args).some(key => !["Arguments", "ServerName", "ToolName"].includes(key))) {
        throw new Error("Do not mix the agy-cli routing envelope with tool arguments; pass { xmlPayload: '...' } directly");
      }
      if ((args.ToolName !== undefined && args.ToolName !== name) ||
          (args.ServerName !== undefined && args.ServerName !== "tally-prime")) {
        throw new Error("The nested agy-cli ServerName/ToolName does not match tally-prime/tally_execute_tdl_xml");
      }
      let nested = args.Arguments;
      if (typeof nested === "string") {
        try { nested = JSON.parse(nested); }
        catch { throw new Error("Nested Arguments must be a JSON object"); }
      }
      if (!nested || typeof nested !== "object" || Array.isArray(nested)) {
        throw new Error("Nested Arguments must be a JSON object");
      }
      args = { ...nested };
    }
    for (const alias of ["tdlXml", "xml"]) {
      if (args[alias] === undefined) continue;
      if (args.xmlPayload !== undefined && args.xmlPayload !== args[alias]) {
        throw new Error(`xmlPayload and ${alias} conflict; supply only xmlPayload`);
      }
      args.xmlPayload = args[alias];
      delete args[alias];
    }
  }
  if (name === "tally_get_ledger_monthly_summary" && args.financialYear !== undefined) {
    const value = args.financialYear;
    const match = typeof value === "string" && /^([1-9]\d{3})(?:-(\d{2}|\d{4}))?$/.exec(value.trim());
    if (!match || (match[2] && Number(match[2]) !== (Number(match[1]) + 1) % (match[2].length === 2 ? 100 : 10000))) {
      throw new Error("financialYear must be a starting year or consecutive FY, e.g. '2025', '2025-26', or '2025-2026'");
    }
    if (args.financialYearStart !== undefined && args.financialYearStart !== match[1]) {
      throw new Error("financialYearStart and financialYear conflict; supply only financialYearStart");
    }
    args.financialYearStart = match[1];
    delete args.financialYear;
  }
  return args;
}
