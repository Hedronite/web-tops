// Written by `webtops init`, plus one line: fixtures/ holds the counter-examples (a data tree,
// WEB_TOPS.md section 17), which their own test lints under fixtures/lint/eslint.config.js. The rules live in @hedronite/web-tops/eslint and stay at error.
import { eslintPreset } from "@hedronite/web-tops/eslint";

export default [
  { ignores: ["fixtures/**"] },
  ...(await eslintPreset({ variant: "base", tsconfigRootDir: import.meta.dirname })),
  // The kit's own cap on cyclomatic complexity, so linting here is no looser than at the root.
  { rules: { complexity: ["error", 4] } },
];
