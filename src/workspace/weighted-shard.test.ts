import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL } from "../config/protocol.ts";
import type { RunBlock } from "../config/report.ts";
import { buildReport } from "../config/test-support-report.ts";
import type { WebTopsConfig } from "../config/types.ts";
type ClassName = WebTopsConfig["class"];
import type { RanReport } from "../gate/runner.ts";
import { cfg } from "../gate/testkit.ts";
import type { GateOptions } from "../gate/types.ts";
import {
  memberSetHash,
  readShardReports,
  shardMembers,
  writeShardPartial,
  type MemberKey,
  type WorkspaceShardPartial,
} from "./shard.ts";
import type { WorkspaceMember } from "./types.ts";

const OPTIONS: GateOptions = {
  maxTier: 1,
  keepGoing: false,
  json: false,
  dryRun: false,
  all: false,
};

const RUN_BLOCK: RunBlock = {
  sha: "a".repeat(40),
  bun: "1.4.4",
  node: "24.15.0",
  tools: {},
  seed: null,
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspaceMember(
  baseDir: string,
  root: string,
  packageName: string,
  cls: ClassName,
): WorkspaceMember {
  return {
    root,
    dir: join(baseDir, root),
    real: join(baseDir, root),
    package: packageName,
    config: {
      protocol: PROTOCOL,
      version: "1.0.0",
      package: packageName,
      class: cls,
      enforce: "hard",
      baseline: ".web-tops/baseline.json",
      report: { path: ".web-tops/report.json" },
    },
    gateConfig: cfg(),
    reportPath: join(baseDir, root, ".web-tops", "report.json"),
    reportPathRelative: `${root}/.web-tops/report.json`,
  };
}

function reportOf(packageName: string, cls: ClassName): RanReport {
  return {
    ...buildReport(),
    class: cls,
    package: packageName,
    subject: { package: packageName, root: "." },
    exit_code: 0,
  };
}

function shardRoots(members: readonly MemberKey[], count: number): readonly (readonly string[])[] {
  return Array.from({ length: count }, (_, idx) =>
    shardMembers(members, { index: idx + 1, count }).map((member) => member.root),
  );
}

describe("G1c class-weighted greedy LPT workspace sharding", () => {
  it("isolates web-app and astro-site onto lighter shards with ascending-root tie-break", () => {
    const mixed = [
      { root: "packages/d", package: "lib-d", class: "ts-library" },
      { root: "apps/web", package: "web", class: "web-app" },
      { root: "packages/b", package: "lib-b", class: "ts-library" },
      { root: "apps/site", package: "site", class: "astro-site" },
      { root: "packages/ui", package: "ui", class: "ui-components" },
      { root: "packages/a", package: "lib-a", class: "ts-library" },
      { root: "packages/c", package: "lib-c", class: "ts-library" },
    ];
    const baseline = shardRoots(mixed, 3);
    expect(baseline).toEqual([
      ["apps/web"],
      ["apps/site", "packages/c"],
      ["packages/a", "packages/b", "packages/d", "packages/ui"],
    ]);
    const reversed = [...mixed].reverse();
    const rotated = [...mixed.slice(3), ...mixed.slice(0, 3)];
    expect(shardRoots(reversed, 3)).toEqual(baseline);
    expect(shardRoots(rotated, 3)).toEqual(baseline);
  });

  it("keeps memberSetHash unchanged and independent of member class", () => {
    const withClass = [
      { root: "apps/web", package: "web", class: "web-app" },
      { root: "apps/site", package: "site", class: "astro-site" },
      { root: "packages/ui", package: "ui", class: "ui-components" },
      { root: "packages/a", package: "lib-a", class: "ts-library" },
    ];
    const withoutClass = withClass.map(({ root, package: pkg }) => ({ root, package: pkg }));
    const changedClass = withClass.map((member) => ({ ...member, class: "config-only" }));
    expect(memberSetHash(withClass)).toBe(memberSetHash(withoutClass));
    expect(memberSetHash(changedClass)).toBe(memberSetHash(withoutClass));
  });

  it("reads class from WorkspaceMember.config.class and preserves full --join parity", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-weighted-shard-"));
    temps.push(dir);
    const members: readonly WorkspaceMember[] = [
      workspaceMember(dir, "apps/web", "web", "web-app"),
      workspaceMember(dir, "apps/site", "site", "astro-site"),
      workspaceMember(dir, "packages/ui", "ui", "ui-components"),
      workspaceMember(dir, "packages/a", "lib-a", "ts-library"),
      workspaceMember(dir, "packages/b", "lib-b", "ts-library"),
    ];
    const hash = memberSetHash(members);
    const count = 3;
    const assignedAll: string[] = [];
    for (let index = 1; index <= count; index += 1) {
      const assigned = shardMembers(members, { index, count });
      assignedAll.push(...assigned.map((member) => member.root));
      const partial: WorkspaceShardPartial = {
        version: 1,
        shard: index,
        shards: count,
        changed: false,
        base: "origin/main",
        max_tier: 1,
        only: null,
        memberSetHash: hash,
        assigned: assigned.map((member) => member.root),
        run: RUN_BLOCK,
        members: assigned.map((member) => reportOf(member.package, member.config.class)),
      };
      writeShardPartial(dir, partial);
    }
    expect(shardMembers(members, { index: 1, count }).map((m) => m.root)).toEqual(["apps/web"]);
    expect(shardMembers(members, { index: 2, count }).map((m) => m.root)).toEqual(["apps/site"]);
    expect(shardMembers(members, { index: 3, count }).map((m) => m.root)).toEqual([
      "packages/a",
      "packages/b",
      "packages/ui",
    ]);
    expect([...assignedAll].sort()).toEqual(members.map((m) => m.root).sort());
    const joined = readShardReports({
      joinDir: join(dir, ".web-tops", "out", "workspace"),
      members,
      options: OPTIONS,
      base: "origin/main",
      run: RUN_BLOCK,
    });
    expect(joined.ok).toBe(true);
    if (joined.ok) {
      expect(joined.value.map((r) => r.package)).toEqual(members.map((m) => m.package));
    }
  });
});
