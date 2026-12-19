import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { get, keys } from "../config/test-support.ts";

/**
 * A workflow's `run:` text means what it says only under the shell, directory and environment it is written for. A
 * default shell such as `bash -c "source {0} || true"`, a `BASH_ENV` file holding `trap "exit 0" EXIT`, or a `PATH`
 * that finds another `bun` forgives steps while every rule that reads them still holds. So in every workflow:
 *
 * - no `defaults.run` sets a shell or a working directory, and no step names its own shell;
 * - no `env` carries `BASH_ENV`, `ENV`, `PATH` or `ACTIONS_ALLOW_UNSECURE_COMMANDS`;
 * - `defaults`, `defaults.run` and `env` are written as maps, so their keys can be read;
 * - no run's text names `GITHUB_ENV`, `GITHUB_PATH`, `BASH_ENV`, `::add-path::` or `::set-env`.
 *
 * A workflow that comes to need one of these is listed here with the reason; none does today. The rules read the
 * workflow's own text. Other spellings of the same writes, and what a called script or action does, are not seen.
 */

const root = resolve(import.meta.dirname, "../..");
const FOLDER = ".github/workflows";
const FILES = readdirSync(join(root, FOLDER)).filter((name) => /\.ya?ml$/u.test(name));
const read = (name: string): string => readFileSync(join(root, FOLDER, name), "utf8");

const DEFAULTS = "defaults are maps, with no shell or working-directory";
const WORKFLOW = `workflow: ${DEFAULTS}`;
const jobDefault = (name: string): string => `${name}: ${DEFAULTS}`;
const ownShell = (name: string): string => `${name}: no step names its own shell`;
const named = (name: string): string =>
  `${name}: no run names the runner's env or path file, or the commands that set them`;
const REFUSED = ["BASH_ENV", "ENV", "PATH", "ACTIONS_ALLOW_UNSECURE_COMMANDS"];
const STARTUP = `env: none of ${REFUSED.join(", ")}`;
const UNREAD = "env: every env is written as a map";

/** Written, and not as a map: an expression, say, whose keys cannot be read here. */
const unmapped = (value: unknown): boolean =>
  value !== undefined && Object.prototype.toString.call(value) !== "[object Object]";

const defaulted = (owner: unknown): boolean => {
  const defaults = get(owner, "defaults");
  const run = get(defaults, "run");
  return (
    unmapped(defaults) ||
    unmapped(run) ||
    keys(run).some((key) => key === "shell" || key === "working-directory")
  );
};

const steps = (job: unknown): unknown[] => {
  const list = get(job, "steps");
  return keys(list).map((index) => get(list, index));
};

/** A run whose text names one of these can change how a later step runs. */
const namesRunner = (step: unknown): boolean =>
  /GITHUB_ENV|GITHUB_PATH|BASH_ENV|::add-path::|::set-env/u.test(String(get(step, "run")));

const jobFaults = (name: string, job: unknown): string[] => [
  ...(defaulted(job) ? [jobDefault(name)] : []),
  ...(steps(job).some((step) => keys(step).includes("shell")) ? [ownShell(name)] : []),
  ...(steps(job).some(namesRunner) ? [named(name)] : []),
];

/** Every value under a key named `env`, at any depth. */
const envs = (value: unknown): unknown[] =>
  keys(value).flatMap((key) => [
    ...(key === "env" ? [get(value, key)] : []),
    ...envs(get(value, key)),
  ]);

const envFaults = (flow: unknown): string[] => [
  ...(envs(flow).some((env) => keys(env).some((key) => REFUSED.includes(key))) ? [STARTUP] : []),
  ...(envs(flow).some(unmapped) ? [UNREAD] : []),
];

const shellFaults = (flow: unknown): string[] => [
  ...(defaulted(flow) ? [WORKFLOW] : []),
  ...keys(get(flow, "jobs")).flatMap((name) => jobFaults(name, get(get(flow, "jobs"), name))),
  ...envFaults(flow),
];

type Edit = readonly [from: string, to: string];
type Plant = readonly [file: string, name: string, edit: Edit, fault: string];

const FORGIVING = 'shell: bash -c "source {0} || true"';
const INSTALL = "      - run: bunx playwright install chromium\n";
/** The kit's Ubuntu browser setup is unique: the cache, apt script and install block sits only on the shard job. */
const INSTALL_KIT =
  "      # Ubuntu's Chromium system libraries come from the cached apt layer, then the pinned Playwright installs Chromium.\n" +
  "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0\n" +
  "        with:\n" +
  "          path: ~/.cache/playwright-apt\n" +
  "          key: ${{ runner.os }}-playwright-deps-${{ hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh') }}\n" +
  "          restore-keys: |\n" +
  "            ${{ runner.os }}-playwright-deps-\n" +
  "      - run: bash .github/playwright-deps.sh\n" +
  INSTALL;
const atWorkflow = (block: string): Edit => ["jobs:\n", `${block}jobs:\n`];
const atJob = (job: string, block: string): Edit => [`  ${job}:\n`, `  ${job}:\n${block}`];
const defaultsAt = (line: string): string => `defaults:\n  run:\n    ${line}\n`;
const jobDefaultsAt = (line: string): string => `    defaults:\n      run:\n        ${line}\n`;
const shellOn = (run: string): Edit => [
  `      - run: ${run}`,
  `      - shell: bash {0}\n        run: ${run}`,
];
const before = (step: string, install = INSTALL): Edit => [install, `${step}${install}`];

/** The same plants in a workflow, given its two jobs and the step that does its work. */
const plants = (
  file: string,
  shard: string,
  last: string,
  [work, workRun]: readonly [string, string],
  install = INSTALL,
): readonly Plant[] => [
  [file, "a default shell", atWorkflow(defaultsAt(FORGIVING)), WORKFLOW],
  [file, "one on the shard job", atJob(shard, jobDefaultsAt(FORGIVING)), jobDefault(shard)],
  [file, "one on the join", atJob(last, jobDefaultsAt(FORGIVING)), jobDefault(last)],
  [file, "a default directory", atWorkflow(defaultsAt("working-directory: src")), WORKFLOW],
  [file, `a shell on the ${work} step`, shellOn(workRun), ownShell(shard)],
  [
    file,
    "a shell on an install step",
    [install, `      - shell: bash {0}\n${install}`],
    ownShell(shard),
  ],
  [file, "BASH_ENV for the workflow", atWorkflow("env:\n  BASH_ENV: trap.sh\n"), STARTUP],
  [file, "BASH_ENV for a job", atJob(last, "    env:\n      BASH_ENV: trap.sh\n"), STARTUP],
  [
    file,
    "BASH_ENV for a step",
    [
      install,
      install.replace("      - run: ", "      - env:\n          BASH_ENV: trap.sh\n        run: "),
    ],
    STARTUP,
  ],
  [file, "ENV for a job", atJob(shard, "    env:\n      ENV: trap.sh\n"), STARTUP],
  [file, "an env no one can read", atJob(shard, "    env: ${{ fromJSON(vars.E) }}\n"), UNREAD],
  [
    file,
    "a run that names the env file",
    before('      - run: echo "BASH_ENV=trap.sh" >> "$GITHUB_ENV"\n', install),
    named(shard),
  ],
  [
    file,
    "a run that names the path file",
    before('      - run: echo "$PWD/bin" >> "$GITHUB_PATH"\n', install),
    named(shard),
  ],
  [file, "PATH for the workflow", atWorkflow("env:\n  PATH: fakebin\n"), STARTUP],
  [file, "PATH for a job", atJob(shard, "    env:\n      PATH: fakebin\n"), STARTUP],
  [
    file,
    "the switch that lets a run set env by printing",
    atJob(shard, "    env:\n      ACTIONS_ALLOW_UNSECURE_COMMANDS: true\n"),
    STARTUP,
  ],
  [
    file,
    "a run that adds to the path by printing",
    before('      - run: echo "::add-path::$PWD/bin"\n', install),
    named(shard),
  ],
  [
    file,
    "a run that sets env by printing",
    before('      - run: echo "::set-env name=CI::false"\n', install),
    named(shard),
  ],
  [file, "defaults no one can read", atWorkflow("defaults: ${{ fromJSON(vars.D) }}\n"), WORKFLOW],
  [
    file,
    "a defaults.run no one can read",
    atJob(last, "    defaults:\n      run: ${{ fromJSON(vars.R) }}\n"),
    jobDefault(last),
  ],
];

const CACHE = "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0\n";
const CACHE_EXAMPLE =
  "      - if: runner.os == 'Linux'\n        uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0\n";
const APT_KIT = "      - run: bash .github/playwright-deps.sh\n";
const APT_EXAMPLE =
  "      - if: runner.os == 'Linux'\n        run: bash .github/playwright-deps.sh\n";
const withEnv = (anchor: string, env: string): Edit => [
  anchor,
  anchor.replace("      - ", `      - env:\n          ${env}\n        `),
];
const withShell = (anchor: string): Edit => [
  anchor,
  anchor.replace("      - ", "      - shell: bash {0}\n        "),
];
const cachePlants = (
  file: string,
  job: string,
  apt: string,
  cache: string = CACHE,
): readonly Plant[] => [
  [file, "a shell on the cache step", withShell(cache), ownShell(job)],
  [file, "BASH_ENV on the cache step", withEnv(cache, "BASH_ENV: trap.sh"), STARTUP],
  [file, "PATH on the cache step", withEnv(cache, "PATH: fakebin"), STARTUP],
  [
    file,
    "the insecure command switch on the cache step",
    withEnv(cache, "ACTIONS_ALLOW_UNSECURE_COMMANDS: true"),
    STARTUP,
  ],
  [file, "a shell on the apt step", withShell(apt), ownShell(job)],
  [file, "BASH_ENV on the apt step", withEnv(apt, "BASH_ENV: trap.sh"), STARTUP],
  [file, "PATH on the apt step", withEnv(apt, "PATH: fakebin"), STARTUP],
  [
    file,
    "the insecure command switch on the apt step",
    withEnv(apt, "ACTIONS_ALLOW_UNSECURE_COMMANDS: true"),
    STARTUP,
  ],
  [
    file,
    "a run that names the env file from the apt step",
    [
      apt,
      apt.replace(
        "run: bash .github/playwright-deps.sh",
        'run: echo "BASH_ENV=trap.sh" >> "$GITHUB_ENV" && bash .github/playwright-deps.sh',
      ),
    ],
    named(job),
  ],
  [
    file,
    "a run that names the path file from the apt step",
    [
      apt,
      apt.replace(
        "run: bash .github/playwright-deps.sh",
        'run: echo "$PWD/bin" >> "$GITHUB_PATH" && bash .github/playwright-deps.sh',
      ),
    ],
    named(job),
  ],
];

const PUBLISH_INSTALL =
  "      - run: bun install --frozen-lockfile\n" +
  "      - run: bun install --frozen-lockfile\n" +
  "        working-directory: examples/node-service\n";
const PUBLISH_PLANTS: readonly Plant[] = [
  ["publish.yml", "a default shell", atWorkflow(defaultsAt(FORGIVING)), WORKFLOW],
  [
    "publish.yml",
    "a default directory",
    atWorkflow(defaultsAt("working-directory: src")),
    WORKFLOW,
  ],
  [
    "publish.yml",
    "a shell on the install step",
    [PUBLISH_INSTALL, `      - shell: bash {0}\n${PUBLISH_INSTALL}`],
    ownShell("publish"),
  ],
  [
    "publish.yml",
    "a shell on publish",
    shellOn("npm publish --provenance --access public"),
    ownShell("publish"),
  ],
  ["publish.yml", "BASH_ENV for the workflow", atWorkflow("env:\n  BASH_ENV: trap.sh\n"), STARTUP],
  [
    "publish.yml",
    "BASH_ENV for the job",
    atJob("publish", "    env:\n      BASH_ENV: trap.sh\n"),
    STARTUP,
  ],
  [
    "publish.yml",
    "a run that names the env file",
    before('      - run: echo "BASH_ENV=trap.sh" >> "$GITHUB_ENV"\n', PUBLISH_INSTALL),
    named("publish"),
  ],
];

const PLANTS: readonly Plant[] = [
  ...PUBLISH_PLANTS,
  ...plants(
    "web-tops.yml",
    "gate-shard",
    "gate-macos",
    ["gate-shard", "bun src/cli/main.ts gate --max-tier 1 --shard ${{ matrix.shard }}/6"],
    INSTALL_KIT,
  ),
  ...cachePlants("web-tops.yml", "gate-shard", APT_KIT),
  ...plants("web-tops-examples.yml", "examples-shard", "examples", [
    "plants",
    "bash fixtures/plants/run.sh",
  ]),
  ...cachePlants("web-tops-examples.yml", "examples-shard", APT_EXAMPLE, CACHE_EXAMPLE),
];

describe("no workflow runs its steps under a shell or startup file of its own choosing", () => {
  it("is read from every workflow there is", () => {
    expect(FILES).toEqual(
      expect.arrayContaining(["web-tops.yml", "web-tops-examples.yml", "publish.yml"]),
    );
  });

  it.each(FILES)("holds in %s", (name) => {
    expect(shellFaults(parse(read(name)))).toEqual([]);
  });

  it.each(PLANTS)("goes red in %s with %s", (file, _name, [from, to], fault) => {
    expect(read(file).split(from)).toHaveLength(2);
    expect(shellFaults(parse(read(file).replace(from, () => to)))).toEqual([fault]);
  });
});
