import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { mapsStep, profileFor, STEP_KEYS, type Project, type StepKey } from "./profiles.ts";
import { readProject } from "./project.ts";
import { LAYER_IDS } from "./report.ts";
import { checkLimits, checkSkipPrivate } from "./semantic-profile.ts";
import type { Exemption, LayerConfig, Problem, RenderedLayer, WebTopsConfig } from "./types.ts";
import { relativeGlobProblem } from "./relative-glob.ts";
import { contractProblems } from "./theme-contract.ts";

export interface SemanticContext {
  /** Directory that the config's relative paths (the baseline) resolve against. */
  readonly cwd: string;
  /** Today as YYYY-MM-DD, for exemption expiry; defaults to the current UTC date. */
  readonly today?: string;
  /** What package.json says about the project; read from `cwd` when absent. */
  readonly project?: Project;
}

function checkClass(config: WebTopsConfig): readonly Problem[] {
  if (profileFor(config.class) !== undefined) return [];
  return [
    { pointer: "/class", message: `class "${config.class}" has no launch profile in this kit` },
  ];
}

function survivorsMax(config: WebTopsConfig): number | undefined {
  return config.gates?.mutation?.unexplained_survivors_max;
}

function mutationOn(config: WebTopsConfig): boolean {
  return config.gates?.mutation?.enabled !== false;
}

function allowsSurvivors(config: WebTopsConfig): boolean {
  return (survivorsMax(config) ?? 0) !== 0;
}

function checkSurvivors(config: WebTopsConfig): readonly Problem[] {
  if (config.class !== "ts-library" || !mutationOn(config) || !allowsSurvivors(config)) return [];
  return [
    {
      pointer: "/gates/mutation/unexplained_survivors_max",
      message: "ts-library keeps unexplained_survivors_max = 0",
    },
  ];
}

function isCalendarDate(text: string): boolean {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

function checkExemption(exemption: Exemption, today: string): readonly Problem[] {
  if (!isCalendarDate(exemption.until)) {
    return [{ pointer: "/exemption/until", message: `${exemption.until} is not a calendar date` }];
  }
  if (exemption.until < today) {
    return [{ pointer: "/exemption/until", message: `the exemption ended on ${exemption.until}` }];
  }
  return [];
}

function checkAdvisory(config: WebTopsConfig, today: string): readonly Problem[] {
  if (config.enforce !== "advisory") return [];
  return config.exemption === undefined
    ? [{ pointer: "/exemption", message: "advisory needs an exemption (until and reason)" }]
    : checkExemption(config.exemption, today);
}

/**
 * Under `hard`, a gate or step the class maps at tier 1 or below cannot be switched off, except
 * crap, mutation, build output and laws (section 9). Gates 1 to 3 are always mapped; the steps
 * and the package exports check (a gate 1 step) are mapped per class, and `astro_check` also
 * follows the project: package.json beside the config decides it for web-app and ui-components.
 */
const HARD_GATES = ["hygiene", "tests", "coverage"] as const;

function offGates(config: WebTopsConfig): string[] {
  return HARD_GATES.filter((gate) => config.gates?.[gate]?.enabled === false).map(
    (gate) => `/gates/${gate}`,
  );
}

function stepOff(config: WebTopsConfig, step: StepKey): boolean {
  return config.gates?.hygiene?.[step]?.enabled === false;
}

function offSteps(config: WebTopsConfig, project: Project): string[] {
  const profile = profileFor(config.class);
  if (profile === undefined) return [];
  return STEP_KEYS.filter((step) => mapsStep(profile, step, project) && stepOff(config, step)).map(
    (step) => `/gates/hygiene/${step}`,
  );
}

function mapsExports(config: WebTopsConfig): boolean {
  return profileFor(config.class)?.layers.includes("package_exports") === true;
}

function exportsSwitchedOff(exports: LayerConfig | undefined): boolean {
  return exports?.enabled === false && (exports.tier ?? 1) <= 1;
}

function offExports(config: WebTopsConfig): string[] {
  if (!mapsExports(config) || !exportsSwitchedOff(config.layers?.package_exports)) return [];
  return ["/layers/package_exports"];
}

function checkHard(config: WebTopsConfig, project: Project): readonly Problem[] {
  if (config.enforce !== "hard") return [];
  const switchedOff = [...offGates(config), ...offSteps(config, project), ...offExports(config)];
  return switchedOff.map((pointer) => ({
    pointer: `${pointer}/enabled`,
    message: `under hard, ${pointer.slice(1).replaceAll("/", ".")} is mapped by class ${config.class} and cannot be switched off`,
  }));
}

/** A custom layer id is unique and is not a built-in layer id, so the report keeps one entry per layer. */
/** The rendered layer as the run sees it: absent or switched off means there is nothing to judge. */
const renderedOn = (config: WebTopsConfig): RenderedLayer | undefined => {
  const raw = config.layers?.rendered;
  return raw === undefined || raw.enabled === false ? undefined : raw;
};
/**
 * W-46 is judged at 320 CSS px (WEB_TOPS.md section 7), so a rendered layer that declares widths must declare 320;
 * without any declared, the rig's own default is 1280 and 320.
 */
function checkRenderedWidths(config: WebTopsConfig): readonly Problem[] {
  const widths = renderedOn(config)?.widths;
  if (widths === undefined || widths.includes(320)) return [];
  return [
    {
      pointer: "/layers/rendered/widths",
      message: "layers.rendered.widths must include 320: W-46 is judged at 320 CSS px (section 7)",
    },
  ];
}
function scopeGlobProblems(
  globs: readonly string[] | undefined,
  pointer: string,
): readonly Problem[] {
  if (globs === undefined) return [];
  return globs.flatMap((glob, index) => {
    const problem = relativeGlobProblem(glob);
    return problem === undefined
      ? []
      : [{ pointer: `${pointer}/${String(index)}`, message: `${glob}: ${problem}` }];
  });
}

function coverageGlobs(config: WebTopsConfig): readonly string[] | undefined {
  const coverage = config.gates?.coverage;
  return coverage?.include;
}

function testsGlobs(config: WebTopsConfig): readonly string[] | undefined {
  const tests = config.gates?.tests;
  return tests?.include;
}

function testsExcludeGlobs(config: WebTopsConfig): readonly string[] | undefined {
  const tests = config.gates?.tests;
  return tests?.exclude;
}

function checkRelativeGlobs(config: WebTopsConfig): readonly Problem[] {
  return [
    ...scopeGlobProblems(coverageGlobs(config), "/gates/coverage/include"),
    ...scopeGlobProblems(testsGlobs(config), "/gates/tests/include"),
    ...scopeGlobProblems(testsExcludeGlobs(config), "/gates/tests/exclude"),
  ];
}

function checkCustomIds(config: WebTopsConfig): readonly Problem[] {
  const seen = new Set<string>(LAYER_IDS);
  return (config.layers?.custom ?? []).flatMap((layer, index) => {
    const taken = seen.has(layer.id);
    seen.add(layer.id);
    return taken
      ? [
          {
            pointer: `/layers/custom/${String(index)}/id`,
            message: `layer id "${layer.id}" is already taken`,
          },
        ]
      : [];
  });
}

function git(cwd: string, args: readonly string[]): { ok: boolean; out: string } {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: result.status === 0, out: result.stdout };
}

const BLANK = /^\s*$/u;
function dirtiness(baseline: string, cwd: string): string | undefined {
  const status = git(cwd, ["status", "--porcelain", "--", baseline]);
  // A git that cannot answer has already refused at the tracked check above; its blank output is then no change.
  return BLANK.test(status.out) ? undefined : `the baseline ${baseline} has uncommitted changes`;
}

/**
 * What is wrong with the ratchet baseline, or undefined when it is tracked and clean. One that is not there is the
 * state before the first baseline (WEB_TOPS.md section 6.7), which `check` allows and names; whether it was
 * deleted from a repository that had one is the history check's to say, against the merge base.
 */
function baselineFault(baseline: string, cwd: string): string | undefined {
  if (!existsSync(resolve(cwd, baseline))) return undefined;
  if (!git(cwd, ["ls-files", "--error-unmatch", "--", baseline]).ok) {
    return `the baseline ${baseline} is not tracked by git`;
  }
  return dirtiness(baseline, cwd);
}

function checkBaseline(config: WebTopsConfig, cwd: string): readonly Problem[] {
  if (config.enforce !== "ratchet") return [];
  const message = baselineFault(config.baseline, cwd);
  return message === undefined ? [] : [{ pointer: "/baseline", message }];
}

/**
 * The semantic checks of WEB_TOPS.md section 12 that a schema cannot express: the class has a
 * profile, `ts-library` keeps no unexplained survivors (while mutation is on), `advisory` has an
 * exemption that runs past today, under `ratchet` the baseline exists and is clean, and under
 * `hard` no mapped tier-1 gate is off. The protocol id and `crap.cap >= 1` are schema rules, so
 * `validateConfig` already refuses them.
 */
export function runSemanticChecks(
  config: WebTopsConfig,
  context: SemanticContext = { cwd: process.cwd() },
): readonly Problem[] {
  const today = context.today ?? new Date().toISOString().slice(0, 10);
  const project = context.project ?? readProject(context.cwd);
  return [
    ...checkClass(config),
    ...checkSurvivors(config),
    ...checkAdvisory(config, today),
    ...checkHard(config, project),
    ...checkLimits(config),
    ...checkSkipPrivate(config, project),
    ...checkCustomIds(config),
    ...checkRenderedWidths(config),
    ...checkRelativeGlobs(config),
    ...contractProblems(config),
    ...checkBaseline(config, context.cwd),
  ];
}
