import type { Exclusion, WebTopsConfig } from "./types.ts";

/** The class source globs measured when `gates.coverage.include` is absent (WEB_TOPS.md section 6.1). */
export const defaultCoverageIncludes = (): readonly string[] => ["src/**/*.{ts,tsx}"];

/** Vitest's default test discovery when `gates.tests.include` is absent. */
export const defaultTestsIncludes = (): readonly string[] => ["**/*.{test,spec}.?(c|m)[jt]s?(x)"];

/** Vitest's default test exclusions; configured `gates.tests.exclude` entries are added on top of them. */
export const defaultTestsExcludes = (): readonly string[] => ["**/node_modules/**", "**/.git/**"];

export const coverageIncludesOf = (config: WebTopsConfig): readonly string[] =>
  config.gates?.coverage?.include ?? defaultCoverageIncludes();

export const testsIncludesOf = (config: WebTopsConfig): readonly string[] =>
  config.gates?.tests?.include ?? defaultTestsIncludes();

export const testsExcludesOf = (config: WebTopsConfig): readonly string[] => [
  ...new Set([...defaultTestsExcludes(), ...(config.gates?.tests?.exclude ?? [])]),
];

type GatesConfig = NonNullable<WebTopsConfig["gates"]>;
type CoverageConfig = NonNullable<GatesConfig["coverage"]>;
type TestsConfig = NonNullable<GatesConfig["tests"]>;

const includeField = (
  value: readonly string[] | undefined,
): { readonly include?: readonly string[] } => (value === undefined ? {} : { include: value });

const excludeField = (
  value: readonly string[] | undefined,
): { readonly exclude?: readonly string[] } => (value === undefined ? {} : { exclude: value });

const excludeList = (coverage: CoverageConfig | undefined): readonly Exclusion[] =>
  coverage === undefined ? [] : (coverage.exclude ?? []);

/** The explicit coverage scope of `gates.coverage`, for the gate's resolved config. */
export const coverageScopeOf = (
  coverage: CoverageConfig | undefined,
): { readonly include?: readonly string[]; readonly exclude: readonly Exclusion[] } => ({
  ...includeField(coverage?.include),
  exclude: excludeList(coverage),
});

/** The explicit test scope of `gates.tests`, for the gate's resolved config. */
export const testsScopeOf = (
  tests: TestsConfig | undefined,
): { readonly include?: readonly string[]; readonly exclude?: readonly string[] } => ({
  ...includeField(tests?.include),
  ...excludeField(tests?.exclude),
});
