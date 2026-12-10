import { readFileSync } from "node:fs";
import type * as Fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseDocument } from "yaml";
import type * as Yaml from "yaml";
import { loadConfig, parseYaml } from "./validate.ts";

// A catch cannot know that what it caught is an Error, and says something readable either way.
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof Fs>();
  return { ...real, readFileSync: vi.fn(real.readFileSync) };
});
vi.mock("yaml", async (importOriginal) => {
  const real = await importOriginal<typeof Yaml>();
  return { ...real, parseDocument: vi.fn(real.parseDocument) };
});

const raise = (value: unknown): never => {
  throw value;
};

describe("a config reader whose library throws something that is not an Error", () => {
  it("names an unreadable file with an unknown error", () => {
    vi.mocked(readFileSync).mockImplementationOnce(() => raise("boom"));
    const loaded = loadConfig("web-tops.yaml");
    expect(!loaded.ok && loaded.problems[0]?.message).toBe(
      "cannot read web-tops.yaml: unknown error",
    );
  });

  it("says the YAML document could not be read", () => {
    const document = parseDocument("a: 1\n");
    vi.spyOn(document, "toJS").mockImplementation(() => raise("boom"));
    vi.mocked(parseDocument).mockReturnValueOnce(document);
    const parsed = parseYaml("a: 1\n");
    expect(!parsed.ok && parsed.problems[0]?.message).toBe("cannot read the YAML document");
  });
});
