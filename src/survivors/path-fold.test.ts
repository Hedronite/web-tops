import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { resolveLedgerPath } from "./path.ts";
import { recordEntry } from "./store.ts";
import { CLAMP_KEY, entry } from "./test-support.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

// A ledger is written over whatever it names, so a name that is, or would fold to, a file the project or the kit
// keeps is refused, on every host alike. Nothing here asks which file system it runs on.

const CONFIG = "# the project's own config\n";

function project(): string {
  const dir = tempDir();
  put(dir, "web-tops.yaml", CONFIG);
  put(dir, "package.json", "{}\n");
  return dir;
}

/** Why the path is refused, after also asking the writer, and that the config and manifest are as they were. */
function refusal(dir: string, path: string): string {
  const located = resolveLedgerPath(dir, path);
  expect(recordEntry(dir, path, entry(CLAMP_KEY)).ok).toBe(false);
  expect(readFileSync(join(dir, "package.json"), "utf8")).toBe("{}\n");
  return located.ok ? "" : located.message;
}

const PROTECTED_REASON = "names a file the kit must not overwrite";

describe("a ledger name that folds to a protected file", () => {
  it.each([
    ["the long s", "web-top\u017F.yaml"],
    ["the Kelvin sign", "web-tops.loc\u212A"],
    ["the Kelvin sign, decomposed", "web-tops.loc\u212A".normalize("NFD")],
    ["the Kelvin sign, composed", "web-tops.loc\u212A".normalize("NFC")],
    ["another case", "WEB-TOPS.YAML"],
    ["another case of the manifest", "Package.JSON"],
    ["another case of the extension", "web-tops.Yaml"],
    ["a detour", ".web-tops/../web-top\u017F.yaml"],
  ])("is refused: %s", (_plant, path) => {
    const dir = project();
    expect(refusal(dir, path)).toContain(PROTECTED_REASON);
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
  });

  it("is refused where the file system would keep it apart from the config", () => {
    const dir = project();
    const variant = join(dir, "web-tops.YAML");
    // On a case-sensitive file system this makes a second file; elsewhere the name already opens the config.
    if (!existsSync(variant)) writeFileSync(variant, "another file\n");
    expect(refusal(dir, "web-tops.YAML")).toContain(PROTECTED_REASON);
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
  });

  it("is refused when an absolute path spells the project's accented folder the other way", () => {
    const dir = join(project(), "caf\u00E9");
    put(dir, "web-tops.yaml", CONFIG);
    put(dir, "package.json", "{}\n");
    const other = join(dir.normalize("NFD"), "web-tops.yaml");
    expect(resolveLedgerPath(dir, other).ok).toBe(false);
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
  });
});

describe("a ledger reached through a symbolic link to a protected file", () => {
  it("is refused when the ledger is the link", () => {
    const dir = project();
    symlinkSync(join(dir, "web-tops.yaml"), join(dir, "ledger.yaml"));
    expect(refusal(dir, "ledger.yaml")).toContain(PROTECTED_REASON);
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
  });

  // The file need not exist yet: web-tops.lock is written later, and a ledger there would take its place.
  it.each(["link/web-tops.yaml", "link/web-tops.lock", "link/web-top\u017F.yaml"])(
    "is refused when a folder on the way leads back to the project: %s",
    (path) => {
      const dir = project();
      symlinkSync(dir, join(dir, "link"), "dir");
      expect(refusal(dir, path)).toContain(PROTECTED_REASON);
      expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
    },
  );

  it("is refused by the config's own name, and by its target's, when the config is a link", () => {
    const dir = tempDir();
    put(dir, "package.json", "{}\n");
    put(dir, "shared/config.yaml", CONFIG);
    symlinkSync(join(dir, "shared", "config.yaml"), join(dir, "web-tops.yaml"));
    expect(refusal(dir, "shared/config.yaml")).toContain(PROTECTED_REASON);
    expect(refusal(dir, "WEB-TOPS.YAML")).toContain(PROTECTED_REASON);
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
  });
});

describe("a ledger path that only looks like a protected one", () => {
  it.each([
    ".web-tops/survivors.yaml",
    "state/web-tops.yaml",
    "web-tops.yaml.bak",
    "web-tops-yaml",
    "web-tops.yamls",
    "caf\u00E9/survivors.yaml",
  ])("is written: %s", (path) => {
    const dir = project();
    expect(recordEntry(dir, path, entry(CLAMP_KEY)).ok).toBe(true);
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
  });

  it("is written through a folder link that leads elsewhere inside the project", () => {
    const dir = project();
    mkdirSync(join(dir, "state"));
    symlinkSync(join(dir, "state"), join(dir, "link"), "dir");
    expect(recordEntry(dir, "link/web-tops.yaml", entry(CLAMP_KEY)).ok).toBe(true);
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
  });
});
