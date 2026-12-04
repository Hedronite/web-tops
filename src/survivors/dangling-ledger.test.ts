import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { madeDirs, put, tempDir } from "../init/test-support.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

// The writer renames a finished file over the ledger's path, so a link there is replaced, never written through.
// A process of its own runs the writer, as the command does.
describe("a ledger path that is a link to a file not there", () => {
  it(
    "is replaced by the ledger, and the link's target is left absent",
    () => {
      const dir = tempDir();
      put(dir, "state/keep.txt", "x\n");
      const target = join(dir, "state", "target.yaml");
      const ledger = join(dir, "ledger.yaml");
      symlinkSync(target, ledger);
      expect(readlinkSync(ledger)).toBe(target);
      const store = pathToFileURL(resolve(import.meta.dirname, "store.ts")).href;
      const key = {
        file: "a.ts",
        function: "a.ts::f",
        mutator: "M",
        original: "a",
        replacement: "b",
        occurrence: 1,
      };
      const script = `const { recordEntry } = await import(${JSON.stringify(store)});
        const made = recordEntry(${JSON.stringify(dir)}, "ledger.yaml", ${JSON.stringify({ key, reason: "r", owner: "o" })});
        process.exit(made.ok ? 0 : 1);`;
      const run = spawnSync("bun", ["-e", script], { encoding: "utf8" });
      expect(run.status, run.stderr).toBe(0);
      expect(lstatSync(ledger).isSymbolicLink()).toBe(false);
      expect(readFileSync(ledger, "utf8")).toContain("reason: r");
      expect(existsSync(target)).toBe(false);
    },
    REAL_TOOL_TIMEOUT,
  );
});
