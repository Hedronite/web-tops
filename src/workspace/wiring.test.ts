import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const cli = join(root, "src/cli/main.ts");
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ROOT_YAML = `protocol: "0.5.0"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;
const MEMBER_YAML = `protocol: "0.5.0"\nversion: "1.0.0"\npackage: pkg-a\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-wiring-"));
  made.push(dir);
  writeFileSync(join(dir, "web-tops.yaml"), ROOT_YAML);
  return dir;
}

function run(dir: string, args: readonly string[]) {
  return spawnSync("bun", [cli, ...args], { cwd: dir, encoding: "utf8" });
}

describe("G2a-3b workspace-root refusals", () => {
  it.each([
    ["--shard", "1/6", "workspace-root does not support --shard; run each member's gate"],
    ["--join", "shards", "workspace-root does not support --join; run each member's gate"],
    [
      "--join-tests",
      "tests",
      "workspace-root does not support --join-tests; run each member's gate",
    ],
  ])("refuses %s with exit 2", (flag, value, message) => {
    const result = run(project(), ["gate", flag, value]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
  });

  it("refuses workspace-root baseline with exit 2 before reading a report", () => {
    const result = run(project(), ["baseline"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "workspace-root has no baseline; each member owns its baseline",
    );
  });

  it("prints discovered members for dry-run without writing a report", () => {
    const dir = project();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "root-pkg", workspaces: ["packages/*"] }),
    );
    const member = join(dir, "packages", "a");
    mkdirSync(member, { recursive: true });
    writeFileSync(join(member, "web-tops.yaml"), MEMBER_YAML);
    const result = run(dir, ["gate", "--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("packages/a");
    expect(result.stdout).toContain("ts-library");
    expect(existsSync(join(dir, ".web-tops/report.json"))).toBe(false);
  });
});
