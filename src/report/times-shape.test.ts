import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { validateReport } from "../config/report.ts";
import { isRecord } from "../layers/mutation/join.ts";

/** WEB_TOPS.md section 6.6: Stryker's time and the budget on the mutation layer's entry, and nowhere else. */

const shape = resolve(import.meta.dirname, "../../fixtures/report/shape");

const fixture = (name: string): unknown => JSON.parse(readFileSync(join(shape, name), "utf8"));

/** The survivor fixture with one layer's entry given these fields instead of its times. */
function withLayer(id: string, fields: Readonly<Record<string, unknown>>): unknown {
  const report: unknown = fixture("survivor.json");
  const layers: unknown = Reflect.get(Object(report), "layers");
  const list: unknown[] = Array.isArray(layers) ? layers : [];
  const changed = list.map((layer) => {
    const entry: Record<string, unknown> = isRecord(layer) ? { ...layer } : {};
    delete entry["stryker_ms"];
    delete entry["budget_ms"];
    return entry["id"] === id ? { ...entry, ...fields } : entry;
  });
  return { ...Object(report), layers: changed };
}

const valid = (report: unknown): boolean => validateReport(report).ok;

const ONE = { shard: 1, stryker_ms: 2, budget_ms: 3 };

describe("report 2.5.0 times", () => {
  it("is on the fixtures", () => {
    expect(valid(fixture("survivor.json"))).toBe(true);
    expect(valid(fixture("with-metrics.json"))).toBe(true);
    expect(JSON.stringify(fixture("survivor.json"))).toContain('"stryker_ms":412000');
    expect(JSON.stringify(fixture("with-metrics.json"))).toContain('"shard_times"');
  });

  it.each([
    ["a run's time and budget", { stryker_ms: 0, budget_ms: 0 }],
    ["each shard's", { shard_times: [ONE, { shard: 2, vacuous: true }] }],
    ["no shard that ran", { shard_times: [] }],
  ])("takes %s on the mutation layer", (_name, fields) => {
    expect(valid(withLayer("mutation", fields))).toBe(true);
    expect(valid(withLayer("tests", fields))).toBe(false);
  });

  it.each([
    ["a time with no budget", { stryker_ms: 1 }],
    ["a budget with no time", { budget_ms: 1 }],
    ["a negative time", { stryker_ms: -1, budget_ms: 1 }],
    ["a part of a millisecond", { stryker_ms: 1.5, budget_ms: 2 }],
    ["a shard with no number", { shard_times: [{ stryker_ms: 2, budget_ms: 3 }] }],
    ["shard 0", { shard_times: [{ ...ONE, shard: 0 }] }],
    ["another field", { shard_times: [{ ...ONE, wall: 1 }] }],
    ["a shard with neither a time nor vacuous", { shard_times: [{ shard: 1 }] }],
    ["vacuous said to be false", { shard_times: [{ shard: 1, vacuous: false }] }],
    ["a time on a vacuous row", { shard_times: [{ ...ONE, vacuous: true }] }],
  ])("refuses %s", (_name, fields) => {
    expect(valid(withLayer("mutation", fields))).toBe(false);
  });
});
