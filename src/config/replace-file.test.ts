import {
  closeSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { madeDirs, put, tempDir } from "../init/test-support.ts";
import { replaceFile } from "./replace-file.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

const read = (path: string): string => readFileSync(path, "utf8");

describe("a write that replaces a file goes through no link", () => {
  it("makes the folders, writes, replaces, and leaves nothing beside the file", () => {
    const dir = tempDir();
    const path = join(dir, "a", "b", "out.json");
    replaceFile(path, "one\n");
    replaceFile(path, "two\n");
    expect(read(path)).toBe("two\n");
    expect(readdirSync(join(dir, "a", "b"))).toEqual(["out.json"]);
  });

  it("replaces a link, and a hard link's entry, and leaves what they led to", () => {
    const dir = tempDir();
    put(dir, "kept.txt", "kept\n");
    put(dir, "shared.txt", "shared\n");
    symlinkSync(join(dir, "kept.txt"), join(dir, "link"));
    linkSync(join(dir, "shared.txt"), join(dir, "hard"));
    replaceFile(join(dir, "link"), "new\n");
    replaceFile(join(dir, "hard"), "new\n");
    expect(lstatSync(join(dir, "link")).isSymbolicLink()).toBe(false);
    expect([read(join(dir, "link")), read(join(dir, "hard"))]).toEqual(["new\n", "new\n"]);
    expect([read(join(dir, "kept.txt")), read(join(dir, "shared.txt"))]).toEqual([
      "kept\n",
      "shared\n",
    ]);
  });

  it("plant: a link waiting at the name a process id would give is not followed", () => {
    const dir = tempDir();
    put(dir, "victim.txt", "victim\n");
    const guessed = join(dir, `.out.json.${String(process.pid)}.tmp`);
    symlinkSync(join(dir, "victim.txt"), guessed);
    replaceFile(join(dir, "out.json"), "new\n");
    expect(read(join(dir, "victim.txt"))).toBe("victim\n");
    expect(read(join(dir, "out.json"))).toBe("new\n");
    expect(lstatSync(guessed).isSymbolicLink()).toBe(true);
  });

  it("plant: a link at the very name it picks stops the write, followed by nothing", () => {
    const dir = tempDir();
    put(dir, "victim.txt", "victim\n");
    const waiting = join(dir, ".out.json.known.tmp");
    symlinkSync(join(dir, "victim.txt"), waiting);
    writeFileSync(join(dir, "out.json"), "old\n");
    expect(() => {
      replaceFile(join(dir, "out.json"), "new\n", () => "known");
    }).toThrow("EEXIST");
    expect([read(join(dir, "victim.txt")), read(join(dir, "out.json"))]).toEqual([
      "victim\n",
      "old\n",
    ]);
    expect(lstatSync(waiting).isSymbolicLink()).toBe(true);
  });

  it("leaves no file open", () => {
    const dir = tempDir();
    put(dir, "probe", "x\n");
    // A descriptor is the lowest one free, so files left open push the next one up.
    const next = (): number => {
      const handle = openSync(join(dir, "probe"), "r");
      closeSync(handle);
      return handle;
    };
    const before = next();
    for (let at = 0; at < 20; at += 1) replaceFile(join(dir, "out.json"), "new\n");
    expect(next() - before).toBeLessThan(20);
  });

  it("removes its own new file when the rename fails", () => {
    const dir = tempDir();
    put(dir, "folder/keep.txt", "x\n");
    expect(() => {
      replaceFile(join(dir, "folder"), "new\n", () => "t");
    }).toThrow();
    expect(readdirSync(dir)).toEqual(["folder"]);
  });
});
