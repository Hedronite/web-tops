/** A running animation on a cell rendered with reduce emulated, and the acknowledgement that allows it (W-43). */
export interface MotionAnimation {
  /** The animation's own name: a CSS animation name, a transition property, or its id. */
  readonly name: string;
  /** A stable path to the element it runs on, as a finding names it. */
  readonly target: string;
  /** The acknowledgement when `motion_allow` allows this motion, and null when nothing does. */
  readonly allow?: MotionAllow | null;
}
/** The acknowledgement a `layers.rendered.motion_allow` entry gives: the config as its source, the reason as its text. */
export interface MotionAllow {
  readonly source: string;
  readonly reason: string;
}
/** A canvas or video watched across the motion window. */
export interface MotionMedia {
  /** A stable path to the element, as a finding names it. */
  readonly selector: string;
  /** `canvas` or `video`. */
  readonly kind: string;
  /** `webgl`, `webgpu`, or null for a video: the backend every canvas finding records (section 9). */
  readonly backend: string | null;
  /** The adapter a `webgpu` canvas got, and null when it got none: no adapter is not evaluated. */
  readonly adapter?: {
    readonly vendor: string | null;
    readonly architecture: string | null;
    readonly description: string | null;
  } | null;
  /** True when any frame of the window holds more than one colour: a clear-only canvas was never painted. */
  readonly painted: boolean;
  /** True when it changed more than once, or once after its first steps, or by nothing of its own: a canvas may change once, early. */
  readonly changed: boolean;
  /** The acknowledgement when `motion_allow` allows this element's motion, and null when nothing does. */
  readonly allow?: MotionAllow | null;
  /** True for a canvas past the cap the window watches: it was not watched, so it is not evaluated. */
  readonly capped?: boolean;
  /** True for an element the viewport does not show: its frames are read by its own kind, never cropped. */
  readonly offscreen?: boolean;
}
/** A region of the page that changed between two samples, named by the element at its centre. */
export interface MotionRegion {
  /** A stable path to the element the change is attributed to. */
  readonly selector: string;
  /** True when the region changed between the last samples of the window. */
  readonly changed: boolean;
  /** The acknowledgement when `motion_allow` covers the element, and null when nothing does. */
  readonly allow?: MotionAllow | null;
}
/**
 * Something that went on into the last four steps of the window and can change a pixel: a draw, a change, or a thing
 * whose presence alone counts. The screenshots need not have shown it.
 */
export interface MotionActivity {
  /** A stable name of the element it is attributed to, or `the document`. */
  readonly selector: string;
  /** What it was: `draws (webgl)`, `attribute change (style)`, `animation spin runs`. */
  readonly source: string;
  /** The acknowledgement when a `motion_allow` entry covers the element, and null when none does. */
  readonly allow?: MotionAllow | null;
}

/** What one motion window saw on a cell rendered with reduce emulated. */
export interface MotionFacts {
  /** The window the two frames and the rAF count span, in milliseconds. */
  readonly windowMs: number;
  /** The animations still running when the cell settled. */
  readonly animations: readonly MotionAnimation[];
  /** requestAnimationFrame callbacks counted across the window. */
  readonly raf: number;
  /** True when the cell's own screenshot changed across the window. */
  readonly pageChanged: boolean;
  /** How many samples the full-page window took. */
  readonly samples: number;
  /** The regions that changed in the last step of the window, each named by the element at its centre. */
  readonly regions: readonly MotionRegion[];
  /** True when an animation or a requestAnimationFrame callback was still running at the end of the window. */
  readonly runningAtEnd: boolean;
  /** The motion_allow selectors that match nothing on the page: an entry that buys nothing is a note. */
  readonly unmatchedAllow?: readonly string[];
  /** The canvas and video elements watched, each with its frames compared. */
  readonly media: readonly MotionMedia[];
  /**
   * What went on into the last four steps, whether or not a sample showed it. Optional so fixtures built before the key
   * still type-check; the report guard refuses a block without it (not-evaluated).
   */
  readonly activity?: readonly MotionActivity[];
  /** The error the window threw, when it could not finish: a failure is never read as a still page. */
  readonly motionFailed?: string;
}
/** The report the rig writes, as this reader takes it: the cells, and the motion block of the reduced ones. */
export interface MotionCell {
  readonly route: string;
  readonly width: number;
  readonly status: number;
  readonly agreed: boolean;
  readonly reducedMotion: boolean;
  readonly motion?: MotionFacts;
}
/** The rig's report, narrowed to what W-43 reads: the cells, and the motion block of the ones rendered with reduce. */
export interface MotionReport {
  readonly version: 1;
  readonly cells: readonly MotionCell[];
}
