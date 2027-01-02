# TallyPrime MCP Server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that connects AI agents such as Claude Code, Antigravity and Codex to **TallyPrime** (via its XML / TDL server).

---

## 📁 Repository Structure

```text
mcp/
├── packages/
│   └── tally-server/              # TallyPrime MCP Server (HTTP XML / TDL)
│       ├── src/
│       │   ├── tally-client.ts    # XML parser, builder & HTTP client
│       │   ├── tdl-templates.ts   # Pre-built TDL / XML reports & vouchers
│       │   ├── reports.ts         # Read-only report queries and parsers
│       │   ├── tools.ts           # MCP tool registrations
│       │   └── index.ts           # Server entry point (stdio)
│       ├── package.json
│       └── tsconfig.json
│
├── mcp_config.example.json        # MCP server configuration snippet for Antigravity
├── package.json                   # Root monorepo configuration
├── tsconfig.json
└── README.md
```

---

## 🚀 Quick Start & Setup

### 1. Build the Server

From the root `mcp` folder:
```powershell
# Install dependencies
npm install

# Build TypeScript to JavaScript
npm run build
```

---

### 2. Setting Up TallyPrime

1. Open **TallyPrime**.
2. Press **F1** (Help) > **Settings** > **Connectivity**.
3. Set **Client/Server configuration**:
   - **TallyPrime acts as**: `Both` or `Server`
   - **Enable ODBC**: `Yes`
   - **Port**: `9000` (default)
4. Restart TallyPrime if prompted.
5. Open your company in TallyPrime.

> [!TIP]
> You can test the connection by visiting `http://localhost:9000` in your browser. Tally will return an XML status response.

---

## ⚙️ Connecting to Antigravity

Add the server to your Antigravity global MCP config file at:
`C:\Users\HP\.gemini\config\mcp_config.json`

```json
{
  "mcpServers": {
    "tally-prime": {
      "command": "node",
      "args": [
        "C:\\Users\\HP\\Mohammed\\mcp\\packages\\tally-server\\dist\\index.js"
      ],
      "env": {
        "TALLY_HOST": "localhost",
        "TALLY_PORT": "9000"
      }
    }
  }
}
```

---

## Connecting to Claude Code

The project [`.mcp.json`](.mcp.json) registers the server. Its path is specific to this machine. Run `npm run build`, start Claude Code in this folder and approve the server. The skills are in `.claude/skills/`, a copy of `.agents/skills/`; change both together.

## Connecting to Codex CLI

Codex uses the same stdio server as Antigravity. Restart Codex and run `/mcp` to load and inspect it; `codex mcp list` shows the saved registrations.

For another installation, run these commands from this workspace after `npm install` and `npm run build`, adjusting the absolute paths for that machine:

```powershell
codex mcp add tally-prime --env TALLY_HOST=localhost --env TALLY_PORT=9000 -- node C:\Users\HP\Mohammed\mcp\packages\tally-server\dist\index.js
codex mcp list
```

The project [`.codex/config.toml`](.codex/config.toml) also supplies startup and tool timeouts when Codex loads this trusted project's configuration. Its paths are specific to this workspace. See the [official Codex MCP guide](https://developers.openai.com/codex/mcp/) for configuration scope and trust requirements.

TallyPrime is contacted only when a tool is called. Server startup and tool discovery do not need it to be running. Set `companyName` on writes or use `tally_select_company` when several companies are loaded; `TALLY_COMPANY` can supply a server default.

## Reliability and data protection

- Arguments are checked against the published tool schemas; unknown argument names are errors. The Tally read tools accept the documented agy-cli aliases below. The server advertises read/write annotations and initialization instructions.
- Every XML-parsed export explicitly requests `$$SysName:XML`, including custom reports that omit `SVEXPORTFORMAT`. Responses are still validated so a failed export cannot appear as an empty successful report.
- Accounting voucher creation checks balanced entries, calendar dates, currency precision, and the workspace cash limit. Distributed batches require unique amounts and unoccupied working days; a crowded month or failed query aborts planning.
- Accounting batches read balances before and after posting. Distributed posting retrieves real voucher IDs and reports partial acceptance and reconciliation failures. A single Tally XML envelope is not a transaction; inspect results before retrying.
- Delete and alter tools retrieve the voucher by its actual Master ID and verify its date. Voucher **#134 dated 31-May-2025** is protected across these tools. Alteration uses an in-place request and never deletes the original as a fallback.
- Month undo first supports a `dryRun` preview, then requires explicit `masterIds` for deletion. Select only generated vouchers belonging to the requested operation; a ledger/month query alone does not establish ownership. Manually edited vouchers must be excluded.
- Tally answers one request at a time and keeps working on a request after the server stops waiting. After a timeout, the server sends nothing more until Tally responds again. Reports avoid asking for every ledger's balance at once, which can freeze Tally.
- Raw XML imports are refused; use the native mutation tools.

These checks do not make operations across separate MCP processes or external Tally users transactional. Inventory invoice balance reconciliation still requires validation against the actual company. The automated suite uses mocked business systems and does not post to live books.

### agy-cli argument compatibility

After rebuilding with `npm run build`, restart agy-cli or reconnect its `tally-prime` MCP server to load the updated JavaScript and tool schemas. An already-running Node process keeps the previous implementation.

For custom XML queries, use `xmlPayload`; `tdlXml` and `xml` are accepted as aliases. The server supplies the XML export format when absent. An explicit non-XML format is rejected. The reply holds the XML itself, cut to `maxChars`. For ledger monthly summaries, prefer `financialYearStart: "2025"`; `financialYear: "2025-2026"` and `financialYear: "2025-26"` select the same April 2025–March 2026 period. Conflicting aliases fail before contacting Tally.

For voucher details, `tally_get_voucher` accepts `masterId: 18248` or `masterId: "18248"` for an exact ID lookup. `voucherNumberOrGuid` continues to support voucher numbers, GUIDs and legacy ID searches. Supply one selector. Explicit Master IDs are verified against the response, and ambiguous results fail instead of silently returning the first voucher.

`tally_alter_voucher` also accepts `ledgerReplacementBatch` for 1–100 explicitly selected, two-entry Journal vouchers without bank/bill/cost allocations. Supply source and destination credit ledgers, the debit ledger, a case-insensitive narration filter, a single-month date range, expected total, and each voucher's Master ID, date, number, amount and last `expectedAlterId`. It previews unless `dryRun: false`. All selections are checked before one in-place import; every voucher and all three signed ledger balances are verified afterward. Optional `expectedBalances` rejects changes since the last checkpoint. A failed or timed-out import is never retried automatically; inspect per-voucher statuses before resuming.

For long sequences of MCP requests, `node scripts/call-tally-mcp.mjs requests.json results.jsonl` starts a fresh stdio Tally MCP server and submits a request object (or array of requests) through the SDK. This transport runner contains no accounting logic, writes durable results after each call, refuses to overwrite an existing result file, and stops at the first tool error. Accounting changes remain inside the native MCP tools.

Add `--stop-file stop.flag` to enable a cooperative stop. Create that file when stopping is needed: the runner finishes the in-flight native call, saves its result, writes a durable `stopped` checkpoint, and submits no next request. A pre-existing flag prevents any requests. Prefer this mechanism on Windows; terminating a process tree can still lose the final response. SIGINT/SIGTERM handlers also drain active server operations and reject queued operations before shutdown. A stopped run must be reconciled before preparing a new manifest; the runner never resumes or retries mutations automatically.

Batch responses include `timingsMs` for preflight voucher reads, balances before, import, voucher verification, balances after, and total time. Preview results have zero import/verification time. These measurements separate database write costs from query overhead without removing any accounting checks.

For larger workloads, see the [native bulk alteration design](docs/bulk-alteration-native-design.md). Its TDL prototype is unvalidated and has no execution hook. Benchmark it on a separately identified company copy before use. Compare Tally running beside local data with network-share access, and compare every voucher field using the offline verifier in `scripts/lib/voucher-preservation.mjs`; a matching bank balance alone does not establish field preservation. Unknown GST-related changes fail this check. No large-batch throughput claim has been validated.

When agy-cli uses `call_mcp_tool`, keep routing fields outside the tool arguments:

```json
{
  "ServerName": "tally-prime",
  "ToolName": "tally_get_ledger_monthly_summary",
  "Arguments": {
    "ledgerName": "Sales @ Nil",
    "financialYearStart": "2025"
  }
}
```

The raw XML tool also tolerates up to three accidentally nested `Arguments` envelopes for this same server/tool, without accepting unknown fields or bypassing its read-only checks. A bridge error about missing outer `ServerName` or `ToolName` occurs before the MCP server receives the call; correct the envelope as shown above.

## Available tools

### 📊 TallyPrime Tools (`tally-*`)

| Tool Name | Description | Key Arguments |
| :--- | :--- | :--- |
| `tally_check_connection` | Check Tally, list the open companies and show which one is used | None |
| `tally_select_company` | Choose the default company; it must be open in Tally | `companyName` |
| `tally_get_ledgers` | Ledger names and groups; balances, PAN, GSTIN and bank details for a group of up to 50 ledgers | `groupName`, `nameContains`, `includeDetails`, `limit`, `offset` |
| `tally_get_groups` | All account groups | `companyName` |
| `tally_get_stock_items` | Stock items, or one item as on a date | `stockItemName`, `asOnDate`, `limit`, `offset` |
| `tally_get_trial_balance` | Trial Balance with each amount counted once in the totals | `fromDate`, `toDate`, `explode`, `includeOpening`, `includeTransactions` |
| `tally_get_balance_sheet` | Balance Sheet groups, their largest items and both totals | `toDate`, `itemsPerGroup` |
| `tally_get_profit_and_loss` | Income and expense groups, their ledgers and the net result | `fromDate`, `toDate`, `itemsPerGroup` |
| `tally_get_gst_annual_computation` | GST Annual Computation: tax on sales and input tax credit, listing any vouchers left out | `fromDate`, `toDate` |
| `tally_get_ledger_balance` | Balance of one ledger; a missing ledger is an error | `ledgerName`, `asOnDate` |
| `tally_get_ledger_monthly_summary` | Month-by-month totals of one ledger for a financial year | `ledgerName`, `financialYearStart` |
| `tally_get_ledger_vouchers` | Statement of one ledger with totals | `ledgerName`, `fromDate`, `toDate`, `limit`, `offset` |
| `tally_find_vouchers` | Search by period, type, ledger, narration or stock item. With only dates it is the day book | `fromDate`, `toDate`, `voucherType`, `ledgerName`, `narrationContains`, `stockItemName`, `limit`, `offset` |
| `tally_get_voucher` | One voucher in full, by exact Master ID or voucher number/GUID | `masterId` or `voucherNumberOrGuid`, `includeRaw` |
| `tally_get_contractor_audit_summary` | Audit readiness flags for a contractor's books | `fromDate`, `toDate` |
| `tally_execute_tdl_xml` | Raw XML/TDL export for reports the other tools do not cover; imports are refused | `xmlPayload` (aliases: `tdlXml`, `xml`), `maxChars` |
| `tally_create_voucher` | Post one voucher and verify the balances | `voucherType`, `date`, `entries`, `narration` |
| `tally_create_distributed_vouchers` | Split a total over working days | `debitLedger`, `creditLedger`, `totalAmount`, `month`, `year`, `dryRun` |
| `tally_post_gst_closing_batch` | Post the month-end GST closing journals | `monthDate`, `monthName`, `itcClaim`, `rcmInward`, `outputSetOff`, `cashSettlement`, `dryRun` |
| `tally_alter_voucher` | Alter a voucher in place; the original survives a rejection | `masterId`, current `date`, `voucherType`, `entries` |
| `tally_reclassify_ledger_batch` | Move imported bank vouchers from one contra ledger to the right ledgers (previews by default) | `fromLedger`, `counterpartyBankLedger`, `vouchers`, `dryRun` |
| `tally_delete_vouchers_batch` | Delete one or more vouchers after checking all of them | `vouchers: [{ masterId, date }]` |
| `tally_undo_month_vouchers` | Preview a ledger/month, then delete the vouchers you select | `ledgerName`, `month`, `year`, `dryRun`, `masterIds` |
| `tally_create_ledger` | Create a ledger and read it back; refuses an existing name | `name`, `parentGroup`, `openingBalance`, `openingBalanceType`, `gstin` |
| `tally_alter_ledger` | Change a ledger's name, group, opening balance or statutory details | `ledgerName`, `dryRun` |
| `tally_create_group` | Create an account group | `name`, `parentGroup`, `dryRun` |

Replies are compact JSON. Lists carry `total`, `truncated` and, when there is more, `nextOffset`. Balances are positive amounts with a `Dr` or `Cr` side.

These tools were merged into others:

| Removed | Use |
| :--- | :--- |
| `tally_get_companies` | `tally_check_connection` |
| `tally_get_daybook`, `tally_get_vouchers_by_type`, `tally_find_vouchers_by_stock_item` | `tally_find_vouchers` |
| `tally_get_stock_item_balance` | `tally_get_stock_items` with `stockItemName` |
| `tally_delete_voucher` | `tally_delete_vouchers_batch` |
| `tally_post_gst_month_closing` | `tally_post_gst_closing_batch` |

The former Chrome tools (`chrome_*`) were removed: AI agents now have their own browsers. The [`gst-portal-automation`](.agents/skills/gst-portal-automation/SKILL.md) skill explains how to read the GST portal with one.

---

## 🧠 Antigravity Skills & Agent Guidelines

This workspace includes built-in skills and rules for AI assistants in `.agents/`:

- **[`tally-accounting`](.agents/skills/tally-accounting/SKILL.md)**: Runbook for the workspace cash limits, distributed entry generation, in-place voucher alteration, and ledger balance reconciliation.
- **[`gst-portal-automation`](file:///C:/Users/HP/Mohammed/mcp/.agents/skills/gst-portal-automation/SKILL.md)**: Reading GSTR-3B with the agent's own browser and posting the 4-step closing batch.
- **[`AGENTS.md`](file:///C:/Users/HP/Mohammed/mcp/AGENTS.md)**: Workspace operational rules enforcing native tool usage over ad-hoc scripts, data preservation (e.g. Voucher #134 protection), and pre/post verification checks.

---

## 📘 GST Automation & Month-End Closing Documentation

For complete accounting rationale, GSTR-3B table mappings, double-entry XML signing conventions, and step-by-step instructions for running any month/quarter, see:

👉 **[`GST_CLOSING_WORKFLOW.md`](file:///C:/Users/HP/Mohammed/mcp/GST_CLOSING_WORKFLOW.md)**

---

## 🧪 Testing Locally

Run the build and offline regression suite from the workspace root:

```powershell
npm test
```

The suite checks MCP initialization and tool discovery over stdio, agy-cli argument compatibility, explicit XML export format, rejected inputs, protected voucher mutations, partial imports with actual IDs, exact amount totals, and date constraints. It uses mocked Tally responses, including an HTTP fixture that rejects exports without an XML format setting.

To run the server during development:

```powershell
# Test Tally Server (in packages/tally-server)
cd packages/tally-server
npx tsx src/index.ts
```
