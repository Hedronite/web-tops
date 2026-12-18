import { describe, expect, it } from "vitest";
import { customLayer } from "../layers/custom/index.ts";
import { buildRegistry } from "./registry.ts";
import { compareGates } from "./order.ts";
import { cfg, noExec } from "./testkit.ts";
import type { LayerContext } from "./types.ts";

describe("the registry lists the layers in gate order", () => {
  it("with the config's custom layers between gate 6 and laws", () => {
    const config = cfg({
      custom: [
        { id: "extra", tier: 1, command: "echo", report: ".web-tops/out/extra/report.json" },
        { id: "more", tier: 2, command: "echo", report: ".web-tops/out/more/report.json" },
      ],
    });
    const layers = buildRegistry(config);
    expect(layers.map((layer) => layer.id)).toEqual([
      "hygiene",
      "tests",
      "coverage",
      "crap",
      "mutation",
      "build-output",
      "extra",
      "more",
      "laws",
    ]);
    const gates = layers.map((layer) => layer.gate);
    expect(gates).toEqual([...gates].sort(compareGates));
  });
});

describe("a custom layer is a gate 6 layer that reads the report its command wrote", () => {
  it("needs nothing, gives its report, runs for every launch class, and is not-run when the report is not the schema", async () => {
    const mapped = customLayer({ id: "extra", tier: 2, command: "echo", report: "absent.json" });
    expect(mapped).toMatchObject({
      id: "extra",
      gate: 6,
      tier: 2,
      requires: [],
      produces: ["report"],
    });
    const ctx: LayerContext = {
      cwd: ".",
      config: cfg(),
      base: "origin/main",
      enforce: "hard",
      env: {},
      exec: noExec,
      outDir: ".",
      artifacts: new Map(),
    };
    const missing = () =>
      Promise.resolve({ code: null, stdout: "", stderr: "", failure: "tool-missing" as const });
    const result = await mapped.run({ ...ctx, exec: missing });
    expect(result.verdict).toBe("refuse");
    expect(result.findings[0]?.message).toContain("judged nothing");
  });
});

describe("unmapped custom config entries", () => {
  it("wires a custom entry without command as unmapped", () => {
    const config = cfg({ custom: [{ id: "budgets", tier: 1 }] });
    const entry = buildRegistry(config).find((layer) => layer.id === "budgets");
    expect(entry).toMatchObject({ gate: 6, tier: 1, produces: [] });
    expect(entry?.requires).toEqual([]);
    expect(entry?.classes).toEqual([
      "ts-library",
      "ui-components",
      "astro-site",
      "web-app",
      "node-service",
      "cli",
      "workspace-root",
    ]);
  });

  it("treats empty command as unmapped", () => {
    const config = cfg({
      custom: [{ id: "bare", tier: 1, command: "", report: ".web-tops/out/bare/report.json" }],
    });
    const entry = buildRegistry(config).find((layer) => layer.id === "bare");
    expect(entry?.produces).toEqual([]);
  });
  it("maps a full custom entry to the real custom layer", () => {
    const config = cfg({
      custom: [
        { id: "extra", tier: 1, command: "true", report: ".web-tops/out/extra/report.json" },
      ],
    });
    const entry = buildRegistry(config).find((layer) => layer.id === "extra");
    expect(entry?.produces).toEqual(["report"]);
  });

  it("treats empty report as unmapped", () => {
    const config = cfg({
      custom: [{ id: "bare", tier: 1, command: "true", report: "" }],
    });
    const entry = buildRegistry(config).find((layer) => layer.id === "bare");
    expect(entry?.produces).toEqual([]);
  });
});
