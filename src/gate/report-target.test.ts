import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gateCommand } from "./command.ts";
import { cfg, memoryIo, tempProject, type TempProject } from "./testkit.ts";

/** WEB_TOPS.md section 12: what `gate` says of `report.path` before it runs, over a linked `.web-tops`. */

const projects: TempProject[] = [];

afterEach(() => {
  for (const project of projects.splice(0)) project.cleanup();
});

function project(): string {
  const made = tempProject();
  projects.push(made);
  return made.dir;
}

/** A project whose `.web-tops` is a link to a folder outside it. */
function linked(): string {
  const dir = project();
  symlinkSync(project(), join(dir, ".web-tops"), "dir");
  return dir;
}

async function dryRun(dir: string, reportPath: string): Promise<{ code: number; err: string }> {
  const io = memoryIo();
  const code = await gateCommand(["--dry-run"], io, {
    cwd: dir,
    env: {},
    // Git is asked only whether it tracks the report path, and answers that it does not.
    exec: () => Promise.resolve({ code: 1, stdout: "", stderr: "" }),
    versions: {},
    loadConfig: () => Promise.resolve({ ok: true, config: cfg({ reportPath }) }),
    layers: () => [],
    now: () => 0,
  });
  return { code, err: io.stderr() };
}

describe("gate and a report.path over a linked .web-tops", () => {
  it("leaves a report under the link to the refusal of the link", async () => {
    expect((await dryRun(linked(), ".web-tops/report.json")).code).toBe(0);
  });

  it.each([
    ["one that is not under it", "../report.json"],
    ["one only named like it", ".web-tops-beside/../../report.json"],
  ])("still judges %s", async (_name, path) => {
    const done = await dryRun(linked(), path);
    expect(done.code).toBe(2);
    expect(done.err).toContain("must name a file inside the config directory");
  });

  it("judges a report under a .web-tops that is no link", async () => {
    const dir = project();
    symlinkSync(project(), join(dir, "away"), "dir");
    const done = await dryRun(dir, "away/report.json");
    expect(done.code).toBe(2);
    expect(done.err).toContain("leads out of the project through a symbolic link");
  });
});
