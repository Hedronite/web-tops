import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import { arrayOf, isRecord, parseJson } from "../hygiene/tooling.ts";
import { SOURCE, realProject, type Project } from "./testkit.ts";

/**
 * What the shard and join runs assume of a real Vitest, run in a child process: it leaves the files they read, a merge
 * counts unimported sources and refuses another Vitest's blob, and a seed replays a shard's order. The layer's own
 * logic is held by `modes.test.ts`, over a fake.
 */

const SRC = resolve(import.meta.dirname, "../..");

const from = (path: string): string => JSON.stringify(pathToFileURL(join(SRC, path)).href);

/** Script text, not a source file, which coverage and mutation would hold as part of the product. */
const CHILD = `
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { realExec } from ${from("gate/exec.ts")};
import { cfg } from ${from("gate/testkit.ts")};
import { kitOf } from ${from("layers/tests/index.ts")};
import { runJoin, runShard } from ${from("layers/tests/modes.ts")};

const [, , cwd, scenario] = process.argv;
const DOWNLOADS = ".web-tops/shard-tests";
const outDir = join(cwd, ".web-tops", "out");
const context = () => ({
  cwd,
  config: cfg({ tests: { shuffle: true }, coverage: { linesFloor: 85, exclude: [] } }),
  base: "origin/main",
  enforce: "hard",
  env: { PATH: process.env.PATH },
  exec: realExec,
  outDir,
  artifacts: new Map(),
});
const shard = async (index, count) => {
  const at = context();
  const result = await runShard(at, kitOf(at), { index, count });
  const folder = join(outDir, "tests", "shard");
  if (existsSync(folder)) cpSync(folder, join(cwd, DOWNLOADS, "s" + index), { recursive: true });
  return result;
};
const join_ = async () => {
  const at = context();
  const result = await runJoin(at, kitOf(at), DOWNLOADS);
  const json = result.artifacts["vitest-json"];
  const lcov = result.artifacts["lcov"];
  return {
    verdict: result.verdict,
    rules: result.findings.map((one) => one.rule),
    total: json === undefined ? null : JSON.parse(readFileSync(json, "utf8")).numTotalTests,
    lcov: lcov === undefined ? "" : readFileSync(lcov, "utf8"),
  };
};
const out = {};
if (scenario === "replay") {
  const first = await shard(1, 1);
  const log = join(cwd, "order.log");
  out.ran = readFileSync(log, "utf8");
  rmSync(log);
  const replay = spawnSync(
    "node",
    ["node_modules/vitest/vitest.mjs", "run", "--config=.web-tops/out/tests/vitest.shard.config.mjs", "--sequence.shuffle", "--sequence.seed", String(first.seed)],
    { cwd, encoding: "utf8", env: { PATH: process.env.PATH } },
  );
  out.status = replay.status;
  out.replayed = readFileSync(log, "utf8");
} else {
  const count = scenario === "empty" ? 4 : 2;
  for (let index = 1; index <= count; index += 1) await shard(index, count);
  out.joined = await join_();
  if (scenario === "pass") {
    // A blob of another Vitest still carries its coverage, and the merge refuses it.
    const blob = join(cwd, DOWNLOADS, "s2", "blob-2.json");
    const table = JSON.parse(readFileSync(blob, "utf8"));
    table[Number(table[0][0])] = "0.0.0";
    writeFileSync(blob, JSON.stringify(table));
    out.foreign = await join_();
  }
}
process.stdout.write(JSON.stringify(out));
`;

const projects: Project[] = [];

afterEach(() => {
  for (const item of projects.splice(0)) item.project.cleanup();
});

const spec = (name: string): string =>
  `import { expect, it } from "vitest";\nimport { add } from "./a.ts";\nit("${name}", () => { expect(add(1, 2)).toBe(3); });\n`;

function child(files: Record<string, string>, scenario: string): Record<string, unknown> {
  const item = realProject(files);
  projects.push(item);
  mkdirSync(join(item.project.dir, ".web-tops"), { recursive: true });
  const path = join(item.project.dir, ".web-tops", "real-child.mjs");
  writeFileSync(path, CHILD);
  const run = spawnSync("bun", [path, item.project.dir, scenario], {
    encoding: "utf8",
    timeout: REAL_TOOL_TIMEOUT,
  });
  expect(run.status, run.stderr).toBe(0);
  const out = parseJson(run.stdout);
  return isRecord(out) ? out : {};
}

const FILES = {
  "src/a.ts": SOURCE,
  "src/unimported.ts": "export const idle = (n: number): number => n + 1;\n",
  "src/one.test.ts": spec("one"),
  "src/two.test.ts": spec("two"),
  "src/three.test.ts": spec("three"),
};

const recordOf = (lcov: unknown, file: string): string =>
  String(lcov)
    .split("end_of_record")
    .find((record) => record.includes(`SF:${file}\n`)) ?? "";

const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

// A child process kills no mutant, so Stryker has nothing to gain from these.
describe.skipIf(insideStryker)("what the shard and join runs assume of Vitest", () => {
  it(
    "leaves what the join reads, counts unimported sources, and refuses another Vitest's blob",
    () => {
      const { joined, foreign } = child(FILES, "pass");
      expect(joined).toMatchObject({ verdict: "pass", rules: [], total: 3 });
      const lcov = isRecord(joined) ? joined["lcov"] : "";
      expect(recordOf(lcov, "src/a.ts")).toContain("DA:1,");
      expect(recordOf(lcov, "src/unimported.ts")).toContain("LH:0");
      expect(foreign).toMatchObject({ verdict: "fail", rules: ["vitest-failed"], lcov: "" });
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "joins shards of which some had no file to run",
    () => {
      const { joined } = child({ "src/a.ts": SOURCE, "src/one.test.ts": spec("one") }, "empty");
      expect(joined).toMatchObject({ verdict: "pass", rules: [], total: 1 });
      expect(arrayOf([isRecord(joined) ? joined["lcov"] : ""])[0]).toContain("SF:src/a.ts");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "replays a shard: the same files and seed run in the same order again",
    () => {
      const names = ["a1", "b2", "c3", "d4", "e5", "f6"];
      const logged = (name: string): string =>
        `import { appendFileSync } from "node:fs";\nimport { it } from "vitest";\nit("${name}", () => { appendFileSync("order.log", "${name} "); });\n`;
      const out = child(
        {
          "src/a.ts": SOURCE,
          // One worker, so that the order the files start in is the order they run in.
          "vitest.config.mjs": "export default { test: { maxWorkers: 1 } };\n",
          ...Object.fromEntries(names.map((name) => [`src/${name}.test.ts`, logged(name)])),
        },
        "replay",
      );
      expect(out["status"]).toBe(0);
      expect(String(out["ran"]).trim().split(" ").sort()).toEqual(names);
      expect(out["replayed"]).toBe(out["ran"]);
    },
    REAL_TOOL_TIMEOUT,
  );
});
