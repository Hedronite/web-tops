# Agent standing orders (Web-TOPS 0.8.0)

Goal: correct, dense, accessible, fast web code. TypeScript first; HTML, CSS, Tailwind and Astro on top.
Production: the fewest lines that keep the named invariants and measured budgets.
Tests: as many as the contract needs. Never write tests by reading the implementation.

The protocol text is [`WEB_TOPS.md`](WEB_TOPS.md). This file is the harness for work on this repo.
[`config/AGENTS.md.tmpl`](config/AGENTS.md.tmpl) is the section `webtops init` will write into an adopting repo. It is not the harness for this repo.

## State

Milestones M4, M5 and M6 are in this tree (0.8.0), on top of the laws of Milestone M3: the `webtops` CLI gates this repo on itself and on the projects in `examples/`. It runs from source on Bun and is published as `@hedronite/web-tops` to npm through OIDC trusted publishing: `bun src/cli/main.ts <command>` for `check`, `gate`, `init`, `report`, `lock`, `doctor`, `version`, `survivors`, `baseline`, `laws`, `acks` and `law-diff`. CI (`.github/workflows/web-tops.yml`) runs on Ubuntu and macOS: a `gate-shard` matrix gates the kit with its tests and mutation run split into six shards, then a `gate` job joins the shards into one judgment and gates the example. [`web-tops.yaml`](web-tops.yaml) sets class `ts-library` under `enforce: hard`, with native CRAP, StrykerJS mutation on the diff and the laws layer on. The laws layer judges every required law (22 of 22, printed as N of M). Baseline and ratchet are built. The build-output layers of M4 (build and static server, HTML validity, internal links, page and route JavaScript bytes, axe and `size-limit`) are in `src/layers/` and run in the gate for the classes that map them; the kit is a `ts-library` with no pages, so its own build output is off. A second workflow, `.github/workflows/web-tops-examples.yml`, gates `examples/astro-site` and `examples/web-app` at `hard` and shows each planted defect red over them (`bash fixtures/plants/run.sh`).

Version 0.8.0 implements protocol 0.7.0 (the 0.7.1 release implemented protocol 0.6.0; the 0.7.0 release implemented protocol 0.6.0; the 0.6.0 release implemented protocol 0.5.0; the 0.5.0 release implemented protocol 0.4.0; the 0.4.0 release implemented protocol 0.3.0).

Before you finish, from a clean tree: `bun install --frozen-lockfile` at the root and in each project under `examples/` (the kit's lint reads them with their own configs), `bun run format:check`, `bun run typecheck`, `bun run lint`, `bun run test`, then `bun src/cli/main.ts gate`. Do not document, run or claim a command that has not landed: the rendered checks are M5.

The kit is TypeScript on Bun and gates itself `hard` with its own protocol (§17).

## Do this

1. Read the section of `WEB_TOPS.md` you are changing, and the schema in `schema/`. Fix the schema first, then the prose (§3.4).
2. A change to `laws/`, `schema/`, `profiles/`, a threshold, a budget, a lint rule or tsconfig flag in the drop-ins, or normative text in `WEB_TOPS.md` is a protocol change. It carries the `protocol-change` label and a `CHANGELOG.md` entry, and bumps the protocol version together with the schema.
3. Write the oracle from the contract first, then the smallest shape that satisfies it, then run the gate.

## Git

- Work on a branch and open a draft PR. Never push `main`, force-push, tag or publish a release or package.
- Fixes are new commits on the PR branch.
- No secrets, tokens, `.env` files, local paths or internal notes in the repo.

## Forbidden

- Writing tests from the current function body.
- Splitting a function only to lower its CRAP score (scar-guard).
- Weakening a law, lint rule, tsconfig flag, threshold or budget so a check passes.
- Counting `not-evaluated`, an unmapped layer, or an empty report as a pass.
- `any`, `as` (other than `as const`) and `!` in kit code.
- A suppression without the rule name and a reason; `@ts-ignore` and `@ts-nocheck`.
- Floating promises.
- Editing generated files. Fix the generator.
- Adding a dependency that does not delete code or buy measured safety or performance.
