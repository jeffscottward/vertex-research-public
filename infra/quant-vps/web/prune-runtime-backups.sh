#!/usr/bin/env bash
# Retention rule for the runtime tree backups and failed rollback trees of the QuantVPS web app
# (`vertex-web.service`).
# Run it on the rig. It reaches QuantVPS through the `quantvps` SSH alias, as
# infra/quant-vps/web/restart-when-idle.sh does. It restarts nothing and changes no unit.
# Design: docs/vertex-rebuild/designs/quantvps-runtime-backup-retention/design.md.
#
# Two runtime tree families live in the checkout root on QuantVPS:
#  - `bak`: `.runtime-bak-<TS>` (<TS> = 20261116T114258Z), created when a deploy swaps a staged
#    runtime tree in and marked COMPLETE when the swap finishes. Keep newest KEEP=2 complete
#    backups that still hold at least one unit of their PATHS (owner decision 2026-11-15, rule A).
#  - `failed`: `.runtime-failed-<TS>`, created when a failed deploy rolls the runtime tree back
#    and marked COMPLETE when the rollback finishes. Keep newest KEEP_FAILED=2 complete failed
#    trees (owner decision 2026-12-05).
#
# Rule:
#  - A complete `bak` entry is a directory (not a symlink) `.runtime-bak-<TS>` with the strict
#    timestamp form, with COMPLETE, without UNDONE, holding at least one PATHS unit, and not
#    referenced by any active symlink or running service.
#  - A complete `failed` entry is a directory (not a symlink) `.runtime-failed-<TS>` with the
#    strict timestamp form, with COMPLETE, without UNDONE, and not referenced by any active
#    symlink or running service.
#  - Entries are ordered by the timestamp in the name within each family.
#  - Without --apply the script only prints the plan (a preview). Nothing changes, no lock is taken.
#  - `--apply` deletes at most LIMIT=1 runtime tree per run across both families (priority: `bak`,
#    then `failed`; oldest first within each family). The next run continues.
#  - An unfinished swap (a `.runtime-bak-*` or `.runtime-failed-*` directory with neither COMPLETE
#    nor UNDONE) stops the run (exit 3), as it stops restart-when-idle.sh and stage-runtime.sh.
#  - Active-reference guard: any `.runtime-bak-*`, `.runtime-failed-*` or `.runtime-prune-*`
#    directory referenced by `./current`, `../current`, a live checkout symlink, systemd service
#    WorkingDirectory/ExecStart, or any running process (`/proc/<pid>/cwd`, `exe`, `fd/*`, `maps`,
#    `cmdline`) is skipped as in-use and never renamed or deleted. Verified in LIST, re-verified
#    under the restart lock in RENAME, and re-verified right before deletion in DELETE.
#  - Other names are never touched: `.runtime-next`, `.runtime-bak-*` / `.runtime-failed-*` with
#    UNDONE, empty `.runtime-bak-*` folders whose tree went back live in a rollback (reported as
#    "not managed"), other name forms, symlinks, files, and names with unusual characters.
#
# How an entry is deleted:
#  1. Rename it into a family-specific staging name in one remote call while this script holds the
#     restart lock on the rig:
#     `bak` -> `.runtime-prune-<TS>`
#     `failed` -> `.runtime-prune-failed-<TS>`
#     The restart and stage scripts look only at `.runtime-bak-*` and `.runtime-failed-*`, so a
#     renamed folder is invisible to them, and `bak`/`failed` with the same timestamp never collide.
#  2. Release the lock. Delete renamed folders (`bak` first, then `failed`, oldest first, at most
#     LIMIT=1 total per run). Unchanged files are hard links to the live tree; removing a link
#     does not change the live file.
#  3. List again and report what is left.
#  A run that stops at any point is finished by a later `--apply` run: renamed folders count toward
#  LIMIT and are deleted first.
#
# Lock: the restart lock, ${XDG_STATE_HOME:-$HOME/.local/state}/vertex-web-restart.lock on the rig
# (the same path as restart-when-idle.sh, stage-build.sh, stage-runtime.sh and prune-web-backups.sh). Only step 1
# holds it, without waiting. A restart holds it from before its swap until after its rollback, so
# no rename runs between the two.
# Record: step 1 appends to ${XDG_STATE_HOME:-$HOME/.local/state}/vertex-runtime-prune.log on
# QuantVPS (best effort). Historical 4-field delete lines are implicitly `bak`. Lines:
#   <UTC time> delete <TS> <sha|none> <bak|failed>                    an entry this run renamed
#   <UTC time> run renamed=<n> keep=<KEEP> keep_failed=<KEEP_FAILED> rc=<0|1>
#
# Usage: infra/quant-vps/web/prune-runtime-backups.sh [--dry-run | --apply]
#   (no flag)  preview: print the plan; change nothing. `--dry-run` means the same.
#   --apply    rename and delete up to LIMIT entry of the plan.
# Exit codes (the same as prune-web-backups.sh): 0 preview printed, or the run did its work (the
#   last line says when more backups remain), or --apply skipped during US trading hours (weekdays
#   09:15-16:05 New York time; nothing changed); 2 usage; 3 precondition failed (no answer over ssh,
#   checkout or RUNTIME_SHA not found, /proc unavailable, incomplete listing, unfinished swap, plan
#   check failed, a kept backup is not on disk), nothing changed; 8 the restart lock is held,
#   nothing changed; 11 the lock file could not be opened or flock failed, nothing changed; 13
#   partial or unknown: the rename, the delete or the check after it did not complete (run --apply
#   again).
# Test hooks: VERTEX_WEB_SSH (remote command runner, gets one shell command string), VERTEX_WEB_DIR
#   (apps/web of the checkout; the checkout root is two folders up), VERTEX_RESTART_LOCK,
#   VERTEX_PRUNE_NY_TIME ("<weekday 1-7> <HHMM> <EST|EDT>" in New York, replaces the clock).
#   `--plan <file>` is the pure rule used by the tests: it reads a listing and prints the plan.
# Text formats:
#   Listing (from QuantVPS): `@@DIR <folder>` (a user name in /home/<user>/ is printed as *),
#   `@@LIVE <sha>`, `@@DF <used kB>`; `N <type> <state> <name>` for each .runtime-bak-*,
#   .runtime-failed-* and .runtime-prune-* name made only of the characters A-Z a-z 0-9 . _ -
#   (type d = directory, l = symlink, f = other; state for a name that is a directory or a symlink
#   to one: C = COMPLETE only, U = UNDONE only, X = both, I = neither, E = a .runtime-bak-* with
#   COMPLETE whose PATHS units are all gone, A = in use by active symlink or running service;
#   else -); `B <state>` for each such name with any other character (never touched);
#   `S <bak|failed> <TS> <sha|none>` for each complete entry; `U <kB> <name>` for each unmanaged
#   .runtime-failed-* directory (du size, hard-linked files included); `@@END` as the last line.
#   Plan (from the rule): `keep <TS>[ failed]`, `delete <TS>[ failed]`, `blocked <TS>[ failed]`,
#   `leftover <name>`, `skip <name> <reason>`, `unmanaged <name> <reason>`, `strange <n>`,
#   `waiting <n>`, `over <n>`, `over_bak <n>`, `over_failed <n>`, `error <text>`, and `plan-ok`
#   as the last line of a valid plan.
set -uo pipefail

UNIT="vertex-web"
KEEP=2
KEEP_FAILED=2
# One runtime tree per run across both families: a runtime tree holds about 88,600 entries
# (2026-11-15), mostly hard links, and each removal is a metadata write on the trading host's disk.
# One tree is about 10 times the 8,700 entries of the 3 build-backup pairs that one
# prune-web-backups.sh run deletes.
LIMIT=1
TS_GLOB='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z'

# The rule (see "Text formats" above). Variables: keep, keep_failed, limit, mode (preview|apply).
# A preview marks every entry over the keep count in both families; an apply plan allocates
# global budget = max(0, limit - waiting) in order bak -> failed.
# The program contains no single quote: it travels inside a single-quoted remote command.
PLAN_AWK='
BEGIN {
  fams[1] = "bak";    keep_of["bak"] = keep + 0
  fams[2] = "failed"; keep_of["failed"] = keep_failed + 0
}
function strict(t) { return t ~ /^[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z$/ }
function swapdir(name) { return name ~ /^\.runtime-(bak|failed)-/ }
function sort_arr(a, n,    i, j, v) {
  for (i = 2; i <= n; i++) {
    v = a[i]
    for (j = i - 1; j >= 1 && (a[j] "") > (v ""); j--) a[j + 1] = a[j]
    a[j + 1] = v
  }
}
$1 == "B" { strange++; if ($2 == "I") unfinished = "a name with an unusual character"; next }
$1 != "N" { next }
NF != 4 || $0 != "N " $2 " " $3 " " $4 || $4 !~ /^[A-Za-z0-9._-]+$/ { strange++; next }
{
  type = $2; state = $3; name = $4
  if (swapdir(name) && state == "I") { if (unfinished == "") unfinished = name; next }
  if (name ~ /^\.runtime-bak-/) {
    t = substr(name, 14)
    if (type != "d") odd[name] = "not a directory"
    else if (!strict(t)) odd[name] = "name form"
    else if (state == "A") odd[name] = "in use: referenced by active symlink or running service"
    else if (state == "C") items["bak:" t] = 1
    else if (state == "U") unmanaged[name] = "UNDONE: a refused swap, put back"
    else if (state == "E") unmanaged[name] = "empty: its tree went back live in a rollback"
    else if (state == "X") odd[name] = "both COMPLETE and UNDONE"
    else odd[name] = "unknown state"
  } else if (name ~ /^\.runtime-failed-/) {
    t = substr(name, 17)
    if (type != "d") odd[name] = "not a directory"
    else if (!strict(t)) odd[name] = "name form"
    else if (state == "A") odd[name] = "in use: referenced by active symlink or running service"
    else if (state == "C") items["failed:" t] = 1
    else if (state == "U") unmanaged[name] = "UNDONE: a refused rollback, put back"
    else if (state == "X") odd[name] = "both COMPLETE and UNDONE"
    else odd[name] = "unknown state"
  } else if (name ~ /^\.runtime-prune-failed-/) {
    t = substr(name, 23)
    if (strict(t)) taken["failed:" t] = 1
    if (type != "d") odd[name] = "not a directory"
    else if (!strict(t)) odd[name] = "name form"
    else if (state == "A") odd[name] = "in use: referenced by active symlink or running service"
    else { left[name] = 1; waiting++ }
  } else if (name ~ /^\.runtime-prune-/) {
    t = substr(name, 16)
    if (strict(t)) taken["bak:" t] = 1
    if (type != "d") odd[name] = "not a directory"
    else if (!strict(t)) odd[name] = "name form"
    else if (state == "A") odd[name] = "in use: referenced by active symlink or running service"
    else { left[name] = 1; waiting++ }
  }
}
END {
  if (unfinished != "") {
    print "error an unfinished runtime swap: " unfinished " has neither COMPLETE nor UNDONE; repair it first (infra/quant-vps/web/README.md, \"Repair an unfinished runtime swap\")"
    exit
  }
  rem_budget = limit - waiting
  if (rem_budget < 0) rem_budget = 0
  over_total = 0; nout = 0
  for (fi = 1; fi <= 2; fi++) {
    fam = fams[fi]
    sfx = (fam == "bak" ? "" : " " fam)
    n = 0; delete list
    for (k in items) {
      split(k, p, ":")
      if (p[1] == fam) list[++n] = p[2]
    }
    sort_arr(list, n)
    first_keep = n - keep_of[fam] + 1
    if (first_keep < 1) first_keep = 1
    over_f = first_keep - 1
    over_of[fam] = over_f
    over_total += over_f
    budget = (mode == "apply" ? rem_budget : over_f)
    dels = 0; maxdel = ""; minkeep = ""
    delete st_of
    for (i = 1; i <= n; i++) {
      t = list[i]; k = fam ":" t
      if (i < first_keep && (k in taken)) { st_of[i] = "blocked"; continue }
      if (i < first_keep && dels < budget) { st_of[i] = "delete"; dels++; maxdel = t }
      else { st_of[i] = "keep"; if (minkeep == "") minkeep = t }
    }
    if (mode == "apply") rem_budget -= dels
    want = (n < keep_of[fam] ? n : keep_of[fam])
    newest = 0
    for (i = first_keep; i <= n; i++) if (st_of[i] == "keep") newest++
    if (newest != want || (dels > 0 && !((maxdel "") < (minkeep "")))) {
      print "error plan check failed"; exit
    }
    for (i = 1; i <= n; i++) out[++nout] = st_of[i] " " list[i] sfx
  }
  for (i = 1; i <= nout; i++) print out[i]
  nleft = 0; for (name in left) left_arr[++nleft] = name
  sort_arr(left_arr, nleft)
  for (i = 1; i <= nleft; i++) print "leftover " left_arr[i]
  nodd = 0; for (name in odd) odd_arr[++nodd] = name
  sort_arr(odd_arr, nodd)
  for (i = 1; i <= nodd; i++) print "skip " odd_arr[i] " " odd[odd_arr[i]]
  nunm = 0; for (name in unmanaged) unm_arr[++nunm] = name
  sort_arr(unm_arr, nunm)
  for (i = 1; i <= nunm; i++) print "unmanaged " unm_arr[i] " " unmanaged[unm_arr[i]]
  if (strange > 0) print "strange " strange
  print "waiting " (waiting + 0)
  print "over " over_total
  print "over_bak " over_of["bak"]
  print "over_failed " over_of["failed"]
  print "plan-ok"
}'

usage() { echo "usage: $0 [--dry-run | --apply]" >&2; exit 2; }

APPLY=0
DRY=0
PLAN_FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --dry-run) DRY=1 ;;
    --plan) [ $# -ge 2 ] || usage; PLAN_FILE="$2"; shift ;;
    *) usage ;;
  esac
  shift
done
if [ "$APPLY" = 1 ] && [ "$DRY" = 1 ]; then echo "--dry-run cannot be combined with --apply" >&2; exit 2; fi
MODE=preview
[ "$APPLY" = 1 ] && MODE=apply

plan() { awk -v keep="$KEEP" -v keep_failed="$KEEP_FAILED" -v limit="$LIMIT" -v mode="$MODE" "$PLAN_AWK"; }

if [ -n "$PLAN_FILE" ]; then
  [ -r "$PLAN_FILE" ] || { echo "cannot read $PLAN_FILE" >&2; exit 2; }
  plan <"$PLAN_FILE"
  exit 0
fi

read -r -a SSH_CMD <<<"${VERTEX_WEB_SSH:-ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 quantvps}"
# remote <command> [timeout-seconds, default 60]
remote() { timeout "${2:-60}" "${SSH_CMD[@]}" "$1"; }

# The checkout root on QuantVPS, found from the unit (WorkingDirectory is
# <checkout>/private/basic-app-named). Every remote command stops (exit 3) when the folder is not
# found or holds no live runtime tree (RUNTIME_SHA).
if [ -n "${VERTEX_WEB_DIR:-}" ]; then
  GUARD="cd '$VERTEX_WEB_DIR' && cd ../.. || exit 3"
else
  GUARD="w=\$(systemctl show $UNIT -p WorkingDirectory --value); [ -n \"\$w\" ] || exit 3; cd \"\$w/../..\" || exit 3"
fi
GUARD="LC_ALL=C; export LC_ALL; UNIT='$UNIT'; $GUARD; [ -d apps/web ] && [ -f RUNTIME_SHA ] || exit 3"

# Active-reference check run on QuantVPS in LIST, RENAME (under lock), and DELETE (before rm).
# Detects any .runtime-bak-*, .runtime-failed-*, or .runtime-prune-* directory referenced by
# ./current, ../current, a live checkout symlink, systemd WorkingDirectory/ExecStart, or any
# running process (/proc/<pid>/cwd, exe, fd/*, maps, cmdline).
read -r -d '' ACTIVE_LIB <<'EOS' || true
active_nl=""
is_active() {
  case "$active_nl" in
    *"
$1
"*) return 0 ;;
  esac
  return 1
}
load_active_dirs() {
  active_nl=""
  local has_any=0 d
  for d in .runtime-bak-* .runtime-failed-* .runtime-prune-*; do
    if [ -e "$d" ] || [ -L "$d" ]; then has_any=1; break; fi
  done
  [ "$has_any" = 1 ] || return 0
  [ -d /proc/self ] || { echo "error cannot verify running processes (/proc unavailable)"; return 1; }
  local root_p refs="" x wd f pid pdir line mypid="$$"
  root_p="$(pwd -P)" || return 1
  refs="$({
    local subpid="${BASHPID:-$$}"
    [ -L ./current ] && readlink -m -- ./current 2>/dev/null
    [ -L ../current ] && readlink -m -- ../current 2>/dev/null
    for x in * .[!.]* ..?*; do
      [ -L "$x" ] || continue
      case "$x" in .runtime-bak-* | .runtime-failed-* | .runtime-prune-*) continue ;; esac
      readlink -m -- "$x" 2>/dev/null
    done
    [ -L apps/web/dist ] && readlink -m -- apps/web/dist 2>/dev/null
    [ -L apps/web/.wrangler ] && readlink -m -- apps/web/.wrangler 2>/dev/null
    if command -v systemctl >/dev/null 2>&1; then
      systemctl show --property=WorkingDirectory --property=ExecStart --value -- "$UNIT" '*.service' 2>/dev/null | awk -v r="$root_p" '
        /^\/.*$/ { print; next }
        index($0, ".runtime-") || index($0, "current") || index($0, r "/") {
          n = split($0, a, /[ ;]+/)
          for (i = 1; i <= n; i++) {
            s = a[i]
            sub(/^[^=]*=/, "", s)
            gsub(/^["\047]+|["\047]+$/, "", s)
            sub(/^file:\/\//, "", s)
            if (s ~ /^\//) print s
            else if (s ~ /^(\.\/)?\.runtime-/) {
              sub(/^\.\//, "", s)
              print r "/" s
            }
          }
        }
      ' | while IFS= read -r wd; do
        [ -n "$wd" ] && readlink -m -- "$wd" 2>/dev/null
      done
    fi
    find /proc/[0-9]*/cwd /proc/[0-9]*/exe /proc/[0-9]*/fd -maxdepth 1 -type l -printf '%p %l\n' 2>/dev/null | awk -v r="$root_p" '
      {
        sp = index($0, " ")
        if (sp == 0) next
        pp = substr($0, 1, sp - 1)
        pt = substr($0, sp + 1)
        if (index(pt, r "/.runtime-") == 1) print pt
        else if (pt == r && pp ~ /^\/proc\/[0-9]+\/cwd$/) print "CWD " substr(pp, 1, length(pp) - 4)
      }
    ' | {
      local wpid="${BASHPID:-$$}"
      while IFS= read -r line; do
        case "$line" in
          "CWD "*)
            pdir="${line#CWD }"
            pid="${pdir#/proc/}"
            if [ "$pid" != "$mypid" ] && [ "$pid" != "$subpid" ] && [ "$pid" != "$wpid" ] && [ -r "$pdir/cmdline" ]; then
              tr '\0' '\n' <"$pdir/cmdline" 2>/dev/null | awk -v r="$root_p" '
                {
                  n = split($0, a, /[ \t;]+/)
                  for (i = 1; i <= n; i++) {
                    s = a[i]
                    sub(/^[^=]*=/, "", s)
                    gsub(/^["\047]+|["\047]+$/, "", s)
                    sub(/^\.\//, "", s)
                    if (s ~ /^\.runtime-/) print r "/" s
                  }
                }
              '
            fi ;;
          *) printf '%s\n' "$line" ;;
        esac
      done
    }
    grep -hF "$root_p/.runtime-" /proc/[0-9]*/maps 2>/dev/null | awk -v r="$root_p/.runtime-" '
      {
        i = index($0, r)
        if (i > 0) { s = substr($0, i); sub(/ \(deleted\)$/, "", s); print s }
      }
    '
    for f in $(grep -aFl "$root_p/.runtime-" /proc/[0-9]*/cmdline 2>/dev/null); do
      pid="${f#/proc/}"; pid="${pid%/cmdline}"
      [ "$pid" = "$mypid" ] || [ "$pid" = "$subpid" ] && continue
      tr '\0' '\n' <"$f" 2>/dev/null | awk -v r="$root_p/.runtime-" '
        {
          s = $0
          while ((i = index(s, r)) > 0) {
            t = substr(s, i)
            sub(/[^A-Za-z0-9._\/-].*$/, "", t)
            print t
            s = substr(s, i + length(r))
          }
        }
      '
    done
  } | awk -v r="$root_p/" '
    {
      sub(/ \(deleted\)$/, "", $0)
      if (index($0, r) == 1) {
        rest = substr($0, length(r) + 1)
        sub(/\/.*/, "", rest)
        if (rest ~ /^\.runtime-(bak|failed|prune)-/) seen[rest] = 1
      }
    }
    END { for (k in seen) print k }
  ')"
  if [ -n "$refs" ]; then
    active_nl="
$refs
"
  fi
  return 0
}
EOS

# One line per name of a managed or reported family. The shell pattern gives each name as one
# word, so a blank or a newline in a name cannot forge a line: such a name becomes a "B" line.
# The state test follows a symlink, as the unfinished-swap checks of the restart and stage
# scripts do (`[ -d ]`).
NAMES="for d in .runtime-bak-* .runtime-failed-* .runtime-prune-*; do
  [ -e \"\$d\" ] || [ -L \"\$d\" ] || continue;
  s=-; if [ -d \"\$d\" ]; then
    if [ -f \"\$d/COMPLETE\" ]; then if [ -f \"\$d/UNDONE\" ]; then s=X; else s=C; fi;
    elif [ -f \"\$d/UNDONE\" ]; then s=U; else s=I; fi; fi;
  case \"\$d\" in .runtime-bak-*) if [ \"\$s\" = C ]; then s=E; [ -s \"\$d/PATHS\" ] &&
    while IFS= read -r p; do if [ -e \"\$d/\$p\" ] || [ -L \"\$d/\$p\" ]; then s=C; break; fi; done <\"\$d/PATHS\"; fi ;; esac;
  if [ -d \"\$d\" ] && [ ! -L \"\$d\" ] && is_active \"\$d\"; then
    case \"\$d\" in
      .runtime-prune-*) s=A ;;
      *) [ \"\$s\" != I ] && s=A ;;
    esac;
  fi;
  case \"\$d\" in *[!A-Za-z0-9._-]*) echo \"B \$s\"; continue ;; esac;
  if [ -L \"\$d\" ]; then y=l; elif [ -d \"\$d\" ]; then y=d; else y=f; fi; echo \"N \$y \$s \$d\"; done"
SHA_OF="head -c 64 \"\$d/RUNTIME_SHA\" 2>/dev/null | tr -cd 0-9a-f | cut -c1-12"

# Each remote command starts with a ": <name>;" marker (a no-op) so logs and tests can name it.
LIST=": runtime-prune-list; $GUARD; $ACTIVE_LIB
load_active_dirs || exit 3;
echo \"@@DIR \$(pwd -P | sed \"s|^/home/[^/]*/|/home/*/|\")\";
echo \"@@LIVE \$(head -c 64 RUNTIME_SHA 2>/dev/null | tr -cd 0-9a-f | cut -c1-12)\";
echo \"@@DF \$(df -Pk . | tail -n 1 | awk '{print \$3}')\"; $NAMES;
for d in .runtime-bak-$TS_GLOB; do [ -d \"\$d\" ] && [ ! -L \"\$d\" ] && [ -f \"\$d/COMPLETE\" ] || continue;
  sha=\$($SHA_OF); echo \"S bak \${d#.runtime-bak-} \${sha:-none}\"; done;
for d in .runtime-failed-$TS_GLOB; do [ -d \"\$d\" ] && [ ! -L \"\$d\" ] && [ -f \"\$d/COMPLETE\" ] || continue;
  sha=\$($SHA_OF); echo \"S failed \${d#.runtime-failed-} \${sha:-none}\"; done;
for d in .runtime-failed-*; do [ -d \"\$d\" ] && [ ! -L \"\$d\" ] && [ ! -f \"\$d/COMPLETE\" ] || continue; case \"\$d\" in *[!A-Za-z0-9._-]*) continue ;; esac;
  a=\$(du -sk \"\$d\" 2>/dev/null | cut -f1); echo \"U \${a:-0} \$d\"; done; echo @@END"

# Runs while the rig holds the restart lock. It lists, checks active references, and plans again
# on the host, so renames never come from an earlier listing. Before the first rename it checks
# that every kept entry (both bak and failed) is on disk with COMPLETE and without UNDONE.
# A rename stops when the target name exists or the entry is active. The loop starts no rename
# later than 15 s after the command started on the host; the rig releases the lock 60 s after it
# started ssh.
RENAME=": runtime-prune-rename; $GUARD; $ACTIVE_LIB
load_active_dirs || exit 3; start=\$(date +%s);
plan=\$($NAMES | awk -v keep=$KEEP -v keep_failed=$KEEP_FAILED -v limit=$LIMIT -v mode=apply '$PLAN_AWK') || exit 3;
case \"\$plan\" in *plan-ok) ;; *) echo \"\$plan\"; exit 3 ;; esac;
bad=;
while read -r kind t fam rest; do
  [ \"\$kind\" = keep ] || continue;
  [ -n \"\$fam\" ] || fam=bak;
  if [ \"\$fam\" = failed ]; then d=\".runtime-failed-\$t\"; else d=\".runtime-bak-\$t\"; fi;
  [ -d \"\$d\" ] && [ ! -L \"\$d\" ] && [ -f \"\$d/COMPLETE\" ] && [ ! -e \"\$d/UNDONE\" ] || bad=\"\$d\";
done <<EOF
\$plan
EOF
[ -z \"\$bad\" ] || { echo \"error a kept backup is not on disk: \$bad\"; exit 3; };
log=\"\${XDG_STATE_HOME:-\$HOME/.local/state}/vertex-runtime-prune.log\"; mkdir -p \"\$(dirname \"\$log\")\" 2>/dev/null; rc=0; n=0;
while read -r kind t fam rest; do
  [ \"\$kind\" = delete ] || continue;
  [ -n \"\$fam\" ] || fam=bak;
  case \"\$fam\" in bak | failed) ;; *) rc=1; break ;; esac;
  case \"\$t\" in $TS_GLOB) ;; *) rc=1; break ;; esac;
  [ \$(( \$(date +%s) - start )) -le 15 ] || { rc=1; break; };
  if [ \"\$fam\" = failed ]; then
    d=\".runtime-failed-\$t\"; target=\".runtime-prune-failed-\$t\";
  else
    d=\".runtime-bak-\$t\"; target=\".runtime-prune-\$t\";
  fi;
  [ -d \"\$d\" ] && [ ! -L \"\$d\" ] && [ -f \"\$d/COMPLETE\" ] && [ ! -e \"\$d/UNDONE\" ] || { rc=1; break; };
  if [ \"\$fam\" = failed ]; then [ -r \"\$d\" ] && [ -w \"\$d\" ] && [ -x \"\$d\" ] || { rc=1; break; }; fi;
  if is_active \"\$d\"; then rc=1; break; fi;
  [ ! -e \"\$target\" ] && [ ! -L \"\$target\" ] || { rc=1; break; };
  sha=\$($SHA_OF); mv -T -- \"\$d\" \"\$target\" || { rc=1; break; };
  n=\$((n + 1));
  if [ \"\$fam\" = bak ]; then echo \"renamed \$t \${sha:-none}\"; else echo \"renamed \$t \${sha:-none} \$fam\"; fi;
  { echo \"\$(date -u +%Y-%m-%dT%H:%M:%SZ) delete \$t \${sha:-none} \$fam\" >>\"\$log\"; } 2>/dev/null;
done <<EOF
\$plan
EOF
{ echo \"\$(date -u +%Y-%m-%dT%H:%M:%SZ) run renamed=\$n keep=$KEEP keep_failed=$KEEP_FAILED rc=\$rc\" >>\"\$log\"; } 2>/dev/null;
echo \"@@END \$rc\""

# Runs after the lock is released. Deletes renamed folders (bak first, then failed, oldest first).
# Starts the delete of at most LIMIT folders. Only literal names of the strict form reach rm, and
# active-reference verification runs again before deletion. The delete runs at the lowest CPU and
# I/O priority (ionice where it exists), so the services on the host keep their share of the disk;
# the seconds that each delete took are printed.
DELETE=": runtime-prune-delete; $GUARD; $ACTIVE_LIB
load_active_dirs || { echo \"@@END 1\"; exit 1; }; rc=0; n=0; skipped_active=0; low=; command -v ionice >/dev/null 2>&1 && low='ionice -c3';
for d in .runtime-prune-$TS_GLOB .runtime-prune-failed-$TS_GLOB; do
  [ -d \"\$d\" ] && [ ! -L \"\$d\" ] || continue;
  [ \$n -ge $LIMIT ] && break;
  if is_active \"\$d\"; then skipped_active=1; continue; fi;
  n=\$((n + 1)); t0=\$(date +%s);
  \$low nice -n 19 rm -rf -- \"./\$d\" || rc=1;
  if [ -e \"\$d\" ] || [ -L \"\$d\" ]; then rc=1; else
    case \"\$d\" in
      .runtime-prune-failed-*) echo \"deleted .runtime-failed-\${d#.runtime-prune-failed-} \$(( \$(date +%s) - t0 ))\" ;;
      *) echo \"deleted \${d#.runtime-prune-} \$(( \$(date +%s) - t0 ))\" ;;
    esac;
  fi;
done;
if [ \$n -eq 0 ] && [ \$skipped_active -eq 1 ]; then rc=1; fi;
echo \"@@END \$rc\""

# Read one listing into the globals DIR, LIVE, DF_USED, SHA[], OTHER[] and PLAN.
declare -A SHA OTHER
read_listing() {
  LISTING="$(remote "$LIST" 180 2>&1)"
  local rc=$?
  PLAN=""
  if [ $rc -ne 0 ] || [ "$(tail -n 1 <<<"$LISTING")" != "@@END" ]; then
    if grep -q '^error ' <<<"$LISTING"; then
      PLAN="$(grep '^error ' <<<"$LISTING" | head -n 1)"
    fi
    grep -v '^[NSUB@]\|^error ' <<<"$LISTING" >&2
    return 1
  fi
  DIR="$(sed -n 's/^@@DIR //p' <<<"$LISTING" | head -n 1)"
  LIVE="$(sed -n 's/^@@LIVE //p' <<<"$LISTING" | head -n 1)"
  DF_USED="$(sed -n 's/^@@DF //p' <<<"$LISTING" | head -n 1)"
  [[ "$DF_USED" =~ ^[0-9]+$ ]] || DF_USED=0
  SHA=(); OTHER=()
  local tag a b c
  while read -r tag a b c; do
    case "$tag" in
      S) SHA["$a:$b"]="$c" ;;
      U) [[ "$a" =~ ^[0-9]+$ ]] || a=0; OTHER[$b]="$a" ;;
    esac
  done <<<"$LISTING"
  PLAN="$(grep '^N \|^B ' <<<"$LISTING" | plan)"
  [ "$(tail -n 1 <<<"$PLAN")" = "plan-ok" ]
}

count() { grep -c "^$1 " <<<"$PLAN" || true; }
plan_val() { sed -n "s/^$1 //p" <<<"$PLAN" | head -n 1; }
mib() { echo "$(( ($1 + 512) / 1024 ))"; }

print_plan() {
  local kind name rest fam label live
  while read -r kind name rest; do
    case "$kind" in
      blocked)
        fam="${rest%% *}"
        [ -n "$fam" ] || fam=bak
        if [ "$fam" = failed ]; then
          echo "blocked .runtime-failed-$name (a .runtime-prune-failed-$name name exists; a renamed folder is deleted by the next run, any other kind of name needs a person)"
        else
          echo "blocked $name (a .runtime-prune-$name name exists; a renamed folder is deleted by the next run, any other kind of name needs a person)"
        fi ;;
      strange) echo "skip: $name name(s) with a blank or another unusual character (never touched)" ;;
      keep | delete)
        fam="${rest%% *}"
        [ -n "$fam" ] || fam=bak
        label="$name"
        [ "$fam" = failed ] && label=".runtime-failed-$name"
        live=""
        [ -n "$LIVE" ] && [ "${SHA["$fam:$name"]:-}" = "$LIVE" ] && live=" = live"
        echo "$kind $label ${SHA["$fam:$name"]:-none}$live" ;;
      leftover) echo "leftover $name (renamed by an earlier run; deleted first)" ;;
      skip) echo "skip $name ($rest)" ;;
      unmanaged)
        if [ -n "${OTHER[$name]:-}" ]; then
          echo "not managed: $name ($rest; $(mib "${OTHER[$name]}") MiB with the files it shares by hard link)"
        else
          echo "not managed: $name ($rest)"
        fi ;;
    esac
  done <<<"$PLAN"
  return 0
}

print_summary() {
  local mode="$1"
  if [ "$mode" = preview ]; then
    echo "summary mode=preview backups_before=$BEFORE delete=$N_DELETE over=$OVER bak_over=$OVER_BAK failed_over=$OVER_FAILED leftover_folders=$N_LEFT used_before_mib=$(mib "$USED_BEFORE")"
  else
    echo "summary mode=apply backups_before=$BEFORE renamed=$2 deleted=$3 backups_after=$4 over_after=$5 bak_over_after=$6 failed_over_after=$7 leftover_folders=$8 used_before_mib=$(mib "$USED_BEFORE") used_after_mib=$(mib "$9")"
  fi
}

if ! read_listing; then
  reason="no complete listing of the checkout on QuantVPS"
  grep -q '^error ' <<<"$PLAN" && reason="$(sed -n 's/^error //p' <<<"$PLAN" | head -n 1)"
  echo "NOT PRUNED: $reason; nothing changed"
  exit 3
fi
BEFORE=$(( $(count keep) + $(count delete) + $(count blocked) ))
N_DELETE=$(count delete)
N_LEFT=$(count leftover)
OVER="$(plan_val over)"
OVER_BAK="$(plan_val over_bak)"
OVER_FAILED="$(plan_val over_failed)"
USED_BEFORE="$DF_USED"

echo "prune-runtime-backups: mode=$MODE folder=$DIR live=${LIVE:-none} keep=$KEEP keep_failed=$KEEP_FAILED limit=$LIMIT"
print_plan

if [ "$APPLY" = 0 ]; then
  if [ "$OVER" -gt "$LIMIT" ]; then
    echo "note: $OVER complete backups are over the keep count; one --apply run deletes at most $LIMIT (bak first, then failed; oldest first)"
  fi
  print_summary preview
  echo "PREVIEW: nothing deleted"
  exit 0
fi

# US trading hours: no rename and no delete on the trading host during the regular session,
# Monday to Friday 09:15 to 16:05 New York time (15 minutes before the open, as one delete call may
# run up to 15 minutes, and 5 after the close; market holidays count as trading days). A time that cannot be read counts as trading hours. The next deploy prunes.
# GNU date falls back to UTC without an error when the zone data is missing, so the zone name must
# be EST or EDT.
read -r NY_DOW NY_HM NY_Z _ <<<"${VERTEX_PRUNE_NY_TIME:-$(TZ=America/New_York date +'%u %H%M %Z' 2>/dev/null)}"
in_hours=1
if [[ "${NY_DOW:-}" =~ ^[1-7]$ ]] && [[ "${NY_HM:-}" =~ ^([01][0-9]|2[0-3])[0-5][0-9]$ ]] && [[ "${NY_Z:-}" =~ ^E[SD]T$ ]]; then
  if [ "$NY_DOW" -gt 5 ] || [ $((10#$NY_HM)) -lt 915 ] || [ $((10#$NY_HM)) -ge 1605 ]; then in_hours=0; fi
fi
if [ "$in_hours" = 1 ]; then
  # The summary line keeps the escalation rule (more than 3 over the keep count) working.
  print_summary apply 0 0 "$BEFORE" "$OVER" "$OVER_BAK" "$OVER_FAILED" "$N_LEFT" "$USED_BEFORE"
  echo "NOT PRUNED: US trading hours or unknown time (New York day ${NY_DOW:-?} time ${NY_HM:-?}); nothing deleted; a run outside 09:15-16:05 New York time on weekdays prunes"
  exit 0
fi

# The last line of a run that completed: what was deleted and what still waits.
finish_line() { # <deleted> <over> <blocked> <waiting>
  local line="PRUNED: $1 backup(s)"
  if [ $(( $2 - $3 )) -gt 0 ] || [ "$4" -gt 0 ]; then
    line="$line; more remain ($(( $2 - $3 )) over the keep count, $4 renamed folder(s) wait); the next run continues"
  fi
  [ "$3" -gt 0 ] && line="$line; $3 blocked backup(s) (see the blocked lines)"
  echo "$line"
}

if [ "$N_DELETE" -eq 0 ] && [ "$N_LEFT" -eq 0 ]; then
  # Nothing to rename and nothing to delete: no lock, no second listing.
  print_summary apply 0 0 "$BEFORE" "$OVER" "$OVER_BAK" "$OVER_FAILED" 0 "$USED_BEFORE"
  finish_line 0 "$OVER" "$(count blocked)" 0
  exit 0
fi

RENAMED=0
rename_ok=1
if [ "$N_DELETE" -gt 0 ]; then
  # Only flock's "lock held" answer (exit 1) is exit 8. A lock file that cannot be opened or any
  # other flock failure is exit 11. Same lock path as restart-when-idle.sh.
  LOCK="${VERTEX_RESTART_LOCK:-${XDG_STATE_HOME:-$HOME/.local/state}/vertex-web-restart.lock}"
  mkdir -p "$(dirname "$LOCK")" 2>/dev/null
  if ! { exec 9>"$LOCK"; } 2>/dev/null; then
    echo "NOT PRUNED: cannot open lock file ${LOCK/#$HOME/\~}; nothing changed"
    exit 11
  fi
  flock -n 9
  lock_rc=$?
  if [ $lock_rc -eq 1 ]; then
    echo "NOT PRUNED: the restart lock is held (a restart, a stage or another prune runs); nothing deleted; run again later"
    exit 8
  elif [ $lock_rc -ne 0 ]; then
    echo "NOT PRUNED: cannot lock ${LOCK/#$HOME/\~} (flock exit $lock_rc); nothing changed"
    exit 11
  fi
  RENAME_OUT="$(remote "$RENAME" 60 2>&1)"
  rename_rc=$?
  flock -u 9
  exec 9>&-
  grep '^renamed ' <<<"$RENAME_OUT" | sed 's/^/  /'
  RENAMED=$(grep -c '^renamed ' <<<"$RENAME_OUT" || true)
  if [ $rename_rc -eq 3 ]; then
    reason="the rename step failed its precondition on QuantVPS"
    grep -q '^error ' <<<"$RENAME_OUT" && reason="$(sed -n 's/^error //p' <<<"$RENAME_OUT" | head -n 1)"
    echo "NOT PRUNED: $reason; nothing changed"
    exit 3
  fi
  if [ $rename_rc -ne 0 ] || [ "$(tail -n 1 <<<"$RENAME_OUT")" != "@@END 0" ]; then
    grep -v '^renamed \|^@@' <<<"$RENAME_OUT" >&2
    if [ "$(tail -n 1 <<<"$RENAME_OUT")" != "@@END 1" ]; then
      # No answer or a cut answer: the state on the host is unknown. Stop here.
      echo "PARTIAL: the rename step did not complete (exit $rename_rc, $RENAMED backup(s) renamed); run --apply again"
      exit 13
    fi
    # The rename command ended and reported a failed step. Renamed folders that wait are still
    # deleted below, so a rename that fails in every run does not stop the deletes.
    rename_ok=0
  fi
fi

DELETED=0
delete_ok=1
if [ "$RENAMED" -gt 0 ] || [ "$N_LEFT" -gt 0 ] || [ "$rename_ok" = 0 ]; then
  DELETE_OUT="$(remote "$DELETE" 900 2>&1)"
  delete_rc=$?
  DELETED=$(grep -c '^deleted ' <<<"$DELETE_OUT" || true)
  awk '$1 == "deleted" { print "  deleted " $2 " (" $3 " s)" }' <<<"$DELETE_OUT"
  if [ $delete_rc -ne 0 ] || [ "$(tail -n 1 <<<"$DELETE_OUT")" != "@@END 0" ]; then
    grep -v '^deleted \|^@@' <<<"$DELETE_OUT" >&2
    delete_ok=0
  fi
fi

if ! read_listing; then
  echo "PARTIAL: $RENAMED backup(s) renamed, $DELETED backup(s) deleted, but the check after the delete got no complete listing; run --apply again"
  exit 13
fi
AFTER=$(( $(count keep) + $(count delete) + $(count blocked) ))
OVER_AFTER="$(plan_val over)"
OVER_BAK_AFTER="$(plan_val over_bak)"
OVER_FAILED_AFTER="$(plan_val over_failed)"
LEFT_AFTER=$(count leftover)
print_summary apply "$RENAMED" "$DELETED" "$AFTER" "$OVER_AFTER" "$OVER_BAK_AFTER" "$OVER_FAILED_AFTER" "$LEFT_AFTER" "$DF_USED"
if [ "$delete_ok" = 0 ] || [ "$rename_ok" = 0 ]; then
  what="the delete step"
  if [ "$rename_ok" = 0 ] && [ "$delete_ok" = 0 ]; then
    what="both rename and delete steps"
  elif [ "$rename_ok" = 0 ]; then
    what="a rename step"
  fi
  echo "PARTIAL: $what failed; $RENAMED backup(s) renamed, $DELETED backup(s) deleted, $LEFT_AFTER renamed folder(s) left; run --apply again"
  exit 13
fi
finish_line "$DELETED" "$OVER_AFTER" "$(count blocked)" "$(plan_val waiting)"
