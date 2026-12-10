import { escapeHtml } from "./escape.ts";
import { pairGroups, renderedGroups } from "./groups.ts";
import type { RenderedGroup, ThemeGroup } from "./groups.ts";
import type { ContrastBlock, Report, ReportLayer } from "../types.ts";

/** The page's one stylesheet, inline: a viewer's file, so the page fetches nothing - no CSS, script, font or image. */
const STYLE = [
  ":root { color-scheme: light dark; }",
  "body { font: 16px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 64rem; padding: 0 1rem; }",
  "h1 { font-size: 1.5rem; margin: 0 0 0.25rem; }",
  "h2 { font-size: 1.2rem; margin: 2rem 0 0.5rem; border-top: 1px solid currentColor; padding-top: 0.75rem; }",
  "h3 { font-size: 1rem; margin: 1.25rem 0 0.25rem; }",
  "table { border-collapse: collapse; width: 100%; }",
  "th, td { text-align: left; padding: 0.2rem 0.5rem; border-bottom: 1px solid #8884; vertical-align: top; }",
  "th { font-weight: 600; }",
  "td.count { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }",
  "code { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }",
  ".verdict-refuse, .verdict-not-evaluated { font-weight: 600; }",
  ".muted { opacity: 0.75; }",
  ".empty { opacity: 0.75; font-style: italic; }",
].join("\n");
const CSS = `<style>\n${STYLE}\n</style>`;
const summaryLine = (report: Report): string => {
  const tools = Object.entries(report.run.tools).map(
    ([name, version]) => `${escapeHtml(name)} ${escapeHtml(version)}`,
  );
  const parts = [
    `${escapeHtml(report.subject.package)} (${escapeHtml(report.class)}, ${escapeHtml(report.enforce)})`,
    `report ${escapeHtml(report.report_version)}`,
    report.run.sha === null ? "no commit" : `commit ${escapeHtml(report.run.sha)}`,
    ...tools,
  ];
  return parts.join(" - ");
};
const layerRows = (layers: readonly ReportLayer[]): readonly string[] =>
  layers.map(
    (layer) =>
      `<tr><td><code>${escapeHtml(layer.id)}</code></td><td>${escapeHtml(String(layer.gate))}</td>` +
      `<td class="verdict-${escapeHtml(layer.verdict)}">${escapeHtml(layer.verdict)}</td>` +
      `<td class="count">${escapeHtml(String(layer.findings.length))}</td>` +
      `<td class="muted">${escapeHtml(layer.reason ?? "")}</td></tr>`,
  );
const layerSection = (report: Report): string =>
  [
    "<h2>Layers</h2>",
    "<table><thead><tr><th>Layer</th><th>Gate</th><th>Verdict</th><th>Findings</th><th>Reason</th></tr></thead>",
    `<tbody>${layerRows(report.layers).join("")}</tbody></table>`,
  ].join("\n");
const causeRows = (group: ThemeGroup): readonly string[] =>
  group.causes.map(
    (cause) =>
      `<tr><td><code>${escapeHtml(cause.label)}</code></td>` +
      `<td class="count">${escapeHtml(String(cause.failing))}</td>` +
      `<td class="count">${escapeHtml(String(cause.total))}</td>` +
      `<td>${escapeHtml(
        cause.failing === 0
          ? `${cause.label} holds in ${String(cause.total)} of ${String(cause.total)}`
          : `${cause.label} fails in ${String(cause.failing)} of ${String(cause.total)}`,
      )}</td></tr>`,
  );
const themeBlock = (group: ThemeGroup): readonly string[] => {
  const total = group.causes.reduce((sum, cause) => sum + cause.total, 0);
  const failing = group.causes.reduce((sum, cause) => sum + cause.failing, 0);
  return [
    `<h3>${escapeHtml(group.theme)} <span class="muted">(${escapeHtml(String(failing))} failing of ${escapeHtml(String(total))} pairs)</span></h3>`,
    "<table><thead><tr><th>Cause</th><th>Failing</th><th>Pairs</th><th>Reading</th></tr></thead>",
    `<tbody>${causeRows(group).join("")}</tbody></table>`,
  ];
};
/** The colours no trace could attribute, named where a person can look; nothing when every colour was attributed. */
function missBlock(contrast: ContrastBlock): string {
  if (contrast.unattributed.length === 0) return "";
  const rows = contrast.unattributed.map(
    (miss) =>
      `<tr><td>${escapeHtml(miss.theme)}</td><td><code>${escapeHtml(miss.route)}</code></td>` +
      `<td><code>${escapeHtml(miss.selector)}</code></td><td>${escapeHtml(miss.reason)}</td></tr>`,
  );
  const head =
    "<table><thead><tr><th>Theme</th><th>Route</th><th>Selector</th><th>Reason</th></tr></thead><tbody>";
  return ["<h3>Unattributed</h3>", head, ...rows, "</tbody></table>"].join("\n");
}
/** W-42's pairs by theme, each theme's causes grouped and counted; the mode the trace ran in is named with them. */
function contrastSection(report: Report): string {
  const contrast = report.contrast;
  if (contrast === undefined) {
    return '<h2>W-42: token pairs</h2>\n<p class="empty">no pair trace in this report</p>';
  }
  const heading = `<h2>W-42: token pairs <span class="muted">(${escapeHtml(contrast.mode)} trace)</span></h2>`;
  const groups = pairGroups(contrast);
  const body =
    groups.length === 0
      ? '<p class="empty">the trace measured no pair</p>'
      : groups.flatMap(themeBlock).join("\n");
  const missed = missBlock(contrast);
  return missed === "" ? `${heading}\n${body}` : `${heading}\n${body}\n${missed}`;
}
const findingRows = (group: RenderedGroup): readonly string[] =>
  group.findings.map(
    (finding) =>
      `<tr><td><code>${escapeHtml(finding.law)}</code></td><td><code>${escapeHtml(finding.rule)}</code></td>` +
      `<td class="verdict-${escapeHtml(finding.verdict)}">${escapeHtml(finding.verdict)}</td>` +
      `<td>${escapeHtml(finding.message)}</td></tr>`,
  );
const placeBlock = (group: RenderedGroup): readonly string[] => [
  `<h3><code>${escapeHtml(group.route)}</code> at ${escapeHtml(String(group.width))} CSS px</h3>`,
  "<table><thead><tr><th>Law</th><th>Rule</th><th>Verdict</th><th>Finding</th></tr></thead>",
  `<tbody>${findingRows(group).join("")}</tbody></table>`,
];
/** W-43, W-45 and W-46 as the rig found them, under the route and width each finding names. */
function renderedSection(report: Report): string {
  const groups = renderedGroups(report);
  return [
    "<h2>Rendered findings: W-43, W-45, W-46</h2>",
    groups.length === 0
      ? '<p class="empty">no rendered finding in this report</p>'
      : groups.flatMap(placeBlock).join("\n"),
  ].join("\n");
}
/**
 * The report as one self-contained page (WEB_TOPS.md section 6.6): every string a project supplied is escaped, and the
 * only stylesheet is the one written here, so opening the file fetches nothing.
 */
export function renderHtml(report: Report): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>web-tops report</title>",
    CSS,
    "</head>",
    "<body>",
    "<h1>web-tops report</h1>",
    `<p class="muted">${summaryLine(report)}</p>`,
    layerSection(report),
    contrastSection(report),
    renderedSection(report),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
