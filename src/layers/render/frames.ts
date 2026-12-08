/**
 * The frame descent the keyboard walk makes (WEB_TOPS.md section 7): Node-side decisions on what a frame element's
 * probe says. The probe itself is a browser-injected closure in `drive.mjs` and stays out of mutation scope, as does
 * Playwright's `contentFrame()` for the child.
 */
export interface FrameProbe {
  readonly name: string | null;
  readonly frame: boolean;
  readonly reachable?: boolean | undefined;
  readonly origin?: { readonly x: number; readonly y: number } | undefined;
}
export interface Offset {
  readonly x: number;
  readonly y: number;
}
export interface EnterFrame {
  readonly name: string;
  readonly prefix: string;
  readonly origin: { readonly x: number; readonly y: number };
}
const prefixOf = (prefix: string, name: string): string => `${prefix}${name} >> `;
const blockedAt = (prefix: string, name: string): string => `${prefix}${name}`;
/** What the walk does with one frame probe: stop, refuse to read it, or enter it by its name and origin. */
const readable = (probe: FrameProbe): boolean => probe.reachable === true;
const nameOf = (probe: FrameProbe): string => probe.name ?? "";
const enter = (name: string, prefix: string, origin: FrameProbe["origin"]): EnterFrame => ({
  name,
  prefix: prefixOf(prefix, name),
  origin: origin ?? { x: 0, y: 0 },
});
export function nextFramePlan(
  probe: FrameProbe,
  prefix: string,
): undefined | { readonly blocked: string } | EnterFrame {
  if (!probe.frame) return undefined;
  const name = nameOf(probe);
  return readable(probe) ? enter(name, prefix, probe.origin) : { blocked: blockedAt(prefix, name) };
}
/** The path a frame refuses, for a child Playwright could not hand over. */
export const blockedFor = (prefix: string, name: string): string => blockedAt(prefix, name);
/** The next accumulated viewport offset, one frame deeper. */
export const offsetBy = (
  offset: Offset,
  origin: { readonly x: number; readonly y: number },
): Offset => ({
  x: offset.x + origin.x,
  y: offset.y + origin.y,
});
/** Not an element: a lost focus or a frame's own body goes on; only the page's body ends the order. */
export const continuesStep = (
  now: { readonly kind: "none" | "body" } | { readonly kind: "element"; readonly frame: boolean },
  inFrame: boolean,
): boolean => now.kind !== "element" && (now.kind === "none" || inFrame);
