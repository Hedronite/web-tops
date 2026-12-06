import { describe, expect, it } from "vitest";
import { judgeMotion } from "./judge.ts";
import type { MotionCell, MotionFacts, MotionMedia } from "./types.ts";
const cell = (motion: MotionFacts | undefined): MotionCell => ({
  route: "/",
  width: 1280,
  status: 200,
  agreed: true,
  reducedMotion: true,
  ...(motion === undefined ? {} : { motion }),
});
/** One block's fields with the unmatched-entry list left out, as a block written before the key existed would be. */
const withoutUnmatched = (block: MotionFacts): MotionFacts => {
  const rest = { ...block };
  delete rest.unmatchedAllow;
  return rest;
};
const facts = (over: Partial<MotionFacts> = {}): MotionFacts => ({
  windowMs: 2000,
  animations: [],
  raf: 0,
  pageChanged: false,
  samples: 11,
  regions: [],
  runningAtEnd: false,
  unmatchedAllow: [],
  media: [],
  activity: [],
  ...over,
});
const still = {
  selector: "canvas#hero",
  kind: "canvas",
  backend: "webgl",
  adapter: null,
  painted: true,
  changed: false,
  allow: null,
};
const moving = { ...still, changed: true };
const flat = { ...still, painted: false };
const verdictOf = (motion: MotionFacts | undefined): string =>
  judgeMotion({ version: 1, cells: [cell(motion)] }).verdict;
/** The first finding's message for one media element, judged as the reader judges it. */
function firstMessage(media: MotionMedia): string {
  const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [media] }))] });
  return judged.findings[0]?.message ?? "";
}
describe("the motion judge", () => {
  it("passes a still, painted canvas and names what it watched", () => {
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [still] }))] });
    expect(judged.verdict).toBe("pass");
    expect(judged.verdict === "pass" ? judged.note : "").toContain("painted, still");
  });
  it("names a running animation as explanation, and lets the pixels decide", () => {
    const moving = facts({
      animations: [{ name: "slide", target: "div.mover", allow: null }],
      regions: [{ selector: "div.mover", changed: true, allow: null }],
    });
    const judged = judgeMotion({ version: 1, cells: [cell(moving)] });
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain("div.mover changes");
    const still = facts({ animations: [{ name: "slide", target: "div.mover", allow: null }] });
    const explained = judgeMotion({ version: 1, cells: [cell(still)] });
    expect(explained.verdict).toBe("pass");
    expect(explained.verdict === "pass" ? explained.note : "").toContain("slide runs on div.mover");
  });
  it("refuses a visible change and passes a busy loop with none", () => {
    expect(
      verdictOf(
        facts({ raf: 120, regions: [{ selector: "div.spin", changed: true, allow: null }] }),
      ),
    ).toBe("refuse");
    expect(verdictOf(facts({ raf: 120, regions: [] }))).toBe("pass");
  });
  it("refuses a changing canvas and records its backend", () => {
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [moving] }))] });
    expect(judged.verdict).toBe("refuse");
    expect(judged.findings[0]?.message).toContain("(webgl)");
  });
  it("allows motion only through an acknowledgement, and says so in the note", () => {
    const acked = {
      ...moving,
      allow: { source: "layers.rendered.motion_allow", reason: "the loader communicates progress" },
    };
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [acked] }))] });
    expect(judged.verdict).toBe("pass");
    expect(judged.verdict === "pass" ? judged.note : "").toContain("acknowledged");
    const animationAcked = judgeMotion({
      version: 1,
      cells: [
        cell(
          facts({
            animations: [
              {
                name: "pulse",
                target: "div.status",
                allow: { source: "layers.rendered.motion_allow", reason: "a live status" },
              },
            ],
          }),
        ),
      ],
    });
    expect(animationAcked.verdict).toBe("pass");
  });
  it("never passes a flat canvas, and refuses one that moved before it asks whether it painted", () => {
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [flat] }))] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("never painted");
    // A visible change decides first: a canvas that moved is refused, painted or not.
    expect(verdictOf(facts({ media: [{ ...flat, changed: true }] }))).toBe("refuse");
  });
  it("never passes a webgpu canvas with no adapter, and refuses real motion even beside it", () => {
    const noAdapter = { ...still, backend: "webgpu", adapter: null };
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [noAdapter] }))] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("no adapter");
    expect(verdictOf(facts({ media: [noAdapter, moving] }))).toBe("refuse");
  });
  it("names the window it watched when nothing moved, and joins two notes with a semicolon", () => {
    const quiet = judgeMotion({ version: 1, cells: [cell(facts())] });
    expect(quiet.verdict === "pass" ? quiet.note : "").toContain("no canvas or video moved");
    expect(quiet.verdict === "pass" ? quiet.note : "").toContain("across 2000 ms");
    const both = judgeMotion({
      version: 1,
      cells: [
        cell(
          facts({
            media: [still],
            animations: [
              {
                name: "pulse",
                target: "div.status",
                allow: { source: "layers.rendered.motion_allow", reason: "a live status" },
              },
            ],
          }),
        ),
      ],
    });
    expect(both.verdict === "pass" ? both.note : "").toContain("; ");
  });
  it("joins two notes with a semicolon when a cell both stayed still and was acknowledged", () => {
    const both = judgeMotion({
      version: 1,
      cells: [
        cell(
          facts({
            media: [still],
            animations: [
              {
                name: "pulse",
                target: "div.status",
                allow: { source: "layers.rendered.motion_allow", reason: "a live status" },
              },
            ],
          }),
        ),
      ],
    });
    expect(both.verdict === "pass" ? both.note : "").toContain("; ");
  });
  it("joins two missing frames with a semicolon when two places are unjudgeable", () => {
    const judged = judgeMotion({
      version: 1,
      cells: [
        cell(
          facts({
            media: [
              {
                selector: "canvas#a",
                kind: "canvas",
                backend: "webgl",
                adapter: null,
                painted: false,
                changed: false,
                allow: null,
              },
              {
                selector: "canvas#b",
                kind: "canvas",
                backend: "webgl",
                adapter: null,
                painted: false,
                changed: false,
                allow: null,
              },
            ],
          }),
        ),
      ],
    });
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("; ");
  });
  it("counts only what was painted and still, names two of them, and reads the smallest window", () => {
    const painted = {
      selector: "canvas#a",
      kind: "canvas",
      backend: "webgl",
      adapter: null,
      painted: true,
      changed: false,
      allow: null,
    };
    const other = { ...painted, selector: "canvas#b" };
    const moved = { ...painted, selector: "canvas#c", changed: true };
    const two = judgeMotion({
      version: 1,
      cells: [cell(facts({ media: [painted, other, moved] }))],
    });
    expect(two.verdict === "refuse" ? two.note : "").toContain("2 painted, still");
    expect(two.verdict === "refuse" ? two.note : "").toContain("webgl, webgl");
    const small = judgeMotion({
      version: 1,
      cells: [
        cell(facts({ windowMs: 5000, media: [] })),
        cell(facts({ windowMs: 2000, media: [] })),
      ],
    });
    expect(small.verdict === "pass" ? small.note : "").toContain("across 2000 ms");
  });
  it("tells a flat region apart from a loop over a flat one, and counts the callbacks it refused", () => {
    const flat = {
      selector: "canvas#flat",
      kind: "canvas",
      backend: "webgl",
      adapter: null,
      painted: false,
      changed: false,
      allow: null,
    };
    const looped = { ...flat, changed: true };
    const stillFlat = judgeMotion({ version: 1, cells: [cell(facts({ media: [flat] }))] });
    const loopFlat = judgeMotion({ version: 1, cells: [cell(facts({ media: [looped] }))] });
    expect(verdictOf(facts({ media: [looped] }))).toBe("refuse");
    expect(stillFlat.verdict === "not-evaluated" ? stillFlat.reason : "").toContain(
      "its region is flat",
    );
    // The loop moved, so the change decides and the unpainted note never gets the last word.
    expect(loopFlat.verdict).toBe("refuse");
  });
  it("says nothing about an allowlist when every entry matched", () => {
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ unmatchedAllow: [] }))] });
    const note = judged.verdict === "pass" ? judged.note : "";
    expect(note).not.toContain("matches nothing");
  });
  it("judges a webgpu canvas that did get an adapter by its frames, not by the adapter", () => {
    const withAdapter = {
      ...still,
      backend: "webgpu",
      adapter: { vendor: "Acme", architecture: "gpu-1", description: null },
    };
    expect(verdictOf(facts({ media: [withAdapter] }))).toBe("pass");
  });
  it("gives a plain pass one note and nothing else", () => {
    const judged = judgeMotion({ version: 1, cells: [cell(facts({}))] });
    expect(judged.verdict === "pass" ? judged.note : "").toBe(
      "no animation, no requestAnimationFrame callback, and no canvas or video moved with reduce emulated across 2000 ms",
    );
  });
  it("does not count an animation that carries no acknowledgement", () => {
    const judged = judgeMotion({
      version: 1,
      cells: [cell(facts({ animations: [{ name: "pulse", target: "div.dot", allow: null }] }))],
    });
    expect(judged.verdict === "pass" ? judged.note : "").toBe(
      "/ at 1280 CSS px: pulse runs on div.dot with reduce emulated",
    );
  });
  it("notes nothing when a cell's block carries no unmatched entry list at all", () => {
    const judged = judgeMotion({
      version: 1,
      cells: [cell(withoutUnmatched(facts()))],
    });
    expect(judged.verdict === "pass" ? judged.note : "").toBe(
      "no animation, no requestAnimationFrame callback, and no canvas or video moved with reduce emulated across 2000 ms",
    );
  });
  it("says nothing about acknowledgement when nothing was acknowledged", () => {
    const judged = judgeMotion({ version: 1, cells: [cell(facts({}))] });
    const note = judged.verdict === "pass" ? judged.note : "";
    expect(note).not.toContain("acknowledged");
  });
  it("treats a webgpu canvas whose adapter was never recorded as having none", () => {
    const unrecorded: MotionMedia = {
      selector: "canvas#hero",
      kind: "canvas",
      backend: "webgpu",
      painted: true,
      changed: false,
      allow: null,
    };
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [unrecorded] }))] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("no adapter");
  });
  it("acknowledges an allowlisted region and notes an allowlist entry that matches nothing", () => {
    const judged = judgeMotion({
      version: 1,
      cells: [
        cell(
          facts({
            regions: [
              {
                selector: "div.loader",
                changed: true,
                allow: { source: "layers.rendered.motion_allow", reason: "progress" },
              },
            ],
            unmatchedAllow: ["div.absent"],
          }),
        ),
      ],
    });
    expect(judged.verdict).toBe("pass");
    const note = judged.verdict === "pass" ? judged.note : "";
    expect(note).toContain("acknowledged");
    expect(note).toContain("div.absent matches nothing");
  });
  it("counts a rAF loop as explanation, with no change in the pixels", () => {
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ raf: 3, regions: [] }))] });
    expect(judged.verdict).toBe("pass");
    expect(judged.verdict === "pass" ? judged.note : "").toContain(
      "3 requestAnimationFrame callbacks",
    );
  });
  it("names the backend and its adapter parts, and the rule, in the finding it refuses with", () => {
    const webgpu = {
      selector: "canvas#hero",
      kind: "canvas",
      backend: "webgpu",
      adapter: { vendor: "Acme", architecture: "gpu-1", description: "GPU" },
      painted: true,
      changed: true,
      allow: null,
    };
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [webgpu] }))] });
    expect(judged.verdict).toBe("refuse");
    const finding = judged.findings[0];
    expect(finding?.rule).toBe("motion");
    expect(finding?.message).toContain("/ at 1280 CSS px");
    expect(finding?.message).toContain("webgpu via Acme gpu-1 GPU");
    const bare = { ...webgpu, adapter: { vendor: null, architecture: null, description: null } };
    expect(firstMessage(bare)).toContain("(webgpu)");
    expect(firstMessage(bare)).not.toContain(" via ");
  });
  it("skips an adapter field that is empty text, so no empty part is joined into the message", () => {
    const emptyVendor = {
      selector: "canvas#hero",
      kind: "canvas",
      backend: "webgpu",
      adapter: { vendor: "", architecture: null, description: null },
      painted: true,
      changed: true,
      allow: null,
    };
    expect(firstMessage(emptyVendor)).toContain("(webgpu)");
    expect(firstMessage(emptyVendor)).not.toContain(" via ");
  });
  it("requires an ack that exists, an adapter for a webgpu canvas, and no adapter for anything else", () => {
    const moved = {
      selector: "canvas#c",
      kind: "canvas",
      backend: "webgl",
      adapter: null,
      painted: true,
      changed: true,
    };
    expect(judgeMotion({ version: 1, cells: [cell(facts({ media: [moved] }))] }).verdict).toBe(
      "refuse",
    );
    const still = { ...moved, changed: false };
    const video = { ...still, selector: "video#v", kind: "video", backend: null };
    expect(
      judgeMotion({ version: 1, cells: [cell(facts({ media: [still, video] }))] }).verdict,
    ).toBe("pass");
    const noAdapter = { ...still, backend: "webgpu" };
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [noAdapter] }))] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("no adapter");
  });
  it("judges only the cells that carry a block, and names a window that failed", () => {
    const judged = judgeMotion({
      version: 1,
      cells: [
        { route: "/plain", width: 1280, status: 200, agreed: true, reducedMotion: false },
        {
          route: "/failed",
          width: 1280,
          status: 200,
          agreed: true,
          reducedMotion: true,
          motion: facts({ motionFailed: "a clip failed" }),
        },
      ],
    });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "motion window failed: a clip failed",
    );
  });
  it("names a canvas past the cap as not evaluated, with its selector", () => {
    const beyond = { ...still, capped: true, painted: false };
    const judged = judgeMotion({ version: 1, cells: [cell(facts({ media: [beyond] }))] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "canvas#hero is past the cap the window watches",
    );
  });
  it("refuses only a region that changed and is not acknowledged", () => {
    const stillRegion = facts({ regions: [{ selector: "div.calm", changed: false, allow: null }] });
    expect(verdictOf(stillRegion)).toBe("pass");
    const ackedRegion = facts({
      regions: [
        {
          selector: "div.loader",
          changed: true,
          allow: { source: "layers.rendered.motion_allow", reason: "progress" },
        },
      ],
    });
    expect(verdictOf(ackedRegion)).toBe("pass");
  });
  it("names an animation that is not acknowledged without the acknowledgement", () => {
    const judged = judgeMotion({
      version: 1,
      cells: [cell(facts({ animations: [{ name: "pulse", target: "div.dot", allow: null }] }))],
    });
    const note = judged.verdict === "pass" ? judged.note : "";
    expect(note).toMatch(/pulse runs on div\.dot with reduce emulated$/u);
  });
  it("never passes a report whose only cell was not watched", () => {
    const judged = judgeMotion({
      version: 1,
      cells: [{ route: "/plain", width: 1280, status: 200, agreed: true, reducedMotion: false }],
    });
    expect(judged.verdict).toBe("not-evaluated");
  });
  it("marks an acknowledged animation in its note", () => {
    const judged = judgeMotion({
      version: 1,
      cells: [
        cell(
          facts({
            animations: [
              {
                name: "spin",
                target: "div.loader",
                allow: { source: "layers.rendered.motion_allow", reason: "progress" },
              },
            ],
          }),
        ),
      ],
    });
    expect(judged.verdict === "pass" ? judged.note : "").toContain(
      "spin runs on div.loader with reduce emulated, acknowledged",
    );
  });
  it("says how to turn the window on when the report has no cells at all", () => {
    const judged = judgeMotion({ version: 1, cells: [] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain("reduced_motion");
  });
  it("is not evaluated when no cell carried motion facts", () => {
    const judged = judgeMotion({ version: 1, cells: [cell(undefined)] });
    expect(judged.verdict).toBe("not-evaluated");
    expect(judged.verdict === "not-evaluated" ? judged.reason : "").toContain(
      "/ at 1280 CSS px: the motion window produced no block",
    );
  });
});

describe("what went on unseen", () => {
  const draws = { selector: "canvas#loop", source: "draws (webgl)", allow: null };
  const spins = { selector: "div.spin", source: "animation spin runs", allow: null };
  const ack = { source: "layers.rendered.motion_allow", reason: "the same frame each time" };
  const judged = (...blocks: readonly MotionFacts[]) =>
    judgeMotion({ version: 1, cells: blocks.map((block) => cell(block)) });

  it("never passes a cell where something went on to the end and no sample showed it", () => {
    const reading = judged(facts({ activity: [draws, spins] }));
    expect(reading.verdict).toBe("not-evaluated");
    expect(reading.verdict === "not-evaluated" ? reading.reason : "").toBe(
      "/ at 1280 CSS px, canvas#loop: draws (webgl) went on into the last four steps, and no sample showed a change; " +
        "/ at 1280 CSS px, div.spin: animation spin runs went on into the last four steps, and no sample showed a change",
    );
  });

  it("passes what an entry allows, says so, and leaves unjudged what it does not", () => {
    const allowed = judged(facts({ activity: [{ ...draws, allow: ack }] }));
    expect(allowed.verdict).toBe("pass");
    expect(allowed.verdict === "pass" ? allowed.note : "").toBe(
      "/ at 1280 CSS px: 1 allowed motion, acknowledged",
    );
    expect(judged(facts({ activity: [{ ...draws, allow: ack }, spins] })).verdict).toBe(
      "not-evaluated",
    );
  });

  it("refuses a seen change before it asks what went unseen", () => {
    const seen = facts({
      activity: [draws],
      regions: [{ selector: "div.spin", changed: true, allow: null }],
    });
    expect(judged(seen).verdict).toBe("refuse");
  });
});
