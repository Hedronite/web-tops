import { ownValue } from "../config/own.ts";
import { profileFor } from "../config/profiles.ts";
import { coverageIncludesOf, testsExcludesOf, testsIncludesOf } from "../config/scope-defaults.ts";
import { renderTimeoutMs } from "../config/rendered.ts";
import { resolveScheme } from "../config/theme-contract.ts";
import type { WebTopsConfig } from "../config/types.ts";
import type { GlobSet, Ranked, Settings } from "./types.ts";
import { budgetEntriesOf } from "./budgets.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The value at a dotted path of the config, or undefined where the path leaves it. */
export const at = (config: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>((node, key) => (isRecord(node) ? ownValue(node, key) : undefined), config);

type Entry = readonly [string, Ranked];

/** The switches of the config: on unless the file says `enabled: false`. */
function switchPaths(): readonly string[] {
  return [
    "gates.hygiene",
    "gates.hygiene.install",
    "gates.hygiene.tsc",
    "gates.hygiene.eslint",
    "gates.hygiene.format",
    "gates.hygiene.dependency_cruiser",
    "gates.hygiene.audit",
    "gates.tests",
    "gates.coverage",
    "gates.crap",
    "gates.mutation",
    "layers.size_limit",
    "layers.package_exports",
    "layers.html_validate",
    "layers.axe",
    "layers.rendered",
    "layers.themes",
    "laws",
  ];
}

const switchOf = (config: WebTopsConfig, path: string): Entry => [
  path,
  at(config, `${path}.enabled`) === false ? { shown: "off", rank: 0 } : { shown: "on", rank: 1 },
];

/** A limit by its path and which way is stricter: a floor is stricter higher, a cap lower. */
function limitPaths(): readonly (readonly [
  string,
  1 | -1,
  (name: string) => number | undefined,
])[] {
  return [
    ["gates.coverage.lines_floor", 1, (name) => profileFor(name)?.linesFloor],
    ["gates.crap.cap", -1, (name) => profileFor(name)?.crapCap],
    [
      "gates.mutation.unexplained_survivors_max",
      -1,
      (name) => profileFor(name)?.unexplainedSurvivorsMax,
    ],
  ];
}

function limitEntries(config: WebTopsConfig): Entry[] {
  return limitPaths().flatMap(([path, sign, fallback]): Entry[] => {
    const set = at(config, path);
    const value = typeof set === "number" ? set : fallback(config.class);
    return value === undefined ? [] : [[path, { shown: String(value), rank: sign * value }]];
  });
}

/** A setting with a fixed order of values, the stricter last, and the value it has when the file says nothing. */
function modePaths(): readonly (readonly [string, readonly string[], string])[] {
  return [
    ["gates.crap.scope", ["diff", "all"], "diff"],
    ["gates.mutation.scope", ["diff", "all"], "diff"],
    ["gates.hygiene.audit.fail_on", ["critical", "high", "moderate", "low"], "high"],
    ["laws.select", ["default", "all"], "default"],
  ];
}

const enforceOrder = (): readonly string[] => ["advisory", "ratchet", "hard"];

function modeEntries(config: WebTopsConfig): Entry[] {
  const enforce: Entry = [
    "enforce",
    { shown: config.enforce, rank: enforceOrder().indexOf(config.enforce) },
  ];
  const others = modePaths().map(([path, order, fallback]): Entry => {
    const set = at(config, path);
    const shown = typeof set === "string" ? set : fallback;
    return [path, { shown, rank: order.indexOf(shown) }];
  });
  return [enforce, ...others];
}

/** An exemption is weaker than none, and a later end is weaker than an earlier one. */
function exemptionEntry(config: WebTopsConfig): Entry {
  const granted = config.exemption;
  return granted === undefined
    ? ["exemption", { shown: "none", rank: 1 }]
    : ["exemption", { shown: `granted until ${granted.until}`, rank: -Date.parse(granted.until) }];
}

/** The tests run shuffled unless the file says they do not: not shuffling is weaker. */
const shuffleEntry = (config: WebTopsConfig): Entry => [
  "gates.tests.shuffle",
  at(config, "gates.tests.shuffle") === false
    ? { shown: "off", rank: 0 }
    : { shown: "on", rank: 1 },
];

/** Where the config says a file is: no better or worse, so a move is listed for review. */
function reviewPaths(): readonly string[] {
  return ["baseline", "gates.mutation.ledger", "laws.ack_ledger"];
}

function reviewEntries(config: WebTopsConfig): Entry[] {
  return reviewPaths().map((path): Entry => {
    const set = at(config, path);
    return [path, { shown: typeof set === "string" ? set : "unset", rank: 0, review: true }];
  });
}

/** The globs of `gates.coverage.exclude`. */
function globsOf(config: WebTopsConfig): string[] {
  const excluded = at(config, "gates.coverage.exclude");
  if (!Array.isArray(excluded)) return [];
  return excluded.flatMap((entry): string[] => {
    const glob = at(entry, "glob");
    return typeof glob === "string" ? [glob] : [];
  });
}

/** The effective scoped glob sets: coverage includes, test includes, and test excludes atop Vitest defaults. */
function globSetsOf(config: WebTopsConfig): readonly GlobSet[] {
  return [
    {
      name: "gates.coverage.include",
      loosens: "removed",
      entries: coverageIncludesOf(config),
    },
    { name: "gates.tests.include", loosens: "removed", entries: testsIncludesOf(config) },
    { name: "gates.tests.exclude", loosens: "added", entries: testsExcludesOf(config) },
  ];
}

/** What the settings surface leaves out, said in its note. */
export function notCompared(): string {
  return "not compared: gates.tests.runner, the hygiene format tool and ESLint config path, mutation engine, base and time budget, toolchain, custom layers, report.path; an .eslintignore file, which ESLint 10 does not read (flat config only)";
}

/** One entry per declared value, so a value that is gone is a weaker setting by name. */
const present = (prefix: string, values: readonly string[]): Entry[] =>
  values.map((value): Entry => [`${prefix} ${value}`, { shown: value, rank: 1 }]);

/** A count that is weaker the higher it is: exemptions and allowed motion. */
const counted = (name: string, values: readonly string[]): Entry => [
  name,
  { shown: `${String(values.length)} declared`, rank: 0 - values.length },
];

/** The reduction switch: on is stricter than off. */
const reducedEntry = (config: WebTopsConfig): Entry => [
  "layers.rendered.reduced_motion",
  config.layers?.rendered?.reduced_motion === false
    ? { shown: "off", rank: 0 }
    : { shown: "on", rank: 1 },
];

/** The render driver timeout: lowering the limit is weaker. */
const timeoutEntry = (config: WebTopsConfig): Entry => {
  const ms = renderTimeoutMs(config.layers?.rendered?.timeout_ms);
  return ["layers.rendered.timeout_ms", { shown: `${String(ms)} ms`, rank: ms }];
};

/** The switch a project declares: a change is neither stronger nor weaker, so it is for review. */
const switchEntry = (config: WebTopsConfig): Entry => {
  const declared = config.layers?.themes?.switch;
  return [
    "layers.themes.switch",
    {
      shown: declared === undefined ? "unset" : `${declared.mechanism}:${declared.name}`,
      rank: 0,
      review: true,
    },
  ];
};

/** A list a config may leave out, read as empty. */
const listOf = <T>(values: readonly T[] | undefined): readonly T[] => values ?? [];

/** The routes a rendered layer declares. */
const routeEntries = (config: WebTopsConfig): Entry[] =>
  present("rendered route", listOf(config.layers?.rendered?.routes));

/** The widths a rendered layer declares. */
const widthEntries = (config: WebTopsConfig): Entry[] =>
  present("rendered width", listOf(config.layers?.rendered?.widths).map(String));

/** The exemptions a rendered layer declares, weaker with each one. */
const exemptEntry = (config: WebTopsConfig): Entry =>
  counted(
    "layers.rendered.exempt",
    listOf(config.layers?.rendered?.exempt).map((one) => one.selector),
  );

/** The motion a project allows, weaker with each entry, and with each that allows what is seen to move. */
const motionEntries = (config: WebTopsConfig): Entry[] => {
  const entries = listOf(config.layers?.rendered?.motion_allow);
  return [
    counted(
      "layers.rendered.motion_allow",
      entries.map((one) => one.selector),
    ),
    counted(
      "layers.rendered.motion_allow of seen motion",
      entries.filter((one) => one.unseen_activity !== true).map((one) => one.selector),
    ),
  ];
};

/** The schemes a theme contract declares, by their resolved distinct ids. */
const schemeEntries = (config: WebTopsConfig): Entry[] =>
  present(
    "themes scheme",
    listOf(config.layers?.themes?.schemes).map((entry) => resolveScheme(entry).id),
  );

/** The colour tokens a theme contract declares. */
const tokenEntries = (config: WebTopsConfig): Entry[] =>
  present("themes token", listOf(config.layers?.themes?.tokens));

/** The rendered matrix and the theme contract: a route, a width, a scheme or a token that is gone is weaker. */
function contractEntries(config: WebTopsConfig): Entry[] {
  return [
    reducedEntry(config),
    timeoutEntry(config),
    exemptEntry(config),
    ...motionEntries(config),
    switchEntry(config),
    ...routeEntries(config),
    ...widthEntries(config),
    ...schemeEntries(config),
    ...tokenEntries(config),
  ];
}

/** The settings of a `web-tops.yaml` that hold the gate: what is on, how high each floor, how low each cap, and the exclusions. */
export function settingsOf(config: WebTopsConfig): Settings {
  return {
    config,
    values: new Map([
      ...switchPaths().map((path) => switchOf(config, path)),
      ...limitEntries(config),
      ...modeEntries(config),
      exemptionEntry(config),
      shuffleEntry(config),
      ...reviewEntries(config),
      ...budgetEntriesOf(config),
      ...contractEntries(config),
    ]),
    globs: globsOf(config),
    sets: globSetsOf(config),
  };
}
