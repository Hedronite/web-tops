import { describe, expect, it } from "vitest";
import { REPORT_VERSION, validateReport } from "../../config/report.ts";
import { buildLayer, buildReport } from "../../config/test-support-report.ts";
import { pairGroups, renderedGroups } from "./groups.ts";
import { renderHtml } from "./page.ts";
import type { Finding, Report, ReportPair } from "../types.ts";

const pair = (patch: Partial<ReportPair> = {}): ReportPair => ({
  theme: "rose-pine",
  route: "/",
  selector: "main > p",
  kind: "text",
  foreground: "#111111",
  background: "#ffffff",
  large: false,
  token: "accent",
  ...patch,
});
const finding = (rule: string, message: string): Finding => ({
  tool: "webtops",
  rule,
  law: null,
  verdict: "refuse",
  message,
  file: null,
  line: null,
  fingerprint: "fp1:0000000000000001",
});
const withFindings = (id: string, findings: readonly Finding[]): Report =>
  buildReport({}, { extra: [{ ...buildLayer(id, 6, "refuse"), findings }] });
const traced = (
  pairs: readonly ReportPair[],
  mode: "sentinel" | "render" = "sentinel",
): Report => ({
  ...buildReport({}),
  contrast: { mode, pairs, unattributed: [] },
});
/** The spec's example in numbers: 30 pairs of one cause in a theme, 4 of them failing, and 20 clean in another. */
const example = traced([
  ...Array.from({ length: 26 }, () => pair({ token: "accent" })),
  ...Array.from({ length: 4 }, () => pair({ token: "accent", foreground: "#eeeeee" })),
  ...Array.from({ length: 20 }, () => pair({ theme: "nord", token: "accent" })),
]);
const rendered = withFindings("focus", [
  finding(
    "focus",
    "/checkout at 1280 CSS px: div#host >> button:nth-of-type(1) shows no visible focus indicator",
  ),
]);
const reflowed: Report = {
  ...buildReport(
    {},
    {
      extra: [
        {
          ...buildLayer("focus", 6, "refuse"),
          findings: [
            finding(
              "focus",
              "/checkout at 1280 CSS px: div#host >> button:nth-of-type(1) shows no visible focus indicator",
            ),
          ],
        },
        {
          ...buildLayer("reflow", 6, "refuse"),
          findings: [
            finding("no-horizontal-scroll", "/docs at 320 CSS px: main scrolls 40 px sideways"),
          ],
        },
      ],
    },
  ),
};
const roundTrip = (value: Report): Report => {
  const checked = validateReport(JSON.parse(JSON.stringify(value)));
  if (!checked.ok)
    throw new Error(`the report does not validate: ${String(checked.problems.length)}`);
  return checked.value;
};

/** A report with everything the page can show: a commit, tools, a skip, both rendered laws, pairs and a miss. */
const full: Report = {
  ...buildReport(
    { tests: "skip" },
    {
      extra: [
        {
          ...buildLayer("focus", 6, "refuse"),
          findings: [
            finding(
              "focus",
              "/checkout at 1280 CSS px: div#host >> button:nth-of-type(1) shows no visible focus indicator",
            ),
          ],
        },
        {
          ...buildLayer("reflow", 6, "refuse"),
          findings: [
            finding("no-horizontal-scroll", "/docs at 320 CSS px: main scrolls 40 px sideways"),
          ],
        },
      ],
    },
  ),
  run: {
    sha: "a".repeat(40),
    bun: "1.2.3",
    node: "22.0.0",
    tools: { webtops: "0.5.0", vitest: "5.1.0" },
    seed: 7,
  },
  contrast: {
    mode: "sentinel",
    pairs: [
      pair({}),
      pair({ foreground: "#eeeeee" }),
      pair({ theme: "nord" }),
      pair({ theme: "nord", token: "muted", selector: "footer" }),
    ],
    unattributed: [
      {
        theme: "rose-pine",
        route: "/hero",
        selector: "main > .grad",
        reason: "a gradient paints it",
      },
    ],
  },
};
/** A report with nothing measured: the page says so, and prints nothing invented. */
const bare: Report = {
  ...buildReport({}),
  layers: [],
  run: { sha: null, bun: null, node: null, tools: {}, seed: null },
};

const FULL_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>web-tops report</title>
<style>
:root { color-scheme: light dark; }
body { font: 16px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 64rem; padding: 0 1rem; }
h1 { font-size: 1.5rem; margin: 0 0 0.25rem; }
h2 { font-size: 1.2rem; margin: 2rem 0 0.5rem; border-top: 1px solid currentColor; padding-top: 0.75rem; }
h3 { font-size: 1rem; margin: 1.25rem 0 0.25rem; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 0.2rem 0.5rem; border-bottom: 1px solid #8884; vertical-align: top; }
th { font-weight: 600; }
td.count { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
code { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.verdict-refuse, .verdict-not-evaluated { font-weight: 600; }
.muted { opacity: 0.75; }
.empty { opacity: 0.75; font-style: italic; }
</style>
</head>
<body>
<h1>web-tops report</h1>
<p class="muted">fixture (ts-library, hard) - report ${REPORT_VERSION} - commit aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa - webtops 0.5.0 - vitest 5.1.0</p>
<h2>Layers</h2>
<table><thead><tr><th>Layer</th><th>Gate</th><th>Verdict</th><th>Findings</th><th>Reason</th></tr></thead>
<tbody><tr><td><code>hygiene</code></td><td>1</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>tests</code></td><td>2</td><td class="verdict-skip">skip</td><td class="count">0</td><td class="muted">skip in the test</td></tr><tr><td><code>coverage</code></td><td>3</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>crap</code></td><td>4</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>mutation</code></td><td>5</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>build-output</code></td><td>6</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>laws</code></td><td>laws</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>focus</code></td><td>6</td><td class="verdict-refuse">refuse</td><td class="count">1</td><td class="muted"></td></tr><tr><td><code>reflow</code></td><td>6</td><td class="verdict-refuse">refuse</td><td class="count">1</td><td class="muted"></td></tr></tbody></table>
<h2>W-42: token pairs <span class="muted">(sentinel trace)</span></h2>
<h3>nord <span class="muted">(0 failing of 2 pairs)</span></h3>
<table><thead><tr><th>Cause</th><th>Failing</th><th>Pairs</th><th>Reading</th></tr></thead>
<tbody><tr><td><code>accent on #ffffff</code></td><td class="count">0</td><td class="count">1</td><td>accent on #ffffff holds in 1 of 1</td></tr><tr><td><code>muted on #ffffff</code></td><td class="count">0</td><td class="count">1</td><td>muted on #ffffff holds in 1 of 1</td></tr></tbody></table>
<h3>rose-pine <span class="muted">(1 failing of 2 pairs)</span></h3>
<table><thead><tr><th>Cause</th><th>Failing</th><th>Pairs</th><th>Reading</th></tr></thead>
<tbody><tr><td><code>accent on #ffffff</code></td><td class="count">1</td><td class="count">2</td><td>accent on #ffffff fails in 1 of 2</td></tr></tbody></table>
<h3>Unattributed</h3>
<table><thead><tr><th>Theme</th><th>Route</th><th>Selector</th><th>Reason</th></tr></thead><tbody>
<tr><td>rose-pine</td><td><code>/hero</code></td><td><code>main &gt; .grad</code></td><td>a gradient paints it</td></tr>
</tbody></table>
<h2>Rendered findings: W-43, W-45, W-46</h2>
<h3><code>/checkout</code> at 1280 CSS px</h3>
<table><thead><tr><th>Law</th><th>Rule</th><th>Verdict</th><th>Finding</th></tr></thead>
<tbody><tr><td><code>W-45</code></td><td><code>focus</code></td><td class="verdict-refuse">refuse</td><td>/checkout at 1280 CSS px: div#host &gt;&gt; button:nth-of-type(1) shows no visible focus indicator</td></tr></tbody></table>
<h3><code>/docs</code> at 320 CSS px</h3>
<table><thead><tr><th>Law</th><th>Rule</th><th>Verdict</th><th>Finding</th></tr></thead>
<tbody><tr><td><code>W-46</code></td><td><code>no-horizontal-scroll</code></td><td class="verdict-refuse">refuse</td><td>/docs at 320 CSS px: main scrolls 40 px sideways</td></tr></tbody></table>
</body>
</html>
`;
const EXAMPLE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>web-tops report</title>
<style>
:root { color-scheme: light dark; }
body { font: 16px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 64rem; padding: 0 1rem; }
h1 { font-size: 1.5rem; margin: 0 0 0.25rem; }
h2 { font-size: 1.2rem; margin: 2rem 0 0.5rem; border-top: 1px solid currentColor; padding-top: 0.75rem; }
h3 { font-size: 1rem; margin: 1.25rem 0 0.25rem; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 0.2rem 0.5rem; border-bottom: 1px solid #8884; vertical-align: top; }
th { font-weight: 600; }
td.count { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
code { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.verdict-refuse, .verdict-not-evaluated { font-weight: 600; }
.muted { opacity: 0.75; }
.empty { opacity: 0.75; font-style: italic; }
</style>
</head>
<body>
<h1>web-tops report</h1>
<p class="muted">fixture (ts-library, hard) - report ${REPORT_VERSION} - no commit</p>
<h2>Layers</h2>
<table><thead><tr><th>Layer</th><th>Gate</th><th>Verdict</th><th>Findings</th><th>Reason</th></tr></thead>
<tbody><tr><td><code>hygiene</code></td><td>1</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>tests</code></td><td>2</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>coverage</code></td><td>3</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>crap</code></td><td>4</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>mutation</code></td><td>5</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>build-output</code></td><td>6</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>laws</code></td><td>laws</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr></tbody></table>
<h2>W-42: token pairs <span class="muted">(sentinel trace)</span></h2>
<h3>nord <span class="muted">(0 failing of 20 pairs)</span></h3>
<table><thead><tr><th>Cause</th><th>Failing</th><th>Pairs</th><th>Reading</th></tr></thead>
<tbody><tr><td><code>accent on #ffffff</code></td><td class="count">0</td><td class="count">20</td><td>accent on #ffffff holds in 20 of 20</td></tr></tbody></table>
<h3>rose-pine <span class="muted">(4 failing of 30 pairs)</span></h3>
<table><thead><tr><th>Cause</th><th>Failing</th><th>Pairs</th><th>Reading</th></tr></thead>
<tbody><tr><td><code>accent on #ffffff</code></td><td class="count">4</td><td class="count">30</td><td>accent on #ffffff fails in 4 of 30</td></tr></tbody></table>
<h2>Rendered findings: W-43, W-45, W-46</h2>
<p class="empty">no rendered finding in this report</p>
</body>
</html>
`;
const BUSY_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>web-tops report</title>
<style>
:root { color-scheme: light dark; }
body { font: 16px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 64rem; padding: 0 1rem; }
h1 { font-size: 1.5rem; margin: 0 0 0.25rem; }
h2 { font-size: 1.2rem; margin: 2rem 0 0.5rem; border-top: 1px solid currentColor; padding-top: 0.75rem; }
h3 { font-size: 1rem; margin: 1.25rem 0 0.25rem; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 0.2rem 0.5rem; border-bottom: 1px solid #8884; vertical-align: top; }
th { font-weight: 600; }
td.count { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
code { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.verdict-refuse, .verdict-not-evaluated { font-weight: 600; }
.muted { opacity: 0.75; }
.empty { opacity: 0.75; font-style: italic; }
</style>
</head>
<body>
<h1>web-tops report</h1>
<p class="muted">fixture (ts-library, hard) - report ${REPORT_VERSION} - no commit</p>
<h2>Layers</h2>
<table><thead><tr><th>Layer</th><th>Gate</th><th>Verdict</th><th>Findings</th><th>Reason</th></tr></thead>
<tbody><tr><td><code>hygiene</code></td><td>1</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>tests</code></td><td>2</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>coverage</code></td><td>3</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>crap</code></td><td>4</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>mutation</code></td><td>5</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>build-output</code></td><td>6</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>laws</code></td><td>laws</td><td class="verdict-pass">pass</td><td class="count">0</td><td class="muted"></td></tr><tr><td><code>focus</code></td><td>6</td><td class="verdict-refuse">refuse</td><td class="count">2</td><td class="muted"></td></tr></tbody></table>
<h2>W-42: token pairs</h2>
<p class="empty">no pair trace in this report</p>
<h2>Rendered findings: W-43, W-45, W-46</h2>
<h3><code>/docs</code> at 640 CSS px</h3>
<table><thead><tr><th>Law</th><th>Rule</th><th>Verdict</th><th>Finding</th></tr></thead>
<tbody><tr><td><code>W-45</code></td><td><code>focus</code></td><td class="verdict-refuse">refuse</td><td>/docs at 640 CSS px: a#one shows no visible focus indicator</td></tr><tr><td><code>W-45</code></td><td><code>focus</code></td><td class="verdict-refuse">refuse</td><td>/docs at 640 CSS px: a#two shows no visible focus indicator</td></tr></tbody></table>
</body>
</html>
`;
const BARE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>web-tops report</title>
<style>
:root { color-scheme: light dark; }
body { font: 16px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 64rem; padding: 0 1rem; }
h1 { font-size: 1.5rem; margin: 0 0 0.25rem; }
h2 { font-size: 1.2rem; margin: 2rem 0 0.5rem; border-top: 1px solid currentColor; padding-top: 0.75rem; }
h3 { font-size: 1rem; margin: 1.25rem 0 0.25rem; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 0.2rem 0.5rem; border-bottom: 1px solid #8884; vertical-align: top; }
th { font-weight: 600; }
td.count { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
code { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.verdict-refuse, .verdict-not-evaluated { font-weight: 600; }
.muted { opacity: 0.75; }
.empty { opacity: 0.75; font-style: italic; }
</style>
</head>
<body>
<h1>web-tops report</h1>
<p class="muted">fixture (ts-library, hard) - report ${REPORT_VERSION} - no commit</p>
<h2>Layers</h2>
<table><thead><tr><th>Layer</th><th>Gate</th><th>Verdict</th><th>Findings</th><th>Reason</th></tr></thead>
<tbody></tbody></table>
<h2>W-42: token pairs</h2>
<p class="empty">no pair trace in this report</p>
<h2>Rendered findings: W-43, W-45, W-46</h2>
<p class="empty">no rendered finding in this report</p>
</body>
</html>
`;

/** Two findings at one route and width: the place lists both, one row each. */
const busy: Report = buildReport(
  {},
  {
    extra: [
      {
        ...buildLayer("focus", 6, "refuse"),
        findings: [
          finding("focus", "/docs at 640 CSS px: a#one shows no visible focus indicator"),
          finding("focus", "/docs at 640 CSS px: a#two shows no visible focus indicator"),
        ],
      },
    ],
  },
);

describe("M5 G8: the html report", () => {
  it("prints the whole page for a report with every section filled", () => {
    expect(renderHtml(full)).toBe(FULL_PAGE);
  });
  it("prints the page for the spec's example, counts and all", () => {
    expect(renderHtml(example)).toBe(EXAMPLE_PAGE);
  });
  it("prints two findings of one place as two rows", () => {
    expect(renderHtml(busy)).toBe(BUSY_PAGE);
  });
  it("prints the page for a report with nothing measured, saying so instead of inventing it", () => {
    expect(renderHtml(bare)).toBe(BARE_PAGE);
  });
  it("counts the JSON's pairs by theme and cause, failing first", () => {
    const contrast = traced([]).contrast;
    expect(contrast).toBeDefined();
    const groups = pairGroups(
      roundTrip(example).contrast ?? { mode: "render", pairs: [], unattributed: [] },
    );
    expect(groups.map((group) => group.theme)).toEqual(["nord", "rose-pine"]);
    expect(groups[0]?.causes).toEqual([{ label: "accent on #ffffff", failing: 0, total: 20 }]);
    expect(groups[1]?.causes).toEqual([{ label: "accent on #ffffff", failing: 4, total: 30 }]);
  });
  it("prints the counts the JSON's own pairs give, with the trace mode", () => {
    const html = renderHtml(example);
    expect(example.contrast?.pairs.length).toBe(50);
    expect(html).toContain("accent on #ffffff fails in 4 of 30");
    expect(html).toContain("(4 failing of 30 pairs)");
    expect(html).toContain("(0 failing of 20 pairs)");
    expect(html).toContain("(sentinel trace)");
  });
  it("groups rendered findings by route and width, and names their law", () => {
    const groups = renderedGroups(reflowed);
    expect(groups.map((group) => [group.route, group.width])).toEqual([
      ["/checkout", 1280],
      ["/docs", 320],
    ]);
    const html = renderHtml(reflowed);
    expect(html).toContain("<code>W-45</code>");
    expect(html).toContain("<code>W-46</code>");
    expect(html).toContain("/checkout</code> at 1280 CSS px");
  });
  it("says the trace measured no pair when it ran and found none, and names no theme it did not see", () => {
    const empty = traced([]);
    const html = renderHtml(empty);
    expect(html).toContain("the trace measured no pair");
    expect(html).not.toContain("failing of");
  });
  it("prints no unattributed table when every colour was attributed", () => {
    const clean = renderHtml(example);
    expect(clean).not.toContain("Unattributed");
    expect(renderHtml(full)).toContain("Unattributed");
  });
  it("leaves out a finding that belongs to no rendered law, however it is worded", () => {
    const noisy: Report = withFindings("tests", [
      finding("vitest-failed", "/docs at 320 CSS px: a test of the page failed"),
    ]);
    expect(renderedGroups(noisy)).toEqual([]);
    expect(renderHtml(noisy)).not.toContain("/docs at 320 CSS px");
  });
  it("orders the places of one route by width, narrow first", () => {
    const widths: Report = withFindings("focus", [
      finding("focus", "/docs at 1280 CSS px: wide"),
      finding("focus", "/docs at 320 CSS px: narrow"),
    ]);
    expect(renderedGroups(widths).map((group) => group.width)).toEqual([320, 1280]);
  });
  it("counts the same pairs and findings the JSON report serializes", () => {
    const asJson = roundTrip(example);
    const totals = pairGroups(
      asJson.contrast ?? { mode: "render", pairs: [], unattributed: [] },
    ).flatMap((group) => group.causes.map((cause) => cause.total));
    expect(totals.reduce((sum, one) => sum + one, 0)).toBe(asJson.contrast?.pairs.length ?? 0);
    const renderedJson = roundTrip(reflowed);
    const findings = renderedJson.layers.flatMap((entry) => entry.findings);
    const counted = renderedGroups(renderedJson).reduce(
      (sum, group) => sum + group.findings.length,
      0,
    );
    expect(counted).toBe(
      findings.filter((one) => one.rule === "focus" || one.rule === "no-horizontal-scroll").length,
    );
  });
  it("escapes a selector that holds a script tag, so the page carries text and no element", () => {
    const hostile: Report = {
      ...withFindings("focus", [
        finding(
          "focus",
          '/x at 640 CSS px: <script>alert("x")</script> shows no visible focus indicator',
        ),
      ]),
      contrast: {
        mode: "sentinel",
        pairs: [pair({ token: "<img src=x onerror=alert(1)>" })],
        unattributed: [],
      },
    };
    const html = renderHtml(hostile);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
  it("fetches nothing: no link, script, image, import or absolute url in the page", () => {
    const html = renderHtml(rendered);
    expect(html).not.toMatch(/<script/iu);
    expect(html).not.toMatch(/<link/iu);
    expect(html).not.toMatch(/<img/iu);
    expect(html).not.toMatch(/@import/iu);
    expect(html).not.toMatch(/url\(/iu);
    expect(html).not.toMatch(/https?:\/\//iu);
  });
});
