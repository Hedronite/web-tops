import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../config/validate.ts";
import type { Exec } from "../gate/types.ts";
import { memberWriteProblems, reportPathOf, trackedProblem } from "./member-paths.ts";
import { memberStateFor } from "./member-config.ts";
import type { WorkspaceCandidate } from "./expand.ts";
import { PROTOCOL, PROTOCOL_MINOR } from "../config/protocol.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-member-"));
  made.push(dir);
  return dir;
}

const ROOT_CONFIG = `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;

function rootConfig() {
  const parsed = parseConfig(ROOT_CONFIG);
  if (!parsed.ok) throw new Error("root config");
  return parsed.value;
}

function memberYaml(name: string, extra = ""): string {
  return `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: ${name}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n${extra}`;
}

function candidateOf(
  dir: string,
  root = "packages/a",
): { readonly candidate: WorkspaceCandidate; readonly dir: string } {
  const memberDir = join(dir, root);
  mkdirSync(memberDir, { recursive: true });
  return {
    dir: memberDir,
    candidate: { entry: "packages/*", dir: memberDir, real: realpathSync(memberDir), root },
  };
}

describe("G2a-3a member config loading", () => {
  it("loads a valid member and computes its report path relative to the workspace root", () => {
    const dir = scratch();
    const { candidate, dir: memberDir } = candidateOf(dir);
    writeFileSync(join(memberDir, "web-tops.yaml"), memberYaml("pkg-a"));
    const problems: string[] = [];
    const state = memberStateFor(candidate, dir, rootConfig(), problems);
    expect(problems).toEqual([]);
    expect(state?.member.root).toBe("packages/a");
    expect(state?.member.package).toBe("pkg-a");
    expect(state?.member.reportPathRelative).toBe("packages/a/.web-tops/report.json");
  });

  it("reports missing, invalid and wrong-protocol member configs", () => {
    const dir = scratch();
    const { candidate, dir: memberDir } = candidateOf(dir);
    const problems: string[] = [];
    expect(memberStateFor(candidate, dir, rootConfig(), problems)).toBeUndefined();
    expect(problems.join("\n")).toContain("missing web-tops.yaml");
    writeFileSync(join(memberDir, "web-tops.yaml"), "class: ts-library\n");
    const bad: string[] = [];
    expect(memberStateFor(candidate, dir, rootConfig(), bad)).toBeUndefined();
    expect(bad.join("\n")).toContain("/package");
    writeFileSync(
      join(memberDir, "web-tops.yaml"),
      memberYaml("pkg-a").replace(`"${PROTOCOL}"`, `"${PROTOCOL_MINOR}.7"`),
    );
    const wrong: string[] = [];
    expect(memberStateFor(candidate, dir, rootConfig(), wrong)).toBeUndefined();
    expect(wrong.join("\n")).toContain(
      `protocol "${PROTOCOL_MINOR}.7" does not match workspace root protocol "${PROTOCOL}"`,
    );
  });

  it("refuses nested workspace-root and classes without a launch profile", () => {
    const dir = scratch();
    const nested = candidateOf(dir, "packages/nested");
    writeFileSync(
      join(nested.dir, "web-tops.yaml"),
      memberYaml("pkg-n").replace("class: ts-library", "class: workspace-root"),
    );
    const nestedProblems: string[] = [];
    memberStateFor(nested.candidate, dir, rootConfig(), nestedProblems);
    expect(nestedProblems.join("\n")).toContain("nested workspace-root is not allowed");
    const unknown = candidateOf(dir, "packages/unknown");
    writeFileSync(
      join(unknown.dir, "web-tops.yaml"),
      memberYaml("pkg-u").replace("class: ts-library", "class: config-only"),
    );
    const unknownProblems: string[] = [];
    expect(memberStateFor(unknown.candidate, dir, rootConfig(), unknownProblems)).toBeUndefined();
    expect(unknownProblems).toEqual([
      'workspace member packages/unknown: class "config-only" has no launch profile',
    ]);
  });

  it("refuses report, baseline and ledger paths escaping the member", () => {
    const dir = scratch();
    const { candidate, dir: memberDir } = candidateOf(dir);
    writeFileSync(
      join(memberDir, "web-tops.yaml"),
      memberYaml("pkg-a")
        .replace("baseline: .web-tops/baseline.json", "baseline: ../escape.json")
        .replace("report:", "gates:\n  mutation:\n    ledger: ../../survivors.yaml\nreport:"),
    );
    const problems: string[] = [];
    expect(memberStateFor(candidate, dir, rootConfig(), problems)).toBeDefined();
    const text = problems.join("\n");
    expect(text).toContain("baseline");
    expect(text).toContain("survivors ledger");
    expect(text).toContain("must name a file inside the member");
  });

  it("builds member write target outputs and checks tracked report paths", async () => {
    const dir = scratch();
    const { candidate, dir: memberDir } = candidateOf(dir);
    writeFileSync(join(memberDir, "web-tops.yaml"), memberYaml("pkg-a"));
    const parsed = parseConfig(memberYaml("pkg-a"));
    if (!parsed.ok) throw new Error("member config");
    expect([...memberWriteProblems(memberDir, parsed.value).outputs.keys()]).toEqual([
      "report.path",
      "baseline",
      "survivors ledger",
      "ack ledger",
    ]);
    const state = memberStateFor(candidate, dir, rootConfig(), []);
    if (state === undefined) throw new Error("member state");
    const tracked: Exec = () =>
      Promise.resolve({ code: 0, stdout: "packages/a/.web-tops/report.json\n", stderr: "" });
    expect(await trackedProblem(tracked, dir, state.member)).toContain("a file git tracks");
    const clear: Exec = () => Promise.resolve({ code: 0, stdout: "", stderr: "" });
    expect(await trackedProblem(clear, dir, state.member)).toBeUndefined();
  });

  it("labels document-level YAML problems with (document)", () => {
    const dir = scratch();
    const { candidate, dir: memberDir } = candidateOf(dir);
    writeFileSync(join(memberDir, "web-tops.yaml"), "package: [unclosed\n");
    const problems: string[] = [];
    expect(memberStateFor(candidate, dir, rootConfig(), problems)).toBeUndefined();
    expect(problems.join("\n")).toContain("(document):");
  });

  it("refuses a member config that fails semantic checks", () => {
    const dir = scratch();
    const { candidate, dir: memberDir } = candidateOf(dir);
    writeFileSync(
      join(memberDir, "web-tops.yaml"),
      memberYaml("pkg-a", "gates:\n  tests:\n    enabled: false\n    reason: test off\n"),
    );
    const problems: string[] = [];
    expect(memberStateFor(candidate, dir, rootConfig(), problems)).toBeUndefined();
    expect(problems.join("\n")).toContain("/gates/tests/enabled");
  });

  it("prefers the computed report output and falls back to the member path", () => {
    const dir = scratch();
    const { candidate } = candidateOf(dir);
    const parsed = parseConfig(memberYaml("pkg-a"));
    if (!parsed.ok) throw new Error("member config");
    const computed = new Map([["report.path", "/computed/report.json"]]);
    expect(reportPathOf(computed, candidate, parsed.value)).toBe("/computed/report.json");
    expect(reportPathOf(new Map(), candidate, parsed.value)).toBe(
      join(candidate.dir, ".web-tops/report.json"),
    );
  });

  it("passes literal git pathspecs and ignores failed or blank lists", async () => {
    const dir = scratch();
    const { candidate, dir: memberDir } = candidateOf(dir);
    writeFileSync(join(memberDir, "web-tops.yaml"), memberYaml("pkg-a"));
    const state = memberStateFor(candidate, dir, rootConfig(), []);
    if (state === undefined) throw new Error("member state");
    const calls: unknown[] = [];
    const exec: Exec = (command, args, options) => {
      calls.push({ command, args, options });
      return Promise.resolve({
        code: 0,
        stdout: "packages/a/.web-tops/report.json\n",
        stderr: "",
      });
    };
    expect(await trackedProblem(exec, dir, state.member)).toBe(
      "workspace member packages/a: report.path names packages/a/.web-tops/report.json, a file git tracks",
    );
    expect(calls).toEqual([
      {
        command: "git",
        args: ["--literal-pathspecs", "ls-files", "--", "packages/a/.web-tops/report.json"],
        options: { cwd: dir },
      },
    ]);
    const failed: Exec = () =>
      Promise.resolve({ code: 1, stdout: "packages/a/.web-tops/report.json\n", stderr: "" });
    expect(await trackedProblem(failed, dir, state.member)).toBeUndefined();
    const blank: Exec = () => Promise.resolve({ code: 0, stdout: " \n", stderr: "" });
    expect(await trackedProblem(blank, dir, state.member)).toBeUndefined();
  });

  it("ignores tracked reports outside the workspace root", async () => {
    const dir = scratch();
    const { candidate, dir: memberDir } = candidateOf(dir);
    writeFileSync(join(memberDir, "web-tops.yaml"), memberYaml("pkg-a"));
    const state = memberStateFor(candidate, dir, rootConfig(), []);
    if (state === undefined) throw new Error("member state");
    let calls = 0;
    const exec: Exec = () => {
      calls += 1;
      return Promise.resolve({ code: 0, stdout: "tracked\n", stderr: "" });
    };
    const outside = { ...state.member, reportPath: join(dir, "..", "escape.json") };
    expect(await trackedProblem(exec, dir, outside)).toBeUndefined();
    expect(calls).toBe(0);
  });
});
