import { isRecord } from "../hygiene/tooling.ts";
import type { ContrastReport } from "./types.ts";
type Guard = (value: unknown) => boolean;
const text = (value: unknown): boolean => typeof value === "string";
const flag = (value: unknown): boolean => typeof value === "boolean";
const count = (value: unknown): boolean => typeof value === "number";
const fields = (value: unknown): readonly [unknown, (key: string) => unknown] =>
  isRecord(value) ? [value, (key: string) => Reflect.get(value, key)] : [value, () => undefined];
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
const optional = (value: unknown, key: string, guard: Guard): boolean => {
  const [, get] = fields(value);
  const found = get(key);
  return found === undefined || guard(found);
};
const kindOk: Guard = (value) => {
  const [, get] = fields(value);
  const kind = get("kind");
  return kind === "text" || kind === "ui" || kind === "ring";
};
const modeOk: Guard = (value) => {
  const [, get] = fields(value);
  const mode = get("mode");
  return mode === "sentinel" || mode === "render";
};
const optionalToken: Guard = (value) =>
  optional(value, "token", text) && optional(value, "backgroundToken", text);
const isPair: Guard = (value) =>
  strings(["theme", "route", "selector", "foreground", "background"])(value) &&
  kindOk(value) &&
  each(value, ["large"], flag) &&
  optionalToken(value);
const isUnattributed: Guard = (value) => strings(["theme", "route", "selector", "reason"])(value);
const isFacts: Guard = (value) =>
  modeOk(value) && every(value, "pairs", isPair) && every(value, "unattributed", isUnattributed);
const watchedOf: Guard = (value) => optional(value, "contrast", isFacts);
const isCell: Guard = (value) =>
  strings(["route"])(value) &&
  each(value, ["width", "status"], count) &&
  each(value, ["agreed"], flag) &&
  watchedOf(value);
/** The rig's report, read strictly: what W-42 reads must be there, and a cell the trace wrote must be its shape. */
export function isReport(value: unknown): value is ContrastReport {
  return isRecord(value) && Reflect.get(value, "version") === 1 && every(value, "cells", isCell);
}
