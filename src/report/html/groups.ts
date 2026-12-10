import { belowThreshold, ratioOf, thresholdOf } from "../../layers/contrast/judge.ts";
import type { ContrastPair } from "../../layers/contrast/types.ts";
import type { ContrastBlock, Finding, Report } from "../types.ts";

/** The laws whose findings are read off a render: motion, focus and reflow (WEB_TOPS.md sections 7 and 8.2). */
const RENDERED_RULES: ReadonlyMap<string, string> = new Map([
  ["motion", "W-43"],
  ["focus", "W-45"],
  ["no-horizontal-scroll", "W-46"],
]);
/** A law finding names the law in its rule; the rendered ones are matched the same way as their own rules. */
const LAW_RULE = /^law\/(W-(?:43|45|46))$/u;
/** The place a rendered finding names: `<route> at <width> CSS px: ...`, as the rendered judges write it. */
const PLACE = /(?<route>.*?) at (?<width>\d+) CSS px: /su;
/** Where a rendered finding was found; a message whose place cannot be read keeps its text under the whole message. */
export interface Place {
  readonly route: string;
  readonly width: number;
}
/** A cause: one foreground token (or colour) painted on one background, in one theme. */
export interface Cause {
  /** `accent on surface-raised`: the token the sentinel trace named, else the colour, and the background. */
  readonly label: string;
  /** The pairs in this theme with this cause that are under their threshold. */
  readonly failing: number;
  /** Every pair in this theme with this cause, failing and passing. */
  readonly total: number;
}
/** A theme's causes, failing first, then by how many pairs each covers. */
export interface ThemeGroup {
  readonly theme: string;
  readonly causes: readonly Cause[];
}
/** One rendered finding, ready to print: its law, its verdict, and the place its message names. */
export interface RenderedFinding {
  readonly law: string;
  readonly rule: string;
  readonly verdict: string;
  readonly route: string;
  readonly width: number;
  readonly message: string;
}
/** Rendered findings under one route and width, the order the report lists them. */
export interface RenderedGroup {
  readonly route: string;
  readonly width: number;
  readonly findings: readonly RenderedFinding[];
}
/** Failing first, then the widest cause, then the label: an order a reader can follow. */
function orderCauses(one: Cause, other: Cause): number {
  if (one.failing !== other.failing) return other.failing - one.failing;
  if (one.total !== other.total) return other.total - one.total;
  return one.label.localeCompare(other.label);
}
const causeLabel = (pair: ContrastPair): string =>
  `${pair.token ?? pair.foreground} on ${pair.backgroundToken ?? pair.background}`;
const fails = (pair: ContrastPair): boolean => {
  const measured = ratioOf(pair);
  return measured !== undefined && belowThreshold(measured, thresholdOf(pair));
};
/** One pair folded into its theme's causes. */
function addPair(
  byTheme: Map<string, Map<string, { failing: number; total: number }>>,
  pair: ContrastPair,
): void {
  const causes = byTheme.get(pair.theme) ?? new Map<string, { failing: number; total: number }>();
  const label = causeLabel(pair);
  const cause = causes.get(label) ?? { failing: 0, total: 0 };
  causes.set(label, { failing: cause.failing + (fails(pair) ? 1 : 0), total: cause.total + 1 });
  byTheme.set(pair.theme, causes);
}
/** The pairs of every theme, grouped by cause: a pair under its threshold counts as failing, and every pair counts. */
export function pairGroups(contrast: ContrastBlock): readonly ThemeGroup[] {
  const byTheme = new Map<string, Map<string, { failing: number; total: number }>>();
  contrast.pairs.forEach((pair) => {
    addPair(byTheme, pair);
  });
  return [...byTheme]
    .sort(([one], [other]) => one.localeCompare(other))
    .map(([theme, causes]) => ({
      theme,
      causes: [...causes].map(([label, count]) => ({ label, ...count })).sort(orderCauses),
    }));
}
const lawOf = (finding: Finding): string | undefined => {
  const named = LAW_RULE.exec(finding.rule)?.[1];
  return named ?? RENDERED_RULES.get(finding.rule);
};
interface Named {
  readonly route?: string;
  readonly width?: string;
}
const namedPlace = (found?: Named): Place | undefined => {
  if (found?.route === undefined) return undefined;
  const width = Number(found.width);
  if (!Number.isSafeInteger(width)) return undefined;
  return { route: found.route, width };
};
const placeIn = (message: string): Place | undefined => namedPlace(PLACE.exec(message)?.groups);
/** The rendered findings a report holds (W-43, W-45, W-46), grouped by route and width: the place a person looks. */
/** One finding as the page prints it, or nothing when it names no rendered law or no place. */
function printed(finding: Finding): readonly RenderedFinding[] {
  const law = lawOf(finding);
  if (law === undefined) return [];
  const place = placeIn(finding.message);
  if (place === undefined) return [];
  return [
    { law, rule: finding.rule, verdict: finding.verdict, ...place, message: finding.message },
  ];
}
/** The findings of every layer, in the order the report lists them. */
const findingsOf = (report: Report): readonly Finding[] =>
  report.layers.flatMap((layer) => layer.findings);
/** One group per route and width, the findings under it in the order they came. */
function byPlaceOf(rendered: readonly RenderedFinding[]): Map<string, RenderedFinding[]> {
  const byPlace = new Map<string, RenderedFinding[]>();
  for (const finding of rendered) {
    const key = `${finding.route}\u0000${String(finding.width)}`;
    byPlace.set(key, [...(byPlace.get(key) ?? []), finding]);
  }
  return byPlace;
}
/** A place's findings as a group; a map entry is never empty, so the first one names the place. */
function groupOf(findings: readonly RenderedFinding[]): readonly RenderedGroup[] {
  const [first] = findings;
  return first === undefined ? [] : [{ route: first.route, width: first.width, findings }];
}
/** The rendered findings a report holds (W-43, W-45, W-46), grouped by route and width: the place a person looks. */
export function renderedGroups(report: Report): readonly RenderedGroup[] {
  const byPlace = byPlaceOf(findingsOf(report).flatMap(printed));
  return [...byPlace.values()]
    .flatMap(groupOf)
    .sort((one, other) => one.route.localeCompare(other.route) || one.width - other.width);
}
