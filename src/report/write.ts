import { resolve } from "node:path";
import { replaceFile } from "../config/replace-file.ts";
import { realOf, writeTargetProblem } from "../config/write-target.ts";
import type { Report } from "./types.ts";

export { realOf };

export type ReportPath =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string };

function refusal(directory: string, path: string, resolved: string): string | undefined {
  const outside = "must name a file inside the config directory";
  const problem = writeTargetProblem(directory, resolved, outside);
  return problem === undefined ? undefined : `report.path "${path}" ${problem}`;
}

/**
 * Where `report.path` lands, under the one guard of a write target (`writeTargetProblem`): inside the config
 * directory with links followed, on a regular file or nothing, and not on `web-tops.yaml`, `web-tops.lock` or
 * `package.json` by any name (`gate` exits 2 at `/report/path`). A tracked file is refused by `gate`, which asks
 * git. `report` (G6) reads the same file.
 */
export function resolveReportPath(directory: string, path: string): ReportPath {
  const resolved = resolve(directory, path);
  const message = refusal(directory, path, resolved);
  return message === undefined ? { ok: true, path: resolved } : { ok: false, message };
}

/** Writes the report as JSON with a trailing newline, creating its directory (WEB_TOPS.md section 6.6). */
export function writeReport(path: string, report: Report): void {
  replaceFile(path, `${JSON.stringify(report, null, 2)}\n`);
}
