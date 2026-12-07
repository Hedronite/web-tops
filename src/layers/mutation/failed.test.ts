import { describe, expect, it } from "vitest";
import type { ExecResult } from "../../gate/types.ts";
import { noRelatedTests, OUT_LINES, strykerFailed, strykerTrouble, VACUOUS } from "./failed.ts";

/** What a failed Stryker run shows: its exit code or signal, and the tail of stdout, where its reason is. */

const ran = (over: Partial<ExecResult>): ExecResult => ({
  code: 1,
  stdout: "",
  stderr: "",
  ...over,
});

describe("the finding for a Stryker run that wrote no report", () => {
  it("names the rule and the tool, and the exit code with what stderr said", () => {
    const finding = strykerFailed(ran({ code: 1, stderr: "dry run failed: boom\n" }));
    expect(finding).toMatchObject({ rule: "stryker-failed", tool: "stryker", verdict: "fail" });
    expect(finding.message).toBe("stryker exited 1: dry run failed: boom");
  });

  it("names the signal that ended it, and no exit code", () => {
    const message = strykerFailed(ran({ code: null, signal: "SIGKILL" })).message;
    expect(message).toBe("stryker was ended by SIGKILL: ");
    expect(message).not.toContain("exited");
  });

  it("quotes the last 30 lines of stdout and no earlier line", () => {
    const stdout = Array.from({ length: 45 }, (_, index) => `line ${String(index + 1)}`).join("\n");
    const message = strykerFailed(ran({ stdout: `${stdout}\n` })).message;
    expect(OUT_LINES).toBe(30);
    expect(message).toContain("stdout (last 30 lines):\nline 16\n");
    expect(message.endsWith("\nline 45")).toBe(true);
    expect(message).not.toContain("line 15\n");
    expect(message.split("\n").filter((line) => line.startsWith("line "))).toHaveLength(30);
  });

  it("carries the reason Stryker prints on stdout when stderr is empty", () => {
    const stdout = "An error occurred outside of a test run\nsrc/a.test.ts failed";
    const message = strykerFailed(ran({ code: 1, stdout })).message;
    expect(message).toContain("An error occurred outside of a test run");
    expect(message).toContain("src/a.test.ts failed");
  });

  it("adds no stdout section when stdout is blank", () => {
    const message = strykerFailed(ran({ code: 2, stderr: "boom", stdout: " \n" })).message;
    expect(message).toBe("stryker exited 2: boom");
  });
});

describe("what stops a Stryker run from having a report", () => {
  it("is nothing when Stryker exited 0", () => {
    expect(strykerTrouble(ran({ code: 0, stdout: "ok", stderr: "warn" }))).toBeUndefined();
  });

  it("is a launch failure, naming Stryker, when it could not start and printed nothing", () => {
    const finding = strykerTrouble(ran({ code: null, failure: "tool-missing" }));
    expect(finding).toMatchObject({ rule: "tool-missing", tool: "stryker" });
    expect(finding?.message).toBe("stryker is not installed or not on PATH");
  });

  it("is that launch failure with what the runner said, and not a failed run, when it could not start", () => {
    const finding = strykerTrouble(
      ran({
        code: null,
        stderr: "node is not on PATH, so stryker cannot run",
        failure: "tool-missing",
      }),
    );
    expect(finding?.rule).toBe("tool-missing");
    expect(finding?.message).toBe("node is not on PATH, so stryker cannot run");
  });

  it("is the failed run, with its stdout, when it exited non-zero", () => {
    const finding = strykerTrouble(ran({ code: 2, stderr: "boom", stdout: "why" }));
    expect(finding).toMatchObject({ rule: "stryker-failed", tool: "stryker" });
    expect(finding?.message).toBe("stryker exited 2: boom\nstdout (last 30 lines):\nwhy");
  });
});

describe("what a vacuous run says", () => {
  it("is that no source file or function is in scope to mutate", () => {
    expect(VACUOUS).toBe("no source file or function is in scope to mutate");
  });
});

const NO_TESTS =
  "No tests were executed. Stryker will exit prematurely. Please check your configuration.";

/** What the instrumenter logs, as the real Stryker 10.1.1 logs it. */
const instrumenter = (mutants: number, files = 1): string =>
  `00:16:19 (91063) INFO Instrumenter Instrumented ${String(files)} source file(s) with ${String(mutants)} mutant(s)`;

/** A real no-related-tests failure: exit 1, the error in both streams, the instrumenter line beside it. */
const failedDryRun = (mutants: number, over: Partial<ExecResult> = {}): ExecResult => ({
  code: 1,
  stdout: [
    "00:16:02 (91000) INFO ProjectReader Found 1 of 6 file(s) to be mutated.",
    instrumenter(mutants),
    "00:16:03 (91008) WARN VitestTestRunner Vitest failed to find test files related to mutated files.",
    "00:16:03 (91000) INFO DryRunExecutor No tests were found",
    `00:16:03 (91000) ERROR Stryker ${NO_TESTS}`,
  ].join("\n"),
  stderr: [
    `ConfigError: ${NO_TESTS}`,
    "    at DryRunExecutor.execute (file:///3-dry-run-executor.js:47:19)",
  ].join("\n"),
  ...over,
});

describe("RW16 a slice whose files no test is related to", () => {
  it("reads the instrumenter's count in the same run: 0 mutants may be run again, N mutants may not", () => {
    expect(noRelatedTests(failedDryRun(0))).toEqual({ mutants: 0 });
    expect(noRelatedTests(failedDryRun(7))).toEqual({ mutants: 7 });
  });

  it("names the mutants a red slice holds, and names nothing for a 0-mutant slice or another failure", () => {
    expect(strykerFailed(failedDryRun(7)).message).toContain("no related tests for 7 mutants; ");
    expect(strykerFailed(failedDryRun(0)).message).not.toContain("no related tests");
    expect(strykerFailed(ran({ code: 1, stderr: "boom" })).message).not.toContain(
      "no related tests",
    );
  });

  it("takes a line whose end has trailing spaces, and no line with anything else around the exact text", () => {
    const exact = failedDryRun(0);
    const errorLine = exact.stdout.split("\n").find((line) => line.includes("ERROR Stryker")) ?? "";
    const spaced = exact.stdout.replace(errorLine, `${errorLine}   `);
    expect(noRelatedTests({ ...exact, stdout: spaced })).toEqual({ mutants: 0 });
    for (const around of [`x${errorLine}`, `${errorLine} boom`]) {
      expect(
        noRelatedTests({ ...exact, stdout: exact.stdout.replace(errorLine, around) }),
      ).toBeUndefined();
    }
    const said = exact.stderr.split("\n")[0] ?? "";
    expect(noRelatedTests({ ...exact, stderr: `x${said}` })).toBeUndefined();
    expect(noRelatedTests({ ...exact, stderr: `${said} boom` })).toBeUndefined();
  });

  it("is undefined for a run that exited 1 after a signal", () => {
    expect(noRelatedTests({ ...failedDryRun(0), code: 1, signal: "SIGTERM" })).toBeUndefined();
  });

  it("takes a one-digit process id, and refuses a stamp whose separators or clock are not theirs", () => {
    const exact = failedDryRun(0);
    const oneDigit = exact.stdout.replace("(91063)", "(9)");
    expect(noRelatedTests({ ...exact, stdout: oneDigit })).toEqual({ mutants: 0 });
    const errorLine = exact.stdout.split("\n").find((line) => line.includes("ERROR Stryker")) ?? "";
    const at = (index: number): string =>
      exact.stdout.replace(errorLine, `${errorLine.slice(0, index)}x${errorLine.slice(index + 1)}`);
    for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(
        noRelatedTests({ ...exact, stdout: at(index) }),
        `column ${String(index)}`,
      ).toBeUndefined();
    }
  });

  it("refuses a stamp whose process id is not digits, or is empty", () => {
    const exact = failedDryRun(0);
    expect(
      noRelatedTests({ ...exact, stdout: exact.stdout.replace("(91063)", "(9a63)") }),
    ).toBeUndefined();
    expect(
      noRelatedTests({ ...exact, stdout: exact.stdout.replace("(91063)", "()") }),
    ).toBeUndefined();
    expect(
      noRelatedTests({ ...exact, stdout: exact.stdout.replace("(91063)", "(99999999999)") }),
    ).toEqual({
      mutants: 0,
    });
  });

  it("refuses an instrumenter line with any of its words or ends changed, or with no count", () => {
    const exact = failedDryRun(0);
    const line = instrumenter(0);
    const said = (text: string): string => exact.stdout.replace(line, text);
    for (const text of [
      line.replace("INFO Instrumenter ", ""),
      line.replace("Instrumented ", ""),
      line.replace(" source file(s) with ", " "),
      line.replace(" mutant(s)", ""),
      `${line} extra`,
      line.replace("Instrumented 1 source", "Instrumented  source"),
      line.replace("with 0 mutant(s)", "with 0"),
      line.replace("with 0 mutant(s)", "with 1! mutant(s)"),
      line.replace("with 0 mutant(s)", "with 1A mutant(s)"),
      "INFO Instrumenter Instrumented 1 source file(s) with 0 mutant(s)",
      `00:16:19 (91063) INFO Instrumenter Instrumented 1 source file(s) with 55abcdefghijk`,
      "00:16:19 (91063) 1 source file(s) with 00 mutant(s)",
      `00:16:19 (91063) ${"x".repeat(31)}1 source file(s) with 0 mutant(s)`,
      `00:16:19 (91063) INFO Instrumenter Instrumented ${"9".repeat(40)}`,
      `00:16:19 (91063) INFO Instrumenter Instrumented 1 source file(s) with 5501234567890`,
    ]) {
      expect(noRelatedTests({ ...exact, stdout: said(text) }), text).toBeUndefined();
    }
    const tens = exact.stdout.replace(line, line.replace("with 0 mutant(s)", "with 10 mutant(s)"));
    expect(strykerFailed({ ...exact, stdout: tens }).message).toContain(
      "no related tests for 10 mutants; ",
    );
  });

  it("reads the same lines through Stryker's logger colours", () => {
    const exact = failedDryRun(0);
    const painted = exact.stdout
      .replace("INFO Instrumenter", "\u001B[32mINFO\u001B[39m \u001B[32mInstrumenter\u001B[39m")
      .replace("ERROR Stryker", "\u001B[31mERROR\u001B[39m \u001B[31mStryker\u001B[39m");
    expect(noRelatedTests({ ...exact, stdout: painted })).toEqual({ mutants: 0 });
  });

  it("is undefined when anything about the failure or the instrumenter's line is not exact", () => {
    const exact = failedDryRun(0);
    const cases: ExecResult[] = [
      { ...exact, code: 0 },
      { ...exact, code: 2 },
      { ...exact, code: null, signal: "SIGKILL" },
      { ...exact, failure: "tool-timeout" },
      {
        ...exact,
        stdout: exact.stdout.replace("ERROR Stryker No tests", "ERROR Stryker Some other"),
      },
      { ...exact, stderr: "ConfigError: something else" },
      { ...exact, stderr: "boom" },
      { ...exact, stdout: exact.stdout.replace(instrumenter(0), "") },
      {
        ...exact,
        stdout: exact.stdout.replace(
          /Instrumented 1 source file\(s\) with 0 mutant\(s\)/u,
          "Instrumented 1 source file(s) with nope",
        ),
      },
      { ...exact, stdout: exact.stdout.replace("with 0 mutant(s)", "with  mutant(s)") },
      { ...exact, stdout: exact.stdout.replace("with 0 mutant(s)", "with nope mutant(s)") },
      { ...exact, stdout: exact.stdout.replace("(91063)", "(9a63)") },
      { ...exact, stdout: exact.stdout.replace("(91063)", "()") },
      {
        ...exact,
        stdout: exact.stdout.replace(instrumenter(0), `${instrumenter(0)}\n${instrumenter(0)}`),
      },
      { ...exact, stdout: exact.stdout.replace("Instrumented 1 source", "Instrumented 0 source") },
      {
        ...exact,
        stdout: exact.stdout.replace(
          exact.stdout.split("\n").find((line) => line.includes("ERROR Stryker")) ?? "",
          (line) => `${line}\n${line}`,
        ),
      },
    ];
    for (const [index, result] of cases.entries()) {
      expect(
        noRelatedTests(result),
        `case ${String(index)}: ${JSON.stringify(result).slice(0, 120)}`,
      ).toBeUndefined();
    }
  });
});
