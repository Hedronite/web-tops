import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { customLayer } from "./index.ts";
import { findingsOf, readReport, verdictOf } from "./report.ts";
import { cfg } from "../../gate/testkit.ts";
import type { Verdict } from "../../config/report.ts";
import type { RawFinding } from "../../report/findings.ts";
import type { CustomLayer } from "../../config/types.ts";
import type { Exec, ExecResult, LayerContext } from "../../gate/types.ts";
const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function project(report: unknown): { dir: string; item: CustomLayer } {
  const dir = mkdtempSync(join(tmpdir(), "wt-custom-"));
  made.push(dir);
  const text = typeof report === "string" ? report : JSON.stringify(report);
  writeFileSync(join(dir, "report.json"), text);
  return { dir, item: { id: "budgets", tier: 1, command: "review .", report: "report.json" } };
}
const execOnce =
  (answer: Partial<ExecResult>): Exec =>
  () =>
    Promise.resolve({ code: 0, stdout: "", stderr: "", ...answer });
const context = (dir: string, exec: Exec): LayerContext => ({
  cwd: dir,
  config: cfg(),
  base: "origin/main",
  enforce: "hard",
  env: { WT_TEST: "1" },
  exec,
  outDir: join(dir, ".web-tops", "out"),
  artifacts: new Map(),
});
/** A call the exec recorded, or a failure: a test that records nothing is broken, not passing. */
function firstCall(
  calls: readonly {
    readonly binary: string;
    readonly args: readonly string[];
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
  }[],
) {
  const first = calls[0];
  if (first === undefined) throw new Error("the exec was never called");
  return first;
}
/** The first finding, or a failure: a layer that answers no finding is broken for these cases. */
function firstFinding(findings: readonly RawFinding[]): RawFinding {
  const first = findings[0];
  if (first === undefined) throw new Error("the layer answered no finding");
  return first;
}
const finding = (verdict: Verdict): RawFinding => ({
  tool: "webtops",
  rule: "custom/budgets",
  verdict,
  message: "the budget holds",
});
/** The fields a recorded call asserts: the binary, its args, and the options the layer passed. */
interface RecordedCall {
  readonly binary: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}
/** One recorded call, with its options copied field by field (exact optional types, so no undefined keys). */
function recordOf(
  binary: string,
  args: readonly string[],
  options?: { readonly cwd?: string; readonly env?: Readonly<Record<string, string | undefined>> },
): RecordedCall {
  const call: { -readonly [K in keyof RecordedCall]: RecordedCall[K] } = { binary, args };
  if (options !== undefined) {
    if (options.cwd !== undefined) call.cwd = options.cwd;
    if (options.env !== undefined) call.env = options.env;
  }
  return call;
}
/** An exec that records what it was called with, so the command split and its options are visible. */
function recorder(answer: Partial<ExecResult> = {}): {
  readonly exec: Exec;
  readonly calls: {
    readonly binary: string;
    readonly args: readonly string[];
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
  }[];
} {
  const calls: {
    binary: string;
    args: readonly string[];
    cwd?: string;
    env?: Readonly<Record<string, string | undefined>>;
  }[] = [];
  const exec: Exec = (binary, args, options) => {
    calls.push(recordOf(binary, args, options));
    return Promise.resolve({ code: 0, stdout: "", stderr: "", ...answer });
  };
  return { exec, calls };
}
describe("G9 customLayer metadata", () => {
  it("needs nothing, produces report, and consumes nothing", () => {
    const mapped = customLayer({ id: "budgets", tier: 1, command: "true", report: "r.json" });
    expect(mapped.requires).toEqual([]);
    expect(mapped.produces).toEqual(["report"]);
    expect(mapped.consumes).toEqual([]);
  });
});

describe("G9 the custom layer runs its command under the rules every layer runs under", () => {
  it("splits its command on any run of spaces, trims the ends, and passes the project's cwd and env", async () => {
    const { dir, item } = project({ findings: [finding("pass")] });
    const recorderOf = recorder();
    await customLayer({ ...item, command: "  node   review.mjs   --strict  " }).run(
      context(dir, recorderOf.exec),
    );
    const call = firstCall(recorderOf.calls);
    expect(call.binary).toBe("node");
    expect(call.args).toEqual(["review.mjs", "--strict"]);
    expect(call.cwd).toBe(dir);
    expect(call.env).toEqual({ WT_TEST: "1" });
  });
  it("splits a command with no arguments and one that ends in spaces without inventing an argument", async () => {
    const { dir, item } = project({ findings: [finding("pass")] });
    const bare = recorder();
    await customLayer({ ...item, command: "review" }).run(context(dir, bare.exec));
    expect(firstCall(bare.calls).binary).toBe("review");
    expect(firstCall(bare.calls).args).toEqual([]);
    const trailing = recorder();
    await customLayer({ ...item, command: "review  " }).run(context(dir, trailing.exec));
    expect(firstCall(trailing.calls).binary).toBe("review");
    expect(firstCall(trailing.calls).args).toEqual([]);
    const inner = recorder();
    await customLayer({ ...item, command: "review   a.mjs" }).run(context(dir, inner.exec));
    expect(firstCall(inner.calls).args).toEqual(["a.mjs"]);
  });
  it("runs for every launch class, which is what a custom layer is for", () => {
    const { item } = project({ findings: [finding("pass")] });
    expect(customLayer(item).classes).toEqual([
      "ts-library",
      "ui-components",
      "astro-site",
      "web-app",
      "node-service",
      "cli",
      "workspace-root",
    ]);
  });
  it("refuses when the tool is missing, naming the layer's own rule and the command as the cause", async () => {
    const { dir, item } = project({ findings: [finding("pass")] });
    const result = await customLayer(item).run(
      context(dir, execOnce({ code: 0, failure: "tool-missing" })),
    );
    expect(result.verdict).toBe("refuse");
    expect(result.findings[0]?.rule).toBe("custom/budgets");
    expect(result.findings[0]?.message).toContain("its tool is not installed");
  });
  it("refuses a run that ended by a signal or a timeout, naming the budget", async () => {
    const { dir, item } = project({ findings: [finding("pass")] });
    const timed = await customLayer(item).run(
      context(dir, execOnce({ code: null, failure: "tool-timeout", stderr: "  " })),
    );
    expect(timed.findings[0]?.message).toContain("ran past its time budget");
    expect(timed.findings[0]?.message).not.toContain("()");
    const signalled = await customLayer(item).run(
      context(dir, execOnce({ code: null, signal: "SIGTERM" })),
    );
    expect(signalled.findings[0]?.message).toContain("exited null");
  });
  it("carries the last line of stderr, trimmed, when there is one", async () => {
    const { dir, item } = project({ findings: [finding("pass")] });
    const result = await customLayer(item).run(
      context(dir, execOnce({ code: 2, stderr: "first line\n   the real reason  \n" })),
    );
    expect(firstFinding(result.findings).message).toContain("(the real reason)");
    expect(firstFinding(result.findings).message).not.toContain("first line");
  });
  it("runs an empty command as the empty binary, and reads the last line of a longer stderr", async () => {
    const { dir, item } = project({ findings: [finding("pass")] });
    const recorderOf = recorder();
    await customLayer({ ...item, command: "   " }).run(context(dir, recorderOf.exec));
    expect(firstCall(recorderOf.calls).binary).toBe("");
    const three = await customLayer(item).run(
      context(dir, execOnce({ code: 1, stderr: "alpha\nbeta\ngamma  \n" })),
    );
    expect(firstFinding(three.findings).message).toContain("(gamma)");
    expect(firstFinding(three.findings).message).not.toContain("beta");
    const bare = await customLayer(item).run(context(dir, execOnce({ code: 2, stderr: "   \n" })));
    expect(firstFinding(bare.findings).message).toBe("budgets judged nothing: it exited 2");
  });
  it("refuses an empty report: an empty report is not a pass", async () => {
    const { dir, item } = project({ findings: [] });
    const result = await customLayer(item).run(context(dir, execOnce({})));
    expect(result.verdict).toBe("refuse");
    expect(result.findings[0]).toMatchObject({ rule: "custom/budgets", verdict: "refuse" });
    expect(result.findings[0]?.message).toContain("no findings");
  });
  it("is not-run when the report is not the findings schema, never a pass", async () => {
    const { dir, item } = project({ rows: [] });
    const result = await customLayer(item).run(context(dir, execOnce({})));
    expect(result.verdict).toBe("not-run");
    expect(result.reason).toContain("not the findings schema");
    expect(result.findings).toEqual([]);
  });
  it("passes findings through, writes the report as its artifact, and refuses when one of them breaks", async () => {
    const passing = project({ findings: [finding("pass")] });
    const pass = await customLayer(passing.item).run(context(passing.dir, execOnce({})));
    expect(pass.verdict).toBe("pass");
    expect(pass.artifacts["report"]).toContain("report.json");
    const breaking = project({ findings: [finding("refuse")] });
    const refused = await customLayer(breaking.item).run(context(breaking.dir, execOnce({})));
    expect(refused.verdict).toBe("refuse");
    expect(refused.findings).toHaveLength(1);
  });
});
describe("the findings guard a delegate's report is read through", () => {
  it("holds a finding to the closed tool and verdict sets, and to its text fields", () => {
    expect(
      findingsOf('{"findings":[{"tool":"webtops","rule":"r","verdict":"pass","message":"m"}]}'),
    ).toHaveLength(1);
    expect(
      findingsOf('{"findings":[{"tool":"nope","rule":"r","verdict":"pass","message":"m"}]}'),
    ).toBeUndefined();
    expect(
      findingsOf('{"findings":[{"tool":"webtops","rule":"r","verdict":"nope","message":"m"}]}'),
    ).toBeUndefined();
    expect(
      findingsOf('{"findings":[{"tool":"webtops","rule":"","verdict":"pass","message":"m"}]}'),
    ).toBeUndefined();
    expect(
      findingsOf('{"findings":[{"tool":"webtops","rule":"r","verdict":"pass"}]}'),
    ).toBeUndefined();
    expect(findingsOf("not json")).toBeUndefined();
    expect(findingsOf(undefined)).toBeUndefined();
  });
  it("refuses a report whose findings are not objects at all", () => {
    expect(findingsOf('{"findings":[7]}')).toBeUndefined();
    expect(findingsOf('{"findings":["x"]}')).toBeUndefined();
  });
  it("refuses a file that is not text, and a line that is not a number", () => {
    expect(
      findingsOf(
        '{"findings":[{"tool":"webtops","rule":"r","verdict":"pass","message":"m","file":7}]}',
      ),
    ).toBeUndefined();
    expect(
      findingsOf(
        '{"findings":[{"tool":"webtops","rule":"r","verdict":"pass","message":"m","line":"2"}]}',
      ),
    ).toBeUndefined();
    expect(
      findingsOf(
        '{"findings":[{"tool":"webtops","rule":"r","verdict":"pass","message":"m","file":"a.ts","line":2}]}',
      ),
    ).toHaveLength(1);
  });
  it("marks a missing or unreadable report as not schema and not empty", () => {
    const missing = readReport("/nonexistent/report.json");
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.empty).toBe(false);
      expect(missing.reason).toContain("not the findings schema");
    }
  });
  it("marks an on-disk empty findings array as empty", () => {
    const { dir } = project({ findings: [] });
    const empty = readReport(join(dir, "report.json"));
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.empty).toBe(true);
      expect(empty.reason).toContain("no findings");
    }
  });
  it("adds findings up: one break refuses a mixed report, and a pass-only report passes", () => {
    expect(verdictOf([finding("pass")])).toBe("pass");
    expect(verdictOf([finding("pass"), finding("refuse")])).toBe("refuse");
    expect(verdictOf([finding("ack-missing")])).toBe("refuse");
    expect(verdictOf([finding("fail")])).toBe("refuse");
  });
});
