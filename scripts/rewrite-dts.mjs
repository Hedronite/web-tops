// Rewrite relative .ts specifiers in emitted declarations to .js for published dist/config.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { join } from "node:path";

const dir = process.argv[2] ?? "dist/config";
for (const name of readdirSync(dir)) {
  if (!name.endsWith(".d.ts")) continue;
  const path = join(dir, name);
  const before = readFileSync(path, "utf8");
  const after = before.replace(
    /(\bfrom\s+|\bimport\s*\(\s*)(["'])(\.\.?\/[^"']+)\.ts\2/g,
    (_all, lead, quote, target) => `${lead}${quote}${target}.js${quote}`,
  );
  if (after !== before) writeFileSync(path, after);
}
