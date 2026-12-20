import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import { isRecord, parseJson } from "../hygiene/tooling.ts";
import { SOURCE, realProject, type Project } from "./testkit.ts";

const SRC = resolve(import.meta.dirname, "../..");
const from = (path: string): string => JSON.stringify(pathToFileURL(join(SRC, path)).href);

const CHILD = [
  'import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";',
  'import { join, relative } from "node:path";',
  `import { realExec } from ${from("gate/exec.ts")};`,
  `import { cfg } from ${from("gate/testkit.ts")};`,
  `import { kitOf, testsLayer } from ${from("layers/tests/index.ts")};`,
  `import { runJoin, runShard } from ${from("layers/tests/modes.ts")};`,
  "const [, , cwd, scenario] = process.argv;",
  'const outDir = join(cwd, ".web-tops", "out");',
  "mkdirSync(outDir, { recursive: true });",
  "function configFor() {",
  '  if (scenario === "root") {',
  '    return cfg({ tests: { shuffle: true }, coverage: { linesFloor: 85, include: ["*.ts"], exclude: [] } });',
  "  }",
  '  if (scenario === "non-src") {',
  '    return cfg({ tests: { shuffle: true, include: ["test/**/*.ts"] }, coverage: { linesFloor: 85, include: ["lib/**/*.ts"], exclude: [] } });',
  "  }",
  '  if (scenario === "excluded") {',
  '    return cfg({ tests: { shuffle: true, exclude: ["src/**/*.spec.ts"] }, coverage: { linesFloor: 85, include: ["src/**/*.{ts,tsx}"], exclude: [] } });',
  "  }",
  '  return cfg({ tests: { shuffle: true, include: ["test/**/*.ts"], exclude: ["test/skip.spec.ts"] }, coverage: { linesFloor: 85, include: ["lib/**/*.ts"], exclude: [] } });',
  "}",
  'const ctx = { cwd, config: configFor(), base: "origin/main", enforce: "hard", env: { PATH: process.env.PATH }, exec: realExec, outDir, artifacts: new Map() };',
  'const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));',
  "function summarize(result) {",
  '  const failed = result.findings.filter((finding) => finding.verdict === "fail").map((finding) => finding.rule);',
  '  const json = result.artifacts["vitest-json"];',
  "  const tests = json !== undefined && existsSync(json)",
  "    ? Object.fromEntries(readJson(json).testResults.map((file) => [relative(realpathSync(cwd), file.name), file.status]))",
  "    : {};",
  '  const lcov = result.artifacts["lcov"];',
  "  const sf = lcov !== undefined && existsSync(lcov)",
  '    ? readFileSync(lcov, "utf8").split("\\n").filter((line) => line.startsWith("SF:")).map((line) => line.slice(3))',
  "    : [];",
  "  return { verdict: result.verdict, rules: failed, tests, sf };",
  "}",
  'if (scenario !== "shard") {',
  "  process.stdout.write(JSON.stringify(summarize(await testsLayer.run(ctx))));",
  "} else {",
  '  const downloads = join(outDir, "downloads");',
  "  const assigned = [];",
  "  for (let index = 1; index <= 2; index += 1) {",
  "    const result = await runShard(ctx, kitOf(ctx), { index, count: 2 });",
  '    if (result.verdict === "fail") throw new Error(JSON.stringify(result.findings));',
  '    const folder = join(outDir, "tests", "shard");',
  '    const partial = readJson(join(folder, "tests-partial.json"));',
  "    assigned.push(partial.assigned);",
  '    cpSync(folder, join(downloads, "s" + String(index)), { recursive: true });',
  "  }",
  "  const joined = await runJoin(ctx, kitOf(ctx), downloads);",
  "  process.stdout.write(JSON.stringify({ assigned, joined: summarize(joined) }));",
  "}",
].join("\n");

const projects: Project[] = [];

afterEach(() => {
  for (const item of projects.splice(0)) item.project.cleanup();
});

function child(files: Record<string, string>, scenario: string): Record<string, unknown> {
  const item = realProject(files);
  projects.push(item);
  mkdirSync(join(item.project.dir, ".web-tops"), { recursive: true });
  const path = join(item.project.dir, ".web-tops", "scope-e2e-child.mjs");
  writeFileSync(path, CHILD);
  const run = spawnSync("bun", [path, item.project.dir, scenario], {
    encoding: "utf8",
    timeout: REAL_TOOL_TIMEOUT,
    env: process.env,
  });
  expect(run.status, run.stderr).toBe(0);
  const out = parseJson(run.stdout);
  if (!isRecord(out)) throw new Error("child output is not an object");
  return out;
}

const PASSING = (target: string): string =>
  `import { expect, it } from "vitest";\nimport { add } from ${JSON.stringify(target)};\nit("adds", () => { expect(add(2, 3)).toBe(5); });\n`;
const FAILING =
  'import { expect, it } from "vitest";\nit("fails", () => { expect(1).toBe(2); });\n';
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

describe.skipIf(insideStryker)("G3b configured scope real-Vitest E2E", () => {
  it("gates a root-only package with coverage include at the root", () => {
    const out = child({ "a.ts": SOURCE, "a.test.ts": PASSING("./a.ts") }, "root");
    expect(out).toMatchObject({
      verdict: "pass",
      rules: [],
      tests: { "a.test.ts": "passed" },
      sf: ["a.ts"],
    });
  });

  it("gates a non-src package with test/ include and non-src coverage include", () => {
    const out = child(
      {
        "lib/math.ts": SOURCE,
        "test/check.ts": PASSING("../lib/math.ts"),
      },
      "non-src",
    );
    expect(out).toMatchObject({
      verdict: "pass",
      rules: [],
      tests: { "test/check.ts": "passed" },
      sf: ["lib/math.ts"],
    });
  });

  it("excludes a co-located failing spec and a node_modules test via configured excludes", () => {
    const out = child(
      {
        "src/a.ts": SOURCE,
        "src/a.test.ts": PASSING("./a.ts"),
        "src/foo.spec.ts": FAILING,
        "node_modules/broken/broken.test.ts": FAILING,
      },
      "excluded",
    );
    expect(out).toMatchObject({
      verdict: "pass",
      rules: [],
      tests: { "src/a.test.ts": "passed" },
      sf: ["src/a.ts"],
    });
  });

  it("honors test include/exclude through sharded lists and the join", () => {
    const out = child(
      {
        "lib/math.ts": SOURCE,
        "test/one.ts": PASSING("../lib/math.ts"),
        "test/two.ts": PASSING("../lib/math.ts"),
        "test/skip.spec.ts": FAILING,
      },
      "shard",
    );
    const assigned = Array.isArray(out["assigned"]) ? out["assigned"] : [];
    expect(assigned.flat().sort()).toEqual(["test/one.ts", "test/two.ts"]);
    expect(out["joined"]).toMatchObject({
      verdict: "pass",
      rules: [],
      sf: ["lib/math.ts"],
    });
  });
});
