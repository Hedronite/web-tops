import { availableParallelism } from "node:os";
import { readOutput } from "../hygiene/tooling.ts";

/** cgroup v2 `cpu.max` is `<quota|max> <period>`; v1 keeps the quota and the period in two files (`-1` for none). */
const V2 = "/sys/fs/cgroup/cpu.max";
const V1_QUOTA = "/sys/fs/cgroup/cpu/cpu.cfs_quota_us";
const V1_PERIOD = "/sys/fs/cgroup/cpu/cpu.cfs_period_us";

/** A quota over a period as whole CPUs, at least 1; undefined for `max`, `-1`, zero or text that is not a number. */
function cpusOf(quota: string | undefined, period: string | undefined): number | undefined {
  const [q, p] = [Number(quota), Number(period)];
  return q > 0 && p > 0 ? Math.max(1, Math.ceil(q / p)) : undefined;
}

/** The whitespace-separated fields of a file, none when it cannot be read. */
function fieldsOf(
  read: (path: string) => string | undefined,
  path: string,
): readonly string[] | undefined {
  const text = read(path);
  return text === undefined ? undefined : text.trim().split(/\s+/u);
}

/**
 * The CPU limit of the process's control group, in CPUs, or undefined when none is set. A container with a quota of
 * one CPU on a host of ten still reports ten from `os.cpus()`, and a worker for each of them starves the run.
 */
function v2Cpus(read: (path: string) => string | undefined): number | undefined {
  const v2 = fieldsOf(read, V2);
  return v2 === undefined ? undefined : cpusOf(v2[0], v2[1]);
}
function v1Cpus(read: (path: string) => string | undefined): number | undefined {
  const quota = fieldsOf(read, V1_QUOTA);
  const period = fieldsOf(read, V1_PERIOD);
  return cpusOf(quota?.[0], period?.[0]);
}
export function cgroupCpus(read: (path: string) => string | undefined): number | undefined {
  return v2Cpus(read) ?? v1Cpus(read);
}

/** The CPUs the process can use, less one for the coordinating process, and at least one worker. */
export function workers(available: number, limit: number | undefined): number {
  return Math.max(1, Math.min(available, limit ?? available) - 1);
}

/** Stryker's worker count for this machine: what `os.availableParallelism()` and the control group's limit allow. */
export function usableWorkers(
  read: (path: string) => string | undefined = readOutput,
  available: number = availableParallelism(),
): number {
  return workers(available, cgroupCpus(read));
}
