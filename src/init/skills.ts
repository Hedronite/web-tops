import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Bundled agent skills shipped with `@hedronite/web-tops` and installed by `webtops init --skills`. */
export const SKILL_NAMES = ["webtops-gate", "webtops-adopt", "webtops-review"] as const;

const SKILLS_DIR = join(import.meta.dirname, "..", "..", "skills");

function readSkill(name: string): readonly (readonly [string, string])[] {
  return ["SKILL.md", `${name}.nu`].map((file) => [
    `.agents/skills/${name}/${file}`,
    readFileSync(join(SKILLS_DIR, name, file), "utf8"),
  ]);
}

/** Returns `[".agents/skills/<name>/<file>", contents]` pairs for every bundled skill. */
export function skillFiles(): readonly (readonly [string, string])[] {
  return SKILL_NAMES.flatMap(readSkill);
}
