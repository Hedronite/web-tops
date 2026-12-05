import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { get, keys } from "../config/test-support.ts";

/**
 * A workflow's `run:` text means what it says only under the shell, directory and environment it is written for. A
 * default shell such as `bash -c "source {0} || true"`, or a `BASH_ENV` file holding `trap "exit 0" EXIT`, forgives
 * every step it reaches while every rule that reads the steps still holds. So no workflow sets a default shell or
 * directory, no step names its own shell, no `env` carries `BASH_ENV` or `ENV`, and no run writes the files that set
 * those for later steps. A workflow that comes to need one is listed here with the reason; none does today.
 *
 * This reads the workflow's own text. It does not see what a script or an action the workflow calls does.
 */

const root = resolve(import.meta.dirname, "../..");
const FOLDER = ".github/workflows";
const FILES = readdirSync(join(root, FOLDER)).filter((name) => /\.ya?ml$/u.test(name));
const read = (name: string): string => readFileSync(join(root, FOLDER, name), "utf8");

const WORKFLOW = "workflow: defaults.run sets no shell or working-directory";
const jobDefault = (name: string): string =>
  `${name}: defaults.run sets no shell or working-directory`;
const ownShell = (name: string): string => `${name}: no step names its own shell`;
const written = (name: string): string => `${name}: no run writes the runner's env or path file`;
const STARTUP = "env: no BASH_ENV and no ENV";
const UNREAD = "env: every env is written as a map";

const defaulted = (owner: unknown): boolean => {
  const run = get(get(owner, "defaults"), "run");
  return keys(run).some((key) => key === "shell" || key === "working-directory");
};

const steps = (job: unknown): unknown[] => {
  const list = get(job, "steps");
  return keys(list).map((index) => get(list, index));
};

/** A run that names one of these can change how a later step runs. */
const writesRunner = (step: unknown): boolean =>
  /GITHUB_ENV|GITHUB_PATH|BASH_ENV/u.test(String(get(step, "run")));

const jobFaults = (name: string, job: unknown): string[] => [
  ...(defaulted(job) ? [jobDefault(name)] : []),
  ...(steps(job).some((step) => keys(step).includes("shell")) ? [ownShell(name)] : []),
  ...(steps(job).some(writesRunner) ? [written(name)] : []),
];

/** Every value under a key named `env`, at any depth. */
const envs = (value: unknown): unknown[] =>
  keys(value).flatMap((key) => [
    ...(key === "env" ? [get(value, key)] : []),
    ...envs(get(value, key)),
  ]);

const envFaults = (flow: unknown): string[] => [
  ...(envs(flow).some((env) => keys(env).some((key) => key === "BASH_ENV" || key === "ENV"))
    ? [STARTUP]
    : []),
  ...(envs(flow).some((env) => typeof env === "string") ? [UNREAD] : []),
];

const shellFaults = (flow: unknown): string[] => [
  ...(defaulted(flow) ? [WORKFLOW] : []),
  ...keys(get(flow, "jobs")).flatMap((name) => jobFaults(name, get(get(flow, "jobs"), name))),
  ...envFaults(flow),
];

type Edit = readonly [from: string, to: string];
type Plant = readonly [file: string, name: string, edit: Edit, fault: string];

const FORGIVING = 'shell: bash -c "source {0} || true"';
const INSTALL = "      - run: bunx playwright install --with-deps chromium\n";
const atWorkflow = (block: string): Edit => ["jobs:\n", `${block}jobs:\n`];
const atJob = (job: string, block: string): Edit => [`  ${job}:\n`, `  ${job}:\n${block}`];
const defaultsAt = (line: string): string => `defaults:\n  run:\n    ${line}\n`;
const jobDefaultsAt = (line: string): string => `    defaults:\n      run:\n        ${line}\n`;
const shellOn = (run: string): Edit => [
  `      - run: ${run}`,
  `      - shell: bash {0}\n        run: ${run}`,
];
const before = (step: string): Edit => [INSTALL, `${step}${INSTALL}`];

/** The same plants in a workflow, given its two jobs and the step that does its work. */
const plants = (
  file: string,
  shard: string,
  last: string,
  [work, workRun]: readonly [string, string],
): readonly Plant[] => [
  [file, "a default shell", atWorkflow(defaultsAt(FORGIVING)), WORKFLOW],
  [file, "one on the shard job", atJob(shard, jobDefaultsAt(FORGIVING)), jobDefault(shard)],
  [file, "one on the join", atJob(last, jobDefaultsAt(FORGIVING)), jobDefault(last)],
  [file, "a default directory", atWorkflow(defaultsAt("working-directory: src")), WORKFLOW],
  [file, `a shell on the ${work} step`, shellOn(workRun), ownShell(shard)],
  [file, "a shell on an install step", shellOn("bunx playwright install"), ownShell(shard)],
  [file, "BASH_ENV for the workflow", atWorkflow("env:\n  BASH_ENV: trap.sh\n"), STARTUP],
  [file, "BASH_ENV for a job", atJob(last, "    env:\n      BASH_ENV: trap.sh\n"), STARTUP],
  [
    file,
    "BASH_ENV for a step",
    [INSTALL, `      - env:\n          BASH_ENV: trap.sh\n        ${INSTALL.slice(8)}`],
    STARTUP,
  ],
  [file, "ENV for a job", atJob(shard, "    env:\n      ENV: trap.sh\n"), STARTUP],
  [file, "an env no one can read", atJob(shard, "    env: ${{ fromJSON(vars.E) }}\n"), UNREAD],
  [
    file,
    "a run that sets BASH_ENV for later steps",
    before('      - run: echo "BASH_ENV=trap.sh" >> "$GITHUB_ENV"\n'),
    written(shard),
  ],
  [
    file,
    "a run that puts a folder on the path",
    before('      - run: echo "$PWD/bin" >> "$GITHUB_PATH"\n'),
    written(shard),
  ],
];

const PLANTS: readonly Plant[] = [
  ...plants("web-tops.yml", "gate-shard", "gate", ["gate", "bun src/cli/main.ts gate --max-tier"]),
  ...plants("web-tops-examples.yml", "examples-shard", "examples", [
    "plants",
    "bash fixtures/plants/run.sh",
  ]),
];

describe("no workflow runs its steps under a shell or startup file of its own choosing", () => {
  it("is read from every workflow there is", () => {
    expect(FILES).toEqual(expect.arrayContaining(["web-tops.yml", "web-tops-examples.yml"]));
  });

  it.each(FILES)("holds in %s", (name) => {
    expect(shellFaults(parse(read(name)))).toEqual([]);
  });

  it.each(PLANTS)("goes red in %s with %s", (file, _name, [from, to], fault) => {
    expect(read(file).split(from)).toHaveLength(2);
    expect(shellFaults(parse(read(file).replace(from, () => to)))).toEqual([fault]);
  });
});
