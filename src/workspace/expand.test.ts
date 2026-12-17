import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { expandWorkspace } from "./expand.ts";
import { parseWorkspaces } from "./patterns.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-expand-"));
  made.push(dir);
  return dir;
}

function patternsOf(entries: readonly string[]) {
  const parsed = parseWorkspaces({ workspaces: [...entries] });
  if (!parsed.ok) throw new Error(parsed.problems.join("; "));
  return parsed.value.patterns;
}

describe("G2a-3a workspace pattern expansion", () => {
  it("expands glob and literal entries, sorted binary by member root", () => {
    const root = scratch();
    for (const path of ["packages/z", "packages/a", "apps/web"])
      mkdirSync(join(root, path), { recursive: true });
    const expanded = expandWorkspace(
      root,
      realpathSync(root),
      patternsOf(["packages/*", "apps/web"]),
    );
    expect(expanded.problems).toEqual([]);
    expect(expanded.candidates.map((one) => one.root)).toEqual([
      "apps/web",
      "packages/a",
      "packages/z",
    ]);
  });

  it("ignores non-directory children and reports missing entries", () => {
    const root = scratch();
    mkdirSync(join(root, "packages/empty"), { recursive: true });
    const expanded = expandWorkspace(
      root,
      realpathSync(root),
      patternsOf(["packages/*", "missing/dir"]),
    );
    expect(expanded.candidates.map((one) => one.root)).toEqual(["packages/empty"]);
    expect(expanded.problems.join("\n")).toContain("missing/dir");
  });

  it("reports a directory with no immediate child directories", () => {
    const root = scratch();
    mkdirSync(join(root, "packages"), { recursive: true });
    const expanded = expandWorkspace(root, realpathSync(root), patternsOf(["packages/*"]));
    expect(expanded.problems.join("\n")).toContain("matches no member directories");
  });

  it("refuses a symlink member escaping the workspace root", () => {
    const root = scratch();
    const outside = scratch();
    mkdirSync(join(root, "packages"), { recursive: true });
    symlinkSync(outside, join(root, "packages/escape"));
    const expanded = expandWorkspace(root, realpathSync(root), patternsOf(["packages/*"]));
    expect(expanded.candidates).toEqual([]);
    expect(expanded.problems.join("\n")).toContain("symlink escape: outside workspace root");
  });

  it("refuses a literal directory that is missing or not a directory", () => {
    const root = scratch();
    mkdirSync(join(root, "not-dir.txt"), { recursive: true });
    rmSync(join(root, "not-dir.txt"), { recursive: true, force: true });
    const expanded = expandWorkspace(
      root,
      realpathSync(root),
      patternsOf(["not-dir.txt", "missing"]),
    );
    expect(expanded.problems.join("\n")).toContain('"missing" does not exist');
  });

  it("refuses duplicate member directories matched by two entries", () => {
    const root = scratch();
    mkdirSync(join(root, "packages/a"), { recursive: true });
    const expanded = expandWorkspace(
      root,
      realpathSync(root),
      patternsOf(["packages/a", "packages/*"]),
    );
    expect(expanded.problems.join("\n")).toContain("duplicate member directory: packages/a");
  });

  it("normalizes a member reached through an in-root symlink to the real root", () => {
    const root = scratch();
    mkdirSync(join(root, "real/a"), { recursive: true });
    symlinkSync(join(root, "real/a"), join(root, "linked"));
    const expanded = expandWorkspace(root, realpathSync(root), patternsOf(["linked"]));
    expect(expanded.candidates.map((one) => one.root)).toEqual(["real/a"]);
  });
});
