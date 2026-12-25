import type { ExemptSelector } from "./types.ts";
/**
 * The exempt families W-46 names (WEB_TOPS.md sections 7 and 9): content whose own layout cannot reflow. A data table and
 * code keep their shape at any width; a map, a diagram or a game has no tag of its own, so a project names it under
 * `layers.rendered.exempt`, with its reason.
 */
export const DEFAULT_EXEMPT: readonly ExemptSelector[] = [
  { selector: "table", reason: "a data table may scroll sideways (WCAG 1.4.10)" },
  { selector: "pre", reason: "code keeps its line breaks and may scroll sideways (WCAG 1.4.10)" },
  { selector: "code", reason: "code keeps its line breaks and may scroll sideways (WCAG 1.4.10)" },
];
/**
 * The selectors the rig treats as exempt: the project's own first, then the protocol's defaults, one entry per
 * selector, so a project that re-reasons a default names it its way and nothing is matched twice.
 */
export function exemptSelectors(
  declared: readonly ExemptSelector[] | undefined,
): readonly ExemptSelector[] {
  const seen = new Set<string>();
  return [...(declared ?? []), ...DEFAULT_EXEMPT].filter((entry) => {
    const taken = seen.has(entry.selector);
    seen.add(entry.selector);
    return !taken;
  });
}
/** Lower bound of `layers.rendered.timeout_ms` (10 seconds). */
export const MIN_RENDER_TIMEOUT_MS = 10_000;
/** Upper bound of `layers.rendered.timeout_ms` (30 minutes). */
export const MAX_RENDER_TIMEOUT_MS = 1_800_000;
/** Default `layers.rendered.timeout_ms` when omitted (10 minutes). */
export const DEFAULT_RENDER_TIMEOUT_MS = 600_000;
/** The effective render timeout in milliseconds: declared value or protocol default. */
export const renderTimeoutMs = (declared?: number): number => declared ?? DEFAULT_RENDER_TIMEOUT_MS;
