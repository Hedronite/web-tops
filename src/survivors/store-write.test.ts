import { lstatSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { parseLedger } from "./ledger.ts";
import { recordEntry } from "./store.ts";
import { CLAMP_KEY, entry } from "./test-support.ts";

/**
 * What `recordEntry` writes, and how. The parser is mocked: these tests are about the text written and the way it
 * reaches the file, on real files. `store.test.ts` drives the same function through the real parser.
 */
vi.mock("./ledger.ts", () => ({ LEDGER_VERSION: 1, parseLedger: vi.fn() }));

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  vi.mocked(parseLedger).mockReturnValue({ ok: true, entries: [] });
});

const PATH = ".web-tops/survivors.yaml";
const text = (dir: string): string => readFileSync(join(dir, PATH), "utf8");

const HEADER = [
  "# .web-tops/survivors.yaml: mutants a test does not kill and a person has accepted (WEB_TOPS.md 6.4).",
  "# An entry is keyed by file, function, mutator, original, replacement and occurrence, never by a line.",
  "# `original` is the exact source text the mutator replaced, as written, so editing that text makes a",
  "# new key and the old entry stops matching. Add entries with `webtops survivors explain`; every entry",
  "# needs a reason and an owner, and may carry `expires` (YYYY-MM-DD, UTC, valid through that day).",
  "",
].join("\n");

/** What `recordEntry` writes into a project whose ledger holds `before`; undefined for none. */
function recorded(before: string | undefined): string {
  const dir = tempDir();
  if (before !== undefined) put(dir, PATH, before);
  expect(recordEntry(dir, PATH, entry(CLAMP_KEY))).toEqual({ ok: true, replaced: false });
  return text(dir);
}

describe("the text the ledger is given", () => {
  it("starts a new ledger with the whole header", () => {
    expect(recorded(undefined).startsWith(HEADER)).toBe(true);
  });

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
    put(dir, PATH, "version: 1\n");
    vi.mocked(parseLedger).mockReturnValue({
      ok: false,
      problems: [
        { pointer: "/a", message: "first" },
        { pointer: "/b", message: "second" },
      ],
    });
    expect(recordEntry(dir, PATH, entry(CLAMP_KEY))).toEqual({
      ok: false,
      message: "first; second",
    });
    expect(text(dir)).toBe("version: 1\n");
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
