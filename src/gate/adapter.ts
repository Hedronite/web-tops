import { mapsStep, profileFor } from "../config/profiles.ts";
import { exemptSelectors } from "../config/rendered.ts";
import { requiredLayers } from "../config/required.ts";
import { coverageScopeOf, testsScopeOf } from "../config/scope-defaults.ts";
import { LAYER_IDS } from "../config/report.ts";
import type { LayerKey, Profile, Project } from "../config/profiles.ts";
import type { SizeLimitLayer, Switch, ThemesLayer, WebTopsConfig } from "../config/types.ts";
import {
  HYGIENE_STEPS,
  type AuditLevel,
  type BudgetsSettings,
  type BuildSettings,
  type CoverageSettings,
  type CrapSettings,
  type GateConfig,
  type HygieneSettings,
  type HygieneStep,
  type MutationSettings,
  type RenderedSettings,
  type SizeLimitSettings,
  type ThemesSettings,
  type TestsSettings,
  type Toggle,
} from "./types.ts";

type Gates = NonNullable<WebTopsConfig["gates"]>;
type HygieneConfig = NonNullable<Gates["hygiene"]>;
type CoverageConfig = NonNullable<Gates["coverage"]>;

/** A switch the config turned off, with its reason; an absent or enabled switch needs no entry. */
function off(entry: Switch | undefined): Toggle | undefined {
  return entry?.enabled === false
    ? { enabled: false, reason: entry.reason ?? "disabled in web-tops.yaml" }
    : undefined;
}

/** The `layers.*` keys that build output stands for (WEB_TOPS.md section 7); `package_exports` runs inside gate 1. */
const BUILD_OUTPUT_KEYS: readonly LayerKey[] = [
  "size_limit",
  "html_validate",
  "axe",
  "rendered",
  "themes",
];

/** The gates whose `enabled` switch is `gates.<id>.enabled`. */
const GATE_SWITCHES = ["hygiene", "tests", "coverage", "crap", "mutation"] as const;

function mappedBuildKeys(config: WebTopsConfig): LayerKey[] {
  const mapped = profileFor(config.class)?.layers ?? [];
  return BUILD_OUTPUT_KEYS.filter((key) => mapped.includes(key));
}

const sizeLimitEntry = (config: WebTopsConfig, project: Project): Switch | undefined =>
  privateSkip(config.layers?.size_limit, project) ?? config.layers?.size_limit;

function layerEntry(config: WebTopsConfig, key: LayerKey, project: Project): Switch | undefined {
  return key === "size_limit" ? sizeLimitEntry(config, project) : config.layers?.[key];
}

const SUB_LAYER_IDS: readonly (readonly [LayerKey, string])[] = [
  ["size_limit", "size-limit"],
  ["html_validate", "html"],
  ["axe", "axe"],
  ["rendered", "rendered"],
  ["themes", "themes"],
];

function subLayersOf(config: WebTopsConfig, project: Project): Record<string, Toggle> {
  return Object.fromEntries(
    SUB_LAYER_IDS.flatMap(([key, id]) => {
      const toggle = off(layerEntry(config, key, project));
      return toggle === undefined ? [] : [[id, toggle]];
    }),
  );
}

function subLayerSettings(
  config: WebTopsConfig,
  project: Project,
): { readonly subLayers?: Readonly<Record<string, Toggle>> } {
  const subLayers = subLayersOf(config, project);
  return Object.keys(subLayers).length > 0 ? { subLayers } : {};
}

/** Every mapped build layer is switched off: the reason is the config's, else a generic one. */
function allOff(
  config: WebTopsConfig,
  keys: readonly LayerKey[],
  project: Project,
): Toggle | undefined {
  const entries = keys.map((key) => layerEntry(config, key, project));
  if (!entries.every((entry) => entry?.enabled === false)) {
    return undefined;
  }
  const reason = entries.find((entry) => entry?.reason !== undefined)?.reason;
  return { enabled: false, reason: reason ?? "disabled in web-tops.yaml" };
}

/**
 * Build output is switched off when the class maps none of its layers, or the config switches off every
 * one the class maps. The reason is the config's, else names the class.
 */
function buildOutput(config: WebTopsConfig, project: Project): Toggle | undefined {
  const keys = mappedBuildKeys(config);
  return keys.length === 0
    ? { enabled: false, reason: `class ${config.class} maps no build-output layer` }
    : allOff(config, keys, project);
}

/** Why a step is not mapped: a conditional one (astro_check) says what would map it. */
function unmapped(className: string, step: HygieneStep, conditional: boolean): string {
  return conditional
    ? `class ${className} maps ${step} only when package.json lists astro`
    : `class ${className} does not map ${step}`;
}

function isConditional(profile: Profile | undefined, step: HygieneStep): boolean {
  return profile?.conditionalSteps.some((name) => name === step) ?? false;
}

/** The class and the project map the step; `package_exports` is a layer key, the others are steps. */
function isMapped(profile: Profile | undefined, step: HygieneStep, project: Project): boolean {
  if (profile === undefined) {
    return false;
  }
  return step === "package_exports"
    ? profile.layers.includes("package_exports")
    : mapsStep(profile, step, project);
}

/** `skip_private` on a private package switches the exports check off with its own reason (WEB_TOPS.md section 9). */
function privateSkip(
  layer: { readonly skip_private?: string } | undefined,
  project: Project,
): Switch | undefined {
  if (layer?.skip_private === undefined || project.isPrivate !== true) return undefined;
  return { enabled: false, reason: layer.skip_private };
}

function exportsSwitch(config: WebTopsConfig, project: Project): Switch | undefined {
  const exports = config.layers?.package_exports;
  return privateSkip(exports, project) ?? exports;
}

function stepSwitch(
  config: WebTopsConfig,
  hygiene: HygieneConfig | undefined,
  step: HygieneStep,
  project: Project,
): Switch | undefined {
  return step === "package_exports" ? exportsSwitch(config, project) : hygiene?.[step];
}

/** Off when the class and project do not map the step (`mapsStep`) or the config switches it off. */
function stepToggle(
  config: WebTopsConfig,
  hygiene: HygieneConfig | undefined,
  step: HygieneStep,
  project: Project,
): Toggle | undefined {
  const profile = profileFor(config.class);
  if (isMapped(profile, step, project)) {
    return off(stepSwitch(config, hygiene, step, project));
  }
  return { enabled: false, reason: unmapped(config.class, step, isConditional(profile, step)) };
}

function stepsOf(
  config: WebTopsConfig,
  hygiene: HygieneConfig | undefined,
  project: Project,
): Partial<Record<HygieneStep, Toggle>> {
  return Object.fromEntries(
    HYGIENE_STEPS.flatMap((step) => {
      const toggle = stepToggle(config, hygiene, step, project);
      return toggle === undefined ? [] : [[step, toggle]];
    }),
  );
}

function eslintConfigOf(hygiene: HygieneConfig | undefined): string | undefined {
  return hygiene?.eslint?.config;
}

function formatToolOf(hygiene: HygieneConfig | undefined): "prettier" | "biome" | undefined {
  return hygiene?.format?.tool;
}

function auditLevelOf(hygiene: HygieneConfig | undefined): AuditLevel {
  return hygiene?.audit?.fail_on ?? "high";
}

/** Gate 1 settings from `gates.hygiene` and `layers.package_exports`, resolved against the class and the project. */
function hygieneSettings(config: WebTopsConfig, project: Project): HygieneSettings {
  const hygiene = config.gates?.hygiene;
  const eslintConfig = eslintConfigOf(hygiene);
  const formatTool = formatToolOf(hygiene);
  return {
    steps: stepsOf(config, hygiene, project),
    ...(eslintConfig === undefined ? {} : { eslintConfig }),
    ...(formatTool === undefined ? {} : { formatTool }),
    auditFailOn: auditLevelOf(hygiene),
  };
}

/** The class profile, refusing a class validation should already have refused with no profile. */
function profileOrThrow(config: WebTopsConfig): Profile {
  const profile = profileFor(config.class);
  if (profile === undefined) {
    throw new Error(`class ${config.class} has no launch profile`);
  }
  return profile;
}

/** Gate 3's floor is the config's, else the class profile's (WEB_TOPS.md section 5.2); `check` has already refused a class with no profile. */
function floorFor(config: WebTopsConfig, coverage: CoverageConfig | undefined): number {
  const profile = profileOrThrow(config);
  return coverage?.lines_floor ?? profile.linesFloor;
}

function coverageSettings(config: WebTopsConfig): CoverageSettings {
  const coverage = config.gates?.coverage;
  return { linesFloor: floorFor(config, coverage), ...coverageScopeOf(coverage) };
}

function crapConfig(config: WebTopsConfig): Gates["crap"] {
  return config.gates?.crap;
}

/** The class profile's CRAP cap (section 5.2); `check` has already refused a class with no profile. */
function classCap(config: WebTopsConfig): number {
  return profileOrThrow(config).crapCap;
}

function capOf(config: WebTopsConfig): number {
  return crapConfig(config)?.cap ?? classCap(config);
}

function scopeOf(config: WebTopsConfig): "diff" | "all" {
  return crapConfig(config)?.scope ?? "diff";
}

function nullishOf(config: WebTopsConfig): boolean {
  return crapConfig(config)?.complexity?.nullish_discount ?? true;
}

/** Gate 4's cap is the config's, else the class profile's; the scope is the diff unless the config says all. */
function crapSettings(config: WebTopsConfig): CrapSettings {
  return { cap: capOf(config), scope: scopeOf(config), nullishDiscount: nullishOf(config) };
}

function profileOf(config: WebTopsConfig): Profile {
  return profileOrThrow(config);
}

function mutationOf(config: WebTopsConfig): Gates["mutation"] {
  return config.gates?.mutation;
}

function maxSurvivorsOf(config: WebTopsConfig): number {
  return mutationOf(config)?.unexplained_survivors_max ?? profileOf(config).unexplainedSurvivorsMax;
}

function budgetOf(config: WebTopsConfig): number {
  return mutationOf(config)?.time_budget_minutes ?? profileOf(config).mutationBudgetMinutes;
}

function ledgerSetting(config: WebTopsConfig): { readonly ledger?: string } {
  const ledger = mutationOf(config)?.ledger;
  return ledger === undefined ? {} : { ledger };
}

/** Gate 5: the config's scope, survivors maximum and time budget, else the class profile's (sections 5.2 and 6.4). */
function mutationSettings(config: WebTopsConfig): MutationSettings {
  return {
    scope: mutationOf(config)?.scope ?? "diff",
    maxSurvivors: maxSurvivorsOf(config),
    timeBudgetMinutes: budgetOf(config),
    ...ledgerSetting(config),
  };
}

function testsSettings(config: WebTopsConfig): TestsSettings {
  const tests = config.gates?.tests;
  return { shuffle: tests?.shuffle ?? true, ...testsScopeOf(tests) };
}

function togglesOf(config: WebTopsConfig, project: Project): Record<string, Toggle> {
  const entries: readonly [string, Toggle | undefined][] = [
    ...GATE_SWITCHES.map((id): [string, Toggle | undefined] => [id, off(config.gates?.[id])]),
    ["build-output", buildOutput(config, project)],
    ["laws", off(config.laws)],
  ];
  return Object.fromEntries(
    entries.flatMap(([id, toggle]) => (toggle === undefined ? [] : [[id, toggle]])),
  );
}

function baseOf(config: WebTopsConfig): string | undefined {
  return config.gates?.mutation?.base;
}

/** The built-in layers the class profile does not require (section 3.3); custom layers are always required. */
function optionalOf(config: WebTopsConfig): readonly string[] {
  const profile = profileFor(config.class);
  const required = profile === undefined ? LAYER_IDS : requiredLayers(profile);
  return LAYER_IDS.filter((id) => !required.includes(id));
}

function routesSettings(config: WebTopsConfig): { readonly routes?: readonly string[] } {
  return config.routes === undefined ? {} : { routes: config.routes };
}

function buildSettings(config: WebTopsConfig): { readonly build?: BuildSettings } {
  const raw = config.build;
  if (raw === undefined) return {};
  const dir = raw.dir ?? "dist";
  return { build: { dir, ...(raw.command === undefined ? {} : { command: raw.command }) } };
}

function assignDefined<K extends keyof BudgetsSettings>(
  out: { -readonly [P in K]?: BudgetsSettings[P] },
  key: K,
  value: BudgetsSettings[K],
): void {
  if (value !== undefined) {
    Object.defineProperty(out, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}

function budgetsSettings(config: WebTopsConfig): { readonly budgets?: BudgetsSettings } {
  const b = config.budgets;
  if (b === undefined) return {};
  const out: { -readonly [P in keyof BudgetsSettings]: BudgetsSettings[P] } = {};
  assignDefined(out, "pageJsBytes", b.page_js_bytes);
  assignDefined(out, "staticPageJsBytes", b.static_page_js_bytes);
  assignDefined(out, "routeJsBytes", b.route_js_bytes);
  assignDefined(out, "pages", b.pages);
  assignDefined(out, "routes", b.routes);
  return Object.keys(out).length === 0 ? {} : { budgets: out };
}

function combineEntryMaps(
  budgetEntries: Readonly<Record<string, number>> | undefined,
  layerEntries: Readonly<Record<string, number>> | undefined,
): Readonly<Record<string, number>> | undefined {
  if (budgetEntries === undefined && layerEntries === undefined) return undefined;
  return { ...budgetEntries, ...layerEntries };
}

function mergeEntryBudgets(config: WebTopsConfig): Readonly<Record<string, number>> | undefined {
  return combineEntryMaps(config.budgets?.entries, config.layers?.size_limit?.entries);
}

function layerSkipField(layer: SizeLimitLayer | undefined): { readonly skipPrivate?: string } {
  return layer?.skip_private === undefined ? {} : { skipPrivate: layer.skip_private };
}

function layerDefaultField(layer: SizeLimitLayer | undefined): { readonly defaultBytes?: number } {
  return layer?.default_bytes === undefined ? {} : { defaultBytes: layer.default_bytes };
}

function assembleSizeLimit(
  layer: SizeLimitLayer | undefined,
  entries: Readonly<Record<string, number>> | undefined,
): { readonly sizeLimit?: SizeLimitSettings } {
  const out: SizeLimitSettings = {
    ...layerSkipField(layer),
    ...layerDefaultField(layer),
    ...(entries === undefined ? {} : { entries }),
  };
  return Object.keys(out).length === 0 ? {} : { sizeLimit: out };
}

function sizeLimitSettings(config: WebTopsConfig): { readonly sizeLimit?: SizeLimitSettings } {
  return assembleSizeLimit(config.layers?.size_limit, mergeEntryBudgets(config));
}

type Layers = NonNullable<WebTopsConfig["layers"]>;
const renderedOf = (config: WebTopsConfig): Layers["rendered"] => config.layers?.rendered;
const reducedOf = (raw: Layers["rendered"]): boolean => raw?.reduced_motion === true;
/** A render axis a project never declared stays undeclared in the gate's settings. */
const routesAxis = (raw: Layers["rendered"]): Partial<RenderedSettings> =>
  raw?.routes === undefined ? {} : { routes: raw.routes };
const widthsAxis = (raw: Layers["rendered"]): Partial<RenderedSettings> =>
  raw?.widths === undefined ? {} : { widths: raw.widths };
const timeoutMsAxis = (raw: Layers["rendered"]): Partial<RenderedSettings> =>
  raw?.timeout_ms === undefined ? {} : { timeoutMs: raw.timeout_ms };
const optionalAxes = (raw: Layers["rendered"]): Partial<RenderedSettings> => ({
  ...routesAxis(raw),
  ...widthsAxis(raw),
  ...timeoutMsAxis(raw),
});
function renderedSettings(config: WebTopsConfig): { readonly rendered?: RenderedSettings } {
  const raw = renderedOf(config);
  if (raw === undefined) return {};
  const declared = {
    reducedMotion: reducedOf(raw),
    motionAllow: raw.motion_allow ?? [],
    exempt: exemptSelectors(raw.exempt),
  };
  return { rendered: { ...declared, ...optionalAxes(raw) } };
}
/** The theme axis: `layers.themes` when it declares both a switch and its schemes; otherwise cells carry no theme. */
const themesOf = (config: WebTopsConfig): Layers["themes"] => config.layers?.themes;
/** The theme axis of a layer that declares both a switch and its schemes; nothing without either. */
function declaredThemes(layers: ThemesLayer): ThemesSettings | undefined {
  const declared = layers.switch;
  const schemes = layers.schemes;
  if (declared === undefined || schemes === undefined) return undefined;
  return {
    mechanism: declared.mechanism,
    name: declared.name,
    schemes,
    ...(layers.tokens === undefined ? {} : { tokens: layers.tokens }),
  };
}
function themesSettings(config: WebTopsConfig): { readonly themes?: ThemesSettings } {
  const layers = themesOf(config);
  const declared = layers === undefined ? undefined : declaredThemes(layers);
  return declared === undefined ? {} : { themes: declared };
}
function customOf(config: WebTopsConfig): GateConfig["custom"] {
  return (config.layers?.custom ?? []).map(({ id, tier, command, report }) => ({
    id,
    tier,
    command,
    report,
  }));
}

/** Narrows a validated `web-tops.yaml` to what the runner needs (the class profile and the switches). */
export function toGateConfig(config: WebTopsConfig, project: Project): GateConfig {
  const base = baseOf(config);
  return {
    protocol: config.protocol,
    package: config.package,
    class: config.class,
    enforce: config.enforce,
    ...(base === undefined ? {} : { base }),
    ...(config.laws?.ack_ledger === undefined ? {} : { ackLedger: config.laws.ack_ledger }),
    reportPath: config.report.path,
    baselinePath: config.baseline,
    toggles: togglesOf(config, project),
    ...subLayerSettings(config, project),
    custom: customOf(config),
    optionalLayers: optionalOf(config),
    hygiene: hygieneSettings(config, project),
    tests: testsSettings(config),
    coverage: coverageSettings(config),
    crap: crapSettings(config),
    mutation: mutationSettings(config),
    ...buildSettings(config),
    ...routesSettings(config),
    ...budgetsSettings(config),
    ...sizeLimitSettings(config),
    ...renderedSettings(config),
    ...themesSettings(config),
  };
}
