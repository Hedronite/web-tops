import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { PROFILES as TABLE } from "../config/profiles.ts";
import { get, keys } from "../config/test-support.ts";

// WEB_TOPS.md section 11: a join must not be skippable, since a skipped join is never a red check. The
// workflows init writes have one job and no join. If one ever gains a `needs`, this fails, and the job takes the
// `if: ${{ always() }}` and the result check that section requires.

const root = resolve(import.meta.dirname, "../..");
const PROFILES = TABLE.map((profile) => profile.class);

const jobsOf = (profile: string): unknown => {
  const golden = join(root, "fixtures/init", profile, "github.workflows.web-tops.yml.golden");
  return get(parse(readFileSync(golden, "utf8")), "jobs");
};

describe.each(PROFILES)("the workflow init writes for %s", (profile) => {
  it("is the gate job alone, which needs no other job and so cannot be skipped by one failing", () => {
    expect(keys(jobsOf(profile))).toEqual(["gate"]);
    const gate = keys(get(jobsOf(profile), "gate"));
    expect(gate).not.toContain("needs");
    expect(gate).not.toContain("if");
  });
});
