import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;
const field = (value: unknown, key: string): unknown =>
  isRecord(value) ? Reflect.get(value, key) : undefined;
const keysOf = (value: unknown): string[] => (isRecord(value) ? Object.keys(value) : []);
const hasKey = (value: unknown, key: string): boolean =>
  isRecord(value) && Object.hasOwn(value, key);

const pkg = readJson("package.json");
const plugin = readJson("packages/eslint-plugin-webtops/package.json");
const preset = readFileSync(join(ROOT, "src/presets/eslint.js"), "utf8");
const imported = [
  ...new Set(
    [...preset.matchAll(/(?:from|load\()\s*"((?!node:)[^".][^"]*)"/g)].map((match) =>
      (match[1] ?? "").replace(/^eslint\/config$/u, "eslint"),
    ),
  ),
].sort();

const BASE_PEERS = [
  "@eslint-community/eslint-plugin-eslint-comments",
  "@eslint/js",
  "@vitest/eslint-plugin",
  "eslint",
  "typescript-eslint",
];
const OPTIONAL_PEERS = [
  "@axe-core/playwright",
  "@playwright/test",
  "eslint-plugin-astro",
  "eslint-plugin-jsx-a11y-x",
  "eslint-plugin-react-hooks",
  "postcss-html",
  "stylelint",
];

describe("G3a-2: @hedronite/web-tops public package metadata", () => {
  it("is public, points main/types and the root export at dist/config, and ships compiled output", () => {
    expect(field(pkg, "name")).toBe("@hedronite/web-tops");
    expect(field(pkg, "private")).toBeUndefined();
    expect(field(pkg, "publishConfig")).toEqual({ access: "public" });
    expect(field(pkg, "repository")).toEqual({
      type: "git",
      url: "https://github.com/Hedronite/web-tops",
    });
    expect(field(pkg, "homepage")).toBe("https://github.com/Hedronite/web-tops#readme");
    expect(field(pkg, "bugs")).toEqual({ url: "https://github.com/Hedronite/web-tops/issues" });
    expect(field(pkg, "main")).toBe("./dist/config/index.js");
    expect(field(pkg, "types")).toBe("./dist/config/index.d.ts");
    expect(field(field(pkg, "exports"), ".")).toEqual({
      types: "./dist/config/index.d.ts",
      default: "./dist/config/index.js",
    });
    const files = field(pkg, "files");
    const list = Array.isArray(files) ? files : [];
    expect(list).toEqual(
      expect.arrayContaining([
        "dist/config",
        "dist/render",
        "!src/**/*.test.ts",
        "!src/**/test-support*.ts",
        "packages/eslint-plugin-webtops/dist",
        "packages/eslint-plugin-webtops/package.json",
      ]),
    );
    expect(list).not.toContain("packages/eslint-plugin-webtops/src");
  });

  it("declares base peers, optional plugin peers and matching metadata for every preset import", () => {
    const peers = field(pkg, "peerDependencies");
    const meta = field(pkg, "peerDependenciesMeta");
    const deps = field(pkg, "dependencies");
    expect(keysOf(peers).sort()).toEqual([...BASE_PEERS, ...OPTIONAL_PEERS].sort());
    const optional = OPTIONAL_PEERS.map((name) => field(meta, name));
    expect(optional).toEqual(OPTIONAL_PEERS.map(() => ({ optional: true })));
    expect(BASE_PEERS.map((name) => field(meta, name))).toEqual(BASE_PEERS.map(() => undefined));
    const unlisted = imported.filter((name) => !hasKey(deps, name) && !hasKey(peers, name));
    expect(unlisted).toEqual([]);
    expect(keysOf(deps).sort()).toEqual([
      "ajv",
      "culori",
      "pixelmatch",
      "pngjs",
      "typescript",
      "yaml",
    ]);
    expect(field(plugin, "name")).toBe("eslint-plugin-webtops");
    expect(field(plugin, "private")).toBe(true);
  });
});
