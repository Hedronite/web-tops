import { describe, expect, it } from "vitest";
import { blockedFor, continuesStep, nextFramePlan, offsetBy, type FrameProbe } from "./frames.ts";
const probe = (over: Partial<FrameProbe> = {}): FrameProbe => ({
  name: "iframe#f",
  frame: true,
  reachable: true,
  origin: { x: 10, y: 20 },
  ...over,
});
describe("the frame descent", () => {
  it("stops on a node that is not a frame", () => {
    expect(nextFramePlan(probe({ frame: false }), "")).toBeUndefined();
  });
  it("refuses a frame whose content the page cannot read, naming the path so far", () => {
    expect(nextFramePlan(probe({ reachable: false }), "div#host >> ")).toEqual({
      blocked: "div#host >> iframe#f",
    });
    expect(nextFramePlan(probe({ reachable: undefined }), "")).toEqual({
      blocked: "iframe#f",
    });
  });
  it("enters a readable frame with its prefix and origin", () => {
    expect(nextFramePlan(probe(), "outer >> ")).toEqual({
      name: "iframe#f",
      prefix: "outer >> iframe#f >> ",
      origin: { x: 10, y: 20 },
    });
    expect(nextFramePlan(probe({ name: null }), "")).toEqual({
      name: "",
      prefix: " >> ",
      origin: { x: 10, y: 20 },
    });
    expect(nextFramePlan(probe({ origin: undefined }), "")).toMatchObject({
      origin: { x: 0, y: 0 },
    });
  });
  it("names the path a child Playwright could not hand over", () => {
    expect(blockedFor("outer >> ", "iframe#f")).toBe("outer >> iframe#f");
  });
  it("accumulates the viewport offset one frame deeper", () => {
    expect(offsetBy({ x: 1, y: 2 }, { x: 10, y: 20 })).toEqual({ x: 11, y: 22 });
  });
  it("continues on a lost focus or a frame's body, and ends the order on the page's body", () => {
    expect(continuesStep({ kind: "none" }, false)).toBe(true);
    expect(continuesStep({ kind: "none" }, true)).toBe(true);
    expect(continuesStep({ kind: "body" }, true)).toBe(true);
    expect(continuesStep({ kind: "body" }, false)).toBe(false);
    expect(continuesStep({ kind: "element", frame: false }, false)).toBe(false);
  });
});
