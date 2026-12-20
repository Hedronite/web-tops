import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { Exec, ExecOptions } from "../../gate/types.ts";
import { askEslint } from "./eslint-facts.ts";

const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-eslint-facts-hoisted-"));
  made.push(dir);
  return dir;
}

function put(dir: string, path: string, text: string): void {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

const FACTS = JSON.stringify({ ignored: { "src/a.ts": true }, levels: {} });

function seenCall(
  seen: readonly {
    command: string;
    args: readonly string[];
    options: ExecOptions | undefined;
  }[],
): { command: string; args: readonly string[]; options: ExecOptions | undefined } | undefined {
  return seen[0];
}

function seenEntry(seen: readonly { options: ExecOptions | undefined }[]): unknown {
  const first = seen[0];
  return first?.options?.env?.["WEBTOPS_ESLINT_ENTRY"];
}

function expectHoistedEslint(
  seen: readonly {
    command: string;
    args: readonly string[];
    options: ExecOptions | undefined;
  }[],
  root: string,
): void {
  expect(seen).toHaveLength(1);
  const first = seenCall(seen);
  expect(first?.args[2]).toContain("WEBTOPS_ESLINT_ENTRY");
  expect(seenEntry(seen)).toBe(
    pathToFileURL(realpathSync(join(root, "node_modules/eslint/index.js"))).href,
  );
}

describe("the ESLint facts runner resolves hoisted ESLint and fails closed", () => {
  it("passes the resolved hoisted ESLint entry URL to the Node process", async () => {
    const root = tempDir();
    const member = join(root, "packages", "a");
    mkdirSync(member, { recursive: true });
    put(
      root,
      "node_modules/eslint/package.json",
      JSON.stringify({ name: "eslint", version: "10.15.0", main: "index.js" }),
    );
    put(root, "node_modules/eslint/index.js", "");
    const outDir = tempDir();
    const seen: { command: string; args: readonly string[]; options: ExecOptions | undefined }[] =
      [];
    const exec: Exec = (command, args, options) => {
      seen.push({ command, args, options });
      return Promise.resolve({ code: 0, stdout: FACTS, stderr: "" });
    };
    const read = await askEslint({ cwd: member, env: {}, exec, outDir }, ["src/a.ts"]);
    expect(read.ok).toBe(true);
    expectHoistedEslint(seen, root);
  });

  it("reports a problem without starting a process when ESLint is absent", async () => {
    const calls: string[] = [];
    const read = await askEslint(
      {
        cwd: tempDir(),
        env: {},
        outDir: tempDir(),
        exec: (command) => {
          calls.push(command);
          return Promise.reject(new Error("nothing may start"));
        },
      },
      ["src/a.ts"],
    );
    expect(read).toEqual({
      ok: false,
      message:
        "ESLint could not be asked about the project's files (not installed in node_modules)",
    });
    expect(calls).toEqual([]);
  });
});
