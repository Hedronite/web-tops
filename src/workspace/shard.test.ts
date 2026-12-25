import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { buildReport } from "../config/test-support-report.ts";
import type { RunBlock } from "../config/report.ts";
import { parseConfig } from "../config/validate.ts";
import { toGateConfig } from "../gate/adapter.ts";
import type { RanReport } from "../gate/runner.ts";
import type { GateOptions } from "../gate/types.ts";
import {
  memberSetHash,
  readShardReports,
  shardMembers,
  shardPartialPath,
  workspaceRunBlock,
  writeShardPartial,
  type JoinExpectations,
  type WorkspaceShardPartial,
} from "./shard.ts";
import type { WorkspaceMember } from "./types.ts";
import { PROTOCOL } from "../config/protocol.ts";

const OPTIONS: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

const RUN_BLOCK: RunBlock = {
  sha: "a".repeat(40),
  bun: "1.4.4",
  node: "24.15.0",
  tools: {},
  seed: null,
};

const A = "packages/a";
const B = "packages/b";

const roots: string[] = [];
const memberRoot = mkdtempSync(join(tmpdir(), "wt-shard-members-"));
roots.push(memberRoot);

afterEach(() => {
  for (const dir of roots.splice(1)) rmSync(dir, { recursive: true, force: true });
});

afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function memberOf(dir: string, root: string, packageName: string): WorkspaceMember {
  const parsed = parseConfig(
    `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: ${packageName}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`,
  );
  if (!parsed.ok) throw new Error("fixture member config");
  return {
    root,
    dir: join(dir, root),
    real: join(dir, root),
    package: packageName,
    config: parsed.value,
    gateConfig: toGateConfig(parsed.value, { dependsOnAstro: false }),
    reportPath: join(dir, root, ".web-tops", "report.json"),
    reportPathRelative: `${root}/.web-tops/report.json`,
  };
}

const MEMBER_A = memberOf(memberRoot, A, "pkg-a");
const MEMBER_B = memberOf(memberRoot, B, "pkg-b");
const MEMBERS: readonly WorkspaceMember[] = [MEMBER_A, MEMBER_B];

function reportOf(packageName: string, exit: 0 | 1 = 0): RanReport {
  const base = exit === 0 ? buildReport() : buildReport({ tests: "fail" });
  return {
    ...base,
    package: packageName,
    subject: { package: packageName, root: "." },
    exit_code: exit,
  };
}

function tempWorkspaceDir(): string {
  const root = mkdtempSync(join(tmpdir(), "wt-shard-join-"));
  roots.push(root);
  const dir = join(root, ".web-tops", "out", "workspace");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function rawPartial(
  shard: number,
  assigned: readonly string[],
  reports: readonly unknown[],
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    version: 1,
    shard,
    shards: 2,
    changed: false,
    base: "origin/main",
    max_tier: 1,
    only: null,
    memberSetHash: memberSetHash(MEMBERS),
    assigned,
    run: RUN_BLOCK,
    members: reports,
    ...overrides,
  };
}

function writeRaw(
  dir: string,
  index: number,
  raw: unknown,
  name = `shard-${String(index)}.json`,
): string {
  const file = join(dir, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(raw));
  return file;
}

function writePair(
  dir: string,
  overrides1: Readonly<Record<string, unknown>> = {},
  overrides2: Readonly<Record<string, unknown>> = {},
): { readonly first: string; readonly second: string } {
  return {
    first: writeRaw(dir, 1, rawPartial(1, [A], [reportOf("pkg-a")], overrides1)),
    second: writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")], overrides2)),
  };
}

function expectations(dir: string, overrides: Partial<JoinExpectations> = {}): JoinExpectations {
  return {
    joinDir: dir,
    members: MEMBERS,
    options: OPTIONS,
    base: "origin/main",
    run: RUN_BLOCK,
    ...overrides,
  };
}

describe("G2b workspace shard partitioning and hashing", () => {
  it("partitions sorted members deterministically by round-robin", () => {
    const members = [MEMBER_B, MEMBER_A];
    expect(shardMembers(members, { index: 1, count: 2 }).map((m) => m.root)).toEqual([A]);
    expect(shardMembers(members, { index: 2, count: 2 }).map((m) => m.root)).toEqual([B]);
    expect(shardMembers(members, { index: 1, count: 3 }).map((m) => m.root)).toEqual([A]);
    expect(shardMembers(members, { index: 3, count: 3 })).toEqual([]);
  });

  it.each([
    [{ index: 0, count: 2 }, "invalid workspace shard 0/2"],
    [{ index: 1, count: 0 }, "invalid workspace shard 1/0"],
    [{ index: 1, count: 7 }, "invalid workspace shard 1/7"],
    [{ index: 3, count: 2 }, "invalid workspace shard 3/2"],
    [{ index: 1, count: 1.5 }, "invalid workspace shard 1/1.5"],
    [{ index: 1.5, count: 2 }, "invalid workspace shard 1.5/2"],
    [{ index: 1, count: -1 }, "invalid workspace shard 1/-1"],
  ])("refuses invalid spec %j", (spec, message) => {
    expect(() => shardMembers(MEMBERS, spec)).toThrow(message);
  });

  it("accepts boundary shard specs", () => {
    expect(shardMembers(MEMBERS, { index: 1, count: 1 }).map((m) => m.root)).toEqual([A, B]);
    expect(shardMembers(MEMBERS, { index: 1, count: 6 }).map((m) => m.root)).toEqual([A]);
    expect(shardMembers(MEMBERS, { index: 6, count: 6 })).toEqual([]);
  });

  it("sorts enough members and equal roots deterministically", () => {
    const descending = [
      { root: "packages/e", package: "pkg-e" },
      { root: "packages/d", package: "pkg-d" },
      { root: "packages/c", package: "pkg-c" },
      { root: "packages/b", package: "pkg-b" },
      { root: "packages/a", package: "pkg-a" },
    ];
    expect(shardMembers(descending, { index: 1, count: 3 }).map((m) => m.root)).toEqual([
      "packages/a",
      "packages/d",
    ]);
    expect(shardMembers(descending, { index: 2, count: 3 }).map((m) => m.root)).toEqual([
      "packages/b",
      "packages/e",
    ]);
    const equal = [
      { root: A, package: "pkg-z" },
      { root: A, package: "pkg-a" },
    ];
    const expected = createHash("sha256")
      .update(
        JSON.stringify([
          { root: A, package: "pkg-z" },
          { root: A, package: "pkg-a" },
        ]),
      )
      .digest("hex");
    expect(memberSetHash(equal)).toBe(expected);
  });

  it("hashes sorted {root, package} pairs with SHA-256", () => {
    const expected = createHash("sha256")
      .update(
        JSON.stringify([
          { root: A, package: "pkg-a" },
          { root: B, package: "pkg-b" },
        ]),
      )
      .digest("hex");
    expect(memberSetHash(MEMBERS)).toBe(expected);
    expect(memberSetHash([...MEMBERS].reverse())).toBe(expected);
    expect(memberSetHash([{ root: A, package: "pkg-x" }, MEMBER_B])).not.toBe(expected);
  });
});

describe("G2b shard partial writing and reading", () => {
  it("writes v1 partial JSON at the shard path and maps the root run block", () => {
    const dir = tempWorkspaceDir();
    const partial: WorkspaceShardPartial = {
      version: 1,
      shard: 1,
      shards: 2,
      changed: false,
      base: "origin/main",
      max_tier: 1,
      only: null,
      memberSetHash: memberSetHash(MEMBERS),
      assigned: [A],
      run: workspaceRunBlock({
        root: ".",
        sha: RUN_BLOCK.sha ?? "",
        bun: RUN_BLOCK.bun ?? "",
        node: RUN_BLOCK.node ?? "",
        tools: {},
      }),
      members: [reportOf("pkg-a")],
    };
    const path = writeShardPartial(dir, partial);
    expect(path).toBe(shardPartialPath(dir, 1));
    expect(path.endsWith(".web-tops/out/workspace/shard-1.json")).toBe(true);
    const text = readFileSync(path, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(partial)));
  });

  it("reads valid partials recursively in discovery order and ignores non-shard files", () => {
    const dir = tempWorkspaceDir();
    writeRaw(dir, 1, rawPartial(1, [A], [reportOf("pkg-a")]));
    writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")]), "nested/shard-2.json");
    writeFileSync(join(dir, "install.json"), "{}");
    writeFileSync(join(dir, "notes.txt"), "ignored");
    const result = readShardReports(expectations(dir));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.map((report) => report.subject.package)).toEqual(["pkg-a", "pkg-b"]);
    }
  });

  it("validates non-null only and keeps reports in discovery order", () => {
    const dir = tempWorkspaceDir();
    writeRaw(dir, 1, rawPartial(1, [A], [reportOf("pkg-a")], { only: "tests" }));
    writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")], { only: "tests" }));
    const result = readShardReports(expectations(dir, { options: { ...OPTIONS, only: "tests" } }));
    expect(result.ok).toBe(true);
  });

  it("accepts changed true partials and refuses a changed option mismatch", () => {
    const dir = tempWorkspaceDir();
    const files = writePair(dir, { changed: true }, { changed: true });
    expect(readShardReports(expectations(dir, { options: { ...OPTIONS, changed: true } })).ok).toBe(
      true,
    );
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [
        `${files.first}: changed differs from the joining options`,
        `${files.second}: changed differs from the joining options`,
      ],
    });
  });

  it("accepts nullable run identity values, a positive seed and max_tier 3", () => {
    const dir = tempWorkspaceDir();
    const run = { sha: null, bun: null, node: null, tools: {}, seed: 3 };
    writeRaw(dir, 1, rawPartial(1, [A], [reportOf("pkg-a")], { run, max_tier: 3 }));
    writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")], { run, max_tier: 3 }));
    const result = readShardReports(
      expectations(dir, {
        options: { ...OPTIONS, maxTier: 3 },
        run: { ...RUN_BLOCK, sha: null, bun: null, node: null, seed: 3 },
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("accepts max_tier 0, seed 0 and six shards", () => {
    const dir = tempWorkspaceDir();
    const run = { ...RUN_BLOCK, seed: 0 };
    const extra = { run, max_tier: 0, shards: 6 };
    writeRaw(dir, 1, rawPartial(1, [A], [reportOf("pkg-a")], extra));
    writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")], extra));
    writeRaw(dir, 3, rawPartial(3, [], [], extra));
    writeRaw(dir, 4, rawPartial(4, [], [], extra));
    writeRaw(dir, 5, rawPartial(5, [], [], extra));
    writeRaw(dir, 6, rawPartial(6, [], [], extra));
    expect(
      readShardReports(
        expectations(dir, {
          options: { ...OPTIONS, maxTier: 0 },
          run: { ...RUN_BLOCK, seed: 0 },
        }),
      ).ok,
    ).toBe(true);
  });

  it("ignores non-shard filenames and reads shard-12.json as a partial", () => {
    const dir = tempWorkspaceDir();
    writePair(dir);
    writeFileSync(join(dir, "shard-1.json.bak"), "not json");
    writeFileSync(join(dir, "xshard-1.json"), "not json");
    writeFileSync(join(dir, "shard-ab.json"), "not json");
    expect(readShardReports(expectations(dir)).ok).toBe(true);
    const twelve = join(dir, "shard-12.json");
    writeFileSync(twelve, "not json");
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${twelve} is not valid JSON`],
    });
  });

  it("refuses a missing or non-directory join directory and an empty directory", () => {
    const root = mkdtempSync(join(tmpdir(), "wt-shard-dir-"));
    roots.push(root);
    const missing = join(root, "missing");
    expect(readShardReports(expectations(missing))).toEqual({
      ok: false,
      problems: [`${missing} could not be read`],
    });
    const file = join(root, "file");
    writeFileSync(file, "x");
    expect(readShardReports(expectations(file))).toEqual({
      ok: false,
      problems: [`${file} is not a directory`],
    });
    expect(readShardReports(expectations(root))).toEqual({
      ok: false,
      problems: [`no workspace shard partials found in ${root}`],
    });
  });

  it("refuses corrupt JSON with the file path", () => {
    const dir = tempWorkspaceDir();
    const file = join(dir, "shard-1.json");
    writeFileSync(file, "not json");
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${file} is not valid JSON`],
    });
  });

  it.each<[string, (base: Record<string, unknown>) => unknown, string]>([
    ["not an object", () => [], "partial must be an object"],
    ["version", (base) => ({ ...base, version: 2 }), "version must be 1"],
    ["bad shards", (base) => ({ ...base, shards: 0 }), "shard/shards are not a valid shard pair"],
    [
      "too many shards",
      (base) => ({ ...base, shards: 7 }),
      "shard/shards are not a valid shard pair",
    ],
    [
      "bad shard index",
      (base) => ({ ...base, shard: 0 }),
      "shard/shards are not a valid shard pair",
    ],
    [
      "shard above count",
      (base) => ({ ...base, shard: 3 }),
      "shard/shards are not a valid shard pair",
    ],
    [
      "shards string",
      (base) => ({ ...base, shards: "2" }),
      "shard/shards are not a valid shard pair",
    ],
    [
      "shard string",
      (base) => ({ ...base, shard: "1" }),
      "shard/shards are not a valid shard pair",
    ],
    [
      "shards negative",
      (base) => ({ ...base, shards: -1 }),
      "shard/shards are not a valid shard pair",
    ],
    [
      "filename mismatch",
      (base) => ({ ...base, shard: 2 }),
      "shard number does not match its filename",
    ],
    ["changed", (base) => ({ ...base, changed: "yes" }), "changed must be a boolean"],
    ["base", (base) => ({ ...base, base: "" }), "base must be a non-empty string"],
    ["max_tier", (base) => ({ ...base, max_tier: 4 }), "max_tier must be 0..3"],
    ["only", (base) => ({ ...base, only: 3 }), "only must be null or a non-empty string"],
    [
      "memberSetHash",
      (base) => ({ ...base, memberSetHash: "bad" }),
      "memberSetHash must be a SHA-256 hex digest",
    ],
    [
      "assigned type",
      (base) => ({ ...base, assigned: "packages/a" }),
      "assigned must be a unique string array",
    ],
    [
      "assigned empty item",
      (base) => ({ ...base, assigned: [""] }),
      "assigned must be a unique string array",
    ],
    [
      "assigned duplicate",
      (base) => ({ ...base, assigned: [A, A] }),
      "assigned must be a unique string array",
    ],
    ["run", (base) => ({ ...base, run: {} }), "run is not a root run block"],
    [
      "run sha",
      (base) => ({ ...base, run: { ...RUN_BLOCK, sha: "bad" } }),
      "run is not a root run block",
    ],
    [
      "run bun",
      (base) => ({ ...base, run: { ...RUN_BLOCK, bun: "" } }),
      "run is not a root run block",
    ],
    [
      "run node",
      (base) => ({ ...base, run: { ...RUN_BLOCK, node: 3 } }),
      "run is not a root run block",
    ],
    [
      "run tools",
      (base) => ({ ...base, run: { ...RUN_BLOCK, tools: { a: 1 } } }),
      "run is not a root run block",
    ],
    [
      "run seed",
      (base) => ({ ...base, run: { ...RUN_BLOCK, seed: -1 } }),
      "run is not a root run block",
    ],
    ["members type", (base) => ({ ...base, members: {} }), "embedded member report is invalid"],
    ["member report", (base) => ({ ...base, members: [{}] }), "embedded member report is invalid"],
    ["not object null", () => null, "partial must be an object"],
    ["not object string", () => "x", "partial must be an object"],
    ["not object number", () => 3, "partial must be an object"],
    ["base type", (base) => ({ ...base, base: 3 }), "base must be a non-empty string"],
    ["max_tier negative", (base) => ({ ...base, max_tier: -1 }), "max_tier must be 0..3"],
    ["max_tier fractional", (base) => ({ ...base, max_tier: 1.5 }), "max_tier must be 0..3"],
    ["only empty", (base) => ({ ...base, only: "" }), "only must be null or a non-empty string"],
    [
      "hash prefix",
      (base) => ({ ...base, memberSetHash: `z${"a".repeat(64)}` }),
      "memberSetHash must be a SHA-256 hex digest",
    ],
    [
      "hash suffix",
      (base) => ({ ...base, memberSetHash: `${"a".repeat(64)}z` }),
      "memberSetHash must be a SHA-256 hex digest",
    ],
    [
      "hash short",
      (base) => ({ ...base, memberSetHash: "a".repeat(63) }),
      "memberSetHash must be a SHA-256 hex digest",
    ],
    [
      "hash long",
      (base) => ({ ...base, memberSetHash: "a".repeat(65) }),
      "memberSetHash must be a SHA-256 hex digest",
    ],
    [
      "hash nonhex",
      (base) => ({ ...base, memberSetHash: "g".repeat(64) }),
      "memberSetHash must be a SHA-256 hex digest",
    ],
    [
      "run sha prefix",
      (base) => ({ ...base, run: { ...RUN_BLOCK, sha: `z${"a".repeat(40)}` } }),
      "run is not a root run block",
    ],
    [
      "run sha suffix",
      (base) => ({ ...base, run: { ...RUN_BLOCK, sha: `${"a".repeat(40)}z` } }),
      "run is not a root run block",
    ],
    [
      "run sha short",
      (base) => ({ ...base, run: { ...RUN_BLOCK, sha: "a".repeat(39) } }),
      "run is not a root run block",
    ],
    [
      "run sha long",
      (base) => ({ ...base, run: { ...RUN_BLOCK, sha: "a".repeat(41) } }),
      "run is not a root run block",
    ],
    [
      "run sha nonhex",
      (base) => ({ ...base, run: { ...RUN_BLOCK, sha: "g".repeat(40) } }),
      "run is not a root run block",
    ],
    [
      "run tools array",
      (base) => ({ ...base, run: { ...RUN_BLOCK, tools: [] } }),
      "run is not a root run block",
    ],
    [
      "run seed fractional",
      (base) => ({ ...base, run: { ...RUN_BLOCK, seed: 1.5 } }),
      "run is not a root run block",
    ],
    [
      "member exit code",
      (base) => ({ ...base, members: [{ ...reportOf("pkg-a"), exit_code: 2 }] }),
      "embedded member report is invalid",
    ],
  ])("refuses corrupt partial field %s", (_name, mutate, message) => {
    const dir = tempWorkspaceDir();
    const file = writeRaw(dir, 1, mutate(rawPartial(1, [A], [reportOf("pkg-a")])));
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${file}: ${message}`],
    });
  });
});

describe("G2b join completeness, metadata and assignment validation", () => {
  it("refuses missing shards", () => {
    const dir = tempWorkspaceDir();
    writeRaw(dir, 1, rawPartial(1, [A], [reportOf("pkg-a")]));
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: ["missing shard 2/2"],
    });
  });

  it("refuses duplicate shards", () => {
    const dir = tempWorkspaceDir();
    const files = writePair(dir);
    writeRaw(dir, 1, rawPartial(1, [A], [reportOf("pkg-a")]), "copy/shard-1.json");
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${files.first}: duplicate shard 1/2`],
    });
  });

  it("refuses a shard count that differs from the others", () => {
    const dir = tempWorkspaceDir();
    const files = writePair(dir, {}, { shards: 3 });
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${files.first}: shard count differs from 3`, "missing shard 3/3"],
    });
  });

  it.each([
    [
      "commit",
      { run: { ...RUN_BLOCK, sha: "b".repeat(40) } },
      "commit differs from the joining checkout",
    ],
    ["base", { base: "origin/next" }, "base differs from the joining checkout"],
    ["max_tier", { max_tier: 2 }, "max_tier differs from the joining options"],
    ["only", { only: "tests" }, "only differs from the joining options"],
    [
      "memberSetHash",
      { memberSetHash: "c".repeat(64) },
      "memberSetHash differs from the joining workspace",
    ],
  ])("refuses mismatched %s", (_name, overrides, message) => {
    const dir = tempWorkspaceDir();
    const files = writePair(dir, overrides);
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${files.first}: ${message}`],
    });
  });

  it("refuses unknown member roots and members with no covering shard", () => {
    const dir = tempWorkspaceDir();
    const first = writeRaw(dir, 1, rawPartial(1, ["ghost"], [reportOf("pkg-ghost")]));
    writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")]));
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${first}: unknown member root ghost`],
    });
  });

  it("refuses a shard whose assigned roots and embedded reports differ in count", () => {
    const dir = tempWorkspaceDir();
    const first = writeRaw(dir, 1, rawPartial(1, [A], []));
    writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")]));
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [
        `${first}: assigned roots and embedded reports differ`,
        `${first}: embedded report does not match member ${A}`,
      ],
    });
  });

  it("refuses an embedded report that does not match its assigned member", () => {
    const dir = tempWorkspaceDir();
    const first = writeRaw(dir, 1, rawPartial(1, [A], [{ ...reportOf("pkg-a"), class: "cli" }]));
    writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")]));
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${first}: embedded report does not match member ${A}`],
    });
  });

  it("refuses a member no shard covers", () => {
    const dir = tempWorkspaceDir();
    writeRaw(dir, 1, rawPartial(1, [A], [reportOf("pkg-a")]));
    writeRaw(dir, 2, rawPartial(2, [], []));
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`no shard covers member ${B}`],
    });
  });

  it("refuses an embedded report with the wrong package", () => {
    const dir = tempWorkspaceDir();
    const first = writeRaw(
      dir,
      1,
      rawPartial(1, [A], [{ ...reportOf("pkg-x"), class: "ts-library" }]),
    );
    writeRaw(dir, 2, rawPartial(2, [B], [reportOf("pkg-b")]));
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`${first}: embedded report does not match member ${A}`],
    });
  });

  it("refuses duplicate member roots across shards", () => {
    const dir = tempWorkspaceDir();
    const files = writePair(dir, {}, { assigned: [A], members: [reportOf("pkg-a")] });
    expect(readShardReports(expectations(dir))).toEqual({
      ok: false,
      problems: [`duplicate member root ${A} in ${files.first} and ${files.second}`],
    });
  });
});
