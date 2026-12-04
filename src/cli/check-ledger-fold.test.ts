import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { runCheckCli } from "./check.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const EXAMPLE = readFileSync(
  fileURLToPath(new URL("../../fixtures/config/examples/ts-library.yaml", import.meta.url)),
  "utf8",
);

describe("webtops check with a ledger that folds to the config", () => {
  it.each([
    ["the acks ledger", "laws:\n  ack_ledger: web-top\u017F.yaml\n"],
    ["the acks ledger, by case", "laws:\n  ack_ledger: WEB-TOPS.LOCK\n"],
  ])("exits 2 and leaves the config as it was: %s", async (_ledger, block) => {
    const dir = tempDir();
    const config = EXAMPLE.replace(/^laws:\n(?: {2}.*\n)*/mu, "") + block;
    put(dir, "web-tops.yaml", config);
    let err = "";
    const code = await runCheckCli([], {
      out: () => undefined,
      err: (text) => {
        err += text;
      },
      cwd: dir,
      env: {},
    });
    expect(code, err).toBe(2);
    expect(err).toContain("names a file the kit must not overwrite");
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(config);
  });
});
