/**
 * The keyboard walk's Node-side state (WEB_TOPS.md section 7): what one Tab does, how a measured element joins the
 * walk, and the block the walk writes. Browser-injected closures stay in `drive.mjs` and `activity.mjs`: Playwright
 * serializes them with `fn.toString()` into Chromium, where Stryker's Node-side mutant switch does not exist, so they
 * are deliberately out of mutation scope. Everything here is pure data and is mutated and unit-tested.
 */
/** Pixels an element's region is padded by, so a ring drawn outside its box is compared too. */
export const FOCUS_PAD = 4;
/** How many Tabs the walk may take before it is a loop (W-45). */
export const FOCUS_MAX_TABS = 200;
/** The element focus is on, as the driver reads it. */
export interface WalkNow {
  readonly kind: "element";
  readonly tabIndex: number;
  readonly contentEditable: boolean;
  readonly scroller: boolean;
  readonly path: string;
  readonly index: number;
  readonly frame: boolean;
}
export interface WalkElement {
  readonly selector: string;
  readonly pixels: number;
  readonly outline: string;
  readonly boxShadow: string;
}
export interface WalkState {
  first: string | null;
  previous: string | null;
  firstIndex?: number;
  previousIndex?: number;
  tabs: number;
  elements: (WalkElement & { readonly index: number })[];
  caretBlocked: string[];
}
/** A step the walk can end on, or "continue". */
export type Step = "continue" | "returned" | "trap" | "frame" | "script";
/** Where a step ended: on this element, or nowhere when the keyboard left the page. */
export const whereOf = (now: WalkNow | null): string | null => (now === null ? null : now.path);
/** A walk that ended early, with the element it ended on when there is one. */
export function endedAt(
  state: WalkState,
  step: string,
  where?: string | null,
): { readonly state: WalkState; readonly step: string; readonly where?: string } {
  const ended: { state: WalkState; step: string; where?: string } = { state, step };
  if (where !== null && where !== undefined) ended.where = where;
  return ended;
}
/** True when the keyboard has come back to the element the walk started from: the whole tab order was walked. */
export const sameElement = (one: number | undefined, other: number | undefined): boolean =>
  other !== undefined && one === other;
/** A scroller and an editable reachable by Tab report -1: only a target the tab order cannot hold is script focus. */
export function scriptFocus(now: WalkNow): boolean {
  if (now.tabIndex >= 0) return false;
  if (now.contentEditable) return false;
  return !now.scroller;
}
/** What an element that is not a frame or a closed root does to the walk: a return, a trap, or nothing. */
export const orderStep = (now: WalkNow, state: WalkState): Step => {
  if (sameElement(now.index, state.firstIndex)) return "returned";
  return sameElement(now.index, state.previousIndex) ? "trap" : "continue";
};
/** What a reached element does to the walk: a frame ends it, a return ends it, a repeat is a trap. */
export function reachedStep(now: WalkNow, state: WalkState): Step {
  if (now.frame) return "frame";
  if (scriptFocus(now)) return "script";
  return orderStep(now, state);
}
/** One measured element joins the walk: the first one becomes the start the return is looked for. */
export function record(state: WalkState, element: WalkElement, index: number): void {
  state.elements.push({ ...element, index });
  if (state.first === null) state.first = element.selector;
  if (state.firstIndex === undefined) state.firstIndex = index;
  state.previous = element.selector;
  state.previousIndex = index;
  state.tabs += 1;
}
/** A field whose caret could not be hidden joins the blocked list and the walk goes on. */
export function blocked(state: WalkState, now: WalkNow): void {
  state.caretBlocked.push(now.path);
  if (state.firstIndex === undefined) state.firstIndex = now.index;
  state.previous = now.path;
  state.previousIndex = now.index;
  state.tabs += 1;
  return undefined;
}
/** The body holds focus after an element: the tab order was left, not wrapped; with no element before it, nothing. */
export const orphaned = (state: WalkState): ReturnType<typeof endedAt> | undefined =>
  state.previous === null ? undefined : endedAt(state, "orphaned", state.previous);
/** The element a trap held or the frame the walk met, named on the step that ended the walk. */
const NAMED_BY = new Map<string, string>([
  ["trap", "trapAt"],
  ["refocus", "refocusLost"],
  ["frame", "frame"],
  ["closed", "closedShadow"],
  ["script", "orphanedAfter"],
  ["orphaned", "orphanedAfter"],
] as const);
export function namedBy(walked: {
  readonly step: string;
  readonly where?: string;
}): Readonly<Record<string, string>> {
  const key = NAMED_BY.get(walked.step);
  return key === undefined || walked.where === undefined ? {} : { [key]: walked.where };
}
/** The walk index a trap holds, when the walk ended in one: the judge filters that element out of the findings. */
export const trappedAt = (walked: {
  readonly step: string;
  readonly state: WalkState;
}): number | undefined => (walked.step === "trap" ? walked.state.previousIndex : undefined);
/** The error a walk threw, named for what it is: a navigation under the walk is that, whatever the browser said. */
export const midWalk = (error: unknown, stayed: boolean): Error =>
  stayed
    ? error instanceof Error
      ? error
      : new Error(String(error))
    : new Error("the page navigated during the walk");
/** A walk that threw: the block says so with its real message, so the cell is never silently passed. */
export function failedWalk(error: unknown): {
  readonly returned: false;
  readonly trap: false;
  readonly tabs: 0;
  readonly first: null;
  readonly elements: readonly [];
  readonly walkFailed: string;
} {
  const message = error instanceof Error ? error.message : String(error);
  return {
    returned: false,
    trap: false,
    tabs: 0,
    first: null,
    elements: [],
    walkFailed: message.slice(0, 300),
  };
}
/** The focus block a completed walk carries: its ending, its elements, and the names of what it met. */
export function blockOf(walked: {
  readonly step: string;
  readonly state: WalkState;
  readonly where?: string;
}): Readonly<Record<string, unknown>> {
  const { state } = walked;
  const trapIndex = trappedAt(walked);
  return {
    returned: walked.step === "returned",
    trap: walked.step === "trap",
    tabs: state.tabs,
    first: state.first,
    ...(trapIndex === undefined ? {} : { trapIndex }),
    ...namedBy(walked),
    ...(state.caretBlocked.length === 0 ? {} : { caretBlocked: state.caretBlocked }),
    elements: state.elements,
  };
}
/** The walk runs for the plain cell only: no reduce, no theme. */
export const walksFocus = (cell: {
  readonly reducedMotion?: boolean;
  readonly theme?: { readonly mechanism: string } | null;
}): boolean => cell.reducedMotion === false && (cell.theme === null || cell.theme === undefined);
/** True when a caret colour is painted: `transparent` computes to zero alpha, and so does `rgba(0, 0, 0, 0)`. */
export const painted = (colour: string): boolean =>
  colour !== "transparent" && !/^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/u.test(colour);
/** The region to compare: the element's box grown by the padding, clamped to the viewport it is painted in. */
export function clipOf(
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const left = Math.max(0, Math.floor(box.x - FOCUS_PAD));
  const top = Math.max(0, Math.floor(box.y - FOCUS_PAD));
  const right = Math.min(viewport.width, Math.ceil(box.x + box.width + FOCUS_PAD));
  const bottom = Math.min(viewport.height, Math.ceil(box.y + box.height + FOCUS_PAD));
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}
