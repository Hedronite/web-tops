import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { madeDirs, put, tempDir } from "../init/test-support.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const main = resolve(import.meta.dirname, "main.ts");
const EXAMPLE = readFileSync(
  fileURLToPath(new URL("../../fixtures/config/examples/ts-library.yaml", import.meta.url)),
  "utf8",
);

// The command as a user runs it, in a process of its own: a ledger that folds to a file the project keeps is a
// config error, and the config is left as it was.
describe("webtops check with a ledger that folds to a protected file", () => {
  it.each([
    ["by the long s", "web-top\u017F.yaml"],
    ["by case", "WEB-TOPS.LOCK"],
  ])(
    "exits 2 and leaves the config as it was: %s",
    (_plant, ledger) => {
      const dir = tempDir();
      const config = `${EXAMPLE.replace(/^laws:\n(?: {2}.*\n)*/mu, "")}laws:\n  ack_ledger: ${ledger}\n`;
      put(dir, "web-tops.yaml", config);
      const run = spawnSync("bun", [main, "check"], { cwd: dir, encoding: "utf8" });
      expect(run.status, run.stderr).toBe(2);
      expect(run.stderr).toContain("names a file the kit must not overwrite");
      expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(config);
    },
    REAL_TOOL_TIMEOUT,
  );
});
