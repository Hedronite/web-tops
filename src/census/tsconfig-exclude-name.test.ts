import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { tsconfigHits } from "./tsconfig.ts";

const root = resolve(import.meta.dirname, "../..");
const made: string[] = [];

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A project under the repo's ignored `tmp/`, so the project's own TypeScript resolves from the kit's `node_modules`. */
function project(config: unknown, sources: readonly string[]): string {
  mkdirSync(join(root, "tmp"), { recursive: true });
  const dir = mkdtempSync(join(root, "tmp", "wt-census-name-"));
  made.push(dir);
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(config));
  for (const name of sources) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), "export {};\n");
  }
  return dir;
}

const hits = (config: unknown, sources: readonly string[]): string[] => {
  const read = tsconfigHits(project(config, sources), new Set(sources));
  return read.ok ? read.hits.map((hit) => hit.file) : [`FAILED: ${read.message}`];
};

describe("tsconfigHits lists what include selects with nothing excluded", () => {
  // The listing once excluded a list of its own, and a project excluding the same name would have lost the hit.
  it.each(["Stryker was here", "none", "false"])(
    "so a folder called %s that exclude leaves out is still counted",
    (folder) => {
      const config = { include: ["**/*"], exclude: [folder] };
      expect(hits(config, ["src/a.ts", `${folder}/b.ts`])).toEqual([`${folder}/b.ts`]);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "including the output folder TypeScript leaves out when a config names no exclude",
    () => {
      const config = { include: ["**/*"], compilerOptions: { outDir: "dist" } };
      expect(hits(config, ["src/a.ts", "dist/b.ts"])).toEqual(["dist/b.ts"]);
    },
    REAL_TOOL_TIMEOUT,
  );
});
