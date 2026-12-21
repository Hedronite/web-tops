import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadTypeScript } from "../../complexity/index.ts";
import { writeConfig } from "./index.ts";
import { tsconfigPlan } from "./tsconfig.ts";

const root = resolve(import.meta.dirname, "../../..");
const ts = loadTypeScript(root);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function put(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "webtops-tsconfig-"));
  dirs.push(dir);
  return dir;
}

/** A workspace with a member under packages/app and an optional base tsconfig at the workspace root. */
function workspace(member: Record<string, string>, base = true): { root: string; member: string } {
  const dir = scratch();
  const app = join(dir, "packages", "app");
  put(app, "src/a.ts", "export const a = 1;\n");
  if (base) put(dir, "tsconfig.base.json", JSON.stringify({ compilerOptions: { strict: true } }));
  for (const [file, text] of Object.entries(member)) put(app, file, text);
  return { root: dir, member: app };
}

const outOf = (member: string): string => join(member, ".web-tops", "out");

describe("G1 tsconfigPlan resolves inherited monorepo tsconfigs for Stryker's sandbox", () => {
  it("returns undefined when the member has no tsconfig.json", () => {
    const dir = scratch();
    expect(tsconfigPlan(dir, outOf(dir), ts)).toBeUndefined();
  });

  it("names the member's tsconfig unchanged when its extends chain stays inside the member", () => {
    const { member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: "./tsconfig.shared.json", include: ["src"] }),
      "tsconfig.shared.json": JSON.stringify({ compilerOptions: { strict: true } }),
    });
    expect(tsconfigPlan(member, outOf(member), ts)).toEqual({ tsconfig: "tsconfig.json" });
    expect(existsSync(join(outOf(member), "mutation", "tsconfig.json"))).toBe(false);
  });

  it("leaves a tsconfig with no extends alone", () => {
    const { member } = workspace({ "tsconfig.json": JSON.stringify({ include: ["src"] }) });
    expect(tsconfigPlan(member, outOf(member), ts)).toEqual({ tsconfig: "tsconfig.json" });
  });

  it("leaves package-name extends alone, since node_modules resolution does not escape the member", () => {
    const { member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: "@tsconfig/node22/tsconfig.json" }),
    });
    expect(tsconfigPlan(member, outOf(member), ts)).toEqual({ tsconfig: "tsconfig.json" });
  });

  it("does not follow a bare-package extends as a relative path even when a same-named file exists", () => {
    const { member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: "base" }),
      "base.json": JSON.stringify({ extends: "../../tsconfig.base.json" }),
    });
    expect(tsconfigPlan(member, outOf(member), ts)).toEqual({ tsconfig: "tsconfig.json" });
  });

  it("writes the generated safe tsconfig and ignorePatterns into the Stryker config", () => {
    const { member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: "../../tsconfig.base.json", include: ["src"] }),
    });
    const out = outOf(member);
    const tsconfig = tsconfigPlan(member, out, ts);
    expect(tsconfig).toBeDefined();
    if (tsconfig === undefined) return;
    writeConfig(
      { cwd: member, outDir: out },
      {
        wrapper: ".web-tops/out/tests/vitest.config.mjs",
        ts,
        plugins: ["/plugins/typescript-checker", "/plugins/vitest-runner"],
        tsconfig,
      },
      ".web-tops/out/tests/vitest.config.mjs",
      ["src/a.ts"],
    );
    const written: unknown = JSON.parse(
      readFileSync(join(out, "mutation", "stryker.config.json"), "utf8"),
    );
    expect(written).toMatchObject({
      tsconfigFile: ".web-tops/out/mutation/tsconfig.json",
      ignorePatterns: ["/tsconfig.json", "/.web-tops/out/mutation/tsconfig.json"],
      plugins: ["/plugins/typescript-checker", "/plugins/vitest-runner"],
    });
  });

  it("leaves a tsconfig path that is a directory alone", () => {
    const { member } = workspace({});
    mkdirSync(join(member, "tsconfig.json"));
    expect(tsconfigPlan(member, outOf(member), ts)).toEqual({ tsconfig: "tsconfig.json" });
  });

  it("leaves an extends chain with a missing inside-member target alone", () => {
    const { member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: "./missing.json" }),
    });
    expect(tsconfigPlan(member, outOf(member), ts)).toEqual({ tsconfig: "tsconfig.json" });
  });

  it("leaves an extends cycle inside the member alone", () => {
    const { member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: "./a.json" }),
      "a.json": JSON.stringify({ extends: "./b.json" }),
      "b.json": JSON.stringify({ extends: "./a.json" }),
    });
    expect(tsconfigPlan(member, outOf(member), ts)).toEqual({ tsconfig: "tsconfig.json" });
  });

  it("leaves an unparseable or erroring tsconfig alone", () => {
    const { member } = workspace({ "tsconfig.json": "{ not json" });
    expect(tsconfigPlan(member, outOf(member), ts)).toEqual({ tsconfig: "tsconfig.json" });
    const erroring = workspace({ "tsconfig.json": '"text"' });
    expect(tsconfigPlan(erroring.member, outOf(erroring.member), ts)).toEqual({
      tsconfig: "tsconfig.json",
    });
  });

  it("emits a sandbox-safe config extending the real member tsconfig by absolute path for ../../tsconfig.base.json", () => {
    const memberText = JSON.stringify({ extends: "../../tsconfig.base.json", include: ["src"] });
    const { root, member } = workspace({ "tsconfig.json": memberText });
    const baseText = readFileSync(join(root, "tsconfig.base.json"), "utf8");
    const plan = tsconfigPlan(member, outOf(member), ts);
    expect(plan).toEqual({
      tsconfig: ".web-tops/out/mutation/tsconfig.json",
      ignorePatterns: ["/tsconfig.json", "/.web-tops/out/mutation/tsconfig.json"],
    });
    const generated = join(outOf(member), "mutation", "tsconfig.json");
    expect(JSON.parse(readFileSync(generated, "utf8"))).toEqual({
      extends: join(member, "tsconfig.json").split("\\").join("/"),
    });
    expect(readFileSync(generated, "utf8")).not.toContain("../../tsconfig.base.json");
    expect(readFileSync(join(member, "tsconfig.json"), "utf8")).toBe(memberText);
    expect(readFileSync(join(root, "tsconfig.base.json"), "utf8")).toBe(baseText);
  });

  it("detects an external relative extends nested through an inside-member shared config", () => {
    const { root, member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: "./tsconfig.shared.json" }),
      "tsconfig.shared.json": JSON.stringify({ extends: "../../tsconfig.base.json" }),
    });
    const plan = tsconfigPlan(member, outOf(member), ts);
    expect(plan?.tsconfig).toBe(".web-tops/out/mutation/tsconfig.json");
    expect(plan?.ignorePatterns).toEqual([
      "/tsconfig.json",
      "/.web-tops/out/mutation/tsconfig.json",
    ]);
    expect(readFileSync(join(root, "tsconfig.base.json"), "utf8")).toContain("strict");
  });

  it("detects an absolute extends target outside the member, and handles an extends array", () => {
    const base = join(scratch(), "tsconfig.base.json");
    writeFileSync(base, JSON.stringify({ compilerOptions: { strict: true } }));
    const { member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: [42, "@tsconfig/node22/tsconfig.json", base] }),
    });
    const plan = tsconfigPlan(member, outOf(member), ts);
    expect(plan?.tsconfig).toBe(".web-tops/out/mutation/tsconfig.json");
    expect(
      JSON.parse(readFileSync(join(outOf(member), "mutation", "tsconfig.json"), "utf8")),
    ).toEqual({
      extends: join(member, "tsconfig.json").split("\\").join("/"),
    });
  });

  it("finds an inside-member extends with no .json suffix through the .json candidate", () => {
    const { member } = workspace({
      "tsconfig.json": JSON.stringify({ extends: "./tsconfig.base" }),
      "tsconfig.base.json": JSON.stringify({ extends: "../../tsconfig.base.json" }),
    });
    expect(tsconfigPlan(member, outOf(member), ts)?.tsconfig).toBe(
      ".web-tops/out/mutation/tsconfig.json",
    );
  });
});
