import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import { parse } from "yaml";
import { afterAll, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { PROTOCOL } from "../config/protocol.ts";
import { PROFILES } from "../config/profiles.ts";
import { checkConfigFile } from "../config/validate.ts";
import { NODE_CI, NODE_RANGE, TOOL_PINS } from "../lock/pins.ts";
import { parseLock } from "../lock/format.ts";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { runInit } from "./run.ts";
import { at, madeDirs, put, snapshot, tempDir } from "./test-support.ts";

const root = resolve(import.meta.dirname, "../..");
const ALL_CLASSES = [
  "ts-library",
  "ui-components",
  "astro-site",
  "web-app",
  "node-service",
  "cli",
  "workspace-root",
] as const;
type Class = (typeof ALL_CLASSES)[number];
const CLASSES: readonly Class[] = ALL_CLASSES.filter((name) =>
  PROFILES.some((profile) => profile.class === name),
);

// From WEB_TOPS.md section 4: which plugin set each class adds to the base law rules.
const VARIANT: Record<Class, "base" | "react" | "astro"> = {
  "ts-library": "base",
  "node-service": "base",
  "ui-components": "react",
  "web-app": "react",
  "astro-site": "astro",
  cli: "base",
  "workspace-root": "base",
};

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

// The oracle, written from WEB_TOPS.md section 5.2 and the M1 rulings, not from the code.
const FLOORS: Record<Class, { coverage: number; crap: number; survivors: number }> = {
  "ts-library": { coverage: 85, crap: 4, survivors: 0 },
  "ui-components": { coverage: 80, crap: 5, survivors: 1 },
  "astro-site": { coverage: 70, crap: 6, survivors: 2 },
  "web-app": { coverage: 70, crap: 6, survivors: 2 },
  "node-service": { coverage: 80, crap: 5, survivors: 1 },
  cli: { coverage: 80, crap: 5, survivors: 1 },
  "workspace-root": { coverage: 0, crap: 1, survivors: 0 },
};

/** Where each switchable layer sits in web-tops.yaml. */
const PATH: Record<string, readonly string[]> = {
  stylelint: ["gates", "hygiene", "stylelint"],
  crap: ["gates", "crap"],
  mutation: ["gates", "mutation"],
  package_exports: ["layers", "package_exports"],
  size_limit: ["layers", "size_limit"],
  html_validate: ["layers", "html_validate"],
  axe: ["layers", "axe"],
  rendered: ["layers", "rendered"],
  themes: ["layers", "themes"],
  laws: ["laws"],
};

const NO_CSS = "class";
/** Why `init` leaves a layer off: "class" = the class does not map it; the others are in `WHY`. */
type Why = "class" | "setup" | "held" | "deferred";

/** The layers each class leaves off, with the kind of why. */
const DISABLED: Record<Class, Record<string, Why>> = {
  "ts-library": {
    stylelint: NO_CSS,
    mutation: "setup",
    size_limit: "setup",
    html_validate: "class",
    axe: "class",
    rendered: "class",
    themes: "class",
  },
  "ui-components": {
    mutation: "setup",
    size_limit: "setup",
    html_validate: "deferred",
    axe: "deferred",
    rendered: "class",
    themes: "class",
    laws: "setup",
  },
  "astro-site": {
    mutation: "setup",
    package_exports: "class",
    size_limit: "class",
    html_validate: "setup",
    axe: "setup",
    rendered: "setup",
    themes: "setup",
    laws: "setup",
  },
  "web-app": {
    mutation: "setup",
    package_exports: "class",
    size_limit: "class",
    html_validate: "setup",
    axe: "setup",
    rendered: "setup",
    themes: "setup",
    laws: "setup",
  },
  "node-service": {
    stylelint: NO_CSS,
    mutation: "setup",
    package_exports: "class",
    size_limit: "class",
    html_validate: "class",
    axe: "class",
    rendered: "class",
    themes: "class",
  },
  cli: {
    stylelint: NO_CSS,
    mutation: "setup",
    package_exports: "class",
    size_limit: "class",
    html_validate: "class",
    axe: "class",
    rendered: "class",
    themes: "class",
  },
  "workspace-root": {
    stylelint: NO_CSS,
    mutation: "setup",
    package_exports: "class",
    size_limit: "class",
    html_validate: "class",
    axe: "class",
    rendered: "class",
    themes: "class",
  },
};

/** What a disabled layer's reason says, by kind of why. */
const WHY: Readonly<Record<Why, RegExp>> = {
  class: /^not mapped for class: \S/,
  setup: /^not set up by `webtops init`: \S/,
  held: /^not turned on by `webtops init` yet; the kit has this layer$/,
  deferred: /^ui-components fixture pages are deferred/,
};

const FILES = [
  ".dependency-cruiser.cjs",
  ".github/workflows/web-tops.yml",
  ".prettierignore",
  ".secretlintrc.json",
  "AGENTS.md",
  "eslint.config.js",
  "knip.json",
  "stylelint.config.js",
  "tsconfig.strict.json",
  "web-tops.lock",
  "web-tops.yaml",
];
const PLAYWRIGHT_FILES = [".github/playwright-deps.sh", ".github/playwright-deps.txt"];

const PLAYWRIGHT_PACKAGES = [
  "xvfb",
  "fonts-noto-color-emoji",
  "fonts-unifont",
  "libfontconfig1",
  "libfreetype6",
  "xfonts-cyrillic",
  "xfonts-scalable",
  "fonts-liberation",
  "fonts-ipafont-gothic",
  "fonts-wqy-zenhei",
  "fonts-tlwg-loma-otf",
  "fonts-freefont-ttf",
  "libasound2t64",
  "libatk-bridge2.0-0t64",
  "libatk1.0-0t64",
  "libatspi2.0-0t64",
  "libcairo2",
  "libcups2t64",
  "libdbus-1-3",
  "libdrm2",
  "libgbm1",
  "libglib2.0-0t64",
  "libnspr4",
  "libnss3",
  "libpango-1.0-0",
  "libx11-6",
  "libxcb1",
  "libxcomposite1",
  "libxdamage1",
  "libxext6",
  "libxfixes3",
  "libxkbcommon0",
  "libxrandr2",
];

const BASE_TOOLS = [
  "@eslint-community/eslint-plugin-eslint-comments",
  "@eslint/js",
  "@vitest/coverage-v8",
  "@vitest/eslint-plugin",
  "dependency-cruiser",
  "eslint",
  "knip",
  "prettier",
  "secretlint",
  "typescript",
  "typescript-eslint",
  "vitest",
  "webtops",
];
/** Astro and web-app keep laws off, so they install neither secretlint nor knip. */
const BASE_TOOLS_WITHOUT_LAWS = BASE_TOOLS.filter((tool) => !["knip", "secretlint"].includes(tool));
const PACKAGE_TOOLS = ["@arethetypeswrong/cli", "publint"];
const REACT_TOOLS = ["eslint-plugin-jsx-a11y-x", "stylelint"];
const HOOKS_TOOLS = ["eslint-plugin-react-hooks"];
const TOOLS: Record<Class, readonly string[]> = {
  "ts-library": [...BASE_TOOLS, ...PACKAGE_TOOLS],
  "ui-components": [
    ...BASE_TOOLS_WITHOUT_LAWS,
    ...PACKAGE_TOOLS,
    ...REACT_TOOLS,
    ...HOOKS_TOOLS,
    "@playwright/test",
  ],
  "astro-site": [
    ...BASE_TOOLS_WITHOUT_LAWS,
    ...REACT_TOOLS,
    "@astrojs/check",
    "astro",
    "eslint-plugin-astro",
    "@playwright/test",
    "postcss-html",
  ],
  "web-app": [...BASE_TOOLS_WITHOUT_LAWS, ...REACT_TOOLS, ...HOOKS_TOOLS, "@playwright/test"],
  "node-service": BASE_TOOLS,
  cli: BASE_TOOLS,
  "workspace-root": ["webtops"],
};
const NEEDS_PLAYWRIGHT: Record<Class, boolean> = {
  "ts-library": false,
  "ui-components": true,
  "astro-site": true,
  "web-app": true,
  "node-service": false,
  cli: false,
  "workspace-root": false,
};
const FILES_FOR = (className: Class): string[] =>
  [...FILES, ...(NEEDS_PLAYWRIGHT[className] ? PLAYWRIGHT_FILES : [])].sort();

function initInto(
  className: string,
  files: Record<string, string> = {},
): { dir: string; out: ReturnType<typeof runInit> } {
  const dir = tempDir();
  for (const [name, text] of Object.entries(files)) put(dir, name, text);
  return { dir, out: runInit({ className, dir, force: false }) };
}

function read(dir: string, relative: string): string {
  return readFileSync(join(dir, relative), "utf8");
}

function syntaxErrors(source: string, fileName: string): number {
  const result = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: { allowJs: true, module: ts.ModuleKind.ESNext },
  });
  return result.diagnostics?.length ?? 0;
}

const WORKFLOW = ".github/workflows/web-tops.yml";
/** The actions/setup-node release the workflow pins, read from its tag on 2026-11-17. */
const SETUP_NODE = "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1";
const CACHE_ACTION = "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9";

const keysOf = (node: unknown): string[] => Object.keys(node ?? {});
const actionRefs = (text: string): string[] =>
  [...text.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1] ?? "");
const runLines = (text: string): string[] =>
  text.split("\n").filter((line) => /^\s*-?\s*run:/.test(line));

/** The layers whose lines and Verification names the AGENTS section keeps only while the config enables them. */
const LINE_FOR: Record<string, string> = {
  crap: "- CRAP cap ≤",
  mutation: "- Unexplained mutation survivors ≤",
  rendered: "- JS per page or route ≤",
};
const NAME_FOR: Record<string, string> = {
  crap: "CRAP",
  mutation: "mutation",
  package_exports: "package export checks",
  size_limit: "size limits",
  html_validate: "HTML validation",
  axe: "accessibility checks",
  rendered: "rendered checks",
  themes: "theme checks",
  laws: "the laws",
};
const LAWS_NOTE =
  "Law IDs name the rule; while laws is disabled, these are checked in review, not by the gate.";
const verifies = (text: string): string => /It runs (.+?)\. Running/s.exec(text)?.[1] ?? "";

describe.each(CLASSES)("webtops init --class %s", (className) => {
  const { dir, out } = initInto(className, {
    "package.json": JSON.stringify({ name: "@example/subject", version: "1.2.3" }),
  });
  const config: unknown = parse(read(dir, "web-tops.yaml"));
  const expectedFiles = FILES_FOR(className);

  it("succeeds and writes the section 4 drop-in set, no baseline, no stryker file", () => {
    expect(out.code).toBe(0);
    expect([...snapshot(dir).keys()].filter((p) => p !== "package.json")).toEqual(expectedFiles);
  });

  it("writes the identity, the floors and enforce hard", () => {
    const floors = FLOORS[className];
    expect(at(config, "protocol")).toBe(PROTOCOL);
    expect(at(config, "class")).toBe(className);
    expect(at(config, "package")).toBe("@example/subject");
    expect(at(config, "version")).toBe("1.2.3");
    expect(at(config, "enforce")).toBe("hard");
    expect(at(config, "exemption")).toBeUndefined();
    expect(at(config, "gates", "hygiene", "format")).toEqual({ tool: "prettier" });
    expect(at(config, "toolchain", "typescript")).toBe("6.0.3");
    expect(at(config, "gates", "coverage", "lines_floor")).toBe(floors.coverage);
    expect(at(config, "gates", "crap", "cap")).toBe(floors.crap);
    expect(at(config, "gates", "mutation", "unexplained_survivors_max")).toBe(floors.survivors);
  });

  it("disables exactly the unmapped layers, each with a reason that names why", () => {
    const expected = DISABLED[className];
    for (const [layer, path] of Object.entries(PATH)) {
      const node = at(config, ...path);
      const why = expected[layer];
      if (why === undefined) {
        expect(at(node, "enabled"), layer).not.toBe(false);
        continue;
      }
      expect(at(node, "enabled"), layer).toBe(false);
      expect(at(node, "reason"), layer).toMatch(WHY[why]);
    }
  });

  it("selects the default laws, and writes laws.select rather than the 0.2.0 laws.enable", () => {
    expect(at(config, "laws", "select")).toBe("default");
    expect(at(config, "laws", "enable")).toBeUndefined();
  });

  it("switches off nothing a hard config forbids: only crap, mutation, build output, laws or unmapped layers", () => {
    const off = Object.keys(DISABLED[className]);
    for (const layer of off) {
      expect([
        "stylelint",
        "crap",
        "mutation",
        "package_exports",
        "size_limit",
        "html_validate",
        "axe",
        "rendered",
        "themes",
        "laws",
      ]).toContain(layer);
    }
    for (const mappedGate of ["eslint", "audit", "format"]) {
      expect(at(config, "gates", "hygiene", mappedGate, "enabled"), mappedGate).not.toBe(false);
    }
    expect(at(config, "gates", "tests", "enabled")).not.toBe(false);
    expect(at(config, "gates", "coverage", "enabled")).not.toBe(false);
  });

  it("writes no placeholder that is still unreplaced", () => {
    for (const [path, text] of snapshot(dir)) {
      expect(text, path).not.toMatch(/\{[A-Z][A-Z_]+\}/);
    }
  });

  it("fills the AGENTS section from the template with this class's numbers", () => {
    const text = read(dir, "AGENTS.md");
    const floors = FLOORS[className];
    expect(text).toContain(`**Class:** \`${className}\``);
    expect(text).toContain("**Package:** `@example/subject`");
    expect(text).toContain("**Enforce:** `hard`");
    expect(text).toContain(`**Protocol:** Web-TOPS ${PROTOCOL}`);
    for (const [, version] of text.matchAll(/Web-TOPS (\d+\.\d+\.\d+)/g)) {
      expect(version, "every protocol version in the section").toBe(PROTOCOL);
    }
    expect(text).toContain(`Line coverage ≥ \`${String(floors.coverage)}%\``);
  });

  it("names only commands this kit has, and no ratchet line under enforce hard", () => {
    const text = read(dir, "AGENTS.md");
    expect(text).not.toContain("laws run");
    expect(text).not.toContain("Under `ratchet`");
    for (const command of ["check", "gate", "report --format text"]) {
      expect(text).toContain(`bunx webtops ${command}`);
    }
  });

  it("says the law IDs are checked in review exactly when laws is off", () => {
    expect(read(dir, "AGENTS.md").includes(LAWS_NOTE)).toBe(
      DISABLED[className]["laws"] !== undefined,
    );
  });

  it("keeps a floor line only while the config enables the layer behind it", () => {
    const text = read(dir, "AGENTS.md");
    for (const [layer, phrase] of Object.entries(LINE_FOR)) {
      expect(text.includes(phrase), layer).toBe(DISABLED[className][layer] === undefined);
    }
  });

  it("lists in the Verification line the layers the written config enables, and no other", () => {
    const sentence = verifies(read(dir, "AGENTS.md"));
    if (className === "workspace-root") {
      expect(sentence).toBe(
        "each member's gate once: one install at the root, then every member in-process under its own class profile",
      );
      return;
    }
    for (const [layer, name] of Object.entries(NAME_FOR)) {
      expect(sentence.includes(name), layer).toBe(DISABLED[className][layer] === undefined);
    }
    expect(sentence).toContain("tests with coverage");
    expect(sentence.includes("astro check")).toBe(className === "astro-site");
  });

  it("writes the conductor note only for a workspace root", () => {
    const note =
      "**Workspace root:** this config delegates to the member packages listed in `package.json`; run `bunx webtops gate` here to install once at the root and judge every member in-process. Each member keeps its own config, baseline and ratchet.";
    expect(read(dir, "AGENTS.md").includes(note)).toBe(className === "workspace-root");
  });

  it("writes a tsconfig.strict.json that only extends the preset, which carries every W-04 flag", () => {
    expect(JSON.parse(read(dir, "tsconfig.strict.json"))).toEqual({
      extends: "@hedronite/web-tops/tsconfig/strict.json",
    });
    const tsconfig: unknown = JSON.parse(
      readFileSync(join(root, "src/presets/tsconfig/strict.json"), "utf8"),
    );
    for (const flag of [
      "strict",
      "noUncheckedIndexedAccess",
      "exactOptionalPropertyTypes",
      "noImplicitOverride",
      "noFallthroughCasesInSwitch",
      "verbatimModuleSyntax",
      "isolatedModules",
      "erasableSyntaxOnly",
    ]) {
      expect(at(tsconfig, "compilerOptions", flag), flag).toBe(true);
    }
  });

  it("writes an eslint.config.js that parses and only names this class's variant", () => {
    const source = read(dir, "eslint.config.js");
    expect(syntaxErrors(source, "eslint.config.js")).toBe(0);
    expect(source).toContain('from "@hedronite/web-tops/eslint"');
    expect(source).toContain(`variant: "${VARIANT[className]}"`);
    expect(source).not.toContain("eslint-plugin-");
    expect(source).not.toContain("strictTypeChecked");
  });

  it("writes a dependency-cruiser config that parses and takes its rules from the preset", () => {
    const source = read(dir, ".dependency-cruiser.cjs");
    expect(syntaxErrors(source, ".dependency-cruiser.cjs")).toBe(0);
    expect(source).toContain('require("@hedronite/web-tops/depcruise")');
    expect(source).not.toContain("no-circular");
  });

  it("writes a stylelint config that parses and takes its rules from the preset", () => {
    const source = read(dir, "stylelint.config.js");
    expect(syntaxErrors(source, "stylelint.config.js")).toBe(0);
    expect(source).toContain('from "@hedronite/web-tops/stylelint"');
  });

  it("writes web-tops.lock with exactly this class's tools at the kit's exact versions", () => {
    const lock = parseLock(read(dir, "web-tops.lock"));
    expect(lock.ok).toBe(true);
    if (!lock.ok) return;
    expect(Object.keys(lock.lock).sort()).toEqual([...TOOLS[className], "node"].sort());
    expect(lock.lock["node"]).toBe(NODE_RANGE);
    for (const [tool, version] of Object.entries(lock.lock).filter(([tool]) => tool !== "node")) {
      expect(version, tool).toBe(tool === "webtops" ? pkg.version : Reflect.get(TOOL_PINS, tool));
    }
  });

  it("leaves node out of the install line, because bun does not install it", () => {
    expect(out.install.some((entry) => entry.startsWith("node@"))).toBe(false);
  });

  it("writes the section 11 workflow: the gate job alone, minimal permissions, no schedule or release", () => {
    const text = read(dir, WORKFLOW);
    const workflow: unknown = parse(text);
    expect(at(workflow, "permissions")).toEqual({ contents: "read" });
    expect(keysOf(at(workflow, "jobs"))).toEqual(["gate"]);
    expect(keysOf(at(workflow, "on"))).toEqual(["push", "pull_request"]);
    expect(text).not.toMatch(/nightly|release-verify|law-diff|max-tier [23]/);
    expect(text.match(/fetch-depth: 0/g)?.length).toBe(1);
    expect(text).toContain("bunx webtops gate --max-tier 1");
  });

  it("pins every action by SHA, and sets up Node before Bun installs", () => {
    const text = read(dir, WORKFLOW);
    const actions = ["actions/checkout", "actions/setup-node", "oven-sh/setup-bun"];
    if (NEEDS_PLAYWRIGHT[className]) actions.push("actions/cache");
    expect(actionRefs(text).map((ref) => ref.split("@")[0])).toEqual(actions);
    expect(actionRefs(text)).toContain(SETUP_NODE);
    for (const ref of actionRefs(text)) expect(ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    expect(text.indexOf("setup-node")).toBeLessThan(text.indexOf("setup-bun"));
    expect(text.indexOf("setup-bun")).toBeLessThan(text.indexOf("bun install --frozen-lockfile"));
  });

  it("gives setup-node the one exact Node from pins.ts, never the range", () => {
    const text = read(dir, WORKFLOW);
    expect(text).toContain(`node-version: "${NODE_CI}"`);
    expect(text).not.toContain("||");
    const steps: unknown = at(parse(text), "jobs", "gate", "steps");
    const nodeStep: unknown = Array.isArray(steps)
      ? steps.find((step) => at(step, "with", "node-version") !== undefined)
      : undefined;
    expect(at(nodeStep, "with", "node-version")).toBe(NODE_CI);
  });

  it("runs the gate through webtops alone, with Playwright browsers only where the class needs them", () => {
    const text = read(dir, WORKFLOW);
    expect(text).toContain("bun install --frozen-lockfile");
    for (const line of runLines(text)) {
      expect(line, "a run step beside the gate").not.toMatch(
        /\b(eslint|tsc|vitest|stylelint|prettier|depcruise|publint|attw)\b/,
      );
    }
    expect(text.includes("playwright install")).toBe(NEEDS_PLAYWRIGHT[className]);
  });

  it(
    "writes the Playwright apt script and package list only for a browser class",
    () => {
      const files = snapshot(dir);
      expect(files.has(".github/playwright-deps.sh")).toBe(NEEDS_PLAYWRIGHT[className]);
      expect(files.has(".github/playwright-deps.txt")).toBe(NEEDS_PLAYWRIGHT[className]);
      if (!NEEDS_PLAYWRIGHT[className]) return;
      const script = read(dir, ".github/playwright-deps.sh");
      const list = read(dir, ".github/playwright-deps.txt");
      expect(script).toBe(readFileSync(join(root, ".github/playwright-deps.sh"), "utf8"));
      expect(list).toBe(readFileSync(join(root, ".github/playwright-deps.txt"), "utf8"));
      expect(list.trimEnd().split("\n")).toEqual(PLAYWRIGHT_PACKAGES);
      expect(new Set(list.trimEnd().split("\n")).size).toBe(PLAYWRIGHT_PACKAGES.length);
      expect(
        spawnSync("bash", ["-n", join(dir, ".github/playwright-deps.sh")], { encoding: "utf8" })
          .status,
      ).toBe(0);
    },
    REAL_TOOL_TIMEOUT,
  );

  it("renders the cache, apt script and plain Chromium steps only for a browser class, in order", () => {
    const text = read(dir, WORKFLOW);
    const browser = NEEDS_PLAYWRIGHT[className];
    expect(text.includes("--with-deps")).toBe(false);
    expect(text.includes("actions/cache@")).toBe(browser);
    expect(text.includes("bash .github/playwright-deps.sh")).toBe(browser);
    expect(text.includes("bunx playwright install chromium")).toBe(browser);
    expect(text).not.toMatch(/^\s*(- )?(if|defaults|shell|env):/m);
    if (!browser) return;
    expect(text).toContain(`      - uses: ${CACHE_ACTION} # v6.1.0\n`);
    expect(text).toContain("          path: ~/.cache/playwright-apt\n");
    expect(text).toContain(
      "          key: ${{ runner.os }}-playwright-deps-${{ hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh') }}\n",
    );
    expect(text).toContain("            ${{ runner.os }}-playwright-deps-\n");
    const order = [
      "actions/cache@",
      "bash .github/playwright-deps.sh",
      "bunx playwright install chromium",
      "bunx webtops gate",
    ];
    const places = order.map((marker) => text.indexOf(marker));
    expect(
      places.every(
        (place, index) => place >= 0 && (index === 0 || (places[index - 1] ?? 0) < place),
      ),
    ).toBe(true);
  });
});

const GEN_CACHE_BLOCK =
  "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0\n" +
  "        with:\n" +
  "          path: ~/.cache/playwright-apt\n" +
  "          key: ${{ runner.os }}-playwright-deps-${{ hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh') }}\n" +
  "          restore-keys: |\n" +
  "            ${{ runner.os }}-playwright-deps-\n";
const GEN_APT = "      - run: bash .github/playwright-deps.sh\n";
const GEN_BROWSER = "      - run: bunx playwright install chromium\n";
const GEN_GATE = "      - run: bunx webtops gate --max-tier 1\n";
const GEN_TRAP =
  /--with-deps|^\s*(?:- )?(?:if|defaults|shell|env):|GITHUB_ENV|GITHUB_PATH|BASH_ENV/mu;
const genOrder = [
  "actions/cache@",
  "bash .github/playwright-deps.sh",
  "bunx playwright install chromium",
  "bunx webtops gate",
];
const genOrdered = (text: string): boolean => {
  const places = genOrder.map((marker) => text.indexOf(marker));
  return places.every(
    (place, index) => place >= 0 && (index === 0 || (places[index - 1] ?? 0) < place),
  );
};
const genAptOk = (text: string): boolean =>
  text.includes(GEN_CACHE_BLOCK) &&
  text.includes(GEN_APT) &&
  text.includes(GEN_BROWSER) &&
  genOrdered(text);
const genNonPlaywrightOk = (text: string): boolean =>
  !/actions\/cache@|playwright-deps\.sh|playwright install/u.test(text);
const genPlaywrightFault = (text: string): string[] => (genAptOk(text) ? [] : ["apt"]);
const genNonPlaywrightFault = (text: string): string[] =>
  genNonPlaywrightOk(text) ? [] : ["unexpected"];
const genAptFaults = (text: string, playwright: boolean): string[] => {
  if (GEN_TRAP.test(text)) return ["trap"];
  return playwright ? genPlaywrightFault(text) : genNonPlaywrightFault(text);
};

describe("webtops init P5b red plants over the generated workflow", () => {
  const webApp = initInto("web-app", {
    "package.json": JSON.stringify({ name: "p", version: "1.0.0" }),
  });
  const tsLibrary = initInto("ts-library", {
    "package.json": JSON.stringify({ name: "p", version: "1.0.0" }),
  });
  const webAppText = read(webApp.dir, WORKFLOW);
  const tsText = read(tsLibrary.dir, WORKFLOW);

  it("passes the generated playwright and non-playwright workflows as they are", () => {
    expect(genAptFaults(webAppText, true)).toEqual([]);
    expect(genAptFaults(tsText, false)).toEqual([]);
    expect(webAppText).not.toContain("--with-deps");
  });

  it.each([
    ["the cache step is missing", GEN_CACHE_BLOCK, "", ["apt"]],
    ["the apt step is missing", GEN_APT, "", ["apt"]],
    [
      "the apt step moves after the browser install",
      GEN_APT + GEN_BROWSER,
      GEN_BROWSER + GEN_APT,
      ["apt"],
    ],
    ["the cache action is unpinned", CACHE_ACTION, "actions/cache@v6", ["apt"]],
    [
      "the cache path is wrong",
      "          path: ~/.cache/playwright-apt\n",
      "          path: ~/other-apt\n",
      ["apt"],
    ],
    [
      "the cache key is wrong",
      "hashFiles('.github/playwright-deps.txt', '.github/playwright-deps.sh')",
      "hashFiles('.github/playwright-deps.txt')",
      ["apt"],
    ],
    [
      "the restore key is wrong",
      "            ${{ runner.os }}-playwright-deps-\n",
      "            ${{ runner.os }}-other-\n",
      ["apt"],
    ],
    [
      "--with-deps is reintroduced",
      GEN_BROWSER,
      "      - run: bunx playwright install --with-deps chromium\n",
      ["trap"],
    ],
    [
      "an extra if: is added",
      "      - uses: actions/cache@",
      "      - if: always()\n        uses: actions/cache@",
      ["trap"],
    ],
    [
      "defaults.run adds a shell",
      "jobs:\n",
      "defaults:\n  run:\n    shell: bash\njobs:\n",
      ["trap"],
    ],
    [
      "a step env is added",
      GEN_APT,
      "      - env:\n          BASH_ENV: trap.sh\n        run: bash .github/playwright-deps.sh\n",
      ["trap"],
    ],
    [
      "GITHUB_ENV is written",
      GEN_APT,
      '      - run: echo "BASH_ENV=trap.sh" >> "$GITHUB_ENV"\n',
      ["trap"],
    ],
  ])("goes red on a playwright class when %s", (_name, from, to, faults) => {
    expect(webAppText.split(from)).toHaveLength(2);
    expect(
      genAptFaults(
        webAppText.replace(from, () => to),
        true,
      ),
    ).toEqual(faults);
  });

  it.each([
    ["the cache step appears", GEN_GATE, GEN_CACHE_BLOCK + GEN_GATE],
    ["the apt step appears", GEN_GATE, GEN_APT + GEN_GATE],
    ["the browser install appears", GEN_GATE, GEN_BROWSER + GEN_GATE],
  ])("goes red on a non-playwright class when %s", (_name, from, to) => {
    expect(tsText.split(from)).toHaveLength(2);
    expect(
      genAptFaults(
        tsText.replace(from, () => to),
        false,
      ),
    ).toEqual(["unexpected"]);
  });
});

describe("webtops init, inputs", () => {
  it("falls back to the directory name and version 0.0.0 without a package.json", () => {
    const { dir } = initInto("ts-library");
    const config: unknown = parse(read(dir, "web-tops.yaml"));
    expect(at(config, "package")).toBe(basename(dir));
    expect(at(config, "version")).toBe("0.0.0");
  });

  it("falls back to the directory name when package.json has no usable name", () => {
    const { dir } = initInto("ts-library", { "package.json": JSON.stringify({ name: 7 }) });
    expect(at(parse(read(dir, "web-tops.yaml")), "package")).toBe(basename(dir));
  });

  it("falls back to the directory name when package.json is not JSON", () => {
    const { dir } = initInto("ts-library", { "package.json": "{ nope" });
    expect(at(parse(read(dir, "web-tops.yaml")), "package")).toBe(basename(dir));
  });

  it("writes the same bytes into two directories given the same inputs", () => {
    const meta = { "package.json": JSON.stringify({ name: "same", version: "1.0.0" }) };
    for (const className of CLASSES) {
      const a = initInto(className, meta);
      const b = initInto(className, meta);
      expect(snapshot(a.dir), className).toEqual(snapshot(b.dir));
    }
  });
});

describe("webtops init, refusals", () => {
  it("refuses a second run with exit 4 and leaves every file byte for byte as it was", () => {
    const { dir } = initInto("web-app");
    const before = snapshot(dir);
    const again = runInit({ className: "web-app", dir, force: false });
    expect(again.code).toBe(4);
    expect(again.written).toEqual([]);
    expect(again.problems.join("\n")).toContain("web-tops.yaml");
    expect(snapshot(dir)).toEqual(before);
  });

  it("refuses the whole run, writing nothing, when one target already exists", () => {
    const { dir, out } = initInto("ts-library", { "eslint.config.js": "// mine\n" });
    expect(out.code).toBe(4);
    expect(snapshot(dir)).toEqual(new Map([["eslint.config.js", "// mine\n"]]));
  });

  it("--force overwrites the generated files", () => {
    const { dir } = initInto("ts-library");
    put(dir, "eslint.config.js", "// edited\n");
    const forced = runInit({ className: "ts-library", dir, force: true });
    expect(forced.code).toBe(0);
    expect(read(dir, "eslint.config.js")).toContain("eslintPreset");
  });

  it.each(["config-only", "bogus", ""])(
    "exits 2 and writes nothing for the class %j",
    (className) => {
      const { dir, out } = initInto(className);
      expect(out.code).toBe(2);
      expect(snapshot(dir).size).toBe(0);
    },
  );

  it("exits 2 and writes nothing when no class is given", () => {
    const dir = tempDir();
    const out = runInit({ className: undefined, dir, force: false });
    expect(out.code).toBe(2);
    expect(snapshot(dir).size).toBe(0);
  });

  it("exits 3 when the directory cannot be written", () => {
    const out = runInit({
      className: "ts-library",
      dir: join(tempDir(), "missing", "deeper"),
      force: false,
    });
    expect(out.code).toBe(3);
  });
});

describe("webtops init, baseline", () => {
  it("never writes .web-tops/baseline.json, with or without --force", () => {
    for (const force of [false, true]) {
      const dir = tempDir();
      expect(runInit({ className: "web-app", dir, force }).code).toBe(0);
      expect([...snapshot(dir).keys()].some((p) => p.startsWith(".web-tops"))).toBe(false);
    }
  });

  it("leaves an existing baseline untouched under --force", () => {
    const { dir } = initInto("ts-library", { ".web-tops/baseline.json": '{"kept":true}\n' });
    expect(runInit({ className: "ts-library", dir, force: true }).code).toBe(0);
    expect(read(dir, ".web-tops/baseline.json")).toBe('{"kept":true}\n');
  });
});

describe("webtops init, AGENTS.md", () => {
  const outside =
    "# Mine\n\nKeep me.\n\n<!-- web-tops:begin -->\nold\n<!-- web-tops:end -->\n\nAlso me";

  it("replaces only the marked block of an existing file when forced, keeping the rest exactly", () => {
    const { dir } = initInto("ts-library", { "AGENTS.md": outside });
    expect(runInit({ className: "ts-library", dir, force: true }).code).toBe(0);
    const text = read(dir, "AGENTS.md");
    expect(text.startsWith("# Mine\n\nKeep me.\n\n<!-- web-tops:begin -->")).toBe(true);
    expect(text.endsWith("<!-- web-tops:end -->\n\nAlso me")).toBe(true);
    expect(text).toContain("**Class:** `ts-library`");
    expect(text).not.toContain("\nold\n");
  });

  it("refuses to replace a differing block without --force and does not touch the file", () => {
    const dir = tempDir();
    put(dir, "AGENTS.md", outside);
    const out = runInit({ className: "ts-library", dir, force: false });
    expect(out.code).toBe(4);
    expect(read(dir, "AGENTS.md")).toBe(outside);
    expect(snapshot(dir).size).toBe(1);
  });

  it("appends a marked block to an AGENTS.md without markers, with no --force", () => {
    const dir = tempDir();
    put(dir, "AGENTS.md", "# Existing\n");
    expect(runInit({ className: "ts-library", dir, force: false }).code).toBe(0);
    const text = read(dir, "AGENTS.md");
    expect(text.startsWith("# Existing\n")).toBe(true);
    expect(text.match(/<!-- web-tops:begin -->/g)?.length).toBe(1);
  });

  it("refuses an AGENTS.md whose markers are unbalanced, writing nothing", () => {
    const dir = tempDir();
    put(dir, "AGENTS.md", "<!-- web-tops:begin -->\nnever closed\n");
    expect(runInit({ className: "ts-library", dir, force: true }).code).toBe(4);
    expect(snapshot(dir).size).toBe(1);
  });
});

describe("webtops init, astro check follows the project", () => {
  const withAstro = (where: "dependencies" | "devDependencies" | "peerDependencies") =>
    JSON.stringify({ name: "p", version: "1.0.0", [where]: { astro: "7.4.12" } });
  const astroCheck = (dir: string): unknown =>
    at(parse(read(dir, "web-tops.yaml")), "gates", "hygiene", "astro_check");
  const locked = (dir: string): string[] => {
    const lock = parseLock(read(dir, "web-tops.lock"));
    return lock.ok ? Object.keys(lock.lock) : [];
  };

  it.each(["astro-site"] as const)(
    "%s always runs it, with or without astro in package.json",
    (className) => {
      for (const files of [{}, { "package.json": withAstro("dependencies") }]) {
        const { dir } = initInto(className, files);
        expect(at(astroCheck(dir), "enabled")).not.toBe(false);
        expect(locked(dir)).toEqual(expect.arrayContaining(["astro", "@astrojs/check"]));
      }
    },
  );

  it.each(["ui-components", "web-app"] as const)(
    "%s runs it only when astro is a dependency, a dev dependency or a peer",
    (className) => {
      for (const where of ["dependencies", "devDependencies", "peerDependencies"] as const) {
        const { dir } = initInto(className, { "package.json": withAstro(where) });
        expect(at(astroCheck(dir), "enabled"), where).not.toBe(false);
        expect(locked(dir), where).toEqual(expect.arrayContaining(["astro", "@astrojs/check"]));
      }
    },
  );

  it.each(["ui-components", "web-app"] as const)(
    "%s without astro writes it off, with a reason, and locks no astro",
    (className) => {
      for (const files of [
        {},
        { "package.json": JSON.stringify({ name: "p", dependencies: { react: "19.0.0" } }) },
        { "package.json": "{ nope" },
      ]) {
        const { dir } = initInto(className, files);
        expect(at(astroCheck(dir), "enabled")).toBe(false);
        expect(at(astroCheck(dir), "reason")).toMatch(/^not mapped for class: \S/);
        expect(locked(dir)).not.toContain("astro");
        expect(locked(dir)).not.toContain("@astrojs/check");
      }
    },
  );

  it.each(["ts-library", "node-service"] as const)(
    "%s never runs it, even with astro in package.json",
    (className) => {
      const { dir } = initInto(className, { "package.json": withAstro("dependencies") });
      expect(at(astroCheck(dir), "enabled")).toBe(false);
      expect(at(astroCheck(dir), "reason")).toMatch(/^not mapped for class: \S/);
      expect(locked(dir)).not.toContain("astro");
    },
  );

  it("an astro project passes check, with the step on or off", () => {
    for (const className of ["ui-components", "web-app"] as const) {
      for (const files of [{}, { "package.json": withAstro("dependencies") }]) {
        const { dir } = initInto(className, files);
        expect(checkConfigFile(join(dir, "web-tops.yaml")).ok).toBe(true);
      }
    }
  });
});

describe("webtops init, AGENTS.md blocks that already exist", () => {
  const BEGIN = "<!-- web-tops:begin -->";
  const END = "<!-- web-tops:end -->";

  it.each([
    ["an empty pair", `intro\n${BEGIN}${END}\nnotes`],
    ["an empty pair on two lines", `intro\r\n${BEGIN}\r\n${END}\r\nnotes`],
    ["a whitespace-only pair", `${BEGIN}\n \t \n${END}`],
  ])("fills %s without --force and keeps the text around it", (_name, existing) => {
    const dir = tempDir();
    put(dir, "AGENTS.md", existing);
    const out = runInit({ className: "ts-library", dir, force: false });
    expect(out.code, out.problems.join()).toBe(0);
    const text = read(dir, "AGENTS.md");
    expect(text.startsWith(existing.slice(0, existing.indexOf(BEGIN) + BEGIN.length))).toBe(true);
    expect(text.endsWith(existing.slice(existing.indexOf(END)))).toBe(true);
    expect(text).toContain("**Class:** `ts-library`");
  });

  it("succeeds when the block is already exactly what init writes, and leaves AGENTS.md alone", () => {
    const { dir } = initInto("ts-library", { "package.json": '{"name":"p","version":"1.0.0"}' });
    const before = read(dir, "AGENTS.md");
    for (const file of [
      "web-tops.yaml",
      "web-tops.lock",
      "tsconfig.strict.json",
      "eslint.config.js",
      "stylelint.config.js",
      ".dependency-cruiser.cjs",
      ".github/workflows/web-tops.yml",
      ".prettierignore",
      ".secretlintrc.json",
      "knip.json",
    ]) {
      rmSync(join(dir, file));
    }
    const again = runInit({ className: "ts-library", dir, force: false });
    expect(again.code, again.problems.join()).toBe(0);
    expect(again.written).not.toContain("AGENTS.md");
    expect(read(dir, "AGENTS.md")).toBe(before);
    expect(snapshot(dir).has("web-tops.yaml")).toBe(true);
  });

  it("needs --force for a block that differs, and names the file", () => {
    const dir = tempDir();
    put(dir, "AGENTS.md", `${BEGIN}\nsomething else\n${END}\n`);
    const out = runInit({ className: "ts-library", dir, force: false });
    expect(out.code).toBe(4);
    expect(out.problems.join("\n")).toContain("AGENTS.md");
    expect(runInit({ className: "ts-library", dir, force: true }).code).toBe(0);
  });

  it("refuses markers quoted in a fenced code block and says fenced code counts", () => {
    const dir = tempDir();
    put(
      dir,
      "AGENTS.md",
      `Usage:\n\n\`\`\`md\n${BEGIN}\n${END}\n\`\`\`\n\n${BEGIN}\nold\n${END}\n`,
    );
    const out = runInit({ className: "ts-library", dir, force: true });
    expect(out.code).toBe(4);
    expect(out.problems.join("\n")).toContain("fenced");
    expect(snapshot(dir).size).toBe(1);
  });
});

describe("the AGENTS template init renders", () => {
  it("keeps its markers and its placeholders, the protocol among them", () => {
    const text = readFileSync(join(root, "config/AGENTS.md.tmpl"), "utf8");
    expect(text.match(/<!-- web-tops:begin -->/g)?.length).toBe(1);
    expect(text.match(/<!-- web-tops:end -->/g)?.length).toBe(1);
    for (const name of [
      "CLASS",
      "PROTOCOL",
      "PACKAGE",
      "ENFORCE",
      "COVERAGE_FLOOR",
      "CRAP_LINE",
      "SURVIVORS_LINE",
      "BUDGET_LINE",
      "VERIFIES",
      "LAWS_NOTE",
    ]) {
      expect(text, name).toContain(`{${name}}`);
    }
  });
});
