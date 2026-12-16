#!/usr/bin/env bash
set -euo pipefail

# Install the pinned Chromium system libraries from Ubuntu sources only. macOS skips this step.
if [ "$(uname -s)" = "Darwin" ]; then
  exit 0
fi
if [ "$(uname -s)" != "Linux" ]; then
  echo "playwright-deps: unsupported OS $(uname -s); only Ubuntu 24.04 and 26.04 are supported" >&2
  exit 1
fi

os_release="/etc/os-release"
if [ ! -r "$os_release" ]; then
  echo "playwright-deps: $os_release is not readable" >&2
  exit 1
fi
# shellcheck disable=SC1090
. "$os_release"
case "${ID:-}:${VERSION_ID:-}" in
  ubuntu:24.04) codename="${VERSION_CODENAME:-noble}" ;;
  ubuntu:26.04) codename="${VERSION_CODENAME:-resolute}" ;;
  *)
    echo "playwright-deps: unsupported runner ${ID:-unknown} ${VERSION_ID:-unknown}; only Ubuntu 24.04 and 26.04 are supported" >&2
    exit 1
    ;;
esac

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
list_file="$script_dir/playwright-deps.txt"
if [ ! -r "$list_file" ]; then
  echo "playwright-deps: $list_file is not readable" >&2
  exit 1
fi
packages=()
while IFS= read -r line || [ -n "$line" ]; do
  if ! [[ "$line" =~ ^[a-z0-9][a-z0-9+.-]*$ ]]; then
    echo "playwright-deps: invalid package name \"$line\" in $list_file" >&2
    exit 1
  fi
  packages+=("$line")
done < "$list_file"
if [ "${#packages[@]}" -eq 0 ]; then
  echo "playwright-deps: $list_file lists no packages" >&2
  exit 1
fi

cache_root="$HOME/.cache/playwright-apt"
mkdir -p "$HOME/.cache/playwright-apt/archives/partial" "$HOME/.cache/playwright-apt/lists/partial"
source_list="$cache_root/ubuntu.list"
cat > "$source_list" <<SOURCES
deb http://archive.ubuntu.com/ubuntu ${codename} main restricted universe multiverse
deb http://archive.ubuntu.com/ubuntu ${codename}-updates main restricted universe multiverse
deb http://security.ubuntu.com/ubuntu ${codename}-security main restricted universe multiverse
SOURCES

cleanup() {
  local status=$?
  sudo rm -rf "$HOME/.cache/playwright-apt/archives/partial" "$HOME/.cache/playwright-apt/lists/partial" || true
  sudo rm -f "$HOME/.cache/playwright-apt/archives/lock" "$HOME/.cache/playwright-apt/lists/lock" || true
  sudo chown -R "$(id -u):$(id -g)" "$HOME/.cache/playwright-apt" || true
  exit "$status"
}
trap cleanup EXIT

apt_opts=(
  -o "Dir::Cache::archives=$HOME/.cache/playwright-apt/archives"
  -o "Dir::State::lists=$HOME/.cache/playwright-apt/lists"
  -o "Dir::Etc::sourcelist=$source_list"
  -o "Dir::Etc::sourceparts=-"
  -o "Acquire::Retries=3"
  -o "APT::Get::List-Cleanup=0"
  -o "APT::Keep-Downloaded-Packages=true"
  -o "Binary::apt::APT::Keep-Downloaded-Packages=true"
)

if sudo env DEBIAN_FRONTEND=noninteractive apt-get "${apt_opts[@]}" --no-download -y install --no-install-recommends "${packages[@]}" >/dev/null 2>&1; then
  exit 0
fi
sudo apt-get "${apt_opts[@]}" update
sudo env DEBIAN_FRONTEND=noninteractive apt-get "${apt_opts[@]}" -y install --no-install-recommends "${packages[@]}"
