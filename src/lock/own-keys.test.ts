import { describe, expect, it } from "vitest";
import { parseLock, serializeLock } from "./format.ts";
import { toolNames } from "./verify.ts";
/** W-41/W-42: a tool a person names may be a name a plain object also answers from its prototype. */
describe("a lock whose tools are prototype names", () => {
  it("keeps __proto__, constructor and toString through parse, serialize and parse again", () => {
    const text = "constructor: 1.0.0\n__proto__: 2.0.0\ntoString: 3.0.0\n";
    const parsed = parseLock(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("parse refused");
    expect(parsed.lock["__proto__"]).toBe("2.0.0");
    expect(Object.getPrototypeOf(parsed.lock)).toBe(Object.prototype);
    expect(toolNames(parsed.lock)).toEqual(["constructor", "__proto__", "toString"]);
    const again = parseLock(serializeLock(parsed.lock));
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error("round trip refused");
    expect(again.lock).toEqual(parsed.lock);
  });
  it("takes a prerelease of more than one character, and refuses one with no name", () => {
    const ok = parseLock("tool: 1.0.0-alpha.1\n");
    expect(ok.ok && ok.lock.tool).toBe("1.0.0-alpha.1");
    expect(parseLock("tool: 1.0.0-!").ok).toBe(false);
    expect(parseLock("tool: 1.0.0-").ok).toBe(false);
  });
  it("words a bad node range and a bad tool version apart", () => {
    const wrongNode = parseLock("node: 1.0.0\n");
    expect(wrongNode.ok ? "" : wrongNode.error).toBe('node: "1.0.0" is not a Node range');
    const wrongTool = parseLock("tool: ^1.0.0\n");
    expect(wrongTool.ok ? "" : wrongTool.error).toBe('tool: "^1.0.0" is not an exact version');
    const emptyNode = parseLock('node: ""\n');
    expect(emptyNode.ok).toBe(false);
  });
});
