import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverWorkspace } from "./discover.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-discover-"));
  made.push(dir);
  return dir;
}

function memberYaml(name: string): string {
  return `protocol: "0.5.0"\nversion: "1.0.0"\npackage: ${name}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;
}

function workspace(workspaces: unknown, rootExtra = ""): string {
  const dir = scratch();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "root-pkg", workspaces }));
  writeFileSync(
    join(dir, "web-tops.yaml"),
    `protocol: "0.5.0"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n${rootExtra}`,
  );
  return dir;
}

function member(root: string, path: string, name: string): void {
  mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, path, "package.json"), JSON.stringify({ name }));
  writeFileSync(join(root, path, "web-tops.yaml"), memberYaml(name));
}

describe("G2a-3a workspace discovery", () => {
  it("discovers array and object workspaces deterministically", async () => {
    const dir = workspace(["packages/*", "apps/*"]);
    member(dir, "packages/b", "pkg-b");
    member(dir, "packages/a", "pkg-a");
    member(dir, "apps/z", "pkg-z");
    const found = await discoverWorkspace(dir);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.members.map((one) => one.root)).toEqual(["apps/z", "packages/a", "packages/b"]);
    expect(found.root.package).toBe("root-pkg");
    expect(found.root.protocol).toBe("0.5.0");
    expect(found.members[1]?.package).toBe("pkg-a");
  });

  it("accepts the Bun/Yarn object form with catalog, catalogs and nohoist (R7.1)", async () => {
    const dir = workspace({
      packages: ["packages/*"],
      catalog: { react: "19.0.0" },
      catalogs: { legacy: { react: "18.3.0" } },
      nohoist: ["**/react-native"],
    });
    member(dir, "packages/a", "pkg-a");
    const found = await discoverWorkspace(dir);
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.members.map((one) => one.root)).toEqual(["packages/a"]);
  });

  it("refuses malformed workspaces with the root package prefix", async () => {
    for (const [input, message] of [
      [undefined, "no workspaces"],
      [[], "must not be empty"],
      [
        { packages: ["packages/**"] },
        "unsupported workspace glob; use a literal directory or <dir>/*",
      ],
      [{ packages: ["packages/*"], extra: true }, 'unsupported key "extra"'],
    ] as const) {
      const dir = workspace(input);
      const found = await discoverWorkspace(dir);
      expect(found.ok).toBe(false);
      if (!found.ok) expect(found.problems.join("\n")).toContain(message);
    }
  });

  it("collects every problem across members, naming all offending entries", async () => {
    const dir = workspace(["packages/*"]);
    mkdirSync(join(dir, "packages/missing"), { recursive: true });
    member(dir, "packages/bad", "pkg-bad");
    writeFileSync(
      join(dir, "packages/bad/web-tops.yaml"),
      memberYaml("pkg-bad").replace("class: ts-library", "class: config-only"),
    );
    member(dir, "packages/a", "same");
    member(dir, "packages/c", "same");
    const found = await discoverWorkspace(dir);
    expect(found.ok).toBe(false);
    if (!found.ok) {
      const text = found.problems.join("\n");
      expect(text).toContain("missing web-tops.yaml");
      expect(text).toContain('class "config-only" has no launch profile');
      expect(text).toContain('duplicate package "same" in packages/a and packages/c');
    }
  });

  it("refuses root report and member report path collisions", async () => {
    const dir = workspace(["packages/*"], "").replace("x", "x");
    writeFileSync(
      join(dir, "web-tops.yaml"),
      `protocol: "0.5.0"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: packages/a/.web-tops/report.json\n`,
    );
    member(dir, "packages/a", "pkg-a");
    const found = await discoverWorkspace(dir);
    expect(found.ok).toBe(false);
    if (!found.ok) expect(found.problems.join("\n")).toContain("collides");
  });

  it("refuses a tracked member report through git ls-files and writes nothing", async () => {
    const dir = workspace(["packages/*"]);
    member(dir, "packages/a", "pkg-a");
    const before = readdirSync(dir).sort();
    const exec = () =>
      Promise.resolve({ code: 0, stdout: "packages/a/.web-tops/report.json\n", stderr: "" });
    const found = await discoverWorkspace(dir, { exec });
    expect(found.ok).toBe(false);
    if (!found.ok) expect(found.problems.join("\n")).toContain("packages/a/.web-tops/report.json");
    expect(readdirSync(dir).sort()).toEqual(before);
  });
});
