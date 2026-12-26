---
name: webtops-adopt
description: Adopt Web-TOPS on a project by running webtops init --class <c> --skills and webtops check. Requires Nushell. Run the script.
---

# webtops-adopt

Nushell (`nu`) is required. Run this script to initialize a repository with drop-in config and bundled skills, then validate with `webtops check`.

```bash
nu webtops-adopt.nu adopt --class <class> [--path .] [--force] [--webtops "<argv>"]
```

It prints one JSON line: `{ ok, command, exit, data, error }`.

`ok` is `true` only when both `webtops init --class <class> --skills [--force]` and `webtops check` exit `0`.

If `nu` is not on PATH, there is no JSON. Treat `nu: command not found` as `{"ok":false,"command":"nu webtops-adopt.nu","exit":3,"data":null,"error":"nu: command not found"}`.
