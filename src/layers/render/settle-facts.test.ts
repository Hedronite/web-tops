import { describe, expect, it } from "vitest";
import {
  QUIET_MS,
  SETTLE_TIMEOUT_MS,
  STABLE_SAMPLES,
  agreedFacts,
  disagreement,
  nextStable,
  quiet,
  ready,
  sameLayout,
  signatureDiffs,
  singlesOf,
  statusOf,
  type RenderFact,
} from "./settle.ts";
const fact = (over: Partial<RenderFact> = {}): RenderFact => ({
  hash: 1,
  elements: 6,
  scrollWidth: 640,
  scrollHeight: 480,
  clientWidth: 640,
  clientHeight: 480,
  settled: true,
  fonts: "loaded",
  ...over,
});
describe("the settle facts", () => {
  it("compares only the four shared facts, and names each difference", () => {
    expect(sameLayout(fact(), fact())).toBe(true);
    expect(sameLayout(fact(), fact({ clientWidth: 1 }))).toBe(true);
    for (const key of ["hash", "elements", "scrollWidth", "scrollHeight"] as const) {
      expect(sameLayout(fact(), fact({ [key]: 99 })), key).toBe(false);
    }
    expect(signatureDiffs([fact(), fact()])).toEqual([]);
    expect(signatureDiffs([fact(), fact({ elements: 7 })])).toEqual(["elements 6 vs 7"]);
    expect(signatureDiffs([fact(), fact({ hash: 2, scrollHeight: 1 })])).toEqual([
      "layout 1 vs 2",
      "scrollHeight 480 vs 1",
    ]);
  });
  it("counts a held layout in a row and resets when it moves", () => {
    expect(nextStable(null, fact(), 5)).toBe(0);
    expect(nextStable(fact(), fact(), 2)).toBe(3);
    expect(nextStable(fact({ hash: 1 }), fact({ hash: 2 }), 2)).toBe(0);
  });
  it("is quiet only with nothing in flight and enough time since the last landing", () => {
    const now = Date.now();
    expect(quiet({ inFlight: 1, last: now - 10_000 }, QUIET_MS)).toBe(false);
    expect(quiet({ inFlight: 0, last: now }, QUIET_MS)).toBe(false);
    expect(quiet({ inFlight: 0, last: now - QUIET_MS - 1 }, QUIET_MS)).toBe(true);
  });
  it("is ready on loaded fonts, a quiet network and enough stable samples", () => {
    const settled = { down: true };
    expect(
      ready(
        fact(),
        STABLE_SAMPLES,
        { inFlight: 0, last: Date.now() - 100_000 },
        {
          quietMs: QUIET_MS,
          stableSamples: STABLE_SAMPLES,
        },
      ),
    ).toBe(settled.down);
    expect(
      ready(
        fact({ fonts: "loading" }),
        STABLE_SAMPLES,
        { inFlight: 0, last: 0 },
        {
          quietMs: QUIET_MS,
          stableSamples: STABLE_SAMPLES,
        },
      ),
    ).toBe(false);
    expect(
      ready(
        fact(),
        STABLE_SAMPLES - 1,
        { inFlight: 0, last: 0 },
        {
          quietMs: QUIET_MS,
          stableSamples: STABLE_SAMPLES,
        },
      ),
    ).toBe(false);
    expect(
      ready(
        fact(),
        STABLE_SAMPLES,
        { inFlight: 1, last: 0 },
        {
          quietMs: QUIET_MS,
          stableSamples: STABLE_SAMPLES,
        },
      ),
    ).toBe(false);
  });
  it("reads a missing response as status 0", () => {
    expect(statusOf(null)).toBe(0);
    expect(statusOf({ status: () => 204 })).toBe(204);
  });
  it("accepts exactly two settled renders that share their facts", () => {
    expect(agreedFacts([fact(), fact()])).toBe(true);
    expect(agreedFacts([fact()])).toBe(false);
    expect(agreedFacts([fact(), fact(), fact()])).toBe(false);
    expect(agreedFacts([fact(), fact({ settled: false })])).toBe(false);
    expect(agreedFacts([fact(), fact({ hash: 2 })])).toBe(false);
  });
  it("says which renders did not settle, and what differs when they all did", () => {
    expect(disagreement([fact(), fact({ settled: false })], SETTLE_TIMEOUT_MS)).toContain(
      `1 of 2 renders did not settle within ${String(SETTLE_TIMEOUT_MS)} ms`,
    );
    expect(disagreement([fact(), fact({ elements: 9 })], SETTLE_TIMEOUT_MS)).toBe(
      "its two renders disagree (elements 6 vs 9)",
    );
    expect(disagreement([fact(), fact()], SETTLE_TIMEOUT_MS)).toBe(
      "its two renders disagree (fonts or network differed)",
    );
  });
  it("carries per-cell facts from the first render only", () => {
    expect(singlesOf({})).toEqual({});
    expect(singlesOf({ focus: { a: 1 } })).toEqual({ focus: { a: 1 } });
    expect(singlesOf({ motion: { m: 2 }, contrast: { c: 3 } })).toEqual({
      motion: { m: 2 },
      contrast: { c: 3 },
    });
  });
});
