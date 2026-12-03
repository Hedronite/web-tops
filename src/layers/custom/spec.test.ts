import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const KIT = resolve(import.meta.dirname, "../../..");

const section = (heading: string): string => {
  const text = readFileSync(resolve(KIT, "WEB_TOPS.md"), "utf8");
  const at = text.indexOf(heading);
  if (at === -1) throw new Error(`WEB_TOPS.md has no ${heading}`);
  return text.slice(
    at,
    text.indexOf("\n## ", at + 1) === -1 ? undefined : text.indexOf("\n## ", at + 1),
  );
};

const customRow = (): string => {
  const row = section("## 7. Build-output and class layers")
    .split("\n")
    .find((line) => line.startsWith("| Custom |"));
  if (row === undefined) throw new Error("section 7 has no custom-layer row");
  return row;
};

describe("M5 G9 piece 1: custom contract in code and the schema", () => {
  it("names the config keys section 7 already lists", () => {
    expect(customRow()).toContain("layers.custom: [{ id, command, tier, report }]");
    expect(customRow()).toContain("unmapped is `not-run`");
  });

  it("exposes report on each custom layer in the schema", () => {
    const raw = readFileSync(resolve(KIT, "schema/web-tops.schema.json"), "utf8");
    expect(raw).toContain("report");
    expect(raw).toMatch(/"custom"[\s\S]*"report"/u);
  });

  it("splits a command into argv without a shell", () => {
    const source = readFileSync(resolve(KIT, "src/layers/custom/index.ts"), "utf8");
    expect(source).toContain("splitCommand");
    expect(source).not.toContain("shell: true");
  });
});
