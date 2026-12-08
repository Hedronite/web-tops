import { ownValue } from "../../config/own.ts";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isRecord } from "../../layers/hygiene/tooling.ts";
import type { Observed } from "./types.ts";

/** What a tool wrote about the twins, read into findings: `undefined` when it is not the shape the tool writes. */
export type Reading = readonly Observed[] | undefined;

/** A path under `root`, with `/` separators: how a twin file is named everywhere. */
export function underRoot(root: string, path: string): string {
  return relative(root, isAbsolute(path) ? path : resolve(root, path))
    .split(sep)
    .join("/");
}

/** ESLint's own words for a message with no rule: a directive nobody needs, or a file it could not read. */
function ruleOf(message: Record<string, unknown>): string {
  if (typeof message["ruleId"] === "string") {
    return message["ruleId"];
  }
  const text = message["message"];
  return typeof text === "string" && text.startsWith("Unused eslint-disable directive")
    ? "reportUnusedDisableDirectives"
    : "eslint-fatal";
}

/** The rule a finding gets when its tool could not evaluate the file: it did not parse, or no config reaches it. */
function notEvaluated(): readonly string[] {
  return ["eslint-fatal", "stylelint-fatal"];
}

/** Whether a finding says its file was not evaluated, rather than that a rule fired on it. */
export const isNotEvaluated = (rule: string): boolean => notEvaluated().includes(rule);

function messageFinding(root: string, file: unknown, message: Record<string, unknown>): Observed {
  return {
    file: underRoot(root, String(file)),
    line: typeof message["line"] === "number" ? message["line"] : 0,
    rule: ruleOf(message),
  };
}

type Item = Record<string, unknown>;

/** The items under `key` of each file result in a formatter's JSON, as findings; undefined when it is no array. */
function collect(
  json: unknown,
  key: string,
  build: (entry: Item, item: Item) => Observed,
): Reading {
  if (!Array.isArray(json)) {
    return undefined;
  }
  return json
    .filter(isRecord)
    .flatMap((entry) => recordsUnder(entry, key).map((item) => build(entry, item)));
}

/** The records under a key of a file result: none when it holds no array, and a value that is no record is not one. */
const recordsUnder = (entry: Item, key: string): Item[] => {
  const items = ownValue(entry, key);
  return Array.isArray(items) ? items.filter(isRecord) : [];
};

/** The findings in ESLint's JSON formatter output (`[{ filePath, messages: [{ ruleId, line, message }] }]`). */
export function readEslint(root: string, json: unknown): Reading {
  return collect(json, "messages", (entry, message) =>
    messageFinding(root, entry["filePath"], message),
  );
}

/** A Stylelint warning's own rule, or `stylelint-fatal` for one with none (a file it could not read). */
const warningRule = (warning: Item): string =>
  typeof warning["rule"] === "string" && warning["rule"] !== ""
    ? warning["rule"]
    : "stylelint-fatal";

/** The findings in Stylelint's JSON formatter output (`[{ source, warnings: [{ rule, line, text }] }]`). */
export function readStylelint(root: string, json: unknown): Reading {
  return collect(json, "warnings", (entry, warning) => ({
    file: underRoot(root, String(entry["source"])),
    line: typeof warning["line"] === "number" ? warning["line"] : 0,
    rule: warningRule(warning),
  }));
}

/** `src/a.ts(3,19): error TS7006: ...` as `tsc --pretty false` prints it. */
function diagnosticLine(): RegExp {
  return /(.+?)\((\d+),\d+\): error (TS\d+):/u;
}

/** A diagnostic with no file, such as a config error: the run cannot be trusted to have read the twins. */
function filelessError(): RegExp {
  return /^error TS\d+:/mu;
}

const group = (match: RegExpExecArray, index: number): string => String(match[index]);

function diagnosticOf(root: string, cwd: string, line: string): Observed[] {
  const found = diagnosticLine().exec(line);
  return found === null
    ? []
    : [
        {
          file: underRoot(root, resolve(cwd, group(found, 1))),
          line: Number(group(found, 2)),
          rule: group(found, 3),
        },
      ];
}

/** The diagnostics of `tsc --pretty false` that name a file, or undefined when one does not (a config error). */
export function readTsc(root: string, cwd: string, text: string): Reading {
  return filelessError().test(text)
    ? undefined
    : text.split("\n").flatMap((line) => diagnosticOf(root, cwd, line));
}
