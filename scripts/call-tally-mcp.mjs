// General stdio MCP request runner; all accounting logic stays in the native tools.
// Usage: node scripts/call-tally-mcp.mjs requests.json results.jsonl [--stop-file stop.flag]
// Create stop.flag to finish the in-flight request and stop before the next one.
// Prefer the stop file on Windows; force-killing the terminal/process tree
// cannot guarantee that the final response reaches this journal.
import { readFile, open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createStopController, runMcpRequests } from "./mcp-request-loop.mjs";

const args = process.argv.slice(2);
const [inputPath, outputPath, stopOption, stopFile] = args;
if (!inputPath || !outputPath || (args.length !== 2 && (args.length !== 4 || stopOption !== "--stop-file" || !stopFile))) throw new Error("Usage: node scripts/call-tally-mcp.mjs requests.json results.jsonl [--stop-file stop.flag]");
const stop = createStopController({ stopFile, onStopRequested: ({ reason }) => console.error(`Stop requested (${reason}); waiting for any in-flight MCP request and its durable result.`) });
let output, client;
try {
  const input = JSON.parse(await readFile(inputPath, "utf8"));
  const requests = Array.isArray(input) ? input : [input];
  output = await open(outputPath, "wx");
  client = new Client({ name: "tally-mcp-request-runner", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../packages/tally-server/dist/index.js", import.meta.url))], env: { ...process.env, TALLY_TIMEOUT_MS: process.env.TALLY_TIMEOUT_MS || "180000" }, stderr: "pipe" });
  transport.stderr?.on("data", chunk => process.stderr.write(chunk));
  // Avoid starting a server at all when the stop file already exists.
  if (!await stop.poll()) {
    try { await client.connect(transport); }
    catch (error) { if (!await stop.poll()) throw error; }
  }
  const outcome = await runMcpRequests({ requests, output, stop, callTool: request => client.callTool(request, undefined, { timeout: 600000 }), onProgress: progress => console.log(JSON.stringify(progress)) });
  console.log(JSON.stringify(outcome));
  if (outcome.status === "failed") process.exitCode = 1;
} finally {
  try { await client?.close(); }
  finally { try { await output?.close(); } finally { stop.dispose(); } }
}
