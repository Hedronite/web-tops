import type { ErrorObject } from "ajv";
import { ajv, toProblems } from "./ajv.ts";
import schema from "../../schema/gate-report.schema.json" with { type: "json" };
import type { ClassName } from "./profiles.ts";
import type { Enforce, Problem, Tier, Validated } from "./types.ts";

/** The seven built-in layers every report lists (WEB_TOPS.md section 6.6). A report may add custom ids. */
export const LAYER_IDS = [
  "hygiene",
  "tests",
  "coverage",
  "crap",
  "mutation",
  "build-output",
  "laws",
] as const;

/** The verdicts of section 3.3, in the order of `schema/core.schema.json` (a test holds them equal). */
export const VERDICTS = [
  "pass",
  "fail",
  "refuse",
  "ack-missing",
  "skip",
  "not-run",
  "not-evaluated",
  "vacuous",
] as const;

/** The report format's own version (WEB_TOPS.md section 6.6): it changes only when the report's shape does. */
export const REPORT_VERSION = "2.7.0";

export type BuiltInLayerId = (typeof LAYER_IDS)[number];

/** Per function `{file, name, line, complexity, coverage, crap}`, for the CRAP layer. */
export interface CrapMetric {
  readonly file: string;
  readonly name: string;
  readonly line: number;
  readonly complexity: number;
  readonly coverage: number;
  readonly crap: number;
}

/** Per file `{file, lines_found, lines_hit}`, for the coverage layer. */
export interface CoverageMetric {
  readonly file: string;
  readonly lines_found: number;
  readonly lines_hit: number;
}

/** Per rule per file `{rule, file, count}`, for the layers that report findings. */
export interface FindingMetric {
  readonly rule: string;
  readonly file: string;
  readonly count: number;
}

/** Per page `{route, bytes}`, for build output. */
export interface PageMetric {
  readonly route: string;
  readonly bytes: number;
}

/** A count for each status Stryker gave a mutant, for the mutation layer (section 6.4). */
export interface MutationMetric {
  readonly killed: number;
  readonly timeout: number;
  readonly survived: number;
  readonly no_coverage: number;
  readonly runtime_error: number;
  readonly compile_error: number;
  readonly ignored: number;
}

/** Stryker's own elapsed time and the budget it ran under, in milliseconds (section 6.4). */
export interface StrykerTime {
  readonly stryker_ms: number;
  readonly budget_ms: number;
}

/** One shard as the join lists it: its time, or vacuous for one that had nothing to run. */
export type ShardTime = { readonly shard: number } & (StrykerTime | { readonly vacuous: true });

/** What the mutation layer's entry says of time: its own run, or at a join each shard's. */
export interface LayerTimes {
  readonly stryker_ms?: number;
  readonly budget_ms?: number;
  readonly shard_times?: readonly ShardTime[];
}

/** What `webtops baseline` projects from (section 6.6): an empty object until a layer has metrics. */
export interface Metrics {
  readonly crap?: readonly CrapMetric[];
  readonly coverage?: readonly CoverageMetric[];
  readonly findings?: readonly FindingMetric[];
  readonly pages?: readonly PageMetric[];
  readonly mutation?: MutationMetric;
}

/** One pair the trace measured (WEB_TOPS.md section 7): a foreground painted on a background. */
export interface ReportPair {
  readonly theme: string;
  readonly route: string;
  readonly selector: string;
  readonly kind: "text" | "ui" | "ring";
  readonly foreground: string;
  readonly background: string;
  readonly large: boolean;
  /** The token the sentinel trace gave the foreground; the render mode has none. */
  readonly token?: string;
  /** The token behind a single-layer background, when the trace found one there. */
  readonly backgroundToken?: string;
}
/** A colour no trace could attribute: a gradient, an image, `color-mix()`, a blend mode. */
export interface ReportMiss {
  readonly theme: string;
  readonly route: string;
  readonly selector: string;
  readonly reason: string;
}
/** The token-pair trace as W-42 read it, so the JSON report and the HTML page count the same pairs. */
export interface ContrastBlock {
  readonly mode: "sentinel" | "render";
  readonly pairs: readonly ReportPair[];
  readonly unattributed: readonly ReportMiss[];
}
/** The package and the root the run judged. */
export interface Subject {
  readonly package: string;
  /** The project's directory, relative to the git top level; `.` at the top level itself. */
  readonly root: string;
}

/** What the run ran on; a value that could not be read is null (section 6.6). */
export interface RunBlock {
  readonly sha: string | null;
  readonly bun: string | null;
  readonly node: string | null;
  /** The version of every tool that ran, read from its package in `node_modules`, by package name. */
  readonly tools: Readonly<Record<string, string>>;
  /** The shuffle seed the tests layer passed. */
  readonly seed: number | null;
}
export type Verdict = (typeof VERDICTS)[number];

/** The closed set of tools a finding may name (WEB_TOPS.md section 6.6); `webtops` is the gate's own checks. */
export const TOOLS = [
  "astro",
  "attw",
  "audit",
  "biome",
  "bun",
  "dependency-cruiser",
  "eslint",
  "knip",
  "prettier",
  "publint",
  "secretlint",
  "stryker",
  "stylelint",
  "tsc",
  "vitest",
  "webtops",
] as const;

export type Tool = (typeof TOOLS)[number];

interface Failure {
  /** The verdict ends the run non-zero. */
  readonly ends_run: boolean;
  /** ...and does so only on an item that is `required`. */
  readonly only_when_required: boolean;
}

/** The failure table of section 3.3 (`$defs.failure` in `schema/core.schema.json`, held equal by a test). */
export const FAILURE: Readonly<Record<Verdict, Failure>> = {
  pass: { ends_run: false, only_when_required: false },
  fail: { ends_run: true, only_when_required: false },
  refuse: { ends_run: true, only_when_required: false },
  "ack-missing": { ends_run: true, only_when_required: false },
  skip: { ends_run: false, only_when_required: false },
  "not-run": { ends_run: true, only_when_required: false },
  "not-evaluated": { ends_run: true, only_when_required: true },
  vacuous: { ends_run: false, only_when_required: false },
};

/** Whether a verdict on an item ends the run (WEB_TOPS.md section 3.3). */
export function endsRun(verdict: Verdict, required: boolean): boolean {
  const row = FAILURE[verdict];
  return row.ends_run && (required || !row.only_when_required);
}

/** The six fields that key a mutation survivor (WEB_TOPS.md section 6.4); only a finding of the mutation layer has one. */
export interface Survivor {
  readonly file: string;
  readonly function: string;
  readonly mutator: string;
  readonly original: string;
  readonly replacement: string;
  readonly occurrence: number;
}

export interface Finding {
  /** The tool that said it, from the closed set of section 6.6. */
  readonly tool: Tool;
  /** The tool's rule id, or a kit id for one of the gate's own checks. */
  readonly rule: string;
  /** The law the finding maps to, or null when no reader maps it. */
  readonly law: string | null;
  /** A `skip` finding records a step the class does not map, or one switched off; its reason is the message. */
  readonly verdict: Verdict;
  readonly message: string;
  /** Null when the finding has no place. */
  readonly file: string | null;
  readonly line: number | null;
  /** `fp1:` and 16 hex characters: the finding's key, which survives edits elsewhere in the file (section 6.6). */
  readonly fingerprint: string;
  /** On a law finding: whether the class profile requires the law (section 3.3). */
  readonly required?: boolean;
  /** Present on an acknowledged soft-rule finding, whose verdict is `pass` (section 3.3). */
  readonly ack?: { readonly source: "comment" | "ledger"; readonly reason: string };
  /** On a mutation survivor: the key a ledger entry matches it by. */
  readonly survivor?: Survivor;
}

export interface LayerReport extends LayerTimes {
  /** A built-in layer id or a custom layer id. */
  readonly id: string;
  /** The gate number of section 3.1; `laws` runs last, at the tier of the layers it reads. */
  readonly gate: 1 | 2 | 3 | 4 | 5 | 6 | "laws";
  readonly tier: Tier;
  /** Whether the class profile requires the layer; only a required `not-evaluated` ends the run (section 3.3). */
  readonly required: boolean;
  readonly verdict: Verdict;
  /** Required on `skip` and `not-run`. */
  readonly reason?: string;
  readonly findings: readonly Finding[];
  /** Shaped for `webtops baseline`; empty until the layer has metrics (section 6.6). */
  readonly metrics: Metrics;
  readonly artifacts?: readonly string[];
  readonly duration_ms?: number;
  /** The shuffle seed the tests layer passed (WEB_TOPS.md section 6.6). */
  readonly seed?: number;
}

/** A law's own finding: tool `webtops`, rule `law/W-NN` (the laws layer writes one for every law its class maps). */
function lawRule(): RegExp {
  return /^law\/W-\d+$/u;
}

const isRequiredLaw = (finding: Finding): boolean =>
  lawRule().test(finding.rule) && finding.required === true;

/** The verdicts of a law a reader judged: it said pass, refuse or ack-missing, as against could not. */
function judgedVerdicts(): ReadonlySet<string> {
  return new Set(["pass", "refuse", "ack-missing"]);
}

const countOf = (findings: readonly Finding[], verdict: string): number =>
  findings.filter((finding) => finding.verdict === verdict).length;

/** "N of M laws judged" for the class (section 6.6), recounted from the laws layer's own findings. */
export interface LawsSummary {
  readonly class: ClassName;
  /** M: the laws the class requires. */
  readonly of: number;
  /** N: the required laws a reader judged (`pass`, `refuse` or `ack-missing`). */
  readonly judged: number;
  readonly refused: number;
  readonly not_evaluated: number;
}

/**
 * "N of M laws judged" for a class, read back from the laws layer's own findings: M is the required laws the class
 * maps, N those a reader judged. A required law no reader judged is `not-evaluated` and ends the run, so N below M is a
 * failing run, and any reader of the report can recount the numbers.
 */
export function summarizeLaws(findings: readonly Finding[], className: ClassName): LawsSummary {
  const required = findings.filter(isRequiredLaw);
  return {
    class: className,
    of: required.length,
    judged: required.filter((finding) => judgedVerdicts().has(finding.verdict)).length,
    refused: countOf(required, "refuse"),
    not_evaluated: countOf(required, "not-evaluated"),
  };
}

export interface MemberLayer {
  readonly id: string;
  readonly gate: LayerReport["gate"];
  readonly tier: Tier;
  readonly verdict: Verdict;
  readonly required: boolean;
  readonly reason?: string;
}

export interface MemberSummary {
  readonly package: string;
  readonly root: string;
  readonly class: ClassName;
  readonly enforce: Enforce;
  readonly enforced: boolean;
  readonly passed: boolean;
  readonly exit_code: 0 | 1 | 2 | 3 | 4;
  readonly counts: GateReport["counts"];
  readonly layers: readonly MemberLayer[];
  readonly report_path: string;
  /** True when `--changed` skipped this member as unchanged. */
  readonly skipped?: boolean;
  readonly skip_reason?: string;
}

export interface GateReport {
  readonly report_version: string;
  readonly protocol: string;
  readonly class: ClassName;
  readonly enforce: Enforce;
  /** False only under `advisory`: verdicts are kept, but nothing fails. */
  readonly enforced: boolean;
  readonly max_tier: Tier;
  /** The `--only` layer, or null. */
  readonly only: string | null;
  readonly subject: Subject;
  readonly run: RunBlock;
  readonly counts: {
    /** Layers enabled, mapped by the class, within `--max-tier` and `--only` (section 3.3). */
    readonly in_range: number;
    readonly ran: number;
    /** Every layer whose verdict ends the run (section 3.3); a required `not-evaluated` is in it and in `not_evaluated`. */
    readonly failed: number;
    readonly not_evaluated: number;
    /** The `not-evaluated` layers the class profile requires: the ones that end the run. */
    readonly required_not_evaluated: number;
  };
  readonly layers: readonly LayerReport[];
  /** On a workspace-root aggregate: the compact summary of every member report. */
  readonly members?: readonly MemberSummary[];
  /** Present when the laws layer ran: the number of required laws judged, of those the class requires. */
  readonly laws?: LawsSummary;
  // Optional fields the runner writes beside the required set.
  readonly package?: string;
  readonly base?: string | null;
  readonly keep_going?: boolean;
  readonly passed?: boolean;
  /** Whether the CRAP layer judged every function or only the ones the diff changed (section 6.6). */
  readonly crap_scope?: "all" | "diff";
  readonly exit_code?: 0 | 1 | 2 | 3 | 4;
  readonly problems?: readonly { readonly path: string; readonly message: string }[];
  /** True only on a skipped unchanged member's own report; a workspace-root aggregate never carries it. */
  readonly skipped?: boolean;
  readonly skip_reason?: string;
  /** The pair trace W-42 read, when the render rig left one: the HTML report counts the same pairs. */
  readonly contrast?: ContrastBlock;
}

const validate = ajv.compile<GateReport>(schema);

/** Names the built-in layer a failed `contains` stands for: the schema lists them in LAYER_IDS order. */
export function describe(
  error: ErrorObject,
  ids: readonly string[] = LAYER_IDS,
): string | undefined {
  const index = /\/allOf\/(\d+)\/contains/.exec(error.schemaPath)?.[1];
  const id = ids[Number(index)];
  return id === undefined ? undefined : `layer "${id}" is missing`;
}

function count(report: GateReport, verdicts: readonly Verdict[]): number {
  return report.layers.filter((layer) => verdicts.includes(layer.verdict)).length;
}

/** The layers whose verdict ends the run: a `not-evaluated` only when the layer is required. */
function endingCount(report: GateReport): number {
  return report.layers.filter((layer) => endsRun(layer.verdict, layer.required)).length;
}

function one(pointer: string, message: string): readonly Problem[] {
  return [{ pointer, message }];
}

/** The layers whose findings the report counts per rule per file in `metrics.findings`. */
export const COUNTED_LAYERS: ReadonlySet<string> = new Set(["hygiene", "laws"]);

function compareText(left: string, right: string): number {
  return Number(left > right) - Number(left < right);
}

function compareRows(left: FindingMetric, right: FindingMetric): number {
  return compareText(left.rule, right.rule) || compareText(left.file, right.file);
}

function bump(counts: Map<string, FindingMetric>, rule: string, file: string): void {
  const key = `${rule}\0${file}`;
  counts.set(key, { rule, file, count: (counts.get(key)?.count ?? 0) + 1 });
}

/** Counts per rule per file, from the findings alone, sorted by rule and then file. A finding with no file has no row. */
export function countsByRuleFile(findings: readonly Finding[]): FindingMetric[] {
  const counts = new Map<string, FindingMetric>();
  for (const finding of findings) {
    if (finding.file !== null) {
      bump(counts, finding.rule, finding.file);
    }
  }
  return [...counts.values()].sort(compareRows);
}

/** The layers that count findings carry exactly the counts their own findings give (section 6.6). */
function findingCounts(report: GateReport): readonly Problem[] {
  return report.layers.flatMap((layer, index) => {
    const held = JSON.stringify(countsByRuleFile(layer.findings));
    const said = JSON.stringify(layer.metrics.findings ?? []);
    return COUNTED_LAYERS.has(layer.id) && held !== said
      ? one(
          `/layers/${String(index)}/metrics/findings`,
          "counts per rule per file are not those of the layer's findings",
        )
      : [];
  });
}

function duplicateLayers(report: GateReport): readonly Problem[] {
  const ids = report.layers.map((layer) => layer.id);
  return [...new Set(ids)]
    .filter((id) => ids.indexOf(id) !== ids.lastIndexOf(id))
    .map((id) => ({ pointer: "/layers", message: `layer "${id}" appears more than once` }));
}

/** The verdicts that end the run, named in a message. */
const ending = (): string =>
  `${VERDICTS.filter((verdict) => endsRun(verdict, false)).join(", ")}, and a required not-evaluated`;

function notEvaluatedCount(report: GateReport): readonly Problem[] {
  const claimed = report.counts.not_evaluated;
  const held = count(report, ["not-evaluated"]);
  if (claimed === held) return [];
  return one(
    "/counts/not_evaluated",
    `counts ${String(claimed)} not-evaluated layers, the layers hold ${String(held)}`,
  );
}

function requiredNotEvaluatedCount(report: GateReport): readonly Problem[] {
  const claimed = report.counts.required_not_evaluated;
  const held = report.layers.filter(
    (layer) => layer.verdict === "not-evaluated" && layer.required,
  ).length;
  if (claimed === held) return [];
  return one(
    "/counts/required_not_evaluated",
    `counts ${String(claimed)} required not-evaluated layers, the layers hold ${String(held)}`,
  );
}

function failedCount(report: GateReport): readonly Problem[] {
  const claimed = report.counts.failed;
  const held = endingCount(report);
  if (claimed === held) return [];
  return one(
    "/counts/failed",
    `counts ${String(claimed)} failed layers (${ending()}), the layers hold ${String(held)}`,
  );
}

function ranCount(report: GateReport): readonly Problem[] {
  if (report.counts.ran <= report.counts.in_range) return [];
  return one("/counts/ran", "more layers ran than are in range");
}

function enforcedFlag(report: GateReport): readonly Problem[] {
  if (report.enforced === (report.enforce !== "advisory")) return [];
  return one("/enforced", "enforced is false exactly when enforce is advisory");
}

/** Every layer in range ran, none ended the run, and at least one was in range. */
function isClean(report: GateReport): boolean {
  const { counts } = report;
  return counts.in_range > 0 && endingCount(report) === 0 && counts.ran === counts.in_range;
}

function whyPassedIsWrong(report: GateReport, clean: boolean): string {
  if (clean) return "no layer failed and every layer in range ran, so the run passed";
  return report.counts.in_range === 0
    ? "no layer was in range, so the run did not pass: an empty run is not a pass"
    : "a layer failed or was not evaluated, or fewer layers ran than are in range, so the run did not pass";
}

function passedFlag(report: GateReport): readonly Problem[] {
  const clean = isClean(report);
  if (!report.enforced || report.passed === undefined || report.passed === clean) return [];
  return one("/passed", whyPassedIsWrong(report, clean));
}

/** The `laws` block says what the laws layer's findings hold: a count only the layer knows would not be a count. */
function lawsCounts(report: GateReport): readonly Problem[] {
  if (report.laws === undefined) return [];
  const held = summarizeLaws(lawsFindings(report), report.class);
  if (JSON.stringify(held) === JSON.stringify(report.laws)) return [];
  return one("/laws", "the laws counts are not those of the laws layer's findings");
}

const lawsFindings = (report: GateReport): readonly Finding[] =>
  report.layers.find((layer) => layer.id === "laws")?.findings ?? [];

const VERDICT_ORDER: readonly Verdict[] = [
  "fail",
  "refuse",
  "ack-missing",
  "not-run",
  "not-evaluated",
  "vacuous",
  "pass",
  "skip",
];

const RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\\]+$/u;

function mark(seen: Set<string>, value: string): boolean {
  const first = !seen.has(value);
  seen.add(value);
  return first;
}

function duplicateMemberProblems(
  members: readonly MemberSummary[],
  valueOf: (member: MemberSummary) => string,
  key: string,
  what: string,
): Problem[] {
  const seen = new Set<string>();
  return members.flatMap((member, index) =>
    mark(seen, valueOf(member))
      ? []
      : one(`/members/${String(index)}/${key}`, `duplicate member ${what} "${valueOf(member)}"`),
  );
}

function memberPathProblems(members: readonly MemberSummary[]): Problem[] {
  return members.flatMap((member, index) =>
    (
      [
        ["root", member.root],
        ["report_path", member.report_path],
      ] as const
    ).flatMap(([key, value]) =>
      RELATIVE_PATH.test(value)
        ? []
        : one(
            `/members/${String(index)}/${key}`,
            `${key} must be a POSIX relative path inside the workspace root`,
          ),
    ),
  );
}

function aggregateOrderProblems(layers: readonly LayerReport[]): readonly Problem[] {
  const ordered = layers.every((layer, index) => layer.id === LAYER_IDS[index]);
  return ordered
    ? []
    : one("/layers", "aggregate layers must be the seven built-in layers in order");
}

function entriesFor(members: readonly MemberSummary[], id: string): readonly MemberLayer[] {
  return members.flatMap((member) => member.layers.filter((entry) => entry.id === id));
}

function worstOf(entries: readonly MemberLayer[]): Verdict | undefined {
  return VERDICT_ORDER.find((verdict) => entries.some((entry) => entry.verdict === verdict));
}

function candidateVerdictProblem(
  layer: LayerReport,
  index: number,
  worst: Verdict | undefined,
): readonly Problem[] {
  if (worst === undefined || layer.verdict === worst) return [];
  return one(
    `/layers/${String(index)}/verdict`,
    `aggregate verdict must be the worst member verdict (${worst})`,
  );
}

function candidateRequiredProblem(
  layer: LayerReport,
  index: number,
  entries: readonly MemberLayer[],
): readonly Problem[] {
  const required = entries.some((entry) => entry.required);
  return layer.required === required
    ? []
    : one(
        `/layers/${String(index)}/required`,
        "aggregate required must be true when any member layer requires it",
      );
}

function aggregateLayerProblems(
  layer: LayerReport,
  index: number,
  members: readonly MemberSummary[],
): Problem[] {
  const entries = entriesFor(members, layer.id);
  const worst = worstOf(entries);
  return [
    ...candidateVerdictProblem(layer, index, worst),
    ...candidateRequiredProblem(layer, index, entries),
  ];
}

function aggregateLayerListProblems(
  report: GateReport,
  members: readonly MemberSummary[],
): Problem[] {
  return report.layers.flatMap((layer, index) => aggregateLayerProblems(layer, index, members));
}

type SkippedLayer = { readonly verdict: Verdict };

function zeroCounts(counts: GateReport["counts"]): boolean {
  return Object.values(counts).every((value) => value === 0);
}

function skipReasonProblems(
  pointer: string,
  skipped: boolean | undefined,
  reason: string | undefined,
): readonly Problem[] {
  const hasReason = reason !== undefined;
  if (hasReason === (skipped === true)) return [];
  return one(pointer, "skip_reason and skipped true must be given together");
}

function skippedStateProblems(
  pointer: string,
  passed: boolean | undefined,
  exitCode: number | undefined,
): Problem[] {
  const problems: Problem[] = [];
  if (passed !== true) {
    problems.push(...one(`${pointer}/passed`, "a skipped member or report has passed true"));
  }
  if (exitCode !== 0) {
    problems.push(...one(`${pointer}/exit_code`, "a skipped member or report has exit_code 0"));
  }
  return problems;
}

function skippedContentProblems(
  pointer: string,
  counts: GateReport["counts"],
  layers: readonly SkippedLayer[],
): Problem[] {
  const problems: Problem[] = [];
  if (!zeroCounts(counts)) {
    problems.push(...one(`${pointer}/counts`, "a skipped member or report has zero counts"));
  }
  if (!layers.every((layer) => layer.verdict === "skip")) {
    problems.push(...one(`${pointer}/layers`, "a skipped member or report has every layer skip"));
  }
  return problems;
}

function skippedShapeProblems(input: {
  readonly pointer: string;
  readonly passed: boolean | undefined;
  readonly exitCode: number | undefined;
  readonly counts: GateReport["counts"];
  readonly layers: readonly SkippedLayer[];
}): Problem[] {
  return [
    ...skippedStateProblems(input.pointer, input.passed, input.exitCode),
    ...skippedContentProblems(input.pointer, input.counts, input.layers),
  ];
}

function skippedMemberProblems(members: readonly MemberSummary[]): Problem[] {
  return members.flatMap((member, index) => {
    const pointer = `/members/${String(index)}`;
    const shape =
      member.skipped === true
        ? skippedShapeProblems({
            pointer,
            passed: member.passed,
            exitCode: member.exit_code,
            counts: member.counts,
            layers: member.layers,
          })
        : [];
    return [
      ...skipReasonProblems(`${pointer}/skip_reason`, member.skipped, member.skip_reason),
      ...shape,
    ];
  });
}

function skippedReportProblems(report: GateReport): readonly Problem[] {
  const reason = skipReasonProblems("/skip_reason", report.skipped, report.skip_reason);
  if (report.skipped !== true) return reason;
  const workspace =
    report.class === "workspace-root"
      ? one("/skipped", "a workspace-root report is not a skipped member")
      : [];
  return [
    ...reason,
    ...workspace,
    ...skippedShapeProblems({
      pointer: "",
      passed: report.passed,
      exitCode: report.exit_code,
      counts: report.counts,
      layers: report.layers,
    }),
  ];
}

function noProblems(report: GateReport): boolean {
  return (report.problems ?? []).length === 0;
}

function allMembersPassed(members: readonly MemberSummary[]): boolean {
  return members.every((member) => member.passed);
}

function workspaceClean(report: GateReport, members: readonly MemberSummary[]): boolean {
  return noProblems(report) && allMembersPassed(members) && endingCount(report) === 0;
}

function workspacePassedProblems(report: GateReport, clean: boolean): readonly Problem[] {
  if (report.passed === undefined || report.passed === clean) return [];
  return one(
    "/passed",
    "workspace passed is true only when problems is empty, every member passed, and no aggregate layer ends the run",
  );
}

function workspaceExit(expected: 0 | 1, report: GateReport): readonly Problem[] {
  if (report.exit_code === undefined || report.exit_code === expected) return [];
  return one("/exit_code", `exit_code must be ${String(expected)}`);
}

function workspaceExitProblems(report: GateReport, clean: boolean): readonly Problem[] {
  const passed = report.passed ?? clean;
  const expected: 0 | 1 = !report.enforced || passed ? 0 : 1;
  return workspaceExit(expected, report);
}

function workspaceAggregateProblems(
  report: GateReport,
  members: readonly MemberSummary[],
): Problem[] {
  const clean = workspaceClean(report, members);
  return [
    ...aggregateOrderProblems(report.layers),
    ...aggregateLayerListProblems(report, members),
    ...workspacePassedProblems(report, clean),
    ...workspaceExitProblems(report, clean),
  ];
}

function isWorkspaceRoot(
  report: GateReport,
): report is GateReport & { readonly members: readonly MemberSummary[] } {
  return report.class === "workspace-root";
}

function workspaceChecks(report: GateReport): readonly Problem[] {
  if (!isWorkspaceRoot(report)) return [];
  const { members } = report;
  return [
    ...duplicateMemberProblems(members, (member) => member.root, "root", "root"),
    ...duplicateMemberProblems(members, (member) => member.package, "package", "package"),
    ...memberPathProblems(members),
    ...skippedMemberProblems(members),
    ...workspaceAggregateProblems(report, members),
  ];
}

const CHECKS: readonly ((report: GateReport) => readonly Problem[])[] = [
  duplicateLayers,
  workspaceChecks,
  skippedReportProblems,
  findingCounts,
  lawsCounts,
  notEvaluatedCount,
  requiredNotEvaluatedCount,
  failedCount,
  ranCount,
  enforcedFlag,
  (report) =>
    report.class === "workspace-root" || report.skipped === true ? [] : passedFlag(report),
];

function consistency(report: GateReport): readonly Problem[] {
  return CHECKS.flatMap((check) => check(report));
}

/**
 * Validates a gate report against `schema/gate-report.schema.json`, then checks what a schema
 * cannot: unique layers, the `failed` and `not_evaluated` counts equal to the layers that hold
 * them (`failed` is every verdict the failure table ends the run on), and `passed` agreeing with the
 * counts. `not-evaluated` never yields a pass, and a run with no layer in range is not a pass either
 * (section 3.4, rule 5).
 */
export function validateReport(report: unknown): Validated<GateReport> {
  if (!validate(report)) return { ok: false, problems: toProblems(validate.errors, describe) };
  const problems = consistency(report);
  return problems.length === 0 ? { ok: true, value: report } : { ok: false, problems };
}
