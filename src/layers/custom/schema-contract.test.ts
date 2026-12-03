import { describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import { customLayer } from "./index.ts";
import type { LayerContext } from "../../gate/types.ts";

describe("G9 custom layer config contract at the layer", () => {
  it("is not-run when the command succeeds but the report is absent on disk", async () => {
    const mapped = customLayer({
      id: "budgets",
      tier: 1,
      command: "echo",
      report: ".web-tops/out/budgets/report.json",
    });
    const ctx: LayerContext = {
      cwd: ".",
      config: cfg(),
      base: "origin/main",
      enforce: "hard",
      env: {},
      exec: () => Promise.resolve({ code: 0, stdout: "", stderr: "" }),
      outDir: ".",
      artifacts: new Map(),
    };
    const result = await mapped.run(ctx);
    expect(result.verdict).toBe("not-run");
    expect(result.reason).toContain("budgets");
  });
});
