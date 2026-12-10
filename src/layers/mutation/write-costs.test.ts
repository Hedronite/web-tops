import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const dirs: string[] = [];
const argv = process.argv;
const exitCode = process.exitCode;

afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-write-costs-"));
  dirs.push(dir);
  return dir;
}

describe("the manifest script", () => {
  it("takes the directory and the source from its arguments and writes into the working directory", async () => {
    const from = scratch();
    const to = scratch();
    writeFileSync(
      join(from, "mutation.json"),
      JSON.stringify({
        config: { mutate: ["src/a.ts:1-2"] },
        files: { "src/a.ts": { mutants: [{}] } },
      }),
    );
    process.argv = ["bun", "write-costs.ts", from, "run 3"];
    vi.spyOn(process, "cwd").mockReturnValue(to);
    const said = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await import("./write-costs.ts");
    const written = said.mock.calls.map((call) => String(call[0]));
    said.mockRestore();
    expect(process.exitCode).toBe(0);
    expect(written).toEqual([".web-tops/mutation-costs.json: 1 files from 1 reports\n"]);
    expect(JSON.parse(readFileSync(join(to, ".web-tops/mutation-costs.json"), "utf8"))).toEqual({
      source: "run 3",
      mutantsPerLine: { "src/a.ts": 0.5 },
    });
  });
});
