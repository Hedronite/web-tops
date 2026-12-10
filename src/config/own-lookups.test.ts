import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { insideOwnValue, keyProblem } from "./own-lookups.mjs";
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** The computed keys of `source` at `path`, each with whether the rule would flag it. */
function flagged(source: string, path = "probe.ts"): readonly (readonly [string, boolean])[] {
  const dir = mkdtempSync(join(tmpdir(), "wt-own-lookups-"));
  made.push(dir);
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
  });
  const checker = program.getTypeChecker();
  const found: (readonly [string, boolean])[] = [];
  const judge = (node: ts.ElementAccessExpression): readonly [string, boolean] => {
    const key = node.argumentExpression;
    return [key.getText(), keyProblem(checker, node.expression, key) && !insideOwnValue(node)];
  };
  const visit = (node: ts.Node): void => {
    if (ts.isElementAccessExpression(node)) found.push(judge(node));
    ts.forEachChild(node, visit);
  };
  const rootFile = program.getSourceFile(file);
  if (rootFile !== undefined) visit(rootFile);
  return found;
}
const TYPES = [
  "declare const box: Record<string, number>;",
  "declare const other: Record<string, number>;",
  "declare const part: string;",
  "declare const ok: boolean;",
].join("\n");
const flaggedKeys = (source: string, path = "probe.ts"): readonly string[] =>
  flagged(source, path)
    .filter(([, flaggedOne]) => flaggedOne)
    .map(([key]) => key);
describe("the own-lookups guard", () => {
  it("allows a literal key, a numeric index, a closed union, a keyof a fixed type, and a Map", () => {
    const found = flagged(
      [
        'const literal = ({ a: 1 })["a"];',
        "const list = [1, 2]; const numeric = list[0]; const byIndex = list[1 - 1];",
        'type Pages = "routes" | "pages"; const closed = ({} as Record<Pages, number>)["routes"];',
        'interface Fixed { a: number } const pinned = ({} as Fixed)["a"];',
        'const map = new Map<string, number>(); const fromMap = map.get("a");',
        'const key = "a" as const; const alsoLiteral = ({ a: 1 })[key];',
      ].join("\n"),
    );
    expect(found.filter(([, flaggedOne]) => flaggedOne)).toEqual([]);
  });
  it("flags a string-indexed record, an any key, a template key, a write, and a comparison", () => {
    const found = flagged(
      [
        TYPES,
        "declare const loose: any;",
        "const read = box[part];",
        "const anyKey = box[loose];",
        "const template = box[`a${part}`];",
        "box[part] = 1;",
        "const compared = box[part] === 1;",
        "delete box[part];",
      ].join("\n"),
    );
    expect(found.map(([key]) => key)).toEqual([
      "part",
      "loose",
      "`a${part}`",
      "part",
      "part",
      "part",
    ]);
    expect(found.every(([, flaggedOne]) => flaggedOne)).toBe(true);
  });
  it("flags every guard that is not this exact hasOwn in the taken branch", () => {
    expect(
      flaggedKeys(
        [
          TYPES,
          "declare function ownValue(record: Record<string, number>, key: string): number | undefined;",
          "const argument = ownValue(other, box[part]);",
          "const whenFalse = Object.hasOwn(box, part) ? 0 : box[part];",
          "const otherObject = Object.hasOwn(other, part) ? box[part] : 0;",
          "const anyReceiver = foo.hasOwn(box, part) ? box[part] : 0;",
          "const orCondition = (Object.hasOwn(box, part) || ok) ? box[part] : 0;",
          "const inElse = if (ok) { 0; } else { box[part]; }",
        ].join("\n"),
      ),
    ).toEqual(["part", "part", "part", "part", "part", "part"]);
  });
  it("allows this exact hasOwn on the same object and key, in the taken branch", () => {
    expect(
      flaggedKeys(
        [
          TYPES,
          "const plain = Object.hasOwn(box, part) ? box[part] : 0;",
          "const narrowed = (node: unknown, key: string): unknown =>",
          '  typeof node === "object" && node !== null && Object.hasOwn(node, key) ? node[key] : undefined;',
        ].join("\n"),
      ),
    ).toEqual([]);
  });
  it("exempts only the read inside ownValue, in src/config/own.ts", () => {
    const found = flagged(
      [
        "export const ownValue = <Value>(",
        "  record: Readonly<Record<string, Value>> | undefined,",
        "  key: string,",
        "): Value | undefined =>",
        "  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;",
      ].join("\n"),
      "src/config/own.ts",
    );
    expect(found).toEqual([["key", false]]);
    // A file of the same name elsewhere, and a function of the same name elsewhere, buy no exemption.
    expect(
      flaggedKeys("declare const box: Record<string, number>; const x = box[key];", "other/own.ts"),
    ).toEqual(["key"]);
    expect(
      flaggedKeys(
        [
          TYPES,
          "const ownValue = (record: Record<string, number>, key: string): number | undefined => record[key];",
          "const x = box[part];",
        ].join("\n"),
      ),
    ).toEqual(["key", "part"]);
  });
});
