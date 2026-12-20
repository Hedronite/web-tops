import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseReport } from "../gate/testkit.ts";
import {
  endsRun,
  LAYER_IDS,
  VERDICTS,
  validateReport,
  type GateReport,
  type LayerReport,
  type MemberLayer,
  type MemberSummary,
  type Verdict,
} from "./report.ts";
import { containing, edit, get } from "./test-support.ts";
import { buildLayer, buildReport } from "./test-support-report.ts";

function pointers(report: unknown): string[] {
  const result = validateReport(report);
  return result.ok ? [] : result.problems.map((problem) => problem.pointer);
}

describe("G1b: gate-report.schema.json covers section 6.6 and every section 3.3 verdict", () => {
  it("accepts an all-pass report", () => {
    expect(validateReport(buildReport())).toEqual({ ok: true, value: buildReport() });
  });

  it.each(VERDICTS)("accepts a layer with verdict %s", (verdict) => {
    expect(pointers(buildReport({ crap: verdict }))).toEqual([]);
  });

  it("a layer without a verdict fails, naming the layer", () => {
    expect(pointers(edit(buildReport(), ["layers", "3", "verdict"]))).toEqual([
      "/layers/3/verdict",
    ]);
  });

  it("a verdict outside section 3.3 fails", () => {
    expect(pointers(edit(buildReport(), ["layers", "3", "verdict"], "Maybe"))).toEqual([
      "/layers/3/verdict",
    ]);
    expect(pointers(edit(buildReport(), ["layers", "3", "verdict"], "pass "))).toEqual([
      "/layers/3/verdict",
    ]);
  });

  it.each([["skip"], ["not-run"]] as const)("%s without a reason fails", (verdict) => {
    expect(pointers(edit(buildReport({ crap: verdict }), ["layers", "3", "reason"]))).toEqual([
      "/layers/3/reason",
    ]);
    expect(pointers(edit(buildReport({ crap: verdict }), ["layers", "3", "reason"], "  "))).toEqual(
      ["/layers/3/reason"],
    );
  });

  it("a not-evaluated layer needs no reason, and any verdict may carry one", () => {
    expect(
      pointers(edit(buildReport({ crap: "not-evaluated" }), ["layers", "3", "reason"], "tool off")),
    ).toEqual([]);
    expect(pointers(edit(buildReport(), ["layers", "3", "reason"], "kept"))).toEqual([]);
  });

  it("every built-in layer must be present, and a custom one may be added", () => {
    const report = buildReport();
    const without = { ...report, layers: report.layers.filter((layer) => layer.id !== "crap") };
    expect(pointers(without)).toEqual(["/layers"]);
    expect(validateReport(without)).toEqual({
      ok: false,
      problems: [{ pointer: "/layers", message: 'layer "crap" is missing' }],
    });
    const bare = { ...report, layers: [] };
    expect(new Set(pointers(bare))).toEqual(new Set(["/layers"]));
    expect(get(validateReport(bare), "problems")).toHaveLength(LAYER_IDS.length);
    const custom = buildReport({}, { extra: [buildLayer("bundle-check", 6)] });
    expect(pointers(custom)).toEqual([]);
  });

  it("a layer id must be a lower-case token", () => {
    expect(pointers(edit(buildReport(), ["layers", "0", "id"], "Hygiene"))).toContain(
      "/layers/0/id",
    );
  });

  it("a layer listed twice fails", () => {
    const report = buildReport();
    const twice = { ...report, layers: [...report.layers, buildLayer("tests", 2)] };
    expect(pointers(twice)).toContain("/layers");
  });

  it("requires gate, tier and findings on a layer", () => {
    for (const key of ["gate", "tier", "findings"]) {
      expect(pointers(edit(buildReport(), ["layers", "0", key])), key).toEqual([
        `/layers/0/${key}`,
      ]);
    }
  });

  it("gate is 1 to 6 or laws", () => {
    expect(pointers(edit(buildReport(), ["layers", "0", "gate"], 7))).toContain("/layers/0/gate");
    expect(pointers(edit(buildReport(), ["layers", "0", "gate"], "laws"))).toEqual([]);
    expect(pointers(edit(buildReport(), ["layers", "0", "gate"], "other"))).toContain(
      "/layers/0/gate",
    );
  });

  it("tier is 0 to 3", () => {
    expect(pointers(edit(buildReport(), ["layers", "0", "tier"], 4))).toEqual(["/layers/0/tier"]);
    expect(pointers(edit(buildReport(), ["max_tier"], -1))).toEqual(["/max_tier"]);
  });

  it("requires every section 6.6 field and nothing unlisted", () => {
    for (const key of [
      "protocol",
      "class",
      "enforce",
      "enforced",
      "max_tier",
      "only",
      "counts",
      "layers",
    ]) {
      expect(pointers(edit(buildReport(), [key])), key).toContain(`/${key}`);
    }
    for (const key of ["in_range", "ran", "failed", "not_evaluated"]) {
      expect(pointers(edit(buildReport(), ["counts", key])), key).toEqual([`/counts/${key}`]);
    }
    expect(pointers(edit(buildReport(), ["zz"], 1))).toEqual(["/zz"]);
    expect(pointers(edit(buildReport(), ["counts", "zz"], 1))).toEqual(["/counts/zz"]);
    expect(pointers(edit(buildReport(), ["protocol"], "0.2.0"))).toEqual(["/protocol"]);
  });

  it("`only` is a layer name or null", () => {
    expect(pointers({ ...buildReport(), only: "tests" })).toEqual([]);
    expect(pointers(edit(buildReport(), ["only"], 3))).toEqual(["/only"]);
  });

  it("takes the optional fields the runner writes, and checks their types", () => {
    const full: GateReport = {
      ...buildReport(),
      package: "pkg",
      base: "origin/main",
      keep_going: true,
      exit_code: 0,
      problems: [{ path: "/x", message: "m" }],
    };
    expect(pointers(full)).toEqual([]);
    expect(pointers({ ...buildReport(), base: null })).toEqual([]);
    const bad: [string[], unknown, string][] = [
      [["package"], "", "/package"],
      [["base"], 3, "/base"],
      [["keep_going"], "yes", "/keep_going"],
      [["passed"], "yes", "/passed"],
      [["exit_code"], 5, "/exit_code"],
      [["exit_code"], 1.5, "/exit_code"],
      [["problems"], [{ path: "/x" }], "/problems/0/message"],
      [["problems"], [{ path: "/x", message: "m", zz: 1 }], "/problems/0/zz"],
    ];
    for (const [path, value, pointer] of bad) {
      expect(pointers(edit(full, path, value)), path.join(".")).toContain(pointer);
    }
  });

  it("a layer takes artifacts as a list of paths and duration_ms as a count", () => {
    const layer = (extra: object) => ({ ...buildLayer("tests", 2), ...extra });
    const report = (extra: object): GateReport => {
      const base = buildReport();
      return {
        ...base,
        layers: base.layers.map((entry) => (entry.id === "tests" ? layer(extra) : entry)),
      };
    };
    expect(pointers(report({ artifacts: [".web-tops/out/lcov.info"], duration_ms: 0 }))).toEqual(
      [],
    );
    expect(pointers(report({ artifacts: { lcov: "x" } }))).toEqual(["/layers/1/artifacts"]);
    expect(pointers(report({ artifacts: [""] }))).toEqual(["/layers/1/artifacts/0"]);
    expect(pointers(report({ duration_ms: -1 }))).toEqual(["/layers/1/duration_ms"]);
    expect(pointers(report({ duration_ms: 1.5 }))).toEqual(["/layers/1/duration_ms"]);
  });
});

describe("a finding has the one shape: tool, rule, law, verdict, message, file, line and fingerprint", () => {
  const FULL = {
    tool: "eslint",
    rule: "r",
    law: null,
    verdict: "fail",
    message: "m",
    file: null,
    line: null,
    fingerprint: "fp1:0123456789abcdef",
  };
  /** The tests layer carries no per-rule counts, so a finding with a place needs no matching metrics. */
  const withFinding = (finding: unknown): unknown =>
    edit(buildReport({ tests: "fail" }), ["layers", "1", "findings"], [finding]);
  const AT = "/layers/1/findings/0";

  it("accepts the full finding and one with a place", () => {
    expect(pointers(withFinding(FULL))).toEqual([]);
    expect(
      pointers(withFinding({ ...FULL, rule: "W-01", file: "src/a.ts", line: 3, law: "W-01" })),
    ).toEqual([]);
  });

  it.each(["tool", "rule", "law", "message", "verdict", "file", "line", "fingerprint"])(
    "requires %s",
    (key) => {
      expect(pointers(withFinding(edit(FULL, [key])))).toEqual([`${AT}/${key}`]);
    },
  );

  it("refuses path (the place is file and line), a line below 1 and a verdict outside section 3.3", () => {
    expect(pointers(withFinding({ ...FULL, path: "a.ts" }))).toEqual([`${AT}/path`]);
    expect(pointers(withFinding({ ...FULL, file: "a.ts", line: 0 }))).toEqual([`${AT}/line`]);
    expect(pointers(withFinding({ ...FULL, file: "" }))).toEqual([`${AT}/file`]);
    expect(pointers(withFinding({ ...FULL, verdict: "Maybe" }))).toEqual([`${AT}/verdict`]);
  });

  it.each(VERDICTS)("takes %s as a finding verdict", (verdict) => {
    expect(pointers(withFinding({ ...FULL, verdict }))).toEqual([]);
  });

  it("a skip finding records an unmapped or switched-off step, and the layer stays pass", () => {
    const skipped = {
      ...FULL,
      tool: "webtops",
      rule: "step:stylelint",
      verdict: "skip",
      message: "ts-library: no CSS",
    };
    const report = edit(buildReport(), ["layers", "0", "findings"], [skipped]);
    expect(pointers(report)).toEqual([]);
    expect(validateReport(report)).toMatchObject({ ok: true, value: { passed: true } });
    expect(pointers(edit(report, ["layers", "0", "findings", "0", "message"]))).toEqual([
      "/layers/0/findings/0/message",
    ]);
  });

  it("an acknowledged soft rule is a pass that carries source and reason", () => {
    const ack = {
      ...FULL,
      rule: "W-12",
      verdict: "pass",
      ack: { source: "ledger", reason: "bounded" },
    };
    expect(pointers(withFinding(ack))).toEqual([]);
    expect(pointers(withFinding({ ...ack, ack: { source: "memo", reason: "x" } }))).toEqual([
      `${AT}/ack/source`,
    ]);
    expect(pointers(withFinding({ ...ack, ack: { source: "comment" } }))).toEqual([
      `${AT}/ack/reason`,
    ]);
  });
});

describe("what a schema cannot say: counts, enforcement and the verdict", () => {
  it("the not_evaluated count equals the not-evaluated layers", () => {
    expect(
      pointers(edit(buildReport({ crap: "not-evaluated" }), ["counts", "not_evaluated"], 0)),
    ).toEqual(["/counts/not_evaluated"]);
    expect(pointers(edit(buildReport(), ["counts", "not_evaluated"], 1))).toEqual([
      "/counts/not_evaluated",
    ]);
  });

  it("the failed count is every verdict that ends the run, a required not-evaluated included", () => {
    const report = buildReport({
      tests: "fail",
      crap: "ack-missing",
      mutation: "not-run",
      laws: "not-evaluated",
    });
    expect(report.counts).toEqual({
      in_range: 7,
      ran: 6,
      failed: 4,
      not_evaluated: 1,
      required_not_evaluated: 1,
    });
    expect(pointers(report)).toEqual([]);
    expect(pointers(edit(report, ["counts", "failed"], 5))).toEqual(["/counts/failed"]);
    expect(pointers(edit(report, ["counts", "failed"], 3))).toEqual(["/counts/failed"]);
  });

  it("more layers run than are in range is refused", () => {
    expect(pointers(edit(buildReport(), ["counts", "ran"], 8))).toContain("/counts/ran");
  });

  it("skip layers are not in range, and a pass needs every in-range layer to have run", () => {
    const report = buildReport({ crap: "skip", mutation: "skip" });
    expect(report.counts).toMatchObject({ in_range: 5, ran: 5 });
    expect(report.passed).toBe(true);
    expect(pointers(report)).toEqual([]);
  });

  it("a run with no layer in range is not a pass, and the report says so", () => {
    const allSkipped = buildReport({
      hygiene: "skip",
      tests: "skip",
      coverage: "skip",
      crap: "skip",
      mutation: "skip",
      "build-output": "skip",
      laws: "skip",
    });
    expect(allSkipped.counts).toEqual({
      in_range: 0,
      ran: 0,
      failed: 0,
      not_evaluated: 0,
      required_not_evaluated: 0,
    });
    expect(allSkipped.passed).toBe(false);
    expect(pointers(allSkipped)).toEqual([]);
    const claimed = validateReport(edit(allSkipped, ["passed"], true));
    expect(claimed).toEqual({
      ok: false,
      problems: [{ pointer: "/passed", message: containing("no layer was in range") }],
    });
    expect(pointers(edit(allSkipped, ["passed"]))).toEqual([]);
    expect(pointers(buildReport({ tests: "skip" }))).toEqual([]);
  });

  it("a run that passed claims passed true, and any failure claims passed false", () => {
    expect(buildReport().passed).toBe(true);
    expect(pointers(edit(buildReport(), ["passed"], false))).toEqual(["/passed"]);
    for (const verdict of ["fail", "ack-missing", "not-run", "not-evaluated"] as const) {
      const report = buildReport({ tests: verdict });
      expect(report.passed, verdict).toBe(false);
      expect(pointers(edit(report, ["passed"], true)), verdict).toEqual(["/passed"]);
    }
  });

  it("fewer layers ran than are in range cannot pass", () => {
    const report = edit(buildReport(), ["counts", "ran"], 6);
    expect(pointers(report)).toEqual(["/passed"]);
  });

  it("`passed` is optional", () => {
    expect(pointers(edit(buildReport({ tests: "fail" }), ["passed"]))).toEqual([]);
  });

  it("enforced is false exactly under advisory, and an advisory run keeps its failing verdicts", () => {
    const advisory = buildReport({ tests: "fail" }, { enforce: "advisory" });
    expect(advisory.enforced).toBe(false);
    expect(pointers(advisory)).toEqual([]);
    expect(pointers({ ...advisory, passed: true })).toEqual([]);
    expect(pointers(edit(advisory, ["enforced"], true))).toEqual(["/enforced"]);
    expect(pointers(edit(buildReport(), ["enforced"], false))).toEqual(["/enforced"]);
  });

  it("rejects what is not an object", () => {
    for (const value of [null, "x", 3, []]) expect(pointers(value), String(value)).toEqual([""]);
    expect(get(validateReport(null), "ok")).toBe(false);
  });
});

const WORKSPACE_FIXTURE = resolve(
  import.meta.dirname,
  "../../fixtures/report/workspace-root-pass.json",
);

function workspace(): GateReport {
  return parseReport(readFileSync(WORKSPACE_FIXTURE, "utf8"));
}

function problemsOf(report: unknown): readonly { pointer: string; message: string }[] {
  const result = validateReport(report);
  return result.ok ? [] : result.problems;
}

const RANKED_VERDICTS: readonly Verdict[] = [
  "fail",
  "refuse",
  "ack-missing",
  "not-run",
  "not-evaluated",
  "vacuous",
  "pass",
  "skip",
];

const NEEDS_REASON: ReadonlySet<Verdict> = new Set<Verdict>(["skip", "not-run"]);

const WORKSPACE_PASSED =
  "workspace passed is true only when problems is empty, every member passed, and no aggregate layer ends the run";
const AGGREGATE_REQUIRED = "aggregate required must be true when any member layer requires it";

function recounted(report: GateReport): GateReport {
  const among = (list: readonly Verdict[]): number =>
    report.layers.filter((layer) => list.includes(layer.verdict)).length;
  const counts: GateReport["counts"] = {
    in_range: report.layers.length - among(["skip"]),
    ran: report.layers.length - among(["skip", "not-run"]),
    failed: report.layers.filter((layer) => endsRun(layer.verdict, layer.required)).length,
    not_evaluated: among(["not-evaluated"]),
    required_not_evaluated: report.layers.filter(
      (layer) => layer.verdict === "not-evaluated" && layer.required,
    ).length,
  };
  return { ...report, counts };
}

function membersOf(report: GateReport): readonly MemberSummary[] {
  return report.members ?? [];
}

function withDefault<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

function exitFor(passed: boolean): 0 | 1 {
  return passed ? 0 : 1;
}

function memberWithVerdict(layer: MemberLayer, verdict: Verdict): MemberLayer {
  const next = { ...layer, verdict };
  return NEEDS_REASON.has(verdict) ? { ...next, reason: `${verdict} in the test` } : next;
}

function aggregateWithVerdict(layer: LayerReport, verdict: Verdict): LayerReport {
  const next = { ...layer, verdict };
  return NEEDS_REASON.has(verdict) ? { ...next, reason: `${verdict} in the test` } : next;
}

function rewriteMember(
  member: MemberSummary,
  index: number,
  first: Verdict,
  second: Verdict,
): MemberSummary {
  return {
    ...member,
    layers: member.layers.map((layer) =>
      layer.id === "tests" ? memberWithVerdict(layer, index === 0 ? first : second) : layer,
    ),
  };
}

function rewriteAggregate(layer: LayerReport, aggregate: Verdict): LayerReport {
  return layer.id === "tests" ? aggregateWithVerdict(layer, aggregate) : layer;
}

function withTests(
  first: Verdict,
  second: Verdict,
  aggregate: Verdict,
  overrides: { readonly memberPassed?: boolean; readonly passed?: boolean } = {},
): GateReport {
  const base = workspace();
  const clean = !endsRun(aggregate, true);
  const memberPassed = withDefault(overrides.memberPassed, clean);
  const passed = withDefault(overrides.passed, clean);
  const members = membersOf(base).map((member, index) => ({
    ...rewriteMember(member, index, first, second),
    passed: memberPassed,
  }));
  const layers = base.layers.map((layer) => rewriteAggregate(layer, aggregate));
  return recounted({ ...base, members, layers, passed, exit_code: exitFor(passed) });
}

describe("G2a-2 workspace-root report consistency", () => {
  it("accepts the clean workspace-root fixture and leaves other classes alone", () => {
    expect(problemsOf(workspace())).toEqual([]);
    expect(problemsOf(buildReport())).toEqual([]);
  });

  it("lets the schema refuse a workspace-root report with missing or empty members", () => {
    expect(pointers(edit(workspace(), ["members"]))).toEqual(["/members"]);
    expect(pointers(edit(workspace(), ["members"], []))).toEqual(["/members"]);
    expect(pointers(edit(workspace(), ["layers", "3", "verdict"], "skip"))).toEqual([
      "/layers/3/reason",
    ]);
  });

  it("refuses duplicate member roots and packages at the second member", () => {
    expect(problemsOf(edit(workspace(), ["members", "1", "root"], "packages/core"))).toEqual([
      { pointer: "/members/1/root", message: 'duplicate member root "packages/core"' },
    ]);
    expect(problemsOf(edit(workspace(), ["members", "1", "package"], "core"))).toEqual([
      { pointer: "/members/1/package", message: 'duplicate member package "core"' },
    ]);
  });

  it("refuses member roots and report paths that are not POSIX relative paths inside the root", () => {
    for (const bad of [
      "/packages/core",
      "../core",
      "..",
      "packages/../core",
      "packages/core/..",
      "packages\\core",
    ]) {
      expect(problemsOf(edit(workspace(), ["members", "0", "root"], bad)), bad).toEqual([
        {
          pointer: "/members/0/root",
          message: "root must be a POSIX relative path inside the workspace root",
        },
      ]);
    }
    for (const bad of [
      "/report.json",
      "../report.json",
      "packages/../report.json",
      "packages/core/..",
      "packages\\core\\report.json",
    ]) {
      expect(problemsOf(edit(workspace(), ["members", "1", "report_path"], bad)), bad).toEqual([
        {
          pointer: "/members/1/report_path",
          message: "report_path must be a POSIX relative path inside the workspace root",
        },
      ]);
    }
  });

  it("accepts relative paths that only resemble a parent segment", () => {
    const dotted = edit(
      edit(workspace(), ["members", "0", "root"], "a..b"),
      ["members", "0", "report_path"],
      "a/..hidden/report.json",
    );
    expect(problemsOf(dotted)).toEqual([]);
    expect(
      problemsOf(
        edit(workspace(), ["members", "1", "report_path"], "packages/core.../report.json"),
      ),
    ).toEqual([]);
  });

  it("requires the aggregate layers to be the seven built-in layers in order", () => {
    const base = workspace();
    const swapped = edit(
      edit(base, ["layers", "0"], base.layers[1]),
      ["layers", "1"],
      base.layers[0],
    );
    expect(problemsOf(swapped)).toEqual([
      {
        pointer: "/layers",
        message: "aggregate layers must be the seven built-in layers in order",
      },
    ]);
    const extra = {
      ...base,
      layers: [...base.layers, { ...buildLayer("bundle-check", 2), required: false }],
    };
    expect(problemsOf(extra)).toEqual([
      {
        pointer: "/layers",
        message: "aggregate layers must be the seven built-in layers in order",
      },
    ]);
  });

  it.each(VERDICTS)("accepts %s on member and aggregate layers", (verdict) => {
    expect(problemsOf(withTests(verdict, verdict, verdict))).toEqual([]);
  });

  it("takes the worst member verdict in rank order across every pair", () => {
    for (const [high, worst] of RANKED_VERDICTS.entries()) {
      for (const [low, least] of RANKED_VERDICTS.entries()) {
        if (low <= high) continue;
        expect(problemsOf(withTests(least, worst, worst)), `${least} vs ${worst}`).toEqual([]);
      }
    }
  });

  it("refuses an aggregate verdict that is not the worst member verdict", () => {
    expect(problemsOf(withTests("fail", "pass", "refuse"))).toEqual([
      {
        pointer: "/layers/1/verdict",
        message: "aggregate verdict must be the worst member verdict (fail)",
      },
    ]);
  });

  it("requires an aggregate layer when any member requires it, and not otherwise", () => {
    const base = workspace();
    const oneRequired = edit(base, ["members", "0", "layers", "1", "required"], false);
    expect(problemsOf(oneRequired)).toEqual([]);
    expect(problemsOf(edit(oneRequired, ["layers", "1", "required"], false))).toEqual([
      { pointer: "/layers/1/required", message: AGGREGATE_REQUIRED },
    ]);

    const noneRequired = edit(
      edit(base, ["members", "0", "layers", "5", "required"], false),
      ["members", "1", "layers", "5", "required"],
      false,
    );
    expect(problemsOf(noneRequired)).toEqual([
      { pointer: "/layers/5/required", message: AGGREGATE_REQUIRED },
    ]);
    expect(problemsOf(edit(noneRequired, ["layers", "5", "required"], false))).toEqual([]);
  });

  it("treats an aggregate layer no member carries as having no worst verdict", () => {
    const base = workspace();
    const withoutBuild = {
      ...base,
      members: (base.members ?? []).map((member): MemberSummary => ({
        ...member,
        layers: member.layers.filter((layer) => layer.id !== "build-output"),
      })),
    };
    expect(problemsOf(withoutBuild)).toEqual([
      { pointer: "/layers/5/required", message: AGGREGATE_REQUIRED },
    ]);
    expect(problemsOf(edit(withoutBuild, ["layers", "5", "required"], false))).toEqual([]);
  });

  it("refuses passed true when a problem is listed, a member failed, or an aggregate layer ended", () => {
    const withProblem = edit(workspace(), ["problems"], [{ path: "/x", message: "m" }]);
    expect(problemsOf(withProblem)).toEqual([{ pointer: "/passed", message: WORKSPACE_PASSED }]);

    const memberFailed = edit(workspace(), ["members", "0", "passed"], false);
    expect(problemsOf(memberFailed)).toEqual([{ pointer: "/passed", message: WORKSPACE_PASSED }]);

    const layerEnded = withTests("refuse", "refuse", "refuse", {
      memberPassed: true,
      passed: true,
    });
    expect(problemsOf(layerEnded)).toEqual([{ pointer: "/passed", message: WORKSPACE_PASSED }]);
  });

  it("accepts passed false with exit_code 1 when the workspace is not clean", () => {
    const withProblem = edit(
      edit(workspace(), ["problems"], [{ path: "/x", message: "m" }]),
      ["exit_code"],
      1,
    );
    expect(problemsOf(edit(withProblem, ["passed"], false))).toEqual([]);

    const memberFailed = edit(
      edit(workspace(), ["members", "0", "passed"], false),
      ["exit_code"],
      1,
    );
    expect(problemsOf(edit(memberFailed, ["passed"], false))).toEqual([]);

    expect(problemsOf(withTests("refuse", "refuse", "refuse", { memberPassed: true }))).toEqual([]);
  });

  it("refuses passed false or a wrong exit code when the workspace is clean", () => {
    expect(problemsOf(edit(workspace(), ["passed"], false))).toEqual([
      { pointer: "/passed", message: WORKSPACE_PASSED },
      { pointer: "/exit_code", message: "exit_code must be 1" },
    ]);
    expect(problemsOf(edit(edit(workspace(), ["passed"], false), ["exit_code"], 1))).toEqual([
      { pointer: "/passed", message: WORKSPACE_PASSED },
    ]);
    expect(problemsOf(edit(workspace(), ["exit_code"], 1))).toEqual([
      { pointer: "/exit_code", message: "exit_code must be 0" },
    ]);
  });

  it("allows problems, passed and exit_code to be omitted, falling back to clean for the exit code", () => {
    expect(problemsOf(edit(workspace(), ["problems"]))).toEqual([]);
    expect(problemsOf(edit(workspace(), ["passed"]))).toEqual([]);
    expect(problemsOf(edit(workspace(), ["exit_code"]))).toEqual([]);

    const failing = edit(workspace(), ["members", "0", "passed"], false);
    const omittedPassed = edit(failing, ["passed"]);
    expect(problemsOf(edit(omittedPassed, ["exit_code"], 1))).toEqual([]);
    expect(problemsOf(omittedPassed)).toEqual([
      { pointer: "/exit_code", message: "exit_code must be 1" },
    ]);
    expect(problemsOf(edit(failing, ["exit_code"]))).toEqual([
      { pointer: "/passed", message: WORKSPACE_PASSED },
    ]);
  });

  it("expects exit_code 0 under advisory even when the workspace failed", () => {
    const advisory = edit(
      edit(edit(workspace(), ["members", "0", "passed"], false), ["enforce"], "advisory"),
      ["enforced"],
      false,
    );
    const failing = edit(advisory, ["passed"], false);
    expect(problemsOf(failing)).toEqual([]);
    expect(problemsOf(edit(failing, ["exit_code"], 1))).toEqual([
      { pointer: "/exit_code", message: "exit_code must be 0" },
    ]);
  });
});

function skippedReport(): GateReport {
  const base = buildReport();
  return {
    ...base,
    skipped: true,
    skip_reason: "no files changed since origin/main",
    layers: base.layers.map((layer) => buildLayer(layer.id, layer.gate, "skip")),
    counts: { in_range: 0, ran: 0, failed: 0, not_evaluated: 0, required_not_evaluated: 0 },
    passed: true,
    exit_code: 0,
  };
}

function workspaceWithSkipped(): GateReport {
  const base = workspace();
  const members = membersOf(base).map((member, index) =>
    index === 0
      ? {
          ...member,
          skipped: true,
          skip_reason: "no files changed since origin/main",
          passed: true,
          exit_code: 0 as const,
          counts: {
            in_range: 0,
            ran: 0,
            failed: 0,
            not_evaluated: 0,
            required_not_evaluated: 0,
          },
          layers: member.layers.map((layer) => ({
            ...layer,
            verdict: "skip" as const,
            reason: "no files changed since origin/main",
          })),
        }
      : member,
  );
  return recounted({ ...base, members });
}

describe("G2a report 2.7.0 skipped members", () => {
  it("accepts a skipped member report and a skipped member summary with truthful fields", () => {
    expect(problemsOf(skippedReport())).toEqual([]);
    expect(problemsOf(workspaceWithSkipped())).toEqual([]);
    expect(workspaceWithSkipped().members?.[0]).toMatchObject({
      skipped: true,
      skip_reason: "no files changed since origin/main",
      passed: true,
      exit_code: 0,
      counts: { in_range: 0, ran: 0, failed: 0, not_evaluated: 0, required_not_evaluated: 0 },
    });
  });

  it("requires skip_reason with skipped true and refuses skip_reason without skipped true", () => {
    expect(pointers(edit(skippedReport(), ["skip_reason"]))).toEqual(["/skip_reason"]);
    expect(pointers(edit(buildReport(), ["skip_reason"], "why"))).toEqual(["/skip_reason"]);
    expect(pointers(edit(workspaceWithSkipped(), ["members", "0", "skip_reason"]))).toEqual([
      "/members/0/skip_reason",
    ]);
    expect(pointers(edit(workspaceWithSkipped(), ["members", "0", "skipped"], false))).toEqual([
      "/members/0/skip_reason",
    ]);
  });

  it("keeps passed true, exit_code 0, zero counts and every layer skip only for a skipped member", () => {
    expect(pointers(edit(skippedReport(), ["passed"], false))).toEqual(["/passed"]);
    expect(pointers(edit(skippedReport(), ["exit_code"], 1))).toEqual(["/exit_code"]);
    expect(pointers(edit(skippedReport(), ["counts", "ran"], 1))).toEqual([
      "/counts",
      "/counts/ran",
    ]);
    expect(pointers(edit(skippedReport(), ["layers", "0", "verdict"], "pass"))).toEqual([
      "/layers",
    ]);
    expect(pointers(edit(workspaceWithSkipped(), ["members", "0", "passed"], false))).toEqual([
      "/members/0/passed",
      "/passed",
    ]);
    expect(pointers(edit(workspaceWithSkipped(), ["members", "0", "exit_code"], 1))).toEqual([
      "/members/0/exit_code",
    ]);
    expect(
      pointers(edit(workspaceWithSkipped(), ["members", "0", "counts", "in_range"], 1)),
    ).toEqual(["/members/0/counts"]);
    expect(
      pointers(edit(workspaceWithSkipped(), ["members", "0", "layers", "0", "verdict"], "pass")),
    ).toEqual(["/members/0/layers"]);
  });

  it("refuses a skipped workspace-root aggregate", () => {
    const marked = { ...workspaceWithSkipped(), skipped: true, skip_reason: "unchanged" };
    expect(pointers(marked)).toContain("/skipped");
  });

  it("names why a skipped member or report is invalid", () => {
    expect(problemsOf(edit(skippedReport(), ["skip_reason"]))).toContainEqual({
      pointer: "/skip_reason",
      message: "skip_reason and skipped true must be given together",
    });
    expect(problemsOf(edit(skippedReport(), ["passed"], false))).toContainEqual({
      pointer: "/passed",
      message: "a skipped member or report has passed true",
    });
    expect(problemsOf(edit(skippedReport(), ["exit_code"], 1))).toContainEqual({
      pointer: "/exit_code",
      message: "a skipped member or report has exit_code 0",
    });
    expect(problemsOf(edit(skippedReport(), ["counts", "ran"], 1))).toContainEqual({
      pointer: "/counts",
      message: "a skipped member or report has zero counts",
    });
    expect(problemsOf(edit(skippedReport(), ["layers", "0", "verdict"], "pass"))).toContainEqual({
      pointer: "/layers",
      message: "a skipped member or report has every layer skip",
    });
    const marked = { ...workspaceWithSkipped(), skipped: true, skip_reason: "unchanged" };
    expect(problemsOf(marked)).toContainEqual({
      pointer: "/skipped",
      message: "a workspace-root report is not a skipped member",
    });
  });

  it("rejects a skipped member entry that carries a failed layer", () => {
    const broken = edit(workspaceWithSkipped(), ["members", "0", "layers", "0", "verdict"], "fail");
    const found = problemsOf(broken).map((problem) => problem.pointer);
    expect(found).toContain("/members/0/layers");
  });
});
