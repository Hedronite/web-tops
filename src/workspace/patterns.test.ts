import { describe, expect, it } from "vitest";
import { parseWorkspaces } from "./patterns.ts";

const unsupported = "unsupported workspace glob; use a literal directory or <dir>/*";

describe("G2a-3a workspace pattern parsing", () => {
  it("reads the array form and literal plus trailing glob patterns", () => {
    expect(parseWorkspaces({ workspaces: ["packages/*", "apps/web"] })).toEqual({
      ok: true,
      value: {
        entries: ["packages/*", "apps/web"],
        patterns: [
          { kind: "glob", entry: "packages/*", dir: "packages" },
          { kind: "literal", entry: "apps/web", dir: "apps/web" },
        ],
      },
    });
  });

  it("accepts the Bun/Yarn object form with catalog, catalogs and nohoist (R7.1)", () => {
    const found = parseWorkspaces({
      workspaces: {
        packages: ["packages/*"],
        catalog: { react: "19.0.0" },
        catalogs: { legacy: { react: "18.3.0" } },
        nohoist: ["**/react-native"],
      },
    });
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value.patterns).toHaveLength(1);
  });

  it.each([
    [null, "package.json must be an object"],
    [{}, "no workspaces"],
    [{ workspaces: null }, "no workspaces"],
    [{ workspaces: [] }, "must not be empty"],
    [{ workspaces: [5] }, "entries must be strings"],
    [{ workspaces: { packages: [] } }, "must not be empty"],
    [{ workspaces: { packages: ["packages/*"], extra: true } }, 'unsupported key "extra"'],
    [{ workspaces: { catalog: {} } }, "packages must be an array"],
    [{ workspaces: "packages/*" }, "must be an array or an object"],
  ])("refuses malformed workspaces %j", (input, message) => {
    const found = parseWorkspaces(input);
    expect(found.ok).toBe(false);
    if (!found.ok) expect(found.problems.join("\n")).toContain(message);
  });

  it.each([
    ["../escape", "must have literal relative segments"],
    ["./packages", "must have literal relative segments"],
    ["/abs/path", "must be relative"],
    ["", "must not be empty or padded"],
    [" ", "must not be empty or padded"],
    [" packages", "must not be empty or padded"],
    ["packages\\*", unsupported],
    ["packages/**", unsupported],
    ["packages/*-core", unsupported],
    ["packages/*/*", unsupported],
    ["packages/a*", unsupported],
    ["packages//core", "must have literal relative segments"],
    ["*", unsupported],
    ["packages/!", unsupported],
    ["{packages}", unsupported],
    ["packages/?", unsupported],
    ["packages/[a]", unsupported],
  ])("refuses workspace entry %j", (entry, message) => {
    const found = parseWorkspaces({ workspaces: [entry] });
    expect(found.ok).toBe(false);
    if (!found.ok) expect(found.problems.join("\n")).toContain(message);
  });

  it("names every offending entry", () => {
    const found = parseWorkspaces({ workspaces: ["packages/**", "apps/*-core", "ok/*"] });
    expect(found.ok).toBe(false);
    if (!found.ok) expect(found.problems).toHaveLength(2);
  });
});
