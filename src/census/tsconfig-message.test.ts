import { rmSync } from "node:fs";
import ts from "typescript";
import { afterAll, describe, expect, it, vi } from "vitest";
import { loadTypeScript } from "../complexity/index.ts";
import type * as Complexity from "../complexity/index.ts";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { tsconfigHits } from "./tsconfig.ts";

vi.mock("../complexity/index.ts", async (importOriginal) => {
  const real = await importOriginal<typeof Complexity>();
  return { ...real, loadTypeScript: vi.fn() };
});

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

describe("a tsconfig.json error that is a chain of messages", () => {
  // Which errors TypeScript chains is its own choice. The parts are read as words of one message.
  it("reads as its parts flattened with a space between them", () => {
    const code = { category: ts.DiagnosticCategory.Error, code: 1 };
    const error: ts.Diagnostic = {
      ...code,
      file: undefined,
      start: undefined,
      length: undefined,
      messageText: { ...code, messageText: "outer", next: [{ ...code, messageText: "inner" }] },
    };
    vi.mocked(loadTypeScript).mockReturnValue({ ...ts, readConfigFile: () => ({ error }) });
    const dir = tempDir();
    put(dir, "tsconfig.json", "{}");
    const read = tsconfigHits(dir, new Set());
    expect(!read.ok && read.message).toBe(ts.flattenDiagnosticMessageText(error.messageText, " "));
  });
});
