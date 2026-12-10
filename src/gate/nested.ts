import { join, sep } from "node:path";
import { realOf } from "../config/write-target.ts";
import type { Exec } from "./types.ts";

/**
 * A gate run removes `.web-tops/out`, so a second run over the same project, started by a process of the first, would
 * delete what the first is reading (WEB_TOPS.md section 3.1). The gate names its project root to every process its
 * layers start, and a run started over a named root is refused.
 */
export const GATE_ROOTS = "WEBTOPS_GATE_ROOTS";

type Env = Readonly<Record<string, string | undefined>>;

/** The roots of the gate runs this process was started by, outermost first, one a line. */
const rootsIn = (env: Env): string[] =>
  (env[GATE_ROOTS] ?? "").split("\n").filter((root) => root !== "");

/** The project of the run itself, or one inside the copies its mutation run works in, which hold its own outputs. */
const isOver = (own: string, outer: string): boolean =>
  own === outer ||
  own.startsWith(join(outer, ".web-tops", "out", "mutation", ".stryker-tmp") + sep);

/** Whether a gate in `cwd`, its links followed, would work over a run this process is part of. */
export function overRunningGate(cwd: string, env: Env): boolean {
  const own = realOf(cwd);
  return rootsIn(env).some((outer) => isOver(own, outer));
}

/** `exec` that names the running gate's root to the process it starts, whatever environment its caller gives. */
export function markedExec(exec: Exec, cwd: string, env: Env): Exec {
  const roots = [...rootsIn(env), realOf(cwd)].join("\n");
  return (command, args, options) =>
    exec(command, args, { ...options, env: { ...(options?.env ?? env), [GATE_ROOTS]: roots } });
}
