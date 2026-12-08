# TallyPrime & Google Chrome MCP Servers

Modular [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) servers that bridge AI assistant access to **TallyPrime** (via XML / TDL Server) and **Google Chrome** (via Chrome DevTools Protocol / Remote Debugging Port).

---

## 📁 Repository Structure

```text
mcp/
├── packages/
│   ├── tally-server/              # TallyPrime MCP Server (HTTP XML / TDL)
│   │   ├── src/
│   │   │   ├── tally-client.ts    # XML parser, builder & HTTP client
│   │   │   ├── tdl-templates.ts   # Pre-built TDL / XML reports & vouchers
│   │   │   ├── tools.ts           # MCP tool registrations
│   │   │   └── index.ts           # Server entry point (stdio)
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   └── chrome-server/             # Google Chrome MCP Server (CDP / Puppeteer)
│       ├── src/
│       │   ├── chrome-client.ts   # Puppeteer-core CDP manager
│       │   ├── tools.ts           # MCP tool registrations
│       │   └── index.ts           # Server entry point (stdio)
│       ├── package.json
│       └── tsconfig.json
│
├── launch_chrome_debug.bat        # 1-Click launcher for Chrome with Debugging Port 9222
├── mcp_config.example.json        # MCP server configuration snippet for Antigravity
├── package.json                   # Root monorepo configuration
├── tsconfig.json
└── README.md
```

---

## 🚀 Quick Start & Setup

### 1. Build the Servers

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

### 3. Setting Up Google Chrome (Remote Debugging)

Chrome must be started with `--remote-debugging-port=9222`.

#### Option A: Use the included batch script (Recommended)
Double-click [launch_chrome_debug.bat](file:///C:/Users/HP/Mohammed/mcp/launch_chrome_debug.bat) or run:
```powershell
.\launch_chrome_debug.bat
```

#### Option B: Run via command line
```powershell
start chrome.exe --remote-debugging-port=9222 --user-data-dir="$env:TEMP\chrome-debug-profile"
```

> [!TIP]
> You can verify Chrome debugging is active by visiting `http://127.0.0.1:9222/json/version`.

---

## ⚙️ Connecting to Antigravity

Add the servers to your Antigravity global MCP config file at:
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
    },
    "chrome-debug": {
      "command": "node",
      "args": [
        "C:\\Users\\HP\\Mohammed\\mcp\\packages\\chrome-server\\dist\\index.js"
      ],
      "env": {
        "CHROME_HOST": "127.0.0.1",
        "CHROME_PORT": "9222"
      }
    }
  }
}
```

---

## Connecting to Codex CLI

Codex uses the same standard stdio servers as Antigravity. A separate implementation is unnecessary. Both servers have been registered in this machine's Codex configuration. Restart Codex and run `/mcp` to load and inspect them; `codex mcp list` shows the saved registrations.

For another installation, run these commands from this workspace after `npm install` and `npm run build`, adjusting the absolute paths for that machine:

```powershell
codex mcp add tally-prime --env TALLY_HOST=localhost --env TALLY_PORT=9000 -- node C:\Users\HP\Mohammed\mcp\packages\tally-server\dist\index.js
codex mcp add chrome-debug --env CHROME_HOST=127.0.0.1 --env CHROME_PORT=9222 -- node C:\Users\HP\Mohammed\mcp\packages\chrome-server\dist\index.js
codex mcp list
```

The project [`.codex/config.toml`](.codex/config.toml) also supplies startup and tool timeouts when Codex loads this trusted project's configuration. Its paths are specific to this workspace. See the [official Codex MCP guide](https://developers.openai.com/codex/mcp/) for configuration scope and trust requirements.

TallyPrime and Chrome are contacted only when their tools are called. Server startup and tool discovery do not require either application to be running. Set `companyName` on writes or use `tally_select_company` when several companies are loaded; `TALLY_COMPANY` can supply a server default.

## Reliability and data protection

- Arguments are checked against the published tool schemas; unknown argument names are errors. The Tally read tools accept the documented agy-cli aliases below. Both servers advertise read/write annotations and initialization instructions.
- Every XML-parsed export explicitly requests `$$SysName:XML`, including custom reports that omit `SVEXPORTFORMAT`. Responses are still validated so a failed export cannot appear as an empty successful report.
- Accounting voucher creation checks balanced entries, calendar dates, currency precision, and the workspace cash limit. Distributed batches require unique amounts and unoccupied working days; a crowded month or failed query aborts planning.
- Accounting batches read balances before and after posting. Distributed posting retrieves real voucher IDs and reports partial acceptance and reconciliation failures. A single Tally XML envelope is not a transaction; inspect results before retrying.
- Delete and alter tools retrieve the voucher by its actual Master ID and verify its date. Voucher **#134 dated 31-May-2025** is protected across these tools. Alteration uses an in-place request and never deletes the original as a fallback.
- Month undo first supports a `dryRun` preview, then requires explicit `masterIds` for deletion. Select only generated vouchers belonging to the requested operation; a ledger/month query alone does not establish ownership. Manually edited vouchers must be excluded.
- Raw XML imports are refused; use the native mutation tools. Chrome rejects unknown or ambiguous tab identifiers, and tab listing and selection use the same ordering and stable IDs.

These checks do not make operations across separate MCP processes or external Tally users transactional. Inventory invoice balance reconciliation and live GST portal extraction still require validation against the actual company and portal. The automated suite uses mocked business systems and does not post to live books.

### agy-cli argument compatibility

After rebuilding with `npm run build`, restart agy-cli or reconnect its `tally-prime` MCP server to load the updated JavaScript and tool schemas. An already-running Node process keeps the previous implementation.

For custom XML queries, use `xmlPayload`; `tdlXml` and `xml` are accepted as aliases. The server supplies the XML export format when absent. An explicit non-XML format is rejected because this tool returns parsed XML. For ledger monthly summaries, prefer `financialYearStart: "2025"`; `financialYear: "2025-2026"` and `financialYear: "2025-26"` select the same April 2025–March 2026 period. Conflicting aliases fail before contacting Tally.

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
| `tally_check_connection` | Verify TallyPrime connection & get active company | None |
| `tally_get_companies` | List all open/loaded companies in Tally | None |
| `tally_get_ledgers` | Get ledgers with closing balances and details | `groupName`, `companyName` |
| `tally_get_groups` | Get all account groups | `companyName` |
| `tally_get_stock_items` | Get inventory stock items, units, rates & balances | `companyName` |
| `tally_get_daybook` | Get Day Book vouchers for date / date range | `fromDate`, `toDate`, `companyName` |
| `tally_get_trial_balance` | Get Trial Balance financial report | `fromDate`, `toDate`, `companyName` |
| `tally_get_balance_sheet` | Get Balance Sheet financial report | `toDate`, `companyName` |
| `tally_get_profit_and_loss`| Get Profit & Loss Statement | `fromDate`, `toDate`, `companyName` |
| `tally_get_voucher` | Fetch full details by exact Master ID or voucher number/GUID | `masterId` or `voucherNumberOrGuid`, `companyName` |
| `tally_create_distributed_vouchers` | Distribute and post unique amounts on unoccupied working days, checking balances | `debitLedger`, `creditLedger`, `totalAmount`, numeric `month` and `year`, `maxAmountPerVoucher`, `dryRun` |
| `tally_undo_month_vouchers` | Preview a ledger/month, then delete explicitly selected generated vouchers | `ledgerName`, numeric `month` and `year`, `dryRun`, `masterIds` |
| `tally_delete_vouchers_batch` | Batch delete vouchers by Master IDs and Dates | `vouchers: [{ masterId, date }]` |
| `tally_alter_voucher` | Verify the target and alter in place, preserving the original on rejection | `masterId`, current `date`, optional `newDate`, `voucherType`, `entries` |
| `tally_get_ledger_monthly_summary` | Get FY month-by-month summary of Debits, Credits, and Closing Balance | `ledgerName`, `financialYearStart` |
| `tally_get_ledger_balance` | Snapshot of ledger balance; a missing ledger is an error | `ledgerName`, `asOnDate` |
| `tally_find_vouchers` | Search vouchers by ledger, date range, or type returning Master IDs | `ledgerName`, `fromDate`, `toDate`, `voucherType` |
| `tally_post_gst_closing_batch` | Post complete standard 4-voucher month-end GST closing batch | `monthDate`, `monthName`, `itcClaim`, `rcmInward`, `outputSetOff`, `cashSettlement` |
| `tally_get_ledger_vouchers` | Get exploded transaction vouchers for a ledger with date filter | `ledgerName`, `fromDate`, `toDate` |
| `tally_get_vouchers_by_type` | Get all vouchers of a voucher type for a date range | `voucherType`, `fromDate`, `toDate` |
| `tally_create_voucher` | Post a voucher (Receipt, Payment, Sales, Purchase, Journal, Contra) | `voucherType`, `date`, `entries`, `narration` |
| `tally_create_ledger` | Create a new ledger master | `name`, `parentGroup`, `openingBalance`, `gstin` |
| `tally_execute_tdl_xml` | Execute raw XML/TDL exports; imports must use native tools | `xmlPayload` (aliases: `tdlXml`, `xml`) |

---

### 🌐 Google Chrome Tools (`chrome-*`)

| Tool Name | Description | Key Arguments |
| :--- | :--- | :--- |
| `chrome_check_connection` | Check connection to Chrome & list tab count | None |
| `chrome_list_tabs` | List all open browser tabs (titles, URLs, IDs) | None |
| `chrome_open_tab` | Open a new tab (optionally with URL) | `url` |
| `chrome_close_tab` | Close a tab by index, title/URL, or active | `tabIdentifier` |
| `chrome_navigate` | Navigate tab to a URL | `url`, `tabIdentifier`, `waitUntil` |
| `chrome_get_content` | Extract rendered text or HTML (whole page or CSS selector) | `format` (`text`/`html`), `selector`, `tabIdentifier` |
| `chrome_evaluate_js` | Execute JavaScript in page context and return result | `script`, `tabIdentifier` |
| `chrome_click` | Click DOM element matching CSS selector | `selector`, `tabIdentifier`, `timeoutMs` |
| `chrome_click_by_text` | Click element by visible text (buttons, links, panels) | `text`, `tabIdentifier` |
| `chrome_type_text` | Type text into input/textarea element | `selector`, `text`, `clearFirst`, `tabIdentifier` |
| `chrome_press_key` | Press keyboard key/hotkey combination (e.g. Enter, Tab, Escape, ArrowDown) | `key`, `modifiers`, `tabIdentifier` |
| `chrome_wait_for_selector` | Wait for CSS selector to appear or reach visibility state | `selector`, `timeoutMs`, `visible`, `hidden` |
| `chrome_smart_extract` | Semantic extraction of inputs, dropdowns, buttons, cards, and tables | `containerSelector`, `tabIdentifier` |
| `chrome_take_screenshot` | Capture screenshot (returns base64 or saves PNG) | `path`, `fullPage`, `selector`, `tabIdentifier` |
| `chrome_extract_tables` | Extract all tables/grids on page into structured JSON | `tabIdentifier` |
| `chrome_extract_gstr3b_data` | Extract normalized figures from active GSTR-3B return | `tabIdentifier` |
| `chrome_extract_table61_matrix` | Deep-extract complete Table 6.1 Payment Matrix (ITC set-off, RCM, cash, interest, fees) | `tabIdentifier` |
| `chrome_fetch_gstr3b_period` | All-in-one automated extraction of GSTR-3B summary + Table 6.1 matrix for any FY/period | `financialYear`, `quarter`, `month` |
| `chrome_dismiss_modals` | Dismiss open dialogs/modals via Escape & close buttons | `tabIdentifier` |

---

## 🧠 Antigravity Skills & Agent Guidelines

This workspace includes built-in skills and rules for AI assistants in `.agents/`:

- **[`tally-accounting`](.agents/skills/tally-accounting/SKILL.md)**: Runbook for the workspace cash limits, distributed entry generation, in-place voucher alteration, and ledger balance reconciliation.
- **[`gst-portal-automation`](file:///C:/Users/HP/Mohammed/mcp/.agents/skills/gst-portal-automation/SKILL.md)**: Automated GST portal interaction, Table 4 ITC extraction, Table 6.1 matrix parsing, and 4-step closing batch posting.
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

The suite checks MCP initialization and tool discovery over stdio, agy-cli argument compatibility, explicit XML export format, rejected inputs, protected voucher mutations, partial imports with actual IDs, exact amount totals, date constraints, and Chrome tab selection. It uses mocked Tally responses and browser objects, including an HTTP fixture that rejects exports without an XML format setting.

To run either server during development:

```powershell
# Test Tally Server (in packages/tally-server)
cd packages/tally-server
npx tsx src/index.ts

# Test Chrome Server (in packages/chrome-server)
cd packages/chrome-server
npx tsx src/index.ts
```
