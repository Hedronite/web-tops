/**
 * The keyboard walk's Node-side state (WEB_TOPS.md section 7): what one Tab does, how a measured element joins the
 * walk, and the block the walk writes. Browser-injected closures stay in `drive.mjs` and `activity.mjs`: Playwright
 * serializes them with `fn.toString()` into Chromium, where Stryker's Node-side mutant switch does not exist, so they
 * are deliberately out of mutation scope. Everything here is pure data and is mutated and unit-tested.
 */
export const FOCUS_PAD = 4;
export const FOCUS_MAX_TABS = 200;
export interface WalkNow {
  readonly kind: "element";
  readonly tabIndex: number;
  readonly contentEditable: boolean;
  readonly scroller: boolean;
  readonly prefix: string;
  readonly path: string;
  readonly identity: string;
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
  firstKey?: string;
  previousKey?: string;
  firstIndex?: number;
  previousIndex?: number | undefined;
  tabs: number;
  next: number;
  elements: (WalkElement & { readonly index: number })[];
  caretBlocked: string[];
}
export type Step = "continue" | "returned" | "trap" | "frame" | "script";
export const whereOf = (now: WalkNow | null): string | null => (now === null ? null : now.path);
export function endedAt(
  state: WalkState,
  step: string,
  where?: string | null,
): { readonly state: WalkState; readonly step: string; readonly where?: string } {
  const ended: { state: WalkState; step: string; where?: string } = { state, step };
  if (where !== null && where !== undefined) ended.where = where;
  return ended;
}
export const sameElement = (one: string | undefined, other: string | undefined): boolean =>
  other !== undefined && one === other;
export function reachedStep(now: WalkNow, state: WalkState): Step {
  if (now.frame) return "frame";
  if (scriptFocus(now)) return "script";
  return orderStep(now, state);
}
export function scriptFocus(now: WalkNow): boolean {
  if (now.tabIndex >= 0) return false;
  if (now.contentEditable) return false;
  return !now.scroller;
}
export const orderStep = (now: WalkNow, state: WalkState): Step => {
  if (sameElement(now.identity, state.firstKey)) return "returned";
  return sameElement(now.identity, state.previousKey) ? "trap" : "continue";
};
export function record(state: WalkState, element: WalkElement, identity: string): void {
  state.next += 1;
  state.elements.push({ ...element, index: state.next });
  if (state.first === null) state.first = element.selector;
  state.firstKey ??= identity;
  state.previous = element.selector;
  state.previousKey = identity;
  state.previousIndex = state.next;
  state.tabs += 1;
}
export function blocked(state: WalkState, now: WalkNow): void {
  state.caretBlocked.push(now.path);
  if (state.first === null) state.first = now.path;
  state.firstKey ??= now.identity;
  state.previous = now.path;
  state.previousKey = now.identity;
  state.previousIndex = undefined;
  state.tabs += 1;
}
export const orphaned = (state: WalkState): ReturnType<typeof endedAt> | undefined =>
  state.previous === null ? undefined : endedAt(state, "orphaned", state.previous);
const NAMED_BY = new Map<string, string>([
  ["trap", "trapAt"],
  ["refocus", "refocusLost"],
  ["frame", "frame"],
  ["closed", "closedShadow"],
  ["script", "orphanedAfter"],
  ["orphaned", "orphanedAfter"],
]);
export function namedBy(walked: {
  readonly step: string;
  readonly where?: string;
}): Readonly<Record<string, string>> {
  const key = NAMED_BY.get(walked.step);
  return key === undefined || walked.where === undefined ? {} : { [key]: walked.where };
}
export const trappedAt = (walked: {
  readonly step: string;
  readonly state: WalkState;
}): number | undefined => (walked.step === "trap" ? walked.state.previousIndex : undefined);
export const midWalk = (error: unknown, stayed: boolean): Error =>
  stayed
    ? error instanceof Error
      ? error
      : new Error(String(error))
    : new Error("the page navigated during the walk");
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
export const walksFocus = (cell: {
  readonly reducedMotion?: boolean;
  readonly theme?: { readonly mechanism: string } | null;
}): boolean => cell.reducedMotion === false && (cell.theme === null || cell.theme === undefined);
export const painted = (colour: string): boolean =>
  colour !== "transparent" && !/^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/u.test(colour);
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
