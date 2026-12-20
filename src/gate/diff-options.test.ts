import { describe, expect, it } from "vitest";
import { diffOptions } from "./runner.ts";
import { cfg } from "./testkit.ts";
import type { Exec } from "./types.ts";

const exec: Exec = () => Promise.resolve({ code: 0, stdout: "", stderr: "" });

describe("the gate's diff options", () => {
  it("passes configured coverage includes and test scope to the diff engine", () => {
    const config = cfg({
      coverage: { include: ["lib/**/*.ts"], exclude: [{ glob: "gen/**", reason: "gen" }] },
      tests: {
        shuffle: true,
        include: ["test/**/*.ts"],
        exclude: ["src/**/*.spec.ts"],
      },
    });
    expect(diffOptions({ cwd: "/p", config, exec }, "origin/main")).toEqual({
      cwd: "/p",
      base: "origin/main",
      exec,
      exclude: ["gen/**"],
      include: ["lib/**/*.ts"],
      testInclude: ["test/**/*.ts"],
      testExclude: ["src/**/*.spec.ts"],
    });
  });

  it("omits unset coverage and test scope fields", () => {
    const base = cfg({ coverage: { exclude: [] } });
    const coverage = { ...base.coverage };
    delete coverage.include;
    const config = { ...base, coverage };
    const options = diffOptions({ cwd: "/p", config, exec }, "main");
    expect(options).toEqual({ cwd: "/p", base: "main", exec, exclude: [] });
    expect("include" in options).toBe(false);
    expect("testInclude" in options).toBe(false);
    expect("testExclude" in options).toBe(false);
  });
});
