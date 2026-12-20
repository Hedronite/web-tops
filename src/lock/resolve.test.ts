import { mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import {
  ancestorDirs,
  isInside,
  resolveBin,
  resolvePackage,
  resolvePackageBin,
  resolvePackageEntry,
  validPackageName,
} from "./resolve.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const REPO = realpathSync(resolve(import.meta.dirname, "../.."));

function link(path: string, target: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}

function tree(): { readonly root: string; readonly member: string } {
  const root = tempDir();
  const member = join(root, "packages", "a");
  mkdirSync(member, { recursive: true });
  return { root, member };
}

function installed(root: string, name: string, doc: Record<string, unknown>, under = root): string {
  const dir = join(under, "node_modules", name);
  put(dir, "package.json", JSON.stringify({ name, version: "1.0.0", ...doc }));
  return dir;
}

const real = (path: string): string => realpathSync(path);

describe("resolver temp tests run outside the kit checkout", () => {
  it("uses OS temp directories that are not under the repository", () => {
    const dir = real(tempDir());
    expect(dir.startsWith(`${REPO}${sep}`)).toBe(false);
  });
});

describe("resolver helpers enforce names and containment", () => {
  it("accepts one segment or @scope/name and rejects traversal and separators", () => {
    for (const name of ["typescript", "@vitest/coverage-v8", "foo.", "a.b", "foo-bar_baz"]) {
      expect(validPackageName(name), name).toBe(true);
    }
    for (const name of [
      "",
      ".",
      "..",
      ".bin",
      "@scope",
      "@/name",
      "@scope/name/x",
      "@scope/",
      "@scope/.hidden",
      "/name",
      "a/b",
      "a\\b",
      "a\0b",
      "a:b",
      "@scope/a\\b",
      "@scope/a\0b",
      "@scope/a:b",
    ]) {
      expect(validPackageName(name), name).toBe(false);
    }
  });

  it("checks strict containment for equal, parent, sibling-prefix, and absolute paths", () => {
    const root = join(tempDir(), "root");
    expect(isInside(root, join(root, "a", "b"))).toBe(true);
    expect(isInside("/", "/x")).toBe(true);
    expect(isInside(root, root)).toBe(false);
    expect(isInside(root, join(root, ".."))).toBe(false);
    expect(isInside(root, join(root, "..", "root2", "x"))).toBe(false);
    expect(isInside(root, join(root, "a"))).toBe(true);
  });

  it("lists every ancestor directory including the filesystem root", () => {
    const base = tempDir();
    const start = join(base, "a", "b");
    const dirs = ancestorDirs(start);
    expect(dirs[0]).toBe(start);
    expect(dirs).toContain(base);
    let root = base;
    while (dirname(root) !== root) root = dirname(root);
    expect(dirs.at(-1)).toBe(root);
  });
});

describe("resolvePackage walks ancestor node_modules and respects realpaths", () => {
  it("finds a package hoisted at the workspace root from a nested member", () => {
    const { root, member } = tree();
    installed(root, "demo", { version: "1.2.3" });
    const cwd = join(member, "src", "deep");
    mkdirSync(cwd, { recursive: true });
    const found = resolvePackage(cwd, "demo");
    expect(found).toMatchObject({
      name: "demo",
      dir: real(join(root, "node_modules", "demo")),
      manifestPath: real(join(root, "node_modules", "demo", "package.json")),
      version: "1.2.3",
    });
    expect(found?.manifest).toEqual({ name: "demo", version: "1.2.3" });
  });

  it("finds scoped packages and prefers the nearest copy", () => {
    const { root, member } = tree();
    installed(root, "@scope/demo", { version: "1.0.0" });
    installed(member, "@scope/demo", { version: "2.0.0" });
    expect(resolvePackage(member, "@scope/demo")?.version).toBe("2.0.0");
  });

  it("allows a package directory symlink and keeps its real root for containment", () => {
    const { root, member } = tree();
    const external = tempDir();
    put(external, "package.json", JSON.stringify({ name: "demo", version: "3.0.0" }));
    link(join(root, "node_modules", "demo"), external);
    const found = resolvePackage(member, "demo");
    expect(found?.dir).toBe(real(external));
    expect(found?.version).toBe("3.0.0");
  });

  it("starts from a cwd symlink's real directory", () => {
    const { root, member } = tree();
    installed(root, "demo", { version: "1.0.0" });
    const outside = tempDir();
    const linked = join(outside, "member-link");
    link(linked, member);
    expect(resolvePackage(linked, "demo")?.version).toBe("1.0.0");
  });

  it("accepts a package with no usable version while keeping version undefined", () => {
    for (const value of [undefined, 7, "", null]) {
      const { root, member } = tree();
      const manifest: Record<string, unknown> =
        value === undefined ? { name: "demo" } : { name: "demo", version: value };
      const dir = join(root, "node_modules", "demo");
      put(dir, "package.json", JSON.stringify(manifest));
      const found = resolvePackage(member, "demo");
      expect(found?.version).toBeUndefined();
    }
  });

  it.each([
    ["empty", ""],
    ["dot", "."],
    ["parent", ".."],
    ["dot dir", ".bin"],
    ["scoped without name", "@scope"],
    ["scoped empty scope", "@/name"],
    ["scoped extra segment", "@scope/name/x"],
    ["scoped trailing slash", "@scope/"],
    ["leading slash", "/name"],
    ["slash segment", "a/b"],
    ["backslash", "a\\b"],
    ["nul", "a\0b"],
    ["scoped backslash", "@scope/a\\b"],
  ])("rejects the %s package name", (_label, name) => {
    const { member } = tree();
    expect(resolvePackage(member, name)).toBeUndefined();
  });

  it("returns undefined for a missing package, invalid cwd, or file cwd", () => {
    const { root, member } = tree();
    expect(resolvePackage(member, "wt-not-installed-anywhere")).toBeUndefined();
    expect(resolvePackage(join(root, "missing"), "demo")).toBeUndefined();
    put(root, "file.txt", "x");
    expect(resolvePackage(join(root, "file.txt"), "demo")).toBeUndefined();
  });

  it("fails closed on a malformed or escaping nearest copy instead of using an outer one", () => {
    const cases: readonly ((root: string, member: string) => void)[] = [
      (root) => {
        put(root, "packages/a/node_modules/demo", "a file");
      },
      (root, member) => {
        link(join(member, "node_modules", "demo"), join(root, "gone"));
      },
      (_root, member) => {
        put(member, "node_modules/demo/package.json", "{ nope");
      },
      (_root, member) => {
        put(member, "node_modules/demo/package.json", "null");
      },
      (_root, member) => {
        put(member, "node_modules/demo/package.json", "[1]");
      },
      (_root, member) => {
        put(member, "node_modules/demo/package.json", JSON.stringify("text"));
      },
      (_root, member) => {
        mkdirSync(join(member, "node_modules", "demo"), { recursive: true });
      },
      (_root, member) => {
        mkdirSync(join(member, "node_modules", "demo", "package.json"), { recursive: true });
      },
      (root, member) => {
        const outside = join(root, "outside.json");
        put(root, "outside.json", JSON.stringify({ name: "demo", version: "9.9.9" }));
        link(join(member, "node_modules", "demo", "package.json"), outside);
      },
      (_root, member) => {
        put(
          member,
          "node_modules/demo2/package.json",
          JSON.stringify({ name: "demo2", version: "9" }),
        );
        link(join(member, "node_modules", "demo", "package.json"), "../demo2/package.json");
      },
    ];
    for (const arrange of cases) {
      const { root, member } = tree();
      installed(root, "demo", { version: "1.0.0" });
      arrange(root, member);
      expect(resolvePackage(member, "demo")).toBeUndefined();
    }
  });
});

describe("resolvePackageBin resolves a contained package bin", () => {
  it("takes a string bin and chooses the named entry from an object bin", () => {
    const { root, member } = tree();
    const dir = installed(root, "string-bin", { bin: "cli/run.js" });
    put(dir, "cli/run.js", "");
    expect(resolvePackageBin(member, { package: "string-bin", bin: "demo" })).toBe(
      real(join(dir, "cli/run.js")),
    );
    const other = installed(root, "object-bin", {
      bin: { other: "bin/other.js", demo: "bin/demo.js" },
    });
    put(other, "bin/other.js", "");
    put(other, "bin/demo.js", "");
    expect(resolvePackageBin(member, { package: "object-bin", bin: "demo" })).toBe(
      real(join(other, "bin", "demo.js")),
    );
  });

  it("returns undefined when the package or bin field or named entry is absent", () => {
    const { root, member } = tree();
    expect(resolvePackageBin(member, { package: "missing", bin: "demo" })).toBeUndefined();
    const bare = installed(root, "bare", {});
    put(bare, "cli.js", "");
    expect(resolvePackageBin(member, { package: "bare", bin: "demo" })).toBeUndefined();
    const array = installed(root, "array-bin", { bin: ["cli.js"] });
    put(array, "cli.js", "");
    expect(resolvePackageBin(member, { package: "array-bin", bin: "demo" })).toBeUndefined();
    const other = installed(root, "other-bin", { bin: { other: "cli.js" } });
    put(other, "cli.js", "");
    expect(resolvePackageBin(member, { package: "other-bin", bin: "demo" })).toBeUndefined();
  });

  it("rejects missing, absolute, directory, escaping and symlink-escaping targets", () => {
    const cases: readonly (readonly [
      Record<string, unknown>,
      (dir: string, root: string) => void,
    ])[] = [
      [{ bin: "missing.js" }, () => {}],
      [{ bin: { demo: "missing.js" } }, () => {}],
      [{ bin: { demo: "" } }, () => {}],
      [{ bin: { demo: "/etc/passwd" } }, () => {}],
      [
        { bin: "sub" },
        (dir) => {
          mkdirSync(join(dir, "sub"));
        },
      ],
      [
        { bin: "../outside.js" },
        (_dir, root) => {
          put(root, "outside.js", "");
        },
      ],
      [
        { bin: "escape.js" },
        (dir, root) => {
          put(root, "outside.js", "");
          link(join(dir, "escape.js"), join(root, "outside.js"));
        },
      ],
    ];
    for (const [manifest, arrange] of cases) {
      const { root, member } = tree();
      const dir = installed(root, "demo", manifest);
      arrange(dir, root);
      expect(resolvePackageBin(member, { package: "demo", bin: "demo" })).toBeUndefined();
    }
  });

  it("rejects an absolute bin path even when it points at a file inside the package", () => {
    const { root, member } = tree();
    const dir = join(root, "node_modules", "abs-pkg");
    put(dir, "cli.js", "");
    put(
      dir,
      "package.json",
      JSON.stringify({
        name: "abs-pkg",
        version: "1.0.0",
        bin: { demo: "/cli.js" },
      }),
    );
    expect(resolvePackageBin(member, { package: "abs-pkg", bin: "demo" })).toBeUndefined();
  });

  it("accepts a symlinked package whose bin stays inside its real root", () => {
    const { root, member } = tree();
    const external = tempDir();
    put(
      external,
      "package.json",
      JSON.stringify({ name: "demo", version: "1.0.0", bin: "cli.js" }),
    );
    put(external, "cli.js", "");
    link(join(root, "node_modules", "demo"), external);
    expect(resolvePackageBin(member, { package: "demo", bin: "demo" })).toBe(
      real(join(external, "cli.js")),
    );
  });
});

describe("resolvePackageEntry resolves contained package entries", () => {
  it("reads a main entry and exported subpaths, with or without a leading ./", () => {
    const { root, member } = tree();
    const main = installed(root, "main-pkg", { main: "lib/index.js" });
    put(main, "lib/index.js", "export {};\n");
    expect(resolvePackageEntry(member, "main-pkg")).toBe(real(join(main, "lib", "index.js")));
    const exp = installed(root, "exp-pkg", {
      exports: {
        ".": "./index.js",
        "./a.b": "./sub.js",
        "./a//b": "./sub.js",
        "./sub": "./sub.js",
      },
    });
    put(exp, "index.js", "export {};\n");
    put(exp, "sub.js", "export {};\n");
    expect(resolvePackageEntry(member, "exp-pkg")).toBe(real(join(exp, "index.js")));
    expect(resolvePackageEntry(member, "exp-pkg", "./sub")).toBe(real(join(exp, "sub.js")));
    expect(resolvePackageEntry(member, "exp-pkg", "sub")).toBe(real(join(exp, "sub.js")));
    expect(resolvePackageEntry(member, "exp-pkg", "a.b")).toBe(real(join(exp, "sub.js")));
  });

  it("returns undefined for missing packages, bad subpaths, absent entries, and escaping targets", () => {
    const { root, member } = tree();
    expect(resolvePackageEntry(member, "missing")).toBeUndefined();
    const exp = installed(root, "exp-pkg", {
      exports: {
        ".": "./index.js",
        "./a.b": "./sub.js",
        "./a//b": "./sub.js",
        "./missing": "./missing.js",
        "./sub": "./sub.js",
      },
    });
    put(exp, "index.js", "export {};\n");
    put(exp, "sub.js", "export {};\n");
    for (const sub of ["", "./", "/abs", "a//b", "a/./b", "a/../b", "a\\b", "a\0b"]) {
      expect(resolvePackageEntry(member, "exp-pkg", sub)).toBeUndefined();
    }
    expect(resolvePackageEntry(member, "exp-pkg", "missing")).toBeUndefined();
    installed(root, "no-entry", {});
    expect(resolvePackageEntry(member, "no-entry")).toBeUndefined();
    const escape = installed(root, "escape-pkg", { main: "escape.js" });
    put(root, "outside.js", "export {};\n");
    link(join(escape, "escape.js"), join(root, "outside.js"));
    expect(resolvePackageEntry(member, "escape-pkg")).toBeUndefined();
  });

  it("does not resolve when the nearest package is malformed", () => {
    const { root, member } = tree();
    const outer = installed(root, "demo", { main: "index.js" });
    put(outer, "index.js", "export {};\n");
    put(member, "node_modules/demo/package.json", "{ no");
    expect(resolvePackageEntry(member, "demo")).toBeUndefined();
  });

  it("keeps an exported entry from a symlinked package inside its real root", () => {
    const { root, member } = tree();
    const external = tempDir();
    put(
      external,
      "package.json",
      JSON.stringify({
        name: "linked-exp",
        version: "1.0.0",
        exports: { ".": "./dist/index.js" },
      }),
    );
    put(external, "dist/index.js", "export default 1;\n");
    link(join(root, "node_modules", "linked-exp"), external);
    expect(resolvePackageEntry(member, "linked-exp")).toBe(
      real(join(external, "dist", "index.js")),
    );
  });
  it("resolves an ESM-only root condition object and a require-preferred subpath", () => {
    const { root, member } = tree();
    const conditionRoot = installed(root, "import-root", {
      exports: { import: "./index.js" },
    });
    put(conditionRoot, "index.js", "export default 1;\n");
    expect(resolvePackageEntry(member, "import-root")).toBe(real(join(conditionRoot, "index.js")));
    const dual = installed(root, "dual-sub", {
      exports: {
        ".": "./index.js",
        "./sub": { import: "./esm.js", require: "./cjs.js" },
      },
    });
    put(dual, "index.js", "export default 1;\n");
    put(dual, "esm.js", "export default 1;\n");
    put(dual, "cjs.js", "module.exports = 1;\n");
    expect(resolvePackageEntry(member, "dual-sub", "sub")).toBe(real(join(dual, "cjs.js")));
  });

  it("resolves subpath export maps whose only key is a subpath, and mixed maps", () => {
    const { root, member } = tree();
    const subOnly = installed(root, "sub-only", {
      exports: { "./sub": { import: "./sub.js" } },
    });
    put(subOnly, "sub.js", "export default 1;\n");
    expect(resolvePackageEntry(member, "sub-only", "sub")).toBe(real(join(subOnly, "sub.js")));
    const mixed = installed(root, "mixed-exp", {
      exports: { ".": "./index.js", import: "./condition.js" },
    });
    put(mixed, "index.js", "export default 1;\n");
    put(mixed, "condition.js", "export default 2;\n");
    expect(resolvePackageEntry(member, "mixed-exp")).toBe(real(join(mixed, "index.js")));
  });

  it("rejects an ESM export target without a leading ./, while accepting a subpath key", () => {
    const { root, member } = tree();
    const dir = installed(root, "bare-target", { exports: { ".": { import: "index.js" } } });
    put(dir, "index.js", "export default 1;\n");
    expect(resolvePackageEntry(member, "bare-target")).toBeUndefined();
  });

  it("resolves ESM-only exports with import conditions and exported subpaths", () => {
    const { root, member } = tree();
    const dir = installed(root, "esm-pkg", {
      type: "module",
      exports: {
        ".": { import: "./index.js" },
        "./sub": { import: "./sub.js" },
        "./nested": { node: { import: "./nested.js" } },
      },
    });
    put(dir, "index.js", "export default 1;\n");
    put(dir, "sub.js", "export default 2;\n");
    put(dir, "nested.js", "export default 3;\n");
    expect(resolvePackageEntry(member, "esm-pkg")).toBe(real(join(dir, "index.js")));
    expect(resolvePackageEntry(member, "esm-pkg", "sub")).toBe(real(join(dir, "sub.js")));
    expect(resolvePackageEntry(member, "esm-pkg", "./nested")).toBe(real(join(dir, "nested.js")));
  });

  it("keeps the require condition preferred when a package exports both conditions", () => {
    const { root, member } = tree();
    const dir = installed(root, "dual-pkg", {
      exports: { ".": { import: "./esm.js", require: "./cjs.js" } },
    });
    put(dir, "esm.js", "export default 1;\n");
    put(dir, "cjs.js", "module.exports = 1;\n");
    expect(resolvePackageEntry(member, "dual-pkg")).toBe(real(join(dir, "cjs.js")));
  });

  it("resolves string exports, root condition objects, condition fallbacks, and main fallbacks", () => {
    const { root, member } = tree();
    const stringPkg = installed(root, "string-exp", { exports: "./index.js" });
    put(stringPkg, "index.js", "export default 1;\n");
    expect(resolvePackageEntry(member, "string-exp")).toBe(real(join(stringPkg, "index.js")));
    expect(resolvePackageEntry(member, "string-exp", "sub")).toBeUndefined();

    const condition = installed(root, "condition-exp", {
      exports: { node: { default: "./node.js" }, default: "./default.js" },
    });
    put(condition, "node.js", "export default 1;\n");
    put(condition, "default.js", "export default 1;\n");
    expect(resolvePackageEntry(member, "condition-exp")).toBe(real(join(condition, "node.js")));
    expect(resolvePackageEntry(member, "condition-exp", "sub")).toBeUndefined();

    const fallback = installed(root, "default-exp", {
      exports: { ".": { default: "./default.js" } },
    });
    put(fallback, "default.js", "export default 1;\n");
    expect(resolvePackageEntry(member, "default-exp")).toBe(real(join(fallback, "default.js")));

    const requireOnly = installed(root, "require-exp", {
      exports: { ".": { require: "./cjs.js" } },
    });
    put(requireOnly, "cjs.js", "module.exports = 1;\n");
    expect(resolvePackageEntry(member, "require-exp")).toBe(real(join(requireOnly, "cjs.js")));
  });

  it("rejects malformed or escaping ESM exports and falls back to main for root only", () => {
    const { root, member } = tree();
    installed(root, "nonrecord-exp", { exports: 42 });
    expect(resolvePackageEntry(member, "nonrecord-exp")).toBeUndefined();
    installed(root, "empty-exp", { exports: { ".": {} } });
    expect(resolvePackageEntry(member, "empty-exp")).toBeUndefined();
    const browser = installed(root, "browser-exp", {
      exports: { ".": { browser: "./index.js" } },
    });
    put(browser, "index.js", "export default 1;\n");
    expect(resolvePackageEntry(member, "browser-exp")).toBeUndefined();
    installed(root, "escape-exp", {
      exports: { ".": { import: "../outside.js" } },
    });
    expect(resolvePackageEntry(member, "escape-exp")).toBeUndefined();
    const linkedEscape = installed(root, "linked-exp-escape", {
      exports: { ".": { import: "./escape.js" } },
    });
    put(root, "outside.js", "export default 1;\n");
    link(join(linkedEscape, "escape.js"), join(root, "outside.js"));
    expect(resolvePackageEntry(member, "linked-exp-escape")).toBeUndefined();
    installed(root, "bad-main", { main: 42 });
    expect(resolvePackageEntry(member, "bad-main")).toBeUndefined();

    const external = tempDir();
    put(
      external,
      "package.json",
      JSON.stringify({ name: "external-main", version: "1.0.0", main: "index.js" }),
    );
    put(external, "index.js", "export default 1;\n");
    link(join(root, "node_modules", "external-main"), external);
    expect(resolvePackageEntry(member, "external-main")).toBe(real(join(external, "index.js")));
    expect(resolvePackageEntry(member, "external-main", "sub")).toBeUndefined();
  });
});

describe("resolveBin resolves ancestor node_modules/.bin links", () => {
  it("resolves a linked bin for an unscoped package, a scoped package, and a nearest local one", () => {
    const { root, member } = tree();
    const dir = installed(root, "demo", { bin: "cli.js" });
    put(dir, "cli.js", "");
    link(join(root, "node_modules", ".bin", "demo"), "../demo/cli.js");
    expect(resolveBin(member, "demo")).toBe(real(join(dir, "cli.js")));
    const scoped = installed(root, "@scope/tool", {});
    put(scoped, "cli.js", "");
    link(join(root, "node_modules", ".bin", "scoped"), "../@scope/tool/cli.js");
    expect(resolveBin(member, "scoped")).toBe(real(join(scoped, "cli.js")));
    const local = installed(member, "local-bin", {});
    put(local, "cli.js", "");
    link(join(member, "node_modules", ".bin", "demo"), "../local-bin/cli.js");
    expect(resolveBin(member, "demo")).toBe(real(join(local, "cli.js")));
  });

  it("allows a direct regular file in .bin and a symlinked package's bin", () => {
    const { root, member } = tree();
    const direct = join(root, "node_modules", ".bin", "direct");
    put(root, "node_modules/.bin/direct", "#!/bin/sh\n");
    expect(resolveBin(member, "direct")).toBe(real(direct));
    const external = tempDir();
    put(external, "package.json", JSON.stringify({ name: "demo", version: "1.0.0" }));
    put(external, "cli.js", "");
    link(join(root, "node_modules", "demo"), external);
    link(join(root, "node_modules", ".bin", "linked"), "../demo/cli.js");
    expect(resolveBin(member, "linked")).toBe(real(join(external, "cli.js")));
  });

  it.each(["", ".", "..", ".hidden", "a/b", "a\\b", "a\0b"])(
    "rejects the %j bin name even when a matching path exists",
    (binName) => {
      const { root, member } = tree();
      const dir = installed(root, "demo", {});
      put(dir, "cli.js", "");
      link(join(root, "node_modules", ".bin", "demo"), "../demo/cli.js");
      if (!["", ".", "..", "a\0b"].includes(binName)) {
        put(root, `node_modules/.bin/${binName}`, "");
      }
      expect(resolveBin(member, binName)).toBeUndefined();
    },
  );

  it("returns undefined for missing bins, bad cwd, broken links, and escaping links", () => {
    const { root, member } = tree();
    expect(resolveBin(member, "missing")).toBeUndefined();
    expect(resolveBin(join(root, "missing"), "demo")).toBeUndefined();
    put(root, "file.txt", "x");
    expect(resolveBin(join(root, "file.txt"), "demo")).toBeUndefined();

    const dir = installed(root, "demo", {});
    put(dir, "cli.js", "");
    link(join(root, "node_modules", ".bin", "root-demo"), "../demo/cli.js");
    link(join(member, "node_modules", ".bin", "root-demo"), "../demo/missing.js");
    expect(resolveBin(member, "root-demo")).toBeUndefined();

    put(root, "outside.js", "");
    link(join(root, "node_modules", ".bin", "escape"), "../../outside.js");
    expect(resolveBin(member, "escape")).toBeUndefined();

    link(join(dir, "escaped.js"), join(root, "outside.js"));
    link(join(root, "node_modules", ".bin", "linked-escape"), "../demo/escaped.js");
    expect(resolveBin(member, "linked-escape")).toBeUndefined();

    link(join(root, "node_modules", ".bin", "ghost"), "../ghost/cli.js");
    expect(resolveBin(member, "ghost")).toBeUndefined();

    link(join(root, "node_modules", ".bin", "self"), "self");
    expect(resolveBin(member, "self")).toBeUndefined();

    const brokenDir = join(root, "node_modules", "dir-target");
    mkdirSync(brokenDir, { recursive: true });
    link(join(root, "node_modules", ".bin", "dir-target"), "../dir-target");
    expect(resolveBin(member, "dir-target")).toBeUndefined();
  });
});
