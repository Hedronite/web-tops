import { rmSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import type * as Yaml from "yaml";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { candidateTools } from "./candidates.ts";
import { parseLock } from "./format.ts";

// A catch cannot know that what it caught is an Error, and says something readable either way.
vi.mock("yaml", async (importOriginal) => {
  const real = await importOriginal<typeof Yaml>();
  return { ...real, parse: vi.fn(real.parse) };
});

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const raise = (value: unknown): never => {
  throw value;
};

describe("a lock reader whose parser throws something that is not an Error", () => {
  it("says package.json is unreadable", () => {
    const dir = tempDir();
    put(dir, "package.json", "{}");
    const spy = vi.spyOn(JSON, "parse").mockImplementationOnce(() => raise("boom"));
    const read = candidateTools(dir);
    spy.mockRestore();
    expect(!read.ok && read.error).toBe("package.json is not readable: unreadable");
  });

  it("says the lock is unreadable YAML", () => {
    vi.mocked(parse).mockImplementationOnce(() => raise("boom"));
    const read = parseLock("a: 1\n");
    expect(!read.ok && read.error).toBe("web-tops.lock is not valid YAML: unreadable");
  });
});
