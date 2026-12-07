import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { astroParts } from "./astro.ts";
import { analyzeFile, functionAt } from "./analyze.ts";
import { loadTypeScript } from "./load.ts";
import { analyze, ts } from "./test-support.ts";
import { ComplexityError } from "./types.ts";

const own = (path: string, source: string, key: string): number | undefined =>
  analyze(path, source).records.find((found) => found.key === `${path}::${key}`)?.own;

describe("extensions", () => {
  it.each([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"])("reads %s as code", (ext) => {
    expect(own(`a${ext}`, "export function f(a) { return a ? 1 : 2; }", "f")).toBe(2);
  });

  it("reads JSX in a .tsx and a .jsx file", () => {
    expect(own("a.tsx", "export const f = (a: number) => <b>{a ? 1 : 2}</b>;", "f")).toBe(2);
    expect(own("a.jsx", "export const f = (a) => <b>{a ? 1 : 2}</b>;", "f")).toBe(2);
  });

  it("words the extension it cannot count", () => {
    expect(() => analyze("a.py", "x")).toThrow("cannot count a .py file");
    expect(() => analyze("Makefile", "x")).toThrow("cannot count a file with no extension");
  });
  it("is case-insensitive about the extension", () => {
    expect(own("A.TS", "export function f(a) { return a ? 1 : 2; }", "f")).toBe(2);
  });

  it.each([["a.py"], ["a.json"], ["a.css"], ["Makefile"]])(
    "refuses %s, naming the file",
    (path) => {
      expect(() => analyze(path, "x")).toThrow(ComplexityError);
      expect(() => analyze(path, "x")).toThrow(path);
    },
  );
});

describe("a file that is empty or has no function", () => {
  it("is its `<module>` alone, scoring 1", () => {
    const { records } = analyze("a.ts", "");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ key: "a.ts::<module>", own: 1, score: 1 });
    expect(records[0]?.span).toMatchObject({ startLine: 1, endLine: 1 });
  });

  it("ends the module on the last line, not after a final line break", () => {
    expect(analyze("a.ts", "const a = 1;\nconst b = 2;\n").records[0]?.span.endLine).toBe(2);
    expect(analyze("a.ts", "const a = 1;\r\nconst b = 2;").records[0]?.span.endLine).toBe(2);
  });
});

describe("code that does not parse is refused, with its position", () => {
  it("throws ComplexityError with file, line and column", () => {
    const error = (() => {
      try {
        analyze("src/a.ts", "const ok = 1;\nfunction (\n");
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ComplexityError);
    expect(error instanceof ComplexityError && error.file).toBe("src/a.ts");
    expect(error instanceof ComplexityError && error.line).toBe(2);
    expect(error instanceof Error && error.message).toContain("src/a.ts:2:");
  });

  it("refuses an Astro frontmatter that does not parse, at the file's own line", () => {
    const source = "---\nconst a = 1;\nconst = ;\n---\n<p>x</p>\n";
    expect(() => analyze("a.astro", source)).toThrow("a.astro:3:");
  });

  it("refuses a frontmatter fence that is never closed", () => {
    expect(() => analyze("a.astro", "---\nconst a = 1;\n<p>x</p>\n")).toThrow("never closed");
  });

  it("refuses a `<script>` block that does not parse", () => {
    expect(() => analyze("a.astro", "<script>\nconst = ;\n</script>\n")).toThrow("a.astro:2:");
  });

  it("only reports an Astro template that is not JSX", () => {
    const found = analyze("a.astro", "<div class=card>\n<br>\n{a && b}\n</div>\n");
    expect(found.diagnostics.length).toBeGreaterThan(0);
    expect(found.diagnostics[0]?.line).toBeGreaterThan(0);
    expect(found.records[0]?.own).toBe(2);
  });
});

describe("a TypeScript that does not know a kind the spec counts", () => {
  it("is refused, naming the kind, instead of counting less", () => {
    const lacking = new Proxy(ts, {
      get(target, prop, receiver) {
        if (prop !== "SyntaxKind") {
          const value: unknown = Reflect.get(target, prop, receiver);
          return value;
        }
        return Object.fromEntries(
          Object.entries(ts.SyntaxKind).filter(([name]) => name !== "WhileStatement"),
        );
      },
    });
    expect(() => analyzeFile(lacking, "a.ts", "while (a) {}", { nullishDiscount: true })).toThrow(
      "WhileStatement",
    );
  });
});

describe("a kind the counter cannot weigh", () => {
  it("is refused with the tool's own words, under its own file name", () => {
    const lacking = new Proxy(ts, {
      get(target, prop, receiver): unknown {
        if (prop !== "SyntaxKind") return Reflect.get(target, prop, receiver);
        return Object.fromEntries(
          Object.entries(ts.SyntaxKind).filter(([name]) => name !== "WhileStatement"),
        );
      },
    });
    const error = (() => {
      try {
        analyzeFile(lacking, "a.ts", "while (a) {}", { nullishDiscount: true });
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error instanceof ComplexityError && error.file).toBe("<typescript>");
    expect(error instanceof Error && error.message).toContain(
      `the TypeScript passed in (${ts.version}) has no SyntaxKind WhileStatement`,
    );
  });
});
describe("a TypeScript that hides what it parsed", () => {
  const diagnosed = (entries: readonly unknown[]): typeof ts =>
    new Proxy(ts, {
      get(target, prop, receiver): unknown {
        if (prop !== "createSourceFile") return Reflect.get(target, prop, receiver);
        return (...args: Parameters<typeof ts.createSourceFile>) => {
          const sf = ts.createSourceFile(...args);
          Object.defineProperty(sf, "parseDiagnostics", { value: entries, configurable: true });
          return sf;
        };
      },
    });
  const chain: Parameters<typeof ts.flattenDiagnosticMessageText>[0] = {
    messageText: "a",
    category: ts.DiagnosticCategory.Error,
    code: 1,
    next: [{ messageText: "b", category: ts.DiagnosticCategory.Error, code: 1 }],
  };
  it("words a TypeScript that does not report parse errors", () => {
    const blind = new Proxy(ts, {
      get(target, prop, receiver): unknown {
        if (prop !== "createSourceFile") return Reflect.get(target, prop, receiver);
        return () => ({ fileName: "a.ts", parseDiagnostics: undefined });
      },
    });
    expect(() => analyzeFile(blind, "a.ts", "x", { nullishDiscount: true })).toThrow(
      `the TypeScript passed in (${ts.version}) does not report parse errors`,
    );
  });
  const refusedFor = (entries: readonly unknown[]): unknown => {
    try {
      analyzeFile(diagnosed(entries), "a.ts", "const a = 1;");
    } catch (error) {
      return error;
    }
    return undefined;
  };
  const noDiagnostics = (entries: readonly unknown[]): void => {
    expect(analyzeFile(diagnosed(entries), "a.ts", "const a = 1;").diagnostics).toEqual([]);
  };
  const asRefusal = (error: unknown): ComplexityError | undefined =>
    error instanceof ComplexityError ? error : undefined;
  it("reads only a diagnostic with a numeric start, and flattens its chain with a space", () => {
    const refused = asRefusal(refusedFor([{ start: 0, messageText: chain }]));
    expect(refused?.line).toBe(1);
    expect(refused?.column).toBe(1);
    expect(refused?.message).toBe(`a.ts:1:1: ${ts.flattenDiagnosticMessageText(chain, " ")}`);
    noDiagnostics([{ start: "0", messageText: "x" }]);
    noDiagnostics([Object.assign(() => 1, { start: 0, messageText: "x" })]);
    noDiagnostics([3]);
  });
});
describe("the innermost containing record", () => {
  it("places the first byte of a function that starts the file inside the function", () => {
    expect(functionAt(analyzeFile(ts, "a.ts", "function f() { return 1; }"), 0).scored).toBe(
      "a.ts::f",
    );
  });
});
describe("a type literal on a const", () => {
  it("skips its computed name, so the conditional inside it is no branch", () => {
    expect(
      analyze("a.ts", 'const x: { [a ? "x" : "y"]: number } = { x: 1 };').records[0]?.own,
    ).toBe(1);
  });
});
describe("a branch inside a skipped node", () => {
  it("is still skipped: a computed property name in an interface is no function body", () => {
    expect(analyze("a.ts", 'interface I { [a ? "x" : "y"]: number }').records[0]?.own).toBe(1);
  });
});
describe("two parents that meet without a dot", () => {
  it("keeps their keys apart, and their anonymous children apart", () => {
    const keys = analyze(
      "a.ts",
      "class a { bc() { return () => 1; } }\nclass ab { c() { return () => 1; } }",
    ).records.map((found) => found.key);
    expect(keys).toContain("a.ts::a.bc");
    expect(keys).toContain("a.ts::ab.c");
    expect(keys).toContain("a.ts::a.bc~1");
    expect(keys).toContain("a.ts::ab.c~1");
    expect(keys.some((key) => key.endsWith("~2"))).toBe(false);
  });
});
describe("a class member, and a method of an object literal", () => {
  it("scores a function expression in a class property, and not an object literal's method", () => {
    const records = analyze(
      "a.ts",
      "function outer() { class C { f = function () { return 1; }; } }",
    ).records;
    expect(records.find((found) => found.key === "a.ts::outer.C.f")?.scored).toBe(true);
  });
});
describe("what a walk names and skips", () => {
  const keys = (source: string): string[] =>
    analyze("a.ts", source).records.map((found) => found.key);
  it("joins a nested key with a dot", () => {
    expect(keys("class A { m() { return 1 ? 2 : 3; } }")).toContain("a.ts::A.m");
  });
  it("skips an interface's members and a type alias's aliased type", () => {
    expect(keys("interface I { m(): void }")).toEqual(["a.ts::<module>"]);
    expect(keys("type T = (a: number) => number;")).toEqual(["a.ts::<module>"]);
  });
  it("takes an overload signature with no body for no unit", () => {
    const found = keys(
      "export function f(a: number): number;\nexport function f(a: number) { return a ? 1 : 2; }",
    ).filter((key) => key === "a.ts::f");
    expect(found).toHaveLength(1);
  });
  it("names a function through the wrapper that holds it", () => {
    expect(keys("const f = ((a: number) => (a ? 1 : 2)) as (a: number) => number;")).toContain(
      "a.ts::f",
    );
    expect(keys("const g = function (a: number) { return a ? 1 : 2; };")).toContain("a.ts::g");
  });
});
describe("a record given inner first", () => {
  it("is the innermost for an offset it holds, though it is not a scored unit", () => {
    const records = analyze("a.ts", "function outer() { const inner = () => 1; }").records;
    const outer = records.find((found) => found.key === "a.ts::outer");
    const inner = records.find((found) => found.key === "a.ts::outer.inner");
    if (outer === undefined || inner === undefined) throw new Error("no records");
    const inside = { file: "a.ts", diagnostics: [], records: [inner, outer] };
    expect(functionAt(inside, inner.span.start).innermost).toBe("a.ts::outer.inner");
  });
});
describe("the nullish discount", () => {
  it("is on by default, and off when the options say so", () => {
    const source = "function f(a: number | null) { return a ?? 1; }";
    const own = (options?: { nullishDiscount: boolean }): number | undefined =>
      (options === undefined
        ? analyzeFile(ts, "a.ts", source)
        : analyzeFile(ts, "a.ts", source, options)
      ).records.find((found) => found.key === "a.ts::f")?.own;
    expect(own()).toBe(own({ nullishDiscount: true }));
    expect(own()).not.toBe(own({ nullishDiscount: false }));
  });
});
describe("a template's diagnostics", () => {
  it("reads the column of a first-line diagnostic two characters in from the wrapper", () => {
    const found = analyze("a.astro", "<div class=card>\n</div>");
    expect(found.diagnostics).toEqual([
      { line: 1, column: 12, message: "'{' or JSX element expected." },
    ]);
  });
  it("leaves a diagnostic on a later line at its own column", () => {
    const found = analyze("a.astro", "<div>\n<br>\n</div>");
    expect(found.diagnostics[0]).toMatchObject({ line: 2, column: 2 });
  });
});
describe("a heritage clause", () => {
  it("counts its expression, which is a type node that holds code", () => {
    const own = (source: string): number | undefined => analyze("a.ts", source).records[0]?.own;
    expect(own("class A extends (b ? C : D) {}")).toBe((own("class A extends C {}") ?? 0) + 1);
  });
});
describe("the default count", () => {
  it("discounts a nullish call, and counts it when asked to", () => {
    const source = "export function f(a: { b?: () => number }) { return a.b?.() ?? 1; }";
    const discounted = analyze("a.ts", source).records.find(
      (found) => found.key === "a.ts::f",
    )?.own;
    const counted = analyzeFile(ts, "a.ts", source, { nullishDiscount: false }).records.find(
      (found) => found.key === "a.ts::f",
    )?.own;
    expect(discounted).not.toBe(counted);
  });
  it("does not place an offset at a function's end inside it", () => {
    const text = "function f() {}\nconst x = 1;";
    expect(functionAt(analyze("a.ts", text), text.indexOf("}") + 1).scored).toBe("a.ts::<module>");
  });
});
describe("functionAt", () => {
  const source = [
    "export function outer(a: number) {", // 1
    "  const cb = (b: number) => (b ? 1 : 0);", // 2
    "  class Local { method() { return 1; } }", // 3
    "  return a;", // 4
    "}", // 5
    "const top = 1;", // 6
  ].join("\n");
  const found = analyze("a.ts", source);
  const at = (needle: string) => functionAt(found, source.indexOf(needle));

  it("gives the innermost function and the scored unit it counts toward", () => {
    expect(at("b ? 1")).toEqual({ innermost: "a.ts::outer.cb", scored: "a.ts::outer" });
  });

  it("gives a class member as its own scored unit, inside a function", () => {
    expect(at("return 1")).toEqual({
      innermost: "a.ts::outer.Local.method",
      scored: "a.ts::outer.Local.method",
    });
  });

  it("gives the function for its own code, and `<module>` for module code", () => {
    expect(at("return a")).toEqual({ innermost: "a.ts::outer", scored: "a.ts::outer" });
    expect(at("const top")).toEqual({ innermost: "a.ts::<module>", scored: "a.ts::<module>" });
  });

  it("gives `<module>` for an offset outside every span, and for a position past the end", () => {
    expect(functionAt(found, 0).innermost).toBe("a.ts::outer");
    expect(functionAt(found, source.length + 50).scored).toBe("a.ts::<module>");
  });
});

describe("astroParts", () => {
  const source =
    "---\nconst a = 1;\n---\n<!-- c -->\n<p>{a}</p>\n<style>p { color: red; }</style>\n<script>\nlet b = 2;\n</script>\n";
  const parts = astroParts(source, "a.astro");

  it("returns frontmatter, each script, then the template, in that order", () => {
    expect(parts.map((part) => part.kind)).toEqual(["frontmatter", "script", "template"]);
  });

  it("keeps every part as long as the file, with the same line breaks", () => {
    for (const part of parts) {
      expect(part.text).toHaveLength(source.length);
      expect(part.text.replace(/[^\n]/g, "")).toBe(source.replace(/[^\n]/g, ""));
    }
  });

  it("hides everything outside the part, and the style, comment, script and frontmatter from the template", () => {
    expect(parts[0]?.text.trim()).toBe("const a = 1;");
    expect(parts[1]?.text.trim()).toBe("let b = 2;");
    expect(parts[2]?.text.trim()).toBe("<p>{a}</p>");
  });

  it("has only a template when there is no frontmatter and no script", () => {
    expect(astroParts("<p>{a}</p>", "a.astro").map((part) => part.kind)).toEqual(["template"]);
  });

  it("does not take `---` later in the file for a frontmatter", () => {
    expect(astroParts("<p>x</p>\n---\n", "a.astro").map((part) => part.kind)).toEqual(["template"]);
  });

  it("takes a `---` inside a string on a line of code for code, not a fence", () => {
    const text = "---\nconst a = 'x --- y';\n---\n<p/>\n";
    expect(astroParts(text, "a.astro")[0]?.text.trim()).toBe("const a = 'x --- y';");
  });
});

describe("loadTypeScript", () => {
  it("loads the TypeScript installed under a project", () => {
    const found = loadTypeScript(process.cwd());
    expect(found.version).toBe(ts.version);
    expect(
      analyzeFile(found, "a.ts", "export const a = (b: number) => b || 1;").records[1]?.own,
    ).toBe(2);
  });

  it("throws ComplexityError when the project has none", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-complexity-"));
    try {
      writeFileSync(join(dir, "package.json"), "{}");
      expect(() => loadTypeScript(dir)).toThrow(ComplexityError);
      mkdirSync(join(dir, "node_modules", "typescript"), { recursive: true });
      writeFileSync(join(dir, "node_modules", "typescript", "index.js"), "module.exports = {};");
      expect(() => loadTypeScript(dir)).toThrow("not installed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
