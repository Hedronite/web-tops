import { isRecord } from "../hygiene/tooling.ts";
import type { ExemptEntry, OverflowRow, RenderCell, RenderFacts, RenderReport } from "./types.ts";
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
/** An exempt selector, or nothing: a row names the selector that covers it, never a boolean alone. */
const coveredByExemption = (value: unknown): boolean => {
  const exempt: unknown = isRecord(value) ? Reflect.get(value, "exempt") : undefined;
  return exempt === null || typeof exempt === "string";
};
function isOverflow(value: unknown): value is OverflowRow {
  return (
    strings(value, ["selector"]) && numbers(value, ["right", "width"]) && coveredByExemption(value)
  );
}
function isFacts(value: unknown): value is RenderFacts {
  return (
    booleans(value, ["settled"]) &&
    numbers(value, ["scrollWidth", "clientWidth"]) &&
    everyOf(value, "overflow", isOverflow)
  );
}
/** The rig renders a cell twice; a report that holds another count is not the rig's. */
const twice = (value: unknown): boolean => {
  const renders = items(value, "renders");
  return renders !== undefined && renders.length === 2 && renders.every(isFacts);
};
function isCell(value: unknown): value is RenderCell {
  return (
    strings(value, ["route"]) &&
    numbers(value, ["width", "status"]) &&
    booleans(value, ["agreed"]) &&
    twice(value)
  );
}
function isExempt(value: unknown): value is ExemptEntry {
  return strings(value, ["selector", "reason"]);
}
/** The report the rig writes, read strictly: a shape it does not have is no report, never a partial pass. */
export function isReport(value: unknown): value is RenderReport {
  return (
    isRecord(value) &&
    Reflect.get(value, "version") === 1 &&
    everyOf(value, "exempt", isExempt) &&
    everyOf(value, "cells", isCell)
  );
}
