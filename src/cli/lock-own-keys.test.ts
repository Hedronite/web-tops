import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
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
