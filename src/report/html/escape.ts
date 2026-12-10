/** The characters HTML reads as markup, escaped once: a value from a project is text, never a tag or an attribute end. */
const NAMED: ReadonlyMap<string, string> = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);
/**
 * A value taken from a project - a selector, a route, a token name, a reason - as inert text. Both quote characters are
 * escaped, so the same function serves element text and a quoted attribute value, and nothing it returns can open a tag.
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (found) => NAMED.get(found) ?? found);
}
