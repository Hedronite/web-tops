import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempProject, type TempProject } from "../gate/testkit.ts";
import { resolveReportPath } from "./write.ts";

const projects: TempProject[] = [];

afterEach(() => {
  for (const project of projects.splice(0)) {
    project.cleanup();
  }
});

describe("G2e report.path: paths that do not name a file inside (G8)", () => {
  it.each(["", ".", "..", "a/../.."])("refuses %s, which does not name a file inside", (name) => {
    const project = tempProject();
    projects.push(project);
    const result = resolveReportPath(project.dir, name);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain(
      "must name a file inside the config directory",
    );
  });

  it("names every protected file in one refusal, so a reader knows what it refused", () => {
    const project = tempProject();
    projects.push(project);
    const result = resolveReportPath(project.dir, "package.json");
    expect(result.ok ? "" : result.message).toContain("web-tops.yaml, web-tops.lock, package.json");
  });
});
