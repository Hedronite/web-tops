#!/usr/bin/env node
/**
 * An external review script, standing in for lumin-ui (WEB_TOPS.md section 7): it reads a directory and writes the
 * findings schema, one refusal per `expect:` annotation it finds and a pass when it finds none.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , directory, out] = globalThis.process.argv;
const files = [];
function walk(path) {
  for (const entry of readdirSync(path)) {
    const full = join(path, entry);
    if (statSync(full).isDirectory()) walk(full);
    else files.push(full);
  }
}
walk(directory);
const findings = [];
for (const file of files) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    const marked = /expect:\s*([\w-]+)/u.exec(line);
    if (marked !== null) {
      findings.push({
        tool: "webtops",
        rule: "custom/review",
        verdict: "refuse",
        message: `${String(marked[1])} at ${file}:${String(index + 1)}`,
        file,
        line: index + 1,
      });
    }
  });
}
if (findings.length === 0) {
  findings.push({ tool: "webtops", rule: "custom/review", verdict: "pass", message: "no annotation found" });
}
writeFileSync(out, `${JSON.stringify({ findings }, null, 2)}\n`);
