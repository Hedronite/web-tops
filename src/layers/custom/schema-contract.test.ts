import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../../config/validate.ts";
import { cfg } from "../../gate/testkit.ts";
import { customLayer } from "./index.ts";
import type { LayerContext } from "../../gate/types.ts";

const KIT = resolve(import.meta.dirname, "../../..");

describe("G9 custom layer config contract at the layer", () => {
  it("fails schema validation when a custom layer omits report", () => {
    const yaml = readFileSync(
      resolve(KIT, "fixtures/config/invalid/custom-missing-report.yaml"),
      "utf8",
    );
    const parsed = parseConfig(yaml);
    expect(parsed.ok).toBe(false);
    const problem = parsed.ok
      ? undefined
      : parsed.problems.find((entry) => entry.pointer.startsWith("/layers/custom/0"));
    expect(problem).toBeDefined();
    expect(problem?.message.toLowerCase()).toContain("report");
  });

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
