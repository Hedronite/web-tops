import ts from "typescript";
/**
 * The kit's own typed guard (WEB_TOPS.md, the RW13 bar): a computed key on a plain object must be
 * one the type system pins down. A key typed `string`, `any`, an unconstrained template string, or a
 * string index signature may name a prototype member, and is reported unless it stands inside
 * `ownValue`, which asks for the record's own entry.
 */
const FLAGS = ts.TypeFlags;
const MAP_NAMES = new Set(["Map", "ReadonlyMap", "WeakMap"]);
const hasFlag = (type, flags) => (type.flags & flags) !== 0;
const allOf = (type, one) => type.isUnion() && type.types.every(one);
const isNumeric = (type) =>
  hasFlag(type, FLAGS.Number | FLAGS.NumberLiteral) || allOf(type, isNumeric);
const isClosedLiteral = (type) =>
  hasFlag(type, FLAGS.StringLiteral | FLAGS.NumberLiteral | FLAGS.EnumLiteral) ||
  allOf(type, isClosedLiteral);
const isArrayLike = (checker, type) =>
  checker.isArrayType(type) ||
  checker.isTupleType(type) ||
  allOf(type, (one) => isArrayLike(checker, one));
const isMapLike = (checker, type) =>
  MAP_NAMES.has(type.getSymbol()?.getName()) || allOf(type, (one) => isMapLike(checker, one));
/** Whether a computed key on `objectNode` needs the own-key guard: the type does not pin the key. */
const pinnedKey = (key) => isNumeric(key) || isClosedLiteral(key);
const pinnedObject = (checker, object) =>
  isArrayLike(checker, object) || isMapLike(checker, object);
/** Whether a computed key on `objectNode` needs the own-key guard: the type does not pin the key. */
export function keyProblem(checker, objectNode, keyNode) {
  if (pinnedKey(checker.getTypeAtLocation(keyNode))) return false;
  return !pinnedObject(checker, checker.getTypeAtLocation(objectNode));
}
const isReader = (at) => {
  const callee = at.expression.getText();
  return callee === "ownValue" || callee.endsWith(".ownValue");
};
const calleeName = (callee) => (ts.isPropertyAccessExpression(callee) ? callee.name.text : "");
const isHasOwn = (at, keyText) =>
  ts.isCallExpression(at) &&
  calleeName(at.expression) === "hasOwn" &&
  at.arguments[1]?.getText() === keyText;
const conditionGuards = (condition, keyText) => {
  if (isHasOwn(condition, keyText)) return true;
  if (!ts.isBinaryExpression(condition)) return false;
  return conditionGuards(condition.left, keyText) || conditionGuards(condition.right, keyText);
};
const guardsNode = (at, keyText) =>
  (ts.isConditionalExpression(at) && conditionGuards(at.condition, keyText)) ||
  (ts.isIfStatement(at) && conditionGuards(at.expression, keyText));
/** Whether the node reads the same key the enclosing own-key check asked about. */
const guardedBy = (node, keyText) => {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (guardsNode(at, keyText)) return true;
  }
  return false;
};
const insideReader = (node) => {
  for (let at = node; at !== undefined; at = at.parent) {
    if (ts.isCallExpression(at) && isReader(at)) return true;
  }
  return false;
};
/** Whether the node stands inside a call to the kit's own-key reader, or under its own-key check. */
export function insideOwnValue(node) {
  if (insideReader(node)) return true;
  const key = node.argumentExpression ?? node.property;
  return guardedBy(node, key === undefined ? "" : key.getText());
}
const rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "A computed key on a plain object must be numeric, a closed literal union, an array index, a Map, or read inside ownValue",
    },
    schema: [],
    messages: {
      unguarded:
        "A computed key here is typed loosely and may name a prototype member; read it with ownValue (src/config/own.ts), or type the key as a closed literal union.",
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    if (services?.program === undefined) return {};
    const checker = services.program.getTypeChecker();
    const toTs = (node) => services.esTreeNodeToTSNodeMap.get(node);
    // The visitor sees the ESTree node, whose parent is not a TypeScript node; its TS node is where the
    // types and the own-key guard around it live.
    const isWrite = (node) => ts.isBinaryExpression(node.parent) && node.parent.left === node;
    const needsGuard = (node) => {
      const keyNode = node.argumentExpression;
      return keyNode !== undefined && keyProblem(checker, node.expression, keyNode);
    };
    // A write has no guard: it must go through a Map, Object.fromEntries or defineProperty.
    const shouldReport = (node) => needsGuard(node) && (isWrite(node) || !insideOwnValue(node));
    const accessAt = (node) => {
      const at = toTs(node);
      return at !== undefined && ts.isElementAccessExpression(at) ? at : undefined;
    };
    return {
      MemberExpression(node) {
        const at = node.computed ? accessAt(node) : undefined;
        if (at !== undefined && shouldReport(at))
          context.report({ node: node.property, messageId: "unguarded" });
      },
    };
  },
};

export default rule;
