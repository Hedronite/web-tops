import type * as ts from "typescript";
/** Whether a computed key on `objectNode` needs the own-key guard: the type does not pin the key. */
export function keyProblem(checker: ts.TypeChecker, objectNode: ts.Node, keyNode: ts.Node): boolean;
/** Whether the node stands inside a call to the kit's own-key reader. */
export function insideOwnValue(node: ts.Node): boolean;
declare const rule: unknown;
export default rule;
