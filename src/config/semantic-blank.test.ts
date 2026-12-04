import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { madeDirs, tempDir } from "../init/test-support.ts";
import { PROTOCOL } from "./protocol.ts";
import { runSemanticChecks } from "./semantic.ts";
import type { WebTopsConfig } from "./types.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const ratchet: WebTopsConfig = {
  protocol: PROTOCOL,
  version: "0.1.0",
  package: "pkg",
  class: "ts-library",
  enforce: "ratchet",
  baseline: "baseline.json",
  report: { path: ".web-tops/report.json" },
};

describe("a git status answer that is only white space", () => {
  // What git prints for a clean path is git's choice; an answer with nothing in it names no change.
  it("leaves the baseline clean", () => {
    const dir = tempDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "baseline.json"), "{}");
    vi.mocked(spawnSync).mockReturnValue({
      pid: 1,
      output: [null, "\n", ""],
      stdout: "\n",
      stderr: "",
      status: 0,
      signal: null,
    });
    const problems = runSemanticChecks(ratchet, { cwd: dir, today: "2026-01-01" });
    expect(problems.filter((problem) => problem.pointer === "/baseline")).toEqual([]);
    expect(spawnSync).toHaveBeenCalledWith(
      "git",
      ["status", "--porcelain", "--", "baseline.json"],
      { cwd: dir, encoding: "utf8" },
    );
  });
});
