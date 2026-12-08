import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { writeBaseline } from "../baseline/write.ts";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { resolveReportPath } from "../report/write.ts";
import { resolveLedgerPath } from "../survivors/path.ts";
import { writeTargetProblem } from "./write-target.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const CONFIG = "# the project's own config\n";
const REASON =
  "names a file the kit must not overwrite (web-tops.yaml, web-tops.lock, package.json)";

/** A project with a config and a manifest, and no lock yet. */
function project(): string {
  const dir = tempDir();
  put(dir, "web-tops.yaml", CONFIG);
  put(dir, "package.json", "{}\n");
  return dir;
}

/** Every place a user or config names that the kit writes to, and how it says no; "" when it would write. */
const TARGETS: readonly (readonly [string, (dir: string, path: string) => Promise<string>])[] = [
  [
    "the survivor ledger",
    (dir, path) => {
      const found = resolveLedgerPath(dir, path);
      return Promise.resolve(found.ok ? "" : found.message);
    },
  ],
  [
    "report.path",
    (dir, path) => {
      const found = resolveReportPath(dir, path);
      return Promise.resolve(found.ok ? "" : found.message);
    },
  ],
  [
    "the baseline",
    async (dir, path) => {
      const written = await writeBaseline({
        cwd: dir,
        reportPath: "none.json",
        baselinePath: path,
      });
      return written.ok ? "" : written.reason;
    },
  ],
];

type Plant = readonly [string, string, (dir: string) => void];

const asIs = (): void => undefined;
const folderBack = (dir: string): void => {
  symlinkSync(dir, join(dir, "link"), "dir");
};
const fileLink =
  (to: string) =>
  (dir: string): void => {
    symlinkSync(join(dir, to), join(dir, "out.json"));
  };

const PLANTS: readonly Plant[] = [
  ["the long s", "web-top\u017F.yaml", asIs],
  ["the long s, lock not written yet", "web-top\u017F.lock", asIs],
  ["the Kelvin sign", "web-tops.loc\u212A", asIs],
  ["the Kelvin sign, decomposed", "web-tops.loc\u212A".normalize("NFD"), asIs],
  ["another case", "WEB-TOPS.YAML", asIs],
  ["another case, lock not written yet", "Web-Tops.Lock", asIs],
  ["a detour", "sub/../package.json", asIs],
  ["a link to the config", "out.json", fileLink("web-tops.yaml")],
  ["a link to the lock not written yet", "out.json", fileLink("web-tops.lock")],
  ["a link to that lock by the long s", "out.json", fileLink("web-top\u017F.lock")],
  ["a folder link back, config", "link/web-tops.yaml", folderBack],
  ["a folder link back, lock not written yet", "link/web-tops.lock", folderBack],
  ["a folder link back, manifest", "link/package.json", folderBack],
];

describe.each(TARGETS)("%s may not land on a protected file", (_target, refusal) => {
  it.each(PLANTS)("%s", async (_plant, path, arrange) => {
    const dir = project();
    arrange(dir);
    expect(await refusal(dir, path)).toContain(REASON);
    expect(readFileSync(join(dir, "web-tops.yaml"), "utf8")).toBe(CONFIG);
    expect(existsSync(join(dir, "web-tops.lock"))).toBe(false);
  });
});

describe("a path whose missing part sits beyond a link out of the project", () => {
  it("is judged by where the link lands, though the file does not exist yet", () => {
    const dir = tempDir();
    const elsewhere = tempDir();
    symlinkSync(elsewhere, join(dir, "escape"), "dir");
    expect(writeTargetProblem(dir, join(dir, "escape", "new", "report.txt"))).toBe(
      "leads out of the project through a symbolic link",
    );
  });
});
describe("writeTargetProblem", () => {
  const problem = (dir: string, path: string): string | undefined =>
    writeTargetProblem(dir, resolve(dir, path));

  it("refuses by the config's own name and by its target's, when the config is a link", () => {
    const dir = tempDir();
    put(dir, "shared/config.yaml", CONFIG);
    symlinkSync(join(dir, "shared", "config.yaml"), join(dir, "web-tops.yaml"));
    expect(problem(dir, "shared/config.yaml")).toBe(REASON);
    expect(problem(dir, "WEB-TOPS.YAML")).toBe(REASON);
  });

  it("refuses a distinct file whose name folds to the config's, as a case-sensitive host holds it", () => {
    const dir = project();
    const variant = join(dir, "web-tops.YAML");
    if (!existsSync(variant)) writeFileSync(variant, "another file\n");
    expect(problem(dir, "web-tops.YAML")).toBe(REASON);
  });

  it.each([
    ".web-tops/report.json",
    "state/web-tops.yaml",
    "web-tops.yaml.bak",
    "web-tops-yaml",
    "package.jsons",
  ])("allows %s", (path) => {
    expect(problem(project(), path)).toBeUndefined();
  });

  it("allows a path through a folder link that leads elsewhere inside", () => {
    const dir = project();
    mkdirSync(join(dir, "state"));
    symlinkSync(join(dir, "state"), join(dir, "link"), "dir");
    expect(problem(dir, "link/web-tops.yaml")).toBeUndefined();
  });

  it("refuses a link as the target, though what it names is not there", () => {
    const dir = project();
    mkdirSync(join(dir, "state"));
    symlinkSync(join(dir, "state", "later.json"), join(dir, "out.json"));
    expect(problem(dir, "out.json")).toBe("is a symbolic link");
  });

  it("ends on a loop of links, which lands on nothing protected", () => {
    const dir = project();
    symlinkSync(join(dir, "b"), join(dir, "a"));
    symlinkSync(join(dir, "a"), join(dir, "b"));
    expect(problem(dir, "a/report.json")).toBeUndefined();
  });

  // The fold and the link walk are this module's own, so bun, which runs the command, answers as node does here.
  it(
    "answers the same under bun",
    () => {
      const dir = project();
      folderBack(dir);
      const paths = [
        "web-top\u017F.yaml",
        "link/web-tops.lock",
        "link/package.json",
        "state/x.json",
      ];
      const module = pathToFileURL(resolve(import.meta.dirname, "write-target.ts")).href;
      const script = `const { writeTargetProblem } = await import(${JSON.stringify(module)});
        const { resolve } = await import("node:path");
        const [dir, ...paths] = ${JSON.stringify([dir, ...paths])};
        console.log(JSON.stringify(paths.map((p) => writeTargetProblem(dir, resolve(dir, p)) !== undefined)));`;
      const run = spawnSync("bun", ["-e", script], { encoding: "utf8" });
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual(paths.map((p) => problem(dir, p) !== undefined));
      expect(JSON.parse(run.stdout)).toEqual([true, true, true, false]);
    },
    REAL_TOOL_TIMEOUT,
  );
});
