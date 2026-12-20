import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Baseline } from "../baseline/types.ts";
import { PROTOCOL } from "../config/protocol.ts";

const made: string[] = [];

export function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-e2e-"));
  made.push(dir);
  return dir;
}

export function cleanupTemp(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function writeFile(dir: string, rel: string, text: string): void {
  const path = join(dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export const ROOT_YAML = `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;

export function rootYaml(): string {
  return ROOT_YAML;
}

export function rootPackage(workspaces: unknown): string {
  return `${JSON.stringify({ name: "root-pkg", private: true, workspaces }, null, 2)}\n`;
}

export function memberPackage(name: string): string {
  return `${JSON.stringify({ name, version: "1.0.0" }, null, 2)}\n`;
}

export function memberYaml(
  packageName: string,
  cls: "ts-library" | "cli",
  enforce: "hard" | "ratchet",
): string {
  return `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: ${JSON.stringify(packageName)}\nclass: ${cls}\nenforce: ${enforce}\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;
}

export interface MemberSpec {
  readonly dir: string;
  readonly packageName: string;
  readonly cls: "ts-library" | "cli";
  readonly enforce: "hard" | "ratchet";
  readonly baseline?: Baseline;
}

export function cliBaseline(packageName: string): Baseline {
  return {
    report_version: "2.7.0",
    subject: { package: packageName, root: "." },
    crap: { "src/index.ts::existing": { complexity: 2, coverage: 1, crap: 2 } },
    coverage: { [packageName]: { lines_found: 2, lines_hit: 2 } },
    findings: {},
    fingerprints: [],
    census: {},
    pages: {},
  };
}

export function writeMember(dir: string, member: MemberSpec): void {
  writeFile(dir, `${member.dir}/package.json`, memberPackage(member.packageName));
  writeFile(
    dir,
    `${member.dir}/web-tops.yaml`,
    memberYaml(member.packageName, member.cls, member.enforce),
  );
  writeFile(dir, `${member.dir}/src/index.ts`, "export const value = 1;\n");
  if (member.baseline !== undefined) {
    writeFile(
      dir,
      `${member.dir}/.web-tops/baseline.json`,
      `${JSON.stringify(member.baseline, null, 2)}\n`,
    );
  }
}

export function initGit(dir: string): void {
  const runs: readonly (readonly string[])[] = [
    ["init", "-q"],
    ["add", "-A"],
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"],
  ];
  for (const args of runs) {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
}

export interface BuiltWorkspace {
  readonly dir: string;
  readonly members: readonly MemberSpec[];
}

export function buildWorkspace(input: {
  readonly form: "array" | "object";
  readonly members: readonly MemberSpec[];
}): BuiltWorkspace {
  const dir = tempWorkspace();
  const workspaces =
    input.form === "array"
      ? ["packages/*"]
      : {
          packages: ["packages/*"],
          catalog: { react: "19.0.0" },
          catalogs: { legacy: { react: "18.3.0" } },
          nohoist: ["**/react-native"],
        };
  writeFile(dir, "package.json", rootPackage(workspaces));
  writeFile(dir, "web-tops.yaml", rootYaml());
  for (const member of input.members) writeMember(dir, member);
  initGit(dir);
  return { dir, members: input.members };
}
