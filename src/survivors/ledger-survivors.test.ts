import { describe, expect, it } from "vitest";
import { parseLedger } from "./ledger.ts";
import type { LedgerParse } from "./types.ts";

/** What the reader says, word for word: every problem carries its pointer and its message. */

const said = (problems: readonly { pointer: string; message: string }[]): string[] =>
  problems.map((one) => `${one.pointer}: ${one.message}`);

/** What a parsed ledger says is wrong, or none when it is sound. */
const problemsOf = (parsed: LedgerParse): string[] => (parsed.ok ? [] : said(parsed.problems));

const ENTRY = [
  "  - file: src/a.ts",
  "    function: src/a.ts::f",
  "    mutator: ArithmeticOperator",
  '    original: "+"',
  '    replacement: "-"',
  "    occurrence: 1",
  "    reason: equivalent",
  "    owner: qa",
].join("\n");

const ledger = (lines: readonly string[]): string =>
  ["version: 1", "survivors:", ...lines].join("\n");

describe("the ledger's own words", () => {
  it("refuses an alias by name", () => {
    const parsed = parseLedger(`${ledger([ENTRY])}\nx: *alias\n`);
    expect(parsed.ok).toBe(false);
    expect(problemsOf(parsed)).toContain(": aliases are not allowed in the ledger");
  });

  it("refuses a blank file, function or mutator, each by its own name", () => {
    for (const [field, line] of [
      ["file", '  - file: ""'],
      ["function", '    function: "  "'],
      ["mutator", '    mutator: ""'],
    ] as const) {
      const broken = ENTRY.split("\n").map((one) => (one.includes(`${field}:`) ? line : one));
      const parsed = parseLedger(ledger([broken.join("\n")]));
      expect(parsed.ok, field).toBe(false);
      expect(problemsOf(parsed), field).toContain(`/survivors/0/${field}: ${field} is blank`);
    }
  });

  it("refuses a key its file does not own, and nothing else, when the fields are sound", () => {
    const parsed = parseLedger(ledger([ENTRY.replace("src/a.ts::f", "src/b.ts::f")]));
    expect(!parsed.ok && said(parsed.problems)).toEqual([
      '/survivors/0/function: function must start with "src/a.ts::"',
    ]);
  });

  it("refuses an unknown top-level key by name, and a version that is not this one", () => {
    for (const [text, problem] of [
      [
        "version: 1\nsurvivors: []\nbogus: 1\n",
        "/bogus: bogus is not a ledger key (version, survivors)",
      ],
      ["version: 2\nsurvivors: []\n", "/version: version must be 1"],
      ["version: 1\nsurvivors: nope\n", "/survivors: survivors must be a list"],
    ] as const) {
      const parsed = parseLedger(text);
      expect(!parsed.ok && said(parsed.problems), text).toEqual([problem]);
    }
  });

  it("refuses a document that is not a map, and takes null or an empty file as an empty ledger", () => {
    expect(problemsOf(parseLedger("[]"))).toEqual([
      ": the ledger must be a map with version and survivors",
    ]);
    expect(parseLedger("null")).toEqual({ ok: true, entries: [] });
    expect(parseLedger("")).toEqual({ ok: true, entries: [] });
    expect(parseLedger("# only a comment\n")).toEqual({ ok: true, entries: [] });
  });

  it("reads a byte-order mark at the very start of the file, and keeps one inside a value", () => {
    const plain = ledger([ENTRY]);
    expect(parseLedger(`\uFEFF${plain}`).ok).toBe(true);
    const inside = parseLedger(plain.replace("reason: equivalent", 'reason: "\uFEFFequivalent"'));
    expect(inside.ok && inside.entries[0]?.reason).toBe("\uFEFFequivalent");
  });

  it("refuses two entries for one key, and reads a duplicate key in the YAML as a problem", () => {
    const twice = parseLedger(ledger([ENTRY, ENTRY]));
    expect(!twice.ok && said(twice.problems)).toEqual([
      "/survivors/1: duplicates the entry at /survivors/0",
    ]);
    const repeated = parseLedger(["version: 1", "version: 1", "survivors: []"].join("\n"));
    expect(repeated.ok).toBe(false);
  });

  it("names an entry that is not a map, and keeps a sound one with its fields in full", () => {
    expect(problemsOf(parseLedger(ledger(["  - 4"])))).toEqual([
      "/survivors/0: an entry must be a map",
    ]);
    const parsed = parseLedger(ledger([ENTRY]));
    expect(parsed.ok && parsed.entries[0]).toEqual({
      key: {
        file: "src/a.ts",
        function: "src/a.ts::f",
        mutator: "ArithmeticOperator",
        original: "+",
        replacement: "-",
        occurrence: 1,
      },
      reason: "equivalent",
      owner: "qa",
      expires: undefined,
    });
  });

  it("refuses a null entry as no map, and counts a duplicate only beside sound entries", () => {
    expect(problemsOf(parseLedger(ledger(["  - null"])))).toEqual([
      "/survivors/0: an entry must be a map",
    ]);
    const broken = ENTRY.replace("    reason: equivalent\n", "");
    const parsed = parseLedger(ledger([broken, ENTRY, ENTRY]));
    expect(problemsOf(parsed)).toEqual(["/survivors/0/reason: reason is missing"]);
  });

  it("reads a merge key as a key the ledger does not know, and merges nothing", () => {
    const parsed = parseLedger("version: 1\nsurvivors: []\n<<: {survivors: []}\n");
    expect(problemsOf(parsed)).toEqual(["/<<: << is not a ledger key (version, survivors)"]);
  });

  it("refuses a field a prototype also answers, and still names the missing reason", () => {
    const text = [
      "version: 1",
      "survivors:",
      "  - file: src/a.ts",
      '    function: "src/a.ts::f"',
      "    mutator: M",
      '    original: "a"',
      '    replacement: "b"',
      "    occurrence: 1",
      "    owner: qa",
      "    __proto__: 1",
      "    constructor: 1",
      "    toString: 1",
    ].join("\n");
    const said = problemsOf(parseLedger(text));
    expect(said).toContain("/survivors/0/__proto__: __proto__ is not a ledger field");
    expect(said).toContain("/survivors/0/constructor: constructor is not a ledger field");
    expect(said).toContain("/survivors/0/toString: toString is not a ledger field");
    expect(said).toContain("/survivors/0/reason: reason is missing");
  });
  it("keeps an entry's expiry when it states one", () => {
    const parsed = parseLedger(ledger([ENTRY, "    expires: 2027-01-31"]));
    expect(parsed.ok && parsed.entries[0]?.expires).toBe("2027-01-31");
  });
});
