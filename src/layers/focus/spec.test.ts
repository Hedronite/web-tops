import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FOCUS_DIFF_MIN } from "./judge.ts";
const KIT = resolve(import.meta.dirname, "../../..");
const webTops = (): string => readFileSync(resolve(KIT, "WEB_TOPS.md"), "utf8");
const driver = (): string => readFileSync(resolve(KIT, "src/layers/render/drive.mjs"), "utf8");
const walk = (): string => readFileSync(resolve(KIT, "src/layers/render/walk.ts"), "utf8");
/** Section 7's keyboard-walk paragraph, which is where a project reads what the walk does. */
function walkParagraph(): string {
  const at = webTops().indexOf("**The keyboard walk.**");
  if (at === -1) throw new Error("section 7 has no keyboard-walk paragraph");
  const text = webTops();
  const end = text.indexOf("\n**", at + 1);
  return text
    .slice(at, end === -1 ? undefined : end)
    .replace("**The keyboard walk.** ", "")
    .replace(/\s+/gu, " ");
}
/** The number the driver caps its walk at, read from the source the driver runs. */
const driverTag = (): readonly string[] => {
  const found = /export const FOCUS_FRAME_TAGS = \[(.*?)\]/u.exec(driver());
  return (found?.[1] ?? "")
    .split(",")
    .map((one) => one.trim().replaceAll('"', ""))
    .filter((one) => one !== "");
};
const driverCap = (): number => {
  const found = /export const FOCUS_MAX_TABS = (\d+);/u.exec(walk());
  if (found?.[1] === undefined) throw new Error("the walk has no FOCUS_MAX_TABS");
  return Number(found[1]);
};
/** The tags as section 7 lists them: each in backticks, joined with commas and an "or" before the last. */
const tagList = (): string => {
  const tags = driverTag().map((one) => `\`${one}\``);
  const head = tags.slice(0, -1).join(", ");
  const last = tags.at(-1) ?? "";
  return head === "" ? last : `${head} or ${last},`;
};
/** A paragraph as words: whitespace never decides this pin, and any reworded sentence still fails it. */
const words = (text: string): readonly string[] => text.split(/\s+/u).filter((one) => one !== "");
describe("M5 G3: section 7 states the keyboard walk the code keeps", () => {
  it("states the whole focus paragraph verbatim, with the numbers and tags the code holds", () => {
    const paragraph = words(walkParagraph());
    // The three values section 7 quotes are the code's own: the badge count, the threshold, and the tags.
    const expected = words(
      `The walk is the rig's too: on the plain cell (no reduce, no theme) it presses Tab through the tab order, up to ${String(driverCap())} Tabs, screenshots the region of every element it reaches focused and blurred, and measures the difference with pixelmatch. Under ${String(FOCUS_DIFF_MIN)} px the element shows no visible focus indicator and W-45 refuses at its selector; a traversal that traps on one element is \`not-evaluated\`, and one that reaches nothing is \`not-evaluated\` unless the page confirms zero visible keyboard-reachable controls across its frames (in which case it passes vacuously with note "no keyboard-reachable controls on page"), and the computed outline and box-shadow ride along in the finding as explanation only, never as the decision. The walk hides the text caret with one constructed stylesheet it adopts into the document, every shadow root the page attaches (closed ones included) and every root reachable from them, before each measurement, and puts every adopted list back exactly when it ends, so the walk makes no DOM mutation: no attribute, no style, no node. It verifies rather than assumes: a text-entry element whose caret still shows is not evaluated ("the caret could not be hidden on its path"), and a focused element inside a closed root declared in markup (\`<template shadowrootmode="closed">\`), which script cannot reach, is not evaluated at the host ("focus is inside a closed shadow root of the host"), read with a read-only devtools call whatever its tabindex, and the session is detached when the walk ends; the rest of the page is still judged. A scroll box reached at a negative tabindex is measured like any other element, never read as leaving the tab order. Before any measurement the walk checks that it is still on the same document, so a hash or a history change carries on while a new document ends it. A finding names the element by structure alone. A step is \`tag#id\` when that id is unique in the element's own root, else \`tag:nth-of-type(n)\` counted over its parent node, so a shadow root's children are counted too. The path runs up to and including the nearest ancestor whose id is unique in its root (the ancestor is named, not skipped), and at any depth inside a shadow root it starts with the host's name and \` >> \`, chaining as \`outer >> inner >> path\`, as in \`div#host >> div:nth-of-type(1) > button:nth-of-type(1)\`. No two elements in a document share a name, and a class name never decides one. The walk enters a frame and walks the order inside it: a same-origin ${tagList().replace(/,$/u, "")} is followed to its document, nested frames included, and an element reached there is named with its frame chain before it ("div#host >> button#b", "iframe#outer >> iframe#inner >> button#b"). The region measured inside a frame is offset by each enclosing frame element's content origin — its border and padding — so the ring is read where it is painted. A frame whose content is another origin is not walked: the cell is \`not-evaluated\`, naming it ("focus entered iframe#x; content inside frames is not walked"), because a ring on the frame element says nothing about the document inside. The Tab cap counts across the whole walk, parent and frames alike. A break the walk measured refuses first: \`not-evaluated\` is the verdict only when nothing broke, and then the reason names the frame or the trap. A walk that throws is \`not-evaluated\` with its own message ("focus walk failed: <message>"), and so is a plain cell the walk produced no block for, named by its route: a missing walk never falls through to pass. Two more endings are \`not-evaluated\` and never a pass: when a blur the element refuses leaves focus somewhere else ("refocus did not return to <path>"), and when focus sits on the body while the document still has it, which means a control handed focus away and the tab order was left ("focus left the tab order after <path>"). A wrap to the browser's own chrome leaves the document unfocused and the walk goes on. Focus inside a shadow root is resolved to the deepest element before anything is decided, in a closed root too: the init script keeps every root the page attaches, in a closure the page never sees, so \`host.shadowRoot\` stays null. A named limit: a closed shadow root declared in the markup (\`<template shadowrootmode="closed">\`) bypasses \`attachShadow\`, the host is all the walk can see, and that case fails closed through the refocus check.`,
    );
    expect(paragraph).toEqual(expected);
  });
});
