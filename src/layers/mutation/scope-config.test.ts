import { describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { DiffProvider, LayerContext } from "../../gate/types.ts";
import { allFiles, fromDiff } from "./index.ts";

function context(withInclude: boolean): LayerContext {
  const config = cfg({ coverage: { include: ["lib/**/*.ts"], exclude: [] } });
  if (!withInclude) {
    const coverage = { ...config.coverage };
    delete coverage.include;
    return {
      cwd: "/p",
      config: { ...config, coverage },
      base: "main",
      enforce: "hard",
      env: {},
      exec: () => Promise.resolve({ code: 0, stdout: "src/a.ts\0lib/b.ts\0", stderr: "" }),
      outDir: "/p/.web-tops/out",
      artifacts: new Map(),
    };
  }
  return {
    cwd: "/p",
    config,
    base: "main",
    enforce: "hard",
    env: {},
    exec: () => Promise.resolve({ code: 0, stdout: "src/a.ts\0lib/b.ts\0", stderr: "" }),
    outDir: "/p/.web-tops/out",
    artifacts: new Map(),
  };
}

const provider: DiffProvider = () =>
  Promise.resolve({
    outcome: "scope",
    scope: {
      mergeBase: "base",
      files: [],
      changedFunctions: [],
      testFiles: [],
      coveredFunctions: [],
      mutate: ["lib/b.ts:1-2", "src/a.ts:1-2"],
    },
  });

describe("mutation scope honors configured coverage includes", () => {
  it("filters allFiles by the configured include, defaulting when absent", async () => {
    expect(await allFiles(context(true))).toEqual({ entries: ["lib/b.ts"], base: "main" });
    expect(await allFiles(context(false))).toEqual({ entries: ["src/a.ts"], base: "main" });
  });

  it("filters fromDiff entries by the configured include", async () => {
    expect(await fromDiff(context(true), provider, (entries) => [...entries])).toEqual({
      entries: ["lib/b.ts:1-2"],
      base: "base",
    });
    expect(await fromDiff(context(false), provider, (entries) => [...entries])).toEqual({
      entries: ["src/a.ts:1-2"],
      base: "base",
    });
  });
});
