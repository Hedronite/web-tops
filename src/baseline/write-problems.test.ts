import { rmSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { writeBaseline } from "./write.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

describe("webtops baseline and a report that is not one", () => {
  it("names every problem of it, each in words, one after another", async () => {
    const dir = tempDir();
    put(dir, "bad.json", "{}\n");
    const done = await writeBaseline({ cwd: dir, reportPath: "bad.json", baselinePath: "b.json" });
    expect(done.ok ? "" : done.reason).toMatch(/^bad\.json is not a valid report: [^;]+; [^;]+/u);
  });
});
