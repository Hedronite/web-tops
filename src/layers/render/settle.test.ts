import { describe, expect, it } from "vitest";
import {
  QUIET_MS,
  RENDER_TIMEOUT_MS,
  SAMPLE_MS,
  SETTLE_TIMEOUT_MS,
  STABLE_SAMPLES,
  settleSettings,
} from "./settle.ts";
describe("G1 the settle rule is pinned", () => {
  it("is the rule WEB_TOPS.md section 7 states: fonts loaded, network quiet and layout stable", () => {
    expect(settleSettings()).toEqual({
      quietMs: 500,
      stableSamples: 2,
      sampleMs: 100,
      timeoutMs: 15_000,
    });
    expect(QUIET_MS).toBe(500);
    expect(STABLE_SAMPLES).toBe(2);
    expect(SAMPLE_MS).toBe(100);
    expect(SETTLE_TIMEOUT_MS).toBe(15_000);
  });
  it("gives the whole driver a limit well under the mutation budget, so one hung page cannot stop the gate", () => {
    expect(RENDER_TIMEOUT_MS).toBe(600_000);
    expect(RENDER_TIMEOUT_MS).toBeGreaterThan(SETTLE_TIMEOUT_MS);
  });
});
