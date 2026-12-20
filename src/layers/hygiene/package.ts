import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RawFinding } from "../../report/findings.ts";
import type { ExecResult } from "../../gate/types.ts";
import {
  arrayOf,
  exitFinding,
  isRecord,
  parseJson,
  ran,
  failFinding,
  str,
  tail,
  printed,
  type StepContext,
  type StepResult,
} from "./tooling.ts";

/** Gate 1, `layers.package_exports`: publint and attw on the packed tarball, for the package classes. */

/** Only a package that is `type: module` and names no `require` condition is ESM-only (R18). */
export function isEsmOnly(step: StepContext): boolean {
  return step.pkg.type === "module" && !step.pkg.exportsText.includes('"require"');
}

const PUBLINT_ITEM = /^\d+\. (.+)$/u;
const PUBLINT_HEADING = /^[A-Z][a-z]+:$/u;

/** The numbered lines under publint's `Errors:` heading; warnings and suggestions do not fail the gate. */
export function publintErrors(stdout: string): string[] {
  const lines = stdout.split("\n");
  const start = lines.indexOf("Errors:");
  if (start === -1) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => PUBLINT_HEADING.test(line));
  const section = end === -1 ? rest : rest.slice(0, end);
  return section.flatMap((line) => {
    const item = PUBLINT_ITEM.exec(line)?.[1];
    return item === undefined ? [] : [item];
  });
}

/** `bun pm pack` into the layer's directory: the tarball's path, or the step result that says why not. */
async function pack(
  step: StepContext,
): Promise<{ readonly file: string } | { readonly failed: StepResult }> {
  const outcome = await ran(step, "bun", ["pm", "pack", "--destination", step.dir], "bun pm pack");
  if ("failed" in outcome) {
    return outcome;
  }
  const { result } = outcome;
  const tarball = readdirSync(step.dir).find((name) => name.endsWith(".tgz"));
  if (result.code !== 0 || tarball === undefined) {
    const said = `bun pm pack exited ${String(result.code)} and left no tarball`;
    return {
      failed: {
        findings: [
          failFinding("bun", "pack-failed", `${said}: ${tail(printed(result, "stderr"))}`),
        ],
      },
    };
  }
  return { file: join(step.dir, tarball) };
}

/** What publint said: its exit code and the errors it listed. The laws layer reads this as `publint-json`. */
export interface PublintReport {
  readonly code: number | null;
  readonly errors: readonly string[];
}

export interface AttwProblem {
  readonly kind: string;
  readonly entrypoint: string;
  readonly resolutionKind?: string;
}

/** What attw said: its exit code and each active problem with the entry point it names. The laws layer reads this as `attw-json`. */
export interface AttwReport {
  readonly code: number | null;
  readonly problems: readonly AttwProblem[];
}

export type AttwProfile = "strict" | "esm-only";

const PROFILE_IGNORES: Partial<Readonly<Record<AttwProfile, readonly string[]>>> = {
  "esm-only": ["node10", "node16-cjs"],
};

const ASSET_EXTENSIONS = [
  "css",
  "json",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "ico",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "wasm",
  "map",
  "txt",
  "md",
  "html",
  "htm",
  "xml",
  "yaml",
  "yml",
] as const;

const ASSET_ENTRYPOINT = new RegExp(`\\.(?:${ASSET_EXTENSIONS.join("|")})$`, "iu");

/** The attw profile the kit runs: esm-only for an ESM-only package, else attw's strict default. */
export function attwProfile(esmOnly: boolean): AttwProfile {
  return esmOnly ? "esm-only" : "strict";
}

/** Whether an attw entrypoint is a non-JS/TS static asset, which attw cannot type-check and the kit skips. */
export function isAssetEntrypoint(entrypoint: string): boolean {
  return ASSET_ENTRYPOINT.test(entrypoint);
}

interface Part<T> {
  readonly findings: RawFinding[];
  readonly report?: T;
}

/** What a publint that exited non-zero is reported as: each error it listed, or the one finding that says what it printed. */
function publintFailures(result: ExecResult, items: readonly string[]): RawFinding[] {
  const shown =
    items.length > 0
      ? items
      : [`publint exited ${String(result.code)}: ${tail(printed(result, "stdout"))}`];
  return shown.map((item) => failFinding("publint", "publint", item));
}

async function publintPart(step: StepContext, file: string): Promise<Part<PublintReport>> {
  const outcome = await ran(step, "publint", ["run", file]);
  if ("failed" in outcome) {
    return { findings: [...outcome.failed.findings] };
  }
  const { result } = outcome;
  const items = result.code === 0 ? [] : publintErrors(result.stdout);
  const findings = result.code === 0 ? [] : publintFailures(result, items);
  return { findings, report: { code: result.code, errors: items } };
}

function entrypointOf(entry: unknown): string {
  return isRecord(entry) ? str(entry["entrypoint"], "?") : "?";
}

function kindOf(entry: unknown, fallback: string): string {
  return isRecord(entry) ? str(entry["kind"], fallback) : fallback;
}

function resolutionKindOf(entry: unknown): { readonly resolutionKind?: string } {
  if (!isRecord(entry)) {
    return {};
  }
  const resolutionKind = entry["resolutionKind"];
  return typeof resolutionKind === "string" ? { resolutionKind } : {};
}

function problemOf(entry: unknown, group: string): AttwProblem {
  return {
    kind: kindOf(entry, group),
    entrypoint: entrypointOf(entry),
    ...resolutionKindOf(entry),
  };
}

function attwProblemList(problems: unknown): readonly AttwProblem[] {
  if (!isRecord(problems)) {
    return [];
  }
  return Object.entries(problems).flatMap(([kind, entries]) =>
    arrayOf(entries).map((entry) => problemOf(entry, kind)),
  );
}

function resolutionIgnored(profile: AttwProfile, resolutionKind: string | undefined): boolean {
  if (resolutionKind === undefined) {
    return false;
  }
  const ignored = PROFILE_IGNORES[profile];
  return ignored !== undefined && ignored.includes(resolutionKind);
}

function problemActive(problem: AttwProblem, profile: AttwProfile): boolean {
  if (resolutionIgnored(profile, problem.resolutionKind)) {
    return false;
  }
  return !isAssetEntrypoint(problem.entrypoint);
}

function problemFinding(problem: AttwProblem): RawFinding {
  return failFinding("attw", `attw:${problem.kind}`, `entrypoint ${problem.entrypoint}`);
}

function emptyProblemsFinding(result: ExecResult): RawFinding {
  return failFinding(
    "attw",
    "attw-failed",
    `attw exited ${String(result.code)} with no listed problems`,
  );
}

function failedAttwPart(result: ExecResult, parsed: boolean, head: RawFinding): Part<AttwReport> {
  const failure = parsed
    ? emptyProblemsFinding(result)
    : exitFinding("attw", "attw-failed", "attw", result, "stderr");
  return { findings: [head, failure], report: { code: result.code, problems: [] } };
}

function groupedProblems(value: unknown): readonly AttwProblem[] {
  return attwProblemList(isRecord(value) ? value["problems"] : undefined);
}

function activeAttwReport(
  result: ExecResult,
  active: readonly AttwProblem[],
  head: RawFinding,
): Part<AttwReport> {
  return {
    findings: [head, ...active.map(problemFinding)],
    report: { code: active.length === 0 ? 0 : result.code, problems: active },
  };
}

function activeAttwProblems(
  result: ExecResult,
  profile: AttwProfile,
  head: RawFinding,
): Part<AttwReport> {
  const value = parseJson(result.stdout);
  if (value === undefined) {
    return failedAttwPart(result, false, head);
  }
  const problems = groupedProblems(value);
  if (problems.length === 0) {
    return failedAttwPart(result, true, head);
  }
  const active = problems.filter((problem) => problemActive(problem, profile));
  return activeAttwReport(result, active, head);
}

function attwProfileFinding(esmOnly: boolean): RawFinding {
  return {
    tool: "attw",
    rule: "attw-profile",
    verdict: "pass",
    message: esmOnly
      ? "attw ran with --profile esm-only: type module and no require condition in exports"
      : "attw ran with its default profile",
  };
}

function attwArgs(file: string, esmOnly: boolean): string[] {
  return [file, "--format", "json", ...(esmOnly ? ["--profile", "esm-only"] : [])];
}

async function attwPart(step: StepContext, file: string): Promise<Part<AttwReport>> {
  const esmOnly = isEsmOnly(step);
  const head = attwProfileFinding(esmOnly);
  const outcome = await ran(step, "attw", attwArgs(file, esmOnly));
  if ("failed" in outcome) {
    return { findings: [head, ...outcome.failed.findings] };
  }
  const { result } = outcome;
  return result.code === 0
    ? { findings: [head], report: { code: 0, problems: [] } }
    : activeAttwProblems(result, attwProfile(esmOnly), head);
}

/** Writes a tool's report beside the other artifacts of the layer, and names it, or names nothing when the tool gave none. */
function keepReport(
  step: StepContext,
  name: string,
  report: PublintReport | AttwReport | undefined,
): Record<string, string> {
  if (report === undefined) {
    return {};
  }
  const path = step.out(`${name}.json`);
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return { [`${name}-json`]: path };
}

export async function packageExports(step: StepContext): Promise<StepResult> {
  const packed = await pack(step);
  if ("failed" in packed) {
    return packed.failed;
  }
  const publint = await publintPart(step, packed.file);
  const attw = await attwPart(step, packed.file);
  return {
    findings: [...publint.findings, ...attw.findings],
    artifacts: {
      ...keepReport(step, "publint", publint.report),
      ...keepReport(step, "attw", attw.report),
    },
  };
}
