import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { realExec } from "../../gate/exec.ts";
import { cfg, tempProject } from "../../gate/testkit.ts";
import type { LayerContext } from "../../gate/types.ts";
import { judgeFocus } from "../focus/judge.ts";
import { isReport } from "../focus/report.ts";
import type { FocusFacts, FocusReport } from "../focus/types.ts";
import { driverRequest, writeRequest } from "./request.ts";
import type { Cell, SettleSettings } from "./types.ts";
/**
 * W-45 through same-origin frames (WEB_TOPS.md section 7): the walk enters a frame and measures the control inside
 * it, naming the frame and the control, and keeps a cross-origin frame unread and named. Each file carries the same
 * harness, so no module under `src/` is added for tests to import and the mutation layer never meets one.
 */
const KIT = resolve(import.meta.dirname, "../../..");
/** A browser run proves the rig; it kills no mutant a stand-in does and is too slow to repeat (R112). */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const scopeCoverage = process.env["WEBTOPS_SCOPE_COVERAGE"] !== undefined;
const settle: SettleSettings = { quietMs: 40, stableSamples: 2, sampleMs: 20, timeoutMs: 2500 };
const made: (() => void)[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const cleanup of made.splice(0)) cleanup();
});
afterAll(() => {
  for (const server of servers.splice(0)) server.close();
});
const page = (body: string, head = ""): string =>
  `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="margin:20px">${body}</body></html>`;
const script = (code: string): string => `<script>${code}</script>`;
const RING = "button:focus-visible { outline: 3px solid #000 }";
const NO_RING = "button { outline: none }";
/** An iframe holding `inner`, with the frame at a known size so its content is on screen. */
const frame = (id: string, inner: string, style = "width:300px;height:120px"): string =>
  `<iframe id="${id}" style="${style}" srcdoc="${inner.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe>`;
const innerPage = (style: string, body = '<button id="b">b</button>'): string =>
  `<style>${style}</style>${body}`;
interface Served {
  readonly origin: string;
  readonly otherOrigin: string;
  /** Served routes, by origin; a test fills them after the servers are listening on fixed ports. */
  readonly pages: Map<string, string>;
  readonly otherPages: Map<string, string>;
}
/** Two origins: the page's, and one a frame can be served from without being readable. */
async function serve(): Promise<Served> {
  const pages = new Map<string, string>();
  const otherPages = new Map<string, string>();
  const listen = async (served: Map<string, string>): Promise<string> => {
    const server = createServer((request, response) => {
      const found = served.get(request.url ?? "/") ?? "<!doctype html><title>still</title>";
      response.writeHead(200, { "content-type": "text/html" }).end(found);
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    return `http://127.0.0.1:${String(port)}`;
  };
  return { origin: await listen(pages), otherOrigin: await listen(otherPages), pages, otherPages };
}
function project(): string {
  const temp = tempProject();
  made.push(temp.cleanup);
  writeFileSync(join(temp.dir, "package.json"), JSON.stringify({ name: "probe", type: "module" }));
  mkdirSync(join(temp.dir, "node_modules", "@playwright"), { recursive: true });
  symlinkSync(
    join(KIT, "node_modules", "@playwright", "test"),
    join(temp.dir, "node_modules", "@playwright", "test"),
  );
  return temp.dir;
}
function contextFor(dir: string): LayerContext {
  return {
    cwd: dir,
    config: cfg({ class: "web-app" }),
    base: "origin/main",
    enforce: "hard",
    env: process.env,
    exec: () => Promise.reject(new Error("this test spawns the driver itself")),
    outDir: join(dir, ".web-tops", "out", "build-output"),
    artifacts: new Map(),
    onCleanup: (close) => {
      made.push(() => void close());
    },
  };
}
/** The rig's report for one run of one route, read strictly. */
async function walk(served: Served, route: string, html: string): Promise<FocusFacts | undefined> {
  served.pages.set(`/${route}`, html);
  const dir = project();
  const context = contextFor(dir);
  const report = join(context.outDir, "rendered", "report.json");
  const cells: readonly Cell[] = [
    { route: `/${route}`, width: 640, height: 480, reducedMotion: false },
  ];
  const request = writeRequest(
    context,
    driverRequest(context, served.origin, cells, settle, report),
  );
  const run = await realExec(process.execPath, [join(import.meta.dirname, "drive.mjs"), request], {
    cwd: dir,
    env: process.env,
    timeoutMs: 180_000,
  });
  expect(run.code, run.stderr).toBe(0);
  const parsed: unknown = JSON.parse(readFileSync(report, "utf8"));
  if (!isReport(parsed)) throw new Error("the report is not the rig's");
  return parsed.cells[0]?.focus;
}
const judged = (
  block: FocusFacts | undefined,
): { verdict: string; reason: string; findings: string } => {
  if (block === undefined) throw new Error("the rig wrote no focus block");
  const report: FocusReport = {
    version: 1,
    cells: [
      { route: "/", width: 640, status: 200, agreed: true, reducedMotion: false, focus: block },
    ],
  };
  const reading = judgeFocus(report);
  if (reading.verdict === "not-evaluated")
    return { verdict: reading.verdict, reason: reading.reason, findings: "" };
  if (reading.verdict === "refuse") {
    return {
      verdict: reading.verdict,
      reason: "",
      findings: reading.findings.map((one) => one.message).join("; "),
    };
  }
  return { verdict: reading.verdict, reason: "", findings: "" };
};
const selectors = (block: FocusFacts | undefined): readonly string[] =>
  (block?.elements ?? []).map((one) => one.selector);
describe.skipIf(insideStryker || scopeCoverage)("W-45 walks into same-origin frames", () => {
  it("measures a ringed control inside a frame, and passes", async () => {
    const served = await serve();
    const block = await walk(served, "ringed", page(frame("f", innerPage(RING))));
    expect(judged(block).verdict).toBe("pass");
    expect(selectors(block)).toEqual(["iframe#f >> button#b"]);
    expect(block?.returned).toBe(true);
  }, 240_000);
  it("refuses a ringless control inside a frame, naming the frame and the control", async () => {
    const served = await serve();
    const block = await walk(served, "ringless", page(frame("f", innerPage(NO_RING))));
    expect(judged(block).verdict).toBe("refuse");
    expect(judged(block).findings).toContain("iframe#f >> button#b");
  }, 240_000);
  it("walks a frame nested inside a frame, and passes its ringed control", async () => {
    const inner = frame("inner", innerPage(RING));
    const served = await serve();
    const block = await walk(served, "nested", page(frame("outer", innerPage(RING, inner))));
    expect(judged(block).verdict).toBe("pass");
    expect(selectors(block)).toEqual(["iframe#outer >> iframe#inner >> button#b"]);
  }, 240_000);
  it("refuses a ringless control inside a nested frame, naming both frames and the control", async () => {
    const inner = frame("inner", innerPage(NO_RING));
    const served = await serve();
    const block = await walk(
      served,
      "nested-ringless",
      page(frame("outer", innerPage(RING, inner))),
    );
    expect(judged(block).verdict).toBe("refuse");
    expect(judged(block).findings).toContain("iframe#outer >> iframe#inner >> button#b");
  }, 240_000);
  it("walks a closed shadow root inside a same-origin frame, and passes its ringed control", async () => {
    // Both features on one chain: the frame is followed, then the closed root inside it.
    const inner =
      "<style>input:focus-visible { outline: 3px solid #000 }</style>" +
      '<div id="h"></div>' +
      script(
        'const root = document.getElementById("h").attachShadow({ mode: "closed" }); root.innerHTML = \'<input id="f">\'; root.getElementById("f").focus();',
      );
    const served = await serve();
    const block = await walk(served, "frame-closed", page(frame("f", inner)));
    expect(judged(block).verdict).toBe("pass");
    expect(selectors(block)).toEqual(["iframe#f >> div#h >> input#f"]);
  }, 240_000);
  it("leaves a declarative closed root inside a frame unread, naming the frame and the host", async () => {
    // `attachShadow` never ran: the kept map cannot see this root, so the step fails closed as it does on the page.
    const inner =
      '<div id="host" tabindex="0"><template shadowrootmode="closed" shadowrootdelegatesfocus>' +
      '<input id="f"></template></div>';
    const served = await serve();
    const block = await walk(served, "frame-declarative", page(frame("f", inner)));
    const reading = judged(block);
    expect(reading.verdict).toBe("not-evaluated");
    expect(reading.reason).toContain("iframe#f >> div#host");
    expect(reading.reason).toContain("closed shadow root");
  }, 240_000);
  it("leaves a declarative closed root in a nested frame unread, naming both frames and the host", async () => {
    const declarative =
      '<div id="host" tabindex="0"><template shadowrootmode="closed" shadowrootdelegatesfocus>' +
      '<input id="f"></template></div>';
    const inner = frame("inner", declarative);
    const served = await serve();
    const block = await walk(served, "nested-declarative", page(frame("outer", inner)));
    const reading = judged(block);
    expect(reading.verdict).toBe("not-evaluated");
    expect(reading.reason).toContain("iframe#outer >> iframe#inner >> div#host");
  }, 240_000);
  it("leaves a cross-origin frame unread and names it", async () => {
    const served = await serve();
    served.otherPages.set("/cross", page('<button id="c">c</button>'));
    const html = page(
      `<iframe id="x" style="width:300px;height:120px" src="${served.otherOrigin}/cross"></iframe>`,
    );
    const block = await walk(served, "cross", html);
    expect(judged(block).verdict).toBe("not-evaluated");
    expect(judged(block).reason).toContain("iframe#x");
    expect(judged(block).reason).toContain("content inside frames is not walked");
  }, 240_000);
  it("ends on a trap inside a frame, naming the frame and the control, with the cap counted across it", async () => {
    const trapped = innerPage(
      "button:focus { outline: 3px solid #000 }",
      '<button id="first">first</button><button id="held">held</button>' +
        script(
          'const held = document.getElementById("held"); held.addEventListener("blur", () => held.focus());',
        ),
    );
    const served = await serve();
    const block = await walk(served, "trapped", page(frame("f", trapped)));
    const reading = judged(block);
    expect(reading.verdict).toBe("not-evaluated");
    expect(reading.reason).toContain("focus stayed on");
    expect(block?.trapAt).toBe("iframe#f >> button#held");
  }, 240_000);
});
