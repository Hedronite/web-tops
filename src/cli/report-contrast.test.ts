import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
import { buildReport } from "../config/test-support-report.ts";
import { tempDir } from "../init/test-support.ts";
import { runReportCli } from "./report.ts";
const pair = {
  theme: "rose-pine",
  route: "/",
  selector: "main > p",
  kind: "text" as const,
  foreground: "#111111",
  background: "#ffffff",
  large: false,
  token: "accent",
};
/** A project whose stored report names the render artifact on build-output, as runner.ts records it. */
function project(): { readonly dir: string; readonly reportPath: string } {
  const dir = tempDir();
  const artifact = join(dir, ".web-tops", "out", "rendered", "report.json");
  mkdirSync(join(dir, ".web-tops", "out", "rendered"), { recursive: true });
  writeFileSync(
    artifact,
    JSON.stringify({
      version: 1,
      cells: [
        {
          route: "/",
          width: 1280,
          status: 200,
          agreed: true,
          contrast: { mode: "sentinel", pairs: [pair], unattributed: [] },
        },
      ],
    }),
  );
  const reportPath = join(dir, ".web-tops", "report.json");
  const report = {
    ...buildReport({ "build-output": "pass" }),
    layers: layersWithBuildOutputArtifacts(buildReport({ "build-output": "pass" }), [
      ".web-tops/out/rendered/report.json",
    ]),
  };
  writeFileSync(reportPath, JSON.stringify(report));
  return { dir, reportPath };
}

type GateLayer = ReturnType<typeof buildReport>["layers"][number];
function layersWithBuildOutputArtifacts(
  report: ReturnType<typeof buildReport>,
  artifacts: readonly string[],
): GateLayer[] {
  return report.layers.map((layer) =>
    layer.id === "build-output" ? { ...layer, artifacts: [...artifacts] } : layer,
  );
}

const cli = async (argv: readonly string[], cwd: string): Promise<{ out: string; err: string }> => {
  let out = "";
  let err = "";
  await runReportCli([...argv], {
    cwd,
    env: {},
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
  });
  return { out, err };
};
/** The stored report with build-output artifacts set to the given list. */
function reportWith(artifacts: readonly string[], dir: string): unknown {
  const base = buildReport({ "build-output": "pass" });
  const report = { ...base, layers: layersWithBuildOutputArtifacts(base, artifacts) };
  writeFileSync(join(dir, ".web-tops", "report.json"), JSON.stringify(report));
  return report;
}
/** The contrast block a report JSON carries, if any. */
const contrastIn = (out: string): unknown => {
  const parsed: unknown = JSON.parse(out);
  return isRecord(parsed) ? parsed["contrast"] : undefined;
};
describe("M5 G8: the report reads its own artifact", () => {
  it("carries the pair trace into the JSON, so both formats count one set", async () => {
    const { dir } = project();
    const { out } = await cli(["--format", "json"], dir);
    const parsed: unknown = JSON.parse(out);
    const contrast = isRecord(parsed) ? parsed["contrast"] : undefined;
    expect(isRecord(contrast) ? contrast["mode"] : undefined).toBe("sentinel");
    expect(Array.isArray(isRecord(contrast) ? contrast["pairs"] : undefined)).toBe(true);
  });
  it("carries no trace when build-output has no artifacts and another layer has none", async () => {
    const { dir, reportPath } = project();
    const base = buildReport({ "build-output": "pass" });
    const report = { ...base, layers: layersWithBuildOutputArtifacts(base, []) };
    writeFileSync(reportPath, JSON.stringify(report));
    expect(contrastIn((await cli(["--format", "json"], dir)).out)).toBeUndefined();
  });
  it("carries no trace when the report names another artifact that exists", async () => {
    const { dir, reportPath } = project();
    const other = join(dir, ".web-tops", "other.json");
    writeFileSync(
      other,
      JSON.stringify({
        version: 1,
        cells: [
          {
            route: "/",
            width: 1280,
            status: 200,
            agreed: true,
            contrast: { mode: "render", pairs: [], unattributed: [] },
          },
        ],
      }),
    );
    writeFileSync(reportPath, JSON.stringify(reportWith([".web-tops/other.json"], dir)));
    expect(contrastIn((await cli(["--format", "json"], dir)).out)).toBeUndefined();
  });
  it("carries no trace when no cell in the artifact carried one", async () => {
    const { dir } = project();
    writeFileSync(
      join(dir, ".web-tops", "out", "rendered", "report.json"),
      JSON.stringify({
        version: 1,
        cells: [{ route: "/", width: 1280, status: 200, agreed: true }],
      }),
    );
    expect(contrastIn((await cli(["--format", "json"], dir)).out)).toBeUndefined();
  });
  it("prints the same counts on the page", async () => {
    const { dir } = project();
    const { out } = await cli(["--format", "html"], dir);
    expect(out).toContain("accent on #ffffff holds in 1 of 1");
  });
});
