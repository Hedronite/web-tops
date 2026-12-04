import { spawn } from "node:child_process";
import type * as ChildProcess from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { get, keys } from "../config/test-support.ts";
import { realExec } from "./exec.ts";

vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof ChildProcess>();
  return { ...real, spawn: vi.fn(real.spawn) };
});

describe("the environment a tool is started in", () => {
  // What a runtime does with a variable set to undefined is its own business, so none is handed to it.
  it("holds no variable that has no value", async () => {
    await realExec(process.execPath, ["-e", ""], { env: { GONE: undefined, KEPT: "1" } });
    const options: unknown = vi.mocked(spawn).mock.calls[0]?.at(2);
    expect(keys(get(options, "env"))).toEqual(["KEPT"]);
  });
});
