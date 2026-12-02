import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const spec = readFileSync(join(root, "WEB_TOPS.md"), "utf8");
const section = spec.slice(spec.indexOf("## 17."), spec.indexOf("## 18."));
const block = section.split("```")[1] ?? "";

const LINE = /^(│ {3})?[├└]── (\S.*?)(?:\s{2,}#.*)?$/;

const namesOf = (text: string): string[] =>
  text.split(" · ").map((name) => name.split("/")[0] ?? "");

/** The entries of the tree block: top-level names, and the children of `src/`. */
function entries(): { top: string[]; src: string[] } {
  const matches = block
    .split("\n")
    .map((line) => LINE.exec(line))
    .filter((match) => match !== null);
  const pick = (nested: boolean): string[] =>
    matches
      .filter((match) => (match[1] !== undefined) === nested)
      .flatMap((match) => namesOf(match[2] ?? ""));
  return { top: pick(false), src: pick(true) };
}

/** The `src/…/` paths a section names on the line that starts with `prefix`. */
const pathsNamedAfter = (prefix: string): string[] => {
  const text = section.split("\n").find((line) => line.startsWith(prefix)) ?? "";
  return [...text.matchAll(/`(src\/[^`]+\/)`/g)].map((match) => match[1] ?? "");
};
/** The top-level directories a run sees, minus the mutation sandbox a gate creates and removes around a run. */
const trackedTop = (dir: string): string[] => dirsIn(dir).filter((name) => name !== ".stryker-tmp");
const dirsIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

describe("G10a: section 17 matches the tree", () => {
  const { top, src } = entries();

  it("is not called proposed", () => {
    expect(section).toMatch(/^## 17\. Repository layout\n/);
  });

  it("names a path that exists for every entry of the block", () => {
    expect(top.length).toBeGreaterThan(10);
    for (const name of top) expect(existsSync(join(root, name)), name).toBe(true);
    for (const name of src) expect(existsSync(join(root, "src", name)), `src/${name}`).toBe(true);
  });

  it("lists every directory under src, and every top-level directory the repo tracks", () => {
    expect([...src].sort()).toEqual(dirsIn(join(root, "src")).sort());
    const real = trackedTop(root).filter(
      (name) =>
        !["node_modules", "coverage", "dist", "tmp", ".git", ".web-tops", ".astro"].includes(name),
    );
    for (const name of real) expect(top, name).toContain(name);
  });

  it("says where the byte readers are, in directories that exist, and names as still to come only paths that are not there", () => {
    const readers = pathsNamedAfter("The `dist/` byte readers");
    expect(readers).toEqual(["src/layers/bytes/", "src/layers/route-bytes/"]);
    for (const path of readers) expect(existsSync(join(root, path)), path).toBe(true);
    for (const path of pathsNamedAfter("Not yet in the tree")) {
      expect(existsSync(join(root, path)), path).toBe(false);
    }
  });
});
