import { isRecord } from "../hygiene/tooling.ts";
import type { FocusCell, FocusElement, FocusFacts, FocusReport } from "./types.ts";
const strings = (value: unknown, keys: readonly string[]): boolean =>
  isRecord(value) && keys.every((key) => typeof Reflect.get(value, key) === "string");
const numbers = (value: unknown, keys: readonly string[]): boolean =>
  isRecord(value) && keys.every((key) => typeof Reflect.get(value, key) === "number");
const booleans = (value: unknown, keys: readonly string[]): boolean =>
  isRecord(value) && keys.every((key) => typeof Reflect.get(value, key) === "boolean");
const items = (value: unknown, key: string): readonly unknown[] | undefined => {
  if (!isRecord(value)) return undefined;
  const found: unknown = Reflect.get(value, key);
  return Array.isArray(found) ? found : undefined;
};
const everyOf = (value: unknown, key: string, guard: (item: unknown) => boolean): boolean => {
  const list = items(value, key);
  return list !== undefined && list.every(guard);
};
function isElement(value: unknown): value is FocusElement {
  return (
    strings(value, ["selector", "outline", "boxShadow"]) && numbers(value, ["pixels", "index"])
  );
}
const field = (value: unknown, key: string): unknown =>
  isRecord(value) ? Reflect.get(value, key) : undefined;
/** `first` is the element the walk started from, or null when it reached none. */
const startsOk = (value: unknown): boolean => {
  const first = field(value, "first");
  return first === null || typeof first === "string";
};
/** `trapAt` is there only when the walk trapped, and names the element it holds. */
const trapOk = (value: unknown): boolean => {
  const trapAt = field(value, "trapAt");
  return trapAt === undefined || typeof trapAt === "string";
};
/** `frame` and `refocusLost` are there only when the walk ended on one, and name it. */
const namedText = (value: unknown, key: string): boolean => {
  const found = field(value, key);
  return found === undefined || typeof found === "string";
};
const factsShape = (value: unknown): boolean =>
  booleans(value, ["returned", "trap"]) && numbers(value, ["tabs"]);
/** `caretBlocked` is there only when at least one element could not be measured, and is then a list of names. */
const caretBlockedOk = (value: unknown): boolean => {
  const found = field(value, "caretBlocked");
  return (
    found === undefined || (Array.isArray(found) && found.every((one) => typeof one === "string"))
  );
};
const interactiveCountOk = (value: unknown): boolean => {
  const found = field(value, "interactiveCount");
  return (
    found === undefined || (typeof found === "number" && Number.isInteger(found) && found >= 0)
  );
};
const optionalFactsOk = (value: unknown): boolean =>
  caretBlockedOk(value) && interactiveCountOk(value);

function isFacts(value: unknown): value is FocusFacts {
  return (
    factsShape(value) &&
    namedOk(value) &&
    optionalFactsOk(value) &&
    everyOf(value, "elements", isElement)
  );
}
/** The optional names a walk may leave: the element a trap holds, and the frame it met. */
const trapIndexOk = (value: unknown): boolean => {
  const found = field(value, "trapIndex");
  return found === undefined || typeof found === "number";
};
const walkNamesOk = (value: unknown): boolean =>
  namedText(value, "frame") && namedText(value, "refocusLost") && namedText(value, "orphanedAfter");
const failedNamesOk = (value: unknown): boolean =>
  namedText(value, "closedShadow") && namedText(value, "walkFailed");
const textNamesOk = (value: unknown): boolean => walkNamesOk(value) && failedNamesOk(value);
const namedOk = (value: unknown): boolean =>
  startsOk(value) && trapOk(value) && trapIndexOk(value) && textNamesOk(value);
/** A cell either carries a focus block the walk wrote, or carries none at all. */
const walkedOf = (value: unknown): boolean => {
  const focus: unknown = isRecord(value) ? Reflect.get(value, "focus") : undefined;
  return focus === undefined || isFacts(focus);
};
/** A key that may be absent: a boolean the walk knows, or a scheme name, or nothing at all. */
const optionalBool = (value: unknown, key: string): boolean => {
  const found = field(value, key);
  return found === undefined || typeof found === "boolean";
};
const optionalText = (value: unknown, key: string): boolean => {
  const found = field(value, key);
  return found === undefined || found === null || typeof found === "string";
};
const cellShape = (value: unknown): boolean =>
  strings(value, ["route"]) && numbers(value, ["width", "status"]) && booleans(value, ["agreed"]);
const cellExtras = (value: unknown): boolean =>
  optionalBool(value, "reducedMotion") && optionalText(value, "theme");
function isCell(value: unknown): value is FocusCell {
  if (!cellShape(value)) return false;
  if (!cellExtras(value)) return false;
  return walkedOf(value);
}
/** The rig's report, read strictly: what W-45 reads must be there, and a cell the walk wrote must be its shape. */
export function isReport(value: unknown): value is FocusReport {
  return isRecord(value) && Reflect.get(value, "version") === 1 && everyOf(value, "cells", isCell);
}
