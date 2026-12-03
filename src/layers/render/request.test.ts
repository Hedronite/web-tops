import { describe, expect, it } from "vitest";
import { driverRequest } from "./request.ts";
import { cfg } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
const context = (config: ReturnType<typeof cfg>): LayerContext => ({
  cwd: ".",
  config,
  base: "origin/main",
  enforce: "hard",
  env: {},
  exec: () => Promise.reject(new Error("the request builds no run")),
  outDir: ".web-tops/out",
  artifacts: new Map(),
});
const request = (config: ReturnType<typeof cfg>) =>
  driverRequest(
    context(config),
    "http://127.0.0.1",
    [],
    { quietMs: 1, stableSamples: 1, sampleMs: 1, timeoutMs: 1 },
    "r.json",
  );
describe("the render request the driver reads", () => {
  it("carries no tokens and no exemptions when the config declares neither", () => {
    expect(request(cfg()).tokens).toEqual([]);
    expect(request(cfg()).exempt).toEqual([]);
  });
  it("carries the tokens a sentinel render paints, and the exemptions W-46 reads", () => {
    const declared = cfg({
      themes: {
        mechanism: "attribute",
        name: "data-theme",
        schemes: ["light"],
        tokens: ["--color-fg", "--color-bg"],
      },
    });
    expect(request(declared).tokens).toEqual(["--color-fg", "--color-bg"]);
  });
});
