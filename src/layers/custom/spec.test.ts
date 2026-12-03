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
/** Section 7's custom-layer row: what the code does, said where a project reads it. */
const customRow = (): string => {
  const row = section("## 7. Build-output and class layers")
    .split("\n")
    .find((line) => line.startsWith("| Custom |"));
  if (row === undefined) throw new Error("section 7 has no custom-layer row");
  return row;
};
describe("M5 G9: section 7 states the custom-layer contract the code keeps", () => {
  it("names the command shape, the exec without a shell, and each refusal the runner raises", () => {
    const row = customRow();
    expect(row).toContain("layers.custom: [{ id, command, tier, report }]");
    expect(row).toContain("runs without a shell");
    expect(row).toContain("a missing tool");
    expect(row).toContain("a timeout");
    expect(row).toContain("a non-zero exit");
    expect(row).toContain("an empty report refuses");
  });
  it("says an unmapped report is not-run, never a pass", () => {
    expect(customRow()).toContain("an unmapped report is `not-run`, never `pass`");
  });
  it("promises the delegation contract: findings mapped by tool and rule, proved on the same fixtures", () => {
    const row = customRow();
    expect(row).toContain("findings schema");
    expect(row).toContain("mapped to laws by tool and rule");
    expect(row).toContain("same law fixtures as a built-in reader");
  });
  it("says the report is required, where a project reads the config keys", () => {
    expect(section("## 9. Configuration: `web-tops.yaml`")).toContain("`report` required");
  });
});
