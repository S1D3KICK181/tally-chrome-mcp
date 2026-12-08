import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool
} from "@modelcontextprotocol/sdk/types.js";
import { ChromeClient } from "./chrome-client.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

export function registerChromeTools(server: Server, chromeClient: ChromeClient) {
  const tools: Tool[] = [
    {
      name: "chrome_check_connection",
      description:
        "Verify connection to Google Chrome Remote Debugging port (default 9222) and retrieve browser version and open tabs count.",
      inputSchema: {
        type: "object",
        properties: {}
      }
    },
    {
      name: "chrome_list_tabs",
      description:
        "List all open tabs / pages in Google Chrome with their indices, titles, URLs, and IDs.",
      inputSchema: {
        type: "object",
        properties: {}
      }
    },
    {
      name: "chrome_open_tab",
      description: "Open a new tab in Google Chrome, optionally navigating to a URL.",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Optional URL to load in the new tab (e.g. 'https://www.google.com')"
          }
        }
      }
    },
    {
      name: "chrome_close_tab",
      description: "Close an open tab by its index, ID, or title/URL matching string.",
      inputSchema: {
        type: "object",
        properties: {
          tabIdentifier: {
            type: "string",
            description: "Tab index (e.g. '0', '1'), ID, or part of URL/title. If omitted, closes the active tab."
          }
        }
      }
    },
    {
      name: "chrome_navigate",
      description: "Navigate a Chrome tab to a specified URL.",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The URL to navigate to"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index (e.g. '0'), ID, or URL/title substring. Defaults to active tab."
          },
          waitUntil: {
            type: "string",
            enum: ["load", "domcontentloaded", "networkidle0", "networkidle2"],
            description: "Page load event to wait for (default: 'domcontentloaded')"
          }
        },
        required: ["url"]
      }
    },
    {
      name: "chrome_get_content",
      description:
        "Get text or HTML content from a tab. Can extract either full page or a specific CSS selector.",
      inputSchema: {
        type: "object",
        properties: {
          format: {
            type: "string",
            enum: ["text", "html"],
            description: "Return format: 'text' (visible rendered text) or 'html' (outer HTML markup). Defaults to 'text'."
          },
          selector: {
            type: "string",
            description: "Optional CSS selector to extract content from only that element (e.g. '#main-content' or '.table-data')"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        }
      }
    },
    {
      name: "chrome_evaluate_js",
      description:
        "Execute JavaScript code in the context of the browser tab and return the serialized result.",
      inputSchema: {
        type: "object",
        properties: {
          script: {
            type: "string",
            description: "JavaScript code/expression to evaluate in the tab (e.g. 'document.title' or 'Array.from(document.querySelectorAll(\"a\")).map(a => a.href)')"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        },
        required: ["script"]
      }
    },
    {
      name: "chrome_click",
      description: "Click a DOM element on the page matching a CSS selector.",
      inputSchema: {
        type: "object",
        properties: {
          selector: {
            type: "string",
            description: "CSS selector of the element to click (e.g. 'button#submit', 'a.nav-link')"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          },
          timeoutMs: {
            type: "number",
            description: "Timeout in milliseconds to wait for the element to appear (default 10000ms)"
          }
        },
        required: ["selector"]
      }
    },
    {
      name: "chrome_type_text",
      description: "Type text into an input or textarea element on the page.",
      inputSchema: {
        type: "object",
        properties: {
          selector: {
            type: "string",
            description: "CSS selector of the input field (e.g. 'input[name=\"q\"]', '#password')"
          },
          text: {
            type: "string",
            description: "Text to type into the field"
          },
          clearFirst: {
            type: "boolean",
            description: "Whether to clear existing text in the input field before typing (default: false)"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        },
        required: ["selector", "text"]
      }
    },
    {
      name: "chrome_take_screenshot",
      description:
        "Capture a screenshot of the current page or a specific element. Can save to file or return Base64 image data.",
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Optional local file path to save the PNG screenshot (e.g. 'C:/Users/HP/Mohammed/mcp/screenshot.png')"
          },
          fullPage: {
            type: "boolean",
            description: "Whether to take a screenshot of the full scrollable page (default: false)"
          },
          selector: {
            type: "string",
            description: "Optional CSS selector to screenshot only a specific element"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        }
      }
    },
    {
      name: "chrome_extract_tables",
      description: "Extract all tabular data (tables, rows, cells) from the active webpage into clean structured JSON.",
      inputSchema: {
        type: "object",
        properties: {
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        }
      }
    },
    {
      name: "chrome_click_by_text",
      description: "Click a button, link, panel, or card on the webpage matching the given text content.",
      inputSchema: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "Visible text of the element to click (e.g. '6.1 Payment of tax', 'VIEW GSTR3B', 'SEARCH')"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        },
        required: ["text"]
      }
    },
    {
      name: "chrome_dismiss_modals",
      description: "Dismiss any open modal overlays, popups, or backdrops by clicking close buttons and pressing Escape.",
      inputSchema: {
        type: "object",
        properties: {
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        }
      }
    },
    {
      name: "chrome_extract_gstr3b_data",
      description: "Extract normalized financial figures from the active GSTR-3B return summary (Table 3.1, 4, 5.1, 6.1).",
      inputSchema: {
        type: "object",
        properties: {
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        }
      }
    },
    {
      name: "chrome_extract_table61_matrix",
      description: "Deep extract the complete Table 6.1 Payment Matrix (IGST/CGST/SGST ITC Set-off, RCM Cash, Late Fees, Interest per tax head) from the active GSTR-3B Payment of tax screen.",
      inputSchema: {
        type: "object",
        properties: {
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        }
      }
    },
    {
      name: "chrome_fetch_gstr3b_period",
      description: "Automated end-to-end extraction of GSTR-3B return summary AND Table 6.1 Payment Matrix for any financial year, quarter, and month. Navigates, selects dropdowns, submits search, opens GSTR-3B, dismisses modals, extracts Table 3.1/4/5.1 and Table 6.1 matrix, and resets cleanly in a single fast execution.",
      inputSchema: {
        type: "object",
        properties: {
          financialYear: {
            type: "string",
            description: "Financial Year (e.g. '2025-26', '2024-25')"
          },
          quarter: {
            type: "string",
            description: "Quarter number or name (e.g. '1', '2', '3', '4', 'Quarter 1')"
          },
          month: {
            type: "string",
            description: "Month name or 2-digit code (e.g. 'April', 'May', 'June', '04', '05', '06')"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        },
        required: ["financialYear", "quarter", "month"]
      }
    },
    {
      name: "chrome_press_key",
      description: "Press a keyboard key or hotkey combination (e.g. 'Enter', 'Tab', 'Escape', 'ArrowDown', 'Backspace') on the active tab or focused element.",
      inputSchema: {
        type: "object",
        properties: {
          key: {
            type: "string",
            description: "Key name to press (e.g. 'Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'Backspace', 'Delete', 'Space')"
          },
          modifiers: {
            type: "array",
            items: { type: "string" },
            description: "Optional modifier keys to hold (e.g. ['Control'], ['Shift'], ['Alt'])"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        },
        required: ["key"]
      }
    },
    {
      name: "chrome_wait_for_selector",
      description: "Wait for a CSS selector to appear or reach a specific visibility state on the page.",
      inputSchema: {
        type: "object",
        properties: {
          selector: {
            type: "string",
            description: "CSS selector to wait for (e.g. '.modal-dialog', '#submit-btn')"
          },
          timeoutMs: {
            type: "number",
            description: "Maximum milliseconds to wait (default 15000)"
          },
          visible: {
            type: "boolean",
            description: "Wait until element is visible in DOM and has non-zero size (default true)"
          },
          hidden: {
            type: "boolean",
            description: "Wait until element is not present or hidden (default false)"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        },
        required: ["selector"]
      }
    },
    {
      name: "chrome_smart_extract",
      description: "Smart semantic extraction of interactive UI elements (inputs, select dropdowns with current values & options, buttons, cards/metrics, and table summaries). Eliminates the need for raw JS evaluation or visual OCR.",
      inputSchema: {
        type: "object",
        properties: {
          containerSelector: {
            type: "string",
            description: "Optional CSS selector to scope extraction to a specific container, panel, or modal"
          },
          tabIdentifier: {
            type: "string",
            description: "Optional tab index or identifier. Defaults to active tab."
          }
        }
      }
    }
  ];

  const schemaValidator = new AjvJsonSchemaValidator();
  const readOnlyTools = new Set(["chrome_check_connection", "chrome_list_tabs", "chrome_get_content", "chrome_extract_tables", "chrome_extract_gstr3b_data", "chrome_extract_table61_matrix", "chrome_smart_extract", "chrome_wait_for_selector"]);
  const validators = new Map(tools.map(tool => {
    tool.inputSchema.additionalProperties = false;
    const properties = tool.inputSchema.properties as Record<string, any> | undefined;
    if (properties?.tabIdentifier) properties.tabIdentifier = { description: properties.tabIdentifier.description, anyOf: [{ type: "string" }, { type: "integer", minimum: 0 }] };
    if (properties?.timeoutMs) Object.assign(properties.timeoutMs, { type: "integer", minimum: 1, maximum: 300000 });
    const readOnly = readOnlyTools.has(tool.name);
    tool.annotations = { readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: true };
    return [tool.name, schemaValidator.getValidator(tool.inputSchema)] as const;
  }));

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
      const validate = validators.get(name);
      if (!validate) throw new Error(`Unknown tool name: ${name}`);
      const validation = validate(args || {});
      if (!validation.valid) throw new Error(`Invalid arguments: ${validation.errorMessage}`);
      switch (name) {
        case "chrome_check_connection": {
          const versionInfo = await chromeClient.getVersionInfo();
          const tabs = await chromeClient.listTabs();
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    connected: true,
                    browser: versionInfo.Browser,
                    protocolVersion: versionInfo["Protocol-Version"],
                    webSocketDebuggerUrl: versionInfo.webSocketDebuggerUrl,
                    openTabsCount: tabs.length,
                    tabs: tabs.map((t) => ({ index: t.index, title: t.title, url: t.url }))
                  },
                  null,
                  2
                )
              }
            ]
          };
        }

        case "chrome_list_tabs": {
          const tabs = await chromeClient.listTabs();
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, count: tabs.length, tabs }, null, 2)
              }
            ]
          };
        }

        case "chrome_open_tab": {
          const { url } = (args || {}) as { url?: string };
          const result = await chromeClient.openTab(url);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, openedTab: result }, null, 2)
              }
            ]
          };
        }

        case "chrome_close_tab": {
          const { tabIdentifier } = (args || {}) as { tabIdentifier?: string };
          await chromeClient.closeTab(tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, message: `Closed tab ${tabIdentifier || "active"}` }, null, 2)
              }
            ]
          };
        }

        case "chrome_navigate": {
          const { url, tabIdentifier, waitUntil } = (args || {}) as {
            url: string;
            tabIdentifier?: string;
            waitUntil?: any;
          };
          const result = await chromeClient.navigate(url, tabIdentifier, waitUntil);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, navigation: result }, null, 2)
              }
            ]
          };
        }

        case "chrome_get_content": {
          const { format, selector, tabIdentifier } = (args || {}) as {
            format?: "text" | "html";
            selector?: string;
            tabIdentifier?: string;
          };
          const content = await chromeClient.getContent(format || "text", selector, tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: content
              }
            ]
          };
        }

        case "chrome_evaluate_js": {
          const { script, tabIdentifier } = (args || {}) as {
            script: string;
            tabIdentifier?: string;
          };
          const result = await chromeClient.evaluateJs(script, tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, result }, null, 2)
              }
            ]
          };
        }

        case "chrome_click": {
          const { selector, tabIdentifier, timeoutMs } = (args || {}) as {
            selector: string;
            tabIdentifier?: string;
            timeoutMs?: number;
          };
          const result = await chromeClient.clickElement(selector, tabIdentifier, timeoutMs);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, result }, null, 2)
              }
            ]
          };
        }

        case "chrome_type_text": {
          const { selector, text, clearFirst, tabIdentifier } = (args || {}) as {
            selector: string;
            text: string;
            clearFirst?: boolean;
            tabIdentifier?: string;
          };
          const result = await chromeClient.typeText(selector, text, { clearFirst }, tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, result }, null, 2)
              }
            ]
          };
        }

        case "chrome_take_screenshot": {
          const { path, fullPage, selector, tabIdentifier } = (args || {}) as {
            path?: string;
            fullPage?: boolean;
            selector?: string;
            tabIdentifier?: string;
          };
          const result = await chromeClient.takeScreenshot({ path, fullPage, selector }, tabIdentifier);

          if (result.filePath) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ success: true, savedTo: result.filePath }, null, 2)
                }
              ]
            };
          } else {
            return {
              content: [
                {
                  type: "image",
                  data: result.base64!,
                  mimeType: "image/png"
                }
              ]
            };
          }
        }

        case "chrome_extract_tables": {
          const { tabIdentifier } = (args || {}) as { tabIdentifier?: string };
          const tables = await chromeClient.extractTables(tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, count: tables.length, tables }, null, 2)
              }
            ]
          };
        }

        case "chrome_click_by_text": {
          const { text, tabIdentifier } = (args || {}) as { text: string; tabIdentifier?: string };
          const result = await chromeClient.clickByText(text, tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, ...result }, null, 2)
              }
            ]
          };
        }

        case "chrome_dismiss_modals": {
          const { tabIdentifier } = (args || {}) as { tabIdentifier?: string };
          const result = await chromeClient.dismissModals(tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, ...result }, null, 2)
              }
            ]
          };
        }

        case "chrome_extract_gstr3b_data": {
          const { tabIdentifier } = (args || {}) as { tabIdentifier?: string };
          const data = await chromeClient.extractGstr3bData(tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, gstr3b: data }, null, 2)
              }
            ]
          };
        }

        case "chrome_extract_table61_matrix": {
          const { tabIdentifier } = (args || {}) as { tabIdentifier?: string };
          const data = await chromeClient.extractTable61Matrix(tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ success: true, table61: data }, null, 2)
              }
            ]
          };
        }

        case "chrome_fetch_gstr3b_period": {
          const { financialYear, quarter, month, tabIdentifier } = (args || {}) as {
            financialYear: string;
            quarter: string;
            month: string;
            tabIdentifier?: string;
          };
          const data = await chromeClient.fetchGstr3bPeriod(financialYear, quarter, month, tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(data, null, 2)
              }
            ]
          };
        }

        case "chrome_press_key": {
          const { key, modifiers, tabIdentifier } = (args || {}) as {
            key: string;
            modifiers?: string[];
            tabIdentifier?: string;
          };
          const result = await chromeClient.pressKey(key, { modifiers }, tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(result, null, 2)
              }
            ]
          };
        }

        case "chrome_wait_for_selector": {
          const { selector, timeoutMs, visible, hidden, tabIdentifier } = (args || {}) as {
            selector: string;
            timeoutMs?: number;
            visible?: boolean;
            hidden?: boolean;
            tabIdentifier?: string;
          };
          const result = await chromeClient.waitForSelector(selector, { timeoutMs, visible, hidden }, tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(result, null, 2)
              }
            ]
          };
        }

        case "chrome_smart_extract": {
          const { containerSelector, tabIdentifier } = (args || {}) as {
            containerSelector?: string;
            tabIdentifier?: string;
          };
          const data = await chromeClient.smartExtract(containerSelector, tabIdentifier);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(data, null, 2)
              }
            ]
          };
        }

        default:
          throw new Error(`Unknown tool name: ${name}`);
      }
    } catch (error: any) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error executing ${name}: ${error.message || String(error)}`
          }
        ]
      };
    }
  });
}
