import { describe, expect, it } from "vitest";
import { isReport } from "./report.ts";
const pair = {
  theme: "dark",
  route: "/",
  selector: "p.note",
  kind: "text",
  foreground: "rgb(0, 0, 0)",
  background: "rgb(255, 255, 255)",
  large: false,
  token: "--color-fg",
};
const facts = { mode: "sentinel", pairs: [pair], unattributed: [] };
const cell = (contrast: unknown): unknown => ({
  version: 1,
  cells: [{ route: "/", width: 1280, status: 200, agreed: true, contrast }],
});
describe("the contrast report guard", () => {
  it("accepts a trace with its mode, a pair of any kind, and a cell it did not measure", () => {
    expect(isReport(cell(facts))).toBe(true);
    expect(isReport(cell({ mode: "render", pairs: [pair], unattributed: [] }))).toBe(true);
    expect(
      isReport({ version: 1, cells: [{ route: "/", width: 1280, status: 200, agreed: true }] }),
    ).toBe(true);
    for (const kind of ["text", "ui", "ring"]) {
      expect(isReport(cell({ ...facts, pairs: [{ ...pair, kind }] }))).toBe(true);
    }
  });
  it("refuses a mode it does not know, a kind it does not know, and a pair missing its place", () => {
    expect(isReport(cell({ ...facts, mode: "guess" }))).toBe(false);
    expect(isReport(cell({ ...facts, pairs: [{ ...pair, kind: "shadow" }] }))).toBe(false);
    expect(isReport(cell({ ...facts, pairs: [{ ...pair, selector: undefined }] }))).toBe(false);
    expect(isReport({ version: 2, cells: [] })).toBe(false);
    expect(isReport("nope")).toBe(false);
  });
  it("refuses a cell that is missing any field the reader reads, and one that is not an object", () => {
    const base = { route: "/", width: 1280, status: 200, agreed: true };
    const cells: readonly unknown[] = [
      { width: 1280, status: 200, agreed: true },
      { route: "/", status: 200, agreed: true },
      { route: "/", width: 1280, agreed: true },
      { route: "/", width: 1280, status: 200 },
      { ...base, route: 7 },
      { ...base, width: "1280" },
      { ...base, status: "200" },
      { ...base, agreed: "yes" },
      7,
    ];
    for (const one of cells) expect(isReport({ version: 1, cells: [one] })).toBe(false);
    expect(isReport({ version: 1, cells: "nope" })).toBe(false);
  });
  it("refuses a pair missing a place, a kind or its colours, and an unattributed place missing its text", () => {
    const rows: readonly Record<string, unknown>[] = [
      { ...pair, theme: undefined },
      { ...pair, route: undefined },
      { ...pair, selector: undefined },
      { ...pair, foreground: undefined },
      { ...pair, background: undefined },
      { ...pair, large: "yes" },
      { ...pair, token: 7 },
    ];
    for (const one of rows) expect(isReport(cell({ ...facts, pairs: [one] }))).toBe(false);
    expect(isReport(cell({ ...facts, unattributed: [{ theme: "dark", route: "/" }] }))).toBe(false);
  });
  it("refuses a background token that is not text, and accepts one that is", () => {
    expect(isReport(cell({ ...facts, pairs: [{ ...pair, backgroundToken: 7 }] }))).toBe(false);
    expect(isReport(cell({ ...facts, pairs: [{ ...pair, backgroundToken: "--color-bg" }] }))).toBe(
      true,
    );
  });
  it("refuses an unattributed place without its reason, and accepts one with it", () => {
    expect(
      isReport(cell({ ...facts, unattributed: [{ theme: "dark", route: "/", selector: "h1" }] })),
    ).toBe(false);
    expect(
      isReport(
        cell({
          ...facts,
          unattributed: [{ theme: "dark", route: "/", selector: "h1", reason: "gradient" }],
        }),
      ),
    ).toBe(true);
  });
});
