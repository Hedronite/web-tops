import type { Layers, Problem, ThemesLayer, WebTopsConfig } from "../../config/types.ts";

/** How a project switches themes, and the schemes it ships: WEB_TOPS.md section 7, Q7. */
export interface ThemeContract {
  readonly switch: { readonly mechanism: "attribute" | "class" | "media"; readonly name: string };
  readonly schemes: readonly string[];
  /** The custom properties the trace reads, when the project declares any: Q7 leaves them optional. */
  readonly tokens?: readonly string[];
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
): layer is ThemesLayer & { readonly schemes: readonly string[] } =>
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
  return { switch: layer.switch, schemes: layer.schemes, ...tokensOf(layer) };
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

/** What is missing from a themes layer that is on: the switch and the schemes, never the tokens. */
export function contractProblems(config: WebTopsConfig): readonly Problem[] {
  const layer = themesOn(config);
  if (layer === undefined) return [];
  return [...switchProblem(layer), ...schemesProblem(layer)];
}
