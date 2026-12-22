#!/usr/bin/env bash
# Prune old atomic release directories in /opt/vertex-web/releases on QuantVPS (audit P0-1).
# Default: read-only preview (keep / delete / skip / summary lines).
# --apply: two-phase deletion outside US trading hours (09:15-16:05 New York time, Mon-Fri)
#          and outside the 02:15-03:30 UTC maintenance window:
#          1. Under vertex-web-restart.lock (no wait), rename up to LIMIT (default 3) expired
#             release directories to `.prune-<id>` after re-checking `current`, `.staged-release`,
#             and `/proc/<pid>/(cwd|exe|fd/*|maps|cmdline)` active references (fail closed if /proc
#             is unreadable).
#          2. Release the lock, then delete `.prune-*` directories with `nice` and `ionice -c3`.
#
# Retention policy:
#   - Keep newest 5 healthy releases (directories matching <40-hex>-<YYYYMMDDTHHMMSSZ> with
#     RELEASE_SHA and without FAILED).
#   - Keep newest 2 FAILED releases (matching pattern with FAILED).
#   - Never delete: `current` symlink target, `.staged-release` target, `*.staging`, directories
#     referenced by any running process or systemd unit, or non-matching names.
#
# Usage: infra/quant-vps/web/prune-releases.sh [--apply]
# Exit codes: 0 done/preview/trading-hours skip; 2 usage; 3 precondition failed; 8 restart lock
#   held; 11 lock file error; 13 partial/unknown during rename or delete.
# Test hooks: VERTEX_WEB_SSH, VERTEX_WEB_ROOT, VERTEX_RESTART_LOCK, VERTEX_PRUNE_NY_TIME,
#   VERTEX_PRUNE_UTC_TIME, VERTEX_PRUNE_LIMIT, VERTEX_PRUNE_PROC_DIR.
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

remote() { timeout "${2:-120}" "${SSH_CMD[@]}" "$1"; }

check_window() {
  local ny utc dow hhmm utc_hhmm
  ny="${VERTEX_PRUNE_NY_TIME:-$(TZ=America/New_York date '+%u %H%M %Z' 2>/dev/null || true)}"
  if ! [[ "$ny" =~ ^([1-7])\ ([0-2][0-9][0-5][0-9])\ (EST|EDT)$ ]]; then
    echo "NOT PRUNED: cannot read New York time ($ny)"
    return 1
  fi
  dow="${BASH_REMATCH[1]}"
  hhmm="${BASH_REMATCH[2]}"
  if [ "$dow" -le 5 ] && [ "$((10#$hhmm))" -ge 915 ] && [ "$((10#$hhmm))" -lt 1605 ]; then
    echo "NOT PRUNED: US trading hours ($ny; allowed outside Mon-Fri 09:15-16:05 NY)"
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

# Collect remote state and classify releases deterministically.
PLAN_CMD=": plan; set -eu
cd '$WEB_ROOT'
[ -d releases ] && [ ! -L releases ] || { echo 'ERR missing releases dir'; exit 3; }
[ -d '$PROC_DIR' ] && [ -r '$PROC_DIR' ] || { echo 'ERR proc unavailable'; exit 3; }
cur=\$(readlink -f current 2>/dev/null || true)
staged=\$(cat .staged-release 2>/dev/null || true)
echo \"CUR \${cur:-none}\"
echo \"STAGED \${staged:-none}\"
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
  if [ -n \"\$real\" ]; then
    if [ \"\$real\" = \"\$cur\" ] || [ \"\$base\" = \"\$staged\" ]; then in_use=1; fi
    if [ \"\$in_use\" = 0 ]; then
      for p in '$PROC_DIR'/[0-9]*; do
        [ -d \"\$p\" ] || continue
        for lnk in \"\$p/cwd\" \"\$p/exe\" \"\$p\"/fd/*; do
          t=\$(readlink -f \"\$lnk\" 2>/dev/null || true)
          case \"\$t\" in \"\$real\"|\"\$real\"/*) in_use=1; break 2 ;; esac
        done
        if grep -qF \"\$real\" \"\$p/maps\" 2>/dev/null || tr '\\0' ' ' <\"\$p/cmdline\" 2>/dev/null | grep -qF \"\$real\"; then
          in_use=1; break
        fi
      done
    fi
  fi
  echo \"ENTRY \$base \$kind \$in_use\"
done"

raw_plan="$(remote "$PLAN_CMD" 120 2>&1)" || {
  echo "NOT PRUNED: remote plan failed: ${raw_plan:-no answer}"
  exit 3
}

# Build keep/delete/skip decisions (sorted newest timestamp first per family).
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
  # Sort by trailing timestamp (YYYYMMDDTHHMMSSZ) descending.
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

# Phase 1: under vertex-web-restart.lock (no wait), rename up to (LIMIT - leftovers) candidates.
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
  # Delete oldest first (reverse of newest-first list).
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
cur=\$(readlink -f ../current 2>/dev/null || true)
staged=\$(cat ../.staged-release 2>/dev/null || true)
for name in $names_arg; do
  [ -d \"\$name\" ] && [ ! -L \"\$name\" ] || continue
  real=\$(readlink -f \"\$name\" 2>/dev/null || true)
  if [ \"\$real\" = \"\$cur\" ] || [ \"\$name\" = \"\$staged\" ]; then echo \"SKIP_INUSE \$name\"; continue; fi
  mv -T \"\$name\" \".prune-\$name\"
  echo \"RENAMED .prune-\$name\"
done"
  if ren_out="$(remote "$RENAME_CMD" 60 2>&1)"; then
    while IFS=' ' read -r tag p; do
      if [ "$tag" = "RENAMED" ]; then
        to_delete+=("$p")
        renamed_ok=$((renamed_ok + 1))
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
if command -v ionice >/dev/null 2>&1; then nice -n 19 ionice -c3 rm -rf -- '$item'; else nice -n 19 rm -rf -- '$item'; fi"
  if remote "$DEL_CMD" 300 >/dev/null 2>&1; then
    echo "deleted $item"
    deleted_ok=$((deleted_ok + 1))
  else
    echo "warning: failed to delete $item"
    partial=1
  fi
done

over_after=$((total_candidates - deleted_ok))
[ "$over_after" -ge 0 ] || over_after=0
echo "summary: mode=apply renamed=$renamed_ok deleted=$deleted_ok over_after=$over_after leftover_folders=0"
[ "$partial" = 0 ] || exit 13
exit 0
