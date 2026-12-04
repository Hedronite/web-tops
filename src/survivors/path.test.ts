import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, tempDir } from "../init/test-support.ts";
import { resolveLedgerPath } from "./path.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

describe("a ledger path that spells a protected file another way", () => {
  // U+212A, the Kelvin sign, lower-cases to "k" but has no upper-case mapping to "K". A case-insensitive
  // file system opens web-tops.lock under this name, so the comparison has to fold downwards.
  it("is refused when a letter only folds to the protected one in lower case", () => {
    const located = resolveLedgerPath(tempDir(), "web-tops.loc\u212A");
    expect(located).toEqual({
      ok: false,
      message:
        'ledger "web-tops.loc\u212A" names a file the kit must not overwrite (web-tops.yaml, web-tops.lock, package.json)',
    });
  });
});

describe("a very deep ledger path that does not exist yet", () => {
  // The nearest existing directory is found by walking up, which must not cost a stack frame a level.
  it("is walked up to the project without running out of stack", () => {
    const dir = tempDir();
    const deep = `${"a/".repeat(20_000)}survivors.yaml`;
    expect(resolveLedgerPath(dir, deep)).toEqual({ ok: true, path: join(dir, deep) });
  });
});
