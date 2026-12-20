import type { GateConfig } from "../../gate/types.ts";
import { matchesGlob } from "./glob.ts";

/** What coverage measures: the class source globs, `src/**` for the launch classes (WEB_TOPS.md section 6.1). */
export const COVERAGE_INCLUDE = "src/**/*.{ts,tsx}";

/**
 * Section 6.1: what coverage leaves out unless `web-tops.yaml` adds a reasoned entry to it. The
 * output folders are the project root's own (`coverage/`, `dist/`, `.web-tops/`, `node_modules/`): a source folder that
 * happens to share a name, such as `src/layers/coverage/`, stays in scope.
 */
export const DEFAULT_COVERAGE_EXCLUDES: readonly string[] = [
  "node_modules/**",
  "dist/**",
  "coverage/**",
  ".web-tops/**",
  "**/*.d.ts",
  "**/*.{test,spec}.?(c|m)[jt]s?(x)",
  "**/__tests__/**",
  "**/__generated__/**",
  "**/*.generated.*",
  "**/.astro/**",
  "**/*.config.*",
  "**/.*rc.*",
];

/** The default exclusions and the reasoned ones from `gates.coverage.exclude`. */
export function excludesOf(config: GateConfig): string[] {
  return [...DEFAULT_COVERAGE_EXCLUDES, ...config.coverage.exclude.map((entry) => entry.glob)];
}

/** The configured coverage includes, defaulting to the class source globs (section 6.1). */
export function includesOf(config: GateConfig): readonly string[] {
  return config.coverage.include ?? [COVERAGE_INCLUDE];
}

/** A tracked file is in scope when an include selects it and no exclusion does. */
export function inScope(
  file: string,
  excludes: readonly string[],
  includes?: readonly string[],
): boolean {
  const selected = includes ?? [COVERAGE_INCLUDE];
  return (
    selected.some((glob) => matchesGlob(file, glob)) &&
    !excludes.some((glob) => matchesGlob(file, glob))
  );
}

/** The configured coverage scope test, includes and reasoned/default exclusions together. */
export function inConfiguredScope(config: GateConfig, file: string): boolean {
  return inScope(file, excludesOf(config), includesOf(config));
}
