import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { cleanRepos, FAKE_BASE, fakeGit, plainDir } from "./test-support.ts";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A test worker cannot change its working directory, so a process of its own makes a repository, puts directories of
// the same names beside itself, and cleans up.
const SCRIPT = `
import { existsSync, mkdirSync } from "node:fs";
import { basename } from "node:path";
const { cleanRepos, plainDir } = await import(process.argv[1]);
const repo = plainDir({ "a.txt": "x" });
const bystanders = [basename(repo), "Stryker was here"];
for (const name of bystanders) mkdirSync(name);
cleanRepos();
console.log(JSON.stringify([existsSync(repo), ...bystanders.map((name) => existsSync(name))]));
`;

describe("cleanRepos", () => {
  // Deleting a directory by a name read against the working directory would reach into whatever the run stands in.
  it(
    "removes the repository it made and nothing of the same name in the working directory",
    () => {
      const cwd = mkdtempSync(join(tmpdir(), "wt-clean-cwd-"));
      made.push(cwd);
      const helper = pathToFileURL(resolve(import.meta.dirname, "test-support.ts")).href;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", SCRIPT, helper], {
        cwd,
        encoding: "utf8",
      });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout.trim()).toBe("[false,true,true]");
    },
    REAL_TOOL_TIMEOUT,
  );
});

describe("cleanRepos after it has cleaned", () => {
  // It may delete what it made and still owns: not fail on one that is gone, nor take a later directory of that path.
  it("has no claim on a path it removed, and none to complain about one already gone", () => {
    const repo = plainDir({ "a.txt": "x" });
    made.push(repo);
    rmSync(repo, { recursive: true });
    expect(() => {
      cleanRepos();
    }).not.toThrow();
    mkdirSync(repo);
    cleanRepos();
    expect(existsSync(repo)).toBe(true);
  });
});

describe("fakeGit show with no path", () => {
  it("looks up the empty path, and so finds a file the table holds under it", async () => {
    const git = fakeGit("", { "": "held" });
    expect((await git("git", ["show"], { cwd: "/x" })).stdout).toBe("held");
    expect((await git("git", ["show", `${FAKE_BASE}:`], { cwd: "/x" })).stdout).toBe("held");
  });
});
