import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolvePackage } from "../../lock/resolve.ts";

/** The gate's own config, which the shard's config sits beside and imports. */
const KIT_CONFIG = "./vitest.config.mjs";

/** Where `vitest/node` is, resolved as the installed Vitest resolves itself; the bare name for a hoisted install. */
export function vitestNodeUrl(cwd: string): string {
  const vitest = resolvePackage(cwd, "vitest");
  if (vitest === undefined) return "vitest/node";
  try {
    return pathToFileURL(createRequire(vitest.manifestPath).resolve("vitest/node")).href;
  } catch {
    return "vitest/node";
  }
}

/**
 * The config of one shard's run: the gate's own Vitest config with a sequencer that runs only the files the gate
 * assigned. It filters in `sort`, which Vitest always calls, so Vitest's own `--shard` split is never used. A
 * shuffled run orders the files by a digest of the seed and the path, so a seed replays; a sequencer of the
 * project's own still orders them.
 */
function shardConfig(node: string, list: string): string {
  return [
    'import { createHash } from "node:crypto";',
    'import { readFileSync } from "node:fs";',
    'import { relative, sep } from "node:path";',
    `import base from "${KIT_CONFIG}";`,
    `const vitestNode = ${JSON.stringify(node)};`,
    `const list = ${JSON.stringify(list)};`,
    "const { BaseSequencer } = await import(/* @vite-ignore */ vitestNode);",
    'const named = (spec) => relative(process.cwd(), spec.moduleId).split(sep).join("/");',
    "const assigned = (Own) => class extends (Own ?? BaseSequencer) {",
    "  async sort(specs) {",
    '    const mine = new Set(JSON.parse(readFileSync(list, "utf8")));',
    "    const kept = specs.filter((spec) => mine.has(named(spec)));",
    "    const { shuffle, seed } = this.ctx.config.sequence;",
    "    if (Own || !shuffle) return super.sort(kept);",
    '    const key = (spec) => createHash("sha256").update(`${seed} ${named(spec)}`).digest("hex");',
    "    return kept.sort((a, b) => key(a).localeCompare(key(b)));",
    "  }",
    "};",
    "export default async function config(env) {",
    '  const own = typeof base === "function" ? await base(env) : base;',
    "  const sequence = { ...own.test?.sequence, sequencer: assigned(own.test?.sequence?.sequencer) };",
    "  return { ...own, test: { ...own.test, sequence } };",
    "}",
    "",
  ].join("\n");
}

/** Writes the shard's config beside the gate's own, which it imports, and returns its path. */
export function writeShardConfig(cwd: string, directory: string, list: string): string {
  const path = join(directory, "vitest.shard.config.mjs");
  writeFileSync(path, shardConfig(vitestNodeUrl(cwd), list));
  return path;
}
