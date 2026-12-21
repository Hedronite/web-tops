import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Ts } from "../../complexity/index.ts";
import { isInside } from "../../lock/resolve.ts";
import { isRecord } from "./join.ts";

export const TSCONFIG = "tsconfig.json";
const SUFFIXES = ["", ".json", "/tsconfig.json"] as const;

export interface ResolvedTsconfig {
  readonly tsconfig: string;
  readonly ignorePatterns?: readonly string[];
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isPathLike(spec: string): boolean {
  return spec.startsWith(".") || isAbsolute(spec);
}

function extendSpecs(config: Record<string, unknown>): readonly string[] | undefined {
  const value = config["extends"];
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter(isString) : undefined;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function extendTarget(dir: string, spec: string): string | undefined {
  const base = resolve(dir, spec);
  for (const suffix of SUFFIXES) {
    const candidate = `${base}${suffix}`;
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function readConfig(ts: Ts, file: string): Record<string, unknown> | undefined {
  const text = readText(file);
  if (text === undefined) return undefined;
  const parsed = ts.parseConfigFileTextToJson(file, text);
  return isRecord(parsed.config) ? parsed.config : undefined;
}

function extendsEscapes(
  cwd: string,
  ts: Ts,
  file: string,
  spec: string,
  seen: Set<string>,
): boolean {
  if (!isPathLike(spec)) return false;
  const dir = dirname(file);
  if (!isInside(cwd, resolve(dir, spec))) return true;
  const target = extendTarget(dir, spec);
  return target !== undefined && configEscapes(cwd, ts, target, seen);
}

function configEscapes(cwd: string, ts: Ts, file: string, seen: Set<string>): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const config = readConfig(ts, file);
  if (config === undefined) return false;
  const specs = extendSpecs(config);
  return specs !== undefined && specs.some((spec) => extendsEscapes(cwd, ts, file, spec, seen));
}

function posixPath(value: string): string {
  return value.split(sep).join("/");
}

function writeResolved(cwd: string, outDir: string, source: string): string {
  const target = join(outDir, "mutation", TSCONFIG);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify({ extends: posixPath(source) }, null, 2)}\n`);
  return posixPath(relative(cwd, target));
}

/**
 * The tsconfig Stryker should use for the project, when it has one. If any relative `extends` in its chain resolves
 * outside the member root, a generated config under the gate's out directory extends the real project config by
 * absolute path: its relative `extends`, `include` and compiler options stay anchored to the real member directory,
 * while Stryker's sandbox sees no unstably rewritten path. The repo's own `tsconfig.json` is never written.
 */
export function tsconfigPlan(
  cwd: string,
  outDir: string,
  ts: Ts,
  present: boolean = existsSync(join(cwd, TSCONFIG)),
): ResolvedTsconfig | undefined {
  const source = join(cwd, TSCONFIG);
  if (!present) return undefined;
  if (!configEscapes(cwd, ts, source, new Set())) return { tsconfig: TSCONFIG };
  const tsconfig = writeResolved(cwd, outDir, source);
  return { tsconfig, ignorePatterns: [`/${TSCONFIG}`, `/${tsconfig}`] };
}
