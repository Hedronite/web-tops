# Initialize Web-TOPS with bundled skills and validate with webtops check.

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

def "main adopt" [
  --class: string
  --path: string = "."
  --force
  --webtops: string = ""
] {
  let root = ($path | path expand)
  let base_argv = (resolve-webtops $root $webtops)
  mut init_argv = ($base_argv | append ["init" "--class" $class "--skills"])
  if $force {
    $init_argv = ($init_argv | append "--force")
  }
  let init_cmd = $init_argv
  let init_res = (do -i {
    cd $root
    run-external ($init_cmd | first) ...($init_cmd | skip 1)
  } | complete)
  if $init_res.exit_code != 0 {
    let err = (if ($init_res.stderr | str trim | is-not-empty) { $init_res.stderr | str trim } else { $init_res.stdout | str trim })
    emit false $init_argv $init_res.exit_code { init_exit: $init_res.exit_code, check_exit: null } $err
    return
  }
  let check_argv = ($base_argv | append ["check"])
  let check_res = (do -i {
    cd $root
    run-external ($check_argv | first) ...($check_argv | skip 1)
  } | complete)
  let ok = ($check_res.exit_code == 0)
  let err = (if $ok { null } else { (if ($check_res.stderr | str trim | is-not-empty) { $check_res.stderr | str trim } else { $check_res.stdout | str trim }) })
  emit $ok $check_argv $check_res.exit_code { init_exit: 0, check_exit: $check_res.exit_code, init_stdout: ($init_res.stdout | str trim), check_stdout: ($check_res.stdout | str trim) } $err
}

def main [] {
  emit false ["webtops-adopt"] 2 null "usage: nu webtops-adopt.nu adopt --class <class> [--path .] [--force] [--webtops <argv>]"
}
