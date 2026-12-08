import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { insideOwnValue, keyProblem } from "./own-lookups.mjs";
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** The computed keys of `source`, each with whether the rule would flag it. */
function flagged(source: string): readonly (readonly [string, boolean])[] {
  const dir = mkdtempSync(join(tmpdir(), "wt-own-lookups-"));
  made.push(dir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "probe.ts");
  writeFileSync(file, source);
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, files: [file] }),
  );
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
  });
  const checker = program.getTypeChecker();
  const found: (readonly [string, boolean])[] = [];
  const judge = (node: ts.ElementAccessExpression): readonly [string, boolean] => {
    const key = node.argumentExpression;
    const write = ts.isBinaryExpression(node.parent) && node.parent.left === node;
    return [
      key.getText(),
      keyProblem(checker, node.expression, key) && (write || !insideOwnValue(node)),
    ];
  };
  const visit = (node: ts.Node): void => {
    if (ts.isElementAccessExpression(node)) found.push(judge(node));
    ts.forEachChild(node, visit);
  };
  const rootFile = program.getSourceFile(file);
  if (rootFile !== undefined) visit(rootFile);
  return found;
}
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
  it("flags a string-indexed record, an any key, a template key, and a computed write", () => {
    const found = flagged(
      [
        "declare const box: Record<string, number>;",
        "declare const loose: any;",
        "declare const part: string;",
        "const read = box[part];",
        "const anyKey = box[loose];",
        "const template = box[`a${part}`];",
        "box[part] = 1;",
      ].join("\n"),
    );
    expect(
      flagged(
        [
          "declare const box: Record<string, number>;",
          "declare const part: string;",
          "Object.hasOwn(box, part) ? (box[part] = 1) : 0;",
        ].join("\n"),
      ).map(([key, flaggedOne]) => [key, flaggedOne]),
    ).toEqual([["part", true]]);
    expect(found.map(([key]) => key)).toEqual(["part", "loose", "`a${part}`", "part"]);
    expect(found.every(([, flaggedOne]) => flaggedOne)).toBe(true);
  });
  it("allows a computed key inside the own-key reader", () => {
    const found = flagged(
      [
        "declare function ownValue(record: Record<string, number>, key: string): number | undefined;",
        "declare const box: Record<string, number>;",
        "declare const part: string;",
        "const safe = ownValue(box, part);",
        "const value = ownValue(box, part);",
        "const checked = Object.hasOwn(box, part) ? box[part] : 0;",
      ].join("\n"),
    );
    expect(found.filter(([, flaggedOne]) => flaggedOne)).toEqual([]);
  });
});
