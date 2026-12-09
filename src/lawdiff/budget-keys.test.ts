import { PROTOCOL } from "../config/protocol.ts";
import { describe, expect, it } from "vitest";
import type { WebTopsConfig } from "../config/types.ts";
import { budgetForPage } from "../layers/bytes/budgets.ts";
import { routeBudget } from "../layers/route-bytes/measure.ts";
import { budgetForEntry, DEFAULT_ENTRY_BYTES } from "../layers/size-limit/budgets.ts";
import { effectiveCapBytes } from "./budgets.ts";

// A budget key is a name the user writes. A plain object also answers these from its prototype, and none of them is
// a budget unless it was written.
const NAMES = ["constructor", "__proto__", "toString", "hasOwnProperty"];

const config = (rest: Partial<WebTopsConfig>): WebTopsConfig => ({
  protocol: PROTOCOL,
  version: "0.0.0",
  package: "pkg",
  class: "ts-library",
  enforce: "hard",
  baseline: ".web-tops/baseline.json",
  report: { path: ".web-tops/report.json" },
  ...rest,
});

/** A map that holds `name` as a key of its own, `__proto__` included, as the YAML reader builds it. */
const written = (name: string): Record<string, number> => Object.fromEntries([[name, 7]]);

describe.each(NAMES)("a budget key called %s", (name) => {
  it("is the default entry ceiling when no entry is written so", () => {
    const library = config({ layers: { size_limit: { default_bytes: 1000 } } });
    expect(effectiveCapBytes(`budgets.entries.${name}`, library)).toBe(1000);
    expect(budgetForEntry(name, { entries: {} })).toBe(DEFAULT_ENTRY_BYTES);
    expect(budgetForEntry(name, {})).toBe(DEFAULT_ENTRY_BYTES);
  });

  it("is the ceiling for every route or page when none is written so", () => {
    const app = config({ class: "web-app", budgets: { route_js_bytes: 500, routes: {} } });
    expect(effectiveCapBytes(`budgets.routes.${name}`, app)).toBe(500);
    expect(routeBudget(name, { routeJsBytes: 500, routes: {} })).toBe(500);
    const site = config({ class: "astro-site", budgets: { page_js_bytes: 700, pages: {} } });
    expect(effectiveCapBytes(`budgets.pages.${name}`, site)).toBe(700);
    expect(budgetForPage(name, "astro-site", true, { pageJsBytes: 700, pages: {} })).toBe(700);
  });

  it("names no cap of its own", () => {
    expect(effectiveCapBytes(name, config({}))).toBeUndefined();
  });

  it("is its own ceiling once written", () => {
    expect(budgetForEntry(name, { entries: written(name) })).toBe(7);
    expect(routeBudget(name, { routes: written(name) })).toBe(7);
    expect(budgetForPage(name, "astro-site", true, { pages: written(name) })).toBe(7);
  });
});
