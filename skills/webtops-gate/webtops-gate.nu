# Run webtops gate and emit one JSON envelope { ok, command, exit, data, error }.
# Deletes any stale report before running and never trusts top-level passed alone.

def resolve-webtops [root: string, override: string]: nothing -> list<string> {
  if ($override | is-not-empty) {
    return ($override | split row " " | where { |x| $x | is-not-empty })
  }
  let env_bin = ($env | get -o WEBTOPS | default "")
  if ($env_bin | is-not-empty) {
    return ($env_bin | split row " " | where { |x| $x | is-not-empty })
  }
  let local_bin = ($root | path join "node_modules" ".bin" "webtops")
  if ($local_bin | path exists) {
    return ["bun" $local_bin]
  }
  let local_src = ($root | path join "src" "cli" "main.ts")
  if ($local_src | path exists) {
    return ["bun" $local_src]
  }
  ["webtops"]
}

def emit [ok: bool, command: list<string>, exit_code: int, data: any, error: any] {
  print ({ ok: $ok, command: $command, exit: $exit_code, data: $data, error: $error } | to json -r)
}

def grade-report [report: record, exit_code: int]: nothing -> record {
  let layers = ($report | get -o layers | default [])
  let counts = ($report | get -o counts | default {})
  let laws = ($report | get -o laws)
  let problems = ($report | get -o problems | default [])

  mut reasons = []
  if $exit_code != 0 {
    $reasons = ($reasons | append $"gate exited ($exit_code)")
  }
  let req_bad = ($layers | where { |l| ($l | get -o required | default false) and (($l | get -o verdict | default "") not-in ["pass", "skip", "vacuous"]) })
  for bad in $req_bad {
    let lid = ($bad | get -o id | default "unknown")
    let lver = ($bad | get -o verdict | default "unknown")
    $reasons = ($reasons | append $"required layer ($lid) is ($lver)")
  }
  let req_ne = ($counts | get -o required_not_evaluated | default 1)
  if $req_ne != 0 {
    $reasons = ($reasons | append $"counts.required_not_evaluated is ($req_ne)")
  }
  if $laws != null {
    let judged = ($laws | get -o judged | default 0)
    let total = ($laws | get -o of | default 0)
    let refused = ($laws | get -o refused | default 0)
    let ne = ($laws | get -o not_evaluated | default 0)
    if ($judged != $total) or ($refused != 0) or ($ne != 0) {
      $reasons = ($reasons | append $"laws not fully green: ($judged)/($total) judged, ($refused) refused, ($ne) not-evaluated")
    }
  }
  let findings = (
    $layers
    | each { |l| $l | get -o findings | default [] }
    | flatten
    | where { |f| ($f | get -o verdict | default "") not-in ["pass", "skip", "vacuous"] }
  )
  let data = {
    class: ($report | get -o class)
    enforce: ($report | get -o enforce)
    protocol: ($report | get -o protocol)
    report_version: ($report | get -o report_version)
    layers: $layers
    laws: $laws
    counts: $counts
    findings: $findings
    problems: $problems
    reasons: $reasons
  }
  let ok = ($reasons | is-empty)
  let err = (if $ok { null } else { ($reasons | str join "; ") })
  { ok: $ok, data: $data, error: $err }
}

def main [
  --path: string = "."
  --max-tier: int = 1
  --base: string = ""
  --report: string = ".web-tops/report.json"
  --webtops: string = ""
] {
  let root = ($path | path expand)
  let report_path = (if ($report | path type) == "absolute" or ($report | str starts-with "/") { $report } else { $root | path join $report })
  if ($report_path | path exists) {
    rm -f $report_path
  }
  let base_argv = (resolve-webtops $root $webtops)
  mut argv = ($base_argv | append ["gate" "--max-tier" ($max_tier | into string)])
  if ($base | is-not-empty) {
    $argv = ($argv | append ["--base" $base])
  }
  let cmd = $argv
  let res = (do -i {
    cd $root
    run-external ($cmd | first) ...($cmd | skip 1)
  } | complete)
  let code = $res.exit_code
  if not ($report_path | path exists) {
    let tail = (if ($res.stderr | str trim | is-not-empty) { $res.stderr | str trim } else { $res.stdout | str trim })
    let msg = (if ($tail | is-not-empty) { $"missing report at ($report); ($tail)" } else { $"missing report at ($report)" })
    emit false $argv $code null $msg
    return
  }
  let parsed = (try { open --raw $report_path | from json } catch { null })
  if ($parsed == null) or (($parsed | describe) | str starts-with "record") == false {
    emit false $argv $code null $"report at ($report) is not a JSON object"
    return
  }
  let has_layers = ("layers" in ($parsed | columns))
  let has_counts = ("counts" in ($parsed | columns))
  if (not $has_layers) or (not $has_counts) {
    emit false $argv $code null $"report at ($report) is missing layers or counts"
    return
  }
  let graded = (grade-report $parsed $code)
  emit $graded.ok $argv $code $graded.data $graded.error
}
