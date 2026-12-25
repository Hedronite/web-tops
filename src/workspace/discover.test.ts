import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkConfigFile } from "../config/validate.ts";
import { discoverWorkspace } from "./discover.ts";
import { PROTOCOL, PROTOCOL_RANGE } from "../config/protocol.ts";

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
  return `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: ${name}\nclass: ts-library\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`;
}

function workspace(workspaces: unknown, rootExtra = ""): string {
  const dir = scratch();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "root-pkg", workspaces }));
  writeFileSync(
    join(dir, "web-tops.yaml"),
    `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n${rootExtra}`,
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
    expect(found.root.protocol).toBe(PROTOCOL);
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
      if (!found.ok) {
        const text = found.problems.join("\n");
        expect(text).toContain("workspace member .: ");
        expect(text).toContain(message);
      }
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
      `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: packages/a/.web-tops/report.json\n`,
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

  it("uses the root package.json name", async () => {
    const dir = workspace(["packages/*"]);
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "json-root", workspaces: ["packages/*"] }),
    );
    member(dir, "packages/a", "pkg-a");
    const named = await discoverWorkspace(dir);
    expect(named.ok).toBe(true);
    if (named.ok) expect(named.root.package).toBe("json-root");
  });

  it("falls back to the config package when the root name is missing, empty or not a string", async () => {
    for (const pkg of [
      { workspaces: ["packages/*"] },
      { name: "", workspaces: ["packages/*"] },
      { name: 42, workspaces: ["packages/*"] },
    ]) {
      const dir = workspace(["packages/*"]);
      writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
      member(dir, "packages/a", "pkg-a");
      const found = await discoverWorkspace(dir);
      expect(found.ok).toBe(true);
      if (found.ok) expect(found.root.package).toBe("root-pkg");
    }
  });

  it("refuses a missing, invalid or non-object root package.json", async () => {
    const missing = workspace(["packages/*"]);
    rmSync(join(missing, "package.json"));
    expect(await discoverWorkspace(missing)).toEqual({
      ok: false,
      problems: ["workspace member .: missing package.json"],
    });

    const invalid = workspace(["packages/*"]);
    writeFileSync(join(invalid, "package.json"), "{");
    const bad = await discoverWorkspace(invalid);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.problems).toHaveLength(1);
      expect(bad.problems[0]).toMatch(/^workspace member \.: package\.json is not valid JSON: /);
    }

    for (const raw of ["[]", "null", '"text"', "42"]) {
      const dir = workspace(["packages/*"]);
      writeFileSync(join(dir, "package.json"), raw);
      expect(await discoverWorkspace(dir)).toEqual({
        ok: false,
        problems: ["workspace member .: root package.json must be an object"],
      });
    }
  });

  it("reports an unreadable root and an invalid root config", async () => {
    const missing = join(scratch(), "absent");
    const found = await discoverWorkspace(missing);
    expect(found.ok).toBe(false);
    if (!found.ok) {
      expect(found.problems).toHaveLength(1);
      expect(found.problems[0]).toMatch(/^workspace member \.: workspace root cannot be read: /);
    }

    const dir = workspace(["packages/*"]);
    writeFileSync(
      join(dir, "web-tops.yaml"),
      `protocol: nope\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: .web-tops/report.json\n`,
    );
    const invalid = await discoverWorkspace(dir);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.problems).toEqual([
        `workspace member .: /protocol: protocol "nope" is outside the range this webtops supports (${PROTOCOL}, ${PROTOCOL_RANGE})`,
      ]);
    }
  });

  it("refuses report collisions in both directions", async () => {
    for (const reportPath of [
      "packages/a/.web-tops/report.json/nested.json",
      "packages/a/.web-tops",
    ]) {
      const dir = workspace(["packages/*"]);
      writeFileSync(
        join(dir, "web-tops.yaml"),
        `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: .web-tops/baseline.json\nreport:\n  path: ${reportPath}\n`,
      );
      member(dir, "packages/a", "pkg-a");
      const found = await discoverWorkspace(dir);
      expect(found.ok).toBe(false);
      if (!found.ok) {
        expect(found.problems).toHaveLength(1);
        expect(found.problems[0]).toContain("collides with member report.path");
      }
    }
  });

  it("refuses collisions with each non-report root output", async () => {
    const rootYaml = (tail = "", baseline = ".web-tops/baseline.json"): string =>
      `protocol: "${PROTOCOL}"\nversion: "1.0.0"\npackage: root-pkg\nclass: workspace-root\nenforce: hard\nbaseline: ${baseline}\nreport:\n  path: .web-tops/report.json\n${tail}`;
    const cases = [
      {
        yaml: rootYaml("", "packages/a/.web-tops/baseline.json"),
        memberField: "member baseline path",
        rootField: "collides with root baseline",
      },
      {
        yaml: rootYaml("laws:\n  ack_ledger: packages/a/.web-tops/acks.yaml\n"),
        memberField: "member ack ledger path",
        rootField: "collides with root acks",
      },
      {
        yaml: rootYaml("gates:\n  mutation:\n    ledger: packages/a/.web-tops/survivors.yaml\n"),
        memberField: "member survivors ledger path",
        rootField: "collides with root survivors",
      },
    ];
    for (const one of cases) {
      const dir = workspace(["packages/*"]);
      writeFileSync(join(dir, "web-tops.yaml"), one.yaml);
      member(dir, "packages/a", "pkg-a");
      const found = await discoverWorkspace(dir);
      expect(found.ok).toBe(false);
      if (!found.ok) {
        expect(found.problems).toHaveLength(1);
        expect(found.problems[0]).toContain(one.memberField);
        expect(found.problems[0]).toContain(one.rootField);
      }
    }
  });

  it("reports a member package that duplicates the root package", async () => {
    const dir = workspace(["packages/*"]);
    member(dir, "packages/a", "root-pkg");
    const found = await discoverWorkspace(dir);
    expect(found.ok).toBe(false);
    if (!found.ok) {
      expect(found.problems).toHaveLength(1);
      expect(found.problems[0]).toContain('duplicate package "root-pkg" in . and packages/a');
    }
  });

  it("uses injected root config and explicit root report path options", async () => {
    const template = workspace(["packages/*"]);
    const loaded = checkConfigFile(join(template, "web-tops.yaml"));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const dir = workspace(["packages/*"]);
    rmSync(join(dir, "web-tops.yaml"));
    member(dir, "packages/a", "pkg-a");
    const rootReportPath = join(dir, ".web-tops/custom-report.json");
    const found = await discoverWorkspace(dir, { rootConfig: loaded.value, rootReportPath });
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.root.config).toBe(loaded.value);
    expect(found.root.package).toBe("root-pkg");
    expect(found.members.map((one) => one.root)).toEqual(["packages/a"]);
  });
});
