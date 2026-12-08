import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { ownValue } from "../config/own.ts";
import { fakeHost, madeDirs, put, tempDir } from "../init/test-support.ts";
import { parseLock } from "../lock/format.ts";
import { NODE_RANGE } from "../lock/pins.ts";
import { runLockCli } from "./lock.ts";
afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});
const NODE = fakeHost({ node: "v24.22.3" });
async function cli(argv: readonly string[], cwd: string) {
  let out = "";
  let err = "";
  const code = await runLockCli(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    cwd,
    env: NODE,
  });
  return { code, out, err };
}
function install(dir: string, tool: string, version: string): void {
  put(dir, `node_modules/${tool}/package.json`, JSON.stringify({ name: tool, version }));
}
describe("a lock whose tools are prototype names", () => {
  it("names every missing tool in one line, in the order the lock lists them", async () => {
    const dir = tempDir();
    put(dir, "package.json", JSON.stringify({ name: "probe", type: "module" }));
    put(
      dir,
      "web-tops.lock",
      [
        `node: "${NODE_RANGE}"`,
        `webtops: ${pkg.version}`,
        "constructor: 1.0.0",
        "toString: 1.0.0",
        "",
      ].join("\n"),
    );
    install(dir, "webtops", pkg.version);
    const result = await cli(["--update"], dir);
    expect(result.code).toBe(3);
    expect(result.err).toContain("not installed: constructor, toString");
  });
  it("reports a lock it cannot write, and never says the lock already matches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-lock-unwritable-"));
    put(dir, "package.json", JSON.stringify({ name: "probe", type: "module" }));
    put(
      dir,
      "web-tops.lock",
      [`node: "${NODE_RANGE}"`, `webtops: ${pkg.version}`, "constructor: 1.0.0", ""].join("\n"),
    );
    install(dir, "webtops", pkg.version);
    install(dir, "constructor", "2.0.0");
    chmodSync(join(dir, "web-tops.lock"), 0o400);
    chmodSync(dir, 0o500);
    try {
      const result = await cli(["--update"], dir);
      expect(result.code).toBe(3);
      expect(result.err).toContain("could not write web-tops.lock:");
      expect(result.out).not.toContain("already matches");
    } finally {
      chmodSync(join(dir, "web-tops.lock"), 0o600);
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("updates them, then sees a matching lock, then reports a missing tool", async () => {
    const dir = tempDir();
    put(dir, "package.json", JSON.stringify({ name: "probe", type: "module" }));
    put(
      dir,
      "web-tops.lock",
      [
        `node: "${NODE_RANGE}"`,
        `webtops: ${pkg.version}`,
        "__proto__: 1.0.0",
        "constructor: 1.0.0",
        "toString: 1.0.0",
        "",
      ].join("\n"),
    );
    install(dir, "webtops", pkg.version);
    install(dir, "__proto__", "2.0.0");
    install(dir, "constructor", "2.0.0");
    install(dir, "toString", "1.0.0");
    const first = await cli(["--update"], dir);
    expect(first.code).toBe(0);
    expect(first.out).toContain("__proto__ 1.0.0 -> 2.0.0");
    expect(first.out).toContain("constructor 1.0.0 -> 2.0.0");
    expect(first.out).not.toContain("already matches");
    const lock = parseLock(readFileSync(join(dir, "web-tops.lock"), "utf8"));
    if (!lock.ok) throw new Error(lock.error);
    expect(Object.hasOwn(lock.lock, "__proto__")).toBe(true);
    expect(ownValue(lock.lock, "__proto__")).toBe("2.0.0");
    expect(ownValue(lock.lock, "constructor")).toBe("2.0.0");
    expect(ownValue(lock.lock, "toString")).toBe("1.0.0");
    expect(Object.getPrototypeOf(lock.lock)).toBe(Object.prototype);
    const second = await cli(["--update"], dir);
    expect(second.code).toBe(0);
    expect(second.out).toContain("web-tops.lock already matches the installed versions");
    expect(second.out).not.toContain("->");
    rmSync(join(dir, "node_modules", "__proto__"), { recursive: true, force: true });
    const third = await cli(["--update"], dir);
    expect(third.code).toBe(3);
    expect(third.err).toContain("not installed: __proto__");
  });
});
