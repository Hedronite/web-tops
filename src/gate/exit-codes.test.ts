import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  gateCommand,
  motionProblems,
  pathspecs,
  planLine,
  planText,
  renderedOn,
  renderedOnly,
  selectorsOf,
  unknownOnly,
  type GateDeps,
  prepareOutDir,
  type LoadedConfig,
} from "./command.ts";
import {
  cfg,
  fakeBuiltins,
  fakeLayer,
  memoryIo,
  parseReport,
  tempProject,
  type TempProject,
} from "./testkit.ts";
import type { Exec, GateConfig, GateOptions, Layer } from "./types.ts";

const projects: TempProject[] = [];

afterEach(() => {
  for (const project of projects.splice(0)) {
    project.cleanup();
  }
});

interface Harness {
  readonly dir: string;
  readonly io: ReturnType<typeof memoryIo>;
  readonly go: (argv: string[]) => Promise<number>;
  readonly reportPath: string;
}

/** What `git ls-files` answers when `tracked` are the tracked paths: the pathspecs after `--` that match, one per line. */
function gitWith(tracked: readonly string[], calls: string[][] = []): Exec {
  return (_command, args) => {
    calls.push([...args]);
    const specs = args.slice(args.indexOf("--") + 1);
    const hits = specs.filter((spec) => tracked.includes(spec));
    return Promise.resolve({ code: 0, stdout: hits.join("\n"), stderr: "" });
  };
}

interface HarnessOptions {
  readonly exec: Exec;
  readonly layers: (config: GateConfig) => Layer[];
  readonly config: LoadedConfig;
  readonly env: Record<string, string | undefined>;
  readonly versions: { bun?: string; node?: string };
  readonly motionAllowProblems?: GateDeps["motionAllowProblems"];
}

function harness(options: Partial<HarnessOptions> = {}): Harness {
  const full: HarnessOptions = {
    exec: gitWith([]),
    layers: () => fakeBuiltins([]),
    config: { ok: true, config: cfg() },
    env: {},
    versions: { bun: "1.4.4" },
    ...options,
  };
  const project = tempProject();
  projects.push(project);
  const io = memoryIo();
  const deps: GateDeps = {
    cwd: project.dir,
    env: full.env,
    exec: full.exec,
    versions: full.versions,
    loadConfig: () => Promise.resolve(full.config),
    layers: full.layers,
    ...(full.motionAllowProblems === undefined
      ? {}
      : { motionAllowProblems: full.motionAllowProblems }),
    now: () => 1000,
  };
  return {
    dir: project.dir,
    io,
    go: (argv) => gateCommand(argv, io, deps),
    reportPath: join(project.dir, ".web-tops", "report.json"),
  };
}

describe("G2c cli: --dry-run under CI=true exits 4; every §12 exit code", () => {
  it("exits 0 when every layer passes, and prints the text report", async () => {
    const h = harness();
    expect(await h.go([])).toBe(0);
    expect(h.io.stdout()).toContain("hygiene");
    expect(h.io.stdout()).toContain("gate passed");
    expect(h.io.stderr()).toBe("");
  });

  it("exits 1 when a layer fails", async () => {
    const h = harness({ layers: () => fakeBuiltins([], { tests: "fail" }) });
    expect(await h.go([])).toBe(1);
    expect(h.io.stdout()).toContain("gate failed");
  });

  it("exits 2 and runs no layer when Chromium refuses a motion_allow selector", async () => {
    const calls: string[] = [];
    const message =
      'layers.rendered.motion_allow[0].selector: ".bad(" is not a CSS selector (SyntaxError)';
    const h = harness({
      layers: () => fakeBuiltins(calls),
      config: {
        ok: true,
        config: cfg({
          rendered: {
            reducedMotion: true,
            motionAllow: [{ selector: ".bad(", reason: "a spinner must turn" }],
            exempt: [],
          },
        }),
      },
      motionAllowProblems: () => Promise.resolve([message]),
    });
    expect(await h.go([])).toBe(2);
    expect(h.io.stderr()).toContain(message);
    expect(calls).toEqual([]);
  });
  it("exits 2 for an invalid config and prints the JSON-pointer paths on stderr", async () => {
    const h = harness({ config: { ok: false, errors: ["/gates/crap/cap: must be >= 1"] } });
    expect(await h.go([])).toBe(2);
    expect(h.io.stderr()).toContain("/gates/crap/cap: must be >= 1");
    expect(h.io.stdout()).toBe("");
    expect(existsSync(h.reportPath)).toBe(false);
  });

  it.each([
    [["--max-tier", "9"], "--max-tier"],
    [["--max-tier", "x"], "--max-tier"],
    [["--max-tier"], "--max-tier"],
    [["--only", "ghost"], 'unknown layer "ghost"'],
    [["--only"], "--only"],
    [["--base"], "--base"],
    [["--nope"], 'unknown option "--nope"'],
    [["extra"], 'unexpected argument "extra"'],
  ])("exits 2 for the usage error %j", async (argv, text) => {
    const h = harness();
    expect(await h.go(argv)).toBe(2);
    expect(h.io.stderr()).toContain(text);
  });

  it("exits 3 when Bun is below the floor, before any layer runs", async () => {
    const h = harness({ versions: { bun: "1.3.9" } });
    expect(await h.go([])).toBe(3);
    expect(h.io.stderr()).toContain("Bun 1.3.9 is below 1.4.0");
    expect(existsSync(h.reportPath)).toBe(false);
  });

  it.each([{ bun: "1.4.0" }, { bun: "1.4.4" }, { bun: "2.0.0" }, {}])(
    "runs when Bun is at or above the floor, or the gate is not under Bun: %j",
    async (versions) => {
      const h = harness({ versions });
      expect(await h.go([])).toBe(0);
    },
  );

  it("does not check the Node range: the lock and doctor do (R36)", async () => {
    const h = harness({ versions: { bun: "1.4.4", node: "18.0.0" } });
    expect(await h.go([])).toBe(0);
    const only = harness({ versions: { node: "16.0.0" } });
    expect(await only.go([])).toBe(0);
  });

  it.each(["true", "TRUE", "1", "yes"])(
    "exits 4 for --dry-run with CI=%s, before any other work",
    async (ci) => {
      const h = harness({ env: { CI: ci }, config: { ok: false, errors: ["/x: bad"] } });
      expect(await h.go(["--dry-run"])).toBe(4);
      expect(h.io.stderr()).toContain("--dry-run is refused when CI=true");
      expect(existsSync(h.reportPath)).toBe(false);
    },
  );

  it.each([undefined, "", "0", "false", "FALSE"])(
    "lets --dry-run through when CI is %j: it prints the plan, runs nothing and writes no report",
    async (ci) => {
      const calls: string[] = [];
      const h = harness({ env: { CI: ci }, layers: () => fakeBuiltins(calls) });
      expect(await h.go(["--dry-run"])).toBe(0);
      expect(calls).toEqual([]);
      expect(h.io.stdout()).toContain("dry run");
      expect(h.io.stdout()).toContain("would run");
      expect(existsSync(h.reportPath)).toBe(false);
    },
  );

  it("--json prints the report and nothing else on stdout, and the exit code does not change", async () => {
    const h = harness({ layers: () => fakeBuiltins([], { tests: "fail" }) });
    expect(await h.go(["--json"])).toBe(1);
    const parsed = parseReport(h.io.stdout());
    expect(parsed.exit_code).toBe(1);
    expect(parsed.layers.map((layer) => layer.id)).toContain("laws");
  });

  it("runs only the --only layer and keeps going under --keep-going", async () => {
    const calls: string[] = [];
    const h = harness({ layers: () => fakeBuiltins(calls, { hygiene: "fail" }) });
    expect(await h.go(["--keep-going"])).toBe(1);
    expect(calls).toHaveLength(7);
    calls.length = 0;
    expect(await h.go(["--only", "tests"])).toBe(0);
    expect(calls).toEqual(["tests"]);
  });

  it("marks a layer pulled in by --only in the dry-run plan", async () => {
    const calls: string[] = [];
    const layers = [
      fakeLayer({ id: "tests", gate: 2, calls }),
      fakeLayer({ id: "coverage", gate: 3, calls, requires: ["tests"] }),
    ];
    const h = harness({ layers: () => layers });
    expect(await h.go(["--dry-run", "--only", "coverage"])).toBe(0);
    expect(h.io.stdout()).toMatch(/would run\s+tests \(required by coverage\)\s+tier 1/);
    expect(h.io.stdout()).toMatch(/would run\s+coverage\s+tier 1/);
    expect(calls).toEqual([]);
  });

  it.each(["../escape.json", "/etc/web-tops-report.json", "a/../../escape.json", ".", ""])(
    "exits 2 with the pointer /report/path for a report.path of %j, and writes nothing",
    async (reportPath) => {
      const calls: string[] = [];
      const h = harness({
        layers: () => fakeBuiltins(calls),
        config: { ok: true, config: cfg({ reportPath }) },
      });
      expect(await h.go([])).toBe(2);
      expect(h.io.stderr()).toContain("/report/path");
      expect(calls).toEqual([]);
      expect(existsSync(h.reportPath)).toBe(false);
    },
  );

  it.each([
    ["web-tops.yaml", "web-tops.yaml"],
    ["web-tops.lock", "web-tops.lock"],
    ["package.json", "package.json"],
    ["./package.json", "package.json"],
    ["out/../web-tops.yaml", "web-tops.yaml"],
    ["Package.JSON", "package.json"],
  ])(
    "exits 2 at /report/path before any layer runs when report.path is %s, and leaves the file alone",
    async (reportPath, target) => {
      const calls: string[] = [];
      const h = harness({
        layers: () => fakeBuiltins(calls),
        config: { ok: true, config: cfg({ reportPath }) },
      });
      writeFileSync(join(h.dir, target), "precious\n");
      expect(await h.go([])).toBe(2);
      expect(h.io.stderr()).toContain("/report/path");
      expect(calls).toEqual([]);
      expect(readFileSync(join(h.dir, target), "utf8")).toBe("precious\n");
    },
  );

  it("exits 2 at /report/path when report.path names a file git tracks, and says which check refused it", async () => {
    const calls: string[] = [];
    const git: string[][] = [];
    const h = harness({
      exec: gitWith(["src/index.ts"], git),
      layers: () => fakeBuiltins(calls),
      config: { ok: true, config: cfg({ reportPath: "src/index.ts" }) },
    });
    mkdirSync(join(h.dir, "src"));
    writeFileSync(join(h.dir, "src", "index.ts"), "export {};\n");
    expect(await h.go([])).toBe(2);
    expect(h.io.stderr()).toContain("/report/path");
    expect(h.io.stderr()).toContain("a file git tracks");
    expect(calls).toEqual([]);
    expect(readFileSync(join(h.dir, "src", "index.ts"), "utf8")).toBe("export {};\n");
    expect(git[0]).toEqual(["--literal-pathspecs", "ls-files", "--", "src/index.ts"]);
  });

  it("exits 2 when report.path is a symlink to a tracked file", async () => {
    const calls: string[] = [];
    const h = harness({
      exec: gitWith(["src/index.ts"]),
      layers: () => fakeBuiltins(calls),
      config: { ok: true, config: cfg({ reportPath: "report.json" }) },
    });
    mkdirSync(join(h.dir, "src"));
    writeFileSync(join(h.dir, "src", "index.ts"), "export {};\n");
    symlinkSync(join(h.dir, "src", "index.ts"), join(h.dir, "report.json"));
    expect(await h.go([])).toBe(2);
    expect(calls).toEqual([]);
    expect(readFileSync(join(h.dir, "src", "index.ts"), "utf8")).toBe("export {};\n");
  });

  it("exits 2 when report.path is a symlink to package.json", async () => {
    const calls: string[] = [];
    const h = harness({
      layers: () => fakeBuiltins(calls),
      config: { ok: true, config: cfg({ reportPath: "report.json" }) },
    });
    writeFileSync(join(h.dir, "package.json"), "{}\n");
    symlinkSync(join(h.dir, "package.json"), join(h.dir, "report.json"));
    expect(await h.go([])).toBe(2);
    expect(calls).toEqual([]);
    expect(readFileSync(join(h.dir, "package.json"), "utf8")).toBe("{}\n");
  });

  it.each([
    [
      "git is not a repository here",
      { code: 128, stdout: "", stderr: "fatal: not a git repository" },
    ],
    [
      "git is not installed",
      { code: null, stdout: "", stderr: "", failure: "tool-missing" as const },
    ],
  ])("runs when %s: nothing is tracked, so nothing can be overwritten", async (_label, answer) => {
    const h = harness({
      exec: () => Promise.resolve(answer),
      config: { ok: true, config: cfg({ reportPath: "out/gate.json" }) },
    });
    expect(await h.go([])).toBe(0);
    expect(existsSync(join(h.dir, "out", "gate.json"))).toBe(true);
  });

  it("accepts a report.path that only looks like a protected name", async () => {
    const h = harness({ config: { ok: true, config: cfg({ reportPath: "sub/package.json" }) } });
    expect(await h.go([])).toBe(0);
    expect(existsSync(join(h.dir, "sub", "package.json"))).toBe(true);
  });

  it("accepts a nested report.path inside the config directory", async () => {
    const h = harness({ config: { ok: true, config: cfg({ reportPath: "out/deep/gate.json" }) } });
    expect(await h.go([])).toBe(0);
    expect(existsSync(join(h.dir, "out", "deep", "gate.json"))).toBe(true);
  });

  it("accepts --flag=value forms", async () => {
    const calls: string[] = [];
    const h = harness({
      layers: () => [...fakeBuiltins(calls), fakeLayer({ id: "nightly", gate: 6, tier: 2, calls })],
    });
    expect(await h.go(["--max-tier=2", "--only=nightly", "--base=main"])).toBe(0);
    expect(calls).toEqual(["nightly"]);
  });

  it("wipes a stale report and stale artifacts when the run starts, then writes a fresh report", async () => {
    let reportAtLayerStart: boolean | undefined;
    let staleArtifactAtLayerStart: boolean | undefined;
    const dirRef: { dir?: string } = {};
    const h = harness({
      layers: () => [
        fakeLayer({
          id: "hygiene",
          onRun: () => {
            const dir = dirRef.dir ?? "";
            reportAtLayerStart = existsSync(join(dir, ".web-tops", "report.json"));
            staleArtifactAtLayerStart = existsSync(join(dir, ".web-tops", "out", "lcov.info"));
          },
        }),
      ],
    });
    dirRef.dir = h.dir;
    mkdirSync(join(h.dir, ".web-tops", "out"), { recursive: true });
    writeFileSync(join(h.dir, ".web-tops", "out", "lcov.info"), "stale\n");
    writeFileSync(h.reportPath, '{"stale":true}\n');
    expect(await h.go([])).toBe(0);
    expect(reportAtLayerStart).toBe(false);
    expect(staleArtifactAtLayerStart).toBe(false);
    expect(parseReport(readFileSync(h.reportPath, "utf8"))).toMatchObject({ passed: true });
  });

  it("refuses to clear a symlinked .web-tops: exit 3, no layer runs, and the target's files survive", async () => {
    const calls: string[] = [];
    const outside = tempProject();
    projects.push(outside);
    mkdirSync(join(outside.dir, "out"), { recursive: true });
    writeFileSync(join(outside.dir, "keep.txt"), "keep\n");
    writeFileSync(join(outside.dir, "out", "lcov.info"), "keep too\n");
    const h = harness({ layers: () => fakeBuiltins(calls) });
    symlinkSync(outside.dir, join(h.dir, ".web-tops"));
    expect(await h.go([])).toBe(3);
    expect(h.io.stderr()).toContain("refusing to clear a symlinked .web-tops");
    expect(calls).toEqual([]);
    expect(readFileSync(join(outside.dir, "keep.txt"), "utf8")).toBe("keep\n");
    expect(readFileSync(join(outside.dir, "out", "lcov.info"), "utf8")).toBe("keep too\n");
    expect(lstatSync(join(h.dir, ".web-tops")).isSymbolicLink()).toBe(true);
  });

  it("refuses to clear a symlinked .web-tops/out the same way, and keeps the stale report too", async () => {
    const calls: string[] = [];
    const outside = tempProject();
    projects.push(outside);
    writeFileSync(join(outside.dir, "keep.txt"), "keep\n");
    const h = harness({ layers: () => fakeBuiltins(calls) });
    mkdirSync(join(h.dir, ".web-tops"));
    symlinkSync(outside.dir, join(h.dir, ".web-tops", "out"));
    writeFileSync(h.reportPath, "previous\n");
    expect(await h.go([])).toBe(3);
    expect(h.io.stderr()).toContain("refusing to clear a symlinked .web-tops/out");
    expect(calls).toEqual([]);
    expect(readFileSync(join(outside.dir, "keep.txt"), "utf8")).toBe("keep\n");
    expect(readFileSync(h.reportPath, "utf8")).toBe("previous\n");
  });

  it("does not look at .web-tops for --dry-run, which clears nothing", async () => {
    const outside = tempProject();
    projects.push(outside);
    const h = harness();
    symlinkSync(outside.dir, join(h.dir, ".web-tops"));
    expect(await h.go(["--dry-run"])).toBe(0);
  });

  it("leaves an existing report untouched when the run is refused or the config is invalid", async () => {
    const refused = harness({ env: { CI: "true" } });
    mkdirSync(join(refused.dir, ".web-tops"), { recursive: true });
    writeFileSync(refused.reportPath, "previous\n");
    expect(await refused.go(["--dry-run"])).toBe(4);
    expect(readFileSync(refused.reportPath, "utf8")).toBe("previous\n");
  });
});

describe("the plan lines and the motion check, one decision at a time", () => {
  it("prints a running line with its tier, and a skipped line with the reason", () => {
    expect(planLine({ id: "tests", gate: 2, tier: 1, required: true })).toBe(
      "  would run tests          tier 1",
    );
    expect(
      planLine({ id: "mutation", gate: 5, tier: 2, required: true, skip: "above tier 1" }),
    ).toBe("  skip      mutation       tier 2  above tier 1");
  });
  it("names the layer that pulled another in", () => {
    expect(
      planLine({ id: "tests", gate: 2, tier: 1, required: true, requiredBy: "coverage" }),
    ).toBe("  would run tests (required by coverage) tier 1");
  });
  it("writes the plan under its own heading", () => {
    expect(planText([{ id: "tests", gate: 2, tier: 1, required: true }])).toBe(
      "webtops gate  dry run: nothing is executed and no report is written\n\n  would run tests          tier 1\n",
    );
  });
  it("names every layer a --only id could have been", () => {
    const layers = fakeBuiltins([]);
    expect(unknownOnly("ghost", layers)).toBe(
      'unknown layer "ghost" (known: hygiene, tests, coverage, crap, mutation, build-output, laws)',
    );
    expect(unknownOnly("tests", layers)).toBeUndefined();
    expect(unknownOnly(undefined, layers)).toBeUndefined();
  });
  it("asks git for the direct path, and for the real path only when it stays inside", () => {
    const made = tempProject();
    projects.push(made);
    expect(pathspecs(made.dir, join(made.dir, ".web-tops", "report.json"))).toEqual([
      ".web-tops/report.json",
    ]);
    const outside = join(made.dir, "..", "outside-report.json");
    symlinkSync(outside, join(made.dir, "link.json"));
    expect(pathspecs(made.dir, join(made.dir, "link.json"))).toEqual(["link.json"]);
  });
  it("keeps both paths when a symlink stays inside the project, and the direct one when it leaves", () => {
    const made = tempProject();
    projects.push(made);
    writeFileSync(join(made.dir, "other.json"), "");
    symlinkSync(join(made.dir, "other.json"), join(made.dir, "inside.json"));
    expect(pathspecs(made.dir, join(made.dir, "inside.json"))).toEqual([
      "inside.json",
      "other.json",
    ]);
  });
  it.each([
    [{ code: 0, stdout: "report.json\n", stderr: "" }, 2],
    [{ code: 1, stdout: "report.json\n", stderr: "fatal" }, 0],
    [{ code: 0, stdout: " \n", stderr: "" }, 0],
  ])(
    "asks git with git and the project cwd, and treats %o as tracked when it answers",
    async (result, code) => {
      const seen: { command: string; args: readonly string[]; options: unknown }[] = [];
      const h = harness({
        exec: (command, args, options) => {
          seen.push({ command, args, options });
          return Promise.resolve(result);
        },
        config: { ok: true, config: cfg({ reportPath: "report.json" }) },
      });
      expect(await h.go([])).toBe(code);
      expect(seen[0]?.command).toBe("git");
      expect(seen[0]?.args).toEqual(["--literal-pathspecs", "ls-files", "--", "report.json"]);
      expect(seen[0]?.options).toEqual({ cwd: h.dir, env: {} });
    },
  );
  it("writes the run under .web-tops/out", () => {
    const made = tempProject();
    projects.push(made);
    expect(prepareOutDir(made.dir, undefined)).toBe(join(made.dir, ".web-tops", "out"));
  });
  it("asks nothing of the probe when rendered declares no selector", async () => {
    const options: GateOptions = {
      dryRun: false,
      json: false,
      maxTier: 1,
      keepGoing: false,
      all: false,
    };
    const config = cfg({
      rendered: { reducedMotion: false, motionAllow: [], exempt: [] },
    });
    let asked = false;
    const validate = () => {
      asked = true;
      return Promise.resolve([".bad("]);
    };
    expect(await motionProblems("/x", options, config, validate)).toEqual([]);
    expect(asked).toBe(false);
  });
  it("runs the motion check only when rendered will run, the option is not --only, and a probe is given", async () => {
    const options: GateOptions = {
      dryRun: false,
      json: false,
      maxTier: 1,
      keepGoing: false,
      all: false,
    };
    const config = cfg({
      rendered: {
        reducedMotion: false,
        motionAllow: [{ selector: "#a", reason: "a spinner must turn" }],
        exempt: [],
      },
    });
    expect(renderedOn(config)).toBe(true);
    expect(renderedOn(cfg({}))).toBe(false);
    expect(
      renderedOn(
        cfg({
          rendered: { reducedMotion: false, motionAllow: [], exempt: [] },
          subLayers: { rendered: { enabled: false } },
        }),
      ),
    ).toBe(false);
    expect(
      renderedOn(
        cfg({
          rendered: { reducedMotion: false, motionAllow: [], exempt: [] },
          subLayers: { rendered: { enabled: true } },
        }),
      ),
    ).toBe(true);
    expect(renderedOnly(options)).toBe(true);
    expect(renderedOnly({ ...options, only: "build-output" })).toBe(true);
    expect(renderedOnly({ ...options, only: "mutation" })).toBe(false);
    expect(selectorsOf(config)).toHaveLength(1);
    expect(selectorsOf(cfg({}))).toEqual([]);
    const asked: string[] = [];
    const validate = (cwd: string, entries: readonly { selector: string }[]) => {
      asked.push(cwd, ...entries.map((one) => one.selector));
      return Promise.resolve([".bad("]);
    };
    expect(await motionProblems("/x", options, config, validate)).toEqual([".bad("]);
    expect(asked).toEqual(["/x", "#a"]);
    expect(await motionProblems("/x", { ...options, only: "mutation" }, config, validate)).toEqual(
      [],
    );
    expect(await motionProblems("/x", options, cfg({}), validate)).toEqual([]);
    expect(await motionProblems("/x", options, config, undefined)).toEqual([]);
  });
});
