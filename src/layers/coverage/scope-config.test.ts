import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cfg, noExec } from "../../gate/testkit.ts";
import type { GateConfig, LayerContext } from "../../gate/types.ts";
import { readProfile } from "./index.ts";
import { parseRecords } from "./lcov.ts";
import { COVERAGE_INCLUDE, excludesOf, inConfiguredScope, includesOf, inScope } from "./scope.ts";

function configWith(include?: readonly string[]): GateConfig {
  const base = cfg({
    coverage: {
      exclude: [{ glob: "gen/**", reason: "generated" }],
      ...(include === undefined ? {} : { include }),
    },
  });
  if (include !== undefined) return base;
  const coverage = { ...base.coverage };
  delete coverage.include;
  return { ...base, coverage };
}

describe("configured coverage includes", () => {
  it("defaults to the class source glob and otherwise returns the configured list", () => {
    expect(includesOf(configWith())).toEqual([COVERAGE_INCLUDE]);
    expect(includesOf(configWith(["lib/**/*.ts", "tools/**/*.ts"]))).toEqual([
      "lib/**/*.ts",
      "tools/**/*.ts",
    ]);
  });

  it("uses includes and excludes together in inScope and inConfiguredScope", () => {
    const defaultConfig = configWith();
    expect(inConfiguredScope(defaultConfig, "src/a.ts")).toBe(true);
    expect(inConfiguredScope(defaultConfig, "lib/a.ts")).toBe(false);
    const lib = configWith(["lib/**/*.ts"]);
    expect(inConfiguredScope(lib, "lib/a.ts")).toBe(true);
    expect(inConfiguredScope(lib, "src/a.ts")).toBe(false);
    expect(inConfiguredScope(lib, "lib/gen/a.ts")).toBe(true);
    expect(inScope("gen/a.ts", excludesOf(lib), includesOf(lib))).toBe(false);
    expect(inScope("gen/a.ts", ["gen/**"], ["gen/**"])).toBe(false);
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("configured coverage scope with several globs and layer profiles", () => {
  it("treats any matching include as in scope and retains all default excludes", () => {
    expect(inScope("lib/a.ts", [], ["none/**", "lib/**"])).toBe(true);
    expect(inScope("lib/a.ts", [], ["none/**", "other/**"])).toBe(false);
    const excludes = excludesOf(configWith());
    expect(excludes).toContain("**/.astro/**");
    expect(excludes).toContain("**/.*rc.*");
  });

  it("reports missing and empty LCOV files with their shown path and file field", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-scope-profile-"));
    dirs.push(dir);
    const context = (path: string): LayerContext => ({
      cwd: dir,
      config: cfg(),
      base: "main",
      enforce: "hard",
      env: {},
      exec: noExec,
      outDir: join(dir, ".web-tops", "out"),
      artifacts: new Map([["lcov", path]]),
    });
    const missing = readProfile(context(join(dir, "missing.info")), join(dir, "missing.info"));
    if (!("findings" in missing)) throw new Error("expected missing profile failure");
    expect(missing.findings[0]).toMatchObject({
      rule: "lcov-missing",
      message: "missing.info does not exist",
      file: "missing.info",
    });
    const path = join(dir, "empty.info");
    writeFileSync(path, "TN:\nSF:src/excluded.ts\nDA:1,0\nLF:0\nLH:0\nend_of_record\n");
    const empty = readProfile(context(path), path);
    if (!("findings" in empty)) throw new Error("expected empty profile failure");
    expect(empty.findings[0]).toMatchObject({
      rule: "lcov-empty",
      message: "empty.info holds no instrumented lines in scope",
      file: "empty.info",
    });
  });
});

describe("LCOV parsing boundaries reached by coverage scope", () => {
  it("trims the SF line and only splits records on an SF prefix at line start", () => {
    const records = parseRecords("note SF:fake.ts\nSF:  src/a.ts  \nLF:1\nLH:1\nend_of_record\n");
    expect(records).toEqual([{ file: "src/a.ts", found: 1, hit: 1 }]);
  });
});
