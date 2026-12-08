#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ChromeClient } from "./chrome-client.js";
import { registerChromeTools } from "./tools.js";

async function main() {
  const host = process.env.CHROME_HOST || "127.0.0.1";
  const port = Number(process.env.CHROME_PORT || "9222");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("CHROME_PORT must be an integer between 1 and 65535");

  const chromeClient = new ChromeClient({ host, port });

  const server = new Server(
    {
      name: "chrome-debugging-mcp-server",
      version: "1.0.0"
    },
    {
      instructions: "Use chrome_list_tabs before acting on an existing browser tab; prefer stable tab IDs. Unknown or ambiguous identifiers are rejected. If multiple tabs are visible, specify a tabIdentifier. Native extraction tools avoid raw scripts. Navigation, clicks, typing, JavaScript and modal dismissal can change page state. Disconnecting this MCP server leaves the user's Chrome browser open.",
      capabilities: {
        tools: {}
      }
    }
  );

  registerChromeTools(server, chromeClient);
  server.onclose = () => { void chromeClient.disconnect().catch(error => console.error("[Chrome-MCP] Disconnect error:", error)); };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => {
    void server.close().then(() => chromeClient.disconnect()).finally(() => process.exit(0));
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[Chrome-MCP] Server connected on stdio. Target Chrome debugging port at http://${host}:${port}`);
}

main().catch((err) => {
  console.error("[Chrome-MCP] Fatal error running server:", err);
  process.exit(1);
});
