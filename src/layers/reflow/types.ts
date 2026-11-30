/** One element that reaches past the viewport at 320 CSS px, and the exempt selector that covers it. */
export interface OverflowRow {
  readonly selector: string;
  /** The element's right edge in CSS px, from the viewport's left. */
  readonly right: number;
  readonly width: number;
  /** The exempt selector that matches the element or one of its ancestors; null when none does. */
  readonly exempt: string | null;
}
/** What one render of one cell measured (WEB_TOPS.md section 7). */
export interface RenderFacts {
  readonly settled: boolean;
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly overflow: readonly OverflowRow[];
}
/** One cell of the matrix, rendered twice. */
export interface RenderCell {
  readonly route: string;
  readonly width: number;
  readonly status: number;
  readonly agreed: boolean;
  readonly renders: readonly RenderFacts[];
}
/** An exempt selector a project declared, with its reason. */
export interface ExemptEntry {
  readonly selector: string;
  readonly reason: string;
}
/** The render rig's report (`.web-tops/out/.../rendered/report.json`), as its readers take it. */
export interface RenderReport {
  readonly version: 1;
  readonly exempt: readonly ExemptEntry[];
  readonly cells: readonly RenderCell[];
}
