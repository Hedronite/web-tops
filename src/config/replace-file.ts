import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Puts `text` at `path` by writing a new file beside it and renaming that over it, so the write goes through no link
 * and into no file another name shares. The new file is opened exclusively under a name of its own: a link waiting at a
 * name someone could guess is never followed.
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
