import { isReport as isContrastReport } from "../layers/contrast/report.ts";
import { parseJson, readOutput } from "../layers/hygiene/tooling.ts";
import { field, readConfigDoc } from "../lock/config.ts";
import type { ConfigRead } from "../lock/config.ts";
import { resolve } from "node:path";
import type { ReportFormat } from "../report/render.ts";
import { loadReport, renderReport } from "../report/render.ts";
import { renderSarif, type ScopedFinding } from "../report/sarif/index.ts";
import { renderSummary } from "../report/summary/index.ts";
import { resolveReportPath } from "../report/write.ts";
import type { Report } from "../report/types.ts";
import type { Io } from "./io.ts";

const USAGE = "usage: webtops report [--format text|json|html|sarif|summary]\n";
const DEFAULT_PATH = ".web-tops/report.json";

const FORMATS: ReadonlyMap<string, ReportFormat> = new Map([
  ["text", "text"],
  ["json", "json"],
  ["html", "html"],
  ["sarif", "sarif"],
  ["summary", "summary"],
]);
/** The one-argument spelling: `--format=json`, and nothing else. */
const NAMED = /^--format=(?<value>.*)$/u;
/** The value of a two-argument form: `--format json`, and nothing else. */
const spelledValue = (
  first: string,
  second: string | undefined,
  count: number,
): string | undefined => (count === 2 && first === "--format" ? second : undefined);
/** The one-argument spelling, when the word starts with `--format=`. */
const inlineValue = (first: string): string | undefined => NAMED.exec(first)?.groups?.value;
/** The format word given on the command line: "text" when none was given at all. */
function formatValue(argv: readonly string[]): string | undefined {
  const [first, second] = argv;
  if (first === undefined) return "text";
  return argv.length === 1 ? inlineValue(first) : spelledValue(first, second, argv.length);
}
function parseFormat(argv: readonly string[]): ReportFormat | undefined {
  const value = formatValue(argv);
  return value === undefined ? undefined : FORMATS.get(value);
}
type Located =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string };

/** What `report.path` says: the default when there is no config or no key, else the text, undefined when it is not text. */
function namedPath(config: ConfigRead): string | undefined {
  if (config.state !== "ok") return DEFAULT_PATH;
  const named = field(config.doc, "report", "path");
  if (named === undefined) return DEFAULT_PATH;
  return typeof named === "string" ? named : undefined;
}

/** The report file: `report.path` from web-tops.yaml, resolved the way `gate` resolves it, inside the config directory. */
function locate(cwd: string): Located {
  const config = readConfigDoc(cwd);
  if (config.state === "invalid") {
    return { ok: false, error: `web-tops.yaml is not valid YAML: ${config.error}` };
  }
  const named = namedPath(config);
  if (named === undefined) return { ok: false, error: "web-tops.yaml /report/path: must be text" };
  const resolved = resolveReportPath(cwd, named);
  return resolved.ok
    ? resolved
    : { ok: false, error: `web-tops.yaml /report/path: ${resolved.message}` };
}

/** The render-report path the stored report itself names: the artifact the rendered layer recorded. */
function tracePathOf(report: Report, cwd: string): string | undefined {
  for (const layer of report.layers) {
    const named = layer.artifacts?.find((path) => path.endsWith("rendered/report.json"));
    if (named !== undefined) {
      return resolve(cwd, named);
    }
  }
  return undefined;
}
/** The render report the stored report names, read and checked; undefined when there is none to read. */
function traceAt(report: Report, cwd: string) {
  const path = tracePathOf(report, cwd);
  const parsed = path === undefined ? undefined : parseJson(readOutput(path));
  return isContrastReport(parsed) ? parsed : undefined;
}
/** The pairs the trace measured, every cell that carried a block. */
function pairsOf(parsed: NonNullable<ReturnType<typeof traceAt>>) {
  const measured = parsed.cells.filter((cell) => cell.contrast !== undefined);
  const first = measured[0];
  return first === undefined
    ? undefined
    : {
        mode: first.contrast?.mode ?? "render",
        pairs: measured.flatMap((cell) => cell.contrast?.pairs ?? []),
        unattributed: measured.flatMap((cell) => cell.contrast?.unattributed ?? []),
      };
}
/** The pair trace the report's own artifact holds, read where the numbers already are: the same data both formats show. */
function withContrast(report: Report, cwd: string): Report {
  const parsed = traceAt(report, cwd);
  const contrast = parsed === undefined ? undefined : pairsOf(parsed);
  return contrast === undefined ? report : { ...report, contrast };
}
function readMemberFindings(
  cwd: string,
  memberRoot: string,
  reportPath: string,
): readonly ScopedFinding[] {
  const resolved = resolveReportPath(cwd, reportPath);
  if (!resolved.ok) return [];
  const loaded = loadReport(resolved.path);
  if (!loaded.ok) return [];
  return loaded.report.layers.flatMap((layer) =>
    layer.findings.map((finding) => ({ finding, memberRoot })),
  );
}
function hydratedFindings(report: Report, cwd: string): readonly ScopedFinding[] | undefined {
  const members = report.members;
  if (members === undefined) return undefined;
  if (report.layers.some((layer) => layer.findings.length > 0)) return undefined;
  return members.flatMap((member) => readMemberFindings(cwd, member.root, member.report_path));
}
function renderOutput(report: Report, format: ReportFormat, cwd: string): string {
  const enriched = withContrast(report, cwd);
  if (format === "sarif") return renderSarif(enriched, hydratedFindings(enriched, cwd));
  if (format === "summary") return renderSummary(enriched, hydratedFindings(enriched, cwd));
  return renderReport(enriched, format);
}
function reportCommand(argv: readonly string[], io: Io): number {
  const format = parseFormat(argv);
  if (format === undefined) {
    io.err(`webtops report: bad arguments\n${USAGE}`);
    return 2;
  }
  const located = locate(io.cwd);
  if (!located.ok) {
    io.err(`webtops report: ${located.error}\n`);
    return 2;
  }
  const loaded = loadReport(located.path);
  if (!loaded.ok) {
    io.err(`webtops report: ${loaded.error}\n`);
    return 2;
  }
  io.out(renderOutput(loaded.report, format, io.cwd));
  return 0;
}

/** `webtops report [--format text|json|html|sarif|summary]`: renders the last report. It is a viewer: it exits 0 whatever the stored verdict. */
export function runReportCli(argv: readonly string[], io: Io): Promise<number> {
  return Promise.resolve(reportCommand(argv, io));
}
