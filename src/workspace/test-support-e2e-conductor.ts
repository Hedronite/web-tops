import { join } from "node:path";
import type { WebTopsConfig } from "../config/types.ts";
import type { GateConfig } from "../gate/types.ts";
import { PROTOCOL } from "../config/protocol.ts";
import { buildWorkspace, type MemberSpec } from "./test-support-e2e.ts";
import type { WorkspaceMember, WorkspaceRoot } from "./types.ts";

function webConfig(spec: MemberSpec): WebTopsConfig {
  return {
    protocol: PROTOCOL,
    version: "1.0.0",
    package: spec.packageName,
    class: spec.cls,
    enforce: spec.enforce,
    baseline: ".web-tops/baseline.json",
    report: { path: ".web-tops/report.json" },
  };
}

function gateConfigOf(spec: MemberSpec): GateConfig {
  const cli = spec.cls === "cli";
  return {
    protocol: PROTOCOL,
    package: spec.packageName,
    class: spec.cls,
    enforce: spec.enforce,
    reportPath: ".web-tops/report.json",
    baselinePath: ".web-tops/baseline.json",
    toggles: {},
    custom: [],
    optionalLayers: [],
    hygiene: { steps: {}, auditFailOn: "high" },
    tests: { shuffle: true },
    coverage: { linesFloor: cli ? 80 : 85, exclude: [] },
    crap: { cap: cli ? 5 : 4, scope: "diff", nullishDiscount: true },
    mutation: { scope: "diff", maxSurvivors: cli ? 1 : 0, timeBudgetMinutes: 30 },
  };
}

export interface ConductorFixture {
  readonly dir: string;
  readonly root: WorkspaceRoot;
  readonly rootConfig: GateConfig;
  readonly members: readonly WorkspaceMember[];
}

export function conductorFixture(input: {
  readonly form: "array" | "object";
  readonly members: readonly MemberSpec[];
}): ConductorFixture {
  const built = buildWorkspace(input);
  const rootConfig: WebTopsConfig = {
    protocol: PROTOCOL,
    version: "1.0.0",
    package: "root-pkg",
    class: "workspace-root",
    enforce: "hard",
    baseline: ".web-tops/baseline.json",
    report: { path: ".web-tops/report.json" },
  };
  const rootGate: GateConfig = {
    ...gateConfigOf({ dir: ".", packageName: "root-pkg", cls: "ts-library", enforce: "hard" }),
    package: "root-pkg",
    class: "workspace-root",
    coverage: { linesFloor: 0, exclude: [] },
    crap: { cap: 1, scope: "diff", nullishDiscount: true },
    mutation: { scope: "diff", maxSurvivors: 0, timeBudgetMinutes: 30 },
  };
  const members = input.members.map((spec): WorkspaceMember => {
    const memberDir = join(built.dir, spec.dir);
    return {
      root: spec.dir,
      dir: memberDir,
      real: memberDir,
      package: spec.packageName,
      config: webConfig(spec),
      gateConfig: gateConfigOf(spec),
      reportPath: join(memberDir, ".web-tops", "report.json"),
      reportPathRelative: `${spec.dir}/.web-tops/report.json`,
    };
  });
  return {
    dir: built.dir,
    root: {
      dir: built.dir,
      real: built.dir,
      config: rootConfig,
      package: "root-pkg",
      protocol: PROTOCOL,
    },
    rootConfig: rootGate,
    members,
  };
}
