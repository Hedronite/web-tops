import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { fakeHost, madeDirs, put, tempDir } from "../init/test-support.ts";
import { parseLock, serializeLock } from "../lock/format.ts";
import { NODE_RANGE } from "../lock/pins.ts";
import { runLockCli } from "./lock.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const GOOD_NODE = fakeHost({ node: "v24.22.3" });
const REPO = realpathSync(resolve(import.meta.dirname, "../.."));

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
    env: GOOD_NODE,
  });
  return { code, out, err };
}

function workspace(): { readonly root: string; readonly member: string } {
  const root = tempDir();
  const member = join(root, "packages", "a");
  put(root, "packages/a/.keep", "");
  return { root, member };
}

function install(root: string, name: string, version: string): void {
  put(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version }));
}

function lockOf(dir: string): Record<string, string> {
  const parsed = parseLock(readFileSync(join(dir, "web-tops.lock"), "utf8"));
  return parsed.ok ? { ...parsed.lock } : {};
}

function writeLock(dir: string, lock: Record<string, string>): string {
  const text = serializeLock(lock);
  put(dir, "web-tops.lock", text);
  return text;
}

describe("lock --verify and --update from a member with root-hoisted tools", () => {
  it("puts its temporary workspace outside the kit checkout", () => {
    const dir = realpathSync(tempDir());
    expect(dir.startsWith(`${REPO}${sep}`)).toBe(false);
  });

  it("verifies a member lock against root-hoisted packages without a member node_modules", async () => {
    const { root, member } = workspace();
    install(root, "eslint", "9.39.5");
    install(root, "typescript", "6.0.3");
    writeLock(member, {
      webtops: pkg.version,
      node: NODE_RANGE,
      eslint: "9.39.5",
      typescript: "6.0.3",
    });
    const result = await cli(["--verify"], member);
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    expect(result.out).toContain("3 tools");
    expect(result.out).toContain("24.22.3");
  });

  it("updates from a member, adding declared installed candidates and leaving root untouched", async () => {
    const { root, member } = workspace();
    install(root, "eslint", "9.39.5");
    install(root, "typescript", "6.0.3");
    install(root, "fast-check", "4.10.2");
    put(member, "package.json", JSON.stringify({ dependencies: { "fast-check": "4.10.2" } }));
    writeLock(member, {
      webtops: pkg.version,
      node: NODE_RANGE,
      eslint: "9.39.4",
      typescript: "6.0.2",
    });
    const result = await cli(["--update"], member);
    expect(result.code).toBe(0);
    expect(result.out).toContain("eslint 9.39.4 -> 9.39.5");
    expect(result.out).toContain("typescript 6.0.2 -> 6.0.3");
    expect(result.out).toContain("fast-check (new) -> 4.10.2");
    expect(lockOf(member)).toEqual({
      webtops: pkg.version,
      node: NODE_RANGE,
      eslint: "9.39.5",
      typescript: "6.0.3",
      "fast-check": "4.10.2",
    });
    expect(existsSync(join(root, "web-tops.lock"))).toBe(false);
    expect((await cli(["--verify"], member)).code).toBe(0);
  });

  it("fails verify and refuses update when a locked tool is absent from root and ancestors", async () => {
    const { root, member } = workspace();
    install(root, "eslint", "9.39.5");
    const before = writeLock(member, {
      webtops: pkg.version,
      node: NODE_RANGE,
      eslint: "9.39.5",
      typescript: "6.0.3",
    });
    const verify = await cli(["--verify"], member);
    expect(verify.code).toBe(2);
    expect(verify.err).toContain("typescript: locked 6.0.3, not installed");
    const update = await cli(["--update"], member);
    expect(update.code).toBe(3);
    expect(update.err).toContain("cannot update, not installed: typescript");
    expect(readFileSync(join(member, "web-tops.lock"), "utf8")).toBe(before);
  });

  it("fails closed when a malformed nearest package shadows the root copy", async () => {
    const { root, member } = workspace();
    install(root, "typescript", "6.0.3");
    put(member, "node_modules/typescript/package.json", "{ nope");
    writeLock(member, {
      webtops: pkg.version,
      node: NODE_RANGE,
      typescript: "6.0.3",
    });
    const verify = await cli(["--verify"], member);
    expect(verify.code).toBe(2);
    expect(verify.err).toContain("typescript: locked 6.0.3, not installed");
  });
});
