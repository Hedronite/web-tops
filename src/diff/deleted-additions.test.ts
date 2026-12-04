import { afterAll, describe, expect, it } from "vitest";
import { diffScope } from "./scope.ts";
import { cleanRepos, fakeGit, plainDir } from "./test-support.ts";

afterAll(cleanRepos);

describe("a diff that gives a deleted file added lines", () => {
  // git writes none, but what a diff holds is the tool's choice, and a file that is gone has nothing to mutate.
  it("still mutates nothing in it", async () => {
    const diff = [
      "diff --git a/src/gone.ts b/src/gone.ts",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,1 +1,1 @@",
      "-x",
      "+y",
      "",
    ].join("\n");
    const result = await diffScope({
      cwd: plainDir({}),
      base: "main",
      exec: fakeGit(diff),
      coverageOf: () => Promise.resolve(new Map()),
    });
    expect(result.outcome).toBe("vacuous");
    expect(result.outcome === "vacuous" ? result.scope.mutate : undefined).toEqual([]);
  });
});
