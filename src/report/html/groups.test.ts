import { describe, expect, it } from "vitest";
import { escapeHtml } from "./escape.ts";
import { pairGroups, renderedGroups } from "./groups.ts";
import { buildLayer, buildReport } from "../../config/test-support-report.ts";
import type { ContrastBlock, Finding, Report, ReportPair } from "../types.ts";

const pair = (patch: Partial<ReportPair> = {}): ReportPair => ({
  theme: "rose-pine",
  route: "/",
  selector: "main > p",
  kind: "text",
  foreground: "#111111",
  background: "#ffffff",
  large: false,
  token: "accent",
  ...patch,
});
const block = (pairs: readonly ReportPair[]): ContrastBlock => ({
  mode: "sentinel",
  pairs,
  unattributed: [],
});
const finding = (patch: Partial<Finding> = {}): Finding => ({
  tool: "webtops",
  rule: "focus",
  law: null,
  verdict: "refuse",
  message: "/x at 640 CSS px: a#one shows no visible focus indicator",
  file: null,
  line: null,
  fingerprint: "fp1:0000000000000001",
  ...patch,
});
const withFindings = (findings: readonly Finding[]): Report =>
  buildReport({}, { extra: [{ ...buildLayer("focus", 6, "refuse"), findings }] });
describe("M5 G8: escaping a project value", () => {
  it("escapes all five characters HTML reads as markup, and leaves the rest alone", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
    expect(escapeHtml("plain - /route #id")).toBe("plain - /route #id");
    expect(escapeHtml("a&b")).toBe("a&amp;b");
    expect(escapeHtml("it's")).toBe("it&#39;s");
  });
});
describe("M5 G8: the pair causes", () => {
  it("labels a cause by the token the trace named, else by the colour", () => {
    const named = pair();
    const unnamed: ReportPair = {
      theme: named.theme,
      route: named.route,
      selector: named.selector,
      kind: named.kind,
      foreground: named.foreground,
      background: named.background,
      large: named.large,
    };
    const groups = pairGroups(block([named, unnamed]));
    expect(groups[0]?.causes.map((cause) => cause.label)).toEqual([
      "#111111 on #ffffff",
      "accent on #ffffff",
    ]);
  });
  it("labels the background by the background token the trace named, else by the colour", () => {
    const groups = pairGroups(
      block([pair({ token: "accent", backgroundToken: "surface-raised", background: "#ffffff" })]),
    );
    expect(groups[0]?.causes[0]?.label).toBe("accent on surface-raised");
  });
  it("orders causes by failures, then by how many pairs each covers, then by label", () => {
    const fail = { foreground: "#eeeeee" };
    const groups = pairGroups(
      block([
        pair({ token: "alpha" }),
        pair({ token: "beta" }),
        pair({ token: "zulu" }),
        pair({ token: "zulu" }),
        pair({ token: "zulu" }),
        pair({ token: "few", ...fail }),
      ]),
    );
    expect(groups[0]?.causes.map((cause) => [cause.label, cause.failing, cause.total])).toEqual([
      ["few on #ffffff", 1, 1],
      ["zulu on #ffffff", 0, 3],
      ["alpha on #ffffff", 0, 1],
      ["beta on #ffffff", 0, 1],
    ]);
  });
});
describe("M5 G8: rendered findings", () => {
  it("reads the law from every rendered rule, and from a law finding's own rule", () => {
    const groups = renderedGroups(
      withFindings([
        finding({ rule: "motion", message: "/a at 640 CSS px: animation keeps running" }),
        finding({ rule: "law/W-45", message: "/b at 1280 CSS px: refused" }),
        finding({ rule: "law/W-44", message: "/c at 1280 CSS px: another law" }),
      ]),
    );
    expect(groups.flatMap((group) => group.findings.map((one) => one.law))).toEqual([
      "W-43",
      "W-45",
    ]);
  });
  it("matches a law rule only as the whole rule, so lookalikes are left out", () => {
    expect(renderedGroups(withFindings([finding({ rule: "xlaw/W-45" })]))).toEqual([]);
    expect(renderedGroups(withFindings([finding({ rule: "law/W-45x" })]))).toEqual([]);
  });
  it("drops a width that is not a number a place can have", () => {
    const groups = renderedGroups(
      withFindings([
        finding({ message: "/y at 99999999999999999999 CSS px: too wide to be a width" }),
      ]),
    );
    expect(groups).toEqual([]);
  });
  it("drops a message that names no place or no number", () => {
    const groups = renderedGroups(
      withFindings([
        finding({ message: "no place at all" }),
        finding({ message: "/y at wide CSS px: not a number" }),
        finding({ message: "/z at 640 CSS px: a place" }),
      ]),
    );
    expect(groups.map((group) => [group.route, group.width])).toEqual([["/z", 640]]);
  });
  it("keeps two routes of one width and one route of two widths in a stable order", () => {
    const groups = renderedGroups(
      withFindings([
        finding({ message: "/b at 640 CSS px: one" }),
        finding({ message: "/a at 640 CSS px: two" }),
        finding({ message: "/a at 320 CSS px: three" }),
      ]),
    );
    expect(groups.map((group) => [group.route, group.width])).toEqual([
      ["/a", 320],
      ["/a", 640],
      ["/b", 640],
    ]);
  });
});
