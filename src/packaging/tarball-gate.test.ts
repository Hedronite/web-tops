import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROTOCOL } from "../config/protocol.ts";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import {
  ROOT,
  adopterLockfile,
  cleanupTemp,
  ensureBuilt,
  nodeBinary,
  packageField,
  put,
  readJson,
  requireFile,
  run,
  tarballName,
  tempDir,
} from "./test-support.ts";

const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

describe.skipIf(insideStryker)("G3b: offline tarball gate", () => {
  const BIN = join(ROOT, "node_modules/.bin");
  const pkg = readJson(join(ROOT, "package.json"));
  const VERSION = packageField(pkg, "version");
  const FILENAME = tarballName();
  const work = tempDir();
  const adopter = join(work, "adopter");
  const tarball = join(work, FILENAME);
  const node = nodeBinary();

  function tarEntries(): readonly string[] {
    const listed = run("tar", ["-tzf", tarball], work);
    expect(listed.status, listed.output).toBe(0);
    return listed.stdout.split("\n").filter((line) => line !== "");
  }

  const FORBIDDEN: readonly RegExp[] = [
    /^package\/packages\/eslint-plugin-webtops\/src\//u,
    /^package\/src\/.*\.test\.[cm]?[jt]sx?$/u,
    /^package\/packages\/eslint-plugin-webtops\/.*\.test\.[cm]?[jt]sx?$/u,
    /test-support[^/]*\.ts$/u,
    /node_modules\//u,
    /(^|\/)\.env/u,
    /^package\/tmp\//u,
    /^package\/\.web-tops\//u,
    /^package\/dist\/(?!config\/|render\/)/u,
  ];

  function forbidden(entries: readonly string[]): readonly string[] {
    return entries.filter((entry) => FORBIDDEN.some((pattern) => pattern.test(entry)));
  }

  function before(): void {
    ensureBuilt();
    requireFile(join(ROOT, "dist/config/index.js"));
    requireFile(join(ROOT, "packages/eslint-plugin-webtops/dist/index.js"));
    const packed = run("bun", ["pm", "pack", "--ignore-scripts", "--destination", work], ROOT);
    expect(packed.status, packed.output).toBe(0);
    requireFile(tarball);
    const deps = adopterDeps();
    put(adopter, "package.json", packageJson());
    put(adopter, "bun.lock", adopterLockfile(tarball, deps));
    const installed = run("bun", ["install", "--offline", "--ignore-scripts"], adopter);
    expect(installed.status, installed.output).toBe(0);
  }

  beforeAll(before, REAL_TOOL_TIMEOUT);
  afterAll(cleanupTemp);

  function adopterDeps(): Record<string, string> {
    return {
      "@hedronite/web-tops": `file:${tarball}`,
      "@eslint-community/eslint-plugin-eslint-comments": "4.8.1",
      "@eslint/js": "10.0.1",
      "@vitest/eslint-plugin": "1.6.28",
      eslint: "10.15.0",
      "typescript-eslint": "8.73.0",
    };
  }

  function packageJson(): string {
    return `${JSON.stringify(
      {
        name: "adopter",
        private: true,
        type: "module",
        dependencies: adopterDeps(),
      },
      null,
      2,
    )}\n`;
  }

  describe("G3b: the packed tarball carries built artifacts and no source tests or support", () => {
    it("uses the version-derived filename and contains required files", () => {
      expect(FILENAME).toBe(`hedronite-web-tops-${VERSION}.tgz`);
      const entries = tarEntries();
      expect(entries).toEqual(
        expect.arrayContaining([
          "package/package.json",
          "package/dist/config/index.js",
          "package/dist/config/index.d.ts",
          "package/dist/render/colour.js",
          "package/skills/webtops-gate/SKILL.md",
          "package/skills/webtops-gate/webtops-gate.nu",
          "package/skills/webtops-adopt/SKILL.md",
          "package/skills/webtops-adopt/webtops-adopt.nu",
          "package/skills/webtops-review/SKILL.md",
          "package/skills/webtops-review/webtops-review.nu",
          "package/dist/render/frames.js",
          "package/dist/render/motion.js",
          "package/dist/render/region.js",
          "package/dist/render/settle.js",
          "package/dist/render/walk.js",
          "package/src/layers/render/drive.mjs",
          "package/src/layers/render/activity.mjs",
          "package/packages/eslint-plugin-webtops/dist/index.js",
          "package/packages/eslint-plugin-webtops/dist/index.d.ts",
          "package/packages/eslint-plugin-webtops/package.json",
          "package/src/cli/main.ts",
          "package/src/presets/eslint.js",
          "package/src/presets/stylelint.js",
          "package/src/presets/depcruise.cjs",
          "package/schema/web-tops.schema.json",
          "package/laws/W-01.yaml",
          "package/profiles/ts-library.yaml",
          "package/config/templates/eslint.config.js.template",
        ]),
      );
      expect(forbidden(entries)).toEqual([]);
      expect(
        entries
          .filter((entry) => /\.test\./u.test(entry))
          .every((entry) => entry.startsWith("package/fixtures/laws/")),
      ).toBe(true);
    });
  });

  describe("G3b: publint and attw accept the tarball", () => {
    it(
      "passes publint run and attw --profile esm-only",
      () => {
        const lint = run(join(BIN, "publint"), ["run", tarball], ROOT);
        expect(lint.status, lint.output).toBe(0);
        const attw = run(
          join(BIN, "attw"),
          [tarball, "--format", "json", "--profile", "esm-only"],
          ROOT,
        );
        expect(attw.status, attw.output).toBe(0);
      },
      REAL_TOOL_TIMEOUT,
    );
  });

  describe("G3b: offline adopter install and Node 24 import", () => {
    it(
      "installs the tarball offline, not a repo symlink, with compiled config and no plugin source",
      () => {
        const target = join(adopter, "node_modules", "@hedronite", "web-tops");
        expect(lstatSync(target).isSymbolicLink()).toBe(false);
        requireFile(join(target, "dist/config/index.js"));
        requireFile(join(target, "packages/eslint-plugin-webtops/dist/index.js"));
        expect(existsSync(join(target, "packages/eslint-plugin-webtops/src"))).toBe(false);
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "imports @hedronite/web-tops under Node, returns PROTOCOL and validates a config without type stripping",
      () => {
        put(
          adopter,
          "smoke.mjs",
          [
            'import { PROTOCOL, validateConfig, validateReport } from "@hedronite/web-tops";',
            `const config = { protocol: PROTOCOL, version: "1.0.0", package: "demo", class: "ts-library", enforce: "hard", baseline: ".web-tops/baseline.json", report: { path: ".web-tops/report.json" } };`,
            "console.log(JSON.stringify({ protocol: PROTOCOL, config: validateConfig(config).ok, report: typeof validateReport }));",
          ].join("\n"),
        );
        const imported = run(node, ["smoke.mjs"], adopter);
        expect(imported.status, imported.output).toBe(0);
        expect(JSON.parse(imported.stdout)).toEqual({
          protocol: PROTOCOL,
          config: true,
          report: "function",
        });
        expect(imported.output).not.toContain("ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING");
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "runs the installed render driver from node_modules under Node with compiled helpers",
      () => {
        const target = join(adopter, "node_modules", "@hedronite", "web-tops");
        put(
          adopter,
          "drive-stub.cjs",
          "exports.chromium = { launch: async () => ({ close: async () => {} }) };\n",
        );
        const request = join(adopter, "drive-request.json");
        const report = join(adopter, "drive-report.json");
        put(
          adopter,
          "drive-request.json",
          `${JSON.stringify(
            {
              cwd: adopter,
              tools: { playwright: join(adopter, "drive-stub.cjs") },
              settle: { quietMs: 40, stableSamples: 2, sampleMs: 20, timeoutMs: 2500 },
              report,
              motionAllow: [],
              exempt: [],
              tokens: [],
              cells: [],
            },
            null,
            2,
          )}\n`,
        );
        const driven = run(node, [join(target, "src/layers/render/drive.mjs"), request], adopter);
        expect(driven.status, driven.output).toBe(0);
        expect(driven.output).not.toContain("ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING");
        expect(JSON.parse(driven.stdout)).toEqual({ cells: [] });
        expect(readJson(report)).toMatchObject({ version: 1, cells: [] });
      },
      REAL_TOOL_TIMEOUT,
    );
  });

  describe("G3b: installed Node ESLint and Bun CLI smokes", () => {
    it(
      "lints clean through @hedronite/web-tops/eslint and flags an any with the planted rule",
      () => {
        put(
          adopter,
          "eslint.config.js",
          'import { eslintPreset } from "@hedronite/web-tops/eslint";\nexport default await eslintPreset({ variant: "base", tsconfigRootDir: import.meta.dirname });\n',
        );
        put(
          adopter,
          "tsconfig.json",
          '{ "extends": "@hedronite/web-tops/tsconfig/strict.json", "compilerOptions": { "noEmit": true }, "include": ["src"] }\n',
        );
        put(
          adopter,
          "src/clean.ts",
          "export function double(x: number): number {\n  return x + 1;\n}\n",
        );
        put(adopter, "src/bad.ts", "export const x: any = 1;\n");
        const eslint = join(adopter, "node_modules/eslint/bin/eslint.js");
        const clean = run(node, [eslint, "src/clean.ts"], adopter);
        expect(clean.status, clean.output).toBe(0);
        const bad = run(node, [eslint, "src/bad.ts"], adopter);
        expect(bad.status).not.toBe(0);
        expect(bad.output).toContain("@typescript-eslint/no-explicit-any");
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "runs the installed webtops bin with Bun and prints its version and protocol",
      () => {
        const bin = join(adopter, "node_modules", ".bin", "webtops");
        expect(lstatSync(bin).isSymbolicLink()).toBe(true);
        expect(statSync(bin).mode & 0o111).not.toBe(0);
        const target = join(adopter, "node_modules", "@hedronite", "web-tops");
        expect(realpathSync(bin)).toBe(realpathSync(join(target, "src/cli/main.ts")));
        expect(readlinkSync(bin)).toContain("@hedronite/web-tops/src/cli/main.ts");
        const version = run("bun", [bin, "version"], adopter);
        expect(version.status, version.output).toBe(0);
        expect(version.output).toContain(`protocol ${PROTOCOL}`);
        expect(version.output).toContain(`package ${VERSION}`);
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "installs bundled skills byte-identically via installed webtops init --skills and runs a live nu smoke when available",
      () => {
        const bin = join(adopter, "node_modules", ".bin", "webtops");
        const pkgRoot = join(adopter, "node_modules", "@hedronite", "web-tops");
        const demo = join(work, "skills-adopter");
        put(demo, "package.json", JSON.stringify({ name: "skills-demo", private: true }));
        const init = run("bun", [bin, "init", "--class", "ts-library", "--skills"], demo);
        expect(init.status, init.output).toBe(0);
        const rels = [
          "webtops-gate/SKILL.md",
          "webtops-gate/webtops-gate.nu",
          "webtops-adopt/SKILL.md",
          "webtops-adopt/webtops-adopt.nu",
          "webtops-review/SKILL.md",
          "webtops-review/webtops-review.nu",
        ];
        for (const rel of rels) {
          expect(readFileSync(join(demo, ".agents/skills", rel), "utf8")).toBe(
            readFileSync(join(pkgRoot, "skills", rel), "utf8"),
          );
        }
        const nuCheck = run("nu", ["--version"], demo);
        if (nuCheck.status === 0) {
          put(
            demo,
            "answers.toml",
            [
              '[protocol-label]\nstatus = "ok"\nnote = "ok"',
              '[diff-impact]\nstatus = "ok"\nnote = "ok"',
              '[survivors-explained]\nstatus = "n/a"\nnote = "none"',
              '[no-silent-fallback]\nstatus = "ok"\nnote = "ok"',
            ]
              .join("\n")
              .replaceAll("\\n", "\n"),
          );
          const smoked = run(
            "nu",
            [
              join(demo, ".agents/skills/webtops-review/webtops-review.nu"),
              "answers",
              join(demo, "answers.toml"),
            ],
            demo,
          );
          expect(smoked.status, smoked.output).toBe(0);
          expect(JSON.parse(smoked.stdout.trim())).toMatchObject({ ok: true, exit: 0 });
        }
      },
      REAL_TOOL_TIMEOUT,
    );
  });
});
