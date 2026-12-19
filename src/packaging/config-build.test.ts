import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROTOCOL } from "../config/protocol.ts";
import type { ThemesLayer, WebTopsConfig } from "../config/types.ts";
import { contractOf, contractProblems, modeOf, themesOn } from "../config/theme-contract.ts";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { ensureBuilt } from "./test-support.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const DIST = join(ROOT, "dist/config");
const made: string[] = [];
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) =>
    statSync(join(dir, name)).isFile(),
  );
}

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const json = JSON.parse;

describe.skipIf(insideStryker)(
  "G3a-2: the public config API builds to dist/config for Node",
  () => {
    beforeAll(() => {
      ensureBuilt();
    }, REAL_TOOL_TIMEOUT);

    it("emits index.js and index.d.ts with no .ts import left in any emitted file", () => {
      expect(existsSync(join(DIST, "index.js"))).toBe(true);
      expect(existsSync(join(DIST, "index.d.ts"))).toBe(true);
      expect(existsSync(join(DIST, "test-support.js"))).toBe(false);
      const emitted = filesUnder(DIST);
      expect(emitted.length).toBeGreaterThan(2);
      for (const name of emitted) {
        const text = readFileSync(join(DIST, name), "utf8");
        const imports = [...text.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)].map(
          (match) => match[1] ?? "",
        );
        for (const target of imports)
          expect(target.endsWith(".ts"), `${name}: ${target}`).toBe(false);
      }
    });

    it(
      "imports under Node from @hedronite/web-tops and calls validateConfig and validateReport",
      () => {
        const dir = mkdtempSync(join(tmpdir(), "wt-config-node-"));
        made.push(dir);
        mkdirSync(join(dir, "node_modules", "@hedronite"), { recursive: true });
        symlinkSync(ROOT, join(dir, "node_modules", "@hedronite", "web-tops"));
        const script = [
          'import { PROTOCOL, validateConfig, validateReport } from "@hedronite/web-tops";',
          `const cfg = { protocol: PROTOCOL, version: "1.0.0", package: "demo", class: "ts-library", enforce: "hard", baseline: ".web-tops/baseline.json", report: { path: ".web-tops/report.json" } };`,
          "console.log(JSON.stringify({ protocol: PROTOCOL, config: validateConfig(cfg).ok, report: typeof validateReport }));",
        ].join("\n");
        const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
          cwd: dir,
          encoding: "utf8",
        });
        expect(result.status, result.stderr).toBe(0);
        expect(json(result.stdout)).toEqual({
          protocol: PROTOCOL,
          config: true,
          report: "function",
        });
        expect(`${result.stdout}${result.stderr}`).not.toContain(
          "ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING",
        );
      },
      REAL_TOOL_TIMEOUT,
    );
  },
);

describe("G3a-2: the theme contract stays in the public config closure", () => {
  const base = {
    protocol: PROTOCOL,
    version: "1.0.0",
    package: "demo",
    class: "ts-library",
    enforce: "hard",
    baseline: ".web-tops/baseline.json",
    report: { path: ".web-tops/report.json" },
  } satisfies WebTopsConfig;
  const withThemes = (themes: ThemesLayer): WebTopsConfig => ({
    ...base,
    layers: { themes },
  });

  it("reads on/off, contract mode and missing switch or schemes", () => {
    expect(themesOn(withThemes({ enabled: false, reason: "off" }))).toBeUndefined();
    const contract = contractOf(
      withThemes({
        tokens: ["--fg"],
        switch: { mechanism: "class", name: "dark" },
        schemes: ["dark"],
      }),
    );
    if (contract === undefined) throw new Error("contract missing");
    expect(modeOf(contract)).toBe("tokens");
    expect(modeOf({ switch: contract.switch, schemes: contract.schemes })).toBe("per-theme");
    expect(contractProblems(withThemes({}))).toHaveLength(2);
    expect(contractProblems(withThemes({ tokens: ["--fg"] }))).toEqual([
      expect.objectContaining({ pointer: "/layers/themes/switch" }),
      expect.objectContaining({ pointer: "/layers/themes/schemes" }),
    ] as const);
  });
});
