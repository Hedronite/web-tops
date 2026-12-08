import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const KIT = resolve(import.meta.dirname, "../../..");
const webTops = (): string => readFileSync(resolve(KIT, "WEB_TOPS.md"), "utf8");
const driver = (): string => readFileSync(resolve(KIT, "src/layers/render/drive.mjs"), "utf8");
/** Section 7's motion-window paragraph, collapsed so a wrapped line is one string. */
function motionParagraph(): string {
  const text = webTops();
  const at = text.indexOf("The motion\nwindow is the rig's too:");
  const start = at === -1 ? text.indexOf("The motion window is the rig's too:") : at;
  if (start === -1) throw new Error("section 7 has no motion-window paragraph");
  const end = text.indexOf("\n**", start);
  return text.slice(start, end === -1 ? undefined : end).replace(/\s+/gu, " ");
}
/** Section 7, collapsed so a wrapped line is one string. */
function section7(): string {
  const text = webTops();
  return text.slice(text.indexOf("## 7."), text.indexOf("## 8.")).replace(/\s+/gu, " ");
}
/** The window the driver watches, read from the source it runs. */
function windowMs(): number {
  const found = /const MOTION_WINDOW_MS = (\d+);/u.exec(driver());
  if (found?.[1] === undefined) throw new Error("the driver has no MOTION_WINDOW_MS");
  return Number(found[1]);
}
describe("M5 G4: section 7 states the motion window the code keeps", () => {
  it("names the reduced cell, the three arms, and the window the driver actually watches", () => {
    const paragraph = motionParagraph();
    expect(paragraph).toContain("on a cell rendered with reduce emulated");
    expect(paragraph).toContain("eleven");
    const driven = readFileSync(resolve(KIT, "src/layers/render/activity.mjs"), "utf8");
    const steps =
      /const MOTION_STEPS = \[([\d, ]+)\];/u.exec(driven)?.[1]?.split(",").map(Number) ?? [];
    expect(steps).toHaveLength(10);
    expect(steps.reduce((sum, step) => sum + step, 0)).toBe(windowMs());
    expect(paragraph).toContain(
      `${String(Math.min(...steps))} to ${String(Math.max(...steps))} ms`,
    );
    expect(paragraph).toContain("requestAnimationFrame");
    expect(paragraph).toContain("canvas and video");
    expect(paragraph).toContain(`${String(windowMs() / 1000)} s`);
  });
  it("says the visible change is what is read, with no input", () => {
    const paragraph = motionParagraph();
    expect(paragraph).toContain("The decision is the visible change");
    expect(paragraph).toContain("exact pixels it saw");
    expect(paragraph).toContain("read by its own kind");
    expect(paragraph).toContain("explanation only");
    expect(paragraph).toContain("a page region settles early on one change only");
    expect(paragraph).toContain(
      "a final picture first seen at the first step, and nothing changed in the last four steps",
    );
    expect(paragraph).toContain("that paints several pictures early refuses");
    expect(paragraph).toContain("for under 200 ms between two samples");
  });
  it("lets a canvas change once, early, and says what a late first paint has", () => {
    const paragraph = motionParagraph();
    expect(paragraph).toContain(
      "a canvas may change once, meaning one transition from its first sampled picture",
    );
    expect(paragraph).toContain("to a final picture that then holds for every later step");
    expect(paragraph).toContain("must be first seen at the first or second step");
    expect(paragraph).toContain(
      "Two or more changes refuse, and so does any change in the last four steps",
    );
    expect(paragraph).toContain(
      "A first paint first seen at the third step or later is refused too",
    );
    expect(paragraph).toContain("there is no ready signal and no wait setting");
    expect(paragraph).toContain(
      "The one change is allowed only when the element's own activity falls in the step",
    );
    expect(paragraph).toContain(
      "A canvas that draws after the second step is not-evaluated, whether or not its pixels differ",
    );
    expect(paragraph).toContain(
      "A focused text field counts as blinking a caret while a caret-color transition or animation of the",
    );
    expect(paragraph).toContain(
      "The rig never finishes or cancels a transition that was already running.",
    );
    expect(paragraph).toContain("a change in more than one step always refuses");
    expect(paragraph).toContain("the caret-color transition the page declares for it");
    expect(paragraph).toContain(
      "A named limit: any draw counted on the canvas in the step is its own",
    );
    expect(paragraph).toContain(
      "when any frame of its content box in the window holds more than one colour",
    );
  });
  it("says what unseen activity does, and what does not count", () => {
    const paragraph = motionParagraph();
    expect(paragraph).toContain("still `not-evaluated`");
    expect(paragraph).toContain("getCurrentTexture");
    expect(paragraph).toContain("attribute that no style sheet names");
    expect(paragraph).toContain("every write counts");
    expect(paragraph).toContain("`unseen_activity: true` allows only what no sample showed");
    expect(paragraph).toContain("not proof that nothing else can");
    expect(paragraph).toContain("CSS paint worklet or animation worklet");
    expect(paragraph).toContain("a SMIL `set` with no `dur` counts as running for good");
    expect(paragraph).toContain("counted as it starts");
  });
  it("walks into same-origin frames, and names the one it cannot read", () => {
    const text = section7();
    expect(text).toContain("The walk enters a frame and walks the order inside it");
    expect(text).toContain("iframe#outer >> iframe#inner >> button#b");
    expect(text).toContain("offset by each enclosing frame element's content origin");
    expect(text).toContain("A frame whose content is another origin is not walked");
    expect(text).toContain("The Tab cap counts across the whole walk, parent and frames alike");
  });
  it("keeps a closed root the page attaches, and names the declared one as a limit", () => {
    const text = section7();
    expect(text).toContain("the init script keeps every root the page attaches");
    expect(text).toContain("`host.shadowRoot` stays null");
    expect(text).toContain('<template shadowrootmode="closed">');
    expect(text).toContain("bypasses `attachShadow`");
    expect(text).toContain("fails closed through the refocus check");
  });
  it("names the allowlist as the one door essential motion passes through, with its reason as the ack", () => {
    const paragraph = motionParagraph();
    expect(paragraph).toContain("layers.rendered.motion_allow");
    expect(paragraph).toContain("a selector and the reason together");
    expect(paragraph).toContain("checked once by the browser engine before any window opens");
    expect(paragraph).toContain("is a config error (exit 2)");
    expect(paragraph).toContain("acknowledgement");
  });
});
