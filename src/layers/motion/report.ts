import { isRecord } from "../hygiene/tooling.ts";
import type { MotionReport } from "./types.ts";
type Guard = (value: unknown) => boolean;
const text = (value: unknown): boolean => typeof value === "string";
const flag = (value: unknown): boolean => typeof value === "boolean";
const count = (value: unknown): boolean => typeof value === "number";
const fields = (value: unknown): readonly [unknown, (key: string) => unknown] =>
  isRecord(value) ? [value, (key: string) => Reflect.get(value, key)] : [value, () => undefined];
/** A value that is not a record has no fields: `get` answers undefined, and the guard refuses it. */
const every = (value: unknown, key: string, guard: Guard): boolean => {
  const [, get] = fields(value);
  const list: unknown = get(key);
  return Array.isArray(list) && list.every(guard);
};
const each = (value: unknown, keys: readonly string[], guard: Guard): boolean => {
  const [, get] = fields(value);
  return keys.every((key) => guard(get(key)));
};
const strings =
  (keys: readonly string[]): Guard =>
  (value) =>
    each(value, keys, text);
/** A key that is absent or null passes; when present it is judged by its guard. */
const fieldOf = (value: unknown, key: string): unknown =>
  isRecord(value) ? Reflect.get(value, key) : undefined;
const optional = (value: unknown, key: string, guard: Guard): boolean => {
  const found = fieldOf(value, key);
  if (found === undefined) return true;
  if (found === null) return true;
  return guard(found);
};
/** The acknowledgement is `{source, reason}`: the config as its source, the reason as its text. */
const acknowledgement: Guard = (value) => optional(value, "allow", strings(["source", "reason"]));
const backend: Guard = (value) => {
  const [, get] = fields(value);
  const found = get("backend");
  return found === null || text(found);
};
const adapterField = (value: unknown): boolean => {
  if (value === null) return true;
  return typeof value === "string";
};
function adapterInfo(value: unknown): boolean {
  if (!isRecord(value)) return false;
  for (const key of ["vendor", "architecture", "description"]) {
    if (!adapterField(Reflect.get(value, key))) return false;
  }
  return true;
}
const adapter: Guard = (value) => optional(value, "adapter", adapterInfo);
const isAnimation: Guard = (value) => strings(["name", "target"])(value) && acknowledgement(value);
/** The text half of a media element's record: its selector and kind, and the backend every finding names. */
const mediaText: Guard = (value) => strings(["selector", "kind"])(value) && backend(value);
/** The acknowledgement half: the adapter a webgpu canvas got, and the allowlist entry it carries. */
const mediaAck: Guard = (value) => adapter(value) && acknowledgement(value);
const mediaFlags: Guard = (value) =>
  each(value, ["painted", "changed"], flag) &&
  optional(value, "capped", flag) &&
  optional(value, "offscreen", flag);
const isMedia: Guard = (value) => mediaText(value) && mediaAck(value) && mediaFlags(value);
/** A changed region: its selector, and whether the last samples differed there. */
const isRegion: Guard = (value) =>
  strings(["selector"])(value) && each(value, ["changed"], flag) && acknowledgement(value);
const regionsOf: Guard = (value) => every(value, "regions", isRegion);
const samplesOf: Guard = (value) => each(value, ["samples"], count);
const runningAtEndOf: Guard = (value) => each(value, ["runningAtEnd"], flag);
/** The failure a window can end on, when it has one, is its own message. */
const failureOf: Guard = (value) => optional(value, "motionFailed", text);
const countsOk: Guard = (value) =>
  each(value, ["windowMs", "raf"], count) && each(value, ["pageChanged"], flag);
const isActivity: Guard = (value) =>
  strings(["selector", "source"])(value) && acknowledgement(value);
const listsOk: Guard = (value) =>
  every(value, "animations", isAnimation) && every(value, "media", isMedia);
/** A block's activity, when it says any: each entry an element, what it did, and any acknowledgement. */
const activityOk: Guard = (value) =>
  optional(value, "activity", (list) => Array.isArray(list) && list.every(isActivity));
const shapesOk: Guard = (value) =>
  countsOk(value) && listsOk(value) && regionsOf(value) && samplesOf(value);
const unmatchedOf: Guard = (value) => every(value, "unmatchedAllow", text);
/** What a block may leave out: the failure it ended on, and what it saw go on. */
const optionalsOk: Guard = (value) => failureOf(value) && activityOk(value);
const isFacts: Guard = (value) =>
  shapesOk(value) && runningAtEndOf(value) && unmatchedOf(value) && optionalsOk(value);
/** A cell either carries a motion block the window wrote, or carries none at all. */
const watchedOf: Guard = (value) => optional(value, "motion", isFacts);
const isCell: Guard = (value) =>
  strings(["route"])(value) &&
  each(value, ["width", "status"], count) &&
  each(value, ["agreed", "reducedMotion"], flag) &&
  watchedOf(value);
/** The rig's report, read strictly: what W-43 reads must be there, and a cell the window wrote must be its shape. */
export function isReport(value: unknown): value is MotionReport {
  return isRecord(value) && Reflect.get(value, "version") === 1 && every(value, "cells", isCell);
}
