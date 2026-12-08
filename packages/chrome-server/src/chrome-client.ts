import axios from "axios";
import puppeteer, { Browser, Page } from "puppeteer-core";

export interface ChromeConfig {
  host: string;
  port: number;
}

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  type: string;
  webSocketDebuggerUrl?: string;
  index?: number;
  active?: boolean;
}

export class ChromeClient {
  private host: string;
  private port: number;
  private browser: Browser | null = null;
  private connecting: Promise<Browser> | null = null;
  private pageLogs: Map<string, string[]> = new Map();

  constructor(config: ChromeConfig) {
    this.host = config.host || "127.0.0.1";
    this.port = config.port || 9222;
  }

  public getHttpEndpoint(): string {
    return `http://${this.host}:${this.port}`;
  }

  /**
   * Get raw JSON status directly from Chrome HTTP debugging port
   */
  public async getVersionInfo(): Promise<any> {
    try {
      const response = await axios.get(`${this.getHttpEndpoint()}/json/version`, {
        timeout: 3000
      });
      return response.data;
    } catch (err: any) {
      if (err.code === "ECONNREFUSED") {
        throw new Error(
          `Unable to connect to Google Chrome at ${this.getHttpEndpoint()}. Please ensure Chrome is running with remote debugging enabled. (e.g. chrome.exe --remote-debugging-port=${this.port} --user-data-dir="<path>")`
        );
      }
      throw new Error(`Chrome connection error: ${err.message}`);
    }
  }

  /**
   * Connect or retrieve the active Puppeteer browser instance
   */
  public async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.connected) {
      return this.browser;
    }

    if (this.connecting) return this.connecting;
    this.connecting = this.connectBrowser();
    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  private async connectBrowser(): Promise<Browser> {
    try {
      const browser = await puppeteer.connect({
        browserURL: this.getHttpEndpoint(),
        defaultViewport: null
      });

      this.browser = browser;
      browser.on("disconnected", () => {
        if (this.browser === browser) this.browser = null;
        this.pageLogs.clear();
      });

      return browser;
    } catch (err: any) {
      throw new Error(
        `Failed to attach Puppeteer to Chrome at ${this.getHttpEndpoint()}: ${err.message}. Make sure Chrome is started with --remote-debugging-port=${this.port}`
      );
    }
  }

  /** Detach this client without closing the user's Chrome browser. */
  public async disconnect(): Promise<void> {
    if (this.connecting) await this.connecting.catch(() => undefined);
    const browser = this.browser;
    this.browser = null;
    this.pageLogs.clear();
    await browser?.disconnect();
  }

  private async getTargetId(page: Page): Promise<string> {
    const session = await page.createCDPSession();
    try {
      return (await session.send("Target.getTargetInfo")).targetInfo.targetId;
    } finally {
      await session.detach();
    }
  }

  /**
   * List all open pages / tabs
   */
  public async listTabs(): Promise<TabInfo[]> {
    const pages = await (await this.getBrowser()).pages();
    return Promise.all(pages.map(async (page, index) => ({
      id: await this.getTargetId(page), title: await page.title(), url: page.url(), type: "page", index,
      active: await page.evaluate(() => document.visibilityState === "visible")
    })));
  }

  /**
   * Resolves target Page by tabId or index (or active/latest page)
   */
  public async getPage(tabIdentifier?: string | number): Promise<Page> {
    const browser = await this.getBrowser();
    const pages = await browser.pages();

    if (pages.length === 0) {
      throw new Error("No browser tabs are open. Use chrome_open_tab first.");
    }

    if (tabIdentifier === undefined || tabIdentifier === "active" || tabIdentifier === "") {
      if (pages.length === 1) return pages[0];
      const visible = await Promise.all(pages.map(page => page.evaluate(() => document.visibilityState === "visible")));
      const active = pages.filter((_, index) => visible[index]);
      if (active.length === 1) return active[0];
      throw new Error("Cannot identify one active tab. Use chrome_list_tabs and supply a tab ID.");
    }

    if (typeof tabIdentifier === "string") {
      const ids = await Promise.all(pages.map(page => this.getTargetId(page)));
      const idIndex = ids.indexOf(tabIdentifier);
      if (idIndex !== -1) return pages[idIndex];
    }
    if (typeof tabIdentifier === "number" || (!isNaN(Number(tabIdentifier)) && String(Number(tabIdentifier)) === String(tabIdentifier).trim())) {
      const idx = Number(tabIdentifier);
      if (Number.isInteger(idx) && idx >= 0 && idx < pages.length) {
        return pages[idx];
      }
      throw new Error(`Tab index ${idx} is out of range`);
    }

    const matches: Page[] = [];
    // Text identifiers must resolve to exactly one tab.
    for (const p of pages) {
      const url = p.url();
      const title = await p.title();
      if (url.includes(String(tabIdentifier)) || title.includes(String(tabIdentifier))) {
        matches.push(p);
      }
    }

    if (matches.length === 1) return matches[0];
    throw new Error(matches.length ? `Tab identifier '${tabIdentifier}' matches multiple tabs; use an ID` : `Tab '${tabIdentifier}' was not found`);
  }

  /**
   * Attach log listener to page
   */
  public attachLogListener(page: Page, pageId: string) {
    if (!this.pageLogs.has(pageId)) {
      this.pageLogs.set(pageId, []);
      page.on("console", (msg) => {
        const logEntry = `[${msg.type().toUpperCase()}] ${msg.text()}`;
        const logs = this.pageLogs.get(pageId) || [];
        logs.push(logEntry);
        if (logs.length > 200) logs.shift(); // Keep last 200 logs
        this.pageLogs.set(pageId, logs);
      });
    }
  }

  public getLogsForPage(pageId: string): string[] {
    return this.pageLogs.get(pageId) || [];
  }

  /**
   * Open a new tab
   */
  public async openTab(url?: string): Promise<{ index: number; url: string; title: string }> {
    const browser = await this.getBrowser();
    const page = await browser.newPage();
    if (url) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    }
    const pages = await browser.pages();
    const index = pages.indexOf(page);
    return {
      index: index >= 0 ? index : pages.length - 1,
      url: page.url(),
      title: await page.title()
    };
  }

  /**
   * Close a tab
   */
  public async closeTab(tabIdentifier?: string | number): Promise<boolean> {
    const page = await this.getPage(tabIdentifier);
    await page.close();
    return true;
  }

  /**
   * Navigate tab to URL
   */
  public async navigate(url: string, tabIdentifier?: string | number, waitUntil?: "load" | "domcontentloaded" | "networkidle0" | "networkidle2"): Promise<{ url: string; title: string }> {
    const page = await this.getPage(tabIdentifier);
    await page.goto(url, {
      waitUntil: waitUntil || "domcontentloaded",
      timeout: 45000
    });
    return {
      url: page.url(),
      title: await page.title()
    };
  }

  /**
   * Get page text or HTML content
   */
  public async getContent(format: "html" | "text" | "markdown" = "text", selector?: string, tabIdentifier?: string | number): Promise<string> {
    const page = await this.getPage(tabIdentifier);

    if (selector) {
      await page.waitForSelector(selector, { timeout: 10000 });
      if (format === "html") {
        return await page.$eval(selector, (el) => el.outerHTML);
      } else {
        return await page.$eval(selector, (el) => (el as HTMLElement).innerText || el.textContent || "");
      }
    }

    if (format === "html") {
      return await page.content();
    }

    // Default: Return visible text from body
    return await page.evaluate(() => {
      return document.body ? document.body.innerText : "";
    });
  }

  /**
   * Evaluate JavaScript in the browser tab
   */
  public async evaluateJs(script: string, tabIdentifier?: string | number): Promise<any> {
    const page = await this.getPage(tabIdentifier);
    return await page.evaluate((code) => {
      // Evaluate within window scope
      // eslint-disable-next-line no-eval
      return window.eval(code);
    }, script);
  }

  /**
   * Click an element
   */
  public async clickElement(selector: string, tabIdentifier?: string | number, timeoutMs = 10000): Promise<{ clicked: boolean; selector: string }> {
    const page = await this.getPage(tabIdentifier);
    await page.waitForSelector(selector, { visible: true, timeout: timeoutMs });
    await page.click(selector);
    return { clicked: true, selector };
  }

  /**
   * Type text into an input field
   */
  public async typeText(selector: string, text: string, options?: { clearFirst?: boolean; delay?: number }, tabIdentifier?: string | number): Promise<{ success: boolean; selector: string }> {
    const page = await this.getPage(tabIdentifier);
    await page.waitForSelector(selector, { visible: true, timeout: 10000 });

    if (options?.clearFirst) {
      await page.click(selector, { clickCount: 3 });
      await page.keyboard.press("Backspace");
    }

    await page.type(selector, text, { delay: options?.delay || 20 });
    return { success: true, selector };
  }

  /**
   * Take screenshot
   */
  public async takeScreenshot(options?: { fullPage?: boolean; path?: string; selector?: string }, tabIdentifier?: string | number): Promise<{ base64?: string; filePath?: string }> {
    const page = await this.getPage(tabIdentifier);

    if (options?.selector) {
      const element = await page.$(options.selector);
      if (!element) {
        throw new Error(`Element matching selector '${options.selector}' not found`);
      }
      if (options.path) {
        await element.screenshot({ path: options.path });
        return { filePath: options.path };
      } else {
        const buffer = await element.screenshot({ encoding: "base64" });
        return { base64: buffer as string };
      }
    }

    if (options?.path) {
      await page.screenshot({ path: options.path, fullPage: options?.fullPage ?? false });
      return { filePath: options.path };
    } else {
      const buffer = await page.screenshot({ encoding: "base64", fullPage: options?.fullPage ?? false });
      return { base64: buffer as string };
    }
  }

  /**
   * Extract all tables on the page into structured JSON
   */
  public async extractTables(tabIdentifier?: string | number): Promise<Array<{ index: number; headers: string[]; rows: string[][] }>> {
    const page = await this.getPage(tabIdentifier);
    return await page.evaluate(() => {
      const tables = Array.from(document.querySelectorAll("table"));
      return tables.map((t, idx) => {
        const headerCells = Array.from(t.querySelectorAll("th"));
        const headers = headerCells.map((h) => (h.innerText ? h.innerText.trim().replace(/\s+/g, " ") : ""));
        const trs = Array.from(t.querySelectorAll("tbody tr, tr"));
        const rows = trs
          .map((r) => {
            const cells = Array.from(r.querySelectorAll("td"));
            return cells.map((c) => (c.innerText ? c.innerText.trim().replace(/\s+/g, " ") : ""));
          })
          .filter((r) => r.length > 0 && r.some((c) => c !== ""));
        return { index: idx + 1, headers, rows };
      });
    });
  }

  /**
   * Click an element by matching its text content
   */
  public async clickByText(text: string, tabIdentifier?: string | number): Promise<{ clicked: boolean; matchedText: string }> {
    const page = await this.getPage(tabIdentifier);
    const result = await page.evaluate((targetText: string) => {
      const all = Array.from(document.querySelectorAll("button, a, .panel, .box, [class*='box'], div, span, h4, h3"));
      const match = all.find((el) => {
        const t = (el as HTMLElement).innerText;
        return t && t.trim().toLowerCase().includes(targetText.toLowerCase());
      });
      if (match) {
        const clickable = match.closest("a, button, .panel, .box") || match;
        (clickable as HTMLElement).click();
        return { clicked: true, matchedText: (clickable as HTMLElement).innerText || targetText };
      }
      return { clicked: false, matchedText: "" };
    }, text);

    if (!result.clicked) {
      throw new Error(`Element with text '${text}' not found or could not be clicked`);
    }
    return result;
  }

  /**
   * Extract high-level GSTR-3B return tiles into normalized financial data
   */
  public async extractGstr3bData(tabIdentifier?: string | number): Promise<any> {
    const page = await this.getPage(tabIdentifier);
    return await page.evaluate(() => {
      const parseRupees = (str: string): number => {
        if (!str) return 0;
        const match = str.replace(/,/g, "").match(/[-+]?[0-9]*\.?[0-9]+/);
        return match ? parseFloat(match[0]) : 0;
      };

      const result: any = {
        meta: {},
        table31_outward_supplies: { igst: 0, cgst: 0, sgst: 0, cess: 0 },
        table31d_inward_rcm: { igst: 0, cgst: 0, sgst: 0, cess: 0 },
        table4_eligible_itc: { igst: 0, cgst: 0, sgst: 0, cess: 0 },
        table51_interest_late_fee: { igst: 0, cgst: 0, sgst: 0, cess: 0 },
        table61_payment: { paidThroughCredit: 0, paidThroughCash: 0, balanceLiability: 0 }
      };

      // Extract metadata
      const text = document.body ? document.body.innerText : "";
      const gstinMatch = text.match(/GSTIN\s*-\s*([A-Z0-9]+)/i);
      if (gstinMatch) result.meta.gstin = gstinMatch[1];
      const legalNameMatch = text.match(/Legal Name\s*-\s*([^\n]+)/i);
      if (legalNameMatch) result.meta.legalName = legalNameMatch[1].trim();
      const fyMatch = text.match(/FY\s*-\s*([0-9-]+)/i);
      if (fyMatch) result.meta.financialYear = fyMatch[1];
      const periodMatch = text.match(/Return Period\s*-\s*([A-Za-z]+)/i);
      if (periodMatch) result.meta.returnPeriod = periodMatch[1];

      // Parse panels
      const panels = Array.from(document.querySelectorAll(".panel, .dashboard-card, .box, [class*='box'], div"));
      for (const p of panels) {
        const t = (p as HTMLElement).innerText || "";

        if (t.includes("3.1 Tax on outward") && !t.includes("3.1.1")) {
          const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes("Central Tax") && lines[i + 1]) {
              result.table31_outward_supplies.cgst = parseRupees(lines[i + 1]);
            }
            if (lines[i].includes("State/UT Tax") && lines[i + 1]) {
              result.table31_outward_supplies.sgst = parseRupees(lines[i + 1]);
            }
            if (lines[i].includes("Integrated Tax") && lines[i + 1]) {
              result.table31_outward_supplies.igst = parseRupees(lines[i + 1]);
            }
          }
        }

        if (t.includes("4. Eligible ITC")) {
          const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes("Central Tax") && lines[i + 1]) {
              result.table4_eligible_itc.cgst = parseRupees(lines[i + 1]);
            }
            if (lines[i].includes("State/UT Tax") && lines[i + 1]) {
              result.table4_eligible_itc.sgst = parseRupees(lines[i + 1]);
            }
            if (lines[i].includes("Integrated Tax") && lines[i + 1]) {
              result.table4_eligible_itc.igst = parseRupees(lines[i + 1]);
            }
          }
        }

        if (t.includes("5.1 Interest and Late fee")) {
          const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes("Central Tax") && lines[i + 1]) {
              result.table51_interest_late_fee.cgst = parseRupees(lines[i + 1]);
            }
            if (lines[i].includes("State/UT Tax") && lines[i + 1]) {
              result.table51_interest_late_fee.sgst = parseRupees(lines[i + 1]);
            }
            if (lines[i].includes("Integrated Tax") && lines[i + 1]) {
              result.table51_interest_late_fee.igst = parseRupees(lines[i + 1]);
            }
          }
        }

        if (t.includes("6.1 Payment of tax")) {
          const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes("Paid through Credit") && lines[i + 1]) {
              result.table61_payment.paidThroughCredit = parseRupees(lines[i + 1]);
            }
            if (lines[i].includes("Paid through Cash") && lines[i + 1]) {
              result.table61_payment.paidThroughCash = parseRupees(lines[i + 1]);
            }
            if (lines[i].includes("Balance Liability") && lines[i + 1]) {
              result.table61_payment.balanceLiability = parseRupees(lines[i + 1]);
            }
          }
        }
      }

      return result;
    });
  }

  /**
   * Extract complete Table 6.1 Payment Matrix (IGST/CGST/SGST ITC Set-off, RCM Cash, Late Fees, Interest)
   */
  public async extractTable61Matrix(tabIdentifier?: string | number): Promise<any> {
    const page = await this.getPage(tabIdentifier);
    return await page.evaluate(() => {
      const parseRupees = (str: string): number => {
        if (!str) return 0;
        const match = str.replace(/,/g, "").match(/[-+]?[0-9]*\.?[0-9]+/);
        return match ? parseFloat(match[0]) : 0;
      };

      const result: any = {
        meta: {},
        table61_matrix: {
          integratedTax: { netTaxPayable: 0, paidThroughItc: { igst: 0, cgst: 0, sgst: 0, cess: 0 }, outwardCash: 0, rcmCash: 0, interest: 0, lateFee: 0 },
          centralTax:    { netTaxPayable: 0, paidThroughItc: { igst: 0, cgst: 0, sgst: 0, cess: 0 }, outwardCash: 0, rcmCash: 0, interest: 0, lateFee: 0 },
          stateTax:      { netTaxPayable: 0, paidThroughItc: { igst: 0, cgst: 0, sgst: 0, cess: 0 }, outwardCash: 0, rcmCash: 0, interest: 0, lateFee: 0 },
          cess:          { netTaxPayable: 0, paidThroughItc: { igst: 0, cgst: 0, sgst: 0, cess: 0 }, outwardCash: 0, rcmCash: 0, interest: 0, lateFee: 0 },
          totals:        { itcIgstUtilized: 0, itcCgstUtilized: 0, itcSgstUtilized: 0, totalRcmCash: 0, totalLateFeeCash: 0, totalInterestCash: 0, totalCashPaid: 0 }
        }
      };

      const tables = Array.from(document.querySelectorAll("table"));
      for (const table of tables) {
        const rows = Array.from(table.querySelectorAll("tbody tr, tr"));
        for (const row of rows) {
          const cells = Array.from(row.querySelectorAll("td, th")).map(c => (c as HTMLElement).innerText.replace(/\s+/g, " ").trim());
          if (cells.length < 5) continue;
          const rowText = cells.join(" ");

          let targetKey: "integratedTax" | "centralTax" | "stateTax" | "cess" | null = null;
          if (rowText.includes("Integrated Tax")) targetKey = "integratedTax";
          else if (rowText.includes("Central Tax")) targetKey = "centralTax";
          else if (rowText.includes("State/UT Tax") || rowText.includes("State Tax")) targetKey = "stateTax";
          else if (rowText.includes("CESS")) targetKey = "cess";

          if (targetKey) {
            // Find numeric values across cells
            const nums = cells.map(c => parseRupees(c));
            // In standard GSTR-3B Table 6.1:
            // Cells layout: [Description, Col6 RCM, Col7 Other, Col8 IGST, Col9 CGST, Col10 SGST, Col11 Cess, Col12 OutCash, Col13 RcmCash, Col14 IntPay, Col15 IntCash, Col16 FeePay, Col17 FeeCash, ...]
            if (cells.length >= 13) {
              const target = result.table61_matrix[targetKey];
              target.paidThroughItc.igst = nums[3] || 0;
              target.paidThroughItc.cgst = nums[4] || 0;
              target.paidThroughItc.sgst = nums[5] || 0;
              target.paidThroughItc.cess = nums[6] || 0;
              target.outwardCash = nums[7] || 0;
              target.rcmCash = nums[8] || 0;
              target.interest = nums[10] || 0;
              target.lateFee = nums[12] || 0;
            }
          }
        }
      }

      // Calculate totals
      const m = result.table61_matrix;
      m.totals.itcIgstUtilized = m.integratedTax.paidThroughItc.igst + m.centralTax.paidThroughItc.igst + m.stateTax.paidThroughItc.igst;
      m.totals.itcCgstUtilized = m.centralTax.paidThroughItc.cgst;
      m.totals.itcSgstUtilized = m.stateTax.paidThroughItc.sgst;
      m.totals.totalRcmCash = m.integratedTax.rcmCash + m.centralTax.rcmCash + m.stateTax.rcmCash;
      m.totals.totalLateFeeCash = m.centralTax.lateFee + m.stateTax.lateFee;
      m.totals.totalInterestCash = m.integratedTax.interest + m.centralTax.interest + m.stateTax.interest;
      m.totals.totalCashPaid = m.totals.totalRcmCash + m.totals.totalLateFeeCash + m.totals.totalInterestCash + m.integratedTax.outwardCash + m.centralTax.outwardCash + m.stateTax.outwardCash;

      return result;
    });
  }

  /**
   * Dismiss any open modal overlays or dialogs
   */
  public async dismissModals(tabIdentifier?: string | number): Promise<{ dismissed: boolean; count: number }> {
    const page = await this.getPage(tabIdentifier);
    await page.keyboard.press("Escape");
    const count = await page.evaluate(() => {
      const closeBtns = Array.from(document.querySelectorAll(".close, button, a")).filter((b) => {
        const txt = (b as HTMLElement).innerText?.trim().toUpperCase() || "";
        return txt === "CLOSE" || txt === "×" || txt === "X" || b.getAttribute("aria-label") === "Close";
      });
      closeBtns.forEach((b) => (b as HTMLElement).click());
      return closeBtns.length;
    });
    return { dismissed: count > 0, count };
  }

  /**
   * Complete end-to-end extraction of GSTR-3B and Table 6.1 matrix for any period in a single call
   */
  public async fetchGstr3bPeriod(
    financialYear: string,
    quarter: string,
    month: string,
    tabIdentifier?: string | number
  ): Promise<any> {
    const page = await this.getPage(tabIdentifier);

    // 1. Ensure we are on Returns Dashboard search screen
    const ensureDashboard = async () => {
      const hasFin = await page.$('select[name="fin"]');
      if (hasFin) return;

      await page.evaluate(() => {
        const crumbs = Array.from(document.querySelectorAll("a")).filter(
          (a) => (a as HTMLElement).innerText && (a as HTMLElement).innerText.trim().toUpperCase() === "RETURNS"
        );
        if (crumbs.length > 0) {
          (crumbs[0] as HTMLElement).click();
          return;
        }
        const links = Array.from(document.querySelectorAll("a"));
        const retLink = links.find((l) => (l as HTMLElement).innerText && (l as HTMLElement).innerText.trim().toUpperCase() === "RETURNS DASHBOARD");
        if (retLink) {
          (retLink as HTMLElement).click();
          return;
        }
        window.location.href = "https://return.gst.gov.in/returns/auth/dashboard";
      });
      await new Promise((r) => setTimeout(r, 2500));
    };

    await ensureDashboard();
    await page.waitForSelector('select[name="fin"]', { timeout: 20000 });

    // 2. Select FY, Quarter, Month in dropdowns
    await page.evaluate((fy: string, qtr: string, mon: string) => {
      const setSelect = (sel: string, matcher: (o: HTMLOptionElement) => boolean) => {
        const el = document.querySelector<HTMLSelectElement>(sel);
        if (el) {
          const opt = Array.from(el.options).find(matcher);
          if (opt) {
            el.value = opt.value;
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
      };

      setSelect('select[name="fin"]', (o) => o.text.includes(fy) || o.value.includes(fy));
      setSelect('select[name="quarter"]', (o) => o.text.includes(qtr) || o.value === qtr);
      setSelect('select[name="mon"]', (o) => o.text.toLowerCase().includes(mon.toLowerCase()) || o.value === mon);
    }, financialYear, quarter, month);

    await new Promise((r) => setTimeout(r, 1000));

    // 3. Click SEARCH
    await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll("button"));
      const b = btns.find((x) => x.innerText && x.innerText.trim().toUpperCase() === "SEARCH");
      if (b) b.click();
    });

    await new Promise((r) => setTimeout(r, 3000));

    // 4. Click VIEW GSTR3B
    await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll("button, a"));
      const b = btns.find((x) => (x as HTMLElement).innerText && (x as HTMLElement).innerText.trim().toUpperCase() === "VIEW GSTR3B");
      if (b) {
        (b as HTMLElement).click();
        return;
      }
      const cards = Array.from(document.querySelectorAll(".dashboard-card, .box, div"));
      const card3b = cards.find(
        (c) =>
          (c as HTMLElement).innerText &&
          ((c as HTMLElement).innerText.includes("Monthly Return") || (c as HTMLElement).innerText.includes("GSTR-3B"))
      );
      if (card3b) {
        const btn = Array.from(card3b.querySelectorAll("button, a")).find(
          (x) =>
            (x as HTMLElement).innerText &&
            ((x as HTMLElement).innerText.includes("VIEW") || (x as HTMLElement).innerText.includes("GSTR3B"))
        );
        if (btn) (btn as HTMLElement).click();
      }
    });

    await new Promise((r) => setTimeout(r, 3500));

    // 5. Dismiss modals
    await this.dismissModals(tabIdentifier);
    await new Promise((r) => setTimeout(r, 1000));

    // 6. Extract summary data
    const summaryData = await this.extractGstr3bData(tabIdentifier);

    // 7. Click Table 6.1 Payment of tax
    await page.evaluate(() => {
      const panels = Array.from(document.querySelectorAll(".panel, .dashboard-card, .box, div, a, button"));
      const p61 = panels.find(
        (p) =>
          (p as HTMLElement).innerText &&
          ((p as HTMLElement).innerText.includes("6.1 Payment of tax") || (p as HTMLElement).innerText.includes("Payment of tax"))
      );
      if (p61) (p61 as HTMLElement).click();
    });

    await new Promise((r) => setTimeout(r, 3500));

    // 8. Extract Table 6.1 Matrix
    const table61Matrix = await this.extractTable61Matrix(tabIdentifier);

    // 9. Navigate back cleanly so portal is ready for next query
    await page.evaluate(() => {
      const crumbs = Array.from(document.querySelectorAll("a")).filter(
        (a) => (a as HTMLElement).innerText && (a as HTMLElement).innerText.trim().toUpperCase() === "RETURNS"
      );
      if (crumbs.length > 0) {
        (crumbs[0] as HTMLElement).click();
      } else {
        const backBtn = Array.from(document.querySelectorAll("button, a")).find(
          (b) => (b as HTMLElement).innerText && (b as HTMLElement).innerText.trim().toUpperCase() === "BACK"
        );
        if (backBtn) (backBtn as HTMLElement).click();
      }
    });

    await new Promise((r) => setTimeout(r, 2000));

      return {
        success: true,
        financialYear,
        quarter,
        month,
        gstr3b: summaryData.gstr3b,
        table61Matrix: table61Matrix.table61_matrix
      };
    }

  /**
   * Press a keyboard key or shortcut (e.g. 'Enter', 'Tab', 'Escape', 'ArrowDown')
   */
  public async pressKey(
    key: string,
    options?: { modifiers?: string[] },
    tabIdentifier?: string | number
  ): Promise<{ success: boolean; key: string }> {
    const page = await this.getPage(tabIdentifier);
    const held: string[] = [];
    try {
      for (const mod of options?.modifiers || []) {
        await page.keyboard.down(mod as any);
        held.push(mod);
      }
      await page.keyboard.press(key as any);
    } finally {
      for (const mod of held.reverse()) await page.keyboard.up(mod as any);
    }
    return { success: true, key };
  }

  /**
   * Wait for a CSS selector to appear or reach a specific visibility state
   */
  public async waitForSelector(
    selector: string,
    options?: { timeoutMs?: number; visible?: boolean; hidden?: boolean },
    tabIdentifier?: string | number
  ): Promise<{ success: boolean; selector: string }> {
    const page = await this.getPage(tabIdentifier);
    await page.waitForSelector(selector, {
      visible: options?.visible ?? !options?.hidden,
      hidden: options?.hidden ?? false,
      timeout: options?.timeoutMs ?? 15000
    });
    return { success: true, selector };
  }

  /**
   * Smart extract structured UI components (inputs, selects, buttons, cards, headings) from page or container
   */
  public async smartExtract(
    containerSelector?: string,
    tabIdentifier?: string | number
  ): Promise<{
    url: string;
    title: string;
    inputs: Array<{ id: string; name: string; type: string; placeholder: string; value: string }>;
    selects: Array<{ id: string; name: string; selectedValue: string; selectedText: string; options: string[] }>;
    buttons: Array<{ text: string; id: string; disabled: boolean }>;
    cards: Array<{ title: string; content: string }>;
    tablesSummary: Array<{ index: number; rowCount: number; headers: string[] }>;
  }> {
    const page = await this.getPage(tabIdentifier);
    return await page.evaluate((selector) => {
      const root = selector ? document.querySelector(selector) || document : document;

      // Inputs
      const inputEls = Array.from(root.querySelectorAll<HTMLInputElement>("input, textarea"));
      const inputs = inputEls.slice(0, 40).map((el) => ({
        id: el.id || "",
        name: el.name || "",
        type: el.type || "text",
        placeholder: el.placeholder || "",
        value: el.value || ""
      }));

      // Dropdowns / Selects
      const selectEls = Array.from(root.querySelectorAll<HTMLSelectElement>("select"));
      const selects = selectEls.slice(0, 20).map((el) => {
        const selected = el.selectedOptions?.[0];
        return {
          id: el.id || "",
          name: el.name || "",
          selectedValue: el.value || "",
          selectedText: selected ? selected.text.trim() : "",
          options: Array.from(el.options).slice(0, 15).map((o) => o.text.trim())
        };
      });

      // Buttons
      const buttonEls = Array.from(root.querySelectorAll<HTMLElement>("button, input[type='button'], input[type='submit'], .btn, [role='button']"));
      const buttons = buttonEls
        .slice(0, 30)
        .map((b) => ({
          text: (b.innerText || (b as HTMLInputElement).value || "").trim().replace(/\s+/g, " "),
          id: b.id || "",
          disabled: (b as HTMLButtonElement).disabled || false
        }))
        .filter((b) => b.text.length > 0);

      // Cards / Panels / Metrics
      const cardEls = Array.from(root.querySelectorAll<HTMLElement>(".panel, .card, .dashboard-card, .box, [class*='card'], [class*='panel']"));
      const cards = cardEls.slice(0, 25).map((c) => {
        const titleEl = c.querySelector("h1, h2, h3, h4, h5, .title, .card-title, .panel-title");
        const title = titleEl ? (titleEl as HTMLElement).innerText.trim() : "";
        const content = c.innerText ? c.innerText.trim().replace(/\s+/g, " ").slice(0, 250) : "";
        return { title, content };
      }).filter((c) => c.content.length > 0);

      // Tables summary
      const tableEls = Array.from(root.querySelectorAll<HTMLTableElement>("table"));
      const tablesSummary = tableEls.slice(0, 10).map((t, idx) => ({
        index: idx + 1,
        rowCount: t.querySelectorAll("tbody tr, tr").length,
        headers: Array.from(t.querySelectorAll("th")).map((h) => h.innerText.trim().replace(/\s+/g, " ")).filter(Boolean)
      }));

      return {
        url: window.location.href,
        title: document.title,
        inputs,
        selects,
        buttons,
        cards,
        tablesSummary
      };
    }, containerSelector);
  }
}

