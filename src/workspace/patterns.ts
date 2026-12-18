import { isAbsolute } from "node:path";
import { ownValue } from "../config/own.ts";

/** One accepted entry of package.json workspaces: a literal directory or one trailing `/*`. */
export type WorkspacePattern =
  | { readonly kind: "literal"; readonly entry: string; readonly dir: string }
  | { readonly kind: "glob"; readonly entry: string; readonly dir: string };

export interface WorkspacePatterns {
  readonly entries: readonly string[];
  readonly patterns: readonly WorkspacePattern[];
}

export type PatternResult =
  | { readonly ok: true; readonly value: WorkspacePatterns }
  | { readonly ok: false; readonly problems: readonly string[] };

interface Entries {
  readonly entries: readonly string[];
}

interface EntryProblem {
  readonly problem: string;
}

const ALLOWED_KEYS = new Set(["packages", "catalog", "catalogs", "nohoist"]);
const UNSUPPORTED = "unsupported workspace glob; use a literal directory or <dir>/*";
const FORBIDDEN = ["!", "{", "}", "?", "[", "]", "**", "\\"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringsOf(value: readonly unknown[]): readonly string[] | undefined {
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    out.push(item);
  }
  return out;
}

function arrayEntries(value: unknown): Entries | EntryProblem {
  if (!Array.isArray(value)) return { problem: "workspaces packages must be an array of strings" };
  if (value.length === 0) return { problem: "workspaces packages must not be empty" };
  const entries = stringsOf(value);
  return entries === undefined
    ? { problem: "workspaces packages entries must be strings" }
    : { entries };
}

function extraKey(workspaces: Record<string, unknown>): string | undefined {
  return Object.keys(workspaces).find((key) => !ALLOWED_KEYS.has(key));
}

function objectEntries(workspaces: Record<string, unknown>): Entries | EntryProblem {
  const extra = extraKey(workspaces);
  if (extra !== undefined) return { problem: `workspaces has unsupported key "${extra}"` };
  return arrayEntries(ownValue(workspaces, "packages"));
}

function entriesOf(workspaces: unknown): Entries | EntryProblem {
  if (Array.isArray(workspaces)) return arrayEntries(workspaces);
  return isRecord(workspaces)
    ? objectEntries(workspaces)
    : { problem: "workspaces must be an array or an object" };
}

function blankProblem(entry: string): string | undefined {
  return entry.length === 0 || entry.trim() !== entry
    ? "workspace entry must not be empty or padded"
    : undefined;
}

function absoluteProblem(entry: string): string | undefined {
  return isAbsolute(entry) ? "workspace entry must be relative" : undefined;
}

function blankOrAbsolute(entry: string): string | undefined {
  return blankProblem(entry) ?? absoluteProblem(entry);
}

function segmentsProblem(entry: string): string | undefined {
  const segments = entry.split("/");
  return segments.includes("..") || segments.includes(".") || segments.includes("")
    ? "workspace entry must have literal relative segments"
    : undefined;
}

function forbiddenProblem(entry: string): string | undefined {
  const forbidden = FORBIDDEN.find((marker) => entry.includes(marker));
  return forbidden === undefined ? undefined : UNSUPPORTED;
}

function starShape(entry: string): boolean {
  return entry.endsWith("/*");
}

function prefixStar(entry: string): boolean {
  return entry.slice(0, -2).includes("*");
}

function starProblem(entry: string): string | undefined {
  if (!entry.includes("*")) return undefined;
  if (!starShape(entry) || prefixStar(entry)) return UNSUPPORTED;
  return undefined;
}

function patternProblem(entry: string): string | undefined {
  return (
    blankOrAbsolute(entry) ??
    segmentsProblem(entry) ??
    forbiddenProblem(entry) ??
    starProblem(entry)
  );
}

function patternOf(entry: string): WorkspacePattern | string {
  const problem = patternProblem(entry);
  if (problem !== undefined) return problem;
  return entry.endsWith("/*")
    ? { kind: "glob", entry, dir: entry.slice(0, -2) }
    : { kind: "literal", entry, dir: entry };
}

function patternsFrom(entries: readonly string[]): PatternResult {
  const patterns: WorkspacePattern[] = [];
  const problems: string[] = [];
  for (const entry of entries) {
    const made = patternOf(entry);
    if (typeof made === "string") problems.push(`${entry}: ${made}`);
    else patterns.push(made);
  }
  return problems.length === 0
    ? { ok: true, value: { entries, patterns } }
    : { ok: false, problems };
}

type Raw =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly problem: string };

function rawOf(pkg: unknown): Raw {
  if (!isRecord(pkg)) return { ok: false, problem: "package.json must be an object" };
  const raw = ownValue(pkg, "workspaces");
  if (raw === undefined || raw === null)
    return { ok: false, problem: "package.json has no workspaces" };
  return { ok: true, value: raw };
}

/** Reads both `workspaces: ["..."]` and the Bun/Yarn object form (R7.1) into validated patterns. */
export function parseWorkspaces(pkg: unknown): PatternResult {
  const read = rawOf(pkg);
  if (!read.ok) return { ok: false, problems: [read.problem] };
  const found = entriesOf(read.value);
  if ("problem" in found) return { ok: false, problems: [found.problem] };
  return patternsFrom(found.entries);
}
