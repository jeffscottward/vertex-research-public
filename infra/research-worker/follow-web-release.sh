#!/usr/bin/env bash
# Keeps the rig backtest worker (`vertex-nautilus-worker.service`, research only, no orders) on the
# code of the live web app. One pass per run; `vertex-nautilus-worker-follow.timer` starts it every
# 10 minutes on the rig. It only reads from QuantVPS and never touches a web release, so a failure
# here cannot fail or roll back a release. README.md in this folder ("Follow the live web app")
# describes the install, the settings and the undo steps.
#
# One pass:
#  1. Read the live commit from QuantVPS.
#  2. Compare the watched paths of the worker checkout and of the live commit. Equal, or a web
#     release in progress: end.
#  3. Run the worker tests of the live commit in a temporary checkout (dry check).
#  4. Pause the worker with its pause file and wait until the running backtest is finished.
#  5. Record the rollback commit, stop the worker, switch the checkout, start the worker.
#  6. Confirm that the new process runs, else put the old commit back.
#  7. Still different: one alert. Equal again: one message.
#
# Usage: follow-web-release.sh [--check|--retry]
#   --check  print both commits and the watched changes; change nothing but the fetched branch
#   --retry  forget the failed attempts for the live commit, then do one pass
# Exit codes: 0 done, or nothing to do now; 1 failed, or the worker still differs; 2 usage;
#   10 a watched path differs (--check only).
set -uo pipefail

# Code that the worker runs, and code that must give the same results as the web app. The web app
# computes each options run itself and refuses a result that differs. follow-web-release.test.ts
# follows the imports of the worker and of the engine and fails when a file is not covered here.
WATCHED=(
  packages/api/src/backtest-costs.ts
  packages/api/src/backtest-sweep-grid.ts
  packages/api/src/contracts/backtest-cost-profiles.ts
  packages/api/src/contracts/backtest-runs.ts
  packages/api/src/contracts/backtest-sweep.ts
  packages/api/src/contracts/calendar-date.ts
  packages/api/src/contracts/engine-comparison.ts
  packages/api/src/contracts/forward-drift.ts
  packages/api/src/contracts/horizon-drivers.ts
  packages/api/src/contracts/instant-backtest.ts
  packages/api/src/contracts/market-edge.ts
  packages/api/src/contracts/sector-rotation.ts
  packages/api/src/contracts/strategy-definitions.ts
  packages/api/src/contracts/strategy-validations.ts
  packages/api/src/contracts/watchlist.ts
  packages/api/src/options-engine
  packages/api/src/strategy-dsl.ts
  packages/shared/src/horizon-drivers
  packages/shared/src/universes
  scripts/backtest-worker
  scripts/vertex-backtest-worker-nautilus.ts
  services/research/backtesting
  services/research/gamma
  services/research/ibkr_history.py
  services/research/indicators
  services/research/nautilus_backtest
  services/research/quantlab
  services/research/requirements-nautilus-linux-py312.lock
  services/research/strategies
)
SELF=infra/research-worker/follow-web-release.sh
PYTHON_LOCK=services/research/requirements-nautilus-linux-py312.lock
MAX_ATTEMPTS=3                    # then one attempt every RETRY_SECONDS
RETRY_SECONDS=21600
PAUSE_MAX_AGE_SECONDS=5400        # PAUSE_FILE_MAX_AGE_MS of the worker
WAIT_ALERT_SECONDS=5400           # longest wait for a web release without an alert
MAX_UNREACHABLE=3                 # passes in a row without an answer from QuantVPS before one fails

STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}"
CHECKOUT="${VERTEX_FOLLOW_CHECKOUT:-$HOME/Github/trading/vertex-research-public-runner}"
UNIT="${VERTEX_FOLLOW_UNIT:-vertex-nautilus-worker.service}"
BRANCH="${VERTEX_FOLLOW_BRANCH:-vertex/rebuild-darkfactory-20260921}"
STATE_DIR="${VERTEX_FOLLOW_STATE_DIR:-$STATE_HOME/vertex-nautilus-worker-follow}"
PAUSE_FILE="${VERTEX_WORKER_PAUSE_FILE:-$STATE_HOME/vertex-nautilus-worker.pause}"
WEB_LOCK="${VERTEX_RESTART_LOCK:-$STATE_HOME/vertex-web-restart.lock}"
WEB_ROOT="${VERTEX_WEB_ROOT:-/opt/vertex-web}"
PYTHON="${VERTEX_NAUTILUS_PYTHON:-$HOME/.local/share/vertex/nautilus-venv/bin/python}"
ALERT_URL="${VERTEX_ALERT_POST_URL-http://127.0.0.1:47821/post}"
ALERT_CHANNEL="${VERTEX_ALERT_CHANNEL-omp-alerts}"
# Just above the 9 minute limit of one engine process. A longer pause makes queued runs fail: the API
# fails them when no run was claimed for 10 minutes.
DRAIN_SECONDS="${VERTEX_FOLLOW_DRAIN_SECONDS:-600}"
START_SECONDS="${VERTEX_FOLLOW_START_SECONDS:-180}"
POLL_SECONDS="${VERTEX_FOLLOW_POLL_SECONDS:-2}"

usage() { echo "usage: $0 [--check|--retry]" >&2; exit 2; }
[ $# -le 1 ] || usage
MODE="${1:-pass}"
case "$MODE" in pass | --check | --retry) ;; *) usage ;; esac

DRY_DIR="$STATE_DIR/dry-check"
REASON=""
EDITS="the worker checkout has local edits"

say() { echo "follow: $*"; }
short() { printf '%.9s' "$1"; }
state() { sed -n "s/^$2 //p" "$STATE_DIR/$1" 2>/dev/null; }
# The checkout hook of the repository installs packages by itself; this script does that step.
repo() { git -c core.hooksPath=/dev/null -C "$CHECKOUT" "$@"; }

# --- alerts -------------------------------------------------------------------------------------

# Posts one line. No URL or no channel: alerts are off, which counts as delivered.
post() {
  local body
  say "alert: $1"
  if [ -z "$ALERT_URL" ] || [ -z "$ALERT_CHANNEL" ]; then return 0; fi
  body="$(jq -nc --arg c "$ALERT_CHANNEL" --arg t "$1" '{channel:$c,text:$t}')" &&
    curl -fsS --max-time 10 -H 'content-type: application/json' -d "$body" "$ALERT_URL" >/dev/null &&
    return 0
  say "the alert was not delivered; the next pass sends it again"
  return 1
}

# Opens the alert <kind> once: `alert` holds the kind of the open one.
open_alert() {
  [ "$(cat "$STATE_DIR/alert" 2>/dev/null)" != "$1" ] || return 0
  if post "$2"; then printf '%s\n' "$1" >"$STATE_DIR/alert"; fi
}

differs_alert() {
  open_alert differs "⚠️ **Rig backtest worker differs from the live web app**: worker $(short "$WORKER"), live $(short "$LIVE"). Reason: $REASON. Backtests can fail until both match."
}

close_alert() {
  [ -e "$STATE_DIR/alert" ] || return 0
  if post "✅ **Rig backtest worker matches the live web app again**: worker $(short "$WORKER"), live $(short "$LIVE")."; then
    rm -f "$STATE_DIR/alert"
  fi
}

# Ends the pass because a web release has priority. A wait that lasts too long is an alert: a
# release that never records its commit would keep the worker old without a message.
wait_for_release() { # <reason>
  local since
  say "$1; trying again in the next pass"
  since="$(cat "$STATE_DIR/waiting" 2>/dev/null)"
  if [ -z "$since" ]; then
    date +%s >"$STATE_DIR/waiting"
  elif [ $(($(date +%s) - since)) -ge "$WAIT_ALERT_SECONDS" ]; then
    REASON="$1 for more than $((WAIT_ALERT_SECONDS / 60)) minutes"
    differs_alert
    exit 1
  fi
  exit 0
}

# --- pause file (shared with infra/quant-vps/web/restart-when-idle.sh) --------------------------

pause_owner() { head -n 1 "$PAUSE_FILE" 2>/dev/null; }
pause_is_ours() { [ "$(pause_owner)" = "follower $$" ]; }
# Creates the pause file. Fails when another process has one that the worker still accepts.
take_pause() {
  local written
  mkdir -p "$(dirname "$PAUSE_FILE")"
  written="$(stat -c %Y "$PAUSE_FILE" 2>/dev/null)"
  if [ -n "$written" ] && [ $(($(date +%s) - written)) -ge "$PAUSE_MAX_AGE_SECONDS" ]; then
    say "removing an old pause file ($(pause_owner))"
    rm -f "$PAUSE_FILE"
  fi
  (set -o noclobber; printf 'follower %s\nsince %s\n' "$$" "$(date -u +%FT%TZ)" >"$PAUSE_FILE") 2>/dev/null
}
drop_pause() { if pause_is_ours; then rm -f "$PAUSE_FILE"; fi; }
# This pass holds the only follower lock, so a follower pause file is from a pass that was killed.
drop_leftover_pause() {
  if [[ "$(pause_owner)" == follower\ * ]]; then
    say "removing the pause file of a pass that was killed"
    rm -f "$PAUSE_FILE"
  fi
}
# A web restart holds its lock for its whole run. Reading /proc/locks never takes the lock, so it
# cannot make a web restart fail.
web_restart_active() {
  local inode
  inode="$(stat -c %i "$WEB_LOCK" 2>/dev/null)" || return 1
  grep -q ":$inode " /proc/locks
}

# --- worker unit --------------------------------------------------------------------------------

unit_state() { systemctl --user show "$UNIT" -p ActiveState --value 2>/dev/null; }
# Whether the current worker process says that it is paused. It logs that line only between two
# batches, after the results of the last batch are delivered (scripts/backtest-worker, pausedNow).
# A sealed validation can still run then; the stop puts it back in the queue (validation-job.ts).
worker_paused() {
  local id line
  id="$(systemctl --user show "$UNIT" -p InvocationID --value 2>/dev/null)"
  [ -n "$id" ] || return 1
  line="$(journalctl --user -u "$UNIT" "_SYSTEMD_INVOCATION_ID=$id" --grep 'paused while|pause ended' \
    -n 1 -o cat --no-pager 2>/dev/null)"
  [[ "$line" == *"paused while"* ]]
}

# Waits until the worker is between two batches: 0 it is, 1 time limit, 2 a web restart came first.
drain() {
  local end=$((SECONDS + DRAIN_SECONDS))
  while :; do
    # First sleep: a worker that is about to claim must see the pause file (it looks once a second).
    sleep "$POLL_SECONDS"
    pause_is_ours || return 2
    case "$(unit_state)" in
      # Look at the file again: a web restart can take it over while the journal is read.
      active) if worker_paused && pause_is_ours; then return 0; fi ;;
      # A person stops it now, or the state is not known.
      deactivating | "") ;;
      # No worker process. One that crashes again and again is "activating" most of the time.
      *) return 0 ;;
    esac
    [ "$SECONDS" -lt "$end" ] || return 1
  done
}

# Starts the worker and waits until its loop runs. It is still paused, so it logs the pause line.
start_worker() {
  local end=$((SECONDS + START_SECONDS))
  systemctl --user reset-failed "$UNIT" 2>/dev/null
  systemctl --user start --no-block "$UNIT" || return 1
  while [ "$SECONDS" -lt "$end" ]; do
    sleep "$POLL_SECONDS"
    # A web restart that ends now removes the pause file, and the worker can claim a batch. It
    # logs the pause line after that batch, so it gets the time of a drain.
    if [ ! -e "$PAUSE_FILE" ]; then take_pause; end=$((SECONDS + DRAIN_SECONDS)); fi
    case "$(unit_state)" in
      active) if worker_paused; then return 0; fi ;;
      failed) return 1 ;;
    esac
  done
  return 1
}

# --- checkout -----------------------------------------------------------------------------------

install_packages() { # <dir>
  (cd "$1" && CI=true HUSKY=0 timeout 600 pnpm install --frozen-lockfile --prefer-offline 9>&-)
}

# Whether the engine Python has exactly the package versions of the lock of <commit>.
python_matches() { # <commit>
  repo show "$1:$PYTHON_LOCK" | "$PYTHON" -c '
import re, sys
from importlib.metadata import PackageNotFoundError, version
wrong = []
for name, pinned in re.findall(r"^([A-Za-z0-9_.-]+)==([^\s;\\]+)", sys.stdin.read(), re.M):
    try:
        found = version(name)
    except PackageNotFoundError:
        found = "missing"
    if found != pinned:
        wrong.append(f"{name} {found}, lock {pinned}")
print("\n".join(wrong))
sys.exit(1 if wrong else 0)'
}

# Two --force: git can still know a temporary checkout whose folder is gone, and it keeps one locked
# when it was killed while it made it.
remove_dry_dir() {
  [ -e "$DRY_DIR" ] || return 0
  repo worktree remove --force --force "$DRY_DIR" 2>/dev/null || rm -rf "$DRY_DIR"
}

dry_check() { # <commit>
  local rc=0
  remove_dry_dir
  { repo worktree add -q --force --force --detach "$DRY_DIR" "$1" && install_packages "$DRY_DIR" &&
    (cd "$DRY_DIR" && VERTEX_NAUTILUS_PYTHON="$PYTHON" timeout 600 pnpm exec vitest run \
      --config vitest.config.ts --project operations scripts/backtest-worker 9>&-); } || rc=1
  remove_dry_dir
  return "$rc"
}

has_local_edits() { [ -n "$(repo status --porcelain --untracked-files=no)" ]; }

index_lock() { repo rev-parse --path-format=absolute --git-path index.lock; }

# Deletes the files that a checkout of LIVE wrote before it was cut off. Git does not know them on
# the old commit, so they stay, and the next checkout refuses to overwrite them. A file with other
# content is from a person and stays.
drop_new_files() {
  local path
  while IFS= read -r -d '' path; do
    if [ -f "$CHECKOUT/$path" ] &&
      [ "$(repo hash-object -- "$path")" = "$(repo rev-parse "$LIVE:$path")" ]; then
      rm -f "${CHECKOUT:?}/$path"
    fi
  done < <(repo diff -z --name-only --no-renames --diff-filter=A "$WORKER" "$LIVE" 2>/dev/null)
}

# Puts <commit> in place while the worker is stopped, and starts the worker when <start> is yes.
# STEP names the step that failed. With --force the checkout also replaces files of a checkout that
# was cut off; without it, git refuses to overwrite a file that a person added.
put_commit() { # <commit> <start> [--force]
  STEP="stop"
  systemctl --user stop "$UNIT" || return 1
  # After the stop: the worker can still run the new code until then.
  [ -z "${3:-}" ] || drop_new_files
  STEP="checkout"
  repo checkout -q ${3:+"$3"} --detach "$1" || return 1
  STEP="package install"
  install_packages "$CHECKOUT" || return 1
  STEP="start"
  [ "$2" != yes ] || start_worker
}

# Switches the worker. 0 switched, 1 failed (REASON), 3 a web restart has priority.
# `switching` exists from before the stop until the worker is confirmed, so that the next pass can
# finish the work of a pass that was killed in between. That repair calls this with <old> twice.
switch_to() { # <old> <new> [--force]
  local start=yes
  if web_restart_active || ! take_pause; then return 3; fi
  drain
  case $? in
    1) REASON="a backtest still ran after $((DRAIN_SECONDS / 60)) minutes"; drop_pause; return 1 ;;
    2) return 3 ;;
  esac
  if [ -e "$STATE_DIR/switching" ]; then
    if [ "$(unit_state)" = inactive ] && [ "$(state switching start)" = no ]; then start=no; fi
  else
    # Again, because the dry check and the wait take minutes.
    if has_local_edits; then REASON="$EDITS"; drop_pause; return 1; fi
    if [ -e "$(index_lock)" ]; then REASON="another git command uses the worker checkout"; drop_pause; return 1; fi
    # A person stopped the worker, maybe during the wait: update the checkout, and leave it stopped.
    if [ "$(unit_state)" = inactive ]; then start=no; fi
  fi
  if ! { printf 'old %s\nnew %s\nstart %s\n' "$1" "$LIVE" "$start" >"$STATE_DIR/switching.new" &&
    mv "$STATE_DIR/switching.new" "$STATE_DIR/switching"; }; then
    REASON="cannot write in $STATE_DIR"; drop_pause; return 1
  fi
  say "switching the worker from $(short "$1") to $(short "$2")"
  if put_commit "$2" "$start" "${3:-}"; then
    [ "$1" = "$2" ] || printf 'old %s\nnew %s\nat %s\n' "$1" "$2" "$(date -u +%FT%TZ)" >"$STATE_DIR/rollback"
    rm -f "$STATE_DIR/switching"
    drop_pause
    return 0
  fi
  REASON="the $STEP failed on the new code, so the old code is in place again"
  [ "$1" = "$2" ] || note_failure "$2"
  say "the $STEP failed; going back to $(short "$1")"
  if put_commit "$1" "$start" --force; then rm -f "$STATE_DIR/switching"; else DOWN=yes; fi
  drop_pause
  return 1
}

# --- one pass -----------------------------------------------------------------------------------

attempts() { if [ "$(state attempts commit)" = "$1" ]; then state attempts count; else echo 0; fi; }
note_failure() {
  printf 'commit %s\ncount %s\nat %s\n' "$1" "$(($(attempts "$1") + 1))" "$(date +%s)" >"$STATE_DIR/attempts.new" &&
    mv "$STATE_DIR/attempts.new" "$STATE_DIR/attempts"
}

is_commit() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }
on_branch() { repo merge-base --is-ancestor "$LIVE" "refs/remotes/origin/$BRANCH" 2>/dev/null; }
same_code() { repo diff --quiet "$WORKER" "$LIVE" -- "${WATCHED[@]}"; }

# Sets SERVED (the release that the web app serves) and HEALTHY (the last one that passed its
# health check).
read_live_commits() {
  local out misses ssh_rc=0
  out="$(timeout 30 ssh -o BatchMode=yes -o ConnectTimeout=15 quantvps \
    "cat '$WEB_ROOT/current/RELEASE_SHA' '$WEB_ROOT/DEPLOYED_SHA'")" || ssh_rc=$?
  # 255 (ssh failed) and 124 (time limit) mean no answer. Another code comes from the remote command.
  if [ "$MODE" = pass ] && { [ "$ssh_rc" = 255 ] || [ "$ssh_rc" = 124 ]; }; then
    say "cannot read the live commit from QuantVPS"
    # A short network fault needs no alert: nothing changed, and the next pass comes in 10 minutes.
    misses="$(state unreachable count)"
    # An unreadable count must not hide an outage, so it counts as the last pass.
    [[ "${misses:-0}" =~ ^[0-9]$ ]] || misses=$MAX_UNREACHABLE
    [ "${misses:-0}" -ge "$MAX_UNREACHABLE" ] || misses=$((${misses:-0} + 1))
    printf 'count %s\n' "$misses" >"$STATE_DIR/unreachable" || exit 1
    [ "$misses" -lt "$MAX_UNREACHABLE" ] || exit 1
    say "no answer $misses of $MAX_UNREACHABLE; the next pass tries again"
    exit 0
  fi
  [ "$MODE" = --check ] || [ "$ssh_rc" = 255 ] || [ "$ssh_rc" = 124 ] || rm -f "$STATE_DIR/unreachable"
  if [ "$ssh_rc" != 0 ]; then say "cannot read the live commit from QuantVPS"; exit 1; fi
  { read -r SERVED; read -r HEALTHY; } <<<"$out"
  if ! is_commit "${SERVED:-}" || ! is_commit "${HEALTHY:-}"; then
    say "the live commit on QuantVPS is not readable"; exit 1
  fi
}

# Brings the worker to the live commit. Returns like switch_to.
update() {
  local wrong
  if [ "$(attempts "$LIVE")" -ge "$MAX_ATTEMPTS" ] &&
    [ $(($(date +%s) - $(state attempts at))) -lt "$RETRY_SECONDS" ]; then
    REASON="the update failed $(attempts "$LIVE") times; the next attempt comes $((RETRY_SECONDS / 3600)) hours after the last one, or with --retry"
    return 1
  fi
  if has_local_edits; then REASON="$EDITS"; return 1; fi
  # Without the engine Python the dry check would skip the tests that need it.
  if ! wrong="$(python_matches "$LIVE" 2>&1)"; then
    say "engine Python: $wrong"
    REASON="the engine Python packages do not match the lock of the live commit (README.md, Python packages)"; return 1
  fi
  say "dry check of $(short "$LIVE")"
  if ! dry_check "$LIVE"; then
    note_failure "$LIVE"
    REASON="the worker tests failed on the new code"; return 1
  fi
  switch_to "$WORKER" "$LIVE"
}

# Sets LIVE and WATCHED, and fetches the protected branch when it does not have the live commit yet.
find_live_commit() {
  local newer
  read_live_commits
  LIVE="$SERVED"
  if ! on_branch; then
    repo fetch -q --no-tags origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" ||
      { say "git fetch failed"; exit 1; }
  fi
  # The list of the live commit counts, because this installed copy can be older.
  mapfile -t newer < <(repo show "$LIVE:$SELF" 2>/dev/null | sed -n '/^WATCHED=($/,/^)$/{s/^  //p}')
  [ "${#newer[@]}" = 0 ] || WATCHED=("${newer[@]}")
}

mkdir -p "$STATE_DIR"
WORKER="$(repo rev-parse HEAD)" || { say "no git checkout at $CHECKOUT"; exit 1; }

if [ "$MODE" = --check ]; then
  find_live_commit
  echo "worker $WORKER"
  echo "live   $LIVE (last healthy release $HEALTHY)"
  on_branch || { echo "the live commit is not on $BRANCH"; exit 10; }
  if same_code; then echo "watched paths: equal"; exit 0; fi
  echo "watched paths: different"
  repo diff --stat "$WORKER" "$LIVE" -- "${WATCHED[@]}"
  exit 10
fi

exec 9>"$STATE_DIR/lock"
flock -n 9 || { say "another pass runs"; exit 0; }
trap 'remove_dry_dir; drop_pause' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
drop_leftover_pause
[ "$MODE" != --retry ] || rm -f "$STATE_DIR/attempts"

DOWN=no
STEP=""
rc=0
if [ -e "$STATE_DIR/switching" ]; then
  # The checkout or its packages can be half done, and the worker can be stopped. Repair that before
  # anything that needs the network; the next pass updates.
  LIVE="$(state switching new)"
  if is_commit "$(state switching old)"; then WORKER="$(state switching old)"; fi
  say "the last pass did not finish its switch; going back to $(short "$WORKER")"
  # A killed git leaves its lock, and files that look like local edits. They can also be a repair
  # that a person made after a "worker is down" alert, so keep them as a patch.
  rm -f "$(index_lock)"
  if has_local_edits; then
    repo diff --binary HEAD >"$STATE_DIR/before-repair.patch"
    say "changes in the checkout are kept in $STATE_DIR/before-repair.patch"
  fi
  switch_to "$WORKER" "$WORKER" --force
  rc=$?
  if [ "$rc" = 0 ]; then say "the worker is back on $(short "$WORKER")"; exit 0; fi
else
  find_live_commit
  if ! on_branch; then
    REASON="the live commit is not on $BRANCH"
    rc=1
  elif ! same_code; then
    if [ "$SERVED" != "$HEALTHY" ]; then
      wait_for_release "a web release is in progress ($(short "$HEALTHY") to $(short "$SERVED"))"
    fi
    update
    rc=$?
    [ "$rc" != 0 ] || WORKER="$LIVE"
  fi
fi
[ "$rc" != 3 ] || wait_for_release "a web restart is in progress"
rm -f "$STATE_DIR/waiting"

if [ "$DOWN" = yes ]; then
  open_alert down "❌ **Rig backtest worker is down**: the switch to $(short "$LIVE") failed, and the old code $(short "$WORKER") did not start either (failed step: $STEP). The next pass tries the old code again."
  exit 1
fi
if [ "$rc" != 0 ]; then
  say "$REASON"
  differs_alert
  exit 1
fi
rm -f "$STATE_DIR/attempts"
close_alert

# The installed copy of this script does not change with the checkout. Say so once per version.
# After a rollback of the web app the other version can be the older one.
newest="$(repo rev-parse -q --verify "$LIVE:$SELF" 2>/dev/null)"
if [ -n "$newest" ] && [ "$newest" != "$(git hash-object --no-filters "$0")" ] &&
  [ "$newest" != "$(cat "$STATE_DIR/script-alert" 2>/dev/null)" ]; then
  if post "🔧 **Rig worker follower is another version than the live web app**: $SELF differs. If the live version is newer, install it (infra/research-worker/README.md)."; then
    printf '%s\n' "$newest" >"$STATE_DIR/script-alert"
  fi
fi
say "done: worker $(short "$WORKER"), live $(short "$LIVE"), same shared code"
