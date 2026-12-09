import { PROTOCOL } from "../config/protocol.ts";
import { describe, expect, it } from "vitest";
import { mutationLedger } from "./runner.ts";
import type { Exec, GateConfig, GateOptions } from "./types.ts";

const noExec: Exec = () => Promise.resolve({ code: 0, stdout: "", stderr: "" });

const baseConfig: GateConfig = {
  protocol: PROTOCOL,
  package: "fixture",
  class: "ts-library",
  enforce: "hard",
  reportPath: ".web-tops/report.json",
  toggles: {},
  custom: [],
  optionalLayers: [],
  hygiene: { steps: {}, auditFailOn: "high" },
  tests: { shuffle: false },
  coverage: { linesFloor: 85, exclude: [] },
  crap: { cap: 4, scope: "diff", nullishDiscount: true },
  mutation: { scope: "diff", maxSurvivors: 0, timeBudgetMinutes: 30 },
};

const baseOpts: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

describe("G9 mutationLedger caches the survivor ledger once per unsharded run", () => {
  it("returns the same ledger object when mutationLedger runs twice on the same input", () => {
    const input = {
      layers: [],
      config: baseConfig,
      options: baseOpts,
      cwd: "/unused",
      env: {},
      exec: noExec,
      outDir: "/unused/.web-tops/out",
      now: () => 1_700_000_000_000,
    };
    const first = mutationLedger("mutation", input);
    const second = mutationLedger("mutation", input);
    expect(second).toBe(first);
    expect(first).toBeDefined();
  });
});
