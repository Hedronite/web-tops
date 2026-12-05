import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Puts `text` at `path` by writing a new file beside it, opened exclusively under a random name, and renaming that over
 * it, so no write goes through a link or hard link at the target's own name or at the temporary one. A parent folder
 * swapped for a link after the caller's check is still followed; that needs a concurrent writer with write access to
 * the project.
 */
export function replaceFile(path: string, text: string, token: () => string = randomUUID): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${basename(path)}.${token()}.tmp`);
  const handle = openSync(temporary, "wx");
  try {
    writeFileSync(handle, text);
    renameSync(temporary, path);
  } finally {
    closeSync(handle);
    rmSync(temporary, { force: true });
  }
}
