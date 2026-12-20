import type { Layers, Problem, ThemeSchemeEntry, ThemesLayer, WebTopsConfig } from "./types.ts";

/** A configured scheme resolved to its distinct id, DOM/media value and optional browser color scheme. */
export interface ThemeScheme {
  readonly id: string;
  readonly value: string;
  readonly colorScheme?: "light" | "dark";
}

/** How a project switches themes, and the schemes it ships: WEB_TOPS.md section 7, Q7. */
export interface ThemeContract {
  readonly switch: { readonly mechanism: "attribute" | "class" | "media"; readonly name: string };
  readonly schemes: readonly ThemeScheme[];
  /** The custom properties the trace reads, when the project declares any: Q7 leaves them optional. */
  readonly tokens?: readonly string[];
}

/** Resolves one configured scheme: plain strings keep their value; objects default their id to value-color_scheme. */
export function resolveScheme(entry: ThemeSchemeEntry): ThemeScheme {
  if (typeof entry === "string") return { id: entry, value: entry };
  return {
    id: entry.id ?? `${entry.value}-${entry.color_scheme}`,
    value: entry.value,
    colorScheme: entry.color_scheme,
  };
}

/** The layer as the run sees it: absent or switched off means no theme contract to read. */
export function themesOn(config: WebTopsConfig): ThemesLayer | undefined {
  const raw: Layers["themes"] = config.layers?.themes;
  return raw === undefined || raw.enabled === false ? undefined : raw;
}

/** The tokens a contract declares, absent when the project declared none. */
const tokensOf = (layer: ThemesLayer): { readonly tokens?: readonly string[] } =>
  layer.tokens === undefined ? {} : { tokens: layer.tokens };

/** Whether a layer names at least one scheme. */
const hasSchemes = (
  layer: ThemesLayer,
): layer is ThemesLayer & { readonly schemes: readonly ThemeSchemeEntry[] } =>
  (layer.schemes ?? []).length > 0;

/** Whether a layer names the switch: the other key the contract needs. */
const hasSwitch = (
  layer: ThemesLayer,
): layer is ThemesLayer & { readonly switch: NonNullable<ThemesLayer["switch"]> } =>
  layer.switch !== undefined;

/** The contract a project declares, or undefined when the layer is off or incomplete. */
export function contractOf(config: WebTopsConfig): ThemeContract | undefined {
  const layer = themesOn(config);
  if (layer === undefined) return undefined;
  if (!hasSwitch(layer)) return undefined;
  if (!hasSchemes(layer)) return undefined;
  return { switch: layer.switch, schemes: layer.schemes.map(resolveScheme), ...tokensOf(layer) };
}

/** Which trace W-42 runs: the sentinel trace when tokens are declared, a per-theme render when they are not. */
export const modeOf = (contract: ThemeContract): "tokens" | "per-theme" =>
  contract.tokens === undefined || contract.tokens.length === 0 ? "per-theme" : "tokens";

/** The switch a themes layer is missing, if it is missing. */
const switchProblem = (layer: ThemesLayer): readonly Problem[] =>
  layer.switch === undefined
    ? [
        {
          pointer: "/layers/themes/switch",
          message:
            "layers.themes.switch is required when the layer is on: name the mechanism and the name it switches (section 7)",
        },
      ]
    : [];

/** The schemes a themes layer is missing, if it is missing them. */
const schemesProblem = (layer: ThemesLayer): readonly Problem[] =>
  (layer.schemes ?? []).length > 0
    ? []
    : [
        {
          pointer: "/layers/themes/schemes",
          message:
            "layers.themes.schemes is required when the layer is on: name at least one scheme (section 7)",
        },
      ];

const usesMedia = (layer: ThemesLayer): boolean => layer.switch?.mechanism === "media";

const mediaSchemeProblem = (
  layer: ThemesLayer,
  entry: ThemeSchemeEntry,
  index: number,
): Problem | undefined => {
  if (!usesMedia(layer) || typeof entry === "string") return undefined;
  return {
    pointer: `/layers/themes/schemes/${String(index)}`,
    message:
      "a scheme object with color_scheme needs switch mechanism attribute or class, not media (section 7)",
  };
};

const duplicateSchemeProblem = (
  scheme: ThemeScheme,
  index: number,
  seen: ReadonlyMap<string, number>,
): Problem | undefined => {
  const first = seen.get(scheme.id);
  if (first === undefined) return undefined;
  return {
    pointer: `/layers/themes/schemes/${String(index)}`,
    message: `scheme id "${scheme.id}" duplicates earlier scheme ${String(first)} (section 7)`,
  };
};

function schemeEntryProblems(
  layer: ThemesLayer,
  entries: readonly ThemeSchemeEntry[],
): readonly Problem[] {
  const seen = new Map<string, number>();
  const problems: Problem[] = [];
  for (const [index, entry] of entries.entries()) {
    const media = mediaSchemeProblem(layer, entry, index);
    if (media !== undefined) problems.push(media);
    const scheme = resolveScheme(entry);
    const duplicate = duplicateSchemeProblem(scheme, index, seen);
    if (duplicate === undefined) seen.set(scheme.id, index);
    else problems.push(duplicate);
  }
  return problems;
}

/** Scheme object/mechanism conflicts and duplicate resolved scheme ids (micro 0.1). */
function schemeProblems(layer: ThemesLayer): readonly Problem[] {
  const entries = layer.schemes;
  return entries === undefined ? [] : schemeEntryProblems(layer, entries);
}

/** What is missing or invalid in a themes layer that is on: the switch, the schemes and their resolved ids. */
export function contractProblems(config: WebTopsConfig): readonly Problem[] {
  const layer = themesOn(config);
  if (layer === undefined) return [];
  return [...switchProblem(layer), ...schemesProblem(layer), ...schemeProblems(layer)];
}
