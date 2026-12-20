import type { GateOptions, ShardSpec, Tier } from "./types.ts";

export type ParsedOptions =
  | { readonly ok: true; readonly options: GateOptions }
  | { readonly ok: false; readonly error: string };

/** The options as the arguments fill them in. */
const MAX_SHARDS = 6;

interface Draft {
  maxTier: Tier;
  only?: string;
  base?: string;
  shard?: ShardSpec;
  join?: string;
  joinTests?: string;
  keepGoing: boolean;
  json: boolean;
  dryRun: boolean;
  all: boolean;
  changed: boolean;
}

/** Reads the value that follows a flag (`--flag=value` or the next argument). */
type TakeValue = () => string | undefined;

/** Applies one flag that takes a value; the result is the usage error, if there is one. */
type ValuedFlag = (draft: Draft, take: TakeValue) => string | undefined;

const TIERS: ReadonlyMap<string, Tier> = new Map<string, Tier>([
  ["0", 0],
  ["1", 1],
  ["2", 2],
  ["3", 3],
]);

const SWITCHES: ReadonlyMap<string, "keepGoing" | "json" | "dryRun" | "all" | "changed"> = new Map([
  ["--keep-going", "keepGoing"],
  ["--json", "json"],
  ["--dry-run", "dryRun"],
  ["--all", "all"],
  ["--changed", "changed"],
] as const);

const maxTier: ValuedFlag = (draft, take) => {
  const value = take();
  const tier = value === undefined ? undefined : TIERS.get(value);
  if (tier === undefined) {
    return `--max-tier takes 0, 1, 2 or 3, got ${value ?? "nothing"}`;
  }
  draft.maxTier = tier;
  return undefined;
};

const only: ValuedFlag = (draft, take) => {
  const value = take();
  if (value === undefined || value === "") {
    return "--only takes a layer id";
  }
  if (draft.only !== undefined) {
    return "--only is given once";
  }
  draft.only = value;
  return undefined;
};

const base: ValuedFlag = (draft, take) => {
  const value = take();
  if (value === undefined || value === "") {
    return "--base takes a git ref";
  }
  draft.base = value;
  return undefined;
};

const shardRangeError = (index: number, count: number, value: string): string | undefined =>
  count > MAX_SHARDS
    ? `--shard supports at most ${String(MAX_SHARDS)} shards, got ${value}`
    : index > count
      ? `--shard index must not exceed count (1 <= i <= n), got ${value}`
      : undefined;

function parseShardSpec(value: string): ShardSpec | string {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(value);
  if (match === null) {
    return `--shard takes i/n (positive integers), got ${value}`;
  }
  const index = Number(match[1]);
  const count = Number(match[2]);
  return shardRangeError(index, count, value) ?? { index, count };
}

function readShard(draft: Draft, value: string): string | undefined {
  if (draft.shard !== undefined) {
    return "--shard is given once";
  }
  const parsed = parseShardSpec(value);
  if (typeof parsed === "string") {
    return parsed;
  }
  draft.shard = parsed;
  return undefined;
}

const shard: ValuedFlag = (draft, take) => {
  const value = take();
  return value === undefined || value === "" ? "--shard takes i/n" : readShard(draft, value);
};

/** A flag that names one directory, given once. */
const directoryFlag =
  (flag: "--join" | "--join-tests", key: "join" | "joinTests"): ValuedFlag =>
  (draft, take) => {
    const value = take();
    if (value === undefined || value === "") {
      return `${flag} takes a directory`;
    }
    if (draft[key] !== undefined) {
      return `${flag} is given once`;
    }
    draft[key] = value;
    return undefined;
  };

const VALUED: ReadonlyMap<string, ValuedFlag> = new Map([
  ["--max-tier", maxTier],
  ["--only", only],
  ["--base", base],
  ["--shard", shard],
  ["--join", directoryFlag("--join", "join")],
  ["--join-tests", directoryFlag("--join-tests", "joinTests")],
]);

/** Splits `--flag=value` into its parts; a bare `--flag` has no value. */
function split(argument: string): [string, string | undefined] {
  const at = argument.indexOf("=");
  return at === -1 ? [argument, undefined] : [argument.slice(0, at), argument.slice(at + 1)];
}

function unknownFlag(flag: string, argument: string): string {
  return flag.startsWith("--") ? `unknown option "${flag}"` : `unexpected argument "${argument}"`;
}

function applyFlag(
  draft: Draft,
  flag: string,
  argument: string,
  take: TakeValue,
): string | undefined {
  const toggle = SWITCHES.get(flag);
  if (toggle !== undefined) {
    draft[toggle] = true;
    return undefined;
  }
  const valued = VALUED.get(flag);
  return valued === undefined ? unknownFlag(flag, argument) : valued(draft, take);
}

function optionalJoin(draft: Draft): Pick<GateOptions, "join" | "joinTests"> {
  return {
    ...(draft.join === undefined ? {} : { join: draft.join }),
    ...(draft.joinTests === undefined ? {} : { joinTests: draft.joinTests }),
  };
}

function optionalOf(
  draft: Draft,
): Pick<GateOptions, "only" | "base" | "shard" | "join" | "joinTests"> {
  return {
    ...(draft.only === undefined ? {} : { only: draft.only }),
    ...(draft.base === undefined ? {} : { base: draft.base }),
    ...(draft.shard === undefined ? {} : { shard: draft.shard }),
    ...optionalJoin(draft),
  };
}

function optionsOf(draft: Draft): GateOptions {
  return {
    maxTier: draft.maxTier,
    ...optionalOf(draft),
    ...(draft.changed ? { changed: true } : {}),
    keepGoing: draft.keepGoing,
    json: draft.json,
    dryRun: draft.dryRun,
    all: draft.all,
  };
}

/** Parses `webtops gate` arguments (WEB_TOPS.md section 12). A usage error is exit 2. */
const loneJoinTests = (draft: Draft): string | undefined =>
  draft.joinTests === undefined || draft.only !== undefined
    ? undefined
    : "--join-tests needs --join or --only";

const shardJoinTests = (draft: Draft): string | undefined =>
  draft.joinTests !== undefined && draft.shard !== undefined
    ? "--join-tests and --shard cannot be used together"
    : undefined;
function joinStructuralConflict(draft: Draft): string | undefined {
  const both = shardJoinTests(draft);
  if (both !== undefined) return both;
  if (draft.join === undefined) return loneJoinTests(draft);
  return draft.shard !== undefined ? "--join and --shard cannot be used together" : undefined;
}

function joinOnlyConflict(draft: Draft, allowJoinOnly: boolean | undefined): string | undefined {
  return draft.only === undefined || allowJoinOnly
    ? undefined
    : "--join and --only cannot be used together";
}

function joinConflict(draft: Draft, allowJoinOnly: boolean | undefined): string | undefined {
  const structural = joinStructuralConflict(draft);
  if (structural !== undefined) return structural;
  return draft.join === undefined ? undefined : joinOnlyConflict(draft, allowJoinOnly);
}

export function parseGateArgs(argv: readonly string[], allowJoinOnly?: boolean): ParsedOptions {
  const draft: Draft = {
    maxTier: 1,
    keepGoing: false,
    json: false,
    dryRun: false,
    all: false,
    changed: false,
  };
  const queue = [...argv];
  for (let argument = queue.shift(); argument !== undefined; argument = queue.shift()) {
    const [flag, inline] = split(argument);
    const error = applyFlag(draft, flag, argument, () => inline ?? queue.shift());
    if (error !== undefined) {
      return { ok: false, error };
    }
  }
  const conflict = joinConflict(draft, allowJoinOnly);
  return conflict === undefined
    ? { ok: true, options: optionsOf(draft) }
    : { ok: false, error: conflict };
}
