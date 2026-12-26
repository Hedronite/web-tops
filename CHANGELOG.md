# Changelog

All notable changes to this project are listed here. The protocol version and the package version are separate (see `WEB_TOPS.md` §2). Package versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.8.0] - 2026-12-26
Web-TOPS 0.8.0 implements protocol 0.7.0. This release promotes protocol `0.7.0` with `/0.7/` schemas and delivers brotli response caching, configurable render timeouts, class-weighted workspace sharding, calibrated W-42/W-45/W-19 rules, workspace Prettier ignore inheritance, SARIF 2.1.0 and GitHub step summary report formats, and bundled Nushell agent skills with `webtops init --skills`.

### Protocol 0.7.0
Protocol `0.7.0` is the frozen minor after `0.6.0`: every schema `$id` moves to `/schemas/web-tops/0.7/`,
the config and report schemas accept `0.7.x` protocol ids, and a config naming `0.6.x` exits 2 with a message
naming `Web-TOPS 0.7.0` and pointing at the `CHANGELOG.md "Protocol 0.7.0"` section.
- **Render server brotli q11 cache:** `startStaticServer` caches compressed brotli buffers in memory per server instance keyed by resolved file path, `mtimeNs`, and `size`, returning byte-identical responses without re-compressing unchanged files.
- **Configurable `layers.rendered.timeout_ms`:** optional integer `10_000..1_800_000` (default `600_000`) wired through schema, `dist/config`, `gate`, `layers/render`, and `law-diff` (lowering `timeout_ms` is flagged as weakening).
- **Class-weighted workspace `--shard` partitioning:** deterministic greedy LPT (`web-app=8`, `astro-site=4`, `ui-components=2`, others `1`, ascending-root tie-break) keeping `memberSetHash` and `--join` parity unchanged.
- **W-45 static-page focus pass:** when Tab reaches nothing and the page confirms zero visible keyboard-reachable controls across frames (`interactiveCount: 0`), W-45 passes vacuously with note `"no keyboard-reachable controls on page"`; `interactiveCount > 0` or omitted stays `not-evaluated`.
- **W-42 decorative hairline calibration:** both render and sentinel modes skip single-side `<= 1px` hairline dividers on non-form containers while keeping form controls, text, focus rings, and M5 contrast plants strictly `refuse`; sentinel `traceUi` now filters to visible controls to match render mode.
- **Dynamic W-19 optional-peer detection:** `@hedronite/web-tops/depcruise` derives `no-optional-peer-import` targets from `package.json` `peerDependenciesMeta.<pkg>.optional === true`, so required `three` peers pass while optional-peer leaks stay red.
- **Workspace Prettier `--ignore-path` inheritance:** under `workspace-root`, Prettier members lacking their own `.prettierignore` automatically inherit the workspace root's `.prettierignore`.
- **SARIF 2.1.0 report output (`webtops report --format sarif`):** emits valid SARIF 2.1.0 with deduplicated sorted `rules[]`, severity mapping (`fail`/`refuse`/`ack-missing`/`not-run` and required `not-evaluated` -> `error`, optional `not-evaluated` -> `warning`, `pass`/`skip`/`vacuous` omitted), relative sanitized URIs, scrubbed local paths, deterministic `webtops/v1` fingerprints, and workspace-root member prefixing (safely hydrating member reports strictly inside `cwd` when rolled-up findings are absent).
- **GitHub Actions step summary output (`webtops report --format summary`):** emits deterministic Markdown with overall verdict, metadata, laws N of M, layer verdict table, workspace `### Members` table, and top 25 severity-sorted findings with escaped table cells, sanitized relative locations, scrubbed local paths, and `...and K more` overflow.
- **Bundled agent skills & `webtops init --skills`:** ships canonical Nushell skills under `skills/{webtops-gate,webtops-adopt,webtops-review}/` (included in `package.json` `files[]`) and copies them into `.agents/skills/` when `--skills` is passed (omitting `--skills` leaves all init goldens byte-identical; overwrite refused without `--force`). `webtops-gate.nu` grades `ok` strictly from exit code, required layer verdicts, `required_not_evaluated == 0`, and `laws` counts rather than trusting top-level `passed: true`.

## [0.7.1] - 2026-12-20
Web-TOPS 0.7.1 implements protocol 0.6.0. This patch closes five npm-adopter blockers reported against 0.7.0.

### Fixed
- **Published render helpers for `drive.mjs`.** `bun run build` compiles the six pure render helper modules imported by `src/layers/render/drive.mjs` (`colour`, `frames`, `motion`, `region`, `settle`, `walk`) to plain JavaScript in `dist/render/*.js` (no declarations), ships them in the package `files`, and `drive.mjs` loads the compiled helpers when run from `node_modules/@hedronite/web-tops` while keeping source-tree `.ts` helpers in place. `tarball:gate` now executes the installed Node driver to prove a published `.ts` import inside `node_modules` cannot regress.
- **Stryker mutation in Bun isolated workspaces and inherited monorepo tsconfigs.** The mutation layer resolves `@stryker-mutator/typescript-checker` and `@stryker-mutator/vitest-runner` through the shared hoisted resolver and passes their explicit plugin entry paths to Stryker, failing closed when either is missing. When a member `tsconfig.json` extends an ancestor config outside the member root, it emits a sandbox-safe resolved tsconfig under `.web-tops/out/mutation/` by absolute path and keeps Stryker's sandbox copy clean without writing the repo tsconfig.
- **Adopter attw, CRAP and Stryker lock handling.** Hygiene filters attw JSON problems to the configured profile (ignoring `node10`/`node16-cjs` under `esm-only`), skips non-JS/TS static asset exports (`.css`, `.json`, `.svg`, images, fonts, `.wasm`, etc.) while keeping JS/TS and empty-output failures fatal, and preserves active findings for W-18. CRAP file discovery honors `gates.coverage.include` for tracked files outside `src/`. Lock update/verify and init include the three Stryker pins when `gates.mutation` is enabled.
- **W-19 dependency-cruiser preset scoping.** The `@hedronite/web-tops/depcruise` preset keeps `no-optional-peer-import` inside the member directory, accepts member-owned peer adapters such as `src/three.ts` and `src/react-dom.ts`, and stops member cruises from following sibling workspace `../packages/*/dist` outputs, while unauthorized optional-peer imports remain errors.

### Protocol
Protocol `0.6.0` is unchanged: no schema, law, profile or normative rule changes.

## [0.7.0] - 2026-12-20
Web-TOPS 0.7.0 implements protocol 0.6.0.

### Protocol 0.6.0
Protocol `0.6.0` is the frozen minor after `0.5.0`: every schema `$id` moves to `/schemas/web-tops/0.6/`,
the config and report schemas accept `0.6.x` protocol ids, and a config naming `0.5.x` exits 2 with a message
naming `Web-TOPS 0.6.0` and pointing at the `CHANGELOG.md "Protocol 0.6.0"` section.

### Added
- **Hoisted workspace tool resolution and init pins.** An ancestor-walking resolver for installed
  packages, bins and package entry paths canonicalizes realpaths, enforces containment, and fails closed
  on malformed or escaping nearest copies. `installedVersion`, Playwright state checks, lock metadata and
  `webtops init` runtime pins use it, so `lock --verify`, `lock --update` and fresh `init` agree on
  root-hoisted tools.
- **Hoisted tools across core layers and drivers.** Hygiene tooling, complexity loading, Vitest/Vite and
  coverage provider resolution, diff coverage, ESLint facts and `size-limit` entries resolve root-hoisted
  tools while keeping project-relative paths for local installs; the render, axe, route-bytes and HTML
  drivers (including motion probes) resolve hoisted packages and pass absolute entries to drivers.
  ESM-only package entry resolution prefers `require`, and a multi-package CLI E2E covers lock, hygiene,
  tests with v8 coverage, laws, the workspace conductor and red plants.
- **Configurable coverage and test scope.** Optional `gates.coverage.include`,
  `gates.tests.include` and `gates.tests.exclude` accept non-empty unique relative glob lists in
  `schema/web-tops.schema.json`. Semantic validation refuses absolute paths, drive/backslash prefixes
  and any `..` segment, including escapes built through `{a,b}` / `?(a|b)` glob alternatives.
  Coverage includes default to the class source globs and flow through every Vitest invocation, the
  coverage layer, diff scope, CRAP/mutation scope and mutation shards. Test includes and exclusions
  override test discovery in the generated Vitest config; configured test exclusions merge on top of
  Vitest's defaults and existing project exclusions, and survive shard configs and sharded joins.
  Real-Vitest E2E covers root-only packages, `test/`-only and non-`src` packages, co-located failing
  `*.spec.ts` excluded packages, and sharded test list/join parity. `law-diff` reports narrowed or
  removed coverage/test includes and added test exclusions as weakening requiring `protocol-change`.

- **Dual-scheme themes and W-42 tracing.** `layers.themes.schemes` now accepts either plain
  strings or `{ value, color_scheme: "light" | "dark", id? }` objects (non-empty, unique resolved
  scheme ids; object ids default to `${value}-${color_scheme}`). Semantic validation rejects
  duplicate resolved ids and `color_scheme` objects under `switch.mechanism: media`; plain media
  schemes remain valid. Under `attribute` or `class`, the render driver sets the DOM attribute/class
  to `value` and emulates Playwright's `colorScheme` (context plus `page.emulateMedia`), while report
  cell keys, rendered findings and W-42 contrast pairs/unattributed entries record the distinct
  resolved scheme id (`neutral-light`, `neutral-dark`). Real Chromium W-42 E2E proves a light theme
  passes, a planted low-contrast `@media (prefers-color-scheme: dark)` rule is caught and failing
  cells are refused, and the fixed rule passes. Plain string schemes and compiled `dist/config`
  consumers stay backwards-compatible.

### Changed
- **Workspace-root `--changed` diff mode.** `webtops gate --changed [--base <ref>]` on a
  `workspace-root` resolves its base via `--base` -> root `gates.mutation.base` -> `origin/main`,
  fails closed with exit 2 on shallow clones, missing bases, no merge base or git inspection
  failure, and diffs the working tree against the merge base plus untracked files (ignoring the
  workspace's own report and `.web-tops/out` artifacts). Any changed path outside one member root
  or any unreadable, duplicate or malformed member manifest falls back to gating every member.
  Otherwise gated members are the directly changed ones plus deterministic reverse transitive
  workspace dependencies over `dependencies`, `devDependencies`, `peerDependencies` and
  `optionalDependencies` (including `workspace:`, `file:` and `link:` paths). Unchanged members
  get valid skipped reports (`skipped: true`, `skip_reason: "no files changed since <base>"`,
  `passed: true`, `exit_code: 0`, zero counts, every layer `skip`) and roll up without masking
  failures; root install failure still fails every member as not skipped. `--changed` composes
  with `--shard i/n` (partials carry `changed: true`, assigned unchanged members skip) and
  `--join <dir>` (the join validates the `changed` flag and matches the unsharded aggregate); a
  workspace-root `--join` now also accepts `--only <layer>` so joined options can be replayed.
- **Workspace-root sharding and join.** `webtops gate --shard i/n` on a `workspace-root` now
  partitions discovered members deterministically by round-robin over sorted roots (1 to 6 shards),
  runs the single root install and gates only the assigned members, writing the version 1 partial
  `.web-tops/out/workspace/shard-<i>.json` with `changed: false`, `base`, `max_tier`, `only`,
  `memberSetHash`, assigned roots, root `run` block and embedded full member reports. Partials are
  written even when a member fails or root install fails (synthetic failing member reports).
  `--join <dir>` recursively reads the shard partials, fails closed with exit 2 on missing,
  duplicate, corrupt or mismatched shards (`shard`/`shards`, commit, base, options, `memberSetHash`,
  assigned root coverage and embedded reports), and rolls a valid complete set through the same
  `rollupWorkspace` as an unsharded run, exiting 1 when a member failed. `web-tops.yaml` workspace
  roots keep refusing `--join-tests` with exit 2; the CLI docs and `WEB_TOPS.md` describe the
  partition, partial and join validation.
- **Report `2.7.0`.** `schema/gate-report.schema.json` and `src/config/report.ts` add optional `skipped` and
  `skip_reason` to workspace `members[]` entries and to a skipped unchanged member's own report. A skipped
  member has `passed: true`, `exit_code: 0`, zero counts and every layer `skip`; `validateReport` refuses
  `skip_reason` without `skipped: true`, a skipped member claiming any other state, and a skipped
  workspace-root aggregate. Report fixtures and docs move to `2.7.0`; a skipped member summary is propagated
  by `rollupWorkspace` and never masks a failing or required `not-evaluated` sibling.

### Fixed
- **Workspace-root W-40 conductor evidence.** The conductor writes its single root frozen-install result to
  `.web-tops/out/workspace/install.json` and hands it to member laws as `workspaceInstall`; member hygiene
  keeps its `step:install` skip finding, while W-40 judges the workspace root `bun.lock` (must exist and be
  tracked) and the root install exit code. A missing/untracked root lock refuses `lockfile-missing` and a
  nonzero root install refuses `install-failed`; member laws are re-enabled in the hoisted multi-package CLI
  E2E with red plants for both.

## [0.6.0] - 2026-12-18
Web-TOPS 0.6.0 implements protocol 0.5.0.

### Protocol 0.5.0
Protocol `0.5.0` is the frozen minor after `0.4.0`: every schema `$id` moves to `/schemas/web-tops/0.5/`,
all six schemas carry `/0.5/` ids, and the config and report schemas accept `0.5.x` protocol ids. A config
naming `0.4.x` exits 2 with a message naming `Web-TOPS 0.5.0` and pointing at the
`CHANGELOG.md "Protocol 0.5.0"` section.

### Added
- **`cli` launch profile.** `cli` joins the launch classes with an 80% line floor, CRAP cap 5, 1 unexplained
  survivor, a 30-minute mutation budget, `CORE_STEPS`, the shared laws and base ESLint, and no class-specific
  layers; `init` and its goldens cover the class while the root kit stays `ts-library`.
- **`workspace-root` launch profile and in-process conductor.** `workspace-root` joins the launch classes with
  sentinel floors and cap, no local layers, and shared laws. `webtops gate` discovers members from the root
  `package.json` `workspaces` array or Bun `{ packages, catalog, catalogs, nohoist }` object, installs once at
  the root, runs each member in-process under its own class profile, baseline and member-scoped ratchet, and
  writes a `REPORT_VERSION` `2.6.0` aggregate report with `members[]`. The root refuses `baseline`, `--shard`,
  `--join` and `--join-tests` with exit 2, checks collisions, tracked reports and symlink escapes, and rolls
  member findings, metrics and layers up; `init` writes the conductor note and goldens, and a multi-package
  E2E suite with red plants covers the array and Bun object forms.
- **`@hedronite/web-tops` public npm distribution.** The package is renamed from `web-tops` to
  `@hedronite/web-tops` across the root, init templates, goldens, presets, examples, `poire/ts` and docs; it
  drops `private`, sets `publishConfig.access: "public"`, compiles its public config API to `dist/config` for
  the root export, declares base ESLint/TypeScript/Vitest peers with optional React, Astro, Stylelint and
  Playwright peers via `peerDependencies`/`peerDependenciesMeta`, and states truthfully that its package
  exports are not byte-budgeted. `bun run tarball:gate` packs `hedronite-web-tops-<version>.tgz`, checks the
  manifest (compiled output present, plugin source and tests absent), runs publint and attw esm-only, installs
  offline into a temp adopter with a derived lockfile, and smokes Node import, Node ESLint through
  `@hedronite/web-tops/eslint` and the installed Bun CLI. `.github/workflows/publish.yml` publishes on `v*`
  tags or manual `workflow_dispatch` with OIDC (`contents: read`, `id-token: write`), checks npm >= 11.5.1 and
  tag `v<version>` before running `npm publish --provenance --access public`.
- **Cached Ubuntu Playwright apt layer and init template.** GitHub workflows and `webtops init` for browser
  classes cache and install Playwright system libraries from Ubuntu 24.04/26.04 sources with a pinned apt list,
  a no-download fast path and cleanup trap, while macOS stays plain.
- `poire/ts/`: the checked exemplars of TS-POIRE 0.2, a `ts-library` project under `enforce: hard` that gates
  itself, with a lint proof that holds each counter-example to the rule that must report it.

### Changed
- **Package identity and presets.** Init templates, preset importers, examples and docs use
  `@hedronite/web-tops/eslint`, `/stylelint`, `/depcruise` and `/tsconfig/strict.json`; the bin stays `webtops`.
- **Isolated Vitest module cache.** Generated kit Vitest configs and the gate use an isolated
  `fsModuleCachePath`, so a test's linked project cannot clear the kit's cache while a run reads it.
- **Secretlint built-in preset.** Dropped the deprecated `@secretlint/secretlint-rule-preset-recommend@13.1.0`
  package from the root, examples, poire, profiles, pins and Knip config; `secretlint` 14.0.1 provides the
  recommended rules built in under the same rule id.
- **Transitive `cross-spawn` 7.1.2.** Root, three examples and `poire/ts` lockfiles move transitive
  `cross-spawn` from 7.0.6 to 7.1.2 for the published advisories; no pinned tool version changes.
- The diff (§6.4) and W-04's file set (§6.5) treat `poire/<name>/` as they treat `examples/<name>/`: a folder
  there that tracks its own `web-tops.yaml` is a project that gates itself, left out of the root's diff and file set.
- The diff is taken with `git diff --relative`, and merge-base files are read as `<ref>:./<path>`, so a project
  that gates itself in a subdirectory gets its own files with paths from its own directory. Before, mutation on
  the diff could not run there ("could not run <root-relative path> to find the functions it covers").
- Mutation on the diff is held to the coverage scope (§6.1), as mutation of the whole project already was: a
  changed `*.config.*`, test or excluded file is not mutated, and a diff with nothing left in scope is `vacuous`.
  Before, a changed `vitest.config.ts` was mutated and every mutant counted as `NoCoverage`.

### Fixed
- **Host-independent diff scope.** `diffScope` coverage runs strip `PLAYWRIGHT_BROWSERS_PATH` and mark the
  scope-coverage environment, so changed test files are measured the same on developer machines and CI hosts.
- **Sharded and unsharded NoCoverage parity.** A mutant-holding mutation slice whose dry run has no related
  tests retries once with an O(1) empty-sentinel test instead of dropping the mutants, so sharded and unsharded
  runs report the same `NoCoverage` results.

## [0.5.0] - 2026-12-08
Web-TOPS 0.5.0 implements protocol 0.4.0.
### Protocol 0.4.0
Every verdict, config, schema, law and profile change since `v0.4.0`:
- **Config and schemas.** `build` (`command`, `dir`), `routes`, and `budgets` (`page_js_bytes`,
  `static_page_js_bytes`, `route_js_bytes`, `pages`, `routes`, `entries`); `size-limit` takes `default_bytes`,
  `entries`, `skip_private` and `tier`. `layers.rendered` takes `routes`, `widths` (each at least 320),
  `reduced_motion`, `exempt`, and `motion_allow` entries of `{selector, reason, unseen_activity}`.
  `layers.themes` takes `switch` (`mechanism`: `attribute`, `class` or `media`, and `name`), `schemes`, `tokens`
  (`--*` properties) and `tier`. A custom layer now requires `report` as well as `id`, `tier` and `command`.
- **Schemas.** Every schema `$id` moves to `/schemas/web-tops/0.4/`; `law.schema.json` accepts `judged: m5`;
  `gate-report.schema.json` carries the rendered `contrast` block (`mode`, `pairs`, `unattributed`, each pair with
  theme, route, selector, kind, foreground, background, large and optional tokens) and the mutation layer's
  `stryker_ms`, `budget_ms` and join `shard_times`.
- **Laws.** W-29 is JavaScript bytes only (`page-js-bytes` for astro-site, `route-js-bytes` for web-app). W-42 reads
  the rendered contrast trace and axe `color-contrast`. W-43 is “no visible change with reduced motion and no input”:
  a 2 s window at uneven 173–229 ms samples over animations, rAF callbacks, canvas, media and caret work, with
  `motion_allow` as the acknowledgement. W-44 reads axe `target-size`; W-45 a focused-versus-unfocused region, not only
  an outline; W-46 reflow at 320 CSS px. Axe rules map one-to-one: contrast rules to W-42, `target-size` to W-44,
  semantic/ARIA rules to W-22, and every other rule to W-21; the two review-only rules are named unmapped.
- **Rendered checks.** One build and one static server feed the declared routes at each declared width (1280 and 320
  when none are declared); theme contrast is measured against the nearest painted background in every theme and
  scheme; the keyboard walk follows same-origin nested frames; closed shadow roots are read through the init script;
  `motion_allow` selectors are checked once in Chromium before any window opens.
- **Build output.** Internal links, fragment anchors and local assets are checked natively over parsed `dist/`.
- **Sharding and joins.** `--shard i/n` splits tests by file and mutation by cost, up to 6 shards; `--join` and
  `--join-tests` judge every layer; `--join-tests` is accepted beside `--only`; a join job must not be skippable and is
  red when any needed shard fails.
- **Mutation shards.** A shard slice with no related tests retries once with `vitest.related=false`; zero mutants is
  vacuous; a slice with mutants and no tests stays red. Partial and joined reports carry `stryker_ms`, `budget_ms` and
  `shard_times`.
- **Write targets (CLI enforcement).** `report.path`, the baseline, the survivor ledger and `laws.ack_ledger` are followed through links
  and must land inside the project; protected files and a target that is itself a link are refused; writes land by
  rename over the target.
- **Profiles and `webtops init`.** CRAP is on for all five profiles. `ts-library` and `node-service` run laws and
  install `secretlint` and `knip`; init writes `.secretlintrc.json`, `knip.json` and `.prettierignore`.
  `ui-components`, `astro-site` and `web-app` keep laws off with the true missing-input reason, and the rendered and
  themes off reasons describe what init does not set up.
- **Frozen protocol.** `0.4.0` is released, not draft. A config naming `0.3.x` exits 2 with a message naming `0.4.0`
  and pointing at this section; a patch bump covers wording that changes no verdict, and a minor bump covers any
  verdict, config or schema change, with the schema `$id` following the minor.

### The tree no longer promises M1 to M5 work, and reads 0.5.0
- Every tracked file is swept of text promising that unfinished work lands later, or that a finished feature is still
  read "from M5": section 7's rendered-interface rows, the probe fixture, the `not-run` report example, the kit's own
  config comment, the law `judged:` wording and two code comments now describe the readers that own the data. A
  regression test reads `git ls-files` and fails any tracked file that promises future milestone work again.
- `README.md` and `WEB_TOPS.md` §19 state that M0 to M5 are done and **0.5.0** is the M5 release, with M4 shipped in
  0.4.0. `package.json` stays at 0.4.0 and the protocol at 0.3.0 (draft) until the release commit.
- The CI SHA pin in `self-host.test.ts` now covers all four jobs (`gate-shard`, `gate-macos-shard`, `gate`,
  `gate-macos`), not just the two shard-join pairs.
### `webtops init` turns on crap and laws by default
- Every profile now writes `gates.crap` enabled instead of switching it off, so a new project judges CRAP on its
  first gate run; the floors (`gates.crap.cap`) are unchanged per class.
- `ts-library` and `node-service` also write `laws` enabled, and install `secretlint` and `knip` so W-39 and W-48
  can judge the new project; init writes `.secretlintrc.json`, `knip.json` and `.prettierignore` so a fresh project
  passes those readers and the formatter without hand-written config.
- `ui-components`, `astro-site` and `web-app` keep `laws` off with a true reason. Their default law set needs inputs
  init does not configure: ui-components fixture pages are deferred so W-22 has no axe report, and the sites write no
  `build` or `routes` and install no @axe-core/playwright, html-validate, secretlint or knip. The `rendered` and
  `themes` off reasons now say what `init` does not set up instead of claiming the readers do not exist. The goldens
  are regenerated.
### motion_allow selectors are checked by the browser before anything renders
- Each `layers.rendered.motion_allow` selector is checked once, in Chromium, before any motion window opens. A
  selector the engine refuses is a config error (`webtops gate` exits 2), naming the entry and the engine's own
  message; it is not a `not-evaluated` cell. Valid selectors, and valid ones that match nothing, behave as before,
  with an unmatched entry still reported as a note. No CSS parser is added: the check is the browser's own
  `querySelector` (section 7).
### Each axe rule refuses exactly one law
- W-21 no longer reads every axe rule: a contrast failure (`color-contrast`, `color-contrast-enhanced`) refuses
  W-42 and never W-22, `target-size` refuses W-44, the semantic rules (alt text, accessible names, tied labels and
  ARIA) refuse W-22, and every other rule axe runs is W-21. A failure names the rule in every finding.
- The mapping is exhaustive over the installed axe-core catalogue and pinned against its `getRules()`: a new rule
  axe ships lands on W-21 instead of being dropped, the two best-practice review items the WCAG tags never run
  (`frame-tested`, `hidden-content`) are named as unmapped. The catalogue is read from the `axe-core` that
  `@axe-core/playwright` already installs, so no dependency is added (`WEB_TOPS.md` section 7).

### W-45 walks into same-origin frames
- The keyboard walk follows a same-origin `iframe`, `frame`, `object` or `embed` into its document, nested
  frames included, and measures the controls inside it. A ring missing there refuses W-45, naming the frame
  chain and the control (`iframe#outer >> iframe#inner >> button#b`); a ringed control passes. The region
  measured inside a frame is offset by each enclosing frame's content origin, so the ring is read where it is
  painted, and the 200-Tab cap counts across the whole walk.
- A frame whose content is another origin stays `not-evaluated` and is named: the page cannot read it, and a
  ring on the frame element says nothing about the document inside (`WEB_TOPS.md` section 7).


### W-43 settles a page region on one change only
- A page region settles early only when it changed once: one transition from its first sampled picture to a final
  picture first seen at the first step that then holds for every later step, with nothing running at the end and no
  change in the last four steps. An intro that paints several pictures early refuses instead of passing: a five-step
  CSS intro over 0.3, 0.5, 0.7, 0.9 or 1.25 s, and a DOM intro that changes every frame for 0.3 s. One change at the
  first step still passes, and so does a still page (`WEB_TOPS.md` section 7).
- A named limit is documented: a focus move or a caret shown for under 200 ms between two samples, gone before the
  trailing four steps, is not seen, because the window samples at 173 to 229 ms.

### W-43 reads a field inside a closed shadow root
- The init script keeps every shadow root the page attaches, closed or open, in a closure the page never sees:
  `host.shadowRoot` stays null, and the focus walk, the caret read and the rig's caret sheet reach inside a closed
  root exactly as they reach inside an open one. A focused field inside a closed root that shows its caret is
  `not-evaluated` with "caret blinks", one whose caret is transparent passes, and a host with nothing focused inside
  passes (`WEB_TOPS.md` section 7).
- A named limit is documented: a closed shadow root declared in the markup with `<template
  shadowrootmode="closed">` bypasses `attachShadow`, so the walk sees only the host and fails closed.
### Mutation runs on Ubuntu alone, and joined tests serve one layer
- The kit's own CI judges mutation on 6 Ubuntu shards and runs 2 macOS test shards with `--only tests`, with no second Stryker run on macOS, so a full gate finishes in a fraction of the wall clock. Both required joins keep `if: ${{ always() }}` and fail closed when any shard failed or was cancelled: `gate (ubuntu-latest)` joins mutation and tests, and `gate (macos-latest)` joins the macOS test partials for coverage and CRAP, then judges the laws.
- `--join-tests <dir>` is accepted beside `--only <layer>` without `--join`; a lone `--join-tests` and `--join-tests` with `--shard` stay refused. The tests layer takes the joined path whenever a joined tests directory is given, and the write root is cleared only for the directory the run joins.

### W-43 no longer refuses a canvas for painting once, or a still page for being measured

- A canvas may change once: one transition from its first sampled picture to a final picture that then holds for every
  later step, and that change must be first seen at the first or second step of the window. Two or more changes refuse, and so does any
  change in the last four steps, so a canvas that runs for a while and stops is still refused. Before, any change across
  the window refused, so a 3D scene whose first frame landed just after the window opened was refused, and the same page
  passed or was refused from one run to the next. A canvas that keeps drawing is still not-evaluated whether or not its
  pixels change (`WEB_TOPS.md` section 7). **A first paint first seen at the third step or later is still refused**: there
  is no ready signal or wait setting, so paint before the window opens or put the canvas under `motion_allow`.
- The one change is allowed only when the element's own activity made it: a draw counted on the canvas, or for a video
  its `loadeddata`, `seeked`, `timeupdate`, `playing` or `play` event, in the step it was first seen or the one before. A
  change with none, such as an overlay appearing over a canvas, is judged as a page region is. A canvas that draws after
  the second step is not-evaluated, whether or not its pixels differ.
- A focused text field now counts as blinking a caret while a caret-color transition or animation of the page's own
  runs on it or on an ancestor and passes through a colour that can be seen (a page fading a red caret to transparent
  counts for as long as it runs, and such a transition outranks the rig's sheet, so its pixels move as well), and
  otherwise when its computed caret colour can be seen, read at each sample with the rig's own caret sheet switched
  off for that one synchronous read. The rig finishes and cancels only a transition its own switching started, never
  one the page had running. A caret that appeared during the
  window by any CSS route (an inline style, a class, a sibling's class, `:has`, `:checked`, `:placeholder-shown`, a
  Web Animations caret-color, a focus or a style sheet) used to pass and is now not-evaluated.
- A canvas or video whose change nothing of its own accounts for now refuses when it spans more than one step: it
  was judged as a page region, which let a 400 ms opacity fade pass across the first two steps, where before the
  one-change rule it refused.
- A caret that was seen and is then hidden while the page declares a caret-color transition counts as blinking for
  that transition's duration and delay. The rig's sheet hides the computed change, so a page hiding a visible caret
  with a transition — a class added after the window opened, say — started none under it and passed. A caret never
  seen before, or one hidden with no transition declared, behaves as it did.
- A named limit of the canvas rule: any draw counted on the canvas in the step is its own activity, so a one-time CSS
  change over a canvas that redraws its unchanged picture in the first or second step passes.
- "Painted" now asks whether any frame of the window holds more than one colour, not only the first.
- The window hides the text caret with one style sheet adopted before the first step and kept to the end. It was adopted
  and removed around every screenshot, which made some still pages change by a pixel or two in every step and be
  refused.
### A mutation shard whose slice holds no related tests

- A shard whose slice holds no test related to its files failed with `stryker-failed` and wrote no partial, so the
  join called the shard missing while the unsharded run judged the same slice. When that same run also instrumented its
  files and made 0 mutants, the shard now runs its dry run once more with `vitest.related=false`, judges the slice as any
  run (0 mutants is vacuous), and records the retry in its partial and the report; both runs' time is one `stryker_ms`,
  under the one budget.
- A slice that holds mutants and no related tests stays red, saying `no related tests for N mutants`. `allowEmpty` is
  never used, and any other dry-run failure is red as before.

### W-43 no longer passes what it did not see

- A reduced-motion cell is now `not-evaluated` when something that can change a pixel goes on into the last four steps
  of the window and no sample showed a change: canvas draws, a canvas drawn by a worker, document and style changes,
  running animations, scrolling and selection, SVG animation, animated images, `marquee`, indeterminate `progress`,
  video, frames and a blinking caret (`WEB_TOPS.md` section 7). Work counts when it starts, so short work between two
  samples is not missed: `element.animate` and the `Animation` controls, CSS `animationstart` and `transitionrun`, SMIL
  begin events and media play and seek events. A change of focus counts too: a timer that moves focus now blocks.
  Before, such a cell could pass: a page toggling every two frames passed in 5 to 9 of 40 renders, and a toggling WebGPU
  canvas on a stack that renders nothing passed every time.
- **Adopters:** a canvas that redraws the same picture under reduced motion, and a focused field with a blinking caret,
  now make the cell `not-evaluated`, which blocks. Stop the work under reduced motion, or accept it with a
  `motion_allow` entry that sets `unseen_activity: true`: a change that is seen still refuses.
- A write of a `data-*` attribute that no style sheet names does not count, while every style sheet can be read.
- The window's eleven samples are at uneven, fixed steps.
- `motion_allow` entries take `unseen_activity`; `law-diff` also lists the entries that allow motion that is seen.

### Where the kit writes is judged by where the path lands

- `report.path`, the baseline and the survivor ledger are held to one rule. The path is followed through every link,
  a dangling one included, and must land inside the project; an absolute path, or a path through a folder link, that
  lands inside is allowed.
  It must not be `web-tops.yaml`, `web-tops.lock` or `package.json`, by any name or as a hard link.
- **A write target must be a regular file or absent.** One that is itself a symbolic link is now refused on all three
  (`is a symbolic link`), where `report.path` and the baseline wrote through it before. That includes a link to a file
  that is not there yet, even inside the project, which was written through, or by the survivor ledger replaced.
- All three write a new file under a random name and rename it over the target, so no write goes through a link or hard
  link at the target's own name or at the temporary one. A parent folder swapped for a link after the check is still
  followed; that needs a concurrent writer with write access to the project.
- `webtops report` and `webtops survivors` read the report at `report.path` under the same rule, so they now refuse a
  path they read through before: one that is itself a symbolic link, one that a link leads out of the project, or a hard
  link to a protected file.
- The acknowledgement ledger (`laws.ack_ledger`) is read under the same rule too. A link to a file that is not there,
  which read as an empty ledger before, and a hard link to a protected file are now refused.

### The test suite no longer loses its module cache

- **Adopters:** if your tests link `node_modules` into a temporary project, that project shares Vitest's module cache
  (`node_modules/.vitest-cache`) and, with a different lockfile hash, clears it under your running suite
  (`ENOENT … .vitest-cache/<hash>`); link the packages one by one without `.vitest-cache`, `.vite` and `.vite-temp`,
  or give your suite its own `fsModuleCachePath`. This repo now does both.

### Mutation shards balanced by cost

- Under `gate --shard i/n`, mutation entries are weighed by the mutants their file makes per line, from the committed
  `.web-tops/mutation-costs.json`, because type checking every mutant is most of what makes a shard slow; without the
  manifest they weigh their lines as before.
- The mutation join now refuses partials whose entry lists are not the split of the whole set: an entry listed twice,
  an entry missing, or a shard that ran another shard's entries. Before, it compared only the hash of the whole set
  each shard claimed. It also refuses a shard that ran Stryker and says nothing of its time.
- Report `2.5.0`: the mutation layer carries `stryker_ms` and `budget_ms`, and at a join `shard_times`, a row for
  every shard
  (`WEB_TOPS.md` sections 6.4 and 6.6).

### The kit gates itself in six shards

- This repo's CI runs six gate shards on each system (was four), and each shard's timing artifact now holds
  Stryker's `mutation.json` beside the report and the test timings (`WEB_TOPS.md` sections 6.4 and 11).
- The refusal of a nested `gate` now names `WEBTOPS_GATE_ROOTS`, so a run refused because of a leftover value shows
  where it comes from.

### A gate inside a gate is refused, and up to six shards

- A `gate` started by a process of another `gate` run over the same project now exits 2 before it touches anything,
  unless it is a `--dry-run`. It used to run, and its first step removed `.web-tops/out/` under the outer run.
  **If a test of yours spawns `webtops gate` in the project it is testing, it is now refused when the gate runs that
  test**; run it over a temporary project instead (`WEB_TOPS.md` sections 3.1 and 12).
- `gate --shard i/n` takes up to 6 shards (was 4).

### Tests split across shards

- `gate --shard i/n` now runs the shard's test files only, one `n`th of the suite chosen by the times in
  `.web-tops/test-timings.json`, and skips coverage, CRAP, build output and the laws as `judged at the join`. The join
  judges every layer, from `--join <dir>` for mutation and the new `--join-tests <dir>` for the tests: it lists the test
  files itself, refuses on a missing, short, doubled or foreign partial, merges the blob reports, and fails without
  `--join-tests`. A workflow that uses `--shard` must upload `.web-tops/out/tests/shard/` from each shard and pass
  `--join-tests`, and its join job needs what a full gate needs. An unsharded `gate` is unchanged. With shuffling on, each
  shard shuffles its own files only (`WEB_TOPS.md` sections 3.1, 6.4, 6.6, 11 and 12).

### Joins fail closed

- The `gate` joins of this repo's CI were skipped when a shard failed. As matrix jobs they then reported neither
  `gate (ubuntu-latest)` nor `gate (macos-latest)`, so a pull request was blocked with no red check to show why, and a
  join without a matrix would have counted as passed. Each join now has `if: ${{ always() }}` and fails first unless
  every job it needs succeeded. `WEB_TOPS.md` §11 makes this the rule for any join. The workflow `init` writes is one
  job with no join, and a test holds it to that.

### M5 close (G10)

- Milestone M5 is met in the docs and examples: README, this changelog and §19 record the exit bar. Parity on the first adopter is verified at `570304bddabb8f882b0131cdc36ef0d70365f21d` versus `04cc3a334f8233c00ffba9fe3ac4ae55a3dca903` on hosted Chromium (SwiftShader WebGL) and on Apple Metal WebGPU — W-43 (Effects motion), W-44 (16 small checkbox targets), and both failing Rosé Pine pairs under W-42 at the bad commit and none at the good commit. `fixtures/plants/run.sh` runs the M4 plants plus W-42, W-43, W-45 and W-46 plants.

- Custom layers run at gate 6 (M5 G9): each `layers.custom` item declares `command` and `report`; the layer runs the command without a shell, reads the report as findings, and refuses on a missing tool, timeout, non-zero exit, or empty report; an unmapped report is `not-run`, never `pass`. `src/layers/custom` holds the reader and delegate fixture; the gate registry wires `customLayer` for every declared custom layer.

- `report --format html` writes a page of the gate's report (M5 G8): findings grouped by layer, a theme's failing
  colour pairs grouped by cause, and every finding's text escaped, so a page that carries markup cannot break the
  report that names it. `src/report/html` holds the page, its groups and its escaping.

- W-42 has a reader and the rig traces contrast (M5 G6): on each cell the rig reads every text node, focus ring
  and UI boundary with the nearest painted background behind it, attributing each colour to the token it was
  painted with when `layers.themes.tokens` declares any, and to the computed colour otherwise, so the report
  names the mode that ran. A pair under its threshold refuses; a background the trace cannot attribute — a
  gradient, an image, a blend mode — is `not-evaluated` with its place. `src/layers/contrast` judges the report
  with the themes layer's ratio.

- The themes layer reads its contract (M5 G5): `layers.themes.switch` and `layers.themes.schemes` are
  required while the layer is on, `tokens` stays optional (decision 33), and a layer that is missing
  either fails `check` before any reader runs. `src/layers/themes` turns `oklch()`,
  `color(display-p3)`, `rgb()` and hex colours, with alpha, into sRGB and gives the WCAG contrast
  ratio of a pair, which is what W-42 measures in G6.
- W-46 has a reader (M5 G2, second piece): the render rig's 320 CSS px cells must fit the viewport, and
  only content a declared selector exempts may scroll sideways, with every exemption named in the law's
  line. W-46 is judged `m5`, and both browser examples enable `layers.rendered` (1280 and 320) so the law
  runs on them.
- The render rig records the 320 CSS px overflow (M5 G2, first piece): every rendered cell now carries
  the elements that reach past the viewport, each with the selector that exempts it when one does, which
  is what W-46 reads. `layers.rendered.exempt` takes `{selector, reason}` entries over the protocol's
  defaults (`table`, `pre`, `code`), a rendered layer whose `widths` leave out 320 is refused by `check`
  with its pointer, and the guard that reads git's porcelain answer treats a blank reply as the
  equivalence it is, with the proof in the ledger.
- W-43 has a reader (M5 G4): on each cell rendered with reduce emulated, the rig watches a 2 s
  window with no input — the animations still running in `document.getAnimations()`, the
  `requestAnimationFrame` callbacks an init script counted, and each canvas and video screenshotted
  twice. Anything that visibly changes refuses; a canvas that never painted (a loop over a flat
  region, or a frame of one colour) and a webgpu canvas with no adapter are not-evaluated, never a
  pass, and every canvas finding records its backend and adapter. Essential motion passes only
  through `layers.rendered.motion_allow`, where the selector and the reason are the allowlist and the
  acknowledgement in one. The law's title is now "no visible change with reduced motion and no
  input", both browser examples enable `reduced_motion`, and the five plants (a CSS loop, a rAF
  paint, a changing canvas, a still painted canvas, a flat canvas with a running loop) are a
  real-browser test.
- W-45 has a reader (M5 G3): the render rig walks the tab order of each rendered cell once (the plain
  cell, no reduce, no theme), screenshots the region of every element it reaches focused and blurred,
  and measures the difference with pixelmatch. Under 8 px the element shows no focus indicator and the
  law refuses at its selector; a traversal that traps, or reaches nothing, is not-evaluated and the
  walk is capped at 200 Tabs, so a trap can never hang the gate. The computed outline and box-shadow
  ride along in the finding as explanation only, never as the decision, and a text caret is painted
  clear because it is not a focus indicator. W-45 is judged `m5`, both browser examples enable
  `layers.rendered`, and the law's title now says what the walk measures.

Milestone M5 opens (G0). The theme contract and the WebGPU proof are ruled: theme custom properties are optional, and `tokens` selects W-42's sentinel trace where their absence gives a per-theme render, with the mode named in the report; there is no self-hosted runner, so the W-43 canvas leg runs on the adapter CI gets and records it, and no adapter, a canvas that never painted, or a clear-only frame is `not-evaluated`, never a pass.
- Section 16 records both rulings (Q7, Q11) and closes O5 and O8; section 7 states them where the layers are described.
- Section 4 no longer promises a `stryker.config.json`, which `init` does not write (the gate writes its own Stryker config for each run), and names every layer `init` leaves off with a reason, not only the class-unmapped ones.
- W-29's title says JavaScript, which is what its readers judge, in `laws/W-29.yaml` and section 8.2.
- The M5 color and pixel-diff tools are pinned exactly in section 2, `package.json`, `bun.lock` and `web-tops.lock`: `culori` 4.0.2 (OKLCH, `color(display-p3)` and alpha) with `@types/culori` 4.0.1, and `pixelmatch` 8.0.0 with `pngjs` 7.0.0 and `@types/pngjs` 6.0.5 (a pixel difference between two frames). A test holds each pin to the behaviour the W-42 and W-43 to W-45 readers need.
- The M5 paths (`src/layers/render`, `reflow`, `focus`, `motion`, `themes`, `contrast`, `custom` and `src/report/html`) are reserved in section 17 and in every tool and layout scope.
- `law-diff` compares effective byte budgets from `web-tops.yaml` (`budgets.*` ceilings and maps, `layers.size_limit`, and declared `routes`); loosening a ceiling without the `protocol-change` label fails the command.
- The diff and W-04's compiler file set now share one rule for an example that gates itself: `examples/<name>/` whose own `web-tops.yaml` is tracked. W-04 no longer refuses such a project's files, and its reading names each one left out. An untracked `web-tops.yaml` exempts nothing, in the diff too (§6.4, §6.5). (M4)

Build output, milestone M4. The gate runs it for the classes that map it.

- Two examples of the browser classes, each with its own pinned package and lock: `examples/astro-site` (static pages with Tailwind CSS 4 and no page JavaScript) and `examples/web-app` (a client-routed app with one lazy chunk for each view). Both pass at `hard` with build output and the laws layer on, in the new `web-tops-examples` workflow, which also shows four planted defects red: invalid HTML (W-20), a broken link (the `links` rule; no law covers links), page JavaScript over budget (W-29), and low-contrast text with small targets (W-21, W-44). (M4 G8)
- The gate's build-output layer runs the built-page layers of a browser class, or `size-limit` for a library class, as one gate. A sub-layer that `web-tops.yaml` switches off is reported as `skip`, and a `web-app`'s client routes are served from its `index.html`. (M4)
- The laws layer reads the build-output reports: `html-validate` (W-20, W-22), axe (W-21, W-22, W-44) and the page and route byte reports (W-29). No ratchet holds their findings, and a report it cannot read whole is `not-evaluated`. (M4)
- W-44 (target size) has a reader and is required for `astro-site` and `web-app`; `judged` gains `m4`. A serious or critical axe violation refuses W-22 as well as W-21. (M4)
- `size-limit` per `exports` entry for the library classes; an entry over its budget fails. (M4 G7)
- axe in headless Chromium on every built page, or on the declared routes of a `web-app`, with the WCAG 2.0, 2.1 and 2.2 A and AA tags and `target-size` switched on. A serious or critical violation fails (W-21; `target-size` is W-44), and an `incomplete` result is `not-evaluated`. (M4 G6)
- Route JavaScript budgets (W-29) for a `web-app`, from what headless Chromium requests while it loads each declared route. §7 now says so: a chunk asked for on an interaction, or after the network has been quiet for 500 ms, is not counted. (M4 G5)
- Page JavaScript budgets (W-29): inline and external scripts, module preloads and their static import closure, in brotli bytes from `dist/`. An `astro-site` page with no island has a budget of 0 bytes. (M4 G4)
- A native check of internal links, fragment anchors and local assets over the built pages. (M4 G3)
- `html-validate` over the built pages: the standard and document presets (W-20) and the a11y preset (W-22). `require-sri` is asked of cross-origin files only, so compiled Astro output passes untouched (§7). (M4 G2)
- One build, one static server and one page inventory, shared by the build-output layers. (M4 G1)
- The M4 tools are pinned exactly in §2, `package.json` and the lock, and the config schema takes `build`, `routes` and `budgets`. CI installs Chromium before the jobs that run the tests. (M4 G0)
- The laws layer reads `astro check` (W-27) from the exit code gate 1 keeps. A failed check is refused even under `ratchet`, which holds only findings with a file. (M4)
- The laws layer reads Stylelint (W-26): each of the law's rules at `error` for every tracked stylesheet, no stylesheet dropped by an ignore, and no error of theirs. A value Stylelint could not parse is never held by a ratchet. (M4)
- A `web-app` or `ui-components` project maps W-27 only when it depends on Astro. (M4)
- A rule that needs types says nothing about a page's `<script>` block, which has none (§6.5), so a project with pages is no longer refused W-01, W-06, W-10, W-11, W-13 or W-14 for it. (M4)
- `web-tops/stylelint` reads `.astro` files through `postcss-html` (2.0.1, which `init` installs for `astro-site`) and leaves out `node_modules/`, `coverage/`, `dist/`, `.astro/` and `.web-tops/`. (M4)
- Under `ratchet`, the moderate axe findings of the built pages are counted in the baseline, and a rise is `ratchet-findings-up`. (M4)

## [0.4.0] - 2026-11-25

The `webtops` CLI in this release implements protocol 0.3.0, and adds Laws v1 of milestone M3 and mutation sharding. The laws are data in `laws/W-NN.yaml` with law fixtures, judged at tier 1 by the laws layer from the lint presets, `eslint-plugin-webtops` and the other tools' reports; soft laws take acknowledgements, `webtops law-diff` fails a change that weakens a law without the `protocol-change` label, and the kit and `examples/node-service` run the layer at `hard`. A mutation run can be split into shards and joined into one judgment. The protocol stays 0.3.0; `report_version` is 2.4.0.

- Mutation sharding (2 shards by default, max 4): `webtops gate --shard i/n` partitions snapped `mutate` entries deterministically via `shardOf` and writes `.web-tops/out/mutation/partial.json` while deferring survivor judgment, and `webtops gate --join <dir>` fails closed on missing/mismatched shards, sums status counts, propagates starvation/timeouts, and runs the survivor ledger once. The kit's own workflow moves to a 2-shard `gate-shard` matrix plus a `gate` join job at `timeout-minutes: 45` (preserving `gate (ubuntu-latest)` and `gate (macos-latest)`), and `web-tops.yaml` restores `gates.mutation.time_budget_minutes` from `50` to `30` per shard (WEB_TOPS.md §6.4, §11, §12).
- The drop-in workflow template (`config/templates/workflow.yml.template`) and class goldens raise `timeout-minutes` from `30` to `45` so adopters have 15 minutes of headroom above the 30-minute default `gates.mutation.time_budget_minutes`.
- The kit and `examples/node-service` run the laws layer at `hard` (M3 G11): the kit judges 22 of 22 required laws and the example 21 of 21, and the report prints it (`laws: 22 of 22 judged (ts-library)`). The kit has a `knip.json` and a one-entry `.web-tops/acks.yaml`; the example has `knip`, `secretlint` and its preset as pinned devDependencies, in its lock and `web-tops.lock`, and its own `knip.json` and `.secretlintrc.json`. The kit's dependency-cruiser config names the rules W-17 and W-19 read (`no-unresolvable`, `no-optional-peer-import`), and the `gate` job installs and gates the example after the kit.
- The lint laws no longer judge the data trees `fixtures/` and `probes/`: they are not asked of ESLint, so a fixture's own config cannot lower a rule for the kit (W-01, W-35). Unused exports and re-exports are gone from nine files.
- `web-tops/eslint` leaves the type-aware rules at error for a page's script block (`page.astro/0.js`), which the laws layer asks ESLint about even in a project with no page, and which the plain-JavaScript block had turned off; a project without Astro could not pass W-01, W-06, W-10, W-11, W-13 and W-14 at `hard` before.
- The knip reader (W-48) leaves out a file in an output or dependency folder (`.web-tops/out/`, `coverage/`, `dist/`, `node_modules/`), so the gate's own output is never an unused file; before, the example's gate failed W-48 on its test coverage report once the tests layer had run. The example's `knip.json` ignores `.web-tops/**` as well.
- The gate sets Stryker's `dryRunTimeoutMinutes` to 15 (WEB_TOPS.md §6.4): the initial test run is the whole suite in one runner with per-test coverage, and a shared CI runner can pass Stryker's default of five minutes, which failed the run with "Initial test run timed out!".
- The hygiene layer reads the ack ledger the config names for W-28 (`laws.ack_ledger`), not always the default path.
- `law-diff` compares the secretlint configuration (the `.secretlintrc.json` the W-39 reader reads, else the kit's preset, and each tracked `.secretlintignore`) and knip's (the `knip` key of `package.json` under the first of knip's config files, a code config by its hash): an added allow, ignore or ignored dependency, a widened `entry`, a narrowed `project`, a rule or plugin turned down or off is weaker. What it leaves out is on its fixed not-compared list: secretlint configuration in any other file, what `.gitignore` leaves out of a scan, and the options of a knip plugin beyond its `entry` and `project` (M3 G10).
- Acknowledgements of soft laws (M3 G8): `// webtops-ack W-NN: reason` comments and `.web-tops/acks.yaml` (`schema/acks.schema.json`). One without a reason, or not readable as an acknowledgement, fails, as does one of a hard law or of an id that is no law; `webtops acks` lists them, and `webtops check` reads the ledger. `webtops acks` marks each ledger entry `expires` or `expired`, an empty `acks.yaml` is an empty ledger, `webtops check` reports the survivor ledger and the ack ledger both, and `ackFor` and `ackedFiles` acknowledge nothing for a hard law or an id that is no law.
- The laws layer applies acknowledgements (M3 G8): a place of a soft law that a comment (on its line or the line above) or a ledger entry (for its file) acknowledges passes and carries its `ack`, and the law passes when every place does; a comment or entry of a hard law or of an id that is no law is a failing `ack-not-needed` or `ack-unknown-law` finding in the gate, and acknowledges nothing.
- Acknowledgements are a suppression census kind, `webtops-ack` (M3 G8): each comment and each ledger entry is counted, and baseline and ratchet hold the count; the gate reads the ledger the config names (`laws.ack_ledger`, else `.web-tops/acks.yaml`), and one that cannot be read fails the census.
- The diff leaves out a file under `examples/<name>/` only when that folder holds its own `web-tops.yaml`, any other file under `examples/` is part of it; the hygiene `tsc` step builds a root whose `tsconfig.json` lists `references` (read as JSONC, so a comment does not count) with `tsc -b`.
- `webtops law-diff <base> <head>` compares the merge base with the head and fails a change that weakens or removes a law, a lint, dependency-cruiser or tool setting, a gate floor or a pin without the `protocol-change` label; the kit runs it on every pull request. (M3 G10)
- Readers for the laws no lint rule judges read the tools' own results: dependency-cruiser (W-16, W-17, W-19), publint and attw (W-18), Bun's audit and frozen install (W-38, W-40), secretlint (W-39), the tool lock (W-41) and knip (W-48); a tool that did not run is `not-evaluated`, never a pass. (M3 G9)
- `eslint-plugin-webtops` (`packages/eslint-plugin-webtops`, shipped inside the package) holds the rules behind W-23, W-28, W-30, W-31, W-36 and W-37. (M3 G6, G7)
- Importable presets: `web-tops/eslint`, `web-tops/stylelint`, `web-tops/depcruise` and `web-tops/tsconfig/strict.json`; the config files `init` writes import them. (M3 G2)
- The laws are data: one `laws/W-NN.yaml` for each, checked by `schema/law.schema.json`; `webtops laws` lists them, explains one, and `laws sync` rewrites the table of WEB_TOPS.md §8.2 from them. (M3 G1)
- Milestone M3 opens: `knip`, `secretlint` with its recommended preset and `eslint-plugin-react-hooks` are pinned exactly in §2, `package.json` and the lock, and the M3 paths are in every tool scope. §8.1 and §17 name the law fixtures `fixtures/laws/W-NN/{bad,clean}/`. (G0)
- The diff step finds what the changed test files cover with one Vitest run for their HEAD versions and one for their merge-base versions, not one run of each file alone, and runs file by file only where a group gives nothing. The functions in scope, the mutants and the verdicts are the same; the cost of the step falls with the number of changed test files.

## [0.3.0] - 2026-11-19

The `webtops` CLI in this release implements protocol 0.3.0, and adds the risk engine of milestone M2. It measures CRAP and mutation survival natively, holds a baseline under `ratchet`, and gates this repo on itself with both at `hard`. The protocol stays 0.3.0; `report_version` is 2.2.0.

- StrykerJS is pinned exactly at the §2 versions, and the M2 source paths are in every tool scope. (G0)
- Findings have one shape (`tool`, `rule`, `law`, `fingerprint`), with `fp1` fingerprints that survive unrelated edits. Counts per rule per file derive from them. (G1)
- Coverage computes statement `cov(f)` per function, reports per-package numbers and coverage hints, and tells a Vitest setup file apart from an unimported file. (G2)
- The §6.3 complexity counter on the TypeScript AST, with §6.7 function keys and golden fixtures. (G3)
- The CRAP layer scores each function from its complexity and statement coverage, judges the functions a diff changes (or all, with `--all`), and the kit holds itself to cap 4. (G4)
- The CRAP cap per class is recorded from measurement over the kit and a real adopter: all five classes keep their cap, with the evidence in §5.2. (G5)
- The diff engine: changed ranges and functions against the merge base. A shallow clone is `fail`, an empty diff is `vacuous`, and a test-only diff maps to the functions its tests cover. (G6)
- The mutation layer runs StrykerJS on the diff's functions (or all of them, with `--all`) on the gate's own Vitest config, keys each survivor, and is `not-evaluated` past its time budget. (G7)
- The survivor key has six fields, and the survivor ledger `.web-tops/survivors.yaml` explains a survivor with a reason, an owner and an expiry; `webtops survivors` checks the ledger and counts the unexplained survivors of the last report. (G8)
- `webtops baseline` is the only writer of `.web-tops/baseline.json`, projected from the last report: CRAP per function, coverage per package, finding counts per rule per file, suppression counts by census kind and page bytes. Under `ratchet`, a rise in any count is refused, and deleting the file is not a reset. A first baseline takes legacy debt from a run that failed only on what a baseline holds, and the report says `crap_scope` (`report_version` 2.2.0). (G9)
- The suppression census reads eight directive comments (`eslint-disable`, `ts-expect-error`, `ts-ignore`, `ts-nocheck`, `stylelint-disable`, `biome-ignore`, `stryker-disable`, `html-validate-disable`) and three config-level kinds (`eslint-rule-off`, `eslint-ignores`, `tsconfig-exclude`), reports each as a `census/<kind>` finding, and the baseline counts them by kind. The two axe kinds, `axe-disable-rules` and `axe-exclude`, are read from the TypeScript syntax of each script that names `AxeBuilder`; an argument that is not a literal string (or an array of them) is a failing `census-axe-unreadable` finding, never a zero. (R75, PR 50)
- The mutation summary line counts each Stryker status (killed, timeout, survived, no-coverage, runtime-error, compile-error, ignored). Stryker's workers follow the CPUs the process can use and its timeout factor is 3, and a run in which more than a tenth of the judged mutants (and more than two) timed out is `not-evaluated`, because a timeout counts as killed and a loaded runner could hide a weak test. (R77, R78)
- The text report folds the passing census findings into one count for each kind. (PR 49)
- Protocol §6.4 makes the mutation time budget final: 30 minutes by default (`gates.mutation.time_budget_minutes`), no longer provisional. (PR 51)
- `webtops lock --update` adds the pinned tools that are installed. (PR 32)
- The survivor ledger keeps the leading whitespace of a key. (PR 42)
- The kit's own gate runs CRAP and mutation at `hard` in the one `gate` job on both operating systems; the Stryker config keeps the checker's own type-check setting so that fixtures are read as they are; the kit's tests have a 30 s timeout for real-tool runs. (G10)

## [0.2.0] - 2026-11-17

The `webtops` CLI in this release implements protocol 0.3.0. The verdicts, the report schema, the lint stack and the configuration changed since 0.1.0, which implemented protocol 0.2.1. Protocol 0.3.0 is the truth pass: the text, the schemas and the fixtures agree, and the kit gates itself on them.

- Protocol id checked by the supported range: `check` accepts 0.3.x and exits 2 at `/protocol` outside it. `probes/**` and `fixtures/probe/**` are reserved in every tool scope. (G0)
- Protocol 0.3.0 has one verdict set in `schema/core.schema.json`. The report, runner and printer use it. Laws run at tier 1 and judge a stopped run. (G1)
- The gate report carries `report_version`, `subject`, `run`, `required`, `metrics` and `counts.required_not_evaluated`, and the baseline is a projection of it. (G2)
- Each class requires its layers and the judged laws it maps (§5.2). Under `hard`, `check` refuses a looser floor, cap or survivors limit. `layers.rendered` and `layers.themes` have reserved shapes. `skip_private` skips the package-exports check for a private package. There is one example config per launch class, and `enforce` takes its modes from the core schema. (G3)
- Protocol 0.3.0 defines `cov(f)` by body statements, the mutation status table, the widened scope, the survivor key, the time-budget rule, the function key and a normative suppression census. `fixtures/probe/` holds one cheat per case. (G4)
- The gate job runs on Ubuntu and macOS; `engines` names Node and Bun. (G5)
- W-22 is proven on ESLint 10 through `eslint-plugin-jsx-a11y-x`. (G6)
- The lint pin moves to ESLint 10.15 with `@eslint/js` 10.0, `eslint-plugin-astro` 3.2 and `eslint-plugin-jsx-a11y-x` 0.2 (W-22's reader). §2 lists the pins and the law readers. (G7)
- §7 presets and page JavaScript defined; W-06, W-13, W-22 and W-35 corrected; W-47 (rules of hooks) and W-48 (unused code) added; the template names W-42 to W-46 and cites §3.4. (G8)
- §19 is the roadmap, from P3 through M7; §16 records the 0.3.0 decisions; §3.4 holds the full list of stated rules. (G9)

## [0.1.0] - 2026-11-17

The `webtops` CLI in this release implements protocol 0.2.1; the 0.3.0 text is merged but not yet implemented.

### Changed

- Protocol 0.2.1 → 0.3.0 (draft, proposed), the report shape the M2 baseline reads:
  - §3.3, §6.4, §6.5: one lower-case verdict vocabulary with `fail`, `refuse`, `ack-missing` and `vacuous`, and one table of which verdicts end the run. `not-evaluated` fails on a `required` item (required by default; a profile may mark an item optional, with a reason) and is counted otherwise. A rule or flag that is off is `refuse` on a required law, else `not-evaluated`.
  - §6.6: `report_version`, `subject`, run context (SHA, runtimes, tool versions, seed), `required` per item and per-layer `metrics` shaped for `webtops baseline`.
  - §12, §18: `check` validates the protocol id by the supported range; the schema matches the minor.
  - §3.3: every in-range layer is required, and judged laws the class maps; the line between `fail` and `not-evaluated`; which verdicts count as run. §6.6: how `failed` and the not-evaluated counts overlap.
  - §16: items 23 to 27 proposed. 0.3.0 takes effect with the code slice; a 0.2.x config then needs a one-line `protocol:` edit or `init --force`.
- Protocol 0.2.0 → 0.2.1 (draft), the keys the configuration schema needs before the CLI can be written:
  - §9: every gate and layer, and `laws`, takes `enabled` and `reason`; `enabled: false` needs a reason, printed with `skip`. `gates.coverage.exclude` holds the reasoned coverage exclusions §6.1 already required.
  - §3.3: `not-run` also covers layers a stopped run never reached. §6.6: the report counts the layers in range and the layers that ran.
  - §3.3: verdict precedence (config off, class, no command) and what counts as in range, so `--only` runs and class-unmapped layers do not fail the count.
  - §6.6: the report's fields, verdict spellings, reasons on `skip` and `not-run`, and how an acknowledged `Ack` is marked. §6.1: test files are excluded from coverage by default.
  - §9: `exemption` for `advisory`; gate 1 step keys and `format.tool`; `custom` item shape; enums; `laws.enable` renamed `laws.select`; under `hard`, mapped gates and steps at tier 1 or below, other than CRAP, mutation, build output and laws, cannot be switched off; `exemption.until` is a UTC date valid through that day. `astro_check` follows the project, not only the class: always for `astro-site`, and for `web-app` and `ui-components` when they depend on `astro`, including as a peer. §6.6 names a finding's fields.
  - §16: four items resolved (15 to 18); open items numbered O1 to O6. §14 header at 0.2.1; §18 sketch at 0.2.1.
  - Node runs the tools in every class, in `^22.23.4 || ^24.15.0 || >=26`, recorded in `web-tops.lock`; the CI `gate` job sets it up; `doctor` and `lock --verify` check it (§1.3, §2, §10, §11, §12).
  - §3.1: tools resolve from `node_modules`, never `PATH`; layers declare the artifacts they produce and consume, and a layer whose input is missing is `not-run` with the reason.
  - §3.1, §6.1, §6.6: the gate passes the coverage include, reporters, reports directory and shuffle seed; every in-scope file needs an LCOV record; the `tests` layer records `seed`.
  - §4, §11: `init` writes only CI jobs whose commands exist (`gate` alone for now) and an `AGENTS.md` section that claims no check that does not run. §8.2: W-04 reads each strict member, not `strict` alone. §16: items 19 to 22.
  - Review fixes: the `tests` layer is judged from Vitest's JSON results, not its exit code, and the gate passes the coverage `exclude` too; the floor counts in-scope records only (§3.1, §6.1). A missing input is a `not-run` cause and a missing tool is `Refuse` (§3.3, §3.1). `gate` clears `.web-tops/out/` first and checks Bun's floor; CI pins an exact Node (§3.1, §11). `toolchain.runtime` names what the shipped code runs on (§9). The `package.json` beside `web-tops.yaml` decides `astro_check`; W-27 applies to Astro `web-app` and `ui-components` projects (§5.2, §9).
  - §3.1, §6.1: a run Vitest fails itself (an unhandled error), with every test passing in the JSON, is `Refuse` `vitest-run-failed`; the gate runs Vitest through a kit config that removes the project's `test.coverage.thresholds` whole, so a non-zero exit with no failing test means Vitest failed the run.
- CI is the one `gate` job of §11 (`.github/workflows/web-tops.yml`), which runs the kit from source on itself at tier 1. It replaces the bootstrap `ci.yml`.
- Protocol 0.1.0 → 0.2.0 (draft), from what the first adopter, LuminosiTS, proved in practice:
  - Lint pins: ESLint 9.39 and `eslint-plugin-astro` 1.7, because `eslint-plugin-jsx-a11y` 6.10 (still its latest) does not accept ESLint 10 and `eslint-plugin-astro` 3.x requires it. The move condition is in §2.
  - Node floor 22.23.4 where Astro 7 runs; `@playwright/test` 1.65 pinned; `typescript-eslint` 8.73.
  - §7: rendered checks and a theme-contrast layer; notes on canvas pages under Playwright (SwiftShader, timeouts, WebGPU's WebGL 2 fallback on plain HTTP).
  - §8.2: W-42 to W-46, the rendered interface laws (contrast in every theme, reduced motion and pause, 24 px targets, visible focus, reflow at 320 px), judged with M4. 46 laws; the v0.1 target stays 26 judged.
  - §16: lint pin, profile order and build-suite location resolved; two new open items (proving WebGPU in a gate, who ships the rendered readers).
  - §20: LuminosiTS mapped as it is now (Astro site, `tokens` and `postfx`, the `lumin` CLI), and what it proved.

### Added

- M1, the `webtops` CLI, run from source on Bun (not published to npm):
  - `schema/web-tops.schema.json` and `schema/gate-report.schema.json`, and `src/config` with the class table (floors, CRAP caps, mapped layers and gate 1 steps), `PROTOCOL`, `loadConfig`, `validateConfig`, `runSemanticChecks` and `validateReport`.
  - `check` validates `web-tops.yaml` against the schema, then the semantic checks of §12; it exits 2 with a JSON pointer for each problem.
  - `gate` runs hygiene, tests and coverage and writes `.web-tops/report.json`; the CRAP, mutation, build-output and laws layers are registered stubs that report `not-run` when enabled.
  - `init --class` for the five launch classes, `report`, `lock`, `doctor` and `version`.
- The kit gates itself: `web-tops.yaml` (`ts-library`, `hard`; CRAP, mutation, build output and laws off with M2, M3 and M4 as reasons), `web-tops.lock` (the tool versions and the Node range, written by `lock --update`), and `.dependency-cruiser.cjs`.
- `WEB_TOPS.md`: the Web-TOPS protocol, draft 0.1.0. It supersedes the TS-TOPS 0.1.0 sketch, renamed because the protocol covers the web stack (TypeScript, HTML, CSS, Tailwind, Astro), not only TypeScript.
- `config/AGENTS.md.tmpl`: the `AGENTS.md` section that `webtops init` will write.
- `AGENTS.md` and `CLAUDE.md`: standing orders for agents working on this repo.
- `docs/brand/web-tops-logo.jpg`.
- Dual license, MIT OR Apache-2.0.

[Unreleased]: https://github.com/Hedronite/web-tops/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/Hedronite/web-tops/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/Hedronite/web-tops/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Hedronite/web-tops/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Hedronite/web-tops/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Hedronite/web-tops/releases/tag/v0.1.0
