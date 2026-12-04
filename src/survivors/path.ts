import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type LedgerPath =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string };

/** Files the kit reads or the project owns: a ledger written over one of them would destroy it. */
const PROTECTED = ["web-tops.yaml", "web-tops.lock", "package.json"];

/**
 * The spelling two paths are compared in. A file system may open one file under names that differ in case, including
 * letters that only fold to an ASCII one (U+017F, the long s), or in Unicode normalization (U+212A, the Kelvin sign,
 * decomposes to K). Folding on every host refuses, on a case-sensitive one, a name that would be a file of its own:
 * that is the safe side, and the answer is the same everywhere.
 */
const fold = (path: string): string => path.normalize("NFD").toUpperCase();

function escapes(from: string, to: string): boolean {
  const inside = relative(from, to);
  return inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
}

/** The nearest part of the path that exists, walking up. The root of the file system always does. */
function existingAncestor(path: string): string {
  let current = path;
  while (!existsSync(current)) current = dirname(current);
  return current;
}

/** Why a file at this path cannot be the ledger, when it exists: a symlink, or not a regular file. */
function badTarget(resolved: string): string | undefined {
  if (!existsSync(resolved)) return undefined;
  const info = lstatSync(resolved);
  if (info.isSymbolicLink()) return "is a symbolic link";
  return info.isFile() ? undefined : "is not a regular file";
}

const isInside = (base: string, target: string): boolean =>
  target === base || !escapes(base, target);

/** The real path of something that exists, else the path as given. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Where a path lands: the symbolic links in the part of it that exists followed, the rest as written. */
function realPlace(path: string): string {
  const there = existingAncestor(path);
  return join(realOf(there), relative(there, path));
}

/** A protected file's places: its name in the project, and where a link takes that name. */
const placesOf = (root: string, name: string): string[] => [
  join(root, name),
  realPlace(join(root, name)),
];

/** Whether the path lands on a place of a protected file. */
function isProtected(directory: string, resolved: string): boolean {
  const root = realPlace(directory);
  const places = PROTECTED.flatMap((name) => placesOf(root, name)).map(fold);
  return places.includes(fold(realPlace(resolved)));
}

/** Whether the part of the path that exists leads out of the project through a symlink. A project that is not there leads nowhere. */
const leavesProject = (directory: string, resolved: string): boolean =>
  existsSync(directory) && !isInside(realOf(directory), realOf(existingAncestor(resolved)));

type Check = (directory: string, resolved: string) => string | undefined;

/** The reasons a path cannot be the ledger, in the order they are looked for. */
const CHECKS: readonly Check[] = [
  (directory, resolved) =>
    escapes(directory, resolved) ? "must name a file inside the project" : undefined,
  (directory, resolved) =>
    isProtected(directory, resolved)
      ? `names a file the kit must not overwrite (${PROTECTED.join(", ")})`
      : undefined,
  (directory, resolved) =>
    leavesProject(directory, resolved)
      ? "leads out of the project through a symbolic link"
      : undefined,
  (_directory, resolved) => badTarget(resolved),
];

function refusal(directory: string, resolved: string): string | undefined {
  for (const check of CHECKS) {
    const message = check(directory, resolved);
    if (message !== undefined) return message;
  }
  return undefined;
}

/**
 * Where `gates.mutation.ledger` lands: a regular file (or none yet) inside the project directory, not
 * one of the kit's own files, and not reached through a symbolic link that leaves the project, nor itself
 * a link (the survivor ledger is written by `survivors explain`, so it follows the report path's rules).
 */
export function resolveLedgerPath(directory: string, path: string): LedgerPath {
  const resolved = resolve(directory, path);
  const message = refusal(directory, resolved);
  return message === undefined
    ? { ok: true, path: resolved }
    : { ok: false, message: `ledger "${path}" ${message}` };
}
