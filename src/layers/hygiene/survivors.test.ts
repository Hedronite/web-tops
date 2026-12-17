import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROFILES } from "../../config/profiles.ts";
import type { ExecResult } from "../../gate/types.ts";
import { audit } from "./audit.ts";
import { hygieneLayer } from "./index.ts";
import { dependencyCruiser, eslint, format, stylelint } from "./lint.ts";
import {
  readJsonOutput,
  readPackage,
  runTool,
  shapeFinding,
  unexplained,
  type StepContext,
} from "./tooling.ts";
import { contextOf, fakeExec, prepare, recorded, runHygiene } from "./testkit.ts";

/** What each step says, word for word, and the paths it writes: the messages a reader is given. */

type Prepared = ReturnType<typeof prepare>;
type Fake = ReturnType<typeof fakeExec>;

function stepOf(
  prepared: Prepared,
  fake: Fake,
  options: Parameters<typeof contextOf>[2] = {},
): StepContext {
  const ctx = contextOf(prepared, fake.exec, options);
  const dir = join(ctx.outDir, "hygiene");
  mkdirSync(dir, { recursive: true });
  return {
    ctx,
    settings: ctx.config.hygiene,
    run: (tool, args) => runTool(ctx, tool, args),
    dir,
    out: (name) => join(dir, name),
    pkg: readPackage(ctx.cwd),
  };
}

/** A tool that writes its JSON where an argument names, as ESLint and Stylelint do. */
function writesJson(args: readonly string[], text: string): void {
  const path = args[args.indexOf("--output-file") + 1] ?? "";
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const said = (findings: readonly { rule: string; message: string }[]): string[] =>
  findings.map((one) => `${one.rule}: ${one.message}`);

describe("the audit step's findings", () => {
  it("names the registry it could not reach, with what the tool printed", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      "bun audit": () => ({ code: 1, stdout: "", stderr: "enotfound registry.npmjs.org" }),
    });
    const result = await audit(stepOf(prepared, fake));
    expect(said(result.findings)).toEqual([
      "audit-unreachable: the advisory registry could not be reached: enotfound registry.npmjs.org",
    ]);
    expect(result.findings[0]).toMatchObject({ tool: "audit", verdict: "not-evaluated" });
  });

  it("reads a severity named for a prototype member as below the floor", async () => {
    const prepared = prepare();
    const stdout = JSON.stringify({
      pkg: [
        { severity: "toString", title: "a" },
        { severity: "constructor", title: "b" },
        { severity: "__proto__", title: "c" },
      ],
    });
    const fake = fakeExec(prepared.project.dir, {
      "bun audit": () => ({ code: 1, stdout, stderr: "" }),
    });
    expect((await audit(stepOf(prepared, fake))).findings).toEqual([]);
  });
  it("fails an empty result that says nothing about the registry, quoting its exit and stderr", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      "bun audit": () => ({ code: 1, stdout: "   ", stderr: "boom" }),
    });
    expect(said((await audit(stepOf(prepared, fake))).findings)).toEqual([
      "output-empty: bun audit exited 1 and printed nothing: boom",
    ]);
  });

  it("keeps the tool's JSON as the audit artifact, byte for byte", async () => {
    const prepared = prepare();
    const stdout = recorded("audit-clean.json");
    const fake = fakeExec(prepared.project.dir, {
      "bun audit": () => ({ code: 0, stdout, stderr: "" }),
    });
    const step = stepOf(prepared, fake);
    const result = await audit(step);
    const written = result.artifacts?.["audit-json"] ?? "";
    expect(written).toBe(join(step.dir, "audit.json"));
    expect(readFileSync(written, "utf8")).toBe(stdout);
  });

  it("names an advisory by the last part of its URL, else its id, else `advisory`", async () => {
    const cases: readonly (readonly [Record<string, unknown>, string])[] = [
      [{ url: "https://example.test/advisories/42" }, "42"],
      [{ id: 7 }, "7"],
      [{}, "advisory"],
    ];
    for (const [entry, rule] of cases) {
      const prepared = prepare();
      const fake = fakeExec(prepared.project.dir, {
        "bun audit": () => ({
          code: 0,
          stdout: JSON.stringify({ pkg: [{ severity: "high", title: "bad", ...entry }] }),
          stderr: "",
        }),
      });
      expect(
        (await audit(stepOf(prepared, fake))).findings.map((one) => one.rule),
        rule,
      ).toEqual([rule]);
    }
  });

  it("falls back to `advisory` for a title the tool did not give, and leaves a lower severity to the floor", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      "bun audit": () => ({
        code: 0,
        stdout: JSON.stringify({
          pkg: [{ severity: "high" }],
          low: [{ severity: "low", title: "t" }],
        }),
        stderr: "",
      }),
    });
    expect(said((await audit(stepOf(prepared, fake))).findings)).toEqual([
      "advisory: pkg: advisory (high)",
    ]);
  });

  it("fails a report that is not an object keyed by package, with the path it read", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      "bun audit": () => ({ code: 0, stdout: "[]", stderr: "" }),
    });
    expect((await audit(stepOf(prepared, fake))).findings[0]).toMatchObject({
      rule: "output-unparseable",
      message: "bun audit JSON is not an object keyed by package",
      file: ".web-tops/out/hygiene/audit.json",
    });
  });

  it("fails JSON it cannot parse, naming the tool and the file", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      "bun audit": () => ({ code: 0, stdout: "not json", stderr: "" }),
    });
    expect(said((await audit(stepOf(prepared, fake))).findings)).toEqual([
      "output-unparseable: bun audit output in .web-tops/out/hygiene/audit.json is not JSON",
    ]);
  });
});

describe("the lint steps' own words", () => {
  it("names an ESLint message without a rule or text, at the project path and line", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      eslint: (args, project) => {
        writesJson(
          args,
          JSON.stringify([{ filePath: join(project, "a.ts"), messages: [{ line: 4 }] }]),
        );
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    const result = await eslint(stepOf(prepared, fake));
    expect(said(result.findings)).toEqual(["eslint-fatal: no message"]);
    expect(result.findings[0]).toMatchObject({ tool: "eslint", file: "a.ts", line: 4 });
    expect(result.artifacts?.["eslint-json"]).toBe(
      join(prepared.project.dir, ".web-tops/out/hygiene/eslint.json"),
    );
  });

  it("fails ESLint's JSON that is not an array, and a failing run with no messages to show", async () => {
    const notArray = prepare();
    const shape = await eslint(
      stepOf(
        notArray,
        fakeExec(notArray.project.dir, {
          eslint: (args) => {
            writesJson(args, "{}");
            return { code: 0, stdout: "", stderr: "" };
          },
        }),
      ),
    );
    expect(said(shape.findings)).toEqual([
      "output-unparseable: eslint JSON is not an array of file results",
    ]);
    const quiet = prepare();
    const failed = await eslint(
      stepOf(
        quiet,
        fakeExec(quiet.project.dir, {
          eslint: (args) => {
            writesJson(args, "[]\n");
            return { code: 2, stdout: "", stderr: "no files matched" };
          },
        }),
      ),
    );
    expect(said(failed.findings)).toEqual([
      "eslint-failed: eslint exited 2 with no findings: no files matched",
    ]);
  });

  it("runs Stylelint with its own arguments, and names a warning without a rule or text", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      stylelint: (args, project) => {
        writesJson(
          args,
          JSON.stringify([{ source: join(project, "a.css"), warnings: [{ line: 2 }] }]),
        );
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    const step = stepOf(prepared, fake, { className: "astro-site" });
    const result = await stylelint(step, ["**/*.css", "**/*.astro"]);
    expect(fake.calls.find((one) => one.tool === "stylelint")?.args).toEqual([
      "--formatter",
      "json",
      "--output-file",
      join(step.dir, "stylelint.json"),
      "--allow-empty-input",
      "**/*.css",
      "**/*.astro",
    ]);
    expect(said(result.findings)).toEqual(["stylelint: no message"]);
    expect(result.findings[0]).toMatchObject({ file: "a.css", line: 2 });
    expect(result.artifacts?.["stylelint-json"]).toBe(
      join(prepared.project.dir, ".web-tops/out/hygiene/stylelint.json"),
    );
  });

  it("fails a failing Stylelint run with nothing to show, naming it", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      stylelint: (args) => {
        writesJson(args, "[]\n");
        return { code: 1, stdout: "", stderr: "boom" };
      },
    });
    expect(said((await stylelint(stepOf(prepared, fake), ["**/*.css"])).findings)).toEqual([
      "stylelint-failed: stylelint exited 1 with no findings: boom",
    ]);
  });

  it("says which formatter config is ambiguous or missing", async () => {
    const both = prepare({ "biome.json": "{}\n" });
    expect(said((await format(stepOf(both, fakeExec(both.project.dir)))).findings)).toEqual([
      "formatter-ambiguous: both a Prettier and a Biome config are present; set gates.hygiene.format.tool",
    ]);
    const neither = prepare();
    rmSync(join(neither.project.dir, "prettier.config.js"), { force: true });
    expect(said((await format(stepOf(neither, fakeExec(neither.project.dir)))).findings)).toEqual([
      "formatter-unset: no Prettier or Biome config is present; set gates.hygiene.format.tool",
    ]);
  });

  it("reads a formatted line only when it starts with [warn] and ends there", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      prettier: () => ({
        code: 1,
        stdout: [
          "[warn] a.ts",
          "[xwarn] b.ts",
          "[warn] c.ts-extra",
          "[warn] ",
          "[warn] Code style issues found in the above file(s)",
          "Code style issues found",
        ].join("\n"),
        stderr: "",
      }),
    });
    expect(said((await format(stepOf(prepared, fake))).findings)).toEqual([
      "format: a.ts is not formatted",
      "format: c.ts-extra is not formatted",
    ]);
  });

  it("fails a formatter that exited non-zero with no line to name, quoting what it printed", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      prettier: () => ({ code: 2, stdout: "", stderr: "boom" }),
    });
    expect(said((await format(stepOf(prepared, fake))).findings)).toEqual([
      "format-failed: prettier exited 2: boom",
    ]);
  });

  it("runs dependency-cruiser over src when there is one, with its own arguments", async () => {
    const prepared = prepare({ "src/a.ts": "export const a = 1;\n" });
    const fake = fakeExec(prepared.project.dir);
    await dependencyCruiser(stepOf(prepared, fake));
    expect(fake.calls.find((one) => one.tool === "depcruise")?.args).toEqual([
      "src",
      "--config",
      ".dependency-cruiser.cjs",
      "--output-type",
      "json",
    ]);
    const bare = prepare();
    const flat = fakeExec(bare.project.dir);
    await dependencyCruiser(stepOf(bare, flat));
    expect(flat.calls.find((one) => one.tool === "depcruise")?.args[0]).toBe(".");
  });

  it("fails a silent depcruise by whether it exited cleanly, quoting its exit and stderr", async () => {
    for (const [code, rule] of [
      [0, "output-empty"],
      [2, "dependency-cruiser-failed"],
    ] as const) {
      const prepared = prepare();
      const fake = fakeExec(prepared.project.dir, {
        depcruise: () => ({ code, stdout: " ", stderr: "boom" }),
      });
      expect(said((await dependencyCruiser(stepOf(prepared, fake))).findings)).toEqual([
        `${rule}: depcruise exited ${String(code)} and printed no report: boom`,
      ]);
    }
  });

  it("names only error violations, with their own fallbacks, and keeps the report", async () => {
    const prepared = prepare();
    const report = {
      summary: {
        violations: [
          { rule: { severity: "error", name: "no-circular" }, from: "a.ts", to: "b.ts" },
          { rule: { severity: "warn" }, from: "c.ts", to: "d.ts" },
          { rule: { severity: "error" }, from: 1, to: 2 },
        ],
      },
    };
    const fake = fakeExec(prepared.project.dir, {
      depcruise: () => ({ code: 0, stdout: JSON.stringify(report), stderr: "" }),
    });
    const step = stepOf(prepared, fake);
    const result = await dependencyCruiser(step);
    expect(said(result.findings)).toEqual([
      "no-circular: a.ts -> b.ts",
      "dependency-cruiser: ? -> ?",
    ]);
    expect(result.artifacts?.["dependency-cruiser-json"]).toBe(
      join(prepared.project.dir, ".web-tops/out/hygiene/dependency-cruiser.json"),
    );
    expect(readFileSync(join(step.dir, "dependency-cruiser.json"), "utf8")).toContain(
      "no-circular",
    );
  });

  it("fails depcruise JSON with no summary.violations, naming the file", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      depcruise: () => ({ code: 0, stdout: JSON.stringify({ modules: [] }), stderr: "" }),
    });
    expect((await dependencyCruiser(stepOf(prepared, fake))).findings[0]).toMatchObject({
      rule: "output-unparseable",
      message: "depcruise JSON has no summary.violations",
    });
  });
});

describe("the steps' shared words", () => {
  const result: ExecResult = { code: 3, stdout: "", stderr: "boom" };

  it("words an unexplained failure with its rule, label and count", () => {
    expect(said(unexplained("eslint", [], result, "eslint-failed", "eslint"))).toEqual([
      "eslint-failed: eslint exited 3 with no findings: boom",
    ]);
    expect(said(unexplained("eslint", [], result, "eslint-failed", "eslint", "2 files"))).toEqual([
      "eslint-failed: eslint exited 3 with 2 files: boom",
    ]);
    expect(unexplained("eslint", [], { code: 0, stdout: "", stderr: "" }, "x", "y")).toEqual([]);
    const found = [{ tool: "eslint" as const, rule: "e", verdict: "fail" as const, message: "m" }];
    expect(unexplained("eslint", found, result, "x", "y")).toEqual(found);
    expect(said(unexplained("eslint", [], { code: 2, stdout: "", stderr: " " }, "x", "y"))).toEqual(
      ["x: y exited 2 with no findings: "],
    );
  });

  it("words a shape failure with the path it read", () => {
    const prepared = prepare();
    const step = stepOf(prepared, fakeExec(prepared.project.dir));
    expect(shapeFinding("eslint", step, join(step.dir, "eslint.json"), "bad shape")).toEqual({
      tool: "eslint",
      rule: "output-unparseable",
      verdict: "fail",
      message: "bad shape",
      file: ".web-tops/out/hygiene/eslint.json",
    });
  });

  it("reads a package's fields, with empty values for a missing or broken one", () => {
    const missing = prepare();
    expect(readPackage(missing.project.dir)).toEqual({ name: "", version: "", exportsText: "" });
    const broken = prepare({ "package.json": "{not json" });
    expect(readPackage(broken.project.dir)).toEqual({ name: "", version: "", exportsText: "" });
    const odd = prepare({ "package.json": JSON.stringify({ name: 4, version: true }) });
    expect(readPackage(odd.project.dir)).toEqual({ name: "", version: "", exportsText: "" });
    const exports = { ".": "./index.js" };
    const full = prepare({
      "package.json": JSON.stringify({ name: "pkg", version: "1.0.0", type: "module", exports }),
    });
    expect(readPackage(full.project.dir)).toEqual({
      name: "pkg",
      version: "1.0.0",
      type: "module",
      exportsText: JSON.stringify(exports),
    });
  });

  it("reads a tool's JSON output, and says when there is none or it is not JSON", () => {
    const prepared = prepare();
    const step = stepOf(prepared, fakeExec(prepared.project.dir));
    const path = join(step.dir, "x.json");
    expect(readJsonOutput(step, path, "   ", "eslint")).toMatchObject({
      finding: {
        rule: "output-empty",
        message: "eslint wrote no output to .web-tops/out/hygiene/x.json",
        file: ".web-tops/out/hygiene/x.json",
      },
    });
    expect(readJsonOutput(step, path, "nope", "eslint")).toMatchObject({
      finding: {
        rule: "output-unparseable",
        message: "eslint output in .web-tops/out/hygiene/x.json is not JSON",
        file: ".web-tops/out/hygiene/x.json",
      },
    });
    expect(readJsonOutput(step, path, "[]", "eslint")).toEqual({ value: [] });
  });
});

describe("the hygiene layer's own declaration", () => {
  it("runs for every launch profile class", () => {
    expect(hygieneLayer.classes).toEqual(
      expect.arrayContaining(PROFILES.map((profile) => profile.class)),
    );
  });

  it("words a disabled step's reason, defaulting to where it was disabled", async () => {
    const prepared = prepare();
    const result = await hygieneLayer.run(
      contextOf(prepared, fakeExec(prepared.project.dir).exec, {
        steps: { stylelint: { enabled: false } },
      }),
    );
    expect(said(result.findings)).toContain("step:stylelint: disabled in web-tops.yaml");
  });
});

describe("the steps' words, one mutant each", () => {
  it("names a registry it could not reach from an http-only URL, or a POST", async () => {
    for (const printed of ["GET http://registry.npmjs.org", "POST http://registry.npmjs.org"]) {
      const prepared = prepare();
      const fake = fakeExec(prepared.project.dir, {
        "bun audit": () => ({ code: 1, stdout: "", stderr: printed }),
      });
      expect(said((await audit(stepOf(prepared, fake))).findings)).toEqual([
        `audit-unreachable: the advisory registry could not be reached: ${printed}`,
      ]);
    }
  });
  it("names an advisory by its title", async () => {
    const prepared = prepare();
    const stdout = JSON.stringify({
      pkg: [
        { severity: "high", title: "The title", url: "https://example.test/advisories/GHSA-1" },
      ],
    });
    const fake = fakeExec(prepared.project.dir, {
      "bun audit": () => ({ code: 1, stdout, stderr: "" }),
    });
    expect((await audit(stepOf(prepared, fake))).findings[0]?.message).toBe(
      "pkg: The title (high)",
    );
  });
  it("names a Stylelint warning by its own rule and text", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      stylelint: (args) => {
        writesJson(
          args,
          JSON.stringify([
            { source: "a.css", warnings: [{ rule: "color-x", text: "Bad color", line: 3 }] },
          ]),
        );
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    const result = await stylelint(stepOf(prepared, fake), ["**/*.css"]);
    expect(result.findings[0]).toMatchObject({ rule: "color-x", message: "Bad color" });
  });
  it("names a Stylelint report it cannot read, and keeps the finding", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      stylelint: (args) => {
        writesJson(args, "{not json");
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    expect(said((await stylelint(stepOf(prepared, fake), ["**/*.css"])).findings)).toEqual([
      "output-unparseable: stylelint output in .web-tops/out/hygiene/stylelint.json is not JSON",
    ]);
  });
  it("names a dependency-cruiser report it cannot read, or one with no summary", async () => {
    for (const [stdout, message] of [
      [
        "nope",
        "dependency-cruiser output in .web-tops/out/hygiene/dependency-cruiser.json is not JSON",
      ],
      ['{"summary":{}}', "depcruise JSON has no summary.violations"],
    ] as const) {
      const prepared = prepare();
      const fake = fakeExec(prepared.project.dir, {
        depcruise: () => ({ code: 0, stdout, stderr: "" }),
      });
      const result = await dependencyCruiser(stepOf(prepared, fake));
      expect(result.findings.map((finding) => finding.message)).toEqual([message]);
      expect(result.findings[0]?.tool).toBe("dependency-cruiser");
    }
  });
  it("names a depcruise that did not finish in time", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      depcruise: () => ({ code: 0, stdout: "", stderr: "", failure: "tool-timeout" }),
    });
    expect(said((await dependencyCruiser(stepOf(prepared, fake))).findings)).toEqual([
      "tool-timeout: dependency-cruiser did not finish in time and was killed",
    ]);
  });
  it("says a depcruise run with no error violations still failed", async () => {
    const prepared = prepare();
    const fake = fakeExec(prepared.project.dir, {
      depcruise: () => ({ code: 1, stdout: '{"summary":{"violations":[]}}', stderr: "warn" }),
    });
    expect(said((await dependencyCruiser(stepOf(prepared, fake))).findings)).toEqual([
      "dependency-cruiser-failed: depcruise exited 1 with no error violations: warn",
    ]);
  });
  it("reads the globs Stylelint is given for an astro site, and for a library", async () => {
    const astro = prepare();
    const astroFake = fakeExec(astro.project.dir);
    await runHygiene(astro, astroFake.exec, { className: "astro-site" });
    const astroCall = astroFake.calls.find((call) => call.tool === "stylelint");
    expect(astroCall?.args.slice(-2)).toEqual(["**/*.css", "**/*.astro"]);
    const library = prepare();
    const libraryFake = fakeExec(library.project.dir);
    await runHygiene(library, libraryFake.exec, { className: "web-app" });
    const libraryCall = libraryFake.calls.find((call) => call.tool === "stylelint");
    expect(libraryCall?.args.at(-1)).toBe("**/*.css");
    expect(libraryCall?.args).not.toContain("**/*.astro");
  });
});
