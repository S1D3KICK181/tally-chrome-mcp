import axios, { AxiosInstance } from "axios";
import { XMLParser, XMLBuilder, XMLValidator } from "fast-xml-parser";
import { withXmlExportFormat } from "./xml-export.js";

export interface TallyConfig {
  host: string;
  port: number;
  timeoutMs?: number;
}

export class TallyClient {
  private client: AxiosInstance;
  private parser: XMLParser;
  private builder: XMLBuilder;
  private baseUrl: string;
  private timeoutMs: number;
  private requestQueue: Promise<void> = Promise.resolve();

  constructor(config: TallyConfig) {
    this.baseUrl = `http://${config.host}:${config.port}`;
    this.timeoutMs = config.timeoutMs || 60000;
    this.client = axios.create({
      baseURL: this.baseUrl,
      timeout: this.timeoutMs,
      headers: {
        "Content-Type": "application/xml;charset=utf-8",
        "Accept": "text/xml, application/xml"
      }
    });

    this.parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      textNodeName: "#text",
      trimValues: true,
      parseTagValue: false
    });

    this.builder = new XMLBuilder({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      format: true
    });
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public getTimeoutMs(): number {
    return this.timeoutMs;
  }

  /**
   * Post raw XML to TallyPrime and return raw XML response string.
   * Requests are serialized through a FIFO queue so TallyPrime's single-threaded
   * HTTP XML server is never overloaded by concurrent bursts.
   */
  public sendRawXml(xml: string, timeoutMs?: number): Promise<string> {
    const run = async (): Promise<string> => {
      if (this.timedOut) await this.assertRecovered();
      try {
        const response = await this.client.post("", xml, {
          responseType: "text",
          timeout: timeoutMs ?? this.timeoutMs
        });
        return response.data;
      } catch (error: any) {
        if (error.code === "ECONNREFUSED") {
          throw new Error(
            `Unable to connect to TallyPrime at ${this.baseUrl}. Please verify TallyPrime is running and its XML/ODBC Server is enabled on port ${this.client.defaults.baseURL?.split(":").pop()} (Press F1 -> Settings -> Connectivity -> Client/Server configuration -> Enable ODBC/XML).`
          );
        }
        if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
          this.timedOut = true;
          throw new Error(`Tally communication error: ${error.message}. Tally may still be working on this request, so do not repeat it. Use a shorter period or a narrower search.`);
        }
        throw new Error(`Tally communication error: ${error.message}`);
      }
    };

    const queued = this.requestQueue.then(run, run);
    this.requestQueue = queued.then(
      () => undefined,
      () => undefined
    );
    return queued;
  }

  /**
   * Post XML to Tally and parse response into JSON
   */
  public async sendXml(xml: string, options?: { timeoutMs?: number }): Promise<{ rawXml: string; json: any }> {
    const rawXml = await this.sendRawXml(withXmlExportFormat(xml), options?.timeoutMs);
    const validation = XMLValidator.validate(rawXml);
    if (validation !== true) {
      throw new Error(`Invalid XML response from Tally at line ${validation.err.line}, column ${validation.err.col}: ${validation.err.msg}. The response could not be read; no report result is available.`);
    }
    const json = this.parser.parse(rawXml);
    const lineError = json?.ENVELOPE?.BODY?.DATA?.LINEERROR ?? json?.RESPONSE?.LINEERROR;
    if (lineError) throw new Error(`Tally rejected the request: ${String(lineError)}`);
    if (String(json?.ENVELOPE?.HEADER?.STATUS ?? "1") === "0") throw new Error("Tally returned a failed export status");
    return { rawXml, json };
  }

  private timedOut = false;

  /** Tally keeps processing a request after we stop waiting, and answers one request at a time. */
  private async assertRecovered(): Promise<void> {
    try {
      await this.client.get("", { responseType: "text", timeout: 5000 });
      this.timedOut = false;
    } catch {
      throw new Error("Tally is still busy with an earlier request that timed out. Nothing was sent. Wait until TallyPrime responds on screen, then try again.");
    }
  }

  private defaultCompany?: string;

  public setDefaultCompany(companyName?: string): void {
    this.defaultCompany = companyName?.trim();
  }

  public getDefaultCompany(): string | undefined {
    return this.defaultCompany;
  }

  /**
   * Checks if TallyPrime is online and gets active/loaded company details
   */
  public async checkConnection(): Promise<{
    connected: boolean;
    activeCompany?: string;
    loadedCompanies?: string[];
    rawResponse?: string;
    details?: any;
  }> {
    try {
      const companiesXml = `
        <ENVELOPE>
          <HEADER>
            <VERSION>1</VERSION>
            <TALLYREQUEST>Export</TALLYREQUEST>
            <TYPE>Collection</TYPE>
            <ID>ListOfCompanies</ID>
          </HEADER>
          <BODY>
            <DESC>
              <STATICVARIABLES>
                <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
              </STATICVARIABLES>
              <TDL>
                <TDLMESSAGE>
                  <COLLECTION NAME="ListOfCompanies" ISMODIFY="No">
                    <TYPE>Company</TYPE>
                    <FETCH>NAME, STARTINGFROM, ENDINGAT, GUID, BOOKSFROM</FETCH>
                  </COLLECTION>
                </TDLMESSAGE>
              </TDL>
            </DESC>
          </BODY>
        </ENVELOPE>
      `.trim();

      const { rawXml, json } = await this.sendXml(companiesXml);

      const companyList: string[] = [];
      const col = json?.ENVELOPE?.BODY?.DATA?.COLLECTION?.COMPANY || json?.ENVELOPE?.COLLECTION?.COMPANY || [];
      const companiesArr = Array.isArray(col) ? col : col ? [col] : [];

      for (const c of companiesArr) {
        const cname = c?.NAME?.["#text"] || c?.NAME || c?.["@_NAME"];
        if (typeof cname === "string" && cname.trim()) {
          companyList.push(cname.trim());
        }
      }

      if (companyList.length === 1 && !this.defaultCompany) {
        this.defaultCompany = companyList[0];
      }

      const active = this.defaultCompany || (companyList.length > 1 ? "Multiple companies open; select companyName" : "No Company Open");

      return {
        connected: true,
        activeCompany: active,
        loadedCompanies: companyList,
        rawResponse: rawXml,
        details: json
      };
    } catch (err: any) {
      return {
        connected: false,
        activeCompany: undefined,
        loadedCompanies: [],
        rawResponse: err.message
      };
    }
  }

  public parseXmlString(xml: string): any {
    return this.parser.parse(xml);
  }

  public jsonToXml(obj: any): string {
    return this.builder.build(obj);
  }
}
