import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { put, tempDir } from "../init/test-support.ts";
import { checkConfigFile } from "../config/validate.ts";
import { containing, fixture, fixturesDir, get } from "../config/test-support.ts";
import { runCheckCli } from "./check.ts";
import type { Io } from "./io.ts";

const REPO_DIR = resolve(import.meta.dirname, "../..");

function io(): { io: Io; out: () => string; err: () => string } {
  let out = "";
  let err = "";
  return {
    io: {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      cwd: fixturesDir,
      env: {},
    },
    out: () => out,
    err: () => err,
  };
}

// File, then the JSON pointer `check` must name. "" is the document itself.
const invalid: readonly (readonly [string, string])[] = [
  ["unknown-top-key", "/bogus"],
  ["unknown-nested-key", "/gates/crap/bogus"],
  ["missing-class", "/class"],
  ["wrong-protocol", "/protocol"],
  ["bad-enforce", "/enforce"],
  ["protocol-below", "/protocol"],
  ["protocol-above", "/protocol"],
  ["protocol-malformed", "/protocol"],
  ["protocol-not-a-string", "/protocol"],
  ["hard-floor-loose", "/gates/coverage/lines_floor"],
  ["hard-crap-cap-loose", "/gates/crap/cap"],
  ["hard-survivors-loose", "/gates/mutation/unexplained_survivors_max"],
  ["rendered-route-no-slash", "/layers/rendered/routes/0"],
  ["rendered-routes-empty", "/layers/rendered/routes"],
  ["rendered-width-small", "/layers/rendered/widths/0"],
  ["rendered-unknown-key", "/layers/rendered/cookies"],
  ["themes-mechanism-bad", "/layers/themes/switch/mechanism"],
  ["themes-scheme-duplicate", "/layers/themes/schemes"],
  ["themes-token-not-property", "/layers/themes/tokens/0"],
  ["themes-unknown-key", "/layers/themes/zz"],
  ["bad-class", "/class"],
  ["class-without-profile", "/class"],
  ["crap-cap-below-one", "/gates/crap/cap"],
  ["ts-library-survivors", "/gates/mutation/unexplained_survivors_max"],
  ["advisory-no-exemption", "/exemption"],
  ["advisory-expired", "/exemption/until"],
  ["advisory-bad-date", "/exemption/until"],
  ["advisory-old-key", "/exemption/until"],
  ["hard-tests-off", "/gates/tests/enabled"],
  ["hard-hygiene-off", "/gates/hygiene/enabled"],
  ["hard-coverage-off", "/gates/coverage/enabled"],
  ["hard-package-exports-off", "/layers/package_exports/enabled"],
  ["hard-step-off", "/gates/hygiene/eslint/enabled"],
  ["hard-format-off", "/gates/hygiene/format/enabled"],
  ["hard-stylelint-off-astro", "/gates/hygiene/stylelint/enabled"],
  ["hard-astro-check-off-astro-site", "/gates/hygiene/astro_check/enabled"],
  ["custom-id-builtin", "/layers/custom/0/id"],
  ["custom-id-duplicate", "/layers/custom/1/id"],
  ["laws-select-bad", "/laws/select"],
  ["laws-old-key", "/laws/enable"],
  ["format-tool-bad", "/gates/hygiene/format/tool"],
  ["hygiene-step-unknown", "/gates/hygiene/lint"],
  ["step-disabled-no-reason", "/gates/hygiene/stylelint/reason"],
  ["disabled-no-reason", "/layers/axe/reason"],
  ["disabled-blank-reason", "/layers/axe/reason"],
  ["gate-disabled-no-reason", "/gates/crap/reason"],
  ["laws-disabled-no-reason", "/laws/reason"],
  ["coverage-exclude-no-reason", "/gates/coverage/exclude/0/reason"],
  ["bad-tier", "/layers/size_limit/tier"],
  ["custom-missing-command", "/layers/custom/0/command"],
  ["toolchain-range", "/toolchain/typescript"],
  ["not-a-mapping", ""],
  ["empty", ""],
  ["duplicate-key", ""],
];

describe("G1c: check fails each broken config with its JSON pointer", () => {
  it.each(invalid)("%s names %j", (name, pointer) => {
    const result = checkConfigFile(fixture(`invalid/${name}.yaml`));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((problem) => problem.pointer)).toContain(pointer);
  });

  it.each(invalid)(
    "%s exits 2 with the pointer on stderr and nothing on stdout",
    async (name, pointer) => {
      const { io: streams, out, err } = io();
      const code = await runCheckCli([`invalid/${name}.yaml`], streams);
      expect(code).toBe(2);
      expect(out()).toBe("");
      expect(err()).toContain(`invalid/${name}.yaml: invalid\n`);
      expect(err()).toContain(`  ${pointer === "" ? "(document)" : pointer}: `);
    },
  );
});

// astro_check follows the project: package.json beside the config decides it (section 9).
const projects: readonly (readonly [string, string | undefined])[] = [
  ["vite-web-app", undefined],
  ["no-package-json-web-app", undefined],
  ["broken-package-json-web-app", undefined],
  ["astro-lookalike-web-app", undefined],
  ["ui-components-no-astro", undefined],
  ["astro-ts-library", undefined],
  ["astro-web-app", "/gates/hygiene/astro_check/enabled"],
  ["astro-dev-web-app", "/gates/hygiene/astro_check/enabled"],
  ["astro-ui-components", "/gates/hygiene/astro_check/enabled"],
  ["astro-peer-web-app", "/gates/hygiene/astro_check/enabled"],
  ["astro-peer-ui-components", "/gates/hygiene/astro_check/enabled"],
];

describe("G0c: check reads the protocol id by range", () => {
  it.each([
    [
      "protocol-below",
      [
        'protocol "0.3.0" is no longer supported',
        "Web-TOPS 0.4.0",
        'CHANGELOG.md "Protocol 0.4.0"',
      ],
    ],
    ["protocol-above", ['protocol "0.5.0" is outside the range', "(0.4.0, 0.4.x)"]],
    ["protocol-malformed", ['protocol "0.4" is outside the range', "(0.4.0, 0.4.x)"]],
  ])("%s says which id, and the range or the migration", async (name, expected) => {
    const { io: streams, out, err } = io();
    expect(await runCheckCli([`invalid/${name}.yaml`], streams)).toBe(2);
    expect(out()).toBe("");
    for (const text of expected) expect(err()).toContain(text);
  });
  it("accepts a later patch of the minor: 0.4.7 exits 0", async () => {
    const { io: streams, out } = io();
    expect(await runCheckCli(["valid/protocol-patch.yaml"], streams)).toBe(0);
    expect(out()).toContain("valid/protocol-patch.yaml: ok");
  });
  it("accepts a later patch of the minor: 0.4.7 exits 0", async () => {
    const { io: streams, out } = io();
    expect(await runCheckCli(["valid/protocol-patch.yaml"], streams)).toBe(0);
    expect(out()).toContain("valid/protocol-patch.yaml: ok");
  });
});

describe("R27: astro_check off under hard, by project", () => {
  it.each(projects)("%s", async (name, pointer) => {
    const path = `projects/${name}/web-tops.yaml`;
    const result = checkConfigFile(fixture(path));
    const { io: streams, err } = io();
    const code = await runCheckCli([path], streams);
    if (pointer === undefined) {
      expect(result.ok).toBe(true);
      expect(code).toBe(0);
    } else {
      expect(get(result, "problems")).toEqual([{ pointer, message: containing("astro_check") }]);
      expect(code).toBe(2);
      expect(err()).toContain(`  ${pointer}: `);
    }
  });
});

describe("check on a valid config", () => {
  it.each([
    "valid/full.yaml",
    "valid/advisory.yaml",
    "valid/advisory-tests-off.yaml",
    "valid/hard-later-layers-off.yaml",
    "valid/hard-exports-off-astro.yaml",
    "valid/hard-unmapped-steps-off.yaml",
    "valid/protocol-patch.yaml",
    "valid/rendered-themes.yaml",
    "examples/ts-library.yaml",
    "examples/ui-components.yaml",
    "examples/astro-site.yaml",
    "examples/web-app.yaml",
    "examples/node-service.yaml",
  ])("%s exits 0 and says ok", async (path) => {
    const { io: streams, out, err } = io();
    expect(await runCheckCli([path], streams)).toBe(0);
    expect(out()).toMatch(new RegExp(`^${path}: ok \\(class [a-z-]+, enforce [a-z]+\\)\\n$`));
    expect(err()).toBe("");
  });
});

describe("check's ledger report", () => {
  it("heads an invalid survivor ledger with its own path, after the config is sound", async () => {
    const dir = tempDir();
    put(dir, "web-tops.yaml", readFileSync(resolve(REPO_DIR, "web-tops.yaml"), "utf8"));
    put(dir, ".web-tops/survivors.yaml", 'version: 1\nsurvivors:\n  - file: ""\n    mutator: ""\n');
    const written: string[] = [];
    const code = await runCheckCli(["web-tops.yaml"], {
      out: () => undefined,
      err: (text) => written.push(text),
      cwd: dir,
      env: {},
    });
    expect(code).toBe(2);
    expect(written.join("")).toContain(
      ".web-tops/survivors.yaml: invalid\n  /survivors/0/file: file is blank\n  /survivors/0/function: function is missing",
    );
  });
});

describe("check usage and unreadable input", () => {
  it("defaults to web-tops.yaml in the working directory and exits 2 when it is absent", async () => {
    const { io: streams, err } = io();
    expect(await runCheckCli([], streams)).toBe(2);
    expect(err()).toContain("web-tops.yaml: invalid\n  (document): cannot read");
  });

  it.each([["--json"], ["a.yaml", "b.yaml"]])("%j exits 2 with usage", async (...argv) => {
    const { io: streams, out, err } = io();
    expect(await runCheckCli(argv, streams)).toBe(2);
    expect(out()).toBe("");
    expect(err()).toBe("usage: webtops check [path]\n");
  });
});
