import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mutationLedger } from "./runner.ts";
import type { Exec, GateConfig, GateOptions } from "./types.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const noExec: Exec = () => Promise.resolve({ code: 0, stdout: "", stderr: "" });

const baseConfig: GateConfig = {
  protocol: "0.3.0",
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
  it("reads the survivor ledger once per input object on the mutation layer", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-g9-ledger-cache-"));
    dirs.push(dir);
    mkdirSync(join(dir, ".web-tops"), { recursive: true });
    writeFileSync(join(dir, ".web-tops", "survivors.yaml"), "ledger: []\n");
    const input = {
      layers: [],
      config: baseConfig,
      options: baseOpts,
      cwd: dir,
      env: {},
      exec: noExec,
      outDir: join(dir, ".web-tops", "out"),
      now: () => 1_700_000_000_000,
    };
    const once = mutationLedger("mutation", input);
    expect(mutationLedger("mutation", input)).toBe(once);
    expect(once).toBeDefined();
  });
});
