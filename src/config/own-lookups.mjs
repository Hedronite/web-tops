import ts from "typescript";
/**
 * The kit's own typed guard: a computed key on a plain object must be one the type system pins down. A
 * key typed `string`, `any`, an unconstrained template string, or a string index signature may name a
 * prototype member, and is reported unless it is the read inside the kit's own ownValue, which asks for
 * the record's own entry.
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
/** The one module whose body is the guard: src/config/own.ts, where ownValue reads the own entry. */
const OWNER = "src/config/own.ts";
const isOwnValueFunction = (at) =>
  ts.isFunctionDeclaration(at) && at.name?.getText() === "ownValue";
const isOwnValueVariable = (at) => ts.isVariableDeclaration(at) && at.name.getText() === "ownValue";
const namedOwnValue = (at) => isOwnValueFunction(at) || isOwnValueVariable(at);
const inOwnValue = (node) => {
  if (!node.getSourceFile().fileName.endsWith(OWNER)) return false;
  return ancestors(node).some(namedOwnValue);
};
/** A node and every ancestor, which TypeScript gives as a parent chain. */
const ancestors = (node) => {
  const all = [];
  for (let at = node; at !== undefined; at = at.parent) all.push(at);
  return all;
};
/** The `Object.hasOwn(<object>, <key>)` calls conjoined by `&&`, and nothing else. */
const conjuncts = (condition) =>
  ts.isBinaryExpression(condition) &&
  condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ? [...conjuncts(condition.left), ...conjuncts(condition.right)]
    : [condition];
const isNative = (at, name) =>
  ts.isPropertyAccessExpression(at) &&
  at.expression.getText() === "Object" &&
  at.name.text === name;
const isObjectCall = (at, name) =>
  ts.isCallExpression(at) && isNative(at.expression, name) && at.arguments.length === 2;
const argumentsMatch = (at, access) =>
  at.arguments[0]?.getText() === access.expression.getText() &&
  at.arguments[1]?.getText() === access.argumentExpression.getText();
const isHasOwnFor = (at, access) => isObjectCall(at, "hasOwn") && argumentsMatch(at, access);
const isGuard = (at) => ts.isConditionalExpression(at) || ts.isIfStatement(at);
const branchOf = (at) => (ts.isConditionalExpression(at) ? at.whenTrue : at.thenStatement);
const conditionOf = (at) => (ts.isConditionalExpression(at) ? at.condition : at.expression);
const holds = (access, node) =>
  access.getStart() >= node.getStart() && access.getEnd() <= node.getEnd();
/** Whether the access is in the true arm of a conditional whose `&&`s include its own hasOwn. */
const guardsInBranch = (at, access) =>
  holds(access, branchOf(at)) && conjuncts(conditionOf(at)).some((one) => isHasOwnFor(one, access));
const guardedBy = (node) =>
  ancestors(node.parent)
    .filter(isGuard)
    .some((at) => guardsInBranch(at, node));
/**
 * Whether the read stands inside the kit's ownValue, or in the taken branch of its own
 * `Object.hasOwn(object, key)` check on the same object and key. Nothing else is exempt: a check on
 * another object, `||`, or the else branch leaves the read flagged.
 */
export function insideOwnValue(node) {
  return inOwnValue(node) || guardedBy(node);
}
const rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "A computed key on a plain object must be numeric, a closed literal union, an array index, a Map, or the own-entry read inside ownValue (src/config/own.ts)",
    },
    schema: [],
    messages: {
      unguarded:
        "A computed key here is typed loosely and may name a prototype member; read it with ownValue (src/config/own.ts), or type the key as a closed literal union",
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    if (services?.program === undefined) return {};
    const checker = services.program.getTypeChecker();
    const toTs = (node) => services.esTreeNodeToTSNodeMap.get(node);
    const needsGuard = (node) => {
      const keyNode = node.argumentExpression;
      return keyNode !== undefined && keyProblem(checker, node.expression, keyNode);
    };
    // Every read and write is reported; only the ownEntry read inside ownValue stands unguarded.
    const shouldReport = (node) => needsGuard(node) && !insideOwnValue(node);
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
