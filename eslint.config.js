import eslintComments from "@eslint-community/eslint-plugin-eslint-comments";
import js from "@eslint/js";
import vitest from "@vitest/eslint-plugin";
import { defineConfig } from "eslint/config";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import tseslint from "typescript-eslint";
// The repo's own typed guard. A config copied out of the kit (an adopter's fixture, say) has no such
// module and keeps the law rules alone; the repo always does, and the preset test pins the rule here.
const guardPath = join(import.meta.dirname, "src/config/own-lookups.mjs");
const ownLookups = existsSync(guardPath)
  ? (await import(pathToFileURL(guardPath).href)).default
  : undefined;

// Every rule below is the reader behind a judged law (WEB_TOPS.md section 8.2) and stays at
// "error". Presets are repeated here so the mapping survives a preset change.
export default defineConfig(
  {
    ignores: [
      "node_modules/",
      "coverage/",
      "dist/",
      ".web-tops/",
      ".astro/",
      // Reserved: the W-22 proof package and the deliberate cheats (WEB_TOPS.md section 6.7).
      "probes/",
      "fixtures/probe/",
      // Reserved (M2): golden fixtures for the complexity counter, data that is deliberately complex.
      "fixtures/complexity/",
      // Reserved (M3): the law fixtures break rules on purpose.
      "fixtures/laws/",
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    // W-35: an unused suppression fails.
    linterOptions: { reportUnusedDisableDirectives: "error" },
    plugins: { "@eslint-community/eslint-comments": eslintComments },
    rules: {
      // W-01 no `any`, and no unchecked flow of an `any` value (also W-06 at the boundary)
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      // W-02 no `as`, no `<T>x`, no `!`; `as const` stays allowed
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "@typescript-eslint/no-non-null-assertion": "error",
      // W-10 switch over a union is exhaustive
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      // W-11 no floating or misused promises; await only thenables
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      // W-13 caught values are unknown (useUnknownInCatchVariables is in tsconfig `strict`)
      "@typescript-eslint/use-unknown-in-catch-callback-variable": "error",
      // W-14 only Error objects are thrown or used as rejections
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      // W-15 type-only imports are marked
      "@typescript-eslint/consistent-type-imports": "error",
      // W-35 every suppression names its rule and says why
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-expect-error": "allow-with-description",
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-check": false,
          minimumDescriptionLength: 5,
        },
      ],
      "@eslint-community/eslint-comments/require-description": "error",
      "@eslint-community/eslint-comments/no-unlimited-disable": "error",
      // The ts-library CRAP cap (WEB_TOPS.md section 5.2) is 4 until the native CRAP gate lands in
      // M2; a function over 4 is split by responsibility, never exempted.
      complexity: ["error", 4],
    },
  },
  {
    // W-34 no focused or skipped tests committed
    files: ["**/*.test.ts", "**/*.test.tsx"],
    plugins: { vitest },
    rules: {
      "vitest/no-focused-tests": "error",
      "vitest/no-disabled-tests": "error",
    },
  },
  {
    // The config files are plain JavaScript outside tsconfig: no type-aware rules there. A page's
    // `<script>` block (`page.astro/0.js`) is no config file: the laws layer asks ESLint about one
    // even when the project has no page, and the type-aware rules stay on for it.
    files: ["**/*.js", "**/*.cjs", "**/*.mjs"],
    ignores: ["**/*.astro/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // The render driver reads layout inside `page.evaluate`, so its bodies run in the browser, not in Node.
    files: ["src/layers/render/drive.mjs"],
    languageOptions: {
      globals: {
        document: "readonly",
        HTMLElement: "readonly",
        MutationObserver: "readonly",
        getComputedStyle: "readonly",
        setTimeout: "readonly",
      },
    },
  },
  ...(ownLookups === undefined
    ? []
    : [
        {
          // The kit's own typed guard: a computed key on a plain object must be pinned by its type, an
          // array index, a Map, or read inside ownValue. Product code only; the tests and fixtures
          // break rules on purpose.
          files: ["src/**/*.ts", "packages/eslint-plugin-webtops/src/**/*.ts"],
          ignores: ["**/*.test.ts", "**/test-support*.ts", "**/testkit.ts"],
          plugins: { webtops: { rules: { "own-lookups": ownLookups } } },
          rules: { "webtops/own-lookups": "error" },
        },
      ]),
  {
    // CommonJS config files, such as .dependency-cruiser.cjs.
    files: ["**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: { module: "readonly", require: "readonly" },
    },
  },
);
