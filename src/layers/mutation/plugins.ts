import { resolvePackageEntry } from "../../lock/resolve.ts";
import type { RawFinding } from "../../report/findings.ts";
import { failFinding } from "../hygiene/tooling.ts";

/** The Stryker plugins the mutation layer loads explicitly, by package name. */
export const MUTATION_PLUGINS = [
  "@stryker-mutator/typescript-checker",
  "@stryker-mutator/vitest-runner",
] as const;

export type MutationPlugins =
  { readonly plugins: readonly string[] } | { readonly finding: RawFinding };

function missingPlugin(name: string): RawFinding {
  return failFinding(
    "stryker",
    "plugins-missing",
    `the Stryker plugin ${name} could not be resolved from the project's node_modules`,
  );
}

/**
 * Resolves both Stryker plugins through the hoisted lock resolver and names their entry files explicitly, so Stryker
 * never falls back to its bare `@stryker-mutator/*` glob inside an isolated `.bun` core package directory.
 */
export function mutationPlugins(cwd: string): MutationPlugins {
  const checker = resolvePackageEntry(cwd, MUTATION_PLUGINS[0]);
  if (checker === undefined) return { finding: missingPlugin(MUTATION_PLUGINS[0]) };
  const runner = resolvePackageEntry(cwd, MUTATION_PLUGINS[1]);
  if (runner === undefined) return { finding: missingPlugin(MUTATION_PLUGINS[1]) };
  return { plugins: [checker, runner] };
}
