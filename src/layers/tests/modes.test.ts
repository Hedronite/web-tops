import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { realExec } from "../../gate/exec.ts";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import type { Exec, LayerResult } from "../../gate/types.ts";
import { arrayOf, parseJson } from "../hygiene/tooling.ts";
import { kitOf, writeKitConfig } from "./index.ts";
import { runJoin, runShard } from "./modes.ts";
import { parsePartial, type TestsPartial } from "./partial.ts";
import { vitestNodeUrl, writeShardConfig } from "./shard-config.ts";
import { SOURCE, contextFor, realProject, rulesOf, type Project } from "./testkit.ts";

const projects: Project[] = [];

afterEach(() => {
  for (const item of projects.splice(0)) item.project.cleanup();
});

const spec = (name: string, body = "expect(add(1, 2)).toBe(3);"): string =>
  `import { expect, it } from "vitest";\nimport { add } from "./a.ts";\nit("${name}", () => { ${body} });\n`;

const FILES = {
  "src/a.ts": SOURCE,
  "src/unimported.ts": "export const idle = (n: number): number => n + 1;\n",
  "src/one.test.ts": spec("one"),
  "src/two.test.ts": spec("two"),
  "src/three.test.ts": spec("three"),
  ".web-tops/test-timings.json": '{"seconds":{"src/one.test.ts":9,"src/two.test.ts":1}}',
};

function real(files: Record<string, string>): Project {
  const item = realProject(files);
  projects.push(item);
  return item;
}

const DOWNLOADS = ".web-tops/shard-tests";

/** One shard's run, its folder then kept where CI would download it. */
async function shard(item: Project, index: number, count: number): Promise<LayerResult> {
  const context = contextFor(item, realExec);
  const result = await runShard(context, kitOf(context), { index, count });
  const folder = join(item.outDir, "tests", "shard");
  if (existsSync(folder)) {
    cpSync(folder, join(item.project.dir, DOWNLOADS, `s${String(index)}`), { recursive: true });
  }
  return result;
}

/** The join's run; `null` is a join that is not given the shards' tests. */
function joined(item: Project, testsJoinDir: string | null = DOWNLOADS): Promise<LayerResult> {
  const context = contextFor(item, realExec);
  return runJoin(context, kitOf(context), testsJoinDir ?? undefined);
}

async function sharded(files: Record<string, string>, count = 2): Promise<Project> {
  const item = real(files);
  for (let index = 1; index <= count; index += 1) await shard(item, index, count);
  return item;
}

const partialPath = (item: Project, index: number): string =>
  join(item.project.dir, DOWNLOADS, `s${String(index)}`, "tests-partial.json");

function saved(item: Project, index: number): TestsPartial {
  const partial = parsePartial(readFileSync(partialPath(item, index), "utf8"));
  if (partial === undefined) throw new Error(`shard ${String(index)} left no readable partial`);
  return partial;
}

function tamper(item: Project, index: number, change: Partial<TestsPartial>): void {
  writeFileSync(partialPath(item, index), JSON.stringify({ ...saved(item, index), ...change }));
}

const lcovOf = (result: LayerResult): string =>
  readFileSync(result.artifacts["lcov"] ?? "", "utf8");

const recordOf = (lcov: string, file: string): string =>
  lcov.split("end_of_record").find((record) => record.includes(`SF:${file}\n`)) ?? "";

describe("the tests layer split across shards and joined", () => {
  it(
    "runs each file in one shard by its recorded time, and the join judges them as one run",
    async () => {
      const item = real(FILES);
      const first = await shard(item, 1, 2);
      const second = await shard(item, 2, 2);
      expect([first.verdict, second.verdict]).toEqual(["pass", "pass"]);
      const given = [saved(item, 1).assigned, saved(item, 2).assigned];
      expect(given[0]).toContain("src/one.test.ts");
      expect(given[1]).toContain("src/two.test.ts");
      expect(given.flat().sort()).toEqual([
        "src/one.test.ts",
        "src/three.test.ts",
        "src/two.test.ts",
      ]);
      expect(first.seed).toBe(saved(item, 1).seed);
      expect(first.findings.at(-1)).toMatchObject({
        rule: "tests-shard",
        verdict: "pass",
        message: `shard 1/2 ran ${String(given[0]?.length)} of 3 test files, seed ${String(first.seed)}; judged with the other shards at the join`,
      });

      const result = await joined(item);
      expect(rulesOf(result)).toEqual([]);
      expect(result.verdict).toBe("pass");
      const json = parseJson(readFileSync(result.artifacts["vitest-json"] ?? "", "utf8"));
      expect(json).toMatchObject({ numTotalTests: 3 });
      expect(recordOf(lcovOf(result), "src/a.ts")).toContain("DA:1,");
      expect(recordOf(lcovOf(result), "src/unimported.ts")).toContain("LH:0");
      expect(existsSync(result.artifacts["coverage-json"] ?? "")).toBe(true);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "a failing test fails its shard and, once, the join",
    async () => {
      const item = real({ ...FILES, "src/two.test.ts": spec("two", "expect(add(1, 1)).toBe(3);") });
      const verdicts = [await shard(item, 1, 2), await shard(item, 2, 2)].map((one) => one.verdict);
      expect(verdicts).toEqual(["pass", "fail"]);
      const result = await joined(item);
      expect(result.verdict).toBe("fail");
      expect(rulesOf(result)).toEqual(["test-failed"]);
      // The join judged the merged results rather than stopping at the shards' findings.
      expect(result.artifacts["vitest-json"]).toBe(join(item.outDir, "tests", "vitest.json"));
      // Gates 3 and 4 are handed no coverage from tests that failed.
      expect(Object.keys(result.artifacts).sort()).toEqual([
        "setup-files",
        "vitest-config",
        "vitest-json",
      ]);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "refuses each way the partials can fall short",
    async () => {
      const item = await sharded(FILES);
      const kept = join(item.project.dir, "kept");
      cpSync(join(item.project.dir, DOWNLOADS), kept, { recursive: true });
      const restore = (): void => {
        rmSync(join(item.project.dir, DOWNLOADS), { recursive: true });
        cpSync(kept, join(item.project.dir, DOWNLOADS), { recursive: true });
      };
      const after = async (plant: () => void): Promise<string[]> => {
        restore();
        plant();
        const result = await joined(item);
        expect(result.verdict).toBe("fail");
        return rulesOf(result);
      };
      const folder = (index: number): string =>
        join(item.project.dir, DOWNLOADS, `s${String(index)}`);

      expect(
        await after(() => {
          rmSync(join(folder(2), "blob-2.json"));
        }),
      ).toEqual(["tests-join-blob"]);
      expect((await joined(item)).findings.map((one) => one.message)).toEqual([
        "shard 2 left no blob report",
      ]);
      expect(
        await after(() => {
          rmSync(folder(2), { recursive: true });
        }),
      ).toEqual(expect.arrayContaining(["tests-join-shards", "tests-join-files"]));
      expect(
        await after(() => {
          writeFileSync(partialPath(item, 1), "{");
        }),
      ).toEqual(expect.arrayContaining(["tests-join-partial", "tests-join-shards"]));
      // A shard that lies about the files there are: the join lists them itself.
      expect(
        await after(() => {
          tamper(item, 1, { all: "0" });
        }),
      ).toEqual(["tests-join-list"]);
      expect(
        await after(() => {
          tamper(item, 1, { assigned: [...saved(item, 1).assigned, ...saved(item, 2).assigned] });
        }),
      ).toEqual(expect.arrayContaining(["tests-join-files", "tests-join-ran"]));
      expect(
        await after(() => {
          tamper(item, 1, { assigned: [] });
        }),
      ).toEqual(expect.arrayContaining(["tests-join-files", "tests-join-ran"]));
      expect(
        await after(() => {
          tamper(item, 1, { total: saved(item, 1).total + 1 });
        }),
      ).toEqual(["tests-join-total"]);
      // Consistent partials over the wrong blob: the merged results are checked too.
      expect(
        await after(() => {
          cpSync(join(folder(1), "blob-1.json"), join(folder(2), "blob-2.json"));
        }),
      ).toEqual(expect.arrayContaining(["tests-join-files"]));
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "fails when Vitest cannot merge the blobs",
    async () => {
      const item = await sharded(FILES);
      // A blob of another Vitest: it still carries its coverage, and the merge refuses it.
      const blob = join(item.project.dir, DOWNLOADS, "s2", "blob-2.json");
      const table = [...arrayOf(parseJson(readFileSync(blob, "utf8")))];
      table[Number(arrayOf(table[0])[0])] = "0.0.0";
      writeFileSync(blob, JSON.stringify(table));
      const result = await joined(item);
      expect(result.verdict).toBe("fail");
      expect(rulesOf(result)).toEqual(["vitest-failed"]);
      expect(result.artifacts).toEqual({});
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "keeps what a shard found when the join cannot add the partials up",
    async () => {
      const item = real({ ...FILES, "src/two.test.ts": spec("two", "expect(add(1, 1)).toBe(3);") });
      await shard(item, 2, 2);
      expect(rulesOf(await joined(item))).toEqual(
        expect.arrayContaining(["tests-join-shards", "test-failed"]),
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "has a shard with no file to run say so, and joins without its blob",
    async () => {
      const item = await sharded({ "src/a.ts": SOURCE, "src/one.test.ts": spec("one") }, 4);
      const result = await joined(item);
      expect(rulesOf(result)).toEqual([]);
      // A shard that ran nothing takes no coverage away from the others.
      expect(Object.keys(result.artifacts)).toEqual(expect.arrayContaining(["lcov"]));
      expect([1, 2, 3, 4].map((index) => saved(item, index).total).sort()).toEqual([0, 0, 0, 1]);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "fails with zero-tests where there is no test file, in a shard and at the join",
    async () => {
      const item = real({ "src/a.ts": SOURCE });
      expect(rulesOf(await shard(item, 1, 2))).toEqual(["zero-tests"]);
      expect(rulesOf(await joined(item))).toEqual(["zero-tests"]);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "refuses a join that is not given the shards' tests, and one whose directory holds none",
    async () => {
      const item = real(FILES);
      const missing = await joined(item, null);
      expect(missing.verdict).toBe("fail");
      expect(rulesOf(missing)).toEqual(["tests-join-missing"]);
      expect(rulesOf(await joined(item, "nowhere"))).toEqual(
        expect.arrayContaining(["tests-join-shards", "tests-join-files"]),
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "keeps a finding only a shard saw, ignores a stray file among the downloads, and names an unreadable partial",
    async () => {
      const item = await sharded(FILES);
      writeFileSync(join(item.project.dir, DOWNLOADS, "stray"), "");
      expect(rulesOf(await joined(item))).toEqual([]);
      const kept = { tool: "vitest", rule: "vitest-run-failed", verdict: "fail", message: "kept" };
      const before = saved(item, 1);
      writeFileSync(partialPath(item, 1), JSON.stringify({ ...before, findings: [kept] }));
      const result = await joined(item);
      expect(result.verdict).toBe("fail");
      expect(result.findings.map((one) => one.message)).toEqual(["kept"]);
      writeFileSync(partialPath(item, 1), "{");
      const folder = join(item.project.dir, DOWNLOADS, "s1");
      expect((await joined(item)).findings[0]?.message).toBe(
        `${folder} holds no readable tests-partial.json`,
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "makes the out directory it needs",
    async () => {
      const item = real(FILES);
      rmSync(item.outDir, { recursive: true });
      expect((await shard(item, 1, 2)).verdict).toBe("pass");
      cpSync(join(item.project.dir, DOWNLOADS), join(item.project.dir, "kept"), {
        recursive: true,
      });
      rmSync(item.outDir, { recursive: true });
      expect(rulesOf(await joined(item, "kept"))).toContain("tests-join-shards");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "hands on no coverage where the partials do not add up, though the blobs merge",
    async () => {
      const item = await sharded(FILES);
      expect(Object.keys((await joined(item)).artifacts)).toContain("coverage-json");
      tamper(item, 1, { total: saved(item, 1).total + 1 });
      const result = await joined(item);
      expect(rulesOf(result)).toEqual(["tests-join-total"]);
      expect(existsSync(join(item.outDir, "tests", "coverage", "lcov.info"))).toBe(true);
      expect(Object.keys(result.artifacts)).not.toContain("lcov");
      expect(Object.keys(result.artifacts)).not.toContain("coverage-json");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "replays a shard: the same files and seed run in the same order again",
    async () => {
      const names = ["a1", "b2", "c3", "d4", "e5", "f6"];
      const logged = (name: string): string =>
        `import { appendFileSync } from "node:fs";\nimport { it } from "vitest";\nit("${name}", () => { appendFileSync("order.log", "${name} "); });\n`;
      const item = real({
        "src/a.ts": SOURCE,
        // One worker, so that the order the files start in is the order they run in.
        "vitest.config.mjs": "export default { test: { maxWorkers: 1 } };\n",
        ...Object.fromEntries(names.map((name) => [`src/${name}.test.ts`, logged(name)])),
      });
      const log = join(item.project.dir, "order.log");
      const first = await shard(item, 1, 1);
      const ran = readFileSync(log, "utf8");
      expect(ran.trim().split(" ").sort()).toEqual(names);
      rmSync(log);
      const replay = spawnSync(
        "node",
        [
          "node_modules/vitest/vitest.mjs",
          "run",
          "--config=.web-tops/out/tests/vitest.shard.config.mjs",
          "--sequence.shuffle",
          "--sequence.seed",
          String(first.seed),
        ],
        {
          cwd: item.project.dir,
          encoding: "utf8",
          env: { PATH: process.env["PATH"] },
          timeout: REAL_TOOL_TIMEOUT,
        },
      );
      expect(replay.status, replay.stderr).toBe(0);
      expect(readFileSync(log, "utf8")).toBe(ran);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "keeps coverage where one run would: a skipped test fails the layer and still leaves a report",
    async () => {
      const skipped = `import { it } from "vitest";\nit("a", () => {});\nit.skip("b", () => {});\n`;
      const item = await sharded({ ...FILES, "src/two.test.ts": skipped });
      const result = await joined(item);
      expect(rulesOf(result)).toEqual(["skipped-test"]);
      expect(Object.keys(result.artifacts)).toEqual(
        expect.arrayContaining(["lcov", "coverage-json"]),
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "refuses a share whose blob carries no coverage",
    async () => {
      const item = await sharded(FILES);
      const blob = join(item.project.dir, DOWNLOADS, "s2", "blob-2.json");
      const left = readFileSync(blob, "utf8");
      const without = async (
        change: (table: unknown[], root: unknown[]) => void,
      ): Promise<void> => {
        const table = [...arrayOf(parseJson(left))];
        const root = [...arrayOf(table[0])];
        change(table, root);
        table[0] = root;
        writeFileSync(blob, JSON.stringify(table));
        const result = await joined(item);
        expect(result.findings.map((one) => `${one.rule}: ${one.message}`)).toEqual([
          "tests-join-coverage: shard 2's blob carries no coverage",
        ]);
        expect(result.artifacts).toEqual({});
      };
      await without((table, root) => {
        table[Number(root[3])] = {};
      });
      await without((_table, root) => {
        root[3] = null;
      });
    },
    REAL_TOOL_TIMEOUT,
  );

  it.each([
    ["with its findings", false],
    ["with its findings emptied", true],
  ])(
    "takes no share's word that coverage was reported, %s",
    async (_label, emptied) => {
      const item = await sharded({
        ...FILES,
        "src/two.test.ts": spec("two", "expect(1).toBe(2);"),
      });
      for (const index of [1, 2]) {
        const forged = {
          ...saved(item, index),
          coverage: true,
          ...(emptied ? { findings: [] } : {}),
        };
        writeFileSync(partialPath(item, index), JSON.stringify(forged));
      }
      const result = await joined(item);
      expect(rulesOf(result)).toEqual(["test-failed"]);
      expect(Object.keys(result.artifacts)).toContain("vitest-json");
      expect(Object.keys(result.artifacts)).not.toContain("lcov");
      expect(Object.keys(result.artifacts)).not.toContain("coverage-json");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "hands coverage on from failing tests where the checkout's config asks for it",
    async () => {
      const item = await sharded({
        ...FILES,
        "vitest.config.mjs": "export default { test: { coverage: { reportOnFailure: true } } };\n",
        "src/two.test.ts": spec("two", "expect(1).toBe(2);"),
      });
      const result = await joined(item);
      expect(rulesOf(result)).toEqual(["test-failed"]);
      expect(Object.keys(result.artifacts)).toEqual(
        expect.arrayContaining(["lcov", "coverage-json"]),
      );
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "hands on no coverage where a file did not load, though no test failed",
    async () => {
      const item = await sharded({ ...FILES, "src/two.test.ts": 'import "./nowhere.ts";\n' });
      const result = await joined(item);
      expect(rulesOf(result)).toEqual(["suite-failed"]);
      expect(Object.keys(result.artifacts)).not.toContain("lcov");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "reads nothing an earlier run left in the tests directory",
    async () => {
      const item = real(FILES);
      mkdirSync(join(item.outDir, "tests"), { recursive: true });
      writeFileSync(join(item.outDir, "tests", "stale"), "");
      await shard(item, 1, 2);
      expect(existsSync(join(item.outDir, "tests", "stale"))).toBe(false);
    },
    REAL_TOOL_TIMEOUT,
  );
});

/** The order the shard config's sequencer gives six files, three of them assigned, run by Node as Vitest would. */
function sortedBy(item: Project, sequence: Record<string, unknown>, own = ""): string[] {
  const directory = join(item.outDir, "order");
  mkdirSync(directory, { recursive: true });
  const list = join(directory, "files.json");
  writeFileSync(list, JSON.stringify(["a", "b", "c", "d", "e", "f"]));
  writeKitConfig(item.project.dir, directory);
  if (own !== "") writeFileSync(join(directory, "vitest.config.mjs"), own);
  const config = writeShardConfig(item.project.dir, directory, list);
  const script = [
    'import { join } from "node:path";',
    `const { default: load } = await import(${JSON.stringify(pathToFileURL(config).href)});`,
    "const { test } = await load({});",
    `const sequencer = new test.sequence.sequencer({ config: { sequence: ${JSON.stringify(sequence)} }, cache: { getTestSpecificationResult: () => ({ failed: false, duration: 0 }) } });`,
    'const spec = (name) => ({ moduleId: join(process.cwd(), name), project: { name: "", config: { isolate: true, sequence: { groupOrder: 0 } } } });',
    'const sorted = await sequencer.sort(["z", "f", "e", "d", "c", "b", "a", "y"].map(spec));',
    "console.log(JSON.stringify(sorted.map((one) => one.moduleId.slice(process.cwd().length + 1))));",
  ].join("\n");
  const run = spawnSync("node", ["--input-type=module", "-e", script], {
    cwd: item.project.dir,
    encoding: "utf8",
    timeout: REAL_TOOL_TIMEOUT,
  });
  expect(run.stderr).toBe("");
  return arrayOf(parseJson(run.stdout)).map(String);
}

describe("the shard config's sequencer", () => {
  it(
    "keeps the assigned files only, shuffled by the seed: one seed replays and another differs",
    () => {
      const item = real({ "src/a.ts": SOURCE });
      const one = sortedBy(item, { shuffle: true, seed: 1 });
      expect([...one].sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
      expect(sortedBy(item, { shuffle: true, seed: 1 })).toEqual(one);
      expect(sortedBy(item, { shuffle: true, seed: 2 })).not.toEqual(one);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "keeps a sequencer of the project's own, over the assigned files",
    () => {
      const item = real({ "src/a.ts": SOURCE });
      const own = [
        "class Own { constructor(ctx) { this.ctx = ctx; } async sort(specs) { return [...specs].reverse(); } }",
        "export default { test: { sequence: { sequencer: Own } } };",
      ].join("\n");
      expect(sortedBy(item, { shuffle: true, seed: 1 }, own)).toEqual([
        "a",
        "b",
        "c",
        "d",
        "e",
        "f",
      ]);
    },
    REAL_TOOL_TIMEOUT,
  );
});

/** A vitest that lists `src/one.test.ts`, or answers its listing as told; any run after it does not finish. */
const listing =
  (
    answer: { readonly code: number; readonly stderr: string } | undefined,
    seen: string[][] = [],
  ): Exec =>
  (_command, args) => {
    seen.push([...args].slice(1));
    const json = args.find((arg) => arg.startsWith("--json="))?.slice("--json=".length);
    if (answer === undefined || json === undefined) {
      return Promise.resolve({ code: null, stdout: "", stderr: "", failure: "tool-timeout" });
    }
    writeFileSync(json, JSON.stringify([{ file: "src/one.test.ts" }]));
    return Promise.resolve({ ...answer, stdout: "" });
  };

describe("a shard or a join whose vitest does not answer", () => {
  const timedOut = [
    { rule: "tool-timeout", message: "vitest did not finish in time and was killed" },
  ];
  const run = (item: Project, exec: Exec, join_: boolean): Promise<LayerResult> => {
    const context = contextFor(item, exec);
    return join_
      ? runJoin(context, kitOf(context), "y")
      : runShard(context, kitOf(context), { index: 1, count: 1 });
  };

  it.each([false, true])("says so when the listing does not finish (join: %s)", async (join_) => {
    const result = await run(real(FILES), listing(undefined), join_);
    expect(result).toMatchObject({ verdict: "fail", findings: timedOut });
  });

  it.each([false, true])("fails when vitest cannot list the files (join: %s)", async (join_) => {
    const result = await run(real(FILES), listing({ code: 1, stderr: "bad config" }), join_);
    expect(result.findings).toMatchObject([
      { rule: "tests-list", message: "vitest did not list the test files: bad config" },
    ]);
  });

  it("lists the files with the gate's config, and says so when the run does not finish", async () => {
    const item = real(FILES);
    const seen: string[][] = [];
    const result = await run(item, listing({ code: 0, stderr: "" }, seen), false);
    expect(result).toMatchObject({ verdict: "fail", findings: timedOut });
    expect(seen[0]).toEqual([
      "list",
      "--config=.web-tops/out/tests/vitest.config.mjs",
      "--filesOnly",
      `--json=${join(item.outDir, "tests", "files-listed.json")}`,
    ]);
  });

  it(
    "says a join without the shards' tests needs --join-tests",
    async () => {
      const context = contextFor(real(FILES), realExec);
      const result = await runJoin(context, kitOf(context), undefined);
      expect(result.findings).toMatchObject([
        {
          rule: "tests-join-missing",
          message: "--join needs --join-tests <dir>, the shards' test partials",
        },
      ]);
    },
    REAL_TOOL_TIMEOUT,
  );
});

describe("where the shard's config finds vitest/node", () => {
  it("is the installed vitest's own file, and the bare name where there is none", () => {
    const item = real({ "src/a.ts": SOURCE });
    const pkg = join(item.project.dir, "node_modules", "vitest", "package.json");
    const own = createRequire(realpathSync(pkg)).resolve("vitest/node");
    expect(vitestNodeUrl(item.project.dir)).toBe(pathToFileURL(own).href);
    expect(vitestNodeUrl(join(item.project.dir, "nowhere"))).toBe("vitest/node");
  });

  it("resolves it from inside the installed package, where a store keeps it away from its dependents", () => {
    const item = realProject({ "src/a.ts": SOURCE }, "none");
    projects.push(item);
    const dir = item.project.dir;
    // Outside the project, so that nothing but the package itself leads back to it.
    const outside = realProject({}, "none");
    projects.push(outside);
    const store = join(outside.project.dir, "kept");
    mkdirSync(store, { recursive: true });
    writeFileSync(
      join(store, "package.json"),
      '{ "name": "vitest", "exports": { "./node": "./node.js" } }',
    );
    writeFileSync(join(store, "node.js"), "");
    mkdirSync(join(dir, "node_modules"));
    symlinkSync(store, join(dir, "node_modules", "vitest"));
    expect(vitestNodeUrl(dir)).toBe(pathToFileURL(join(realpathSync(store), "node.js")).href);
  });

  it("writes the config as lines, beside the gate's own", () => {
    const item = real({ "src/a.ts": SOURCE });
    const path = writeShardConfig(item.project.dir, item.outDir, "files.json");
    expect(path).toBe(join(item.outDir, "vitest.shard.config.mjs"));
    expect(readFileSync(path, "utf8")).toContain('\nimport base from "./vitest.config.mjs";\n');
  });
});
