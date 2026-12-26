---
name: webtops-gate
description: Run webtops gate and report each layer and law. Use when checking or fixing a Web-TOPS gate. not-evaluated is not a pass. Requires Nushell. Run the script.
---

# webtops-gate

Nushell (`nu`) is required. Run this script. Do not trust a `report.json` left from an earlier run; the script deletes it first.

```bash
nu webtops-gate.nu [--path .] [--max-tier 1] [--base <ref>] [--report .web-tops/report.json] [--webtops "<argv>"]
```

It prints one JSON line: `{ ok, command, exit, data, error }`.

`ok` is computed strictly from the exit code and parsed report — never from the report's top-level `passed` bit alone. `ok` is `true` only when:

- `webtops gate` exits `0` (`1` = gate failed; `2`, `3`, `4` = config/env/policy error);
- the report exists, parses as JSON, and carries `layers` and `counts`;
- every required layer has verdict `pass`, `skip`, or `vacuous`;
- `counts.required_not_evaluated` is `0`;
- when `laws` is present, `laws.judged == laws.of`, `laws.refused == 0`, and `laws.not_evaluated == 0`.

A `not-evaluated` required layer or law is never a pass.

`webtops` is resolved from `--webtops`, `$WEBTOPS`, local `node_modules/.bin/webtops`, local `src/cli/main.ts`, or `PATH`.

If `nu` is not on PATH, there is no JSON. Treat `nu: command not found` as `{"ok":false,"command":"nu webtops-gate.nu","exit":3,"data":null,"error":"nu: command not found"}`.
