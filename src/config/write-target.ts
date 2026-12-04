import { existsSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/**
 * The one guard for a place a user or a config names and the kit then writes to: it must not be, fold to, or link to
 * a file the kit reads or the project owns, since writing there would destroy it. The survivor ledger, `report.path`
 * and the baseline all ask here.
 */
const PROTECTED = ["web-tops.yaml", "web-tops.lock", "package.json"];

/**
 * The spelling two paths are compared in. A file system may open one file under names that differ in case, including
 * letters that only fold to an ASCII one (U+017F, the long s), or in Unicode normalization (U+212A, the Kelvin sign,
 * decomposes to K). The fold is ours, not the file system's or the runtime's, so the answer is the same everywhere:
 * on a case-sensitive host it also refuses a name that would be a file of its own, which is the safe side.
 */
const fold = (path: string): string => path.normalize("NFD").toUpperCase();

/** The nearest part of the path that exists, walking up. The root of the file system always does. */
export function existingAncestor(path: string): string {
  let current = path;
  while (!existsSync(current)) current = dirname(current);
  return current;
}

/** The real path of something that exists, else the path as given. */
export function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Where a symbolic link points, as an absolute path; "" for a path that is no link. */
function linkTarget(path: string): string {
  try {
    return resolve(dirname(path), readlinkSync(path));
  } catch {
    return "";
  }
}

/**
 * The longest chain of links followed. A system opening a path gives up before this many (ELOOP), so a longer chain,
 * or a loop, cannot be written through.
 */
const LINK_HOPS = 40;

/** The path with its first link that is not yet followed replaced by where the link points; itself when it has none. */
function followOne(path: string): string {
  const there = existingAncestor(path);
  const beyond = relative(there, path).split(sep);
  // Splitting always gives one part at least, "" for a path that exists.
  const next = join(realOf(there), String(beyond.shift()));
  const target = linkTarget(next);
  return join(target === "" ? next : target, ...beyond);
}

/** Where a path lands: links followed, a link whose target is not there yet included, and the rest as written. */
const landed = (path: string): string =>
  Array.from({ length: LINK_HOPS }).reduce<string>((at) => followOne(at), path);

/** A protected file's places: its name in the project, and where a link takes that name. */
const placesOf = (root: string, name: string): string[] => [
  join(root, name),
  landed(join(root, name)),
];

/**
 * Why `resolved` may not be written in the project at `directory`, or undefined when it may. Neither the protected
 * file nor the target need exist yet.
 */
export function writeTargetProblem(directory: string, resolved: string): string | undefined {
  const root = landed(directory);
  const places = PROTECTED.flatMap((name) => placesOf(root, name)).map(fold);
  return places.includes(fold(landed(resolved)))
    ? `names a file the kit must not overwrite (${PROTECTED.join(", ")})`
    : undefined;
}
