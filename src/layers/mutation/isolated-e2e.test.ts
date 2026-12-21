import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MutationMetric } from "../../config/report.ts";
import { realExec } from "../../gate/exec.ts";
import { cfg } from "../../gate/testkit.ts";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import type { LayerContext, LayerResult } from "../../gate/types.ts";
import { resolvePackageEntry } from "../../lock/resolve.ts";
import type { RawFinding } from "../../report/findings.ts";
import { writeKitConfig } from "../tests/index.ts";
import { mutationLayer } from "./index.ts";

/**
 * G1 end to end: the real Stryker in an isolated `.bun`-shaped workspace member whose tsconfig extends an ancestor
 * `tsconfig.base.json`. Explicit resolved plugins load where the bare `@stryker-mutator/*` glob cannot, the generated
 * safe tsconfig lets the TypeScript checker and the sandboxed Vitest runner resolve the inherited config, and the
 * repo's own `tsconfig.json` is never written.
 */

const root = resolve(import.meta.dirname, "../../..");
const kitModules = join(root, "node_modules");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The disk rule for a Stryker run: it copies the project, so a machine over 90 % full or under 15 GiB free does not run it. */
function diskProblem(): string | undefined {
  const fs = statfsSync(tmpdir());
  const free = (fs.bavail * fs.bsize) / 2 ** 30;
  const used = 1 - fs.bfree / fs.blocks;
  if (used > 0.9 || free < 15) {
    return `disk blocked for Stryker: ${(used * 100).toFixed(0)} % used, ${free.toFixed(1)} GiB free`;
  }
  return undefined;
}

function put(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

const NESTED_SCOPE = join(
  "node_modules",
  ".bun",
  "@stryker-mutator+core@10.1.1",
  "node_modules",
  "@stryker-mutator",
);

function linkKitModules(modules: string): void {
  for (const name of readdirSync(kitModules)) {
    if (name.startsWith(".") || name === "@stryker-mutator") continue;
    symlinkSync(join(kitModules, name), join(modules, name));
  }
}

function linkScopeShims(scope: string): void {
  for (const name of ["api", "util", "instrumenter", "typescript-checker", "vitest-runner"]) {
    symlinkSync(join(kitModules, "@stryker-mutator", name), join(scope, name));
  }
}

function linkNestedCore(member: string, scope: string): void {
  const nestedScope = join(member, NESTED_SCOPE);
  mkdirSync(nestedScope, { recursive: true });
  cpSync(join(kitModules, "@stryker-mutator", "core"), join(nestedScope, "core"), {
    recursive: true,
  });
  symlinkSync(join(nestedScope, "core"), join(scope, "core"));
}

/**
 * The member's packages as Bun's isolated install lays them out: core is a real directory under `.bun`, whose sibling
 * `@stryker-mutator` folder holds no checker or runner plugins, while both plugins are resolvable from the member's
 * own `node_modules` (and linked next to the core package for Stryker itself).
 */
function linkIsolatedModules(member: string): void {
  const modules = join(member, "node_modules");
  const scope = join(modules, "@stryker-mutator");
  mkdirSync(scope, { recursive: true });
  linkKitModules(modules);
  linkScopeShims(scope);
  linkNestedCore(member, scope);
}

interface Fixture {
  readonly dir: string;
  readonly member: string;
}

function isolatedTree(source: string, test: string): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "webtops-isolated-"));
  dirs.push(dir);
  const member = join(dir, "packages", "registry");
  mkdirSync(join(member, "src"), { recursive: true });
  linkIsolatedModules(member);
  put(
    dir,
    "tsconfig.base.json",
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          noEmit: true,
          allowImportingTsExtensions: true,
          types: [],
        },
      },
      null,
      2,
    )}\n`,
  );
  put(
    member,
    "tsconfig.json",
    `${JSON.stringify({ extends: "../../tsconfig.base.json", include: ["src"] }, null, 2)}\n`,
  );
  put(member, "package.json", JSON.stringify({ name: "registry", private: true, type: "module" }));
  put(member, ".gitignore", "node_modules\n.web-tops\n");
  put(member, "src/add.ts", source);
  put(member, "src/add.test.ts", test);
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base"],
  ]) {
    execFileSync("git", args, { cwd: member, stdio: "ignore" });
  }
  return { dir, member };
}

function contextFor(member: string): LayerContext {
  const outDir = join(member, ".web-tops", "out");
  mkdirSync(join(outDir, "tests"), { recursive: true });
  const wrapper = writeKitConfig(member, join(outDir, "tests"));
  return {
    cwd: member,
    config: cfg({ mutation: { scope: "all", maxSurvivors: 0, timeBudgetMinutes: 30 } }),
    base: "origin/main",
    enforce: "hard",
    env: { PATH: process.env["PATH"] },
    exec: realExec,
    outDir,
    artifacts: new Map([["vitest-config", wrapper]]),
  };
}

function mutationOf(result: LayerResult): MutationMetric {
  const counts = result.metrics?.mutation;
  if (counts === undefined) throw new Error("the mutation run reported no metrics");
  return counts;
}

function survivorsOf(result: LayerResult): readonly RawFinding[] {
  return result.findings.filter((item) => item.rule === "survived" || item.rule === "no-coverage");
}

function checkGreen(result: LayerResult): void {
  expect(result.verdict).toBe("pass");
  const metrics = mutationOf(result);
  expect(metrics.killed).toBeGreaterThan(0);
  expect(metrics.survived).toBe(0);
  expect(metrics.no_coverage).toBe(0);
  expect(survivorsOf(result)).toEqual([]);
}

function checkRed(result: LayerResult): void {
  expect(result.verdict).toBe("fail");
  const metrics = mutationOf(result);
  expect(metrics.killed).toBeGreaterThan(0);
  expect(metrics.survived).toBeGreaterThan(0);
  expect(metrics.no_coverage).toBeGreaterThan(0);
  const survivors = survivorsOf(result);
  expect(survivors.map((item) => item.rule)).toContain("survived");
  expect(survivors.map((item) => item.rule)).toContain("no-coverage");
  expect(survivors.every((item) => item.survivor?.function.includes("untested") === true)).toBe(
    true,
  );
}

function field(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function expectAbsolutePlugins(generated: unknown): void {
  const plugins = field(generated, "plugins");
  expect(Array.isArray(plugins)).toBe(true);
  expect(
    Array.isArray(plugins) &&
      plugins.every((entry) => typeof entry === "string" && isAbsolute(entry)),
  ).toBe(true);
}

function checkGeneratedConfig(member: string, tsconfigPath: string): void {
  const generated: unknown = JSON.parse(
    readFileSync(join(member, ".web-tops/out/mutation/stryker.config.json"), "utf8"),
  );
  expect(field(generated, "plugins")).toEqual([
    resolvePackageEntry(member, "@stryker-mutator/typescript-checker"),
    resolvePackageEntry(member, "@stryker-mutator/vitest-runner"),
  ]);
  expect(JSON.stringify(field(generated, "plugins"))).not.toContain("@stryker-mutator/*");
  expectAbsolutePlugins(generated);
  expect(field(generated, "tsconfigFile")).toBe(".web-tops/out/mutation/tsconfig.json");
  expect(field(generated, "ignorePatterns")).toEqual([
    "/tsconfig.json",
    "/.web-tops/out/mutation/tsconfig.json",
  ]);
  const safe: unknown = JSON.parse(
    readFileSync(join(member, ".web-tops/out/mutation/tsconfig.json"), "utf8"),
  );
  expect(safe).toEqual({ extends: tsconfigPath.split("\\").join("/") });
}

function checkIsolatedLayout(member: string): void {
  const nestedScope = join(member, NESTED_SCOPE);
  expect(readdirSync(nestedScope)).toEqual(["core"]);
  expect(realpathSync(join(member, "node_modules/@stryker-mutator/core"))).toBe(
    realpathSync(join(nestedScope, "core")),
  );
}

const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const COVERED_TEST = [
  'import { expect, it } from "vitest";',
  'import { add } from "./add.ts";',
  'it("adds", () => { expect(add(1, 2)).toBe(3); });',
  "",
].join("\n");
const COVERED_SOURCE = "export const add = (a: number, b: number): number => a + b;\n";

describe.skipIf(insideStryker)(
  "G1 isolated Bun layout + inherited tsconfig with the real Stryker",
  () => {
    it(
      "loads resolved plugins, kills the covered mutant with 0 survived, and leaves the repo tsconfig byte-identical",
      async () => {
        const blocked = diskProblem();
        expect(blocked, blocked).toBeUndefined();
        const { dir, member } = isolatedTree(COVERED_SOURCE, COVERED_TEST);
        const tsconfigPath = join(member, "tsconfig.json");
        const basePath = join(dir, "tsconfig.base.json");
        const tsconfigBefore = readFileSync(tsconfigPath, "utf8");
        const baseBefore = readFileSync(basePath, "utf8");
        checkIsolatedLayout(member);

        const result = await mutationLayer.run(contextFor(member));
        checkGreen(result);
        checkGeneratedConfig(member, tsconfigPath);
        expect(readFileSync(tsconfigPath, "utf8")).toBe(tsconfigBefore);
        expect(readFileSync(basePath, "utf8")).toBe(baseBefore);
      },
      REAL_TOOL_TIMEOUT * 4,
    );

    it(
      "fails the red plant of an uncovered function in the same isolated workspace, with survived and no-coverage survivors",
      async () => {
        const blocked = diskProblem();
        expect(blocked, blocked).toBeUndefined();
        const source = `${COVERED_SOURCE}export const untested = (a: number, b: number): number => a - b;\n`;
        const { dir, member } = isolatedTree(source, COVERED_TEST);
        const tsconfigPath = join(member, "tsconfig.json");
        const tsconfigBefore = readFileSync(tsconfigPath, "utf8");

        const result = await mutationLayer.run(contextFor(member));
        checkRed(result);
        expect(readFileSync(tsconfigPath, "utf8")).toBe(tsconfigBefore);
        expect(readFileSync(join(dir, "tsconfig.base.json"), "utf8")).toContain("strict");
      },
      REAL_TOOL_TIMEOUT * 4,
    );
  },
);
