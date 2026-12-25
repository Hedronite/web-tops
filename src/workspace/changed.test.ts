import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateReport } from "../config/report.ts";
import { parseConfig } from "../config/validate.ts";
import { toGateConfig } from "../gate/adapter.ts";
import { parseGateArgs } from "../gate/options.ts";
import type { Exec, ExecResult, GateOptions } from "../gate/types.ts";
import { changedMemberRoots } from "./changed.ts";
import { synthSkippedReport } from "./install.ts";
import type { WorkspaceMember, WorkspaceRoot } from "./types.ts";
import { PROTOCOL } from "../config/protocol.ts";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OPTIONS: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

const MERGE = "m".repeat(40);

function ok(stdout: string): ExecResult {
  return { code: 0, stdout, stderr: "" };
}

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-changed-"));
  roots.push(dir);
  return dir;
}

function rootOf(dir: string): WorkspaceRoot {
  const parsed = parseConfig(
    `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`,
  );
  if (!parsed.ok) throw new Error("fixture root config");
  return { dir, real: dir, config: parsed.value, package: "root-pkg", protocol: PROTOCOL };
}

interface Spec {
  readonly root: string;
  readonly pkg: string;
  readonly manifest?: unknown;
  readonly text?: string;
}

function memberOf(dir: string, spec: Spec): WorkspaceMember {
  const memberDir = join(dir, spec.root);
  mkdirSync(memberDir, { recursive: true });
  if (spec.text !== undefined) {
    writeFileSync(join(memberDir, "package.json"), spec.text);
  } else if (spec.manifest !== undefined) {
    writeFileSync(join(memberDir, "package.json"), JSON.stringify(spec.manifest));
  }
  const parsed = parseConfig(
    `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: ${JSON.stringify(spec.pkg)}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`,
  );
  if (!parsed.ok) throw new Error("fixture member config");
  return {
    root: spec.root,
    dir: memberDir,
    real: memberDir,
    package: spec.pkg,
    config: parsed.value,
    gateConfig: toGateConfig(parsed.value, { dependsOnAstro: false }),
    reportPath: join(memberDir, ".web-tops", "report.json"),
    reportPathRelative: `${spec.root}/.web-tops/report.json`,
  };
}

function manifest(name: string, sections: Readonly<Record<string, unknown>> = {}): unknown {
  return { name, ...sections };
}

function workspace(specs: readonly Spec[]): {
  readonly root: WorkspaceRoot;
  readonly members: readonly WorkspaceMember[];
} {
  const dir = tempRoot();
  return { root: rootOf(dir), members: specs.map((spec) => memberOf(dir, spec)) };
}

interface GitOptions {
  readonly diff?: string;
  readonly untracked?: string;
  readonly shallow?: boolean;
  readonly inside?: ExecResult;
  readonly verify?: ExecResult;
  readonly merge?: ExecResult;
  readonly diffResult?: ExecResult;
  readonly untrackedResult?: ExecResult;
}

type GitHandler = (options: GitOptions, args: readonly string[]) => ExecResult;

const REV_PARSERS: ReadonlyMap<string, GitHandler> = new Map([
  ["--is-inside-work-tree", (options) => options.inside ?? ok("true")],
  ["--is-shallow-repository", (options) => ok(options.shallow === true ? "true" : "false")],
  ["--verify", (options) => options.verify ?? ok("0")],
]);

const COMMAND_HANDLERS: ReadonlyMap<string, GitHandler> = new Map([
  [
    "rev-parse",
    (options, args) => {
      const parser = REV_PARSERS.get(args[1] ?? "");
      return parser === undefined ? ok("") : parser(options, args);
    },
  ],
  ["merge-base", (options) => options.merge ?? ok(MERGE)],
  ["-c", (options) => options.diffResult ?? ok(options.diff ?? "")],
  ["ls-files", (options) => options.untrackedResult ?? ok(options.untracked ?? "")],
]);

function dispatchGit(options: GitOptions, args: readonly string[]): ExecResult {
  const handler = COMMAND_HANDLERS.get(args[0] ?? "");
  if (handler === undefined) return ok("");
  return handler(options, args);
}

function fakeGit(options: GitOptions = {}): Exec {
  return (command, args) => {
    const result = command === "git" ? dispatchGit(options, args) : ok("");
    return Promise.resolve(result);
  };
}

async function activeFor(
  specs: readonly Spec[],
  git: GitOptions,
): Promise<{ readonly active: readonly string[]; readonly fallback: boolean }> {
  const { root, members } = workspace(specs);
  const result = await changedMemberRoots(fakeGit(git), root, "origin/main", members);
  if (!result.ok) throw new Error(result.problems.join("; "));
  return { active: [...result.active].sort(), fallback: result.fallback };
}

const BASE_SPECS: readonly Spec[] = [
  { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
  { root: "packages/b", pkg: "@demo/b", manifest: manifest("@demo/b") },
];

describe("G2c changed git inspection", () => {
  it("fails closed on a shallow clone, missing base, no merge base and no worktree", async () => {
    const { root, members } = workspace(BASE_SPECS);
    const shallow = await changedMemberRoots(
      fakeGit({ shallow: true }),
      root,
      "origin/main",
      members,
    );
    expect(shallow).toEqual({
      ok: false,
      problems: [
        "this is a shallow clone, so the merge base cannot be found; check out with fetch-depth: 0 (WEB_TOPS.md section 11)",
      ],
    });
    const missing = await changedMemberRoots(
      fakeGit({ verify: { code: 1, stdout: "", stderr: "" } }),
      root,
      "origin/gone",
      members,
    );
    expect(missing).toEqual({
      ok: false,
      problems: ["the base origin/gone does not exist in this checkout"],
    });
    const noBase = await changedMemberRoots(
      fakeGit({ merge: { code: 1, stdout: "", stderr: "" } }),
      root,
      "origin/main",
      members,
    );
    expect(noBase).toEqual({
      ok: false,
      problems: ["there is no merge base between HEAD and origin/main"],
    });
    const outside = await changedMemberRoots(
      fakeGit({ inside: { code: 128, stdout: "", stderr: "fatal" } }),
      root,
      "origin/main",
      members,
    );
    expect(outside).toEqual({ ok: false, problems: ["not a git work tree: fatal"] });
  });

  it("fails closed when diff or untracked listing fails, naming the reason", async () => {
    const { root, members } = workspace(BASE_SPECS);
    const diff = await changedMemberRoots(
      fakeGit({ diffResult: { code: 1, stdout: "", stderr: "boom" } }),
      root,
      "origin/main",
      members,
    );
    expect(diff).toEqual({ ok: false, problems: ["could not diff changed files: boom"] });
    const untracked = await changedMemberRoots(
      fakeGit({ untrackedResult: { code: 1, stdout: "", stderr: "" } }),
      root,
      "origin/main",
      members,
    );
    expect(untracked).toEqual({
      ok: false,
      problems: ["could not list untracked files: git failed"],
    });
    const blank = await changedMemberRoots(
      fakeGit({ untrackedResult: { code: 1, stdout: "", stderr: "  \n" } }),
      root,
      "origin/main",
      members,
    );
    expect(blank).toEqual({
      ok: false,
      problems: ["could not list untracked files: git failed"],
    });
  });

  it("skips all members when no paths changed and reads NUL-separated paths", async () => {
    expect(await activeFor(BASE_SPECS, {})).toEqual({ active: [], fallback: false });
    expect(
      await activeFor(BASE_SPECS, {
        diff: "\0packages/a/src/index.ts\0\0",
        untracked: "packages/b/new.ts\0",
      }),
    ).toEqual({ active: ["packages/a", "packages/b"], fallback: false });
    expect(
      await activeFor(BASE_SPECS, {
        untracked:
          ".web-tops/report.json\0packages/a/.web-tops/report.json\0.web-tops/out/workspace/shard-1.json\0",
      }),
    ).toEqual({ active: [], fallback: false });
    expect(await activeFor(BASE_SPECS, { untracked: ".web-tops/other.txt\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
  });

  it("falls back to all members for a root/shared path, unknown path or ambiguous nested root", async () => {
    expect(await activeFor(BASE_SPECS, { diff: "package.json\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    expect(await activeFor(BASE_SPECS, { untracked: "notes.txt\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    expect(await activeFor(BASE_SPECS, { diff: "tools/script.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    const nested: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      { root: "packages/a/sub", pkg: "@demo/asub", manifest: manifest("@demo/asub") },
      { root: "packages/b", pkg: "@demo/b", manifest: manifest("@demo/b") },
    ];
    expect(await activeFor(nested, { diff: "packages/a/sub/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/a/sub", "packages/b"],
      fallback: true,
    });
  });
});

describe("G2c generated paths normalisation", () => {
  it("strips leading ./ and trailing slashes and ignores generated paths but not member sources", async () => {
    const { root, members } = workspace(BASE_SPECS);
    const customRoot = {
      ...root,
      config: { ...root.config, report: { ...root.config.report, path: "./custom-report/" } },
    };
    const customMembers = members.map((member) => ({
      ...member,
      reportPathRelative: "./custom-report/",
    }));
    const result = await changedMemberRoots(
      fakeGit({
        untracked:
          "custom-report/out.json\0packages/a/.web-tops/out/x.json\0packages/b/.web-tops/out/y.json\0packages/a/src/new.ts\0",
      }),
      customRoot,
      "origin/main",
      customMembers,
    );
    expect(result).toEqual({ ok: true, active: new Set(["packages/a"]), fallback: false });
  });
});

describe("G2c reverse transitive dependency closure", () => {
  it("gates direct members and transitive dependents across all four dependency sections", async () => {
    const specs: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      {
        root: "packages/b",
        pkg: "@demo/b",
        manifest: manifest("@demo/b", { dependencies: { "@demo/a": "workspace:*" } }),
      },
      {
        root: "packages/c",
        pkg: "@demo/c",
        manifest: manifest("@demo/c", { devDependencies: { "@demo/b": "^1.0.0" } }),
      },
      {
        root: "packages/d",
        pkg: "@demo/d",
        manifest: manifest("@demo/d", { peerDependencies: { "@demo/c": "*" } }),
      },
      {
        root: "packages/e",
        pkg: "@demo/e",
        manifest: manifest("@demo/e", { optionalDependencies: { "@demo/d": "*" } }),
      },
    ];
    expect(await activeFor(specs, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b", "packages/c", "packages/d", "packages/e"],
      fallback: false,
    });
    expect(await activeFor(specs, { diff: "packages/b/x.ts\0" })).toEqual({
      active: ["packages/b", "packages/c", "packages/d", "packages/e"],
      fallback: false,
    });
  });

  it("handles cycles without looping", async () => {
    const specs: readonly Spec[] = [
      {
        root: "packages/a",
        pkg: "@demo/a",
        manifest: manifest("@demo/a", { dependencies: { "@demo/b": "*" } }),
      },
      {
        root: "packages/b",
        pkg: "@demo/b",
        manifest: manifest("@demo/b", { dependencies: { "@demo/a": "*" } }),
      },
    ];
    expect(await activeFor(specs, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: false,
    });
  });

  it("follows workspace, file and link paths, root-relative fallback and ignores placeholders", async () => {
    const specs: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      {
        root: "packages/pw",
        pkg: "@demo/pw",
        manifest: manifest("@demo/pw", { dependencies: { alias: "workspace:../a" } }),
      },
      {
        root: "packages/pf",
        pkg: "@demo/pf",
        manifest: manifest("@demo/pf", { dependencies: { alias: "file:../a" } }),
      },
      {
        root: "packages/pl",
        pkg: "@demo/pl",
        manifest: manifest("@demo/pl", { dependencies: { alias: "link:../a" } }),
      },
      {
        root: "packages/w",
        pkg: "@demo/w",
        manifest: manifest("@demo/w", { dependencies: { alias: "file:packages/a" } }),
      },
      {
        root: "packages/n",
        pkg: "@demo/n",
        manifest: manifest("@demo/n", { dependencies: { "@demo/a": "file:../a" } }),
      },
      {
        root: "packages/q",
        pkg: "@demo/q",
        manifest: manifest("@demo/q", {
          dependencies: { one: "workspace:*", two: "workspace:^", three: "workspace:~" },
        }),
      },
    ];
    expect(await activeFor(specs, { diff: "packages/a/x.ts\0" })).toEqual({
      active: [
        "packages/a",
        "packages/n",
        "packages/pf",
        "packages/pl",
        "packages/pw",
        "packages/w",
      ],
      fallback: false,
    });
    expect(await activeFor(specs, { diff: "packages/q/x.ts\0" })).toEqual({
      active: ["packages/q"],
      fallback: false,
    });
  });

  it("falls back to all members on unreadable or ambiguous manifests and malformed dependency fields", async () => {
    const missing: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      { root: "packages/b", pkg: "@demo/b" },
    ];
    expect(await activeFor(missing, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    const malformed: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      { root: "packages/b", pkg: "@demo/b", text: "{ not json" },
    ];
    expect(await activeFor(malformed, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    const noName: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      { root: "packages/b", pkg: "@demo/b", manifest: { version: "1.0.0" } },
    ];
    expect(await activeFor(noName, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    const duplicate: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/same") },
      { root: "packages/b", pkg: "@demo/b", manifest: manifest("@demo/same") },
    ];
    expect(await activeFor(duplicate, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    const badSection: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      { root: "packages/b", pkg: "@demo/b", manifest: manifest("@demo/b", { dependencies: [] }) },
    ];
    expect(await activeFor(badSection, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    const primitiveSection: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      { root: "packages/b", pkg: "@demo/b", manifest: manifest("@demo/b", { dependencies: 1 }) },
    ];
    expect(await activeFor(primitiveSection, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    const badSpec: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      {
        root: "packages/b",
        pkg: "@demo/b",
        manifest: manifest("@demo/b", { dependencies: { a: 1 } }),
      },
    ];
    expect(await activeFor(badSpec, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
    for (const text of ["null", "[]", '"x"', "3"]) {
      const primitive: readonly Spec[] = [
        { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
        { root: "packages/b", pkg: "@demo/b", text },
      ];
      expect(await activeFor(primitive, { diff: "packages/a/x.ts\0" })).toEqual({
        active: ["packages/a", "packages/b"],
        fallback: true,
      });
    }
    const emptyName: readonly Spec[] = [
      { root: "packages/a", pkg: "@demo/a", manifest: manifest("@demo/a") },
      { root: "packages/b", pkg: "@demo/b", manifest: { name: "" } },
    ];
    expect(await activeFor(emptyName, { diff: "packages/a/x.ts\0" })).toEqual({
      active: ["packages/a", "packages/b"],
      fallback: true,
    });
  });
});

describe("G2c synthetic skipped member report", () => {
  it("writes a valid skipped report with truthful fields", () => {
    const { members } = workspace(BASE_SPECS);
    const member = members[0];
    if (member === undefined) throw new Error("fixture member");
    const report = synthSkippedReport(member, "origin/next", {
      ...OPTIONS,
      only: "tests",
      keepGoing: true,
    });
    expect(validateReport(report)).toMatchObject({ ok: true });
    expect(report).toMatchObject({
      report_version: "2.7.0",
      protocol: PROTOCOL,
      package: "@demo/a",
      class: "ts-library",
      enforce: "hard",
      enforced: true,
      base: "origin/next",
      max_tier: 1,
      only: "tests",
      keep_going: true,
      passed: true,
      exit_code: 0,
      skipped: true,
      skip_reason: "no files changed since origin/next",
      counts: { in_range: 0, ran: 0, failed: 0, not_evaluated: 0, required_not_evaluated: 0 },
    });
    expect(report.layers).toHaveLength(7);
    for (const layer of report.layers) {
      expect(layer.verdict).toBe("skip");
      expect(layer.reason).toBe("no files changed since origin/next");
      expect(layer.findings).toEqual([]);
      expect(layer.metrics).toEqual({});
      expect(layer.artifacts).toEqual([]);
    }
    const advisory = {
      ...member,
      config: { ...member.config, enforce: "advisory" as const },
    };
    expect(synthSkippedReport(advisory, "origin/next", OPTIONS)).toMatchObject({
      enforce: "advisory",
      enforced: false,
    });
  });

  it("parses --changed as an opt-in boolean and omits it otherwise", () => {
    expect(parseGateArgs(["--changed"])).toMatchObject({ ok: true, options: { changed: true } });
    const plain = parseGateArgs([]);
    expect(plain.ok ? plain.options.changed : "bad").toBeUndefined();
  });
});
