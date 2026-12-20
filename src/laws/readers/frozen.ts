import { isRecord, parseJson, readOutput } from "../../layers/hygiene/tooling.ts";
import type { LawEntry, LawReader, LawReading, ReadInput } from "./types.ts";
import { exitCodeOf, notEvaluated, readingOf, webtopsRefusal } from "./reading.ts";

const LOCKFILE = "bun.lock";

/** The exit code of gate 1's `bun install --frozen-lockfile`, or undefined when gate 1 kept none. */
function installCode(text: string | undefined): number | null | undefined {
  const report = parseJson(text);
  return isRecord(report) ? exitCodeOf(report["code"]) : undefined;
}

const MISSING = "gate 1 kept no result of bun install --frozen-lockfile: the install did not run";

/** W-40: `bun.lock` is committed, and a frozen install of it passed. */
function judgeFrozenLock(
  law: LawEntry,
  committed: boolean,
  installText: string | undefined,
  held: boolean,
): LawReading {
  if (!committed) {
    return readingOf(
      law,
      [webtopsRefusal("lockfile-missing", "bun.lock is not committed", LOCKFILE)],
      false,
    );
  }
  const code = installCode(installText);
  if (code === undefined) {
    return notEvaluated(law, MISSING);
  }
  const broken =
    code === 0
      ? []
      : [
          webtopsRefusal(
            "install-failed",
            `bun install --frozen-lockfile exited ${String(code)}`,
            LOCKFILE,
          ),
        ];
  return readingOf(law, broken, held);
}

/** W-40 over a project's tracked files: judge whether bun.lock is committed and what its install said. */
export function judgeFrozen(
  law: LawEntry,
  tracked: readonly string[],
  installText: string | undefined,
  held: boolean,
): LawReading {
  return judgeFrozenLock(law, tracked.includes(LOCKFILE), installText, held);
}

interface FrozenSource {
  readonly committed: boolean;
  readonly text: string | undefined;
}

/** Where W-40 reads the lockfile and install result: the conductor's root source when supplied, else the member's. */
function frozenSource(input: ReadInput): FrozenSource {
  const workspace = input.ctx.workspaceInstall;
  if (workspace !== undefined) {
    return {
      committed: workspace.lockfileTracked,
      text: readOutput(workspace.installPath),
    };
  }
  const path = input.ctx.artifacts.get("install-json");
  return {
    committed: input.tracked.includes(LOCKFILE),
    text: path === undefined ? undefined : readOutput(path),
  };
}

/** The frozen-install reader (W-40): the committed lockfile and the install result gate 1 kept. */
export const frozenReader: LawReader = (input) => {
  const source = frozenSource(input);
  return Promise.resolve(
    input.laws.map((law) => judgeFrozenLock(law, source.committed, source.text, input.held)),
  );
};
