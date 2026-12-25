#!/usr/bin/env bash
# Installs the committed vertex-web.service on QuantVPS (roadmap P0-2, audit P0-1).
# Run on the rig from a checkout of the commit to install:
#   infra/quant-vps/web/install-web-unit.sh --check           read-only: prerequisites and the unit diff
#   infra/quant-vps/web/install-web-unit.sh                   back up the installed unit, install, daemon-reload
#   infra/quant-vps/web/install-web-unit.sh --rollback <TS>   restore the unit saved as unit-backup-<TS>
#
# It never starts, stops or restarts a unit: the restart goes through restart-when-idle.sh. It
# changes nothing when a prerequisite fails (exit 3). Prerequisites on the host:
#   - user vertex-web: a system account (UID 1-999) with a nologin shell;
#   - /opt/vertex-web, /opt/vertex-web/shared, and /opt/vertex-web/releases owned by root and not
#     writable by others; /opt/vertex-web/bin/node owned by root, executable, and not writable;
#   - /opt/vertex-web/shared/private owned by root with mode 0711 or 0755;
#   - /opt/vertex-web/shared/private/basic-app-named owned by vertex-web (mode 0700), with
#     .prod.vars (mode 0600) owned by vertex-web;
#   - /opt/vertex-web/current is a root-owned symlink resolving strictly inside
#     /opt/vertex-web/releases/, whose release directory holds root-owned, non-world-writable
#     RELEASE_SHA, apps/web/dist/server/index.js, apps/web/dist/client,
#     infra/quant-vps/web/run-server.mjs, node_modules/vinext, and node_modules/pg;
#   - no drop-in directory /etc/systemd/system/vertex-web.service.d.
# Backups: /var/lib/vertex-web/unit-backup-<TS>/vertex-web.service (root, 0700 directory).
#
# Environment: VERTEX_WEB_UNIT_SSH (remote command prefix, default ssh to `quantvps`);
#   VERTEX_WEB_UNIT_ALLOW_DIRTY=1 installs a unit file that differs from HEAD (tests only).
# Exit codes: 0 done; 2 usage; 3 a prerequisite failed or the deploy blackout, nothing changed; 4 install or rollback failed.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  sed -n '4,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,3\}//' >&2
  exit 2
}

remote_step() {
  cat <<'REMOTE'
set -euo pipefail
mode="$1" src="$2" ts="${3:-}"
prefix="${VERTEX_INSTALL_ROOT:-}"
read -r -a systemctl_cmd <<<"${VERTEX_SYSTEMCTL:-systemctl}"
read -r -a analyze_cmd <<<"${VERTEX_SYSTEMD_ANALYZE:-systemd-analyze}"
read -r -a getent_cmd <<<"${VERTEX_GETENT:-getent}"
root_owner="${VERTEX_ROOT_OWNER:-root}"
web_owner="${VERTEX_WEB_OWNER:-vertex-web}"
unit="$prefix/etc/systemd/system/vertex-web.service"
backups="$prefix/var/lib/vertex-web"
opt="$prefix/opt/vertex-web"
shared="$opt/shared"
releases="$opt/releases"
current="$opt/current"
state="$shared/private/basic-app-named"
problems=0
problem() { echo "prerequisite: $*"; problems=$((problems + 1)); }
owned() { # owned <path> <owner> <mode regex>
  [ -e "$1" ] && [ ! -L "$1" ] && [ "$(stat -c '%U' "$1")" = "$2" ] && [[ "$(stat -c '%a' "$1")" =~ ^($3)$ ]]
}

if [ "$mode" = rollback ]; then
  saved="$backups/unit-backup-$ts/vertex-web.service"
  [ -f "$saved" ] && [ ! -L "$saved" ] || { echo "no saved unit $saved"; exit 3; }
  install -m 0644 "$saved" "$unit" || exit 4
  "${systemctl_cmd[@]}" daemon-reload || exit 4
  echo "restored the unit of unit-backup-$ts; not restarted: run infra/quant-vps/web/restart-when-idle.sh"
  exit 0
fi

entry="$("${getent_cmd[@]}" passwd vertex-web || true)"
uid="$(cut -d: -f3 <<<"$entry")"
shell="$(cut -d: -f7 <<<"$entry")"
if [ -z "$entry" ]; then
  problem "user vertex-web does not exist"
elif ! [[ "$uid" =~ ^[0-9]+$ ]] || [ "$uid" -ge 1000 ] || [ "$uid" -eq 0 ]; then
  problem "user vertex-web must be a system account (UID 1-999), not UID $uid"
elif [[ "$shell" != */nologin && "$shell" != */false ]]; then
  problem "user vertex-web must have a nologin shell, not $shell"
fi

for dir in "$opt" "$shared" "$releases"; do
  owned "$dir" "$root_owner" '7[05][05]' || problem "$dir must be a directory owned by $root_owner and not writable by others"
done
if owned "$opt/bin/node" "$root_owner" '7[05][05]'; then
  "$opt/bin/node" --version >/dev/null || problem "$opt/bin/node does not run"
else
  problem "$opt/bin/node must be an executable owned by $root_owner and not writable by others"
fi
owned "$shared/private" "$root_owner" '7[15][15]' || problem "$shared/private must be owned by $root_owner and searchable by the service user (mode 0711 or 0755)"
owned "$state" "$web_owner" 700 || problem "$state must be owned by $web_owner with mode 0700"
owned "$state/.prod.vars" "$web_owner" 600 || problem "$state/.prod.vars must be owned by $web_owner with mode 0600"

if [ ! -L "$current" ]; then
  problem "$current must be a symlink pointing inside $releases"
elif [ "$(stat -c '%U' "$current")" != "$root_owner" ]; then
  problem "$current symlink must be owned by $root_owner"
else
  releases_real="$(readlink -f "$releases" 2>/dev/null || true)"
  target_real="$(readlink -f "$current" 2>/dev/null || true)"
  if [ -z "$releases_real" ] || [ -z "$target_real" ] || [[ "$target_real" != "$releases_real"/* ]] || [ ! -d "$target_real" ]; then
    problem "$current must resolve to a release directory strictly inside $releases"
  else
    for dir in "" apps/web/dist apps/web/dist/server apps/web/dist/client node_modules/vinext node_modules/pg; do
      p="${target_real}${dir:+/$dir}"
      owned "$p" "$root_owner" '7[05][05]' || problem "$p must be a directory owned by $root_owner and not writable by others"
    done
    for file in RELEASE_SHA apps/web/dist/server/index.js infra/quant-vps/web/run-server.mjs; do
      p="$target_real/$file"
      owned "$p" "$root_owner" '6[04][04]' || problem "$p must be a file owned by $root_owner and not writable by others"
    done
  fi
fi

[ ! -e "$unit.d" ] || problem "$unit.d exists; a drop-in would change the installed unit"
"${analyze_cmd[@]}" verify "$src/vertex-web.service" || problem "systemd-analyze verify failed for the committed unit"

if [ -f "$unit" ]; then
  diff -u "$unit" "$src/vertex-web.service" || true
else
  echo "no installed unit at $unit"
fi
if [ "$problems" -gt 0 ]; then
  echo "NOT INSTALLED: $problems prerequisite(s) failed"
  exit 3
fi
if [ "$mode" = check ]; then
  echo "check: all prerequisites pass (nothing changed)"
  exit 0
fi

install -d -m 0700 "$backups" || exit 4
backup="$backups/unit-backup-$ts"
install -d -m 0700 "$backup" || exit 4
if [ -f "$unit" ]; then cp -p "$unit" "$backup/vertex-web.service" || exit 4; fi
install -m 0644 "$src/vertex-web.service" "$unit" || exit 4
"${systemctl_cmd[@]}" daemon-reload || exit 4
echo "installed the committed unit (backup: unit-backup-$ts); not restarted: run infra/quant-vps/web/restart-when-idle.sh"
REMOTE
}

case "${1:-}" in
  --check) [ $# -eq 1 ] || usage; mode=check ts="" ;;
  "") mode=install ts="$(date -u +%Y%m%dT%H%M%SZ)" ;;
  --rollback)
    [ $# -eq 2 ] && [[ "$2" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || usage
    mode=rollback ts="$2"
    ;;
  *) usage ;;
esac

if [ "${VERTEX_WEB_UNIT_ALLOW_DIRTY:-}" = 1 ]; then
  echo "WARNING: VERTEX_WEB_UNIT_ALLOW_DIRTY=1: the unit file is not checked against HEAD (tests only)" >&2
fi
if [ "$mode" != rollback ] && [ "${VERTEX_WEB_UNIT_ALLOW_DIRTY:-}" != 1 ] &&
  ! git -C "$here" diff --quiet HEAD -- vertex-web.service; then
  echo "NOT INSTALLED: infra/quant-vps/web/vertex-web.service differs from HEAD; commit it first" >&2
  exit 3
fi
if [ "$mode" = install ]; then
  # Fail closed during the deploy blackout. --check and --rollback always run.
  # shellcheck source=infra/quant-vps/lib/market-hours-guard.sh
  source "$here/../lib/market-hours-guard.sh"
fi
read -r -a ssh_cmd <<<"${VERTEX_WEB_UNIT_SSH:-ssh -o BatchMode=yes -o ConnectTimeout=15 quantvps}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp "$here/vertex-web.service" "$work/"
remote_step >"$work/remote-install.sh"
tar -C "$work" -czf - . | "${ssh_cmd[@]}" \
  "set -e; t=\"\$(mktemp -d)\"; trap 'rm -rf \"\$t\"' EXIT; tar -xzf - -C \"\$t\"; bash \"\$t/remote-install.sh\" $mode \"\$t\" $ts"
