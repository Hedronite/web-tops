import { existsSync, lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * The one guard for a place a user or a config names and the kit then writes to (the survivor ledger, `report.path` and
 * the baseline): where the path lands must be inside the project; it must not be, fold to, link to, or share its file
 * with a file the kit reads or the project owns, since writing there would destroy it; and what is there must be a
 * regular file, or nothing.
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
function existingAncestor(path: string): string {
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

const OUTSIDE = "must name a file inside the project";
const LEAVES = "leads out of the project through a symbolic link";
const KEPT = `names a file the kit must not overwrite (${PROTECTED.join(", ")})`;

/** The directory itself, above it, or elsewhere. */
function escapes(from: string, to: string): boolean {
  const inside = relative(from, to);
  return inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
}

interface Target {
  readonly directory: string;
  readonly resolved: string;
  /** The project, with its links followed. */
  readonly root: string;
  readonly outside: string;
}

/** The path with the links of the part that exists followed: a walk that gave up in a loop ends on an unresolved spelling. */
function settled(path: string): string {
  const there = existingAncestor(path);
  return join(realOf(there), relative(there, path));
}

/** Judged by where the path lands, however it is spelled; the words say whether the spelling already left. */
function containment({ directory, resolved, root, outside }: Target): string | undefined {
  if (!escapes(root, settled(landed(resolved)))) return undefined;
  return escapes(directory, resolved) ? outside : LEAVES;
}

/** The path lands on a protected file's name, whether or not that file is there yet. */
function protectedName({ resolved, root }: Target): boolean {
  const places = PROTECTED.flatMap((name) => placesOf(root, name)).map(fold);
  return places.includes(fold(landed(resolved)));
}

/** The device and inode of what is at a path, links followed; "" where there is nothing. */
function identityOf(path: string): string {
  if (!existsSync(path)) return "";
  const found = statSync(path);
  return `${String(found.dev)}:${String(found.ino)}`;
}

/** The path is another name of a protected file: a hard link, which no name check sees. */
function protectedFile({ resolved, root }: Target): boolean {
  const own = identityOf(resolved);
  return own !== "" && PROTECTED.some((name) => identityOf(join(root, name)) === own);
}

/** What is there must be a regular file. A link to an absent file counts as nothing there. */
function badKind({ resolved }: Target): string | undefined {
  if (!existsSync(resolved)) return undefined;
  const info = lstatSync(resolved);
  if (info.isSymbolicLink()) return "is a symbolic link";
  return info.isFile() ? undefined : "is not a regular file";
}

type Check = (target: Target) => string | undefined;

/** The reasons in the order they are looked for: a path written as leaving is said to leave before anything else. */
const CHECKS: readonly Check[] = [
  (target) => (containment(target) === target.outside ? target.outside : undefined),
  (target) => (protectedName(target) ? KEPT : undefined),
  containment,
  (target) => (protectedFile(target) ? KEPT : undefined),
  badKind,
];

/**
 * Why `resolved` may not be written in the project at `directory`, or undefined when it may. Neither a protected
 * file nor the target need exist yet. `outside` is what the caller calls a path written outside the project.
 */
export function writeTargetProblem(
  directory: string,
  resolved: string,
  outside: string = OUTSIDE,
): string | undefined {
  const target: Target = { directory, resolved, root: landed(directory), outside };
  for (const check of CHECKS) {
    const problem = check(target);
    if (problem !== undefined) return problem;
  }
  return undefined;
}
