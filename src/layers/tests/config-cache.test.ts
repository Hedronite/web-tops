import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../../gate/test-support-timeouts.ts";
import { writeKitConfig } from "./index.ts";
import { writeShardConfig } from "./shard-config.ts";
import { realProject, type Project } from "./testkit.ts";

const projects: Project[] = [];

afterEach(() => {
  for (const item of projects.splice(0)) item.project.cleanup();
});

function real(files: Record<string, string> = {}): Project {
  const item = realProject(files);
  projects.push(item);
  return item;
}

describe("the kit's config keeps an isolated module cache", () => {
  it("sets an isolated module cache path that overrides the project's own", () => {
    const item = real({
      "vitest.config.ts":
        'export default { test: { fsModuleCachePath: "node_modules/.vitest-cache" } };\n',
    });
    const directory = join(item.outDir, "tests");
    mkdirSync(directory, { recursive: true });
    const own = readFileSync(writeKitConfig(item.project.dir, directory), "utf8");
    const cache = join(directory, "module-cache");
    expect(own).toContain(`const cachePath = ${JSON.stringify(cache)};`);
    expect(own).toContain("fsModuleCachePath: cachePath");
    expect(own).not.toContain("node_modules/.vitest-cache");
    const none = real();
    const noneDir = join(none.outDir, "tests");
    mkdirSync(noneDir, { recursive: true });
    const bare = readFileSync(writeKitConfig(none.project.dir, noneDir), "utf8");
    expect(bare).toBe(
      `export default { test: { fsModuleCachePath: ${JSON.stringify(join(noneDir, "module-cache"))} } };\n`,
    );
  });

  it(
    "propagates fsModuleCachePath through the shard config and overrides the project's own",
    () => {
      const item = real({
        "vitest.config.mjs":
          'export default { test: { fsModuleCachePath: "node_modules/.vitest-cache" } };\n',
      });
      const directory = join(item.outDir, "cache");
      mkdirSync(directory, { recursive: true });
      const list = join(directory, "files.json");
      writeFileSync(list, JSON.stringify(["src/a.test.ts"]));
      const base = writeKitConfig(item.project.dir, directory);
      const shard = writeShardConfig(item.project.dir, directory, list);
      const script = [
        `const { default: load } = await import(${JSON.stringify(pathToFileURL(shard).href)});`,
        'const { test } = await load({ command: "serve", mode: "test" });',
        "console.log(JSON.stringify({ cache: test.fsModuleCachePath }));",
      ].join("\n");
      const run = spawnSync("node", ["--input-type=module", "-e", script], {
        cwd: item.project.dir,
        encoding: "utf8",
        timeout: REAL_TOOL_TIMEOUT,
      });
      expect(run.stderr).toBe("");
      expect(JSON.parse(run.stdout)).toMatchObject({
        cache: join(directory, "module-cache"),
      });
      expect(readFileSync(base, "utf8")).toContain(JSON.stringify(join(directory, "module-cache")));
    },
    REAL_TOOL_TIMEOUT,
  );
});
