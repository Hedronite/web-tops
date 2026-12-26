// The dependency-cruiser preset behind `@hedronite/web-tops/depcruise` (WEB_TOPS.md sections 3.1 and 8.2).
// W-16: no import cycles.
// W-17: no deep imports into another package's internals; imports go through `exports`. The
// resolver reads each package's `exports`, so an import through a path it does not expose cannot be
// resolved and fails at no-unresolvable. A rule on the resolved path would flag every normal import,
// because a package's own types resolve into its dist.
// W-19: optional peers declared in package.json peerDependenciesMeta.<pkg>.optional === true are
// imported only from adapter entries, the only places that may need them (WEB_TOPS.md section 8.2).
const proc = globalThis.process;
const { readFileSync } = proc.getBuiltinModule("node:fs");
const { join } = proc.getBuiltinModule("node:path");

const escapeRe = (name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const isRecord = (value) => typeof value === "object" && value !== null;
const isOptionalEntry = (entry) => isRecord(entry) && entry.optional === true;

function optionalKeys(meta) {
  if (!isRecord(meta)) return [];
  return Object.entries(meta)
    .filter(([, entry]) => isOptionalEntry(entry))
    .map(([name]) => name);
}

function readOptionalPeers() {
  try {
    const raw = JSON.parse(readFileSync(join(proc.cwd(), "package.json"), "utf8"));
    return isRecord(raw) ? optionalKeys(raw.peerDependenciesMeta) : [];
  } catch {
    return [];
  }
}

const optionalPeers = readOptionalPeers();
const baseAllow = ["react", "react-dom", "three", "@react-three", "adapters"];
const peerAllow = optionalPeers.flatMap((name) => {
  const parts = [escapeRe(name)];
  if (name.startsWith("@") && name.includes("/")) {
    parts.push(escapeRe(name.slice(0, name.indexOf("/"))));
  }
  return parts;
});
const fromPathNot = `(^|/)(${[...new Set([...baseAllow, ...peerAllow])].join("|")})(/|\\.[cm]?[jt]sx?$)`;
const toPath =
  optionalPeers.length > 0
    ? `(^|/)node_modules/(${optionalPeers.map(escapeRe).join("|")})(/|$)`
    : "(?!)";

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      comment: "W-16: no import cycles.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-unresolvable",
      comment: "W-17: an unresolvable import is broken, deep ones too.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "no-optional-peer-import",
      comment:
        "W-19: an optional peer (peerDependenciesMeta.<pkg>.optional === true) is imported only from an adapter entry.",
      severity: "error",
      from: {
        path: "^(?!\\.\\./|/)",
        pathNot: fromPathNot,
      },
      to: {
        dependencyTypes: ["npm-peer"],
        path: toPath,
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules|(^|/)(\\.\\./)+((packages|tools)/)?[^/]+/dist(/|$)",
    },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
  },
};
