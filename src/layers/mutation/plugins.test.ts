import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mutationPlugins } from "./plugins.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "webtops-plugins-"));
  dirs.push(dir);
  return dir;
}

function put(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

/** A stub plugin package under `base/node_modules`, returning the canonical entry path. */
function stub(base: string, name: string): string {
  const root = `node_modules/@stryker-mutator/${name}`;
  put(
    base,
    `${root}/package.json`,
    JSON.stringify({ name: `@stryker-mutator/${name}`, main: "index.js" }),
  );
  put(base, `${root}/index.js`, "export {};\n");
  return realpathSync(join(base, root, "index.js"));
}

describe("G1 mutationPlugins resolves Stryker plugin entry files explicitly", () => {
  it("resolves both plugins from the member's node_modules to canonical absolute entry paths", () => {
    const dir = scratch();
    const checker = stub(dir, "typescript-checker");
    const runner = stub(dir, "vitest-runner");
    expect(mutationPlugins(dir)).toEqual({ plugins: [checker, runner] });
  });

  it("finds both plugins hoisted in an ancestor workspace's node_modules", () => {
    const root = scratch();
    const checker = stub(root, "typescript-checker");
    const runner = stub(root, "vitest-runner");
    const member = join(root, "packages", "registry");
    mkdirSync(member, { recursive: true });
    expect(mutationPlugins(member)).toEqual({ plugins: [checker, runner] });
  });

  it("fails closed naming the checker when it cannot be resolved, and returns no plugins", () => {
    const dir = scratch();
    stub(dir, "vitest-runner");
    const result = mutationPlugins(dir);
    expect(result).toMatchObject({
      finding: { tool: "stryker", rule: "plugins-missing", verdict: "fail" },
    });
    if ("finding" in result) {
      expect(result.finding.message).toContain("@stryker-mutator/typescript-checker");
    }
    expect(result).not.toHaveProperty("plugins");
  });

  it("fails closed naming the runner when it cannot be resolved, and returns no plugins", () => {
    const dir = scratch();
    stub(dir, "typescript-checker");
    const result = mutationPlugins(dir);
    expect(result).toMatchObject({
      finding: { tool: "stryker", rule: "plugins-missing", verdict: "fail" },
    });
    if ("finding" in result) {
      expect(result.finding.message).toContain("@stryker-mutator/vitest-runner");
    }
    expect(result).not.toHaveProperty("plugins");
  });
});
