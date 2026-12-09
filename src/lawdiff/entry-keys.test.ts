import { PROTOCOL } from "../config/protocol.ts";
import { describe, expect, it } from "vitest";
import type { WebTopsConfig } from "../config/types.ts";
import { entryKeysFor } from "./budgets.ts";

describe("the entry keys a size limit is judged on", () => {
  // "." stands in for a package that names no entry of its own: a default ceiling must not add it beside named ones.
  it("are the named entries alone when a library names one and also sets default_bytes", () => {
    const config: WebTopsConfig = {
      protocol: PROTOCOL,
      version: "0.0.0",
      package: "pkg",
      class: "ts-library",
      enforce: "hard",
      baseline: ".web-tops/baseline.json",
      report: { path: ".web-tops/report.json" },
      layers: { size_limit: { default_bytes: 1000, entries: { "./a": 10 } } },
    };
    expect(entryKeysFor(config)).toEqual(["./a"]);
  });
});
