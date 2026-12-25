#!/usr/bin/env bash
# Prune old atomic release directories in /opt/vertex-web/releases on QuantVPS (audit P0-1).
# Default: read-only preview (keep / delete / skip / summary lines).
# --apply: two-phase deletion outside US trading hours (09:15-16:05 New York time, Mon-Fri)
#          and the QuantVPS deploy blackout (../lib/deploy-blackout.sh), and
#          outside the 02:15-03:30 UTC maintenance window:
#          1. Under vertex-web-restart.lock (no wait), rename up to LIMIT (default 3) expired
#             release directories to `.prune-<id>` after re-checking `current`, `.staged-release`,
#             systemd `ExecStart`/`WorkingDirectory`, and `/proc/<pid>/(cwd|exe|fd/*|maps|cmdline)`
#             active references in one pass (fail closed if /proc is unreadable).
#          2. Release the lock, re-check active references, then delete `.prune-*` directories
#             with `nice` and `ionice -c3`.
#
# Retention policy:
#   - Keep newest 5 healthy releases (directories matching <40-hex>-<YYYYMMDDTHHMMSSZ> with
#     RELEASE_SHA and without FAILED).
#   - Keep newest 2 FAILED releases (matching pattern with FAILED).
#   - Never delete: `current` symlink target, `.staged-release` target, `*.staging`, directories
#     referenced by any running process or systemd unit, or non-matching names.
#
# Audit log: ${XDG_STATE_HOME:-$HOME/.local/state}/vertex-release-prune.log on QuantVPS.
# Usage: infra/quant-vps/web/prune-releases.sh [--apply]
# Exit codes: 0 done/preview/trading-hours skip; 2 usage; 3 precondition failed; 8 restart lock
#   held; 11 lock file error; 13 partial/unknown during rename or delete.
# Test hooks: VERTEX_WEB_SSH, VERTEX_WEB_ROOT, VERTEX_RESTART_LOCK, VERTEX_PRUNE_NY_TIME,
#   VERTEX_PRUNE_UTC_TIME, VERTEX_PRUNE_LIMIT, VERTEX_PRUNE_PROC_DIR, VERTEX_PRUNE_LOG.
set -uo pipefail

APPLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    *) echo "usage: $0 [--apply]" >&2; exit 2 ;;
  esac
done

read -r -a SSH_CMD <<<"${VERTEX_WEB_SSH:-ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 quantvps}"
WEB_ROOT="${VERTEX_WEB_ROOT:-/opt/vertex-web}"
KEEP_HEALTHY=5
KEEP_FAILED=2
LIMIT="${VERTEX_PRUNE_LIMIT:-3}"
PROC_DIR="${VERTEX_PRUNE_PROC_DIR:-/proc}"
LOG_PATH="${VERTEX_PRUNE_LOG:-}"

# shellcheck source=infra/quant-vps/lib/deploy-blackout.sh
source "$(dirname "${BASH_SOURCE[0]}")/../lib/deploy-blackout.sh" || { echo "NOT PRUNED: cannot read lib/deploy-blackout.sh" >&2; exit 3; }

remote() { timeout "${2:-120}" "${SSH_CMD[@]}" "$1"; }

check_window() {
  local ny utc dow hhmm utc_hhmm
  ny="${VERTEX_PRUNE_NY_TIME:-$(TZ=America/New_York date '+%F %u %H%M %Z' 2>/dev/null || true)}"
  [[ ! "$ny" =~ ^[1-7]\  ]] || ny="- $ny"
  if ! [[ "$ny" =~ ^[-0-9]+\ ([1-7])\ ([0-2][0-9][0-5][0-9])\ (EST|EDT)$ ]]; then
    echo "NOT PRUNED: cannot read New York time ($ny)"
    return 1
  fi
  dow="${BASH_REMATCH[1]}"
  hhmm="${BASH_REMATCH[2]}"
  if [ "$dow" -le 5 ] && [ "$((10#$hhmm))" -ge 915 ] && [ "$((10#$hhmm))" -lt 1605 ]; then
    echo "NOT PRUNED: US trading hours ($ny; allowed outside Mon-Fri 09:15-16:05 NY)"
    return 1
  fi
  if ! deploy_allowed "$ny"; then
    echo "NOT PRUNED: deploy blackout (${BLACKOUT_REASON:-guard error})"
    return 1
  fi
  utc="${VERTEX_PRUNE_UTC_TIME:-$(date -u '+%H%M' 2>/dev/null || true)}"
  if ! [[ "$utc" =~ ^([0-2][0-9][0-5][0-9])$ ]]; then
    echo "NOT PRUNED: cannot read UTC time ($utc)"
    return 1
  fi
  utc_hhmm="${BASH_REMATCH[1]}"
  if [ "$((10#$utc_hhmm))" -ge 215 ] && [ "$((10#$utc_hhmm))" -lt 330 ]; then
    echo "NOT PRUNED: UTC maintenance window ($utc_hhmm UTC; allowed outside 02:15-03:30 UTC)"
    return 1
  fi
  return 0
}

if [ "$APPLY" = 1 ]; then
  check_window || exit 0
fi

# Single-pass active release collector (runs remotely in PLAN_CMD, RENAME_CMD, and DEL_CMD).
# Avoids O(releases * pids * fds) fork loops; fails closed if $PROC_DIR is unreadable.
ACTIVE_LIB="
load_active_releases() {
  [ -d '$PROC_DIR' ] && [ -r '$PROC_DIR' ] || { echo 'ERR proc unavailable' >&2; return 3; }
  local rel_root cur staged
  rel_root=\$(readlink -f '$WEB_ROOT/releases' 2>/dev/null || true)
  [ -n \"\$rel_root\" ] || { echo 'ERR missing releases dir' >&2; return 3; }
  ACTIVE_TEXT=''
  cur=\$(readlink -f '$WEB_ROOT/current' 2>/dev/null || true)
  [ -z \"\$cur\" ] || ACTIVE_TEXT+=\"\$cur\"\$'\\n'
  staged=\$(cat '$WEB_ROOT/.staged-release' 2>/dev/null || true)
  [ -z \"\$staged\" ] || ACTIVE_TEXT+=\"\$rel_root/\$staged\"\$'\\n'
  if command -v systemctl >/dev/null 2>&1; then
    ACTIVE_TEXT+=\$(systemctl show vertex-web -p ExecStart -p WorkingDirectory --value 2>/dev/null || true)\$'\\n'
  fi
  # Single pass over /proc/[0-9]*/{cwd,exe,fd/*} via find -printf '%l\n' (zero per-FD forks).
  ACTIVE_TEXT+=\$(find '$PROC_DIR' -maxdepth 3 \\( -path '$PROC_DIR/[0-9]*/cwd' -o -path '$PROC_DIR/[0-9]*/exe' -o -path '$PROC_DIR/[0-9]*/fd/*' \\) -printf '%l\\n' 2>/dev/null | grep -F \"\$rel_root/\" || true)\$'\\n'
  # Single pass over maps and cmdline for processes referencing releases/.
  ACTIVE_TEXT+=\$(grep -hF \"\$rel_root/\" '$PROC_DIR'/[0-9]*/maps 2>/dev/null || true)\$'\\n'
  ACTIVE_TEXT+=\$(for c in '$PROC_DIR'/[0-9]*/cmdline; do
    pid=\${c#'$PROC_DIR'/}; pid=\${pid%/cmdline}
    [ \"\$pid\" = \"\$\$\" ] || [ \"\$pid\" = \"\${BASHPID:-0}\" ] && continue
    tr '\\0' ' ' <\"\$c\" 2>/dev/null | grep -F \"\$rel_root/\" || true
  done)\$'\\n'
}
is_release_in_use() {
  local target=\"\$1\"
  [ -n \"\$target\" ] || return 1
  grep -qF \"\$target\" <<<\"\$ACTIVE_TEXT\"
}
"

PLAN_CMD=": plan; set -eu
cd '$WEB_ROOT'
[ -d releases ] && [ ! -L releases ] || { echo 'ERR missing releases dir'; exit 3; }
$ACTIVE_LIB
load_active_releases || exit 3
for d in releases/* releases/.prune-*; do
  [ -e \"\$d\" ] || [ -L \"\$d\" ] || continue
  base=\${d#releases/}
  real=\$(readlink -f \"\$d\" 2>/dev/null || true)
  kind=other
  if [ -L \"\$d\" ] || [ ! -d \"\$d\" ]; then kind=skip
  elif [[ \"\$base\" == .prune-* ]]; then kind=staged_prune
  elif [[ \"\$base\" == *.staging ]]; then kind=staging
  elif [[ \"\$base\" =~ ^[0-9a-f]{40}-[0-9]{8}T[0-9]{6}Z\$ ]]; then
    if [ -f \"\$d/FAILED\" ]; then kind=failed
    elif [ -f \"\$d/RELEASE_SHA\" ]; then kind=healthy
    else kind=incomplete
    fi
  fi
  in_use=0
  if [ -n \"\$real\" ] && is_release_in_use \"\$real\"; then in_use=1; fi
  echo \"ENTRY \$base \$kind \$in_use\"
done"

raw_plan="$(remote "$PLAN_CMD" 120 2>&1)" || {
  echo "NOT PRUNED: remote plan failed: ${raw_plan:-no answer}"
  exit 3
}

healthy_list=()
failed_list=()
pre_pruned=()
skip_list=()

while IFS=' ' read -r tag name kind in_use; do
  [ "$tag" = "ENTRY" ] || continue
  case "$kind:$in_use" in
    staged_prune:0) pre_pruned+=("$name") ;;
    staged_prune:1) skip_list+=("$name (in use)") ;;
    healthy:1) healthy_list+=("INUSE|$name") ;;
    healthy:0) healthy_list+=("FREE|$name") ;;
    failed:1) failed_list+=("INUSE|$name") ;;
    failed:0) failed_list+=("FREE|$name") ;;
    *) skip_list+=("$name ($kind)") ;;
  esac
done <<<"$raw_plan"

sort_newest() {
  if [ $# -eq 0 ]; then return; fi
  printf '%s\n' "$@" | awk -F'-' '{ print $NF "\t" $0 }' | sort -r | cut -f2-
}

delete_candidates=()
kept_healthy=0
kept_failed=0

while IFS= read -r item; do
  [ -n "$item" ] || continue
  state="${item%%|*}"
  name="${item#*|}"
  if [ "$state" = "INUSE" ]; then
    echo "keep healthy $name (in use)"
    kept_healthy=$((kept_healthy + 1))
  elif [ "$kept_healthy" -lt "$KEEP_HEALTHY" ]; then
    echo "keep healthy $name"
    kept_healthy=$((kept_healthy + 1))
  else
    echo "delete healthy $name"
    delete_candidates+=("$name")
  fi
done < <(sort_newest "${healthy_list[@]}")

while IFS= read -r item; do
  [ -n "$item" ] || continue
  state="${item%%|*}"
  name="${item#*|}"
  if [ "$state" = "INUSE" ]; then
    echo "keep failed $name (in use)"
    kept_failed=$((kept_failed + 1))
  elif [ "$kept_failed" -lt "$KEEP_FAILED" ]; then
    echo "keep failed $name"
    kept_failed=$((kept_failed + 1))
  else
    echo "delete failed $name"
    delete_candidates+=("$name")
  fi
done < <(sort_newest "${failed_list[@]}")

for s in "${skip_list[@]}"; do
  echo "skip $s"
done
for p in "${pre_pruned[@]}"; do
  echo "leftover $p"
done

total_candidates=$((${#pre_pruned[@]} + ${#delete_candidates[@]}))
if [ "$APPLY" = 0 ]; then
  echo "summary: mode=preview kept_healthy=$kept_healthy kept_failed=$kept_failed delete_candidates=${#delete_candidates[@]} leftover=${#pre_pruned[@]}"
  exit 0
fi

LOCK="${VERTEX_RESTART_LOCK:-${XDG_STATE_HOME:-$HOME/.local/state}/vertex-web-restart.lock}"
mkdir -p "$(dirname "$LOCK")"
{ exec 9>"$LOCK"; } 2>/dev/null || { echo "NOT PRUNED: cannot open lock file $LOCK"; exit 11; }
flock -n 9
lock_rc=$?
[ "$lock_rc" != 1 ] || { echo "NOT PRUNED: restart lock held"; exit 8; }
[ "$lock_rc" = 0 ] || { echo "NOT PRUNED: cannot lock $LOCK (flock exit $lock_rc)"; exit 11; }

to_delete=("${pre_pruned[@]}")
remaining=$((LIMIT - ${#to_delete[@]}))
to_rename=()
if [ "$remaining" -gt 0 ] && [ "${#delete_candidates[@]}" -gt 0 ]; then
  for ((i=${#delete_candidates[@]}-1; i>=0 && ${#to_rename[@]}<remaining; i--)); do
    to_rename+=("${delete_candidates[$i]}")
  done
fi

renamed_ok=0
partial=0
if [ "${#to_rename[@]}" -gt 0 ]; then
  names_arg="$(printf "'%s' " "${to_rename[@]}")"
  RENAME_CMD=": rename; set -eu
cd '$WEB_ROOT/releases'
$ACTIVE_LIB
load_active_releases || exit 3
log_file='${LOG_PATH}'
[ -n \"\$log_file\" ] || log_file=\"\${XDG_STATE_HOME:-\$HOME/.local/state}/vertex-release-prune.log\"
mkdir -p \"\$(dirname \"\$log_file\")\" 2>/dev/null || true
now=\$(date -u +%Y-%m-%dT%H:%M:%SZ)
for name in $names_arg; do
  [ -d \"\$name\" ] && [ ! -L \"\$name\" ] || continue
  real=\$(readlink -f \"\$name\" 2>/dev/null || true)
  if [ -n \"\$real\" ] && is_release_in_use \"\$real\"; then echo \"SKIP_INUSE \$name\"; continue; fi
  sha=\$(cat \"\$name/RELEASE_SHA\" 2>/dev/null || echo none)
  mv -T \"\$name\" \".prune-\$name\"
  printf '%s rename %s %s\\n' \"\$now\" \"\$name\" \"\$sha\" >>\"\$log_file\" 2>/dev/null || true
  echo \"RENAMED .prune-\$name\"
done"
  if ren_out="$(remote "$RENAME_CMD" 60 2>&1)"; then
    while IFS=' ' read -r tag p; do
      if [ "$tag" = "RENAMED" ]; then
        to_delete+=("$p")
        renamed_ok=$((renamed_ok + 1))
      elif [ "$tag" = "SKIP_INUSE" ]; then
        echo "skip $p (in use under lock)"
      fi
    done <<<"$ren_out"
  else
    echo "warning: rename step failed: ${ren_out:-no answer}"
    partial=1
  fi
fi

# Release restart lock before deleting directories.
flock -u 9
exec 9>&-

deleted_ok=0
for item in "${to_delete[@]}"; do
  [ -n "$item" ] || continue
  DEL_CMD=": delete; set -eu
cd '$WEB_ROOT/releases'
[ -d '$item' ] && [ ! -L '$item' ] || exit 0
$ACTIVE_LIB
load_active_releases || exit 3
real=\$(readlink -f '$item' 2>/dev/null || true)
if [ -n \"\$real\" ] && is_release_in_use \"\$real\"; then echo 'SKIP_INUSE'; exit 2; fi
if command -v ionice >/dev/null 2>&1; then nice -n 19 ionice -c3 rm -rf -- '$item'; else nice -n 19 rm -rf -- '$item'; fi"
  if remote "$DEL_CMD" 300 >/dev/null 2>&1; then
    echo "deleted $item"
    deleted_ok=$((deleted_ok + 1))
  else
    echo "warning: failed to delete $item"
    partial=1
  fi
done

leftover_folders=$((${#to_delete[@]} - deleted_ok))
[ "$leftover_folders" -ge 0 ] || leftover_folders=0
over_after=$((total_candidates - deleted_ok))
[ "$over_after" -ge 0 ] || over_after=0
remote ": log-run; log_file='${LOG_PATH}'; [ -n \"\$log_file\" ] || log_file=\"\${XDG_STATE_HOME:-\$HOME/.local/state}/vertex-release-prune.log\"; mkdir -p \"\$(dirname \"\$log_file\")\" 2>/dev/null || true; printf '%s run renamed=%d deleted=%d keep=%d keep_failed=%d leftover=%d rc=%d\\n' \"\$(date -u +%Y-%m-%dT%H:%M:%SZ)\" '$renamed_ok' '$deleted_ok' '$KEEP_HEALTHY' '$KEEP_FAILED' '$leftover_folders' '$partial' >>\"\$log_file\" 2>/dev/null || true" 30 >/dev/null 2>&1 || true

echo "summary: mode=apply renamed=$renamed_ok deleted=$deleted_ok over_after=$over_after leftover_folders=$leftover_folders"
[ "$partial" = 0 ] || exit 13
exit 0
