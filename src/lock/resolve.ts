import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { ownValue } from "../config/own.ts";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** An installed npm package found under an ancestor `node_modules`, at its real directory. */
export interface ResolvedPackage {
  readonly name: string;
  readonly dir: string;
  readonly manifestPath: string;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly version: string | undefined;
}

/** The package and command name a gate tool resolves through its `bin` field. */
export interface BinSpec {
  readonly package: string;
  readonly bin: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validChar(part: string): boolean {
  return !part.includes("\\") && !part.includes("\0") && !part.includes(":");
}

function validLeaf(part: string): boolean {
  return part !== "" && !part.startsWith(".") && validChar(part);
}

function unscopedName(name: string): boolean {
  const parts = name.split("/");
  const first = parts[0];
  return parts.length === 1 && first !== undefined && validLeaf(first);
}

function scopedName(name: string): boolean {
  const parts = name.split("/");
  return parts.length === 2 && parts[0] !== "@" && parts.every(validLeaf);
}

/** A package name is one segment, or `@scope/name` with no traversal or separators. */
export function validPackageName(name: string): boolean {
  return name.startsWith("@") ? scopedName(name) : unscopedName(name);
}

function validBinName(name: string): boolean {
  return !name.includes("/") && validLeaf(name);
}

function hasEntry(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function canonicalDirectory(path: string): string | undefined {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

function canonicalFile(path: string): string | undefined {
  try {
    const real = realpathSync(path);
    return statSync(real).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `target` is strictly inside `root` (not `root` itself and not an ancestor or sibling prefix). */
export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** `start` and every ancestor directory up to and including the filesystem root. */
export function ancestorDirs(start: string): readonly string[] {
  const dirs: string[] = [];
  let at = start;
  while (at !== dirname(at)) {
    dirs.push(at);
    at = dirname(at);
  }
  dirs.push(at);
  return dirs;
}

function readManifest(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function versionOf(manifest: Readonly<Record<string, unknown>>): string | undefined {
  const version = manifest["version"];
  return typeof version === "string" && version !== "" ? version : undefined;
}

function manifestPathOf(dir: string): string | undefined {
  const path = canonicalFile(join(dir, "package.json"));
  return path !== undefined && isInside(dir, path) ? path : undefined;
}

function loadPackage(candidate: string, name: string): ResolvedPackage | undefined {
  const dir = canonicalDirectory(candidate);
  if (dir === undefined) return undefined;
  const manifestPath = manifestPathOf(dir);
  if (manifestPath === undefined) return undefined;
  const manifest = readManifest(manifestPath);
  if (manifest === undefined) return undefined;
  return { name, dir, manifestPath, manifest, version: versionOf(manifest) };
}

function searchAncestors(start: string, name: string): string | undefined {
  for (const ancestor of ancestorDirs(start)) {
    const candidate = join(ancestor, "node_modules", name);
    if (hasEntry(candidate)) return candidate;
  }
  return undefined;
}

/** Resolves an npm package from `cwd` upward through ancestor `node_modules` directories. */
export function resolvePackage(cwd: string, name: string): ResolvedPackage | undefined {
  const start = validPackageName(name) ? canonicalDirectory(cwd) : undefined;
  if (start === undefined) return undefined;
  const found = searchAncestors(start, name);
  return found === undefined ? undefined : loadPackage(found, name);
}

function pickBin(bin: unknown, name: string): string | undefined {
  if (typeof bin === "string") return bin;
  if (!isRecord(bin)) return undefined;
  const entry = ownValue(bin, name);
  return typeof entry === "string" ? entry : undefined;
}

function containedFile(root: string, path: string): string | undefined {
  if (isAbsolute(path)) return undefined;
  const target = canonicalFile(join(root, path));
  return target !== undefined && isInside(root, target) ? target : undefined;
}

/** Resolves a package's named `bin` executable, contained in the package's real directory. */
export function resolvePackageBin(cwd: string, spec: BinSpec): string | undefined {
  const pkg = resolvePackage(cwd, spec.package);
  if (pkg === undefined) return undefined;
  const relativeBin = pickBin(pkg.manifest["bin"], spec.bin);
  return relativeBin === undefined ? undefined : containedFile(pkg.dir, relativeBin);
}

function specifierOf(name: string, subpath: string): string | undefined {
  if (subpath === ".") return name;
  const clean = subpath.startsWith("./") ? subpath.slice(2) : subpath;
  return clean.split("/").every(validLeaf) ? `${name}/${clean}` : undefined;
}

function entryPath(manifestPath: string, specifier: string): string | undefined {
  try {
    return createRequire(manifestPath).resolve(specifier);
  } catch {
    return undefined;
  }
}

function containedEntry(root: string, path: string | undefined): string | undefined {
  const target = path === undefined ? undefined : canonicalFile(path);
  return target !== undefined && isInside(root, target) ? target : undefined;
}

/** Resolves a package entry or exported subpath, contained in the package's real directory. */
export function resolvePackageEntry(cwd: string, name: string, subpath = "."): string | undefined {
  const pkg = resolvePackage(cwd, name);
  if (pkg === undefined) return undefined;
  const specifier = specifierOf(pkg.name, subpath);
  if (specifier === undefined) return undefined;
  return containedEntry(pkg.dir, entryPath(pkg.manifestPath, specifier));
}

function linkTarget(link: string): string | undefined {
  try {
    if (!lstatSync(link).isSymbolicLink()) return link;
    return resolve(dirname(link), readlinkSync(link));
  } catch {
    return undefined;
  }
}

function scopedOrPlain(parts: readonly string[]): string {
  const first = String(parts[0]);
  return first.startsWith("@") ? `${first}/${String(parts[1])}` : first;
}

function packageOfTarget(nodeModules: string, target: string): string | undefined {
  const name = scopedOrPlain(relative(nodeModules, target).split(sep));
  return validPackageName(name) ? name : undefined;
}

function linkedTarget(nodeModules: string, target: string, real: string): string | undefined {
  const name = packageOfTarget(nodeModules, target);
  const root = name === undefined ? undefined : canonicalDirectory(join(nodeModules, name));
  return root !== undefined && isInside(root, real) ? real : undefined;
}

interface LinkedFile {
  readonly target: string;
  readonly real: string;
}

function linkedPair(link: string): LinkedFile | undefined {
  const target = linkTarget(link);
  if (target === undefined) return undefined;
  const real = canonicalFile(link);
  return real === undefined ? undefined : { target, real };
}

function binTarget(binDir: string, link: string): string | undefined {
  const pair = linkedPair(link);
  if (pair === undefined) return undefined;
  return pair.target === link ? pair.real : linkedTarget(dirname(binDir), pair.target, pair.real);
}

function searchBin(start: string, binName: string): string | undefined {
  for (const ancestor of ancestorDirs(start)) {
    const binDir = join(ancestor, "node_modules", ".bin");
    const link = join(binDir, binName);
    if (hasEntry(link)) return binTarget(binDir, link);
  }
  return undefined;
}

/** Resolves an executable in an ancestor `node_modules/.bin`, following its link to its real file. */
export function resolveBin(cwd: string, binName: string): string | undefined {
  const start = validBinName(binName) ? canonicalDirectory(cwd) : undefined;
  if (start === undefined) return undefined;
  return searchBin(start, binName);
}
