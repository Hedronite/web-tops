import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pathspecs, reportTarget } from "./command.ts";
import { tempProject, type TempProject } from "./testkit.ts";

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

/** A project whose `.web-tops` is a link to a folder outside it, with another such link beside it. */
function linked(): string {
  const dir = project();
  symlinkSync(project(), join(dir, ".web-tops"), "dir");
  symlinkSync(project(), join(dir, "away"), "dir");
  return dir;
}

const LEAVES = "leads out of the project through a symbolic link";
const OUTSIDE = "must name a file inside the config directory";

const said = (dir: string, path: string): string => {
  const target = reportTarget(dir, path);
  return target.ok ? `writes ${target.path}` : target.message;
};

describe("gate and a report.path over a linked .web-tops", () => {
  it("leaves a report under the link to the refusal of the link", () => {
    const dir = linked();
    expect(said(dir, ".web-tops/report.json")).toBe(
      `writes ${join(dir, ".web-tops", "report.json")}`,
    );
  });

  it.each([
    ["one that is not under it", "../report.json", OUTSIDE],
    ["one only named like it", ".web-tops-beside/../../report.json", OUTSIDE],
    ["one that leaves by another link", "away/report.json", LEAVES],
  ])("still judges %s", (_name, path, words) => {
    expect(said(linked(), path)).toContain(words);
  });

  it("judges a report under a .web-tops that is no link", () => {
    const dir = project();
    mkdirSync(join(dir, ".web-tops"));
    symlinkSync(join(project(), "report.json"), join(dir, ".web-tops", "report.json"));
    expect(said(dir, ".web-tops/report.json")).toContain(LEAVES);
  });
});

describe("the pathspecs git is asked for", () => {
  it("asks for the direct path only when the real path leaves the project", () => {
    const dir = realpathSync(linked());
    const target = join(dir, "away", "report.json");
    writeFileSync(target, "{}");
    expect(pathspecs(dir, target)).toEqual(["away/report.json"]);
  });
});
