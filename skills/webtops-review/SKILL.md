---
name: webtops-review
description: Inspect changed files, report metrics, and validate TOML judgment answers for a Web-TOPS diff. Requires Nushell. Run the script.
---

# webtops-review

Nushell (`nu`) is required. Run this script to gather review evidence and validate judgment answers. `ok` means inputs were read and valid — it never claims a review passed.

```bash
nu webtops-review.nu files [--base origin/main] [--path .] [--committed-only]
nu webtops-review.nu diff [--base origin/main] [--path .] [--report .web-tops/report.json] [--committed-only]
nu webtops-review.nu answers <file>
```

It prints one JSON line: `{ ok, command, exit, data, error }`.

- `files`: lists changed files and flags `protocol_change_paths` (`WEB_TOPS.md`, `schema/`, `profiles/`, `laws/`, `config/AGENTS.md.tmpl`, `skills/`).
- `diff`: reads the gate report's metrics, mutation survivors, and laws summary alongside `data.judgment` rules.
- `answers <file>`: validates a TOML file of judgment answers (`status = "ok" | "finding" | "n/a"`, `note = "..."`), failing closed on missing IDs, unknown IDs, invalid statuses, or an empty `note` on `status = "finding"`.

If `nu` is not on PATH, there is no JSON. Treat `nu: command not found` as `{"ok":false,"command":"nu webtops-review.nu","exit":3,"data":null,"error":"nu: command not found"}`.
