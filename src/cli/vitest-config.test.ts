import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../../vitest.config.ts";

/** R74: the kit's own tests run real git, bun and ESLint processes, and the macOS runner is slower than Vitest's 5 s default. */

describe("R74: the kit's own Vitest config gives its real-tool tests room", () => {
  it("sets the test timeout to 30 s", () => {
    expect(config.test?.testTimeout).toBe(30_000);
  });
});

describe("how many test files run at once", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** The config as it is read with KIT_MAX_WORKERS set so, or not set at all. */
  const configWith = async (value: string | undefined): Promise<typeof config> => {
    vi.stubEnv("KIT_MAX_WORKERS", value);
    vi.resetModules();
    return (await import("../../vitest.config.ts")).default;
  };

  it("is the number CI sets", async () => {
    expect((await configWith("3")).test?.maxWorkers).toBe(3);
  });

  // CI leaves the variable empty on the runners it does not measure.
  it.each([[undefined], [""], ["0"]])(
    "is left to Vitest when the variable is %j",
    async (value) => {
      expect(Object.keys((await configWith(value)).test ?? {})).not.toContain("maxWorkers");
    },
  );
});
