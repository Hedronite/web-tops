import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cfg, noExec } from "../../gate/testkit.ts";
import type { Exec, ExecResult, LayerContext } from "../../gate/types.ts";
import { COSTS_FILE, ratesFrom, readRates, splitBy, splitOf, writeCosts } from "./costs.ts";
import { judgeJoined, mutationLayer, overBudget, shardPlan, timedStryker } from "./index.ts";
import { loadJoined } from "./join.ts";
import { zeroCounts, type PartialMutation, type ShardMeta } from "./partial.ts";
import { hashEntries, linesOf, parseEntry, shardOf, type Split, type Weigh } from "./shard.ts";

/** WEB_TOPS.md section 6.4: shards balanced by a committed cost figure, checked at the join, timed in the report. */

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(files: Readonly<Record<string, string>> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-balance-"));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

const manifest = (rates: unknown): string =>
  JSON.stringify({ source: "a run", mutantsPerLine: rates });

const weighAll = (weigh: Weigh, entries: readonly string[]): (number | undefined)[] =>
  entries.map((entry) => weigh(parseEntry(entry)));

const spread = (entries: readonly string[], count: number, split: Split): string[][] =>
  Array.from({ length: count }, (_, at) => shardOf(entries, at + 1, count, split(entries)));

const hashed = (text: string, count: number): number =>
  (createHash("sha256").update(text).digest().readUInt32BE(0) % count) + 1;

describe("the manifest is read as figures or not at all", () => {
  it.each([
    ["no file", undefined],
    ["not JSON", "{"],
    ["no mutantsPerLine", '{ "source": "x" }'],
    ["a list", manifest([1, 2])],
    ["a document that is a list", "[]"],
    ["a figure that is text", manifest({ "a.ts": 1, "b.ts": "2" })],
    ["a negative figure", manifest({ "a.ts": -1 })],
    ["a figure past all numbers", '{ "mutantsPerLine": { "a.ts": 1e999 } }'],
    ["a null figure", manifest({ "a.ts": null })],
  ])("gives none for %s", (_name, text) => {
    expect(readRates(text)).toBeUndefined();
  });

  it("gives every figure, zero included", () => {
    expect([...(readRates(manifest({ "a.ts": 0, "b.ts": 2.5 })) ?? [])]).toEqual([
      ["a.ts", 0],
      ["b.ts", 2.5],
    ]);
    expect([...(readRates(manifest({})) ?? [["x", 1]])]).toEqual([]);
  });
});

describe("how entries are weighed", () => {
  const rates = new Map([["src/a.ts", 3]]);

  it("weighs by lines with no manifest, and with one that has a figure for none of the entries", () => {
    const entries = ["src/b.ts:1-4", "src/a.ts"];
    expect(weighAll(splitBy(undefined)(entries), entries)).toEqual([4, 1]);
    expect(weighAll(splitBy(rates)(entries), entries)).toEqual([4, 1]);
    expect(splitBy(rates)([])).toBe(linesOf);
  });

  it("weighs a range by its file's figure times its lines, and says nothing of the rest", () => {
    const entries = ["src/b.ts:1-4", "src/a.ts:11-15", "src/a.ts"];
    expect(weighAll(splitBy(rates)(entries), entries)).toEqual([undefined, 15, undefined]);
  });

  it("reads the checkout's committed manifest, and weighs by lines where there is none", () => {
    const entries = ["src/a.ts:1-2"];
    const dir = scratch({ [COSTS_FILE]: manifest({ "src/a.ts": 7 }) });
    expect(COSTS_FILE).toBe(".web-tops/mutation-costs.json");
    expect(weighAll(splitOf(dir)(entries), entries)).toEqual([14]);
    expect(weighAll(splitOf(scratch())(entries), entries)).toEqual([2]);
  });

  it("places what is weighed, longest first, then the rest by a hash of the entry's text", () => {
    const known = ["src/a.ts:1-10", "src/a.ts:20-25", "src/a.ts:30-33"];
    const unknown = ["src/new.ts:1-900", "src/new.ts:901-902", "src/other.ts:5-6"];
    const entries = [...known, ...unknown];
    const split = splitBy(new Map([["src/a.ts", 1]]));
    const shards = spread(entries, 3, split);
    // The unknown ranges are long, and count for nothing: the known three take one shard each.
    for (const [at, entry] of known.entries()) {
      expect(shards[at]).toContain(entry);
    }
    for (const entry of unknown) {
      expect(shards[hashed(entry, 3) - 1]).toContain(entry);
    }
    expect(shards.flat().sort()).toEqual([...entries].sort());
  });

  it("balances by figure where lines would not", () => {
    const entries = ["src/dear.ts:1-2", "src/cheap.ts:1-20", "src/cheap.ts:30-49"];
    const split = splitBy(
      new Map([
        ["src/dear.ts", 30],
        ["src/cheap.ts", 1],
      ]),
    );
    expect(spread(entries, 2, split)).toEqual([
      ["src/dear.ts:1-2"],
      ["src/cheap.ts:1-20", "src/cheap.ts:30-49"],
    ]);
  });
});

const report = (
  mutate: readonly unknown[],
  files: Readonly<Record<string, { mutants: number; source?: string }>>,
): unknown => ({
  config: { mutate },
  files: Object.fromEntries(
    Object.entries(files).map(([file, body]) => [
      file,
      { mutants: Array.from({ length: body.mutants }, () => ({})), source: body.source },
    ]),
  ),
});

const REPORTS = [
  report(["src/z.ts:1-3", "src/b.ts:10-19", "!**/*.test.ts", 7], {
    "src/z.ts": { mutants: 2 },
    "src/b.ts": { mutants: 5 },
    "src/not-mutated.ts": { mutants: 9 },
  }),
  report(["src/b.ts:30-39", "src/whole.ts", "src/quiet.ts:1-8", "src/gone.ts"], {
    "src/b.ts": { mutants: 25 },
    "src/whole.ts": { mutants: 2, source: "a\nb\nc\nd" },
    "src/gone.ts": { mutants: 4 },
  }),
];

const FIGURES = { "src/b.ts": 1.5, "src/quiet.ts": 0, "src/whole.ts": 0.5, "src/z.ts": 0.667 };

describe("the figures come from Stryker reports", () => {
  it("is mutants over mutated lines, summed over the reports, to three places, in name order", () => {
    const rates = ratesFrom(REPORTS);
    expect(rates).toEqual(FIGURES);
    expect(Object.keys(rates)).toEqual(Object.keys(FIGURES));
  });

  it("names the files in order, however the report lists them", () => {
    const files = ["src/d.ts", "src/b.ts", "src/e.ts", "src/a.ts", "src/c.ts"];
    const mutate = files.map((file) => `${file}:1-1`);
    expect(Object.keys(ratesFrom([report(mutate, {})]))).toEqual([...files].sort());
  });

  it.each([undefined, {}, { config: {} }, { config: { mutate: "src/a.ts" } }])(
    "refuses %j, which is not a Stryker report",
    (value) => {
      expect(() => ratesFrom([value])).toThrow("not a Stryker report: it has no config.mutate");
    },
  );

  it("writes the manifest from every mutation.json under a directory, with its source", () => {
    const from = scratch({
      "mutation.json": JSON.stringify(REPORTS[0]),
      "gate-timing-2/out/mutation/mutation.json": JSON.stringify(REPORTS[1]),
      "gate-timing-2/report.json": "{}",
      "gate-timing-2/old-mutation.json": "{}",
    });
    const to = scratch();
    const said: string[] = [];
    expect(writeCosts([from, "run 7"], to, (text) => said.push(text))).toBe(0);
    expect(readFileSync(join(to, COSTS_FILE), "utf8")).toBe(
      `${JSON.stringify({ source: "run 7", mutantsPerLine: FIGURES }, null, 2)}\n`,
    );
    expect(said).toEqual([".web-tops/mutation-costs.json: 4 files from 2 reports\n"]);
  });

  it("writes over a manifest that is there", () => {
    const from = scratch({ "mutation.json": JSON.stringify(REPORTS[0]) });
    const to = scratch({ [COSTS_FILE]: "old" });
    expect(writeCosts([from, "run 8"], to, () => undefined)).toBe(0);
    expect(readFileSync(join(to, COSTS_FILE), "utf8")).toContain("run 8");
  });

  it.each([[[]], [["only-a-directory"]], [["dir", "source", "more"]]])(
    "answers %j with the usage",
    (argv) => {
      const said: string[] = [];
      expect(writeCosts(argv, scratch(), (text) => said.push(text))).toBe(2);
      expect(said).toEqual([
        "usage: bun src/layers/mutation/write-costs.ts <directory of mutation.json reports> <source>\n",
      ]);
    },
  );

  it("writes nothing where there is no report", () => {
    const from = scratch({ "report.json": "{}" });
    const to = scratch();
    const said: string[] = [];
    expect(writeCosts([from, "run 7"], to, (text) => said.push(text))).toBe(1);
    expect(said).toEqual([`no mutation.json under ${from}\n`]);
    expect(() => readFileSync(join(to, COSTS_FILE))).toThrow("ENOENT");
  });
});

const ENTRIES = [
  "src/a.ts:1-40",
  "src/a.ts:50-52",
  "src/b.ts:10-12",
  "src/c.ts:5-9",
  "src/d.ts:3-3",
  "src/e.ts:7-30",
];

const COUNTS = {
  killed: 1,
  timeout: 0,
  survived: 0,
  no_coverage: 0,
  runtime_error: 0,
  compile_error: 0,
  ignored: 0,
};

const TIME = (ms: number) => ({ stryker_ms: ms, budget_ms: 1_800_000 });

function partial(shard: number, entries: readonly string[]): PartialMutation {
  return {
    version: 1,
    shard,
    shards: 3,
    base: "base-sha",
    entriesHash: hashEntries(ENTRIES),
    entriesCount: ENTRIES.length,
    shardEntries: [...entries],
    counts: COUNTS,
    survivors: [],
    excluded: 0,
    unknown: [],
    timedOut: false,
    starved: false,
    vacuous: false,
    time: TIME(shard),
  };
}

const byLines: Split = () => linesOf;
const split3 = (split: Split = byLines): PartialMutation[] =>
  spread(ENTRIES, 3, split).map((entries, at) => partial(at + 1, entries));

/** A join directory holding the given partials; the names are out of shard order. */
function joinDir(partials: readonly unknown[]): string {
  return scratch(
    Object.fromEntries(
      partials.map((body, at) => [`${String(9 - at)}.json`, JSON.stringify(body)] as const),
    ),
  );
}

const ruleOf = (partials: readonly unknown[], split?: Split): unknown => {
  const joined = loadJoined(joinDir(partials), split);
  return "finding" in joined
    ? { rule: joined.finding.rule, message: joined.finding.message }
    : "joined";
};

function changed(shard: number, entries: (own: readonly string[]) => readonly string[]) {
  return split3().map((item) =>
    item.shard === shard ? { ...item, shardEntries: entries(item.shardEntries) } : item,
  );
}

const [first = [], second = [], third = []] = split3().map((item) => item.shardEntries);

describe("the join refuses shards whose entries are not the split of the whole set", () => {
  it("takes the split as it was made", () => {
    expect([first.length, second.length, third.length].every((size) => size > 0)).toBe(true);
    expect(ruleOf(split3())).toBe("joined");
    expect(ruleOf(split3(), byLines)).toBe("joined");
  });

  it("plant: a dropped entry", () => {
    expect(ruleOf(changed(2, (own) => own.slice(1)))).toEqual({
      rule: "join-entries-incomplete",
      message: "the 5 entries the shards list are not the set they were split from (entriesHash)",
    });
  });

  it("plant: a duplicated entry, in another shard and in the same one", () => {
    const [stolen = ""] = first;
    expect(ruleOf(changed(2, (own) => [...own, stolen]))).toEqual({
      rule: "join-entry-duplicate",
      message: `${stolen} is listed by shard 1 and again by shard 2`,
    });
    expect(ruleOf(changed(1, (own) => [...own, stolen]))).toEqual({
      rule: "join-entry-duplicate",
      message: `${stolen} is listed by shard 1 and again by shard 1`,
    });
  });

  it("plant: two shards' lists swapped", () => {
    const swapped = split3().map((item) => {
      const other = new Map([
        [1, second],
        [2, first],
      ]).get(item.shard);
      return other === undefined ? item : { ...item, shardEntries: other };
    });
    expect(ruleOf(swapped)).toEqual({
      rule: "join-entries-misplaced",
      message:
        "shard 1/3 did not list the entries the split gives it; every shard and the join must run on one checkout",
    });
  });

  it("refuses a split made under another manifest, and takes it under the same one", () => {
    const costs = splitBy(new Map([["src/b.ts", 100]]));
    expect(ruleOf(split3(costs), byLines)).toMatchObject({ rule: "join-entries-misplaced" });
    expect(ruleOf(split3(costs), costs)).toBe("joined");
  });

  it.each([
    ["no shardEntries", { shardEntries: undefined }],
    ["an entry that is not text", { shardEntries: [1] }],
    ["a time that is not an object", { time: 5 }],
    ["a time with no budget", { time: { stryker_ms: 1 } }],
    ["a negative time", { time: { stryker_ms: -1, budget_ms: 1 } }],
    ["a time that is text", { time: { stryker_ms: 1, budget_ms: "1" } }],
  ])("refuses a partial with %s", (_name, over) => {
    const [one, ...rest] = split3();
    expect(ruleOf([{ ...one, ...over }, ...rest])).toMatchObject({ rule: "join-invalid" });
  });

  it("is what the mutation layer runs at a join, with the checkout's manifest", async () => {
    const costs = splitBy(new Map([["src/b.ts", 100]]));
    const dir = scratch({ [COSTS_FILE]: manifest({ "src/b.ts": 100 }) });
    const context = contextFor(dir, noExec, { joinDir: joinDir(split3(costs)) });
    expect((await mutationLayer.run(context)).verdict).toBe("pass");
    const without = contextFor(scratch(), noExec, { joinDir: joinDir(split3(costs)) });
    expect((await mutationLayer.run(without)).findings[0]).toMatchObject({
      rule: "join-entries-misplaced",
      verdict: "fail",
    });
  });
});

describe("the join lists a row for every shard", () => {
  const judged = (partials: readonly unknown[]) =>
    judgeJoined(contextFor(scratch(), noExec), loadJoined(joinDir(partials)));
  const second = (over: object) =>
    split3().map((item) => (item.shard === 2 ? { ...item, ...over } : item));
  const rows = (middle: object) => [{ shard: 1, ...TIME(1) }, middle, { shard: 3, ...TIME(3) }];
  /** A shard that had nothing to run: no entry, so no Stryker and no time. */
  const idle = { shardEntries: [], time: undefined, vacuous: true };

  it("with Stryker's time, in shard order", () => {
    expect(judged(split3()).times).toEqual({ shard_times: rows({ shard: 2, ...TIME(2) }) });
  });

  it("vacuous for a shard that had nothing to run, which passes", () => {
    const none = {
      ...partial(1, []),
      shards: 1,
      entriesHash: hashEntries([]),
      ...idle,
      counts: zeroCounts(),
    };
    const nothing = judged([none]);
    expect(nothing.verdict).toBe("vacuous");
    expect(nothing.findings.map((finding) => finding.verdict)).not.toContain("fail");
    expect(nothing.times).toEqual({ shard_times: [{ shard: 1, vacuous: true }] });
  });

  it("keeps the time of a shard that ran and judged nothing", () => {
    expect(judged(second({ vacuous: true })).times).toEqual({
      shard_times: rows({ shard: 2, ...TIME(2) }),
    });
  });

  it.each([
    ["that ran", { time: undefined }],
    ["called vacuous though it listed entries", { time: undefined, vacuous: true }],
  ])("plant: a missing time on a shard %s", (_name, over) => {
    expect(ruleOf(second(over))).toEqual({
      rule: "join-time-missing",
      message: "shard 2/3 ran Stryker and carries no stryker_ms and budget_ms",
    });
  });

  it("plant: a missing time on a shard not vacuous that lists nothing", () => {
    const empty = { ...partial(1, []), shards: 1, entriesHash: hashEntries([]), time: undefined };
    expect(ruleOf([empty])).toMatchObject({ rule: "join-time-missing" });
  });

  it("also where a shard was stopped at the budget, and not where the join is refused", () => {
    const stopped = judged(second({ timedOut: true }));
    expect(stopped.verdict).toBe("not-evaluated");
    expect(stopped.times?.shard_times).toHaveLength(3);
    const refused = judged(changed(2, () => []));
    expect(refused.verdict).toBe("fail");
    expect(refused.times).toBeUndefined();
  });
});

/** A project with a Stryker the layer can resolve, and no source: nothing here reads one. */
function project(files: Readonly<Record<string, string>> = {}): string {
  return scratch({
    "node_modules/@stryker-mutator/core/package.json": JSON.stringify({
      name: "@stryker-mutator/core",
      bin: { stryker: "bin/stryker.js" },
    }),
    "node_modules/@stryker-mutator/core/bin/stryker.js": "",
    "node_modules/@stryker-mutator/typescript-checker/package.json": JSON.stringify({
      name: "@stryker-mutator/typescript-checker",
      main: "index.js",
    }),
    "node_modules/@stryker-mutator/typescript-checker/index.js": "export {};\n",
    "node_modules/@stryker-mutator/vitest-runner/package.json": JSON.stringify({
      name: "@stryker-mutator/vitest-runner",
      main: "index.js",
    }),
    "node_modules/@stryker-mutator/vitest-runner/index.js": "export {};\n",
    ...files,
  });
}

function contextFor(dir: string, exec: Exec, over: Partial<LayerContext> = {}): LayerContext {
  return {
    cwd: dir,
    config: cfg({ mutation: { scope: "all", maxSurvivors: 0, timeBudgetMinutes: 12 } }),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec,
    outDir: join(dir, ".web-tops", "out"),
    artifacts: new Map(),
    ...over,
  };
}

/** Stryker takes 4,400.6 ms on the faked clock, writes no report, and ends as told. */
function stryker(result: ExecResult = { code: 0, stdout: "", stderr: "" }): Exec {
  let clock = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  return () => {
    clock += 4400.6;
    return Promise.resolve(result);
  };
}

const MEASURED = { stryker_ms: 4401, budget_ms: 720_000 };

const ONE_ENTRY = ["src/a.ts:1-2"];

const META: ShardMeta = {
  shard: 1,
  shards: 1,
  base: "sha",
  entriesHash: hashEntries(ONE_ENTRY),
  entriesCount: 1,
  shardEntries: ONE_ENTRY,
};

function partialOf(dir: string): unknown {
  return JSON.parse(readFileSync(join(dir, ".web-tops/out/mutation/partial.json"), "utf8"));
}

describe("the layer records Stryker's own time beside the budget", () => {
  it.each([
    ["ran", { code: 0, stdout: "", stderr: "" }],
    ["failed", { code: 1, stdout: "", stderr: "boom" }],
    ["was stopped", { code: null, stdout: "", stderr: "", failure: "tool-timeout" } as const],
  ])("of a run that %s, with the process's result", async (_name, result) => {
    const dir = project();
    const run = await timedStryker(contextFor(dir, stryker(result)), "stryker.config.json");
    expect(run).toEqual({ result, time: MEASURED });
  });

  it("in the partial of a shard that was stopped at the budget", () => {
    const dir = project();
    overBudget(contextFor(dir, noExec), { ...META, time: MEASURED });
    expect(partialOf(dir)).toMatchObject({ time: MEASURED, timedOut: true });
  });
});

describe("a shard is planned with the checkout's manifest", () => {
  const entries = ["src/dear.ts:1-2", "src/cheap.ts:1-20", "src/cheap.ts:30-49"];
  const first = (dir: string) =>
    shardPlan(contextFor(dir, noExec, { shard: { index: 1, count: 2 } }), { entries, base: "sha" })
      .entries;

  it("by its figures, and by lines where there is none", () => {
    const dir = scratch({ [COSTS_FILE]: manifest({ "src/dear.ts": 30, "src/cheap.ts": 1 }) });
    expect(first(dir)).toEqual(["src/dear.ts:1-2"]);
    expect(first(scratch())).toEqual(["src/cheap.ts:1-20", "src/dear.ts:1-2"]);
  });
});
