import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PROFILES } from "../config/profiles.ts";
import { runInitCli } from "./init.ts";
import { madeDirs, snapshot, tempDir } from "../init/test-support.ts";

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

async function cli(
  argv: readonly string[],
  cwd: string,
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runInitCli(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    cwd,
    env: {},
  });
  return { code, out, err };
}

describe("webtops init (command)", () => {
  it("writes the drop-in set into the working directory and lists it", async () => {
    const dir = tempDir();
    const { code, out, err } = await cli(["--class", "astro-site"], dir);
    expect(code).toBe(0);
    expect(err).toBe("");
    for (const path of snapshot(dir).keys()) expect(out).toContain(path);
    expect(out).not.toContain("stryker");
    expect(out).not.toContain("deferred");
    expect(out).not.toContain("Stryker was here");
  });

  it("accepts --class=<name>", async () => {
    const dir = tempDir();
    expect((await cli(["--class=ts-library"], dir)).code).toBe(0);
    expect(snapshot(dir).has("web-tops.yaml")).toBe(true);
  });

  it("prints the install line for the class's tools, and writes no package.json", async () => {
    const dir = tempDir();
    const { out } = await cli(["--class", "ts-library"], dir);
    expect(out).toMatch(/bun add -d .*typescript@6\.0\.3/);
    expect(out).toMatch(/bun add -d \S+ \S+/);
    expect(snapshot(dir).has("package.json")).toBe(false);
  });

  it("exits 2 with a usage line when --class is missing, and writes nothing", async () => {
    const dir = tempDir();
    const { code, out, err } = await cli([], dir);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("usage: webtops init --class");
    expect(err).toContain(`classes: ${PROFILES.map((profile) => profile.class).join(", ")}`);
    expect(snapshot(dir).size).toBe(0);
  });

  it("exits 2 when --class has no value", async () => {
    const dir = tempDir();
    const { code, err } = await cli(["--class"], dir);
    expect(code).toBe(2);
    expect(err).toContain("--class needs a value");
  });

  it("refuses another option as the value of --class", async () => {
    const dir = tempDir();
    const { code, err } = await cli(["--class", "--force"], dir);
    expect(code).toBe(2);
    expect(err).toContain("--class needs a value");
    expect(snapshot(dir).size).toBe(0);
  });

  it("treats a sparse argv slot as an empty option", async () => {
    const argv: string[] = [];
    argv.length = 1;
    const { code, err } = await cli(argv, tempDir());
    expect(code).toBe(2);
    expect(err).toContain('unknown option ""');
  });

  it("does not turn force on for --class=<name>", async () => {
    const dir = tempDir();
    await cli(["--class", "ts-library"], dir);
    expect((await cli(["--class=ts-library"], dir)).code).toBe(4);
  });

  it("exits 2 for an unknown class and names the launch classes", async () => {
    const { code, err } = await cli(["--class", "workspace-root"], tempDir());
    expect(code).toBe(2);
    for (const name of PROFILES.map((profile) => profile.class)) {
      expect(err).toContain(name);
    }
  });

  it("exits 2 for an unknown flag", async () => {
    const dir = tempDir();
    const { code, err } = await cli(["--class", "ts-library", "--wat"], dir);
    expect(code).toBe(2);
    expect(err).toContain("--wat");
    expect(snapshot(dir).size).toBe(0);
  });

  it("exits 4 on a second run and names the files it would overwrite on stderr", async () => {
    const dir = tempDir();
    await cli(["--class", "ts-library"], dir);
    const { code, err } = await cli(["--class", "ts-library"], dir);
    expect(code).toBe(4);
    expect(err).toContain("web-tops.yaml");
    expect(err).toContain("--force");
  });

  it("--force overwrites on a second run", async () => {
    const dir = tempDir();
    await cli(["--class", "ts-library"], dir);
    expect((await cli(["--class", "ts-library", "--force"], dir)).code).toBe(0);
  });

  it("exits 3 when the working directory cannot be written", async () => {
    const { code, err } = await cli(["--class", "ts-library"], join(tempDir(), "gone"));
    expect(code).toBe(3);
    expect(err).not.toBe("");
  });
});
