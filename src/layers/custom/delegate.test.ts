import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { customLayer } from "./index.ts";
import { delegateReader, reportArtifact } from "./reader.ts";
import { realExec } from "../../gate/exec.ts";
import { cfg } from "../../gate/testkit.ts";
import { inputFor } from "../../laws/readers/testkit.ts";
import type { LawEntry, LawReading } from "../../laws/readers/types.ts";
import type { LayerContext } from "../../gate/types.ts";
import type { CustomLayer } from "../../config/types.ts";
const KIT = resolve(import.meta.dirname, "../../..");
const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-delegate-"));
  made.push(dir);
  return dir;
}
/** The delegate as a project would declare it: the fixture script, its tier, and where its report lands. */
function delegate(dir: string, twins: string): CustomLayer {
  return {
    id: "review",
    tier: 1,
    command: `node ${join(KIT, "fixtures/custom/review.mjs")} ${twins} ${join(dir, "report.json")}`,
    report: join(dir, "report.json"),
  };
}
function context(dir: string): LayerContext {
  return {
    cwd: dir,
    config: cfg(),
    base: "origin/main",
    enforce: "hard",
    env: process.env,
    exec: realExec,
    outDir: join(dir, ".web-tops", "out"),
    artifacts: new Map(),
  };
}
/** The law the delegate stands in for: its one rule names the tool and rule the delegate emits. */
const reviewLaw: LawEntry = {
  id: "W-99",
  severity: "R",
  reader: "an",
  classes: ["ts-library"],
  judged: true,
  rules: [{ tool: "webtops", name: "custom/review" }],
};
const twinsOf = (twin: "bad" | "clean"): string => join(KIT, "fixtures/laws/W-26", twin);
/** The artifacts a delegate leaves, keyed as the laws layer names them. */
function artifactsOf(produced: Readonly<Record<string, string>>): Record<string, string> {
  const report = produced["report"];
  return report === undefined ? {} : { [reportArtifact("webtops")]: report };
}
/** The reason a not-evaluated reading gives, and nothing for any other verdict. */
function reasonOf(reading: LawReading): string {
  return reading.verdict === "not-evaluated" ? (reading.reason ?? "") : "";
}
/** The one reading a single-law call answers, or a failure: a reader that answers nothing is a broken test. */
function firstOf(readings: readonly LawReading[]): LawReading {
  const first = readings[0];
  if (first === undefined) throw new Error("the reader answered nothing");
  return first;
}
/** The reading, or a failure: a reader that answers nothing in this test is a broken test, not a verdict. */
function given(reading: LawReading | undefined): LawReading {
  if (reading === undefined) throw new Error("the reader answered nothing");
  return reading;
}
async function readingOf(twin: "bad" | "clean"): Promise<LawReading | undefined> {
  const dir = scratch();
  const run = await customLayer(delegate(dir, twinsOf(twin))).run(context(dir));
  return firstReading(run.artifacts);
}
/** One reading for the review law, from the artifacts a delegate left. */
async function firstReading(
  produced: Readonly<Record<string, string>>,
): Promise<LawReading | undefined> {
  const readings = await delegateReader(
    inputFor([reviewLaw], { artifacts: artifactsOf(produced) }),
  );
  return readings[0];
}
describe("G9 the delegation contract: a delegate's findings are judged on the same law fixtures", () => {
  it("refuses on the bad twin, and passes on the clean twin, through the reader interface a built-in uses", async () => {
    const bad = given(await readingOf("bad"));
    const clean = given(await readingOf("clean"));
    expect(bad.verdict).toBe("refuse");
    expect(bad.findings.length).toBeGreaterThan(0);
    expect(clean.verdict).toBe("pass");
    expect(clean.note).toContain("none of them a break");
  });
  it("runs the delegate the way a project runs it, and refuses on its own findings", async () => {
    const dir = scratch();
    const result = await customLayer(delegate(dir, twinsOf("bad"))).run(context(dir));
    expect(result.verdict).toBe("refuse");
    expect(result.artifacts["report"]).toBe(join(dir, "report.json"));
  });
  it("is not evaluated when the report names no rule of the law, never a pass", async () => {
    const dir = scratch();
    await customLayer(delegate(dir, twinsOf("clean"))).run(context(dir));
    const other: LawEntry = { ...reviewLaw, rules: [{ tool: "webtops", name: "another/rule" }] };
    const readings = await delegateReader(
      inputFor([other], { artifacts: { [reportArtifact("webtops")]: join(dir, "report.json") } }),
    );
    expect(readings[0]?.verdict).toBe("not-evaluated");
  });
  it("finds a law whose rule is one of several, and refuses a finding whose tool differs", async () => {
    const dir = scratch();
    const run = await customLayer(delegate(dir, twinsOf("bad"))).run(context(dir));
    const multi: LawEntry = {
      ...reviewLaw,
      rules: [
        { tool: "eslint", name: "no-something" },
        { tool: "webtops", name: "custom/review" },
      ],
    };
    const readings = await delegateReader(
      inputFor([multi], { artifacts: artifactsOf(run.artifacts) }),
    );
    expect(readings[0]?.verdict).toBe("refuse");
  });
  it("names the law in the reason when no finding of the report matches a rule of it", async () => {
    const dir = scratch();
    const run = await customLayer(delegate(dir, twinsOf("clean"))).run(context(dir));
    const other: LawEntry = { ...reviewLaw, rules: [{ tool: "webtops", name: "another/rule" }] };
    const readings = await delegateReader(
      inputFor([other], { artifacts: artifactsOf(run.artifacts) }),
    );
    expect(reasonOf(firstOf(readings))).toContain("names a rule of W-99");
  });
  it("is not evaluated when the law names no rule at all, and when its report is missing", async () => {
    const dir = scratch();
    await customLayer(delegate(dir, twinsOf("clean"))).run(context(dir));
    const bare: LawEntry = { ...reviewLaw, rules: [] };
    const none = await delegateReader(
      inputFor([bare], { artifacts: artifactsOf({ report: join(dir, "report.json") }) }),
    );
    expect(firstOf(none).verdict).toBe("not-evaluated");
    expect(reasonOf(firstOf(none))).toContain("is missing");
    const absent = await delegateReader(inputFor([reviewLaw], { artifacts: {} }));
    expect(firstOf(absent).verdict).toBe("not-evaluated");
  });
  it("does not match a finding by its rule name when its tool differs", async () => {
    const dir = scratch();
    const run = await customLayer(delegate(dir, twinsOf("bad"))).run(context(dir));
    const eslintOnly: LawEntry = {
      ...reviewLaw,
      rules: [
        { tool: "webtops", name: "another/rule" },
        { tool: "eslint", name: "custom/review" },
      ],
    };
    const readings = await delegateReader(
      inputFor([eslintOnly], { artifacts: artifactsOf(run.artifacts) }),
    );
    expect(firstOf(readings).verdict).toBe("not-evaluated");
  });
  it("keys its artifact by the tool and names it `<tool>/report`", () => {
    expect(reportArtifact("webtops")).toBe("webtops/report");
  });
});
