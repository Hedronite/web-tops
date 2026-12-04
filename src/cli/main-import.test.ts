import { describe, expect, it, vi } from "vitest";

describe("importing the entry module", () => {
  // Only a process started on main.ts runs a command. An import, a test's included, must leave the host alone.
  it("runs no command: nothing is written and the exit code is left as it was", async () => {
    const before = process.exitCode;
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await import("./main.ts");
      expect(process.exitCode).toBe(before);
      expect(out).not.toHaveBeenCalled();
      expect(err).not.toHaveBeenCalled();
    } finally {
      process.exitCode = before;
      out.mockRestore();
      err.mockRestore();
    }
  });
});
