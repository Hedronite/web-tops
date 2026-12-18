import type { WebTopsConfig } from "../config/types.ts";
import type { Exec, GateConfig } from "../gate/types.ts";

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

/** The workspace root itself: its config, package name and protocol. */
export interface WorkspaceRoot {
  readonly dir: string;
  readonly real: string;
  readonly config: WebTopsConfig;
  readonly package: string;
  readonly protocol: string;
}

export type WorkspaceDiscovery =
  | {
      readonly ok: true;
      readonly root: WorkspaceRoot;
      readonly members: readonly WorkspaceMember[];
    }
  | { readonly ok: false; readonly problems: readonly string[] };

export interface DiscoverOptions {
  readonly exec?: Exec;
  readonly today?: string;
  readonly rootConfig?: WebTopsConfig;
  readonly rootReportPath?: string;
}
