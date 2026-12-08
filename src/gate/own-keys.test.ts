import { describe, expect, it } from "vitest";
import { realExec } from "./exec.ts";
describe("a clean environment for a spawned tool", () => {
  it("keeps a name that is also a prototype member, without changing the prototype", async () => {
    const env = Object.fromEntries([
      ["__proto__", "p"],
      ["constructor", "c"],
      ["toString", "t"],
    ]);
    const result = await realExec(
      process.execPath,
      [
        "-e",
        "process.stdout.write(JSON.stringify([process.env.__proto__, process.env.constructor, process.env.toString]))",
      ],
      { env },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toBe('["p","c","t"]');
  });
});
