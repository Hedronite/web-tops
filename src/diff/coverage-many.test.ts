import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Exec, ExecOptions } from "../gate/types.ts";
import { DEFAULT_COVERAGE_EXCLUDES } from "../layers/coverage/scope.ts";
import { vitestCoverageOf, vitestCoverageOfMany } from "./coverage.ts";

const REPORT = {
  "src/a.ts": {
    fnMap: { 0: { loc: { start: { line: 1 }, end: { line: 3 } } } },
    f: { 0: 1 },
  },
};

/** An exec that writes the report for a run that exits 0, and keeps the arguments of every run. */
function stamped(log: string[][], code = 0): Exec {
  return (command, args) => {
    const flag = args.find((arg) => arg.startsWith("--coverage.reportsDirectory="));
    const out = flag?.slice("--coverage.reportsDirectory=".length) ?? "";
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "coverage-final.json"), JSON.stringify(REPORT));
    log.push([command, ...args]);
    return Promise.resolve({ code, stdout: "", stderr: "" });
  };
}

function fixtureRoot(): string {
  const dir = tempDir("wt-cov-root-");
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(dir, "node_modules", ".bin", "vitest"), "#!/bin/sh\n");
  return dir;
}

/** Runs one coverage with the given Playwright path in the process environment, and returns the options it ran with. */
async function coverageOptionsWith(
  browserPath: string | undefined,
): Promise<ExecOptions | undefined> {
  if (browserPath === undefined) delete process.env["PLAYWRIGHT_BROWSERS_PATH"];
  else process.env["PLAYWRIGHT_BROWSERS_PATH"] = browserPath;
  const seen: ExecOptions[] = [];
  const exec: Exec = (_command, _args, options) => {
    if (options !== undefined) seen.push(options);
    return Promise.resolve({ code: 0, stdout: "", stderr: "" });
  };
  await vitestCoverageOfMany(["src/a.test.ts"], { cwd: fixtureRoot(), exec });
  expect(seen).toHaveLength(1);
  return seen[0];
}

const dirs: string[] = [];
const originalBrowserPath = process.env["PLAYWRIGHT_BROWSERS_PATH"];

afterEach(() => {
  if (originalBrowserPath === undefined) delete process.env["PLAYWRIGHT_BROWSERS_PATH"];
  else process.env["PLAYWRIGHT_BROWSERS_PATH"] = originalBrowserPath;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("vitestCoverageOfMany", () => {
  it("runs Vitest once on every file it is given, and reads one map", async () => {
    const log: string[][] = [];
    const map = await vitestCoverageOfMany(["src/a.test.ts", "src/b.test.ts"], {
      cwd: fixtureRoot(),
      exec: stamped(log),
    });
    expect(log).toHaveLength(1);
    const args = log[0] ?? [];
    expect(args.slice(1, 4)).toEqual(["run", "src/a.test.ts", "src/b.test.ts"]);
    expect(map?.get("src/a.ts")).toEqual([{ start: 1, end: 3, hits: 1 }]);
  });

  it("gives the gate's own options and nothing else, then the extra arguments it is given", async () => {
    const log: string[][] = [];
    await vitestCoverageOfMany(["src/a.test.ts", "src/b.test.ts"], {
      cwd: fixtureRoot(),
      exec: stamped(log),
    });
    const plain = (log[0] ?? []).slice(1);
    expect(plain).toHaveLength(9 + DEFAULT_COVERAGE_EXCLUDES.length);
    expect(plain.filter((arg) => arg.startsWith("--coverage.exclude="))).toEqual(
      DEFAULT_COVERAGE_EXCLUDES.map((glob) => `--coverage.exclude=${glob}`),
    );
    await vitestCoverageOfMany(["src/a.test.ts"], {
      cwd: fixtureRoot(),
      exec: stamped(log),
      exclude: ["gen/**"],
      args: ["--reporter=dot"],
    });
    const extra = (log[1] ?? []).slice(1);
    expect(extra.at(-1)).toBe("--reporter=dot");
    expect(extra).toContain("--coverage.exclude=gen/**");
    expect(extra).toHaveLength(9 + DEFAULT_COVERAGE_EXCLUDES.length - 1 + 2);
  });

  it("is undefined, not a failure, when the run took its own directory away", async () => {
    const exec: Exec = (_command, args) => {
      const flag = args.find((arg) => arg.startsWith("--coverage.reportsDirectory=")) ?? "";
      rmSync(flag.slice("--coverage.reportsDirectory=".length), { recursive: true, force: true });
      return Promise.resolve({ code: 1, stdout: "", stderr: "" });
    };
    expect(
      await vitestCoverageOfMany(["src/a.test.ts"], { cwd: fixtureRoot(), exec }),
    ).toBeUndefined();
  });

  it("is undefined when the run fails, whichever file is the cause", async () => {
    const map = await vitestCoverageOfMany(["src/a.test.ts", "src/b.test.ts"], {
      cwd: fixtureRoot(),
      exec: stamped([], 1),
    });
    expect(map).toBeUndefined();
  });

  it("is, for one file, the run of that file alone", async () => {
    const log: string[][] = [];
    await vitestCoverageOf("src/a.test.ts", { cwd: fixtureRoot(), exec: stamped(log) });
    expect((log[0] ?? []).slice(1, 3)).toEqual(["run", "src/a.test.ts"]);
    expect((log[0] ?? []).filter((arg) => arg.endsWith(".test.ts"))).toEqual(["src/a.test.ts"]);
  });

  it("writes an isolated module cache in its temporary output and removes it after the run", async () => {
    const projectDir = tempDir("wt-cov-project-");
    mkdirSync(join(projectDir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(projectDir, "node_modules", ".bin", "vitest"), "#!/bin/sh\n");
    writeFileSync(
      join(projectDir, "vitest.config.ts"),
      'export default { test: { fsModuleCachePath: "node_modules/.vitest-cache" } };\n',
    );
    let configText = "";
    let configPath = "";
    const exec: Exec = (_command, args) => {
      const flag = args.find((arg) => arg.startsWith("--config=")) ?? "";
      configPath = flag.slice("--config=".length);
      configText = readFileSync(configPath, "utf8");
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    };
    await vitestCoverageOfMany(["src/a.test.ts"], { cwd: projectDir, exec });
    const out = dirname(configPath);
    const cache = join(out, "module-cache");
    expect(configText).toContain(`const cachePath = ${JSON.stringify(cache)};`);
    expect(configText).toContain("fsModuleCachePath: cachePath");
    expect(configText).not.toContain("node_modules/.vitest-cache");
    expect(existsSync(out)).toBe(false);
  });

  it("passes the scope marker and no Playwright path in every host state, keeping the rest of env", async () => {
    const missing = join(tempDir("wt-cov-missing-"), "browsers");
    const populated = tempDir("wt-cov-populated-");
    writeFileSync(join(populated, "chromium-1234"), "");
    for (const state of [undefined, missing, populated]) {
      const env = (await coverageOptionsWith(state))?.env ?? {};
      expect(env["WEBTOPS_SCOPE_COVERAGE"]).toBe("1");
      expect(env["PLAYWRIGHT_BROWSERS_PATH"]).toBeUndefined();
      expect(Object.keys(env)).not.toContain("PLAYWRIGHT_BROWSERS_PATH");
      expect(env["PATH"]).toBe(process.env["PATH"]);
    }
  });
});
