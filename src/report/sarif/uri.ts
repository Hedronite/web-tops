/** Matches POSIX root paths (`/foo`) or Windows drive roots (`C:/foo`). */
const ABSOLUTE_PATH = /^\/|^[A-Za-z]:\//u;

/** Matches common local POSIX and Windows absolute path fragments inside messages. */
const POSIX_LOCAL_PATH = /(?:\/Users|\/home|\/tmp|\/var|\/opt|\/private)\/[^\s"':;,)]+/gu;
const WINDOWS_LOCAL_PATH = /[A-Za-z]:\\[^\s"':;,)]+/gu;

function normalizeSlashes(raw: string): string {
  let clean = raw.replaceAll("\\", "/");
  while (clean.startsWith("./")) clean = clean.slice(2);
  return clean;
}

function isSafeRelative(path: string): boolean {
  if (path === "" || ABSOLUTE_PATH.test(path)) return false;
  return !path.split("/").includes("..");
}

function prefixRoot(file: string, root: string): string {
  return file === root || file.startsWith(`${root}/`) ? file : `${root}/${file}`;
}

function withMemberRoot(file: string, memberRoot?: string): string {
  if (memberRoot === undefined || memberRoot === ".") return file;
  const root = normalizeSlashes(memberRoot).replace(/\/+$/u, "");
  return isSafeRelative(root) ? prefixRoot(file, root) : file;
}

/**
 * Converts a finding's file path to a repo-relative POSIX URI suitable for SARIF or Markdown.
 * Returns undefined for null, empty, absolute, or parent-traversal paths so local paths never leak.
 */
export function sanitizeUri(file: string | null, memberRoot?: string): string | undefined {
  if (file === null) return undefined;
  const clean = normalizeSlashes(file.trim());
  if (!isSafeRelative(clean)) return undefined;
  return withMemberRoot(clean, memberRoot);
}

/** Redacts local absolute filesystem paths from diagnostic message text. */
export function scrubText(text: string): string {
  return text.replace(POSIX_LOCAL_PATH, "<path>").replace(WINDOWS_LOCAL_PATH, "<path>");
}
