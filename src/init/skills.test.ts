import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runInitCli } from "../cli/init.ts";
import { REAL_TOOL_TIMEOUT } from "../gate/test-support-timeouts.ts";
import { runInit } from "./run.ts";
import { SKILL_NAMES, skillFiles } from "./skills.ts";
import { madeDirs, put, tempDir } from "./test-support.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const hasNu = spawnSync("nu", ["--version"], { encoding: "utf8" }).status === 0;

afterAll(() => {
  for (const dir of madeDirs()) rmSync(dir, { recursive: true, force: true });
});

async function cli(argv: readonly string[], cwd: string) {
  let out = "";
  let err = "";
  const code = await runInitCli(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    cwd,
    env: {},
  });
  return { code, out, err };
}

function runNu(script: string, args: readonly string[], cwd: string) {
  const res = spawnSync("nu", [script, ...args], { cwd, encoding: "utf8" });
  expect(res.status, res.stderr).toBe(0);
  const line = res.stdout.trim();
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== "object" || parsed === null) throw new Error("expected JSON object");
  const ok: unknown = Reflect.get(parsed, "ok");
  const exit: unknown = Reflect.get(parsed, "exit");
  const error: unknown = Reflect.get(parsed, "error");
  const data: unknown = Reflect.get(parsed, "data");
  return { ok, exit, error, data };
}

function greenReport() {
  return {
    class: "ts-library",
    enforce: "hard",
    protocol: "0.7.0",
    report_version: "2.7.0",
    passed: true,
    counts: { in_range: 1, ran: 1, failed: 0, not_evaluated: 0, required_not_evaluated: 0 },
    layers: [{ id: "hygiene", verdict: "pass", required: true, findings: [] }],
    laws: { class: "ts-library", of: 2, judged: 2, refused: 0, not_evaluated: 0 },
    problems: [],
  };
}

function fakeWebtops(dir: string, reportJson: string | null, exitCode = 0): string {
  const script = join(dir, "fake-webtops.sh");
  const writeStep =
    reportJson === null
      ? ""
      : `mkdir -p .web-tops\ncat << 'REP' > .web-tops/report.json\n${reportJson}\nREP\n`;
  put(dir, "fake-webtops.sh", `#!/bin/sh\n${writeStep}exit ${String(exitCode)}\n`);
  chmodSync(script, 0o755);
  return script;
}

describe("G4 webtops init --skills", () => {
  it("lists all 6 canonical bundled skill files byte-for-byte", () => {
    const files = skillFiles();
    expect(files.map(([path]) => path)).toEqual([
      ".agents/skills/webtops-gate/SKILL.md",
      ".agents/skills/webtops-gate/webtops-gate.nu",
      ".agents/skills/webtops-adopt/SKILL.md",
      ".agents/skills/webtops-adopt/webtops-adopt.nu",
      ".agents/skills/webtops-review/SKILL.md",
      ".agents/skills/webtops-review/webtops-review.nu",
    ]);
    for (const name of SKILL_NAMES) {
      const md = files.find(([path]) => path === `.agents/skills/${name}/SKILL.md`);
      const nu = files.find(([path]) => path === `.agents/skills/${name}/${name}.nu`);
      expect(md?.[1]).toBe(readFileSync(join(ROOT, "skills", name, "SKILL.md"), "utf8"));
      expect(nu?.[1]).toBe(readFileSync(join(ROOT, "skills", name, `${name}.nu`), "utf8"));
    }
  });

  it("writes all 6 skill files with --skills and zero without --skills", async () => {
    const plain = tempDir();
    put(plain, "package.json", JSON.stringify({ name: "demo" }));
    const plainRun = runInit({ className: "ts-library", dir: plain, force: false });
    expect(plainRun.code).toBe(0);
    expect(plainRun.problems).toEqual([]);
    expect(plainRun.written).toEqual([...plainRun.written].sort());
    expect(existsSync(join(plain, ".agents/skills"))).toBe(false);
    for (const argv of [
      ["--class", "ts-library"],
      ["--class=ts-library"],
      ["--class", "ts-library", "--force"],
    ]) {
      const noSkills = tempDir();
      put(noSkills, "package.json", JSON.stringify({ name: "demo" }));
      expect((await cli(argv, noSkills)).code).toBe(0);
      expect(existsSync(join(noSkills, ".agents/skills"))).toBe(false);
    }

    const withSkills = tempDir();
    put(withSkills, "package.json", JSON.stringify({ name: "demo" }));
    const first = await cli(["--class", "ts-library", "--skills"], withSkills);
    expect(first.code, first.err).toBe(0);
    for (const [rel, expected] of skillFiles()) {
      expect(readFileSync(join(withSkills, rel), "utf8")).toBe(expected);
    }

    const second = await cli(["--class=ts-library", "--skills"], withSkills);
    expect(second.code).toBe(4);
    expect(second.err).toContain(".agents/skills/webtops-gate/SKILL.md already exists");

    const forced = await cli(["--class", "ts-library", "--skills", "--force"], withSkills);
    expect(forced.code, forced.err).toBe(0);
  });

  it("advertises --skills in usage output", async () => {
    const bad = await cli(["--nope"], tempDir());
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("--skills");
  });
});

describe("G4 Nushell skill contracts and live proofs", () => {
  it(
    "webtops-gate.nu deletes stale reports and fails closed on not-evaluated required layers/laws",
    () => {
      const script = join(ROOT, "skills/webtops-gate/webtops-gate.nu");
      const source = readFileSync(script, "utf8");
      expect(source).toContain("rm -f $report_path");
      expect(source).toContain("required_not_evaluated");
      expect(source).toContain("print (");
      if (!hasNu) return;

      const okDir = tempDir();
      const okBin = fakeWebtops(okDir, JSON.stringify(greenReport()), 0);
      const okRes = runNu(script, ["--path", okDir, "--webtops", okBin], ROOT);
      expect(okRes.ok).toBe(true);
      expect(okRes.exit).toBe(0);

      const staleDir = tempDir();
      put(staleDir, ".web-tops/report.json", JSON.stringify(greenReport()));
      const missingBin = fakeWebtops(staleDir, null, 0);
      const staleRes = runNu(script, ["--path", staleDir, "--webtops", missingBin], ROOT);
      expect(staleRes.ok).toBe(false);
      expect(String(staleRes.error)).toContain("missing report");

      const sneakDir = tempDir();
      const sneak = {
        ...greenReport(),
        passed: true,
        counts: { in_range: 1, ran: 1, failed: 0, not_evaluated: 1, required_not_evaluated: 1 },
        layers: [{ id: "hygiene", verdict: "not-evaluated", required: true, findings: [] }],
        laws: { class: "ts-library", of: 2, judged: 1, refused: 0, not_evaluated: 1 },
      };
      const sneakBin = fakeWebtops(sneakDir, JSON.stringify(sneak), 0);
      const sneakRes = runNu(script, ["--path", sneakDir, "--webtops", sneakBin], ROOT);
      expect(sneakRes.ok).toBe(false);
      expect(String(sneakRes.error)).toContain("required layer hygiene is not-evaluated");
      expect(String(sneakRes.error)).toContain("required_not_evaluated is 1");
      expect(String(sneakRes.error)).toContain("laws not fully green");
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "webtops-adopt.nu returns ok: true only when both init and check exit 0",
    () => {
      const script = join(ROOT, "skills/webtops-adopt/webtops-adopt.nu");
      const source = readFileSync(script, "utf8");
      expect(source).toContain("--skills");
      expect(source).toContain("check");
      expect(source).toContain("print (");
      if (!hasNu) return;

      const okDir = tempDir();
      const okBin = fakeWebtops(okDir, null, 0);
      const okRes = runNu(
        script,
        ["adopt", "--class", "ts-library", "--path", okDir, "--webtops", okBin],
        ROOT,
      );
      expect(okRes.ok).toBe(true);

      const failDir = tempDir();
      const failBin = join(failDir, "fail-check.sh");
      put(
        failDir,
        "fail-check.sh",
        '#!/bin/sh\nif [ "$1" = "check" ]; then echo "bad config" >&2; exit 2; fi\nexit 0\n',
      );
      chmodSync(failBin, 0o755);
      const failRes = runNu(
        script,
        ["adopt", "--class", "ts-library", "--path", failDir, "--webtops", failBin],
        ROOT,
      );
      expect(failRes.ok).toBe(false);
      expect(failRes.exit).toBe(2);
    },
    REAL_TOOL_TIMEOUT,
  );

  it(
    "webtops-review.nu validates TOML judgment answers strictly",
    () => {
      const script = join(ROOT, "skills/webtops-review/webtops-review.nu");
      const source = readFileSync(script, "utf8");
      expect(source).toContain("from toml");
      expect(source).toContain("finding requires non-empty note");
      expect(source).toContain("print (");
      if (!hasNu) return;
      const dir = tempDir();
      put(
        dir,
        "ok.toml",
        [
          "[protocol-label]",
          'status = "ok"',
          'note = "labeled"',
          "[diff-impact]",
          'status = "ok"',
          'note = "bounded"',
          "[survivors-explained]",
          'status = "n/a"',
          'note = "none"',
          "[no-silent-fallback]",
          'status = "finding"',
          'note = "checked fallback"',
        ].join("\n"),
      );
      const okRes = runNu(script, ["answers", join(dir, "ok.toml")], ROOT);
      expect(okRes.ok).toBe(true);
      expect(okRes.exit).toBe(0);

      put(
        dir,
        "bad.toml",
        [
          "[protocol-label]",
          'status = "finding"',
          'note = ""',
          "[extra-id]",
          'status = "ok"',
          'note = "nope"',
        ].join("\n"),
      );
      const badRes = runNu(script, ["answers", join(dir, "bad.toml")], ROOT);
      expect(badRes.ok).toBe(false);
      expect(badRes.exit).toBe(1);
      expect(String(badRes.error)).toContain("missing required id: diff-impact");
      expect(String(badRes.error)).toContain("unknown id: extra-id");
      expect(String(badRes.error)).toContain("finding requires non-empty note");
    },
    REAL_TOOL_TIMEOUT,
  );
});
