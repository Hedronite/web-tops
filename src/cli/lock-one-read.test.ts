import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { runLockCli } from "./lock.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

afterEach(() => {
  vi.mocked(spawnSync).mockReset();
});
afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

/** What the spawn gives back: the fields hostVersion reads, as the host would set them. */
function spawned(status: number, stdout: string): ReturnType<typeof spawnSync> {
  return { pid: 1, output: [null, stdout, ""], stdout, stderr: "", status, signal: null };
}

describe("webtops lock --verify reads Node's version once", () => {
  // A second read could disagree with the one the lock was judged on, and report a version nobody checked.
  it("and reports the version it judged, even if Node would not answer again", async () => {
    const dir = tempDir();
    put(dir, "web-tops.lock", `node: ">=22"\nwebtops: ${pkg.version}\n`);
    vi.mocked(spawnSync)
      .mockReturnValueOnce(spawned(0, "v24.22.3\n"))
      .mockReturnValue(spawned(1, ""));
    let out = "";
    const code = await runLockCli(["--verify"], {
      out: (text) => {
        out += text;
      },
      err: () => undefined,
      cwd: dir,
      env: {},
    });
    expect(code).toBe(0);
    expect(out).toContain("and Node 24.22.3 is in its range");
    expect(spawnSync).toHaveBeenCalledTimes(1);
  });
});

describe("a lock with no node range", () => {
  it("is refused without asking Node for a version", async () => {
    const dir = tempDir();
    put(dir, "web-tops.lock", `webtops: ${pkg.version}\n`);
    let err = "";
    const code = await runLockCli(["--verify"], {
      out: () => undefined,
      err: (text) => {
        err += text;
      },
      cwd: dir,
      env: {},
    });
    expect(code).toBe(2);
    expect(err).toContain("no node");
    expect(spawnSync).toHaveBeenCalledTimes(0);
  });
});
