import { ownValue } from "../../config/own.ts";
import type { Report } from "../types.ts";
import { toSarifResult, toSarifRules, type SarifLog, type ScopedFinding } from "./map.ts";

export type { ScopedFinding } from "./map.ts";

const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
const INFORMATION_URI = "https://github.com/Hedronite/web-tops";

function driverVersionOf(report: Report): string {
  const tools = report.run.tools;
  return ownValue(tools, "@hedronite/web-tops") ?? ownValue(tools, "webtops") ?? report.protocol;
}

function defaultScoped(report: Report): readonly ScopedFinding[] {
  return report.layers.flatMap((layer) => layer.findings.map((finding) => ({ finding })));
}

/** Renders a gate report (or hydrated workspace member findings) as SARIF 2.1.0 JSON. */
export function renderSarif(report: Report, scoped?: readonly ScopedFinding[]): string {
  const items = scoped ?? defaultScoped(report);
  const results = items.flatMap((item) => {
    const mapped = toSarifResult(item);
    return mapped === undefined ? [] : [mapped];
  });
  const log: SarifLog = {
    version: "2.1.0",
    $schema: SARIF_SCHEMA,
    runs: [
      {
        tool: {
          driver: {
            name: "web-tops",
            version: driverVersionOf(report),
            informationUri: INFORMATION_URI,
            rules: toSarifRules(results),
          },
        },
        results,
      },
    ],
  };
  return `${JSON.stringify(log, null, 2)}\n`;
}
