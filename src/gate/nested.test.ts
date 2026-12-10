import { PROTOCOL } from "../config/protocol.ts";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gateCommand, type GateDeps } from "./command.ts";
import { GATE_ROOTS, markedExec, overRunningGate } from "./nested.ts";
import { memoryIo, parseReport, tempProject, type TempProject } from "./testkit.ts";
import { REAL_TOOL_TIMEOUT } from "./test-support-timeouts.ts";
import type { Exec, ExecOptions } from "./types.ts";

/** WEB_TOPS.md section 3.1: a gate run started by a process of a run over the same project is refused. */

const root = resolve(import.meta.dirname, "../..");
const projects: TempProject[] = [];

afterEach(() => {
  for (const project of projects.splice(0)) project.cleanup();
});

function project(): string {
  const made = tempProject();
  projects.push(made);
  return realpathSync(made.dir);
}

/** The config error these tests end a run at: reaching it means the run was not refused. */
const REACHED = "config reached";

const reached = { code: 2, err: `webtops gate: ${REACHED}\n` };

const quiet: Exec = () => Promise.resolve({ code: 0, stdout: "", stderr: "" });

function deps(cwd: string, env: GateDeps["env"], over: Partial<GateDeps> = {}): GateDeps {
  return {
    cwd,
    env,
    exec: quiet,
    // No Bun version to check: these tests are not about the environment check that precedes the config.
    versions: {},
    loadConfig: () => Promise.resolve({ ok: false, errors: [REACHED] }),
    layers: () => [],
    now: () => 1000,
    ...over,
  };
}

async function gate(
  argv: readonly string[],
  of: GateDeps,
): Promise<{ code: number; err: string; out: string }> {
  const io = memoryIo();
  const code = await gateCommand(argv, io, of);
  return { code, err: io.stderr(), out: io.stdout() };
}

/** Every file under `.web-tops`, with its content. */
function outputs(dir: string): Readonly<Record<string, string>> {
  const under = join(dir, ".web-tops");
  const files = readdirSync(under, { recursive: true, withFileTypes: true }).filter((entry) =>
    entry.isFile(),
  );
  return Object.fromEntries(
    files.map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [relative(under, path), readFileSync(path, "utf8")];
    }),
  );
}

function leaveOutputs(dir: string): void {
  mkdirSync(join(dir, ".web-tops", "out", "tests"), { recursive: true });
  writeFileSync(join(dir, ".web-tops", "out", "tests", "vitest.config.mjs"), "outer\n");
  writeFileSync(join(dir, ".web-tops", "report.json"), "outer report\n");
}

const message = (argv: string): string =>
  `webtops gate: refused "${argv}": it was started by a gate run over this project (named in WEBTOPS_GATE_ROOTS), whose .web-tops/out it would delete\n`;

const marked = (...roots: string[]) => ({ [GATE_ROOTS]: roots.join("\n") });

describe("the marker", () => {
  it.each([{}, { [GATE_ROOTS]: "" }])(
    "is this root alone where the run was given %j",
    async (env) => {
      const dir = project();
      let given: ExecOptions["env"];
      const exec: Exec = (_command, _args, options) => {
        given = options?.env;
        return quiet("x", []);
      };
      await markedExec(exec, dir, env)("tool", []);
      expect(given?.[GATE_ROOTS]).toBe(dir);
    },
  );

  it("is every outer root and this one, whatever environment the caller of exec gives", async () => {
    const dir = project();
    const seen: ExecOptions[] = [];
    const exec: Exec = (_command, _args, options) => {
      seen.push(options ?? {});
      return quiet("x", []);
    };
    const wrapped = markedExec(exec, dir, { A: "1", ...marked("/outer") });
    await wrapped("tool", []);
    await wrapped("tool", [], { cwd: "/elsewhere", env: { B: "2" }, timeoutMs: 5 });
    const roots = `/outer\n${dir}`;
    expect(GATE_ROOTS).toBe("WEBTOPS_GATE_ROOTS");
    expect(seen).toEqual([
      { env: { A: "1", [GATE_ROOTS]: roots } },
      { cwd: "/elsewhere", env: { B: "2", [GATE_ROOTS]: roots }, timeoutMs: 5 },
    ]);
  });

  it("covers the root, and the copies its mutation run works in, and nothing else", () => {
    const dir = project();
    const sandbox = join(dir, ".web-tops", "out", "mutation", ".stryker-tmp", "sandbox-1");
    mkdirSync(join(sandbox, "examples", "one"), { recursive: true });
    mkdirSync(join(dir, "examples", "one"), { recursive: true });
    const env = marked("/not-this", dir);
    expect(overRunningGate(dir, env)).toBe(true);
    expect(overRunningGate(sandbox, env)).toBe(true);
    expect(overRunningGate(join(sandbox, "examples", "one"), env)).toBe(true);
    expect(overRunningGate(join(dir, "examples", "one"), env)).toBe(false);
    expect(overRunningGate(`${dir}-beside`, env)).toBe(false);
    // A folder whose name only begins like the sandboxes' is not one of them.
    const lookalike = join(dir, ".web-tops", "out", "mutation", ".stryker-tmpX", "sandbox-1");
    mkdirSync(lookalike, { recursive: true });
    expect(overRunningGate(lookalike, env)).toBe(false);
    expect(overRunningGate(join(dir, ".web-tops", "out", "mutation"), env)).toBe(false);
    expect(overRunningGate(join(dir, ".web-tops", "out", "mutation", "kept"), env)).toBe(false);
    expect(overRunningGate(project(), env)).toBe(false);
    expect(overRunningGate(dir, {})).toBe(false);
    expect(overRunningGate(dir, marked(""))).toBe(false);
  });
});

describe("a gate started by a run over the same project is refused before it touches anything", () => {
  it("plant: the same root, with its outputs left byte for byte", async () => {
    const dir = project();
    leaveOutputs(dir);
    const before = outputs(dir);
    const refused = await gate(["--shard", "1/5"], deps(dir, marked(dir)));
    // The exit code and the text an older test of this repo expects of `--shard 1/5`: 2, naming the flag. The config,
    // which these dependencies would refuse by name, is never read.
    expect(refused).toEqual({ code: 2, out: "", err: message("gate --shard 1/5") });
    expect(refused.err).toContain("--shard");
    expect(outputs(dir)).toEqual(before);
  });

  it.each([
    [[], "gate"],
    [["--join", "shards"], "gate --join shards"],
  ])("plant: %j too", async (argv, shown) => {
    const dir = project();
    expect(await gate(argv, deps(dir, marked(dir)))).toMatchObject({
      code: 2,
      err: message(shown),
    });
  });

  it("plant: a symlink to the root, and a relative path to it", async () => {
    const dir = project();
    const link = join(project(), "link");
    symlinkSync(dir, link);
    for (const cwd of [link, relative(process.cwd(), dir)]) {
      expect(await gate([], deps(cwd, marked(dir))), cwd).toMatchObject({
        code: 2,
        err: message("gate"),
      });
    }
  });

  it("lets through another root, a dry run of the same one, and a run with no marker", async () => {
    const dir = project();
    expect(await gate([], deps(project(), marked(dir)))).toMatchObject(reached);
    expect(await gate(["--dry-run"], deps(dir, marked(dir)))).toMatchObject(reached);
    expect(await gate([], deps(dir, {}))).toMatchObject(reached);
  });

  it("prints each config error of a run it lets through on its own line", async () => {
    const loadConfig = () => Promise.resolve({ ok: false as const, errors: ["one", "two"] });
    const done = await gate([], deps(project(), {}, { loadConfig }));
    expect(done.err).toBe("webtops gate: one\nwebtops gate: two\n");
  });

  it("still answers a usage error as one", async () => {
    const dir = project();
    expect(await gate(["--shard", "1/7"], deps(dir, marked(dir)))).toMatchObject({
      code: 2,
      err: "webtops gate: --shard supports at most 6 shards, got 1/7\n",
    });
  });
});

/** A project whose one layer to run is a custom command, a script that starts the gate over this same project. */
function projectStartingItsGate(): string {
  const dir = project();
  const off = "{ enabled: false, reason: fixture }";
  writeFileSync(
    join(dir, "web-tops.yaml"),
    [
      'protocol: "' + PROTOCOL + '"',
      'version: "0.1.0"',
      "package: pkg",
      "class: ts-library",
      "enforce: ratchet",
      "gates:",
      ...["hygiene", "tests", "coverage", "crap", "mutation"].map((id) => `  ${id}: ${off}`),
      "layers:",
      `  size_limit: ${off}`,
      "  custom: [{ id: again, tier: 1, command: bun again.mjs, report: again.json }]",
      `laws: ${off}`,
      "",
    ].join("\n"),
  );
  writeFileSync(join(dir, "package.json"), '{ "name": "pkg", "private": true }\n');
  // The baseline is read from git, so the project is a repository with a commit.
  const git = (...args: readonly string[]) =>
    execFileSync("git", [...args], { cwd: dir, timeout: REAL_TOOL_TIMEOUT, stdio: "ignore" });
  writeFileSync(
    join(dir, "again.mjs"),
    [
      'import { execFileSync, spawnSync } from "node:child_process";',
      'import { existsSync, writeFileSync } from "node:fs";',
      'writeFileSync(".web-tops/out/kept", "outer\\n");',
      `const inner = spawnSync("bun", [${JSON.stringify(join(root, "src/cli/main.ts"))}, "gate"], { encoding: "utf8" });`,
      'console.error(`inner ${inner.status}, kept ${existsSync(".web-tops/out/kept")}: ${inner.stderr.trim()}`);',
      "process.exit(1);",
      "",
    ].join("\n"),
  );
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base");
  git("branch", "origin/main");
  return dir;
}

function cli(cwd: string, args: readonly string[], env: Readonly<Record<string, string>> = {}) {
  return spawnSync("bun", [join(root, "src/cli/main.ts"), "gate", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, [GATE_ROOTS]: "", ...env },
    timeout: REAL_TOOL_TIMEOUT,
  });
}

describe("real processes, over projects of their own", () => {
  // Not this repository: were the refusal lost, a run here must find nothing of this repository to remove.
  it(
    "refuses a gate given the marker",
    () => {
      const dir = project();
      const done = cli(dir, ["--shard", "1/5"], { [GATE_ROOTS]: dir });
      expect(done.status).toBe(2);
      expect(done.stderr).toBe(message("gate --shard 1/5"));
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "marks what a layer starts, so the gate it starts over the same project is refused and removes nothing",
    () => {
      const dir = projectStartingItsGate();
      const outer = cli(dir, ["--json"]);
      const report = parseReport(outer.stdout);
      expect(report.layers.find((layer) => layer.id === "again")?.findings[0]?.message).toContain(
        `inner 2, kept true: ${message("gate").trim()}`,
      );
    },
    2 * REAL_TOOL_TIMEOUT,
  );
});
