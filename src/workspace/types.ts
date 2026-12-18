import type { WebTopsConfig } from "../config/types.ts";
import type { GateConfig } from "../gate/types.ts";

/** A member package found under a workspace root: its config, derived gate config and report target. */
export interface WorkspaceMember {
  /** POSIX relative directory of the member from the workspace root, e.g. `packages/core`. */
  readonly root: string;
  readonly dir: string;
  readonly real: string;
  readonly package: string;
  readonly config: WebTopsConfig;
  readonly gateConfig: GateConfig;
  readonly reportPath: string;
  readonly reportPathRelative: string;
}
