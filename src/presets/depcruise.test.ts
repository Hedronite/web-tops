import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A package that declares `react` as a peer, with `react` installed, and these files under src. */
function peerPackage(files: Readonly<Record<string, string>>, peer = "react"): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-depcruise-"));
  made.push(dir);
  const all: Record<string, string> = {
    "package.json": JSON.stringify({
      name: "probe",
      type: "module",
      peerDependencies: { [peer]: "*" },
      peerDependenciesMeta: { [peer]: { optional: true } },
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "preserve", moduleResolution: "bundler", noEmit: true },
      include: ["src"],
    }),
    [`node_modules/${peer}/package.json`]: JSON.stringify({ name: peer, main: "index.js" }),
    [`node_modules/${peer}/index.js`]: "module.exports = {};\n",
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  symlinkSync(join(ROOT, "node_modules", "typescript"), join(dir, "node_modules", "typescript"));
  return dir;
}

function cruise(dir: string): { status: number | null; output: string } {
  const bin = join(ROOT, "node_modules", ".bin", "depcruise");
  const config = join(ROOT, "src", "presets", "depcruise.cjs");
  const result = spawnSync(bin, ["--config", config, "src"], { cwd: dir, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** A workspace member at tools/app with a sibling package at packages/lib whose dist imports an optional peer. */
function workspacePackage(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "wt-depcruise-ws-"));
  made.push(root);
  const app = join(root, "tools", "app");
  const all: Record<string, string> = {
    "tools/app/package.json": JSON.stringify({
      name: "app",
      type: "module",
      peerDependencies: { three: "*", react: "*" },
      peerDependenciesMeta: { three: { optional: true }, react: { optional: true } },
    }),
    "tools/app/tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "preserve",
        moduleResolution: "bundler",
        noEmit: true,
        allowJs: true,
      },
      include: ["src"],
    }),
    "packages/lib/package.json": JSON.stringify({
      name: "lib",
      type: "module",
      main: "dist/index.js",
      peerDependencies: { three: "*" },
      peerDependenciesMeta: { three: { optional: true } },
    }),
    "packages/lib/dist/index.js":
      'import * as three from "three";\nimport { gone } from "./gone.js";\nexport const v = [three, gone];\n',
    "node_modules/three/package.json": JSON.stringify({ name: "three", main: "index.js" }),
    "node_modules/three/index.js": "module.exports = {};\n",
    "node_modules/react/package.json": JSON.stringify({ name: "react", main: "index.js" }),
    "node_modules/react/index.js": "module.exports = {};\n",
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(join(app, "node_modules"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules", "typescript"), join(app, "node_modules", "typescript"));
  return app;
}

const IMPORT = 'import * as peer from "react";\nexport const value = peer;\n';
const NAME = "no-optional-peer-import";

/** Real processes only: no mutant of a mutation run reaches them (R112). */
const insideStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

describe.skipIf(insideStryker)(
  "W-19: @hedronite/web-tops/depcruise keeps an optional peer to the entries that declare it",
  () => {
    it(
      "flags an import of a peer from a file outside the react entries and the adapters",
      () => {
        const result = cruise(peerPackage({ "src/index.ts": IMPORT }));
        expect(result.status, result.output).toBe(1);
        expect(result.output).toContain(NAME);
        expect(result.output).toContain("src/index.ts");
      },
      REAL_TOOL_TIMEOUT,
    );

    it.each([
      "src/react/index.ts",
      "src/react.ts",
      "src/react-dom.ts",
      "src/adapters/three.ts",
      "src/lib/react/a.tsx",
      "src/three/index.ts",
      "src/@react-three/fiber.ts",
    ])(
      "lets %s import an optional peer",
      (file) => {
        const result = cruise(peerPackage({ [file]: IMPORT }));
        expect(result.output).not.toContain(NAME);
        expect(result.status, result.output).toBe(0);
      },
      REAL_TOOL_TIMEOUT,
    );

    it.each(["three", "react-dom"])(
      "lets the peer-named adapter file src/%s.ts import %s",
      (peer) => {
        const result = cruise(
          peerPackage(
            {
              [`src/${peer}.ts`]: `import * as peer from "${peer}";\nexport const value = peer;\n`,
            },
            peer,
          ),
        );
        expect(result.output, result.output).not.toContain(NAME);
        expect(result.status, result.output).toBe(0);
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "does not traverse a sibling workspace package dist path or flag its optional peer import",
      () => {
        const app = workspacePackage({
          "tools/app/src/index.ts":
            'import { v } from "../../../packages/lib/dist/index.js";\nexport const app = v;\n',
        });
        const result = cruise(app);
        expect(result.output, result.output).not.toContain(NAME);
        expect(result.output, result.output).not.toContain("no-unresolvable");
        expect(result.status, result.output).toBe(0);
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "lets a member's own peer adapter file import three while its index entry stays red",
      () => {
        const clean = workspacePackage({
          "tools/app/src/index.ts":
            'import { v } from "../../../packages/lib/dist/index.js";\nexport const app = v;\n',
          "tools/app/src/three.ts": 'import * as three from "three";\nexport const v = three;\n',
        });
        const green = cruise(clean);
        expect(green.output, green.output).not.toContain(NAME);
        expect(green.status, green.output).toBe(0);
        const redApp = workspacePackage({
          "tools/app/src/index.ts": 'import * as three from "three";\nexport const app = three;\n',
        });
        const red = cruise(redApp);
        expect(red.status, red.output).toBe(1);
        expect(red.output).toContain(NAME);
        expect(red.output).toContain("src/index.ts");
      },
      REAL_TOOL_TIMEOUT,
    );

    it.each(["react-dom", "@react-three/fiber"])(
      "flags an unauthorized %s import from src/index.ts",
      (peer) => {
        const result = cruise(
          peerPackage(
            { "src/index.ts": `import * as peer from "${peer}";\nexport const value = peer;\n` },
            peer,
          ),
        );
        expect(result.status, result.output).toBe(1);
        expect(result.output).toContain(NAME);
        expect(result.output).toContain("src/index.ts");
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "flags the R3F and three peers too",
      () => {
        const result = cruise(
          peerPackage(
            { "src/index.ts": 'import * as peer from "three";\nexport const v = peer;\n' },
            "three",
          ),
        );
        expect(result.output).toContain(NAME);
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "leaves a package that depends on react directly alone",
      () => {
        const dir = peerPackage({ "src/index.ts": IMPORT });
        writeFileSync(
          join(dir, "package.json"),
          JSON.stringify({ name: "probe", type: "module", dependencies: { react: "*" } }),
        );
        const result = cruise(dir);
        expect(result.output).not.toContain(NAME);
        expect(result.status, result.output).toBe(0);
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "flags any optional peer declared in peerDependenciesMeta (not only react/three)",
      () => {
        const result = cruise(
          peerPackage(
            { "src/index.ts": 'import * as peer from "left-pad";\nexport const v = peer;\n' },
            "left-pad",
          ),
        );
        expect(result.status, result.output).toBe(1);
        expect(result.output).toContain(NAME);
      },
      REAL_TOOL_TIMEOUT,
    );

    it(
      "leaves a required peer (including three) alone",
      () => {
        const dir = peerPackage(
          { "src/index.ts": 'import * as three from "three";\nexport const v = three;\n' },
          "three",
        );
        writeFileSync(
          join(dir, "package.json"),
          JSON.stringify({
            name: "probe",
            type: "module",
            peerDependencies: { three: "*" },
          }),
        );
        const result = cruise(dir);
        expect(result.output, result.output).not.toContain(NAME);
        expect(result.status, result.output).toBe(0);
      },
      REAL_TOOL_TIMEOUT,
    );
  },
);
