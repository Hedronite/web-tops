/**
 * Which law one axe rule belongs to (WEB_TOPS.md section 7): each rule refuses exactly one law, so a contrast failure
 * refuses W-42 and never W-22. W-21 is the catch-all for the rules no other law names; the rules it does not judge at
 * all are listed in `UNMAPPED_AXE_RULES`, never silently dropped.
 */
export type AxeLaw = "W-21" | "W-22" | "W-42" | "W-44";
/** The rules that say something W-22 already owns: semantics, names, alt text and tied labels. */
const SEMANTIC = [
  "area-alt",
  "aria-allowed-attr",
  "aria-allowed-role",
  "aria-braille-equivalent",
  "aria-command-name",
  "aria-conditional-attr",
  "aria-deprecated-role",
  "aria-dialog-name",
  "aria-input-field-name",
  "aria-meter-name",
  "aria-progressbar-name",
  "aria-prohibited-attr",
  "aria-required-attr",
  "aria-required-children",
  "aria-required-parent",
  "aria-roledescription",
  "aria-roles",
  "aria-tab-name",
  "aria-text",
  "aria-toggle-field-name",
  "aria-tooltip-name",
  "aria-treeitem-name",
  "aria-valid-attr",
  "aria-valid-attr-value",
  "button-name",
  "form-field-multiple-labels",
  "frame-title",
  "frame-title-unique",
  "image-alt",
  "image-redundant-alt",
  "input-button-name",
  "input-image-alt",
  "label",
  "label-content-name-mismatch",
  "label-title-only",
  "link-name",
  "nested-interactive",
  "object-alt",
  "role-img-alt",
  "select-name",
  "summary-name",
  "svg-img-alt",
] as const;
/** The rules a law other than W-21 decides. */
const OVERRIDES = new Map<string, AxeLaw>([
  ...SEMANTIC.map((rule): [string, AxeLaw] => [rule, "W-22"]),
  ["color-contrast", "W-42"],
  ["color-contrast-enhanced", "W-42"],
  ["target-size", "W-44"],
]);
/** In the catalogue, and judged by no law: best-practice review items axe does not run under the WCAG tags. */
export const UNMAPPED_AXE_RULES: ReadonlySet<string> = new Set(["frame-tested", "hidden-content"]);
/** The one law a rule refuses, or undefined when it is explicitly unmapped. */
export function lawOfAxeRule(rule: string): AxeLaw | undefined {
  if (UNMAPPED_AXE_RULES.has(rule)) return undefined;
  return OVERRIDES.get(rule) ?? "W-21";
}
/** The rules this mapping gives one law, in the order the map holds them. */
export const axeRulesFor = (law: AxeLaw): readonly string[] =>
  [...OVERRIDES].flatMap(([rule, one]) => (one === law ? [rule] : []));
