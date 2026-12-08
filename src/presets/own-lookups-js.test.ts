import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
const root = resolve(import.meta.dirname, "../..");
const NUMERIC = new Set([
  "i",
  "j",
  "k",
  "n",
  "at",
  "index",
  "idx",
  "slot",
  "step",
  "first",
  "last",
  "position",
]);
const NUMERIC_PART = /^(?:\d+|[\w$]+\.(?:index|length))$/u;
/** The scripts a `.ts` file keeps for a child process, with each `${…}` read as one placeholder identifier. */
function embedded(file: string): readonly string[] {
  const text = readFileSync(join(root, file), "utf8");
  const found: string[] = [];
  const marker = "const files = JSON.parse";
  let from = text.indexOf(marker);
  while (from >= 0) {
    const start = text.lastIndexOf("`", from);
    const end = text.indexOf("`;", from);
    if (start >= 0 && end > start) {
      found.push(text.slice(start + 1, end).replaceAll(/\$\{[^}]*\}/gu, "placeholder"));
    }
    from = text.indexOf(marker, from + 1);
  }
  return found;
}
const real = (file: string): string => readFileSync(join(root, file), "utf8");
const SOURCES: readonly (readonly [string, string])[] = [
  ["src/layers/render/drive.mjs", real("src/layers/render/drive.mjs")],
  ["src/layers/render/activity.mjs", real("src/layers/render/activity.mjs")],
  ["src/presets/eslint.js", real("src/presets/eslint.js")],
  ...[
    "src/census/eslint.ts",
    "src/laws/readers/eslint-facts.ts",
    "src/lawdiff/rules.ts",
    "src/lawdiff/style.ts",
  ].flatMap((file) =>
    embedded(file).map((script, index) => [`${file}#${String(index)}`, script] as const),
  ),
];
const parsed = (text: string): ts.SourceFile =>
  ts.createSourceFile("probe.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
interface Guards {
  /** Index texts an own-key guard names. */
  readonly keys: ReadonlySet<string>;
  /** Names of the null-prototype or from-entries maps, which take any key safely. */
  readonly maps: ReadonlySet<string>;
  /** Names of the constants that hold a number. */
  readonly numbers: ReadonlySet<string>;
}
const mapName = (made: string): boolean => /^Object\.(?:create\(null\)|fromEntries\()/u.test(made);
const numberName = (made: string): boolean => /^[+-]?\d+$/u.test(made);
function flagged(
  node: ts.ElementAccessExpression,
  file: ts.SourceFile,
  guards: Guards,
): string | undefined {
  const index = node.argumentExpression.getText(file);
  const base = node.expression.getText(file);
  if (guarded(index, base, guards)) return undefined;
  const write = ts.isBinaryExpression(node.parent) && node.parent.left === node;
  return `${index}${write ? " =" : ""}`;
}
function guardsIn(file: ts.SourceFile): Guards {
  const keys = new Set<string>();
  const maps = new Set<string>();
  const numbers = new Set<string>();
  const note = (made: string, name: string): void => {
    if (mapName(made)) maps.add(name);
    if (numberName(made)) numbers.add(name);
  };
  const declaration = (node: ts.VariableDeclaration): void => {
    if (!ts.isIdentifier(node.name) || node.initializer === undefined) return;
    note(node.initializer.getText(file), node.name.text);
  };
  const hasOwn = (node: ts.CallExpression): void => {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "hasOwn") return;
    const key = node.arguments[1];
    if (key !== undefined) keys.add(key.getText(file));
  };
  const walk = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) declaration(node);
    if (ts.isCallExpression(node)) hasOwn(node);
    ts.forEachChild(node, walk);
  };
  walk(file);
  return { keys, maps, numbers };
}
const numericText = (text: string): boolean =>
  text.split(/\s*[-+%]\s*/u).every((part) => NUMERIC_PART.test(part) || NUMERIC.has(part));
const guarded = (index: string, base: string, guards: Guards): boolean =>
  numericText(index) ||
  guards.numbers.has(index) ||
  guards.keys.has(index) ||
  guards.maps.has(base);
export function unguarded(text: string): string[] {
  const file = parsed(text);
  const guards = guardsIn(file);
  const found: string[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isElementAccessExpression(node)) {
      const one = flagged(node, file, guards);
      if (one !== undefined) found.push(one);
    }
    ts.forEachChild(node, walk);
  };
  walk(file);
  return found;
}
describe("an untyped script reads a computed key only when it owns it", () => {
  it.each(SOURCES)("%s has no unguarded computed key", (_name, text) => {
    expect(unguarded(text).join(", ")).toBe("");
  });
  it("flags an unguarded read and an unguarded write", () => {
    expect(unguarded("const a = box[key];")).toEqual(["key"]);
    expect(unguarded("box[key] = 1;")).toEqual(["key ="]);
  });
  it("takes an own-key guard, a null-prototype map, a numeric constant and a numeric index as guarded", () => {
    expect(unguarded("const a = Object.hasOwn(box, key) ? box[key] : 0;")).toEqual([]);
    expect(unguarded("const seen = Object.create(null); seen[key] = 1; seen[key];")).toEqual([]);
    expect(unguarded("const SAMPLE = 4; reads[SAMPLE];")).toEqual([]);
    expect(unguarded("const a = list[at];")).toEqual([]);
    expect(unguarded("const a = bytes[index + 1];")).toEqual([]);
  });
});
