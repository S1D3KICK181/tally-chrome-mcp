import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";

// Preserve TDL element order, attributes, entity spellings, comments and CDATA.
const options = {
  preserveOrder: true,
  ignoreAttributes: false,
  parseTagValue: false,
  trimValues: false,
  processEntities: false,
  commentPropName: "#comment",
  cdataPropName: "#cdata"
};
const parser = new XMLParser(options);
const builder = new XMLBuilder(options);
type Node = Record<string, any>;

function child(nodes: Node[], tag: string, create = false): Node[] | undefined {
  const matches = nodes.filter(node => Object.hasOwn(node, tag));
  if (matches.length > 1) throw new Error(`Ambiguous XML request: multiple ${tag} elements`);
  if (matches.length) return matches[0][tag];
  if (!create) return undefined;
  const children: Node[] = [];
  nodes.push({ [tag]: children });
  return children;
}

/** XML-parsed exports must not inherit Tally's current HTML/Excel export format. */
export function withXmlExportFormat(xml: string): string {
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new Error(`Invalid XML request: ${validation.err.msg}`);
  const document: Node[] = parser.parse(xml);
  const envelope = child(document, "ENVELOPE");
  const header = envelope && child(envelope, "HEADER");
  const request = header && child(header, "TALLYREQUEST");
  const requestType = request?.map(node => node["#text"] ?? "").join("").trim();
  if (!/^export(?: data)?$/i.test(requestType ?? "")) return xml;

  const body = child(envelope!, "BODY", true)!;
  const desc = requestType!.toLowerCase() === "export data"
    ? child(child(body, "EXPORTDATA", true)!, "REQUESTDESC", true)!
    : child(body, "DESC", true)!;
  const variables = child(desc, "STATICVARIABLES", true)!;
  const format = child(variables, "SVEXPORTFORMAT");
  if (format) {
    const value = format.map(node => node["#text"] ?? "").join("").trim();
    if (value !== "$$SysName:XML") {
      throw new Error("This tool parses XML responses; set SVEXPORTFORMAT to $$SysName:XML");
    }
    return xml;
  }
  variables.push({ SVEXPORTFORMAT: [{ "#text": "$$SysName:XML" }] });
  return builder.build(document);
}
