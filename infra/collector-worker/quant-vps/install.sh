#!/usr/bin/env bash
# Installs the background collector worker daemon on QuantVPS (research only: sector_rotation,
# sector_breadth, flow; no order, arming, risk-gate, or deployment calls).
# See docs/vertex-rebuild/designs/vertex-arch-f8x9-p2-async-collectors/design.md.
#
# Run it on the rig from a clean checkout of the commit to deploy (dependencies installed):
#   infra/collector-worker/quant-vps/install.sh                 build, copy and install on QuantVPS
#   infra/collector-worker/quant-vps/install.sh --build-only DIR build the files into DIR only (no ssh)
#
# QuantVPS has no bun and no source checkout. The script bundles scripts/vertex-collector-worker.ts
# with `bun build --target=node --format=esm` into one file, installs it with SOURCE_SHA in
# /opt/vertex-collector-worker, and enables vertex-collector-worker.service using Node at
# /opt/vertex-autopilot/bin/node. Previous bundles stay as *.prev for rollback.
#
# It never writes secrets. It requires the root-only 0600 environment file
# /etc/vertex-collector-worker/worker.env (DATABASE_URL, VERTEX_HISTORY_URL,
# VERTEX_DEPLOY_STATUS_TOKEN, QUANTDATA_API_BASE_URL, QUANTDATA_API_KEY, and optional
# VERTEX_PRICE_ALERTS_NTFY_* / VERTEX_ALERT_POST_URL / VERTEX_ALERT_CHANNEL).
#
# Environment:
#   VERTEX_COLLECTOR_SSH          remote command prefix (default: ssh to the `quantvps` alias)
#   VERTEX_COLLECTOR_ALLOW_DIRTY  1 = allow uncommitted changes (SOURCE_SHA gets "-dirty")
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(git -C "$here" rev-parse --show-toplevel)"
bundle=vertex-collector-worker.mjs

fail() {
  echo "install.sh: $*" >&2
  exit 1
}

usage() {
  sed -n '7,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,3\}//' >&2
  exit 2
}

stage() {
  local out sha
  sha="$(git -C "$root" rev-parse HEAD)"
  if [ -n "$(git -C "$root" status --porcelain)" ]; then
    [ "${VERTEX_COLLECTOR_ALLOW_DIRTY:-}" = 1 ] || fail "uncommitted changes in $root; commit first"
    sha="$sha-dirty"
  fi
  mkdir -p "$1"
  out="$(cd "$1" && pwd)"
  (cd "$root" && bun build scripts/vertex-collector-worker.ts --target=node --format=esm \
    --external pg-native \
    --outfile "$out/$bundle" >/dev/null) || fail "bun build failed"
  printf '%s\n' "$sha" >"$out/SOURCE_SHA"
  cp "$here/vertex-collector-worker.service" "$out/"
  remote_step >"$out/remote-install.sh"
}

remote_step() {
  cat <<'REMOTE'
set -euo pipefail
src="$1"
prefix="${VERTEX_INSTALL_ROOT:-}"
read -r -a systemctl_cmd <<<"${VERTEX_SYSTEMCTL:-systemctl}"
fail() { echo "remote install: $*" >&2; exit 1; }
node="$prefix/opt/vertex-autopilot/bin/node"
app="$prefix/opt/vertex-collector-worker"
units="$prefix/etc/systemd/system"
env_file="$prefix/etc/vertex-collector-worker/worker.env"
bundle=vertex-collector-worker.mjs
[ -x "$node" ] || fail "missing $node (install the Autopilot tick first)"
[ -f "$env_file" ] || fail "missing /etc/vertex-collector-worker/worker.env"
"$node" --check "$src/$bundle" || fail "the bundle does not parse with $node"
install -d -m 0755 "$app"
if [ -f "$app/$bundle" ] && ! cmp -s "$src/$bundle" "$app/$bundle"; then
  for file in "$bundle" SOURCE_SHA; do
    if [ -f "$app/$file" ]; then cp -p "$app/$file" "$app/$file.prev"; fi
  done
fi
for file in "$bundle" SOURCE_SHA; do
  install -m 0644 "$src/$file" "$app/$file"
done
install -d -m 0755 "$units"
install -m 0644 "$src/vertex-collector-worker.service" "$units/"
"${systemctl_cmd[@]}" daemon-reload
"${systemctl_cmd[@]}" enable vertex-collector-worker.service
"${systemctl_cmd[@]}" restart vertex-collector-worker.service
"${systemctl_cmd[@]}" is-active --quiet vertex-collector-worker.service || fail "service is not active"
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
    source "$here/../../quant-vps/lib/market-hours-guard.sh"
    read -r -a ssh_cmd <<<"${VERTEX_COLLECTOR_SSH:-ssh -o BatchMode=yes -o ConnectTimeout=15 quantvps}"
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    stage "$work"
    # The build takes time: check again right before the install.
    # shellcheck source=infra/quant-vps/lib/market-hours-guard.sh
    source "$here/../../quant-vps/lib/market-hours-guard.sh"
    tar -C "$work" -czf - . | "${ssh_cmd[@]}" \
      'set -e; t="$(mktemp -d)"; trap "rm -rf \"$t\"" EXIT; tar -xzf - -C "$t"; bash "$t/remote-install.sh" "$t"'
    ;;
  *) usage ;;
esac
