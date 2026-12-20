import { resolvePackage } from "./resolve.ts";

/** The version of `tool` installed under `dir` or an ancestor `node_modules`, or undefined when it cannot be read. */
export function installedVersion(dir: string, tool: string): string | undefined {
  return resolvePackage(dir, tool)?.version;
}

const parts = (version: string): number[] =>
  version
    .replace(/^v/, String())
    .replace(/-.*$/, String())
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);

/** Negative, zero or positive as `a` is older than, the same as or newer than `b` (dotted numbers; a prerelease tag is ignored). */
export function compareVersions(a: string, b: string): number {
  const left = parts(a);
  const right = parts(b);
  const width = Math.max(left.length, right.length);
  const diffs = Array.from({ length: width }, (_, i) => (left[i] ?? 0) - (right[i] ?? 0));
  return diffs.find((diff) => diff !== 0) ?? 0;
}
