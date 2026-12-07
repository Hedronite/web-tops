import { describe, expect, it } from "vitest";
import type { Baseline } from "./types.ts";
import { ratchetBreaches } from "./compare.ts";
import { parseLock, serializeLock } from "../lock/format.ts";
import { toolNames, lockProblems } from "../lock/verify.ts";
import { ownValue } from "../config/own.ts";

const EMPTY: Baseline = {
  report_version: "0.3.0",
  subject: { package: "pkg", root: "." },
  crap: {},
  coverage: {},
  findings: {},
  fingerprints: [],
  census: {},
  pages: {},
};
const TOOLS = ["toString", "constructor", "__proto__"] as const;

describe("a baseline whose entries are prototype names", () => {
  it("inherits nothing for a coverage name, a crap key, a census kind or a page route", () => {
    expect(ratchetBreaches(EMPTY, EMPTY, 4)).toEqual([]);
    for (const name of TOOLS) {
      const base: Baseline = {
        ...EMPTY,
        coverage: { [name]: { lines_found: 10, lines_hit: 10 } },
        crap: { [name]: { complexity: 1, coverage: 1, crap: 1 } },
        census: { [name]: { count: 1, fingerprints: [] } },
        pages: { [name]: 100 },
      };
      expect(ratchetBreaches(base, base, 4), name).toEqual([]);
      const current: Baseline = { ...base, pages: { [name]: 200 } };
      expect(
        ratchetBreaches(base, current, 4).map((breach) => breach.rule),
        name,
      ).toContain("ratchet-pages-up");
    }
  });
  it("reports a findings rule and file of those names as own entries", () => {
    const base: Baseline = {
      ...EMPTY,
      findings: { toString: { ["__proto__"]: 5 } },
    };
    const current: Baseline = { ...EMPTY, findings: { toString: { ["__proto__"]: 9 } } };
    expect(ratchetBreaches(base, current, 4).map((breach) => breach.message)).toEqual([
      expect.stringContaining("toString in __proto__: 9 findings"),
    ]);
  });
});
describe("a lock whose tools are prototype names", () => {
  it("names them, and reports each as not installed with its locked version", () => {
    const text = "toString: 1.0.0\nconstructor: 2.0.0\n__proto__: 3.0.0\n";
    const parsed = parseLock(text);
    if (!parsed.ok) throw new Error("parse refused");
    expect(toolNames(parsed.lock)).toEqual([...TOOLS]);
    const problems = lockProblems(parsed.lock, process.cwd(), {});
    for (const tool of TOOLS) {
      expect(problems, tool).toContain(
        `${tool}: locked ${String(ownValue(parsed.lock, tool))}, not installed`,
      );
    }
    const again = parseLock(serializeLock(parsed.lock));
    expect(again.ok).toBe(true);
  });
});
