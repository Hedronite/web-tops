import { symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cfg } from "../../gate/testkit.ts";
import type { Exec, LayerContext } from "../../gate/types.ts";
import { cleanTemp, tempDir } from "../../laws/probe/testkit.ts";
import { testsLayer } from "./index.ts";

afterAll(cleanTemp);

const REPO = resolve(import.meta.dirname, "../../..");
const SHOWN = ".web-tops/out/tests/vitest.json";

function context(exec: Exec): LayerContext {
  const cwd = tempDir();
  symlinkSync(join(REPO, "node_modules"), join(cwd, "node_modules"));
  return {
    cwd,
    config: cfg(),
    base: "origin/main",
    enforce: "hard",
    env: {},
    exec,
    outDir: join(cwd, ".web-tops", "out"),
    artifacts: new Map(),
  };
}

/** A `vitest run` that leaves `text` where the gate asked for its JSON results, or nothing at all. */
const writes =
  (text: string | undefined, code = 0, stderr = ""): Exec =>
  (_command, args) => {
    const flag = "--outputFile.json=";
    const path = args.find((arg) => arg.startsWith(flag))?.slice(flag.length);
    if (text !== undefined && path !== undefined) writeFileSync(path, text);
    return Promise.resolve({ code, stdout: "", stderr });
  };

async function found(exec: Exec): Promise<unknown[]> {
  const result = await testsLayer.run(context(exec));
  return result.findings.map(({ rule, message, file }) => ({
    rule,
    message,
    ...(file === undefined ? {} : { file }),
  }));
}

/** The findings of one test file's results. */
const ofFile = (file: Record<string, unknown>): Promise<unknown[]> =>
  found(writes(JSON.stringify({ numTotalTests: 1, testResults: [file] })));

const ofTest = (assertion: Record<string, unknown>): Promise<unknown[]> =>
  ofFile({ name: "a.test.ts", status: "passed", assertionResults: [assertion] });

const failing = (...failureMessages: unknown[]): Promise<unknown[]> =>
  ofTest({ status: "failed", fullName: "adds", failureMessages });

const failed = (message: string): unknown => ({ rule: "test-failed", message, file: "a.test.ts" });

describe("what gate 2 says about a test that did not pass", () => {
  it("names a test by its full name, else its title, else as a test", async () => {
    const status = { status: "todo" };
    const todo = (name: string): unknown[] => [
      { rule: "todo-test", message: `${name} is a todo`, file: "a.test.ts" },
    ];
    expect(await ofTest({ ...status, fullName: "g adds", title: "adds" })).toEqual(todo("g adds"));
    expect(await ofTest({ ...status, title: "adds" })).toEqual(todo("adds"));
    expect(await ofTest(status)).toEqual(todo("a test"));
  });

  it("names a skipped test", async () => {
    expect(await ofTest({ status: "pending", title: "adds" })).toEqual([
      { rule: "skipped-test", message: "adds is skipped", file: "a.test.ts" },
    ]);
  });

  it("says nothing of a test with no status", async () => {
    expect(await ofTest({ title: "adds" })).toEqual([]);
  });

  it("quotes up to the stack, every line before it, without blank ones", async () => {
    expect(await failing("first\n   \nsecond\n    at here")).toEqual([
      failed("adds: first\nsecond"),
    ]);
    expect(await failing("first\nsecond")).toEqual([failed("adds: first\nsecond")]);
    expect(await failing("one\ntwo\nthree\nfour")).toEqual([failed("adds: one\ntwo\nthree")]);
  });

  it("quotes the first line where the message opens with the stack", async () => {
    expect(await failing("    at here\nlater")).toEqual([failed("adds:     at here")]);
  });

  it("joins several messages by line, and reads a message that is not text as empty", async () => {
    expect(await failing("one", "two")).toEqual([failed("adds: one\ntwo")]);
    expect(await failing(5, "boom")).toEqual([failed("adds: boom")]);
  });

  it("calls a failure a focused test when any of its messages names .only", async () => {
    expect(await failing("Unexpected .only modifier", "other")).toEqual([
      {
        rule: "focused-test",
        message: "adds: a focused test (.only) is committed",
        file: "a.test.ts",
      },
    ]);
  });
});

describe("what gate 2 says about a file that did not load", () => {
  const file = { name: "a.test.ts", status: "failed", assertionResults: [] };
  const focused = [
    {
      rule: "focused-test",
      message: "a.test.ts: a focused suite (.only) is committed",
      file: "a.test.ts",
    },
  ];

  it("is a focused suite when the failure has no message, or a blank one", async () => {
    expect(await ofFile(file)).toEqual(focused);
    expect(await ofFile({ ...file, message: "  \n " })).toEqual(focused);
  });

  it("quotes why it did not load", async () => {
    expect(await ofFile({ ...file, message: "no such module" })).toEqual([
      {
        rule: "suite-failed",
        message: "a.test.ts did not load: no such module",
        file: "a.test.ts",
      },
    ]);
  });

  it("calls a file with no name ?", async () => {
    expect(await ofFile({ status: "failed" })).toEqual([
      { rule: "focused-test", message: "?: a focused suite (.only) is committed", file: "?" },
    ]);
  });
});

describe("what gate 2 says about results it cannot use", () => {
  const unusable = (rule: string, message: string): unknown[] => [{ rule, message, file: SHOWN }];

  it("says zero tests is a failure", async () => {
    expect(await found(writes('{"numTotalTests":0,"testResults":[]}'))).toEqual([
      {
        rule: "zero-tests",
        message: "no test ran: zero tests is a failure (WEB_TOPS.md section 3.1, gate 2)",
      },
    ]);
  });

  it.each([undefined, "", "  \n "])("names the file vitest left empty: %j", async (text) => {
    expect(await found(writes(text))).toEqual(
      unusable("output-empty", `vitest wrote no results to ${SHOWN}`),
    );
  });

  it("names results that are not JSON, or not an object", async () => {
    expect(await found(writes("{"))).toEqual(
      unusable("output-unparseable", `vitest results in ${SHOWN} are not JSON`),
    );
    expect(await found(writes("[]"))).toEqual(
      unusable("output-unparseable", `vitest results in ${SHOWN} are not an object`),
    );
  });
});
