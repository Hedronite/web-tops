import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { get, keys } from "../config/test-support.ts";
import { satisfiesNodeRange } from "../lock/node.ts";

const root = resolve(import.meta.dirname, "../..");
const FILE = ".github/workflows/publish.yml";
const READ = readFileSync(join(root, FILE), "utf8");
const pkg: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const TRIGGER_FAULT = "publish: only push tags v* and workflow_dispatch trigger publish";
const PERM_FAULT = "publish: permissions are contents read and id-token write alone";
const TOKEN_FAULT = "publish: no npm token names or secrets appear";
const SHA_FAULT = "publish: every action is pinned by full SHA";
const VERSIONS_FAULT = "publish: Node and Bun are the pinned versions inside engines";
const ORDER_FAULT =
  "publish: build and tarball gate run before npm publish --provenance --access public";
const NPM_FAULT = "publish: npm at least 11.5.1 is checked before publish";
const TAG_FAULT = "publish: tag v<version> is checked against package.json before publish";
const PROJECT_INSTALL_FAULT =
  "publish: tsconfig-referenced projects install before the tarball gate";

const ACTIONS: Readonly<Record<string, string>> = {
  "actions/checkout": "3d3c42e5aac5ba805825da76410c181273ba90b1",
  "actions/setup-node": "949feb2413d6458794dcd2491c4babbbce0c15c1",
  "oven-sh/setup-bun": "0c5077e51419868618aeaa5fe8019c62421857d6",
};
const TSCONFIG_PROJECTS = ["examples/node-service", "poire/ts"] as const;
const REQUIRED_RUNS = [
  "bun install --frozen-lockfile",
  "bun run build",
  "bun run tarball:gate",
  "npm publish --provenance --access public",
];

const stepList = (flow: unknown): unknown[] => {
  const steps = get(get(get(flow, "jobs"), "publish"), "steps");
  return keys(steps).map((index) => get(steps, index));
};
function runOf(step: unknown): string {
  const run = get(step, "run");
  return typeof run === "string" ? run : "";
}
const runText = (flow: unknown): string => stepList(flow).map(runOf).join("\n");

function tagListOk(tags: unknown): boolean {
  return Array.isArray(tags) && tags.length === 1 && tags[0] === "v*";
}

function triggerOk(flow: unknown): boolean {
  const on = get(flow, "on");
  const push = get(on, "push");
  return (
    keys(on).sort().join(",") === "push,workflow_dispatch" &&
    keys(push).join(",") === "tags" &&
    tagListOk(get(push, "tags"))
  );
}

function permissionOk(flow: unknown): boolean {
  const permissions = get(flow, "permissions");
  return (
    keys(permissions).sort().join(",") === "contents,id-token" &&
    get(permissions, "contents") === "read" &&
    get(permissions, "id-token") === "write"
  );
}

function tokenOk(text: string): boolean {
  return !/NPM_TOKEN|NODE_AUTH_TOKEN|NPM_CONFIG_|secrets\./u.test(text);
}

interface PinParts {
  readonly name: string;
  readonly ref: string;
}

function pinParts(uses: unknown): PinParts | undefined {
  if (typeof uses !== "string") return undefined;
  const [name, ref] = uses.split("@");
  if (name === undefined || ref === undefined) return undefined;
  return { name, ref };
}

function pinOk(uses: unknown): boolean {
  const parts = pinParts(uses);
  if (parts === undefined) return false;
  return parts.ref === ACTIONS[parts.name] && /^[0-9a-f]{40}$/u.test(parts.ref);
}

function actionsOk(flow: unknown): boolean {
  return stepList(flow).every((step) => {
    const uses = get(step, "uses");
    return uses === undefined || pinOk(uses);
  });
}

function withField(flow: unknown, key: string): string {
  const found = stepList(flow)
    .map((step) => get(step, "with"))
    .find((with_) => get(with_, key) !== undefined);
  return String(get(found, key));
}

function versionsOk(flow: unknown): boolean {
  const nodeVersion = withField(flow, "node-version");
  const bunVersion = withField(flow, "bun-version");
  return (
    nodeVersion === "24.22.3" &&
    satisfiesNodeRange(nodeVersion, String(get(get(pkg, "engines"), "node"))) &&
    bunVersion === "1.4.4" &&
    get(pkg, "packageManager") === `bun@${bunVersion}`
  );
}

function stepClean(step: unknown): boolean {
  const blocked = ["continue-on-error", "shell"].some((key) => keys(step).includes(key));
  return !blocked && get(step, "if") === undefined && !runOf(step).includes("--ignore-scripts");
}

function stepsClean(steps: readonly unknown[]): boolean {
  return steps.every(stepClean);
}

function orderedRuns(runs: readonly string[]): boolean {
  const at = (text: string): number => runs.findIndex((run) => run.includes(text));
  const places = REQUIRED_RUNS.map(at);
  return (
    places.every((place) => place >= 0) &&
    places.slice(1).every((place, i) => (places[i] ?? -1) < place)
  );
}

function publishOnce(runs: readonly string[]): boolean {
  const publishes = runs.filter((run) => run.includes("npm publish"));
  return (
    publishes.length === 1 && /npm publish --provenance --access public/u.test(publishes[0] ?? "")
  );
}

function jobOk(flow: unknown): boolean {
  const jobs = get(flow, "jobs");
  const job = get(jobs, "publish");
  return (
    keys(jobs).join(",") === "publish" &&
    get(job, "environment") === undefined &&
    get(job, "if") === undefined &&
    get(job, "timeout-minutes") !== undefined
  );
}

function orderOk(flow: unknown): boolean {
  const steps = stepList(flow);
  const runs = steps.map(runOf);
  return stepsClean(steps) && orderedRuns(runs) && publishOnce(runs) && jobOk(flow);
}

function referencedInstallOk(flow: unknown, project: string): boolean {
  const steps = stepList(flow);
  const gate = steps.findIndex((step) => runOf(step) === "bun run tarball:gate");
  const install = steps.findIndex(
    (step) =>
      runOf(step) === "bun install --frozen-lockfile" && get(step, "working-directory") === project,
  );
  return [gate, install].every((at) => at !== -1) && install < gate;
}

function referencedInstallsOk(flow: unknown): boolean {
  return TSCONFIG_PROJECTS.every((project) => referencedInstallOk(flow, project));
}

function npmOk(flow: unknown, text: string): boolean {
  const publish = stepList(flow).findIndex((step) => runOf(step).includes("npm publish"));
  const check = stepList(flow).findIndex((step) => runOf(step).includes("npm --version"));
  return check !== -1 && check < publish && text.includes("11.5.1");
}

function tagStep(run: string): boolean {
  return (
    run.includes("GITHUB_REF_NAME") &&
    run.includes("package.json") &&
    run.includes('GITHUB_REF_TYPE}" = "tag"') &&
    run.includes("v${package_version}")
  );
}

function tagOk(flow: unknown): boolean {
  const publish = stepList(flow).findIndex((step) => runOf(step).includes("npm publish"));
  const check = stepList(flow).findIndex((step) => tagStep(runOf(step)));
  return check !== -1 && check < publish && runText(flow).includes("GITHUB_REF_TYPE");
}

function faults(text: string, flow: unknown): string[] {
  const out: string[] = [];
  const note = (ok: boolean, fault: string): void => {
    if (!ok) out.push(fault);
  };
  note(triggerOk(flow), TRIGGER_FAULT);
  note(permissionOk(flow), PERM_FAULT);
  note(tokenOk(text), TOKEN_FAULT);
  note(actionsOk(flow), SHA_FAULT);
  note(versionsOk(flow), VERSIONS_FAULT);
  note(referencedInstallsOk(flow), PROJECT_INSTALL_FAULT);
  note(orderOk(flow), ORDER_FAULT);
  note(npmOk(flow, text), NPM_FAULT);
  note(tagOk(flow), TAG_FAULT);
  return out;
}

const BASE: unknown = parse(READ);
const planted = (edit: readonly [string, string]): string[] => {
  expect(READ.split(edit[0])).toHaveLength(2);
  const text = READ.replace(edit[0], () => edit[1]);
  const flow: unknown = parse(text);
  return faults(text, flow);
};

describe("G3b: the publish workflow uses OIDC only and gates publish", () => {
  it("passes every guard as written", () => {
    expect(faults(READ, BASE)).toEqual([]);
  });

  it.each([
    ["an npm token env", ["permissions:\n", "env:\n  NPM_TOKEN: x\npermissions:\n"], TOKEN_FAULT],
    [
      "NODE_AUTH_TOKEN in publish",
      ["- run: npm publish", "- run: NODE_AUTH_TOKEN=x npm publish"],
      TOKEN_FAULT,
    ],
    [
      "secrets in a with",
      [
        "          persist-credentials: false\n",
        "          persist-credentials: false\n          token: ${{ secrets.NPM_TOKEN }}\n",
      ],
      TOKEN_FAULT,
    ],
    [
      "a pull_request_target trigger",
      ["  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request_target:\n"],
      TRIGGER_FAULT,
    ],
    ["no workflow_dispatch", ["  workflow_dispatch:\n", ""], TRIGGER_FAULT],
    ["contents write", ["  contents: read\n", "  contents: write\n"], PERM_FAULT],
    ["missing id-token write", ["  id-token: write\n", ""], PERM_FAULT],
    [
      "a version tag action",
      ["actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1", "actions/checkout@v7"],
      SHA_FAULT,
    ],
    [
      "Node 22",
      ["          node-version: 24.22.3\n", "          node-version: 22\n"],
      VERSIONS_FAULT,
    ],
    [
      "Bun latest",
      ["          bun-version: 1.4.4\n", "          bun-version: latest\n"],
      VERSIONS_FAULT,
    ],
    [
      "missing node-service install",
      [
        "      - run: bun install --frozen-lockfile\n        working-directory: examples/node-service\n",
        "",
      ],
      PROJECT_INSTALL_FAULT,
    ],
    [
      "missing poire/ts install",
      ["      - run: bun install --frozen-lockfile\n        working-directory: poire/ts\n", ""],
      PROJECT_INSTALL_FAULT,
    ],
    ["missing tarball gate", ["      - run: bun run tarball:gate\n", ""], ORDER_FAULT],
    [
      "publish before tarball gate",
      [
        '      - run: bun run tarball:gate\n      - name: Verify npm supports OIDC trusted publishing\n        run: |\n          npm_version="$(npm --version)"\n          node -e \'const [a,b,c] = process.argv[1].split(".").map(Number); if (a < 11 || (a === 11 && (b < 5 || (b === 5 && c < 1)))) { console.error("npm >= 11.5.1 is required for OIDC trusted publishing"); process.exit(1); }\' "$npm_version"\n      - name: Verify tag matches package version\n        run: |\n          if [ "${GITHUB_REF_TYPE}" = "tag" ]; then\n            package_version="$(node -p "require(\\"./package.json\\").version")"\n            if [ "${GITHUB_REF_NAME}" != "v${package_version}" ]; then\n              echo "tag ${GITHUB_REF_NAME} does not match v${package_version}"\n              exit 1\n            fi\n          fi\n      - run: npm publish --provenance --access public\n',
        '      - name: Verify npm supports OIDC trusted publishing\n        run: |\n          npm_version="$(npm --version)"\n          node -e \'const [a,b,c] = process.argv[1].split(".").map(Number); if (a < 11 || (a === 11 && (b < 5 || (b === 5 && c < 1)))) { console.error("npm >= 11.5.1 is required for OIDC trusted publishing"); process.exit(1); }\' "$npm_version"\n      - name: Verify tag matches package version\n        run: |\n          if [ "${GITHUB_REF_TYPE}" = "tag" ]; then\n            package_version="$(node -p "require(\\"./package.json\\").version")"\n            if [ "${GITHUB_REF_NAME}" != "v${package_version}" ]; then\n              echo "tag ${GITHUB_REF_NAME} does not match v${package_version}"\n              exit 1\n            fi\n          fi\n      - run: npm publish --provenance --access public\n      - run: bun run tarball:gate\n',
      ],
      ORDER_FAULT,
    ],
    [
      "continue-on-error on publish",
      [
        "      - run: npm publish --provenance --access public\n",
        "      - run: npm publish --provenance --access public\n        continue-on-error: true\n",
      ],
      ORDER_FAULT,
    ],
    [
      "if false on tarball gate",
      [
        "      - run: bun run tarball:gate\n",
        "      - if: false\n        run: bun run tarball:gate\n",
      ],
      ORDER_FAULT,
    ],
    [
      "shell on publish",
      [
        "      - run: npm publish --provenance --access public\n",
        "      - shell: bash {0}\n        run: npm publish --provenance --access public\n",
      ],
      ORDER_FAULT,
    ],
    [
      "publish without provenance",
      ["npm publish --provenance --access public", "npm publish --access public"],
      ORDER_FAULT,
    ],
    [
      "publish without access public",
      ["npm publish --provenance --access public", "npm publish --provenance"],
      ORDER_FAULT,
    ],
    [
      "missing npm version check",
      ['npm_version="$(npm --version)"\n', 'npm_version="$(true)"\n'],
      NPM_FAULT,
    ],
    [
      "missing tag version check",
      [
        '          if [ "${GITHUB_REF_TYPE}" = "tag" ]; then\n',
        '          if [ "${GITHUB_REF_TYPE}" = "never" ]; then\n',
      ],
      TAG_FAULT,
    ],
  ] as const)("goes red with %s", (_name, edit, fault) => {
    expect(planted(edit)).toContain(fault);
  });
});
