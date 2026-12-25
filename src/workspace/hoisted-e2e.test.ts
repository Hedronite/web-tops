import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PROTOCOL } from "../config/protocol.ts";

const KIT = resolve(import.meta.dirname, "../..");
const MAIN = join(KIT, "src", "cli", "main.ts");
const EXAMPLE = join(KIT, "examples", "node-service");
const CACHE_ENTRIES = new Set([".vitest-cache", ".vitest-cache-kit", ".vite", ".vite-temp"]);
const NODE_RANGE = "^22.23.4 || ^24.15.0 || >=26";
const EX_CONFIGS = [
  "eslint.config.js",
  "prettier.config.js",
  ".prettierignore",
  ".secretlintrc.json",
  "knip.json",
  ".dependency-cruiser.cjs",
  "vitest.config.ts",
  "tsconfig.json",
];

const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-hoisted-e2e-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function whichBun(): string {
  const found = spawnSync("which", ["bun"], { encoding: "utf8" });
  const path = found.stdout.trim();
  if (found.status !== 0 || path === "") throw new Error("bun is not on PATH");
  return path;
}

function git(cwd: string, args: readonly string[]): void {
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=VirtualMachinist",
      "-c",
      "user.email=252028890+VirtualMachinist@users.noreply.github.com",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: process.env,
    },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

interface Result {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface Fixture {
  readonly root: string;
  readonly shim: string;
  readonly bun: string;
  readonly members: readonly string[];
}

function memberPackage(name: string): string {
  return `${JSON.stringify(
    {
      name,
      version: "0.0.0",
      private: true,
      license: "MIT OR Apache-2.0",
      type: "module",
      engines: { node: NODE_RANGE },
      scripts: {
        typecheck: "tsc -b --noEmit",
        lint: "eslint .",
        test: "vitest run --coverage --sequence.shuffle",
        "format:check": "prettier --check .",
      },
      devDependencies: {
        "@eslint-community/eslint-plugin-eslint-comments": "4.8.1",
        "@eslint/js": "10.0.1",
        "@types/node": "24.19.2",
        "@vitest/coverage-v8": "5.1.0",
        "@vitest/eslint-plugin": "1.6.28",
        "dependency-cruiser": "18.8.0",
        eslint: "10.15.0",
        knip: "6.45.1",
        prettier: "3.10.1",
        secretlint: "14.0.1",
        typescript: "6.0.3",
        "typescript-eslint": "8.73.0",
        vitest: "5.1.0",
      },
    },
    null,
    2,
  )}\n`;
}

function buildFixture(): Fixture {
  const bun = whichBun();
  const root = tempDir();
  const shim = join(root, "shim");
  mkdirSync(shim, { recursive: true });
  const shimBun = join(shim, "bun");
  writeFileSync(
    shimBun,
    `#!/bin/sh\nif [ "$1" = "install" ]; then exit 0; fi\nif [ "$1" = "audit" ]; then printf '{}\\n'; exit 0; fi\nexec "${bun}" "$@"\n`,
  );
  chmodSync(shimBun, 0o755);
  put(
    root,
    "package.json",
    JSON.stringify({
      name: "hoisted-root",
      version: "0.0.0",
      private: true,
      type: "module",
      workspaces: ["packages/*"],
    }),
  );
  put(
    root,
    "web-tops.yaml",
    `protocol: "${PROTOCOL}"\nversion: "0.0.0"\npackage: hoisted-root\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`,
  );
  put(root, ".gitignore", "node_modules/\n.web-tops/\ndist/\ncoverage/\n");
  put(root, "bun.lock", "{}\n");
  const modules = join(root, "node_modules");
  mkdirSync(join(modules, "@hedronite"), { recursive: true });
  const kitModules = join(KIT, "node_modules");
  for (const entry of readdirSync(kitModules).filter((name) => !CACHE_ENTRIES.has(name))) {
    if (entry === "@hedronite") continue;
    symlinkSync(join(kitModules, entry), join(modules, entry));
  }
  symlinkSync(KIT, join(modules, "@hedronite", "web-tops"));
  const members = ["a", "b"].map((letter) => {
    const name = `member-${letter}`;
    const dir = join(root, "packages", letter);
    mkdirSync(join(dir, "src"), { recursive: true });
    for (const file of EX_CONFIGS) cpSync(join(EXAMPLE, file), join(dir, file));
    cpSync(join(EXAMPLE, "src"), join(dir, "src"), { recursive: true });
    put(dir, "package.json", memberPackage(name));
    const yaml = readFileSync(join(EXAMPLE, "web-tops.yaml"), "utf8").replace(
      "node-service-example",
      name,
    );
    put(dir, "web-tops.yaml", yaml);
    put(dir, "bun.lock", "{}\n");
    put(dir, "web-tops.lock", `webtops: 0.6.0\nnode: "${NODE_RANGE}"\n`);
    return dir;
  });
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "fixture"]);
  return { root, shim, bun, members };
}

function cli(
  fixture: Fixture,
  cwd: string,
  args: readonly string[],
  extraPath: readonly string[] = [],
): Result {
  const path = [fixture.shim, ...extraPath, process.env["PATH"] ?? ""].join(":");
  const result = spawnSync(fixture.bun, [MAIN, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: path,
      CI: "true",
      GITHUB_ACTIONS: "true",
      WEBTOPS_GATE_ROOTS: "/tmp/outer",
    },
    timeout: 240_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function expectCli(fixture: Fixture, cwd: string, args: readonly string[]): Result {
  const result = cli(fixture, cwd, args);
  if (result.status !== 0) {
    throw new Error(
      `webtops ${args.join(" ")} exited ${String(result.status)}\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result;
}

function checkHoistedLocks(fixture: Fixture): void {
  for (const member of fixture.members) {
    const updated = expectCli(fixture, member, ["lock", "--update"]);
    expect(updated.stdout).toContain("(new)");
    expectCli(fixture, member, ["lock", "--verify"]);
  }
}

function expectHoistedCoverage(member: string): void {
  const lcov = join(member, ".web-tops", "out", "tests", "coverage", "lcov.info");
  const coverageJson = join(member, ".web-tops", "out", "tests", "coverage", "coverage-final.json");
  expect(existsSync(lcov)).toBe(true);
  expect(existsSync(coverageJson)).toBe(true);
  expect(readFileSync(lcov, "utf8")).toContain("SF:src/input.ts");
  expect(JSON.parse(readFileSync(coverageJson, "utf8"))).toBeTypeOf("object");
  const modules = join(member, "node_modules");
  if (existsSync(modules)) {
    const created = readdirSync(modules);
    expect(created).not.toContain("vitest");
    expect(created).not.toContain("typescript");
  }
}

function missingToolRedPlant(fixture: Fixture, member: string): void {
  const hidden = join(fixture.root, "node_modules", ".typescript-hidden");
  renameSync(join(fixture.root, "node_modules", "typescript"), hidden);
  const fakeBin = join(fixture.root, "fake-bin");
  const marker = join(fixture.root, "fake-tsc-ran");
  mkdirSync(fakeBin, { recursive: true });
  const fakeTsc = join(fakeBin, "tsc");
  writeFileSync(fakeTsc, `#!/bin/sh\nprintf ran > "${marker}"\nexit 0\n`);
  chmodSync(fakeTsc, 0o755);
  const red = cli(fixture, member, ["gate", "--max-tier", "1", "--only", "hygiene"], [fakeBin]);
  expect(red.status).not.toBe(0);
  expect(`${red.stdout}${red.stderr}`).toContain(
    "tsc is not installed in node_modules (package typescript)",
  );
  expect(existsSync(marker)).toBe(false);
  const lockRed = cli(fixture, member, ["lock", "--verify"], [fakeBin]);
  expect(lockRed.status).toBe(2);
  expect(lockRed.stderr).toContain("typescript: locked 6.0.3, not installed");
  renameSync(hidden, join(fixture.root, "node_modules", "typescript"));
}

function expectMemberLawRefusal(member: string, rule: string): void {
  const report = readFileSync(join(member, ".web-tops", "report.json"), "utf8");
  expect(report).toContain(`"rule": "${rule}"`);
  expect(report).toContain('"verdict": "refuse"');
}

/** Real CLI E2E only: never runs inside Stryker workers or scope-coverage probing. */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const scopeCoverage = process.env["WEBTOPS_SCOPE_COVERAGE"] === "1";

describe.skipIf(insideStryker || scopeCoverage)("real hoisted multi-package CLI E2E", () => {
  it("gates lock, hygiene, tests+v8 coverage, laws, and the workspace conductor from root-only tools", () => {
    const fixture = buildFixture();
    const [a, b] = fixture.members;
    if (a === undefined || b === undefined) throw new Error("missing members");
    expect(realpathSync(fixture.root).startsWith(`${realpathSync(KIT)}${sep}`)).toBe(false);
    expect(existsSync(join(a, "node_modules"))).toBe(false);
    expect(existsSync(join(b, "node_modules"))).toBe(false);

    checkHoistedLocks(fixture);
    git(fixture.root, ["add", "."]);
    git(fixture.root, ["commit", "-q", "-m", "lock from root-hoisted tools"]);

    expectCli(fixture, a, ["gate", "--max-tier", "1", "--only", "hygiene"]);
    const covered = expectCli(fixture, a, ["gate", "--max-tier", "1", "--only", "coverage"]);
    expect(covered.stdout).toContain("coverage");
    expectHoistedCoverage(a);
    expectCli(fixture, a, ["gate", "--max-tier", "1", "--only", "laws"]);

    missingToolRedPlant(fixture, a);

    const rootResult = expectCli(fixture, fixture.root, ["gate", "--max-tier", "1"]);
    expect(rootResult.stdout).toContain("gate passed");
    expect(existsSync(join(fixture.root, ".web-tops", "report.json"))).toBe(true);

    const lockfile = join(fixture.root, "bun.lock");
    const hiddenLockfile = join(fixture.root, ".bun.lock.hidden");
    git(fixture.root, ["rm", "--cached", "-q", "bun.lock"]);
    const untrackedLock = cli(fixture, fixture.root, ["gate", "--max-tier", "1", "--only", "laws"]);
    git(fixture.root, ["add", "bun.lock"]);
    expect(untrackedLock.status).not.toBe(0);
    expectMemberLawRefusal(a, "lockfile-missing");

    renameSync(lockfile, hiddenLockfile);
    const missingLock = cli(fixture, fixture.root, ["gate", "--max-tier", "1", "--only", "laws"]);
    renameSync(hiddenLockfile, lockfile);
    expect(missingLock.status).not.toBe(0);
    expectMemberLawRefusal(a, "lockfile-missing");
  }, 300_000);
});
