# Gather diff/report evidence and validate TOML judgment answers for Web-TOPS reviews.

const JUDGMENT_IDS = [
  "protocol-label"
  "diff-impact"
  "survivors-explained"
  "no-silent-fallback"
]

def emit [ok: bool, command: list<string>, exit_code: int, data: any, error: any] {
  print ({ ok: $ok, command: $command, exit: $exit_code, data: $data, error: $error } | to json -r)
}

def is-protocol-path [file: string]: nothing -> bool {
  ($file == "WEB_TOPS.md") or ($file | str starts-with "schema/") or ($file | str starts-with "profiles/") or ($file | str starts-with "laws/") or ($file == "config/AGENTS.md.tmpl") or ($file | str starts-with "skills/")
}

def changed-files [root: string, base: string, committed_only: bool]: nothing -> record {
  let args = (if $committed_only { ["diff" "--name-only" $"($base)...HEAD"] } else { ["diff" "--name-only" $base] })
  let res = (do -i {
    cd $root
    git ...$args
  } | complete)
  if $res.exit_code != 0 {
    return { ok: false, files: [], error: ($res.stderr | str trim) }
  }
  let files = ($res.stdout | lines | where { |f| $f | str trim | is-not-empty } | sort)
  { ok: true, files: $files, error: null }
}

def "main files" [
  --base: string = "origin/main"
  --path: string = "."
  --committed-only
] {
  let root = ($path | path expand)
  let found = (changed-files $root $base $committed_only)
  if not $found.ok {
    emit false ["files" $base] 2 null $found.error
    return
  }
  let proto = ($found.files | where { |f| is-protocol-path $f })
  emit true ["files" $base] 0 { files: $found.files, protocol_change_paths: $proto } null
}

def "main diff" [
  --base: string = "origin/main"
  --path: string = "."
  --report: string = ".web-tops/report.json"
  --committed-only
] {
  let root = ($path | path expand)
  let found = (changed-files $root $base $committed_only)
  if not $found.ok {
    emit false ["diff" $base] 2 null $found.error
    return
  }
  let report_path = (if ($report | str starts-with "/") { $report } else { $root | path join $report })
  if not ($report_path | path exists) {
    emit false ["diff" $base] 2 null $"missing report at ($report)"
    return
  }
  let parsed = (try { open --raw $report_path | from json } catch { null })
  if $parsed == null {
    emit false ["diff" $base] 2 null $"report at ($report) is not valid JSON"
    return
  }
  let layers = ($parsed | get -o layers | default [])
  let laws = ($parsed | get -o laws)
  let findings = (
    $layers
    | each { |l| $l | get -o findings | default [] }
    | flatten
    | where { |f| ($f | get -o verdict | default "") not-in ["pass", "skip", "vacuous"] }
  )
  emit true ["diff" $base] 0 {
    files: $found.files
    protocol_change_paths: ($found.files | where { |f| is-protocol-path $f })
    laws: $laws
    findings: $findings
    judgment: $JUDGMENT_IDS
  } null
}

def "main answers" [file: string] {
  if not ($file | path exists) {
    emit false ["answers" $file] 2 null $"missing answers file: ($file)"
    return
  }
  let doc = (try { open --raw $file | from toml } catch { null })
  if ($doc == null) or (($doc | describe) | str starts-with "record") == false {
    emit false ["answers" $file] 2 null $"answers file is not valid TOML: ($file)"
    return
  }
  let keys = ($doc | columns)
  mut errors = []
  for id in $JUDGMENT_IDS {
    if $id not-in $keys {
      $errors = ($errors | append $"missing required id: ($id)")
    }
  }
  for key in $keys {
    if $key not-in $JUDGMENT_IDS {
      $errors = ($errors | append $"unknown id: ($key)")
      continue
    }
    let entry = ($doc | get $key)
    if (($entry | describe) | str starts-with "record") == false {
      $errors = ($errors | append $"($key): expected table")
      continue
    }
    let status = ($entry | get -o status | default "")
    let note = ($entry | get -o note | default "" | str trim)
    if $status not-in ["ok", "finding", "n/a"] {
      $errors = ($errors | append $"($key): invalid status '($status)'")
    }
    if ($status == "finding") and ($note | is-empty) {
      $errors = ($errors | append $"($key): finding requires non-empty note")
    }
  }
  let ok = ($errors | is-empty)
  let code = (if $ok { 0 } else { 1 })
  let err = (if $ok { null } else { ($errors | str join "; ") })
  emit $ok ["answers" $file] $code { ids: $keys, errors: $errors } $err
}

def main [] {
  emit false ["webtops-review"] 2 null "usage: nu webtops-review.nu <files|diff|answers>"
}
