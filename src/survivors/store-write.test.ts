import { lstatSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { recordEntry } from "./store.ts";
import { CLAMP_KEY, entry } from "./test-support.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const PATH = ".web-tops/survivors.yaml";
const text = (dir: string): string => readFileSync(join(dir, PATH), "utf8");

/** What `recordEntry` writes into a project whose ledger holds `before`; undefined for none. */
function recorded(before: string | undefined): string {
  const dir = tempDir();
  if (before !== undefined) put(dir, PATH, before);
  expect(recordEntry(dir, PATH, entry(CLAMP_KEY))).toEqual({ ok: true, replaced: false });
  return text(dir);
}

describe("the text the ledger is given", () => {
  it.each([
    ["a new ledger", undefined],
    ["an empty list", "version: 1\nsurvivors: []\n"],
  ])("lists the entries one to a block, in %s", (_name, before) => {
    expect(recorded(before)).toContain("survivors:\n  - file:");
  });

  it.each([
    ["an empty file", ""],
    ["a file of blank lines", "  \n\n"],
  ])("starts %s as a new ledger, header and version and all", (_name, before) => {
    expect(recorded(before)).toBe(recorded(undefined));
  });

  it("names every problem of a ledger it will not add to, one after another", () => {
    const dir = tempDir();
    put(dir, PATH, "version: 1\nsurvivors:\n  - owner: o\n  - owner: p\n");
    const made = recordEntry(dir, PATH, entry(CLAMP_KEY));
    expect(made.ok ? "" : made.message).toContain("file is missing; function is missing; ");
  });

  /** What a writer that fails does: throws an Error, or as some code does, something that is not one. */
  const failing = (thrown: unknown) => (): never => {
    throw thrown;
  };

  it.each([
    ["an Error", new Error("disk full"), "disk full"],
    ["something else", "disk full", "unknown error"],
  ])("says why a write failed, when it threw %s", (_name, thrown, why) => {
    const dir = tempDir();
    const made = recordEntry(dir, PATH, entry(CLAMP_KEY), failing(thrown));
    expect(made).toEqual({ ok: false, message: `could not write ${join(dir, PATH)}: ${why}` });
  });
});

describe("the ledger writes through no link", () => {
  it("plant: a link waiting at the name a process id would give is not followed", () => {
    const dir = tempDir();
    put(dir, "victim.txt", "victim\n");
    put(dir, ".web-tops/keep", "x\n");
    const guessed = join(dir, ".web-tops", `.survivors.yaml.${String(process.pid)}.tmp`);
    symlinkSync(join(dir, "victim.txt"), guessed);
    expect(recordEntry(dir, PATH, entry(CLAMP_KEY)).ok).toBe(true);
    expect(readFileSync(join(dir, "victim.txt"), "utf8")).toBe("victim\n");
    expect(lstatSync(guessed).isSymbolicLink()).toBe(true);
    expect(text(dir)).toContain("src/clamp.ts");
  });
});
