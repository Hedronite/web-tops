import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import configSchema from "../../schema/web-tops.schema.json" with { type: "json" };
import reportSchema from "../../schema/gate-report.schema.json" with { type: "json" };
import {
  PROTOCOL,
  PROTOCOL_MINOR,
  PROTOCOL_PATTERN,
  PROTOCOL_RANGE,
  inProtocolRange,
} from "./protocol.ts";
import { get } from "./test-support.ts";

const src = join(import.meta.dirname, "..");
const schemaDir = join(src, "..", "schema");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : [path];
  });
}

describe("G0c: the protocol id is held by range, in one place", () => {
  it("is 0.7.0, the first patch of the frozen minor the kit supports", () => {
    expect(PROTOCOL).toBe("0.7.0");
    expect(PROTOCOL_MINOR).toBe("0.7");
    expect(PROTOCOL_RANGE).toBe("0.7.x");
    expect(inProtocolRange(PROTOCOL)).toBe(true);
  });
  it.each(["0.7.0", "0.7.1", "0.7.7", "0.7.10", "0.7.123"])("accepts %s", (id) => {
    expect(inProtocolRange(id)).toBe(true);
  });
  it.each([
    "0.2.1",
    "0.2.0",
    "0.3.0",
    "0.3.7",
    "0.4.0",
    "0.4.7",
    "0.5.0",
    "0.5.7",
    "1.3.0",
    "0.30.0",
    "0.3",
    "0.3.",
    "0.3.x",
    "0.5",
    "0.5.",
    "0.5.x",
    "0.6.0",
    "0.6.7",
    "0.6",
    "0.6.",
    "0.6.x",
    "0.7",
    "0.7.",
    "0.7.x",
    "0.7.0-rc.1",
    " 0.7.0",
    "0.7.0 ",
    "",
  ])("rejects %j", (id) => {
    expect(inProtocolRange(id)).toBe(false);
  });
  it.each([undefined, null, 0.7, 3, true, ["0.7.0"], { protocol: "0.7.0" }])(
    "rejects the non-string %j",
    (value) => {
      expect(inProtocolRange(value)).toBe(false);
    },
  );
  it("is the pattern both schemas carry for protocol, with no const left", () => {
    const shape = { type: "string", pattern: PROTOCOL_PATTERN };
    expect(PROTOCOL_PATTERN).toBe("^0\\.7\\.[0-9]+$");
    expect(get(get(configSchema, "properties"), "protocol")).toEqual(shape);
    expect(get(get(reportSchema, "properties"), "protocol")).toEqual(shape);
  });

  it("names the minor, not a patch, in every schema $id", () => {
    const files = readdirSync(schemaDir)
      .filter((name) => name.endsWith(".schema.json"))
      .sort();
    expect(files).toEqual([
      "acks.schema.json",
      "baseline.schema.json",
      "core.schema.json",
      "gate-report.schema.json",
      "law.schema.json",
      "web-tops.schema.json",
    ]);
    for (const name of files) {
      const schema: unknown = JSON.parse(readFileSync(join(schemaDir, name), "utf8"));
      expect(get(schema, "$id"), name).toBe(
        `https://hedronite.com/schemas/web-tops/${PROTOCOL_MINOR}/${name}`,
      );
    }
  });

  it("is written once in src: no other source file quotes the minor", () => {
    const holders = sourceFiles(src)
      .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
      .filter((path) => /["'`]0\.7(\.0)?["'`]/.test(readFileSync(path, "utf8")))
      .map((path) => relative(src, path));
    expect(holders).toEqual([join("config", "protocol.ts")]);
  });
});
