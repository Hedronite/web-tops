import { readFileSync, realpathSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { runLockCli } from "../cli/lock.ts";
import { MUTATION_TOOLS } from "../lock/candidates.ts";
import { parseLock } from "../lock/format.ts";
import { NODE_RANGE, TOOL_PINS } from "../lock/pins.ts";
import type { DropIn } from "./profile.ts";
import { loadProfile } from "./profile.ts";
import { pinTools, runInit } from "./run.ts";
import { fakeHost, madeDirs, put, tempDir } from "./test-support.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const REPO = realpathSync(resolve(import.meta.dirname, "../.."));

function install(root: string, name: string, version: string): void {
  put(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version }));
}

function lockOf(dir: string): Record<string, string> {
  const parsed = parseLock(readFileSync(join(dir, "web-tops.lock"), "utf8"));
  expect(parsed.ok).toBe(true);
  return parsed.ok ? { ...parsed.lock } : {};
}

async function verify(dir: string): Promise<{ code: number; err: string; out: string }> {
  let out = "";
  let err = "";
  const code = await runLockCli(["--verify"], {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    cwd: dir,
    env: fakeHost({ node: "v24.22.3" }),
  });
  return { code, out, err };
}

describe("init locks declared installed pinned runtime dependencies", () => {
  it("puts its temporary target outside the kit checkout", () => {
    const dir = realpathSync(tempDir());
    expect(dir.startsWith(`${REPO}${sep}`)).toBe(false);
  });

  it("adds installed declared pins to web-tops.lock so fresh init then lock --verify exits 0", async () => {
    const dir = tempDir();
    put(
      dir,
      "package.json",
      JSON.stringify({
        name: "member",
        dependencies: { "fast-check": "4.10.2", zod: "4.6.7" },
        devDependencies: { react: "19.0.0", knip: "6.45.1" },
      }),
    );
    install(dir, "fast-check", TOOL_PINS["fast-check"]);
    install(dir, "zod", TOOL_PINS.zod);
    const outcome = runInit({ className: "workspace-root", dir, force: false });
    expect(outcome.code).toBe(0);
    expect(outcome.install).toEqual([`@hedronite/web-tops@${pkg.version}`]);
    expect(lockOf(dir)).toEqual({
      webtops: pkg.version,
      node: NODE_RANGE,
      "fast-check": TOOL_PINS["fast-check"],
      zod: TOOL_PINS.zod,
    });
    const checked = await verify(dir);
    expect(checked.code).toBe(0);
    expect(checked.err).toBe("");
  });

  it("records the installed exact version and omits declared pins that are not installed", async () => {
    const dir = tempDir();
    put(
      dir,
      "package.json",
      JSON.stringify({ dependencies: { "fast-check": "4.10.2", zod: "4.6.7" } }),
    );
    install(dir, "zod", "4.6.6");
    expect(runInit({ className: "workspace-root", dir, force: false }).code).toBe(0);
    expect(lockOf(dir)).toEqual({
      webtops: pkg.version,
      node: NODE_RANGE,
      zod: "4.6.6",
    });
    const checked = await verify(dir);
    expect(checked.code).toBe(0);
  });

  it("keeps profile pins for profile tools and still adds a declared runtime dependency", () => {
    const dir = tempDir();
    put(
      dir,
      "package.json",
      JSON.stringify({
        dependencies: { "fast-check": "4.10.2" },
        devDependencies: { typescript: "6.0.2" },
      }),
    );
    install(dir, "fast-check", TOOL_PINS["fast-check"]);
    install(dir, "typescript", "6.0.2");
    const outcome = runInit({ className: "ts-library", dir, force: false });
    expect(outcome.code).toBe(0);
    expect(lockOf(dir)["typescript"]).toBe(TOOL_PINS.typescript);
    expect(lockOf(dir)["fast-check"]).toBe(TOOL_PINS["fast-check"]);
    expect(outcome.install).toContain(`typescript@${TOOL_PINS.typescript}`);
    expect(outcome.install).not.toContain(`fast-check@${TOOL_PINS["fast-check"]}`);
  });

  it.each([
    ["missing", undefined],
    ["invalid JSON", "{ nope"],
    ["array", "[]"],
    ["bad field", JSON.stringify({ dependencies: "x" })],
  ])("adds no runtime pins when package.json is %s", (_label, text) => {
    const dir = tempDir();
    if (text !== undefined) put(dir, "package.json", text);
    install(dir, "fast-check", TOOL_PINS["fast-check"]);
    expect(runInit({ className: "workspace-root", dir, force: false }).code).toBe(0);
    expect(lockOf(dir)).toEqual({ webtops: pkg.version, node: NODE_RANGE });
  });
});

describe("init pins Stryker tools when its written config leaves mutation enabled", () => {
  function enabledProfile(): DropIn {
    const loaded = loadProfile("ts-library");
    if (!loaded.ok) throw new Error(loaded.error);
    const disabled = { ...loaded.profile.disabled };
    delete disabled["mutation"];
    return { ...loaded.profile, disabled };
  }

  it("leaves Stryker out of a profile that writes mutation disabled", () => {
    const loaded = loadProfile("ts-library");
    if (!loaded.ok) throw new Error(loaded.error);
    const pins = pinTools(loaded.profile, false, tempDir());
    if (typeof pins === "string") throw new Error(pins);
    for (const tool of MUTATION_TOOLS) {
      expect(pins.lock[tool]).toBeUndefined();
      expect(pins.install.some((entry) => entry.startsWith(`${tool}@`))).toBe(false);
    }
  });

  it("pins and installs all three Stryker tools at their exact versions when mutation is enabled", () => {
    const pins = pinTools(enabledProfile(), false, tempDir());
    if (typeof pins === "string") throw new Error(pins);
    for (const tool of MUTATION_TOOLS) {
      expect(pins.lock[tool]).toBe(TOOL_PINS[tool]);
      expect(pins.install).toContain(`${tool}@${TOOL_PINS[tool]}`);
    }
  });
});
