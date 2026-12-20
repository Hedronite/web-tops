/** A configured relative path glob, refusing absolute paths and parent-directory escapes. */

interface Piece {
  readonly values: readonly string[];
  readonly next: number;
}

function nesting(char: string, open: string, close: string): number {
  if (char === open) return 1;
  return char === close ? -1 : 0;
}

/** The index of the bracket that closes the one at `at`, or -1 when it is never closed. */
function closing(glob: string, at: number, open: string, close: string): number {
  let depth = 1;
  let index = at + 1;
  for (const char of glob.slice(at + 1)) {
    depth += nesting(char, open, close);
    if (depth === 0) return index;
    index += char.length;
  }
  return -1;
}

function pushOpen(stack: string[], char: string): void {
  if (char === "{") stack.push("}");
  else if (char === "(") stack.push(")");
}

function popClose(stack: string[], char: string): void {
  if (stack.at(-1) === char) stack.pop();
}

function stackChange(stack: string[], char: string): void {
  pushOpen(stack, char);
  popClose(stack, char);
}

const atTop = (char: string, stack: readonly string[], delimiter: string): boolean =>
  stack.length === 0 && char === delimiter;

/** Splits a group body at the delimiter outside nested braces and parentheses. */
function splitAlternatives(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  const stack: string[] = [];
  let start = 0;
  let index = 0;
  for (const char of text) {
    stackChange(stack, char);
    if (atTop(char, stack, delimiter)) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
    index += char.length;
  }
  parts.push(text.slice(start));
  return parts;
}

function literalPiece(glob: string, at: number): Piece {
  return { values: [glob.charAt(at)], next: at + 1 };
}

function groupPiece(parts: readonly string[], next: number, limit: number): Piece | undefined {
  const values = Array.of<string>();
  for (const part of parts) {
    const expanded = expandGlob(part, limit);
    if (expanded === undefined) return undefined;
    values.push(...expanded);
  }
  return { values, next };
}

function bracePiece(glob: string, at: number, limit: number): Piece | undefined {
  const end = closing(glob, at, "{", "}");
  if (end === -1) return literalPiece(glob, at);
  return groupPiece(splitAlternatives(glob.slice(at + 1, end), ","), end + 1, limit);
}

function optionalPiece(glob: string, at: number, limit: number): Piece | undefined {
  if (!glob.startsWith("?(", at)) return undefined;
  const end = closing(glob, at + 1, "(", ")");
  if (end === -1) return undefined;
  const parts = splitAlternatives(glob.slice(at + 2, end), "|");
  parts.unshift(String());
  return groupPiece(parts, end + 1, limit);
}

function pieceAt(glob: string, at: number, limit: number): Piece | undefined {
  const optional = optionalPiece(glob, at, limit);
  if (optional !== undefined) return optional;
  return glob.charAt(at) === "{" ? bracePiece(glob, at, limit) : literalPiece(glob, at);
}

function growGlob(
  values: readonly string[],
  glob: string,
  at: number,
  limit: number,
): { readonly values: string[]; readonly next: number } | undefined {
  const piece = pieceAt(glob, at, limit);
  if (piece === undefined || values.length > limit / piece.values.length) return undefined;
  return {
    values: values.flatMap((prefix) => piece.values.map((value) => prefix + value)),
    next: piece.next,
  };
}

function expandGlob(glob: string, limit: number): string[] | undefined {
  let values = [""];
  let at = 0;
  while (glob.charAt(at) !== "") {
    const grown = growGlob(values, glob, at, limit);
    if (grown === undefined) return undefined;
    values = grown.values;
    at = grown.next;
  }
  return values;
}

function pathEscapes(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:/u.test(path) || path.split("/").includes("..");
}

/** Why `glob` is not a relative glob that stays inside the project, or undefined when it is. */
export function relativeGlobProblem(glob: string): string | undefined {
  if (glob.includes("\\")) {
    return "must stay inside the project: no absolute path, backslash or .. segment";
  }
  const paths = expandGlob(glob, 64);
  if (paths === undefined) return "has too many alternatives to check for path escapes";
  return paths.some(pathEscapes)
    ? "must stay inside the project: no absolute path, backslash or .. segment"
    : undefined;
}
