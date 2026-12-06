import type { RawFinding } from "../../report/findings.ts";
import type {
  MotionActivity,
  MotionAllow,
  MotionAnimation,
  MotionCell,
  MotionFacts,
  MotionMedia,
  MotionReport,
} from "./types.ts";
/**
 * What the reader says about W-43: a pass that names what it watched, a refusal with its places, or a reason it could
 * not judge. A pass never comes back without its measurement, and a not-evaluated never without its reason.
 */
export type MotionReading =
  | { readonly verdict: "pass"; readonly findings: readonly RawFinding[]; readonly note: string }
  | { readonly verdict: "refuse"; readonly findings: readonly RawFinding[]; readonly note: string }
  | {
      readonly verdict: "not-evaluated";
      readonly findings: readonly RawFinding[];
      readonly reason: string;
    };
const watched = (report: MotionReport): readonly MotionCell[] =>
  report.cells.filter((cell) => cell.motion !== undefined);
const where = (cell: MotionCell): string => `${cell.route} at ${String(cell.width)} CSS px`;
const refusal = (cell: MotionCell, message: string): RawFinding => ({
  tool: "webtops",
  rule: "motion",
  verdict: "refuse",
  message: `${where(cell)}: ${message}`,
});
const adapterParts = (media: MotionMedia): readonly string[] =>
  [media.adapter?.vendor, media.adapter?.architecture, media.adapter?.description].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
const adapterText = (media: MotionMedia): string => {
  const parts = adapterParts(media);
  return parts.length === 0 ? "" : ` via ${parts.join(" ")}`;
};
const backendText = (media: MotionMedia): string =>
  `${media.backend ?? media.kind}${adapterText(media)}`;
const acked = (allow: MotionMedia["allow"]): boolean => allow !== null && allow !== undefined;
/** A webgpu canvas needs an adapter to have painted anything: without one, its frames say nothing. */
const adapterMissing = (media: MotionMedia): boolean =>
  media.backend === "webgpu" && (media.adapter ?? null) === null;
/** A canvas with no adapter, or a region that never painted, decides nothing: its frames are missing, not still. */
function unjudgeable(media: MotionMedia): string | undefined {
  const missing = missingReason(media);
  if (missing !== undefined || media.painted) return missing;
  // A change refuses before this is asked, so the only flat case left never moved.
  return `${media.selector} never painted: its region is flat`;
}
/** The reasons a media element's frames say nothing at all. */
function missingReason(media: MotionMedia): string | undefined {
  if (media.capped === true) return `${media.selector} is past the cap the window watches`;
  return adapterMissing(media)
    ? `${media.selector} holds a webgpu context with no adapter`
    : undefined;
}
/** A media element whose own frames moved is refused with its backend, unless its acknowledgement allows it. */
function mediaBreaks(
  cell: MotionCell,
  media: MotionMedia,
  windowMs: number,
): readonly RawFinding[] {
  const moves = media.changed && !acked(media.allow);
  if (!moves) return [];
  return [
    refusal(
      cell,
      `${media.selector} changes over ${String(windowMs)} ms with reduce emulated (${backendText(media)})`,
    ),
  ];
}
/** A running animation with reduce emulated moves, unless its acknowledgement allows it. */
/** Running animations are explanation: a note names them, and the pixels decide. */
function animationNotes(cell: MotionCell): readonly string[] {
  return animationsOf(cell).map(
    (animation) =>
      `${where(cell)}: ${animation.name} runs on ${animation.target} with reduce emulated${acked(animation.allow) ? ", acknowledged" : ""}`,
  );
}
/** A requestAnimationFrame loop that painted, with reduce emulated, is the cell moving under its own script. */
/** A rAF count is explanation too: it is named, and the sampled pixels decide. */
const rafNote = (cell: MotionCell): string | undefined => {
  const facts = cell.motion;
  if (facts === undefined || facts.raf <= 0) return undefined;
  return `${where(cell)}: ${String(facts.raf)} requestAnimationFrame callbacks with reduce emulated`;
};
const cellBreaks = (cell: MotionCell): readonly RawFinding[] => [
  ...regionBreaks(cell),
  ...mediaOf(cell).flatMap((media) => mediaBreaks(cell, media, windowOf(cell))),
];
/** A region that changed in the last step of the window moves, unless an allowlist entry covers it. */
function regionBreaks(cell: MotionCell): readonly RawFinding[] {
  return (factsOf(cell)?.regions ?? [])
    .filter((region) => region.changed && !acked(region.allow))
    .map((region) =>
      refusal(
        cell,
        `${region.selector} changes across the last ${String(windowOf(cell))} ms with reduce emulated`,
      ),
    );
}
/** The elements a cell watched that were painted and stayed still. */
const stillOnes = (cell: MotionCell): readonly MotionMedia[] =>
  mediaOf(cell).filter((media) => media.painted && !media.changed);
/** A still element is named with its backend, so a pass is not a bare word. */
function stillNote(cell: MotionCell): string | undefined {
  const still = stillOnes(cell);
  if (still.length === 0) return undefined;
  const named = `${String(still.length)} painted, still across ${String(windowOf(cell))} ms`;
  return `${where(cell)}: ${named} (${still.map(backendText).join(", ")})`;
}
/** One cell's motion block, and the lists inside it, each with an answer even when it watched nothing. */
const factsOf = (cell: MotionCell): MotionFacts | undefined => cell.motion;
const animationsOf = (cell: MotionCell): readonly MotionAnimation[] =>
  factsOf(cell)?.animations ?? [];
const mediaOf = (cell: MotionCell): readonly MotionMedia[] => factsOf(cell)?.media ?? [];
const activityOf = (cell: MotionCell): readonly MotionActivity[] => factsOf(cell)?.activity ?? [];
/** The window a cell watched, in milliseconds, or 0 when it watched none. */
const windowOf = (cell: MotionCell): number => factsOf(cell)?.windowMs ?? 0;
/** Everything a cell watched that carries an acknowledgement. */
function ackedOnes(cell: MotionCell): readonly string[] {
  const allowed = (one: { readonly allow?: MotionAllow | null }): readonly string[] => {
    const allow = one.allow ?? null;
    return allow === null ? [] : [allow.reason];
  };
  return [
    ...animationsOf(cell),
    ...mediaOf(cell),
    ...(factsOf(cell)?.regions ?? []),
    ...activityOf(cell),
  ].flatMap(allowed);
}
const allowedNote = (cell: MotionCell): string | undefined => {
  const count = ackedOnes(cell).length;
  return count === 0 ? undefined : `${where(cell)}: ${String(count)} allowed motion, acknowledged`;
};
/** The allowlist entries that matched nothing, so an acknowledgement that buys nothing is visible. */
function unmatchedNotes(cell: MotionCell): readonly string[] {
  const missing = factsOf(cell)?.unmatchedAllow;
  if (missing === undefined) return [];
  return missing.map(
    (selector) => `${where(cell)}: motion_allow entry ${selector} matches nothing`,
  );
}
/** The note a verdict carries: what stayed still, and what the allowlist allowed. */
function noteOf(cells: readonly MotionCell[]): string {
  const notes = cells
    .flatMap((cell) => [
      stillNote(cell),
      allowedNote(cell),
      ...animationNotes(cell),
      rafNote(cell),
      ...unmatchedNotes(cell),
    ])
    .filter((note): note is string => note !== undefined);
  if (notes.length > 0) return notes.join("; ");
  const windows = cells.flatMap((cell) =>
    cell.motion === undefined ? [] : [cell.motion.windowMs],
  );
  return `no animation, no requestAnimationFrame callback, and no canvas or video moved with reduce emulated across ${String(Math.min(...windows))} ms`;
}
/** The reduce cells the window never wrote a block for: a missing window is not-evaluated, never a pass. */
const missingBlocks = (report: MotionReport): readonly string[] =>
  report.cells
    .filter((cell) => cell.reducedMotion && cell.motion === undefined)
    .map((cell) => `${where(cell)}: the motion window produced no block, so nothing was judged`);
/** The cells whose window failed, with the message it failed on. */
const failedWindows = (cells: readonly MotionCell[]): readonly string[] =>
  cells.flatMap((cell) =>
    cell.motion?.motionFailed === undefined
      ? []
      : [`${where(cell)}: motion window failed: ${cell.motion.motionFailed}`],
  );
/** The frames that are missing, which make the law unjudged rather than passed. */
const missingOf = (cells: readonly MotionCell[]): readonly string[] =>
  cells.flatMap((cell) =>
    mediaOf(cell).flatMap((media) => {
      const reason = unjudgeable(media);
      return reason === undefined ? [] : [`${where(cell)}, ${reason}`];
    }),
  );
/**
 * What went on to the end and nothing allows. A seen change has already refused, so what is left is work no sample
 * showed: it may draw between samples, so the cell is not evaluated, never passed.
 */
const unseenOf = (cells: readonly MotionCell[]): readonly string[] =>
  cells.flatMap((cell) =>
    activityOf(cell)
      .filter((one) => !acked(one.allow))
      .map(
        (one) =>
          `${where(cell)}, ${one.selector}: ${one.source} went on into the last four steps, and no sample showed a change`,
      ),
  );

/**
 * W-43 over the rig's report: with reduce emulated and no input, nothing may visibly change. A region or canvas whose
 * change is not a one-off early repaint (a canvas may change once, early) and a video that plays, is a refusal. A canvas that never painted or that holds a webgpu context
 * with no adapter, and anything that can change a pixel and went on to the end unseen, are not evaluated, never a pass.
 */
export function judgeMotion(report: MotionReport): MotionReading {
  const cells = watched(report);
  const findings = cells.flatMap(cellBreaks);
  const note = noteOf(cells);
  if (findings.length > 0) return { verdict: "refuse", findings, note };
  const unjudged = [
    ...missingBlocks(report),
    ...failedWindows(cells),
    ...missingOf(cells),
    ...unseenOf(cells),
  ];
  if (unjudged.length > 0)
    return { verdict: "not-evaluated", findings: [], reason: unjudged.join("; ") };
  if (cells.length === 0) {
    return {
      verdict: "not-evaluated",
      findings: [],
      reason:
        "no cell carried motion facts: set `layers.rendered.reduced_motion`, which renders one with reduce emulated",
    };
  }
  return { verdict: "pass", findings: [], note };
}
