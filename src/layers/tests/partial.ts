import type { RawFinding } from "../../report/findings.ts";
import { isRecord, parseJson } from "../hygiene/tooling.ts";

/**
 * What one shard of the tests layer hands to the join (WEB_TOPS.md section 11): what it was given, what ran, and
 * what it found. The join trusts none of it about which files exist: it lists those itself.
 */
export interface TestsPartial {
  readonly shard: number;
  readonly shards: number;
  /** The shuffle seed of this shard's run, or null where the project does not shuffle. */
  readonly seed: number | null;
  /** The digest of every test file as this shard listed them. */
  readonly all: string;
  readonly assigned: readonly string[];
  /** The files this shard's results name. */
  readonly ran: readonly string[];
  /** How many tests its results count. */
  readonly total: number;
  /** Whether this shard's run left its coverage report, as one run of its files would; true where it had none to run. */
  readonly coverage: boolean;
  readonly findings: readonly RawFinding[];
}

export const PARTIAL_FILE = "tests-partial.json";

/** The blob report of one shard, beside its partial. */
export const blobFile = (shard: number): string => `blob-${String(shard)}.json`;

const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) >= 0;

const isStrings = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const isFinding = (value: unknown): boolean =>
  isRecord(value) &&
  ["tool", "rule", "verdict", "message"].every((key) => typeof value[key] === "string");

const isSeed = (value: unknown): boolean => value === null || isCount(value);

const FIELDS: Readonly<Record<keyof TestsPartial, (value: unknown) => boolean>> = {
  shard: isCount,
  shards: isCount,
  seed: isSeed,
  all: (value) => typeof value === "string",
  assigned: isStrings,
  ran: isStrings,
  total: isCount,
  coverage: (value) => typeof value === "boolean",
  findings: (value) => Array.isArray(value) && value.every(isFinding),
};

const isPartial = (value: unknown): value is TestsPartial =>
  isRecord(value) && Object.entries(FIELDS).every(([key, holds]) => holds(value[key]));

/** The partial in a file's text, or undefined when the text is not one. */
export function parsePartial(text: string | undefined): TestsPartial | undefined {
  const value = parseJson(text);
  return isPartial(value) ? value : undefined;
}
