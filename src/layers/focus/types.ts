/** One element the keyboard reaches, and what focus does to it (WEB_TOPS.md section 7, W-45). */
export interface FocusElement {
  /** A stable path to the element, as a finding names it. */
  readonly selector: string;
  /** How many pixels of the element's region change between blurred and focused. Zero means nothing showed. */
  readonly pixels: number;
  /** The computed outline, recorded as an explanation of a finding and never as its cause. */
  readonly outline: string;
  /** The computed box shadow, recorded the same way. */
  readonly boxShadow: string;
  /** The element's place in the walk, which is what the judge filters on: names never decide. */
  readonly index: number;
}
/** What a Tab traversal of one rendered cell saw. */
export interface FocusFacts {
  /** True when focus came back to the element it started from: the whole tab order was walked. */
  readonly returned: boolean;
  /** True when focus stayed on one element across two Tabs: a trap, so nothing about the cell is judged. */
  readonly trap: boolean;
  /** How many Tabs the traversal took. */
  readonly tabs: number;
  /** The element the traversal started from, or null when the page reached none. */
  readonly first: string | null;
  /** Count of visible keyboard-reachable controls recorded when first is null; 0 confirms a static page. */
  readonly interactiveCount?: number;
  /** The element a trap holds, when there is one. */
  readonly trapAt?: string;
  /** The walk index of the element a trap holds, so the judge filters the right element. */
  readonly trapIndex?: number;
  /** The element the walk had reached when focus left the tab order for the body. */
  readonly orphanedAfter?: string;
  /** The error the walk threw, when it failed before it could judge anything. */
  readonly walkFailed?: string;
  /** The elements whose caret still showed after the walk tried to hide it: they were not judged. */
  readonly caretBlocked?: readonly string[];
  /** The shadow host focus sat on, when its root is closed: the walk cannot read the element inside. */
  readonly closedShadow?: string;
  /** The frame the walk met, when focus entered one: its content is not walked, so the cell is unjudged. */
  readonly frame?: string;
  /** The element the refocus did not return to, when a blur was refused: the walk cannot continue fairly. */
  readonly refocusLost?: string;
  /** Every element reached, in the order the keyboard reached them. */
  readonly elements: readonly FocusElement[];
}
/** The report the rig writes, as this reader takes it: the cells, and the focus block of the ones it walked. */
export interface FocusCell {
  readonly route: string;
  readonly width: number;
  readonly status: number;
  readonly agreed: boolean;
  /** True for a cell rendered with no reduce and no theme, the ones the walk must cover. */
  readonly reducedMotion?: boolean;
  readonly theme?: string | null;
  readonly focus?: FocusFacts;
}
/** The rig's report, narrowed to what W-45 reads: the cells, and the focus block of the ones it walked. */
export interface FocusReport {
  readonly version: 1;
  readonly cells: readonly FocusCell[];
}
