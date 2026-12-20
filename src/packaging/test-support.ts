import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "../..");

const made: string[] = [];

/** A temporary directory removed by cleanupTemp. */
export function tempDir(prefix = "wt-pack-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

export function cleanupTemp(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function put(dir: string, rel: string, text: string): void {
  const path = join(dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export interface Ran {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
}

export function run(command: string, args: readonly string[], cwd: string, timeout = 120_000): Ran {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: `${result.stdout}${result.stderr}`,
  };
}

export function readJson(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  return typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}

export function packageField(pkg: Record<string, unknown>, key: string): string {
  const value = pkg[key];
  return typeof value === "string" ? value : "";
}

export function nodeBinary(): string {
  return basename(process.execPath).startsWith("node") ? process.execPath : "node";
}

/** The tarball pack filename for the current package version, never hardcoded. */
export function tarballName(): string {
  const pkg = readJson(join(ROOT, "package.json"));
  return `hedronite-web-tops-${packageField(pkg, "version")}.tgz`;
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** A lockfile for the offline adopter install, derived from the kit lockfile (no registry manifests needed). */
export function adopterLockfile(tarball: string, deps: Readonly<Record<string, string>>): string {
  const text = readFileSync(join(ROOT, "bun.lock"), "utf8").replace(/,(\s*[}\]])/gu, "$1");
  const parsed: unknown = JSON.parse(text);
  const lock = recordOf(parsed);
  const root = readJson(join(ROOT, "package.json"));
  const packages = recordOf(lock["packages"]);
  const meta = recordOf(root["peerDependenciesMeta"]);
  const optionalPeers = Object.entries(meta)
    .filter(([, value]) => recordOf(value)["optional"] === true)
    .map(([name]) => name);
  lock["workspaces"] = { "": { name: "adopter", dependencies: deps } };
  packages["@hedronite/web-tops"] = [
    `@hedronite/web-tops@${tarball}`,
    {
      dependencies: recordOf(root["dependencies"]),
      peerDependencies: recordOf(root["peerDependencies"]),
      optionalPeers,
      bin: recordOf(root["bin"]),
    },
  ];
  lock["packages"] = packages;
  return `${JSON.stringify(lock, null, 2)}\n`;
}

const BUILD_LOCK = join(tmpdir(), "web-tops-build.lock");
const WAIT = new Int32Array(new SharedArrayBuffer(4));
const BUILT_JS = join(ROOT, "dist/config/index.js");
const BUILT_TYPES = join(ROOT, "dist/config/index.d.ts");
const BUILT_PLUGIN = join(ROOT, "packages/eslint-plugin-webtops/dist/index.js");
const RENDER_SRC = join(ROOT, "src/layers/render");
const RENDER_OUT = join(ROOT, "dist/render");
const RENDER_HELPERS = ["colour", "frames", "motion", "region", "settle", "walk"] as const;
const FRESH_MS = 30_000;

function isLockTaken(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

function lockBuild(): void {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    try {
      mkdirSync(BUILD_LOCK);
      return;
    } catch (error: unknown) {
      if (!isLockTaken(error)) throw error;
      Atomics.wait(WAIT, 0, 0, 50);
    }
  }
  throw new Error("timed out waiting for the package build lock");
}

function hasTsSpecifier(text: string): boolean {
  return /(?:from|import\()\s*["'][^"']*\.ts["']/u.test(text);
}

/** Every compiled render helper exists, is not stale against its source .ts, and imports no .ts. */
function renderFresh(): boolean {
  return RENDER_HELPERS.every((name) => {
    const built = join(RENDER_OUT, `${name}.js`);
    const source = join(RENDER_SRC, `${name}.ts`);
    if (!existsSync(built)) return false;
    try {
      return (
        statSync(built).mtimeMs >= statSync(source).mtimeMs &&
        !hasTsSpecifier(readFileSync(built, "utf8"))
      );
    } catch {
      return false;
    }
  });
}

function builtRecently(): boolean {
  if (![BUILT_JS, BUILT_TYPES, BUILT_PLUGIN].every((path) => existsSync(path))) return false;
  if (!renderFresh()) return false;
  if (Date.now() - statSync(BUILT_JS).mtimeMs > FRESH_MS) return false;
  return !hasTsSpecifier(readFileSync(BUILT_TYPES, "utf8"));
}

/** Runs `bun run build` once at a time across parallel test files sharing dist/config. */
export function ensureBuilt(): void {
  lockBuild();
  try {
    if (builtRecently()) return;
    const built = run("bun", ["run", "build"], ROOT);
    if (built.status !== 0) throw new Error(`build failed: ${built.output}`);
  } finally {
    rmSync(BUILD_LOCK, { recursive: true, force: true });
  }
}

export function requireFile(path: string): void {
  if (!existsSync(path)) throw new Error(`missing ${path}`);
}
