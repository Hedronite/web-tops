/** The report a custom layer writes: the findings schema, or something the kit will not read (WEB_TOPS.md section 7). */
import { TOOLS, VERDICTS } from "../../config/report.ts";
import { isRecord, parseJson, readOutput } from "../hygiene/tooling.ts";
import type { RawFinding } from "../../report/findings.ts";
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const oneOf = (value: unknown, allowed: readonly string[]): boolean =>
  text(value) && allowed.includes(value);
/** The identity a finding must carry: a tool from the closed set, and the rule it breaks. */
const identityOk = (record: Readonly<Record<string, unknown>>): boolean =>
  oneOf(record["tool"], TOOLS) && text(record["rule"]);
/** What a finding says: a verdict from the closed set, and the message a reader prints. */
const detailOk = (record: Readonly<Record<string, unknown>>): boolean =>
  oneOf(record["verdict"], VERDICTS) && text(record["message"]);
const textsOk = (record: Readonly<Record<string, unknown>>): boolean =>
  identityOk(record) && detailOk(record);
const fileOk = (record: Readonly<Record<string, unknown>>): boolean =>
  record["file"] === undefined || text(record["file"]);
const lineOk = (record: Readonly<Record<string, unknown>>): boolean =>
  record["line"] === undefined || typeof record["line"] === "number";
/** The place a finding points at, when it names one: a file and a line, each at the shape the report gives it. */
const placeOk = (record: Readonly<Record<string, unknown>>): boolean =>
  fileOk(record) && lineOk(record);
/** One finding a delegate wrote, as the kit reads it. */
function isFinding(value: unknown): value is RawFinding {
  if (!isRecord(value)) return false;
  return textsOk(value) && placeOk(value);
}
/** Every finding read, or undefined when one of them is not the shape the report promises. */
function allRead(found: readonly unknown[]): readonly RawFinding[] | undefined {
  const valid = found.filter(isFinding);
  return valid.length === found.length ? valid : undefined;
}
/** The findings a report holds, or undefined when the text is not the findings schema the kit reads. */
export function findingsOf(text0: string | undefined): readonly RawFinding[] | undefined {
  const parsed = parseJson(text0);
  if (!isRecord(parsed)) return undefined;
  const found = parsed["findings"];
  if (!Array.isArray(found)) return undefined;
  return allRead(found);
}
/** A report a custom layer wrote: its findings, or the reason the kit will not read it. */
export type CustomReport =
  | { readonly ok: true; readonly findings: readonly RawFinding[] }
  | { readonly ok: false; readonly reason: string; readonly empty: boolean };
/** Reads the file a custom layer declared, and answers with its findings or the reason it cannot. */
export function readReport(path: string): CustomReport {
  const found = findingsOf(readOutput(path));
  if (found === undefined) {
    return { ok: false, reason: `the report at ${path} is not the findings schema`, empty: false };
  }
  if (found.length === 0) {
    return {
      ok: false,
      reason: `the report at ${path} holds no findings: an empty report is not a pass`,
      empty: true,
    };
  }
  return { ok: true, findings: found };
}
/** A finding that ends the layer: anything the verdict set calls a break. */
const ENDS: readonly string[] = ["refuse", "ack-missing", "fail"];
const breaks = (finding: RawFinding): boolean => ENDS.includes(finding.verdict);
/** The verdict a report's findings add up to: a break refuses, and findings that only pass still pass. */
export const verdictOf = (findings: readonly RawFinding[]): "pass" | "refuse" =>
  findings.some(breaks) ? "refuse" : "pass";
