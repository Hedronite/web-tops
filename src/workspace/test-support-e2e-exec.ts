import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import type { Exec, ExecResult } from "../gate/types.ts";

export interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
}

function callOf(command: string, args: readonly string[], options: Parameters<Exec>[2]): Call {
  const cwd = options?.cwd;
  return cwd === undefined ? { command, args } : { command, args, cwd };
}

const okReply = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "" });

const VERSION_REPLIES: ReadonlyMap<string, string> = new Map([
  ["bun --version", "1.4.4\n"],
  ["node --version", "v24.15.0\n"],
]);

function versionReply(command: string, args: readonly string[]): ExecResult | undefined {
  const found = VERSION_REPLIES.get(`${command} ${String(args[0])}`);
  return found === undefined ? undefined : okReply(found);
}

function gitReply(command: string, args: readonly string[]): ExecResult | undefined {
  if (command !== "git" || args[0] !== "rev-parse") return undefined;
  return okReply(args[1] === "HEAD" ? `${"a".repeat(40)}\n` : "\n");
}

function installReply(command: string, args: readonly string[]): ExecResult | undefined {
  return command === "bun" && args[0] === "install" ? okReply("installed\n") : undefined;
}

function reply(command: string, args: readonly string[]): ExecResult {
  const install = installReply(command, args);
  if (install !== undefined) return install;
  const version = versionReply(command, args);
  if (version !== undefined) return version;
  const git = gitReply(command, args);
  if (git !== undefined) return git;
  return okReply("");
}

export function recordingExec(): { readonly exec: Exec; readonly calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = (command, args, options) => {
    calls.push(callOf(command, args, options));
    return Promise.resolve(reply(command, args));
  };
  return { exec, calls };
}

export interface CliRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function runGateCli(dir: string): CliRun {
  const cli = join(resolve(import.meta.dirname, "../.."), "src/cli/main.ts");
  const result = spawnSync("bun", [cli, "gate"], { cwd: dir, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export function runGateDryRunCli(dir: string): CliRun {
  const cli = join(resolve(import.meta.dirname, "../.."), "src/cli/main.ts");
  const result = spawnSync("bun", [cli, "gate", "--dry-run"], { cwd: dir, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
