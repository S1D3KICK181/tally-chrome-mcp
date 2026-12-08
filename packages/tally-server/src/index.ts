#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { TallyClient } from "./tally-client.js";
import { registerTallyTools } from "./tools.js";
import { setImmediate as nextTurn } from "node:timers/promises";

async function main() {
  const host = process.env.TALLY_HOST || "localhost";
  const port = Number(process.env.TALLY_PORT || "9000");
  const timeoutMs = Number(process.env.TALLY_TIMEOUT_MS || "60000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("TALLY_PORT must be an integer between 1 and 65535");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new Error("TALLY_TIMEOUT_MS must be a positive integer");

  const tallyClient = new TallyClient({ host, port, timeoutMs });
  tallyClient.setDefaultCompany(process.env.TALLY_COMPANY);

  const server = new Server(
    {
      name: "tally-prime-mcp-server",
      version: "1.0.0"
    },
    {
      instructions: "Select companyName before writes when multiple companies are open. Prefer native tools. Voucher #134 on 31-May-2025 is protected. Cash payment/journal vouchers must respect the workspace ₹10,000 per payee/day limit. Distributed batches use unique amounts and unoccupied working days, and verify balances before and after. Preview month undo with dryRun, then supply explicit generated voucher masterIds. Imports may partially succeed: inspect returned results before retrying.",
      capabilities: {
        tools: {}
      }
    }
  );

  const lifecycle = registerTallyTools(server, tallyClient);
  let shutdown: Promise<void> | undefined;
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {
    if (shutdown) return;
    console.error(`[Tally-MCP] ${signal}: finishing active requests and verification before shutdown.`);
    shutdown = (async () => {
      await lifecycle.requestShutdown();
      // Let the SDK enqueue the completed tool responses before closing stdio.
      await nextTurn();
      await server.close();
      // Natural exit flushes stdout; process.exit() could lose the final result.
      process.exitCode = 0;
    })().catch(error => {
      console.error("[Tally-MCP] Error during shutdown:", error);
      process.exitCode = 1;
    });
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[Tally-MCP] Server connected on stdio. Target TallyPrime at http://${host}:${port}`);
}

main().catch((err) => {
  console.error("[Tally-MCP] Fatal error running server:", err);
  process.exit(1);
});
