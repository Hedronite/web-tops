import { spawnSync } from "node:child_process";
import { linkSync, lstatSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { writeBaseline } from "../baseline/write.ts";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { validateReport, type GateReport } from "./report.ts";
import { resolveReportPath, writeReport } from "../report/write.ts";
import { resolveLedgerPath } from "../survivors/path.ts";

/** WEB_TOPS.md: every place a user or config names for the kit to write is held to one rule, by where it lands. */

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const CONFIG = "# the project's own config\n";

function fixture(): GateReport {
  const checked = validateReport(
    JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../../fixtures/report/pass.json"), "utf8"),
    ),
  );
  if (!checked.ok) throw new Error("the pass fixture is not a report");
  return checked.value;
}
const LOCK = "# the lock\n";
const KEPT = "names a file the kit must not overwrite (web-tops.yaml, web-tops.lock, package.json)";
const LEAVES = "leads out of the project through a symbolic link";
const LINK = "is a symbolic link";

interface Place {
  readonly dir: string;
  readonly out: string;
}

/** A project beside a folder that is not part of it. */
function place(): Place {
  const dir = tempDir();
  put(dir, "web-tops.yaml", CONFIG);
  put(dir, "web-tops.lock", LOCK);
  put(dir, "package.json", "{}\n");
  put(dir, "state/real.json", "{}\n");
  const out = tempDir();
  put(out, "theirs.json", "theirs\n");
  return { dir, out };
}

type Refusal = (dir: string, path: string) => Promise<string>;

/** Why each target will not write at a path, "" where it would, and what it calls a path written outside. */
const TARGETS: readonly (readonly [string, string, Refusal])[] = [
  [
    "report.path",
    "must name a file inside the config directory",
    (dir, path) => {
      const found = resolveReportPath(dir, path);
      return Promise.resolve(found.ok ? "" : found.message);
    },
  ],
  [
    "the ledger",
    "must name a file inside the project",
    (dir, path) => {
      const found = resolveLedgerPath(dir, path);
      return Promise.resolve(found.ok ? "" : found.message);
    },
  ],
  [
    "the baseline",
    "must name a file inside the project",
    async (dir, path) => {
      // No report is there: a refusal that names the baseline's path is the guard's, any other is past it.
      const done = await writeBaseline({ cwd: dir, reportPath: "none.json", baselinePath: path });
      const reason = done.ok ? "" : done.reason;
      return reason.startsWith(`baseline "${path}" `) ? reason : "";
    },
  ],
];

type Arrange = (at: Place) => string;

const link =
  (name: string, to: (at: Place) => string, path = name): Arrange =>
  (at) => {
    symlinkSync(to(at), join(at.dir, name));
    return path;
  };

const hard =
  (to: string): Arrange =>
  (at) => {
    linkSync(join(at.dir, to), join(at.dir, "out.json"));
    return "out.json";
  };

const OUTSIDE = "OUTSIDE";

/** Each refused path, how it is made, and the words it is refused with. */
const REFUSED: readonly (readonly [string, Arrange, string])[] = [
  ["a dangling link out", link("out.json", (at) => join(at.out, "later.json")), LEAVES],
  [
    "a chain of links out",
    (at) => {
      symlinkSync(join(at.out, "later.json"), join(at.dir, "second.json"));
      symlinkSync(join(at.dir, "second.json"), join(at.dir, "out.json"));
      return "out.json";
    },
    LEAVES,
  ],
  ["a folder link out", link("away", (at) => at.out, "away/r.json"), LEAVES],
  ["a folder link out, to a file there", link("away", (at) => at.out, "away/theirs.json"), LEAVES],
  ["../", () => "../r.json", OUTSIDE],
  ["an absolute path outside", (at) => join(at.out, "r.json"), OUTSIDE],
  ["the project folder itself", () => ".", OUTSIDE],
  ["a hard link to the config", hard("web-tops.yaml"), KEPT],
  ["a hard link to the lock", hard("web-tops.lock"), KEPT],
  ["a hard link to the manifest", hard("package.json"), KEPT],
  [
    "a dangling link out of a protected name",
    link("out.json", (at) => join(at.out, "web-tops.yaml")),
    LEAVES,
  ],
  ["a link to a file inside", link("out.json", (at) => join(at.dir, "state", "real.json")), LINK],
  [
    "a dangling link to a file not there yet, inside",
    link("out.json", (at) => join(at.dir, "state", "later.json")),
    LINK,
  ],
  ["a folder", () => "state", "is not a regular file"],
];

const ALLOWED: readonly (readonly [string, Arrange])[] = [
  ["a file not there yet", () => "state/new.json"],
  ["a file that is there", () => "state/real.json"],
  ["an absolute path inside", (at) => join(at.dir, "state", "abs.json")],
  [
    "a path written outside that lands inside",
    (at) => {
      symlinkSync(join(at.dir, "state"), join(at.out, "back"));
      return join(at.out, "back", "r.json");
    },
  ],
  ["a folder link inside", link("in", (at) => join(at.dir, "state"), "in/r.json")],
];

/** Everything a refusal or a verdict must leave alone. */
function untouched({ dir, out }: Place): unknown {
  return [
    readFileSync(join(dir, "web-tops.yaml"), "utf8"),
    readFileSync(join(dir, "web-tops.lock"), "utf8"),
    readFileSync(join(dir, "package.json"), "utf8"),
    readFileSync(join(out, "theirs.json"), "utf8"),
    readdirSync(out).filter((name) => name !== "back"),
    readdirSync(join(dir, "state")),
  ];
}

describe.each(TARGETS)("%s", (_target, outside, refusal) => {
  it.each(REFUSED)("plant: refuses %s", async (_plant, arrange, words) => {
    const at = place();
    const path = arrange(at);
    const before = untouched(at);
    expect(await refusal(at.dir, path)).toContain(words === OUTSIDE ? outside : words);
    expect(untouched(at)).toEqual(before);
  });

  // The one case where a path written outside is also, by name, a protected file: its link's far end.
  it("says a path written outside is outside, even at a protected file's far end", async () => {
    const at = place();
    put(at.out, "config.yaml", CONFIG);
    rmSync(join(at.dir, "web-tops.yaml"));
    symlinkSync(join(at.out, "config.yaml"), join(at.dir, "web-tops.yaml"));
    expect(await refusal(at.dir, join(at.out, "config.yaml"))).toContain(outside);
  });

  it.each(ALLOWED)("allows %s", async (_plant, arrange) => {
    const at = place();
    expect(await refusal(at.dir, arrange(at))).toBe("");
  });
});

describe("what the report is written through", () => {
  // The check refuses a link; one that appears after it must still not be written through.
  it("replaces a link that appeared after the check, and writes nothing at its far end", () => {
    const { dir } = place();
    symlinkSync(join(dir, "state", "later.json"), join(dir, "out.json"));
    writeReport(join(dir, "out.json"), fixture());
    expect(lstatSync(join(dir, "out.json")).isSymbolicLink()).toBe(false);
    expect(readdirSync(join(dir, "state"))).toEqual(["real.json"]);
  });
});

describe("node and bun judge a target alike", () => {
  it(
    "on every plant and every allowed path",
    async () => {
      const cases = [...REFUSED, ...ALLOWED].map((entry) => {
        const at = place();
        return { dir: at.dir, path: entry[1](at) };
      });
      const here = await Promise.all(
        cases.flatMap(({ dir, path }) => TARGETS.map(([, , refusal]) => refusal(dir, path))),
      );
      const url = (file: string): string => pathToFileURL(resolve(import.meta.dirname, file)).href;
      const list = join(tempDir(), "cases.json");
      put(join(list, ".."), "cases.json", JSON.stringify(cases));
      const script = `
        const { readFileSync } = await import("node:fs");
        const { resolveReportPath } = await import(${JSON.stringify(url("../report/write.ts"))});
        const { resolveLedgerPath } = await import(${JSON.stringify(url("../survivors/path.ts"))});
        const { writeBaseline } = await import(${JSON.stringify(url("../baseline/write.ts"))});
        const verdicts = [];
        for (const { dir, path } of JSON.parse(readFileSync(${JSON.stringify(list)}, "utf8"))) {
          for (const found of [resolveReportPath(dir, path), resolveLedgerPath(dir, path)]) {
            verdicts.push(found.ok ? "" : found.message);
          }
          const done = await writeBaseline({ cwd: dir, reportPath: "none.json", baselinePath: path });
          const reason = done.ok ? "" : done.reason;
          verdicts.push(reason.startsWith(\`baseline "\${path}" \`) ? reason : "");
        }
        console.log(JSON.stringify(verdicts));`;
      const done = spawnSync("bun", ["-e", script], { encoding: "utf8" });
      expect(done.status, done.stderr).toBe(0);
      expect(JSON.parse(done.stdout)).toEqual(here);
      expect(here.filter((verdict) => verdict === "")).toHaveLength(
        ALLOWED.length * TARGETS.length,
      );
    },
    REAL_TOOL_TIMEOUT,
  );
});
