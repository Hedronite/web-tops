import { gateCommand } from "../gate/command.ts";
import { realExec } from "../gate/exec.ts";
import { loadGateConfig } from "../gate/load.ts";
import { motionAllowProblems } from "../layers/render/motion-allow.ts";
import { buildRegistry } from "../gate/registry.ts";
import type { Io } from "./io.ts";

/** Bun's typings say its version is always set; under Node it is not. */
const bunVersion: string | undefined = process.versions.bun;
/** The versions the gate checks: Bun only when a Bun process is the one running it. */
export const versionsOf = (bun: string | undefined): { readonly bun?: string } =>
  bun === undefined ? {} : { bun };

/** `webtops gate` (WEB_TOPS.md sections 3 and 12): exit 0 pass, 1 failed, 2 config or usage, 3 environment, 4 policy. */
export function runGateCli(argv: readonly string[], io: Io): Promise<number> {
  return gateCommand(argv, io, {
    cwd: io.cwd,
    env: io.env,
    exec: realExec,
    versions: versionsOf(bunVersion),
    loadConfig: loadGateConfig,
    layers: buildRegistry,
    motionAllowProblems,
    now: Date.now,
  });
}
