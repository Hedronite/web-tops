/** What W-42 reads (WEB_TOPS.md sections 7 and 9): the rendered token-pair trace, either mode it can run in. */
export type ContrastMode = "sentinel" | "render";
/** Which of the three things the pair is: text, a UI boundary, or a focus ring. */
export type PairKind = "text" | "ui" | "ring";
/** One pair the trace attributed: a foreground, the background it is painted on, and where both were found. */
export interface ContrastPair {
  /** The theme and scheme the pair was measured in. */
  readonly theme: string;
  /** The route the pair was found on. */
  readonly route: string;
  /** A stable selector for the text node, boundary or ring. */
  readonly selector: string;
  readonly kind: PairKind;
  /** The foreground colour as the browser computed it. */
  readonly foreground: string;
  /** The background it is painted on, the nearest one painted behind it. */
  readonly background: string;
  /** True for text large enough for the 3:1 threshold (24 px, or 18.66 px bold). */
  readonly large: boolean;
  /** The token the trace gave the foreground, when one was declared and found; absent in the render mode. */
  readonly token?: string;
  /** The token behind a single-layer background, when the trace found one there. */
  readonly backgroundToken?: string;
}
/** A colour the trace could not attribute: a gradient, an image, `color-mix()`, a blend mode. */
export interface Unattributed {
  readonly theme: string;
  readonly route: string;
  readonly selector: string;
  /** Why it could not be attributed, in the words of what the page did. */
  readonly reason: string;
}
/** What one contrast run saw: the mode, the pairs it attributed, and the places it could not. */
export interface ContrastFacts {
  readonly mode: ContrastMode;
  readonly pairs: readonly ContrastPair[];
  readonly unattributed: readonly Unattributed[];
}
/** The report the rig writes, as this reader takes it: the cells, and the contrast block of the ones it measured. */
export interface ContrastCell {
  readonly route: string;
  readonly width: number;
  readonly status: number;
  readonly agreed: boolean;
  readonly contrast?: ContrastFacts;
}
/** The rig's report, narrowed to what W-42 reads: the cells, and the contrast block of the ones it measured. */
export interface ContrastReport {
  readonly version: 1;
  readonly cells: readonly ContrastCell[];
}
