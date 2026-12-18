import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { LAYER_IDS } from "../config/report.ts";
import { formatText } from "../report/text.ts";
import { discoverWorkspace } from "../workspace/discover.ts";
import { runWorkspaceGate } from "../workspace/run.ts";
import type { WorkspaceMember } from "../workspace/types.ts";
import { realOf, resolveReportPath, writeReport, type ReportPath } from "../report/write.ts";
import { checkEnvironment, type Versions } from "./environment.ts";
import { GATE_ROOTS, markedExec, overRunningGate } from "./nested.ts";
import { parseGateArgs } from "./options.ts";
import { describeRun, recordTools } from "./run-info.ts";
import { planGate, runGate } from "./runner.ts";
import type { EssentialMotion } from "../config/types.ts";
import type { Exec, GateConfig, GateOptions, Io, Layer } from "./types.ts";

export type LoadedConfig =
  | { readonly ok: true; readonly config: GateConfig }
  | { readonly ok: false; readonly errors: readonly string[] };

export interface GateDeps {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly exec: Exec;
  readonly versions: Versions;
  /** Validates `web-tops.yaml` and its semantic checks (WEB_TOPS.md section 12) before any layer runs. */
  readonly loadConfig: (cwd: string) => Promise<LoadedConfig>;
  readonly layers: (config: GateConfig) => readonly Layer[];
  /** The `motion_allow` selectors Chromium refuses, checked once before any layer runs (W-43, section 7). */
  readonly motionAllowProblems?: (
    cwd: string,
    entries: readonly EssentialMotion[],
  ) => Promise<readonly string[]>;
  readonly now: () => number;
}

/** Everything the run needs once the arguments, the environment and the config have all passed. */
interface Prepared {
  readonly options: GateOptions;
  readonly config: GateConfig;
  readonly layers: readonly Layer[];
  readonly reportPath: string;
}

const CI_OFF: ReadonlySet<string> = new Set(["", "0", "false"]);

/** `CI` counts as set unless it is empty, `0` or `false` (GitHub Actions sends `true`). */
export function isCi(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env["CI"]?.trim().toLowerCase();
  return value !== undefined && !CI_OFF.has(value);
}

export function planLine(item: ReturnType<typeof planGate>[number]): string {
  const what = item.skip === undefined ? "would run" : "skip";
  const name =
    item.requiredBy === undefined ? item.id : `${item.id} (required by ${item.requiredBy})`;
  const why = item.skip === undefined ? "" : `  ${item.skip}`;
  return `  ${what.padEnd(10)}${`${name} `.padEnd(15)}tier ${String(item.tier)}${why}`;
}

export function planText(plan: ReturnType<typeof planGate>): string {
  const head = "webtops gate  dry run: nothing is executed and no report is written";
  return `${[head, "", ...plan.map(planLine)].join("\n")}\n`;
}

/** Prints each line as a `webtops gate` error and returns the exit code. */
function fail(io: Io, code: number, lines: readonly string[]): number {
  io.err(lines.map((line) => `webtops gate: ${line}\n`).join(""));
  return code;
}

/** Policy 4, then environment 3: both are known before the config is read. */
function precheck(options: GateOptions, io: Io, deps: GateDeps): number | undefined {
  if (options.dryRun && isCi(deps.env)) {
    return fail(io, 4, ["--dry-run is refused when CI=true (WEB_TOPS.md section 3.4, rule 6)"]);
  }
  const problems = checkEnvironment(deps.versions);
  return problems.length > 0 ? fail(io, 3, problems) : undefined;
}

export function unknownOnly(
  only: string | undefined,
  layers: readonly Layer[],
): string | undefined {
  const known = layers.map((layer) => layer.id);
  return only === undefined || known.includes(only)
    ? undefined
    : `unknown layer "${only}" (known: ${known.join(", ")})`;
}

/** The report path as git would list it: relative to the project, and again through any symlink. */
export function pathspecs(cwd: string, path: string): string[] {
  const direct = relative(cwd, path);
  const real = relative(realOf(cwd), realOf(path));
  return real.startsWith("..") ? [direct] : [...new Set([direct, real])];
}

/** The pathspec git tracks, if `report.path` lands on a tracked file. Git failing means nothing to protect. */
async function trackedPath(deps: GateDeps, path: string): Promise<string | undefined> {
  const specs = pathspecs(deps.cwd, path);
  const result = await deps.exec("git", ["--literal-pathspecs", "ls-files", "--", ...specs], {
    cwd: deps.cwd,
    env: deps.env,
  });
  return result.code === 0 && result.stdout.trim() !== "" ? specs[0] : undefined;
}

/** Config 2: the report path (inside the directory, not a protected or tracked file), then `--only`. */
/**
 * Where the run will write its report. Under a linked `.web-tops` it is not judged here: nothing is written there
 * before the run refuses that link itself (exit 3), and a dry run writes nothing.
 */
export function reportTarget(cwd: string, path: string): ReportPath {
  const written = resolve(cwd, path);
  return symlinkRefusal(cwd) !== undefined && written.startsWith(join(cwd, ".web-tops") + sep)
    ? { ok: true, path: written }
    : resolveReportPath(cwd, path);
}

async function resolveRun(
  options: GateOptions,
  config: GateConfig,
  io: Io,
  deps: GateDeps,
): Promise<Prepared | number> {
  const target = reportTarget(deps.cwd, config.reportPath);
  if (!target.ok) {
    return fail(io, 2, [`web-tops.yaml /report/path: ${target.message}`]);
  }
  const tracked = await trackedPath(deps, target.path);
  if (tracked !== undefined) {
    return fail(io, 2, [
      `web-tops.yaml /report/path: report.path names ${tracked}, a file git tracks`,
    ]);
  }
  const layers = deps.layers(config);
  const problems = await layerProblems(deps, options, config, layers);
  return problems.length > 0
    ? fail(io, 2, problems)
    : { options, config, layers, reportPath: target.path };
}
/** Config 2: the layers `--only` names, then the `motion_allow` selectors, in Chromium, when rendered will run. */
async function layerProblems(
  deps: GateDeps,
  options: GateOptions,
  config: GateConfig,
  layers: readonly Layer[],
): Promise<readonly string[]> {
  const unknown = unknownOnly(options.only, layers);
  return unknown === undefined
    ? motionProblems(deps.cwd, options, config, deps.motionAllowProblems)
    : [unknown];
}
export const renderedOn = (config: GateConfig): boolean =>
  config.rendered !== undefined && config.subLayers?.["rendered"]?.enabled !== false;
export const renderedOnly = (options: GateOptions): boolean =>
  options.only === undefined || options.only === "build-output";
/** The render rig runs inside gate 6: a run that skips it has no motion window to guard. */
const renderedPlanned = (options: GateOptions, config: GateConfig): boolean =>
  renderedOn(config) && renderedOnly(options);
export const selectorsOf = (config: GateConfig): readonly EssentialMotion[] =>
  config.rendered?.motionAllow ?? [];
export async function motionProblems(
  cwd: string,
  options: GateOptions,
  config: GateConfig,
  validate: GateDeps["motionAllowProblems"],
): Promise<readonly string[]> {
  const entries = selectorsOf(config);
  return entries.length > 0 && validate !== undefined && renderedPlanned(options, config)
    ? validate(cwd, entries)
    : [];
}
async function workspaceTarget(
  config: GateConfig,
  deps: GateDeps,
): Promise<
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string }
> {
  const target = reportTarget(deps.cwd, config.reportPath);
  if (!target.ok) return { ok: false, message: `web-tops.yaml /report/path: ${target.message}` };
  const tracked = await trackedPath(deps, target.path);
  if (tracked !== undefined) {
    return {
      ok: false,
      message: `web-tops.yaml /report/path: report.path names ${tracked}, a file git tracks`,
    };
  }
  return { ok: true, path: target.path };
}

function workspaceFlags(options: GateOptions, io: Io): number | undefined {
  if (options.shard !== undefined) {
    return fail(io, 2, ["workspace-root does not support --shard; run each member's gate"]);
  }
  if (options.join !== undefined) {
    return fail(io, 2, ["workspace-root does not support --join; run each member's gate"]);
  }
  if (options.joinTests !== undefined) {
    return fail(io, 2, ["workspace-root does not support --join-tests; run each member's gate"]);
  }
  return undefined;
}

function workspaceOnly(options: GateOptions, io: Io): number | undefined {
  const only = options.only;
  if (only === undefined) return undefined;
  const known: readonly string[] = LAYER_IDS;
  return known.includes(only)
    ? undefined
    : fail(io, 2, [`unknown layer "${only}" (known: ${known.join(", ")})`]);
}

async function workspacePrepared(
  options: GateOptions,
  config: GateConfig,
  io: Io,
  deps: GateDeps,
): Promise<{ readonly code: number } | { readonly path: string }> {
  const flags = workspaceFlags(options, io);
  if (flags !== undefined) return { code: flags };
  const only = workspaceOnly(options, io);
  if (only !== undefined) return { code: only };
  const target = await workspaceTarget(config, deps);
  if (!target.ok) return { code: fail(io, 2, [target.message]) };
  return { path: target.path };
}

function workspaceDryRun(io: Io, members: readonly WorkspaceMember[]): void {
  io.out(
    "webtops gate  dry run: workspace-root members (nothing is executed and no report is written)\n",
  );
  for (const member of members)
    io.out(`  ${member.root}  ${member.config.class}  ${member.package}\n`);
}

async function workspaceRun(
  options: GateOptions,
  config: GateConfig,
  reportPath: string,
  discovered: Extract<Awaited<ReturnType<typeof discoverWorkspace>>, { ok: true }>,
  io: Io,
  deps: GateDeps,
): Promise<number> {
  const run = await runWorkspaceGate({
    root: discovered.root,
    members: discovered.members,
    rootConfig: config,
    options,
    reportPath,
    env: deps.env,
    exec: deps.exec,
    now: deps.now,
    layers: deps.layers,
  });
  io.out(options.json ? `${JSON.stringify(run.report, null, 2)}\n` : formatText(run.report));
  return run.exitCode;
}

async function workspaceGate(
  options: GateOptions,
  config: GateConfig,
  io: Io,
  deps: GateDeps,
): Promise<number> {
  const prepared = await workspacePrepared(options, config, io, deps);
  if ("code" in prepared) return prepared.code;
  const discovered = await discoverWorkspace(deps.cwd, {
    exec: deps.exec,
    rootReportPath: prepared.path,
  });
  if (!discovered.ok) return fail(io, 2, discovered.problems);
  if (options.dryRun) {
    workspaceDryRun(io, discovered.members);
    return 0;
  }
  return workspaceRun(options, config, prepared.path, discovered, io, deps);
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** A symlinked `.web-tops` or `.web-tops/out` would send the wipe into another directory (R37): exit 3, nothing deleted. */
function symlinkRefusal(cwd: string): string | undefined {
  const linked = [".web-tops", ".web-tops/out"].find((name) => isSymlink(join(cwd, name)));
  return linked === undefined ? undefined : `refusing to clear a symlinked ${linked}`;
}

/** The joined directory a run reads, which it must not clear: the shards it joins, else the tests it joins. */
export const joinedDir = (options: GateOptions): string | undefined =>
  options.join ?? options.joinTests;

/** Each real run wipes `.web-tops/out` and any stale report first, so no layer reads a file from an earlier run. */
export function prepareOutDir(cwd: string, joinDir: string | undefined): string {
  const outDir = join(cwd, ".web-tops", "out");
  if (joinDir === undefined) {
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });
  return outDir;
}

async function execute(prepared: Prepared, io: Io, deps: GateDeps): Promise<number> {
  const refusal = symlinkRefusal(deps.cwd);
  if (refusal !== undefined) {
    return fail(io, 3, [refusal]);
  }
  const outDir = prepareOutDir(deps.cwd, joinedDir(prepared.options));
  rmSync(prepared.reportPath, { force: true });
  const tools = recordTools(markedExec(deps.exec, deps.cwd, deps.env));
  const report = await runGate({
    layers: prepared.layers,
    config: prepared.config,
    options: prepared.options,
    cwd: deps.cwd,
    env: deps.env,
    exec: tools.exec,
    outDir,
    now: deps.now,
    describe: () =>
      describeRun({ cwd: deps.cwd, env: deps.env, exec: deps.exec, used: tools.used() }),
  });
  writeReport(prepared.reportPath, report);
  io.out(prepared.options.json ? `${JSON.stringify(report, null, 2)}\n` : formatText(report));
  return report.exit_code;
}

async function conclude(prepared: Prepared, io: Io, deps: GateDeps): Promise<number> {
  if (prepared.options.dryRun) {
    io.out(planText(planGate(prepared.layers, prepared.config, prepared.options)));
    return 0;
  }
  return execute(prepared, io, deps);
}

/** Why this run may not start: it would delete the outputs of a run that started it. A dry run removes nothing. */
function nestedRefusal(
  argv: readonly string[],
  options: GateOptions,
  deps: GateDeps,
): string | undefined {
  return options.dryRun || !overRunningGate(deps.cwd, deps.env)
    ? undefined
    : `refused "${["gate", ...argv].join(" ")}": it was started by a gate run over this project (named in ${GATE_ROOTS}), whose .web-tops/out it would delete`;
}

async function codeGate(
  options: GateOptions,
  config: GateConfig,
  io: Io,
  deps: GateDeps,
): Promise<number> {
  const prepared = await resolveRun(options, config, io, deps);
  return typeof prepared === "number" ? prepared : conclude(prepared, io, deps);
}

const WORKSPACE_FLAGS: readonly (readonly [string, string])[] = [
  ["--shard", "workspace-root does not support --shard; run each member's gate"],
  ["--join", "workspace-root does not support --join; run each member's gate"],
  ["--join-tests", "workspace-root does not support --join-tests; run each member's gate"],
];

function rawWorkspaceFlag(argv: readonly string[]): string | undefined {
  for (const [flag, message] of WORKSPACE_FLAGS) {
    const found = argv.find((arg) => arg === flag || arg.startsWith(`${flag}=`));
    if (found !== undefined) return message;
  }
  return undefined;
}

async function parseFailure(
  argv: readonly string[],
  io: Io,
  deps: GateDeps,
  error: string,
): Promise<number> {
  const flag = rawWorkspaceFlag(argv);
  if (flag === undefined) return fail(io, 2, [error]);
  const loaded = await deps.loadConfig(deps.cwd);
  return loaded.ok && loaded.config.class === "workspace-root"
    ? fail(io, 2, [flag])
    : fail(io, 2, [error]);
}

async function gateBody(options: GateOptions, io: Io, deps: GateDeps): Promise<number> {
  const early = precheck(options, io, deps);
  if (early !== undefined) return early;
  const loaded = await deps.loadConfig(deps.cwd);
  if (!loaded.ok) return fail(io, 2, loaded.errors);
  return loaded.config.class === "workspace-root"
    ? workspaceGate(options, loaded.config, io, deps)
    : codeGate(options, loaded.config, io, deps);
}

/** `webtops gate`: usage 2, nested 2, policy 4, environment 3, config 2, then the run: 0 or 1 (WEB_TOPS.md section 12). */
export async function gateCommand(
  argv: readonly string[],
  io: Io,
  deps: GateDeps,
): Promise<number> {
  const parsed = parseGateArgs(argv);
  if (!parsed.ok) return parseFailure(argv, io, deps, parsed.error);
  const nested = nestedRefusal(argv, parsed.options, deps);
  if (nested !== undefined) return fail(io, 2, [nested]);
  return gateBody(parsed.options, io, deps);
}
