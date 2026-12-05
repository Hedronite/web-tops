import { describe, expect, it } from "vitest";
import { isReport } from "./report.ts";
const facts = {
  windowMs: 2000,
  animations: [{ name: "slide", target: "div.mover", allow: null }],
  raf: 3,
  pageChanged: true,
  samples: 11,
  regions: [{ selector: "div.mover", changed: true, allow: null }],
  runningAtEnd: true,
  unmatchedAllow: [],
  activity: [
    { selector: "canvas#hero", source: "draws (webgpu)", allow: null },
    {
      selector: "div",
      source: "attribute change (style)",
      allow: { source: "layers.rendered.motion_allow", reason: "essential" },
    },
  ],
  media: [
    {
      selector: "canvas#hero",
      kind: "canvas",
      backend: "webgpu",
      adapter: { vendor: "Acme", architecture: "gpu-1", description: null },
      painted: true,
      changed: false,
      allow: { source: "layers.rendered.motion_allow", reason: "essential" },
    },
  ],
};
const cell = (motion: unknown): unknown => ({
  version: 1,
  cells: [{ route: "/", width: 1280, status: 200, agreed: true, reducedMotion: true, motion }],
});
const without = (key: string): unknown =>
  Object.fromEntries(Object.entries(facts).filter(([name]) => name !== key));
const media = facts.media[0];
const withMedia = (over: Record<string, unknown>): unknown =>
  cell({ ...facts, media: [{ ...media, ...over }] });
describe("the optional keys and the version", () => {
  it("accepts a video, whose backend is null, and refuses a version that is not 1", () => {
    const video = {
      selector: "video#hero",
      kind: "video",
      backend: null,
      adapter: null,
      painted: true,
      changed: false,
      allow: null,
    };
    expect(isReport(cell({ ...facts, media: [video] }))).toBe(true);
    expect(isReport({ version: 2, cells: [] })).toBe(false);
    expect(isReport({ cells: [] })).toBe(false);
  });
});
describe("the record guards: what is not an object is refused, not skipped", () => {
  it("refuses a report, a cell, an animation or a media element that is not an object", () => {
    expect(isReport("nope")).toBe(false);
    expect(isReport({ version: 1, cells: "nope" })).toBe(false);
    expect(isReport({ version: 1, cells: [7] })).toBe(false);
    expect(isReport(cell({ ...facts, animations: [7] }))).toBe(false);
    expect(isReport(withMedia({ adapter: null }))).toBe(true);
    expect(isReport(withMedia({ adapter: "none" }))).toBe(false);
  });
  it("refuses a backend that is neither text nor null, and an acknowledgement without its reason", () => {
    expect(isReport(withMedia({ backend: 7 }))).toBe(false);
    expect(
      isReport(
        cell({ ...facts, animations: [{ name: "a", target: "b", allow: { source: "s" } }] }),
      ),
    ).toBe(false);
  });
});
describe("the motion report guard", () => {
  it("accepts a report the driver wrote, and one with a cell it did not watch", () => {
    expect(isReport(cell(facts))).toBe(true);
    expect(
      isReport({
        version: 1,
        cells: [{ route: "/", width: 1280, status: 200, agreed: true, reducedMotion: true }],
      }),
    ).toBe(true);
  });
  it("refuses every field a judge would read, when it is missing or mistyped", () => {
    for (const key of [
      "windowMs",
      "raf",
      "animations",
      "media",
      "pageChanged",
      "samples",
      "regions",
    ]) {
      expect(isReport(cell(without(key))), key).toBe(false);
    }
    expect(isReport(cell({ ...facts, pageChanged: "yes" }))).toBe(false);
    expect(isReport(cell(without("activity")))).toBe(true);
    expect(isReport(cell({ ...facts, activity: "none" }))).toBe(false);
    // One good entry does not carry a bad one.
    expect(isReport(cell({ ...facts, activity: [{ selector: "a", source: "b" }, 7] }))).toBe(false);
    for (const one of [
      7,
      { selector: "a" },
      { source: "b" },
      { selector: "a", source: "b", allow: {} },
    ]) {
      expect(isReport(cell({ ...facts, activity: [one] }))).toBe(false);
    }
    expect(isReport(cell("nope"))).toBe(false);
  });
  it("refuses a cell that is missing any field the reader reads, and a version that is not 1", () => {
    const base = { route: "/", width: 1280, status: 200, agreed: true, reducedMotion: true };
    const cells: readonly unknown[] = [
      { ...base, route: 7 },
      { width: 1280, status: 200, agreed: true, reducedMotion: true },
      { route: "/", status: 200, agreed: true, reducedMotion: true },
      { route: "/", width: 1280, agreed: true, reducedMotion: true },
      { route: "/", width: 1280, status: 200, reducedMotion: true },
      { route: "/", width: 1280, status: 200, agreed: true },
      { ...base, width: "1280" },
      { ...base, status: "200" },
    ];
    for (const one of cells) expect(isReport({ version: 1, cells: [one] })).toBe(false);
    expect(isReport({ version: 2, cells: [base] })).toBe(false);
    expect(isReport({ cells: [base] })).toBe(false);
  });
  it("refuses a report, a cell, an animation or a media element that is not an object at all", () => {
    expect(isReport("nope")).toBe(false);
    expect(isReport({ version: 1, cells: "nope" })).toBe(false);
    expect(isReport({ version: 1, cells: [7] })).toBe(false);
    expect(isReport(cell({ ...facts, animations: [7] }))).toBe(false);
    expect(isReport(withMedia({ adapter: null }))).toBe(true);
  });
  it("refuses a media element missing its text or its two flags, and an animation missing its name", () => {
    for (const key of ["selector", "kind", "painted", "changed"]) {
      expect(isReport(withMedia({ [key]: undefined })), key).toBe(false);
    }
    expect(isReport(cell({ ...facts, animations: [{ target: "b" }] }))).toBe(false);
    expect(isReport(cell({ ...facts, animations: [{ name: "a" }] }))).toBe(false);
  });
  it("refuses an acknowledgement without a reason, an adapter that is not strings, and a backend that is not text", () => {
    expect(
      isReport(
        cell({ ...facts, animations: [{ name: "a", target: "b", allow: { source: "s" } }] }),
      ),
    ).toBe(false);
    expect(
      isReport(withMedia({ adapter: { vendor: 3, architecture: null, description: null } })),
    ).toBe(false);
    expect(isReport(withMedia({ backend: 7 }))).toBe(false);
    expect(isReport(withMedia({ adapter: "none" }))).toBe(false);
  });
  it("accepts an element the viewport never shows, and refuses a flag that is not one", () => {
    expect(isReport(cell({ ...facts, media: [{ ...facts.media[0], offscreen: true }] }))).toBe(
      true,
    );
    expect(isReport(cell({ ...facts, media: [{ ...facts.media[0], offscreen: "bad" }] }))).toBe(
      false,
    );
  });
  it("refuses a failure that is not text, so a failed window is never read as a still page", () => {
    expect(isReport(cell({ ...facts, motionFailed: 5 }))).toBe(false);
    expect(isReport(cell({ ...facts, motionFailed: "a clip failed" }))).toBe(true);
  });
  it("requires the fields the window always writes, one at a time", () => {
    const cappedNotFlag = { ...facts, media: [{ ...facts.media[0], capped: "yes" }] };
    expect(isReport(cell(cappedNotFlag))).toBe(false);
    const noSelector = { ...facts, regions: [{ changed: true, allow: null }] };
    expect(isReport(cell(noSelector))).toBe(false);
    const noRunning = { ...facts, runningAtEnd: undefined };
    expect(isReport(cell(noRunning))).toBe(false);
  });
  it("accepts a canvas past the cap, and refuses a region that is not a region", () => {
    const capped = {
      ...facts,
      media: [{ ...facts.media[0], capped: true }],
    };
    expect(isReport(cell(capped))).toBe(true);
    expect(isReport(cell({ ...facts, regions: ["div"] }))).toBe(false);
    expect(isReport(cell({ ...facts, regions: [{ selector: "div", changed: "yes" }] }))).toBe(
      false,
    );
  });
});
