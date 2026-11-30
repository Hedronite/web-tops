import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob, resolve } from "node:path";
import { parse, wcagContrast } from "culori";
import { ESLint } from "eslint";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import knipConfig from "../../knip.json" with { type: "json" };
import vitestConfig from "../../vitest.config.ts";
import { TOOL_PINS } from "../lock/pins.ts";
import { diagnose, runDoctorCli } from "./doctor.ts";
import type { Io } from "./io.ts";
import { runLockCli } from "./lock.ts";
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const root = resolve(import.meta.dirname, "../..");
const spec = readFileSync(join(root, "WEB_TOPS.md"), "utf8");
const w29 = readFileSync(join(root, "laws/W-29.yaml"), "utf8");
/** The text from `from` up to the next `to`, for a section or a paragraph of WEB_TOPS.md. */
const section = (from: string, to: string): string =>
  spec.slice(spec.indexOf(from), spec.indexOf(to));
/** The one line of `text` that starts with `prefix`. */
const line = (text: string, prefix: string): string =>
  text.split("\n").find((candidate) => candidate.startsWith(prefix)) ?? "";
function get(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}
/** The M5 readers' colors and frames (section 2): the tools, and the type packages they are written against. */
const M5_TOOLS = [
  ["culori", "dependencies", /^4\.\d+\.\d+$/],
  ["pixelmatch", "dependencies", /^8\.\d+\.\d+$/],
  ["pngjs", "dependencies", /^7\.\d+\.\d+$/],
  ["@types/culori", "devDependencies", /^4\.\d+\.\d+$/],
  ["@types/pngjs", "devDependencies", /^6\.\d+\.\d+$/],
] as const;
/** The M5 directories: the rendered readers, the theme readers and the HTML report (section 17). */
const M5_PATHS = [
  "src/layers/render",
  "src/layers/reflow",
  "src/layers/focus",
  "src/layers/motion",
  "src/layers/themes",
  "src/layers/contrast",
  "src/layers/custom",
  "src/report/html",
] as const;
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const prettierBin = join(root, "node_modules/prettier/bin/prettier.cjs");
const eslint = new ESLint({ cwd: root });
function ignoredByPrettier(path: string): unknown {
  const result = spawnSync(process.execPath, [prettierBin, "--file-info", path], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const info: unknown = JSON.parse(result.stdout);
  return get(info, "ignored");
}
/** A scratch project that holds one cycle in `dir`, so dependency-cruiser's scope there can be read. */
function tempProject(dir: string): string {
  const sandbox = mkdtempSync(join(tmpdir(), "wt-depcruise-m5-"));
  made.push(sandbox);
  writeFileSync(join(sandbox, "package.json"), JSON.stringify({ name: "probe", type: "module" }));
  writeFileSync(
    join(sandbox, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "preserve",
        moduleResolution: "bundler",
        noEmit: true,
        allowImportingTsExtensions: true,
      },
      include: ["src", "packages", "fixtures", "examples"],
    }),
  );
  symlinkSync(join(root, "node_modules"), join(sandbox, "node_modules"));
  mkdirSync(dirname(join(sandbox, `${dir}/a.ts`)), { recursive: true });
  writeFileSync(join(sandbox, `${dir}/a.ts`), 'import { b } from "./b.ts";\nexport const a = b;\n');
  writeFileSync(join(sandbox, `${dir}/b.ts`), 'import { a } from "./a.ts";\nexport const b = a;\n');
  return sandbox;
}
/** A path section 17 names as not yet in the tree is absent, and a landed one is not named there. */
function reservedOrLanded(sec17: string, path: string): void {
  const reserved = line(sec17, "Not yet in the tree").includes(`\`${path}/\``);
  const landed = existsSync(join(root, path));
  expect(reserved && landed, `${path} is reserved and in the tree`).toBe(false);
  expect(reserved || landed, `${path} is neither reserved nor in the tree`).toBe(true);
}
function matches(file: string, globs: readonly string[] | undefined): boolean {
  return (globs ?? []).some((glob) => matchesGlob(file, glob));
}
/** The kit's own Vitest scopes: what it collects, and what it measures for coverage. */
const suite = vitestConfig.test;
const collected = suite?.include;
const notCollected = suite?.exclude;
const inCoverage = suite?.coverage?.include;
const outOfCoverage = suite?.coverage?.exclude;
/** A row of one RGBA frame, encoded to PNG and read back, as a reader sees a screenshot. */
const frame = (...pixels: readonly number[][]): Uint8Array => {
  const png = new PNG({ width: pixels.length, height: 1 });
  png.data.set(pixels.flat());
  return new Uint8Array(PNG.sync.read(PNG.sync.write(png)).data);
};
describe("M5 G0a: the M5 colour and pixel-diff tools are pinned exactly", () => {
  it.each(M5_TOOLS)("%s is pinned at %s (%s)", (name, pkgSection, pattern) => {
    const version = get(TOOL_PINS, name);
    expect(version).toMatch(pattern);
    expect(get(get(pkg, pkgSection), name)).toBe(version);
  });
  it.each(M5_TOOLS.map(([name]) => name))("web-tops.lock records %s at its pin", (name) => {
    const version = String(get(TOOL_PINS, name));
    const escaped = name.replace(/[/@]/g, (char) => `\\${char}`).replaceAll(".", "\\.");
    expect(readFileSync(join(root, "web-tops.lock"), "utf8")).toMatch(
      new RegExp(`^"?${escaped}"?: ${version}$`, "m"),
    );
  });
  it("section 2 names every M5 tool at its full pinned version", () => {
    const row = line(section("## 2. Pins", "## 3."), "| Rendered and themes |");
    for (const [name] of M5_TOOLS) {
      expect(row).toContain(`\`${name}\` ${String(get(TOOL_PINS, name))}`);
    }
  });
  it("lock --verify and doctor exit 0", async () => {
    const lines: string[] = [];
    const io: Io = {
      out: (text) => lines.push(text),
      err: (text) => lines.push(text),
      cwd: root,
      env: process.env,
    };
    expect(await runLockCli([], io), lines.join("")).toBe(0);
    expect(await runDoctorCli([], io), lines.join("")).toBe(0);
    const missing = diagnose(
      { bun: "1.4.4", node: "24.22.3", typescript: TOOL_PINS.typescript, chromium: "present" },
      { className: "web-app", typescript: TOOL_PINS.typescript, nodeRange: undefined },
    ).filter((check) => check.status === "missing");
    expect(missing).toEqual([]);
  });
  it("culori parses OKLCH, color(display-p3) and alpha, and gives the WCAG ratio", () => {
    const oklch: unknown = parse("oklch(0.628 0.2577 29.23)");
    expect(get(oklch, "mode")).toBe("oklch");
    expect(get(oklch, "l")).toBeCloseTo(0.628, 6);
    expect(get(oklch, "c")).toBeCloseTo(0.2577, 6);
    expect(get(oklch, "h")).toBeCloseTo(29.23, 6);
    const p3: unknown = parse("color(display-p3 1 0 0 / 0.5)");
    expect(get(p3, "mode")).toBe("p3");
    expect(get(p3, "alpha")).toBe(0.5);
    expect(get(parse("rgb(10 20 30 / 0.4)"), "alpha")).toBeCloseTo(0.4, 6);
    expect(wcagContrast("#000", "#fff")).toBeCloseTo(21, 6);
  });
  it("pixelmatch counts a changed pixel between two PNG frames, through pngjs", () => {
    const black = [0, 0, 0, 255];
    const white = [255, 255, 255, 255];
    expect(pixelmatch(frame(black, white), frame(black, white), null, 2, 1)).toBe(0);
    expect(pixelmatch(frame(black, white), frame(black, black), null, 2, 1)).toBe(1);
  });
});
describe("M5 G0b: section 16 records Q7 and Q11, and section 7 states them", () => {
  const resolved = section("**Resolved for M5:**", "**Resolved in M2:**");
  const open = section("**Open:**", "## 17. ");
  const sec7 = section("## 7. ", "## 8. ");
  it("Q7: theme custom properties are optional, tokens pick the sentinel trace, and the report names the mode", () => {
    expect(resolved).toContain("33. **Theme contract (Q7):** theme custom properties are optional");
    expect(resolved).toContain("with `tokens`, W-42 runs the sentinel");
    expect(resolved).toContain("without them it renders each theme");
    expect(resolved).toContain("The report names\n    the mode that ran");
    expect(resolved).toContain("This closes O8.");
  });
  it("Q11: no self-hosted runner, the adapter is recorded, and no adapter or a clear-only frame is not-evaluated", () => {
    expect(resolved).toContain("34. **WebGPU proof (Q11):** there is no self-hosted runner");
    expect(resolved).toContain("every canvas finding records that adapter");
    expect(resolved).toContain("clear-only frame is `not-evaluated`, never `pass`");
    expect(resolved).toContain("Hardware proof is\n    milestone evidence");
    expect(resolved).toContain("This closes O5.");
  });
  it("closes O5 and O8 out of the open list", () => {
    expect(open).not.toMatch(/^O5\./m);
    expect(open).not.toMatch(/^O8\./m);
    expect(open).toMatch(/^O7\./m);
    expect(open).toMatch(/^O9\./m);
  });
  it("section 7 states both modes for W-42 and names the mode in the report", () => {
    const row = line(sec7, "| Theme contrast |");
    expect(row).toContain("`layers.themes.tokens`");
    expect(row).toContain("sentinel render");
    expect(row).toContain("without them it renders each theme");
    expect(row).toContain("The report names the mode that ran");
  });
  it("section 7 replaces the open WebGPU sentence with the ruling", () => {
    expect(sec7).not.toContain("(§16, open)");
    expect(sec7).toContain("There is no self-hosted runner");
    expect(sec7).toContain("every canvas finding records that adapter");
    expect(sec7).toContain("never `pass`");
  });
});
describe("M5 G0c: the M4 text left stale is true against the code", () => {
  const sec4 = section("## 4. Quick start", "## 5. ");
  it("section 4 does not promise a stryker.config.json, because init writes none and the gate writes its own", () => {
    expect(spec).not.toContain("`stryker.config.json` once the");
    expect(sec4).toContain("It writes no `stryker.config.json`");
    expect(sec4).toContain("own Stryker config for each run");
  });
  it("section 4 names the layers init turns off besides the class's own, each with a reason", () => {
    expect(sec4).not.toContain("`enabled: false` for layers the class does not map.");
    expect(sec4).toContain("`enabled: false`, with a reason, for every layer it cannot run");
    for (const off of ["CRAP", "mutation", "build output", "the laws"]) {
      expect(sec4, off).toContain(off);
    }
  });
  it("W-29's title and its section 8.2 row judge JavaScript only, as both readers do", () => {
    expect(w29).toContain('title: "Each page or route stays within its JavaScript byte budget"');
    expect(line(section("### 8.2 ", "### 8.3 "), "| W-29 |")).toBe(
      "| W-29 | Each page or route stays within its JavaScript byte budget | R | an: `dist/` reader | ✓ |",
    );
    expect(spec).not.toContain("JS and CSS byte budget");
  });
});
describe("M5 G0d: the M5 paths are reserved in every tool and layout scope", () => {
  it.each(M5_PATHS)("section 17 reserves %s until it lands", (path) => {
    reservedOrLanded(section("## 17. ", "## 18. "), path);
  });
  it.each(M5_PATHS)("ESLint lints %s at complexity error 4", async (dir) => {
    for (const file of [`${dir}/x.ts`, `${dir}/x.test.ts`]) {
      expect(await eslint.isPathIgnored(join(root, file)), file).toBe(false);
      const config: unknown = await eslint.calculateConfigForFile(join(root, file));
      expect(get(get(config, "rules"), "complexity"), file).toEqual([2, 4]);
    }
  });
  it.skipIf(insideStryker).each(M5_PATHS)("Prettier checks %s", (dir) => {
    expect(ignoredByPrettier(`${dir}/x.ts`)).toBe(false);
  });
  it.each(M5_PATHS)("knip does not ignore %s", (dir) => {
    expect(
      knipConfig.ignore.some((glob) => matchesGlob(`${dir}/x.ts`, glob)),
      dir,
    ).toBe(false);
  });
  it("tsconfig includes every M5 source path", () => {
    const read = ts.readConfigFile(join(root, "tsconfig.json"), (file) => ts.sys.readFile(file));
    const dir = mkdtempSync(join(tmpdir(), "wt-tsconfig-m5-"));
    made.push(dir);
    for (const path of M5_PATHS) {
      mkdirSync(dirname(join(dir, `${path}/x.ts`)), { recursive: true });
      writeFileSync(join(dir, `${path}/x.ts`), "export const x = 1;\n");
    }
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dir);
    expect(parsed.fileNames.map((name) => name.slice(dir.length + 1)).sort()).toEqual(
      M5_PATHS.map((path) => `${path}/x.ts`).sort(),
    );
  });
  it.each(M5_PATHS)("Vitest collects tests and coverage in %s", (dir) => {
    expect(matches(`${dir}/x.test.ts`, collected)).toBe(true);
    expect(matches(`${dir}/x.test.ts`, notCollected)).toBe(false);
    expect(matches(`${dir}/x.ts`, inCoverage)).toBe(true);
    expect(matches(`${dir}/x.ts`, outOfCoverage)).toBe(false);
  });
  describe.skipIf(insideStryker)("dependency-cruiser", () => {
    const depcruise = join(root, "node_modules/.bin/depcruise");
    const config = join(root, ".dependency-cruiser.cjs");
    it.each(M5_PATHS)("refuses a cycle in %s", (dir) => {
      const result = spawnSync(depcruise, ["src", "--config", config], {
        cwd: tempProject(dir),
        encoding: "utf8",
        timeout: 30_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(result.stdout + result.stderr).toContain("no-circular");
      expect(result.status).not.toBe(0);
    });
  });
});
