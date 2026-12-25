#!/usr/bin/env bash
# Shared installer for Node-bundled periodic QuantVPS collectors.
#
# Sourced by thin per-collector wrappers (infra/{flow,research-screen,sector-rotation,valuation-scan}/quant-vps/install.sh
# infra/openbb/{freshness,overdue}/install.sh and infra/quant-vps/margin-alert/install.sh), which set:
#   here        directory holding <unit>.service, <unit>.timer, and optional <unit>.service.d/
#   unit        systemd unit base name (e.g. vertex-flow)
#   entry       repository-relative TypeScript entry point (e.g. scripts/vertex-flow-tick.ts)
#   bundle      output bundle filename (e.g. vertex-flow-tick.mjs)
#   env_prefix  prefix for <PREFIX>_SSH and <PREFIX>_ALLOW_DIRTY (e.g. VERTEX_FLOW)
#   dropins     drop-in handling mode: none | strict | sector-rotation-legacy
set -euo pipefail

_collector_lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
_collector_caller="${BASH_SOURCE[1]:-$0}"

fail() {
  echo "install.sh: $*" >&2
  exit 1
}

usage() {
  cat >&2 <<USAGE
Usage:
  ${_collector_caller}                 build, copy, and install on QuantVPS
  ${_collector_caller} --build-only DIR build staged files into DIR only (no ssh)
USAGE
  exit 2
}

for _var in here unit entry bundle env_prefix dropins; do
  [ -n "${!_var:-}" ] || fail "missing required collector config variable: $_var"
done
[[ "$unit" =~ ^[a-z0-9][a-z0-9-]*$ ]] || fail "invalid collector unit name: $unit"
[[ "$bundle" =~ ^[a-z0-9][a-z0-9.-]*\.mjs$ ]] || fail "invalid collector bundle name: $bundle"
[[ "$env_prefix" =~ ^[A-Z][A-Z0-9_]*$ ]] || fail "invalid collector env_prefix: $env_prefix"
case "$dropins" in
  none | strict | sector-rotation-legacy) ;;
  *) fail "invalid collector dropins mode: $dropins" ;;
esac

root="$(git -C "$here" rev-parse --show-toplevel)"

# Writes the bundle, SOURCE_SHA, the units, optional drop-ins, and remote-install.sh into $1.
stage() {
  local out sha allow_dirty_var
  allow_dirty_var="${env_prefix}_ALLOW_DIRTY"
  sha="$(git -C "$root" rev-parse HEAD)"
  if [ -n "$(git -C "$root" status --porcelain)" ]; then
    [ "${!allow_dirty_var:-}" = 1 ] || fail "uncommitted changes in $root; commit first"
    sha="$sha-dirty"
  fi
  if [ "$dropins" = "none" ]; then
    mkdir -p "$1"
  else
    mkdir -p "$1/$unit.service.d"
  fi
  # Absolute, because the build below runs from the repository root.
  out="$(cd "$1" && pwd)"
  # Build from the repository root so bundle module comments stay repository-relative.
  (cd "$root" && bun build "$entry" --target=node --format=esm \
    --outfile "$out/$bundle" >/dev/null) || fail "bun build failed"
  printf '%s\n' "$sha" >"$out/SOURCE_SHA"
  cp "$here/$unit.service" "$here/$unit.timer" "$out/"
  if [ "$dropins" != "none" ]; then
    cp "$here/$unit.service.d/agent-key.conf" \
      "$here/$unit.service.d/alert-route.conf" "$out/$unit.service.d/"
  fi
  emit_remote_step >"$out/remote-install.sh"
}

# Emits the QuantVPS remote install script. Config values are shell-quoted first, followed by a
# single-quoted heredoc so no remote variable expands on the rig.
emit_remote_step() {
  printf 'unit=%q\n' "$unit"
  printf 'bundle=%q\n' "$bundle"
  printf 'dropins=%q\n' "$dropins"
  cat <<'REMOTE'
set -euo pipefail
src="$1"
prefix="${VERTEX_INSTALL_ROOT:-}"
read -r -a systemctl_cmd <<<"${VERTEX_SYSTEMCTL:-systemctl}"
fail() { echo "remote install: $*" >&2; exit 1; }
node="$prefix/opt/vertex-autopilot/bin/node"
app="$prefix/opt/$unit"
units="$prefix/etc/systemd/system"
[ -x "$node" ] || fail "missing $node (install the Autopilot tick first)"
[ -f "$prefix/etc/vertex-autopilot/autopilot.env" ] || fail "missing /etc/vertex-autopilot/autopilot.env"

check_env_file() {
  local path="$1" display="$2" value_regex="$3"
  shift 3
  [ -f "$path" ] && [ ! -L "$path" ] && [ "$(stat -c '%a %u' "$path")" = "600 $(id -u)" ] ||
    fail "$display must be a regular file with mode 0600 owned by $(id -un)"
  for key in "$@"; do
    grep -q "^${key}=${value_regex}" "$path" || fail "$display has no ${key} value"
  done
}

key_env="$prefix/etc/$unit/agent-key.env"
alert_env="$prefix/etc/$unit/alert.env"
case "$dropins" in
  strict)
    if [ -e "$key_env" ] || [ -L "$key_env" ]; then
      check_env_file "$key_env" "/etc/$unit/agent-key.env" '[^[:space:]]' VERTEX_AGENT_API_KEY
    fi
    if [ -e "$alert_env" ] || [ -L "$alert_env" ]; then
      check_env_file "$alert_env" "/etc/$unit/alert.env" '[^[:space:]]' VERTEX_ALERT_POST_URL VERTEX_ALERT_CHANNEL
    fi
    ;;
  sector-rotation-legacy)
    if [ -e "$key_env" ] || [ -L "$key_env" ]; then
      check_env_file "$key_env" "/etc/$unit/agent-key.env" '.' VERTEX_AGENT_API_KEY
    fi
    ;;
  none) ;;
  *) fail "unknown dropins mode: $dropins" ;;
esac

"$node" --check "$src/$bundle" || fail "the bundle does not parse with $node"
install -d -m 0755 "$app"
# Keep the replaced pair as *.prev for rollback, only when the bundle changes, so a repeated
# install of the same build never overwrites the earlier version.
if [ -f "$app/$bundle" ] && ! cmp -s "$src/$bundle" "$app/$bundle"; then
  for file in "$bundle" SOURCE_SHA; do
    if [ -f "$app/$file" ]; then cp -p "$app/$file" "$app/$file.prev"; fi
  done
fi
for file in "$bundle" SOURCE_SHA; do
  install -m 0644 "$src/$file" "$app/$file"
done
install -d -m 0755 "$units"
install -m 0644 "$src/$unit.service" "$src/$unit.timer" "$units/"

case "$dropins" in
  strict)
    if [ -f "$key_env" ]; then
      install -d -m 0755 "$units/$unit.service.d"
      install -m 0644 "$src/$unit.service.d/agent-key.conf" "$units/$unit.service.d/"
    else
      rm -f "$units/$unit.service.d/agent-key.conf"
      echo "note: no /etc/$unit/agent-key.env; the service uses the Autopilot key"
    fi
    if [ -f "$alert_env" ]; then
      install -d -m 0755 "$units/$unit.service.d"
      install -m 0644 "$src/$unit.service.d/alert-route.conf" "$units/$unit.service.d/"
    else
      rm -f "$units/$unit.service.d/alert-route.conf"
      echo "note: no /etc/$unit/alert.env; chat fallback route not installed"
    fi
    ;;
  sector-rotation-legacy)
    if [ -f "$key_env" ]; then
      install -d -m 0755 "$units/$unit.service.d"
      install -m 0644 "$src/$unit.service.d/agent-key.conf" "$units/$unit.service.d/"
    else
      rm -f "$units/$unit.service.d/agent-key.conf"
      echo "note: no /etc/$unit/agent-key.env; the service uses the Autopilot key"
    fi
    if [ -f "$alert_env" ]; then
      install -d -m 0755 "$units/$unit.service.d"
      install -m 0600 "$src/$unit.service.d/alert-route.conf" "$units/$unit.service.d/"
    else
      echo "note: no /etc/$unit/alert.env; chat alert route not installed"
    fi
    ;;
  none) ;;
esac

"${systemctl_cmd[@]}" daemon-reload
"${systemctl_cmd[@]}" enable --now "$unit.timer"
"${systemctl_cmd[@]}" is-active --quiet "$unit.timer" || fail "timer is not active"
echo "installed $(cat "$app/SOURCE_SHA") ($(sha256sum "$app/$bundle" | cut -d' ' -f1))"
REMOTE
}

case "${1:-}" in
  --build-only)
    [ $# -eq 2 ] || usage
    stage "$2"
    echo "built $(cat "$2/SOURCE_SHA") in $2"
    ;;
  "")
    # Fail closed during the deploy blackout before touching QuantVPS.
    # shellcheck source=infra/quant-vps/lib/market-hours-guard.sh
    source "$_collector_lib_dir/market-hours-guard.sh"
    ssh_var="${env_prefix}_SSH"
    read -r -a ssh_cmd <<<"${!ssh_var:-ssh -o BatchMode=yes -o ConnectTimeout=15 quantvps}"
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    stage "$work"
    # The build takes time: check again right before the install.
    # shellcheck source=infra/quant-vps/lib/market-hours-guard.sh
    source "$_collector_lib_dir/market-hours-guard.sh"
    # One connection: the staged folder goes over stdin, the remote step unpacks and runs it.
    tar -C "$work" -czf - . | "${ssh_cmd[@]}" \
      'set -e; t="$(mktemp -d)"; trap "rm -rf \"$t\"" EXIT; tar -xzf - -C "$t"; bash "$t/remote-install.sh" "$t"'
    ;;
  *) usage ;;
esac
