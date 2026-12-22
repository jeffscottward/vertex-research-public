#!/usr/bin/env bash
# The only restart route for the QuantVPS web app (`vertex-web.service`, infra/quant-vps/web/).
# Run it on the rig. It reaches QuantVPS through the `quantvps` SSH alias and restarts ONLY
# `vertex-web`. It never starts, stops or restarts Nautilus, the IB gateway, the exec node, the
# recovery bridge, Docker or any container.
#
# Atomic release layout on QuantVPS ($VERTEX_WEB_ROOT, default /opt/vertex-web):
#   releases/<40-hex-sha>-<YYYYMMDDTHHMMSSZ>/   immutable release staged by stage-release.sh
#   current -> releases/<id>                    flipped atomically via `ln -sfn ... current.next && mv -Tf current.next current`
#   .staged-release                             release id written by stage-release.sh
#   DEPLOYED_SHA                                recorded after each healthy restart
#
# Steps:
#  1. Release guard (--deploy <sha>): verifies `.staged-release` points to a complete, non-FAILED
#     release matching `<sha>` (7-40 hex prefix) with RELEASE_SHA, apps/web/dist/server/index.js,
#     apps/web/dist/client, and infra/quant-vps/web/run-server.mjs. Without --deploy, verifies the
#     live `current` symlink target.
#  1a. Version guard: new SHA must not be a strict ancestor of DEPLOYED_SHA (exit 9, unless --allow-older).
#  1b. Migration guard: every migration of the target commit must be applied on QuantVPS Postgres
#     (vertex-postgres, vertex_research_development) and vertex_web privileges must match
#     vertex_research (exit 15; --allow-unapplied-migrations skips only unapplied migrations).
#  2. Pause the rig Nautilus worker and wait until vertex-web is idle on two consecutive polls.
#  3. In ONE remote command (logged to .restart.log before printing to survive SSH disconnect):
#     with --deploy, flip `current` atomically via `mv -Tf`, then `systemctl restart vertex-web`.
#  4. Health check: `/` returns 200 and `/dashboard` returns 307 to `/sign-in` on 127.0.0.1:3450.
#     On failure, atomically restore the previous healthy release (`--backup <release-id>` or
#     previous `current` target), mark the failed release with `FAILED`, restart, and re-verify
#     health (exit 5 healthy rollback; exit 6 rollback failed or self-rollback refused).
#  5. Check that every Docker container from the baseline kept its start time (exit 7 if changed)
#     and that vertex-web restarted (if not restarted, restore previous symlink and exit 3).
#
# Usage: infra/quant-vps/web/restart-when-idle.sh [--dry-run] [--deploy <sha>] [--backup <release-id>]
#          [--allow-older <reason>] [--allow-market-hours <reason>] [--allow-unapplied-migrations <reason>]
# Exit codes: 0 restarted and healthy; 2 usage or bash < 5.3; 3 gate/release/confirm/restart failed;
#   4 gave up (busy); 5 unhealthy, rolled back and healthy; 6 unhealthy and rollback failed or unknown;
#   7 container start time changed; 8 restart lock held; 9 version guard refused;
#   11 lock file error; 14 market hours guard refused; 15 migration guard refused.
#   --dry-run: 0 idle, 10 busy.
set -uo pipefail

UNIT="vertex-web"
PORT=3450
WEB_ROOT="${VERTEX_WEB_ROOT:-/opt/vertex-web}"
RELEASE_ID_REGEX='^[0-9a-f]{40}-[0-9]{8}T[0-9]{6}Z$'

# Pure idle decision. Input: probe text (see PROBE). Prints "idle" or "busy", then reason lines.
decide() {
  awk -v quiet="$2" '
    function flush() {
      if (peer == "") return
      conns++
      if (recvq + 0 > 0 || sendq + 0 > 0) { busy = 1; reasons = reasons "\nconnection " peer ": " recvq + sendq " bytes queued" }
      snd = (lastsnd == "" ? 0 : lastsnd + 0); rcv = (lastrcv == "" ? 0 : lastrcv + 0)
      if (rcv < snd || (brecv + 0 > 0 && bsent + 0 == 0)) { busy = 1; reasons = reasons "\nconnection " peer ": request received " int(rcv / 1000) " s ago, no response yet" }
      else if (snd < quiet * 1000 || rcv < quiet * 1000) { busy = 1; reasons = reasons "\nconnection " peer ": data " (snd < rcv ? snd : rcv) " ms ago" }
      peer = ""
    }
    /^@@NOW / { now = $2 + 0; next }
    /^@@LAST / { last = $2; next }
    /^@@ACTIVE / { active = $2; next }
    /^@@END/ { ended = 1; next }
    /^@@/ { next }
    /^[ \t]/ {
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^lastsnd:/) { lastsnd = substr($i, 9) }
        if ($i ~ /^lastrcv:/) { lastrcv = substr($i, 9) }
        if ($i ~ /^bytes_sent:/) { bsent = substr($i, 12) }
        if ($i ~ /^bytes_received:/) { brecv = substr($i, 16) }
      }
      next
    }
    NF >= 4 { flush(); recvq = $1; sendq = $2; peer = $4; lastsnd = ""; lastrcv = ""; bsent = ""; brecv = ""; next }
    END {
      flush()
      if (active == "") { print "busy"; print "probe incomplete (no unit state)"; exit }
      if (active != "active") { print "idle"; print "unit " "vertex-web" " is " active "; nothing to protect"; exit }
      if (now == 0) { print "busy"; print "probe incomplete (no clock)"; exit }
      if (!ended) { print "busy"; print "probe incomplete (no complete ss output)"; exit }
      if (last != "" && last != "none") {
        age = now - int(last)
        if (age < quiet) { busy = 1; reasons = reasons "\nlast log line " age " s ago (quiet window " quiet " s)" }
        logtext = "last log line " age " s ago"
      } else { logtext = "no log line" }
      if (busy) { print "busy"; print substr(reasons, 2); exit }
      print "idle"
      print "no open request on :" 3450 " (" conns + 0 " keep-alive connection(s), quiet >= " quiet " s); " logtext
    }
  ' "$1"
}

if [ "${1:-}" = "--decide" ]; then
  [ $# -eq 3 ] || { echo "usage: $0 --decide <probe-file> <quiet-seconds>" >&2; exit 2; }
  decide "$2" "$3"
  exit 0
fi

DRY=0
BACKUP=""
ALLOW_OLDER=""
DEPLOY=""
ALLOW_MARKET=""
ALLOW_UNAPPLIED=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --backup)
      shift
      [[ "${1:-}" =~ $RELEASE_ID_REGEX ]] || { echo "--backup needs a release id (<40-hex-sha>-<YYYYMMDDTHHMMSSZ>)" >&2; exit 2; }
      BACKUP="$1" ;;
    --allow-older)
      shift
      [ -n "${1:-}" ] && [[ "$1" != --* ]] || { echo "--allow-older needs a reason" >&2; exit 2; }
      ALLOW_OLDER="$1" ;;
    --deploy)
      shift
      [[ "${1:-}" =~ ^[0-9a-f]{7,40}$ ]] || { echo "--deploy needs the build commit (7 to 40 hex digits)" >&2; exit 2; }
      DEPLOY="$1" ;;
    --allow-market-hours)
      shift
      [ -n "${1:-}" ] && [[ "$1" != --* ]] || { echo "--allow-market-hours needs a reason" >&2; exit 2; }
      ALLOW_MARKET="$1" ;;
    --allow-unapplied-migrations)
      shift
      [ -n "${1:-}" ] && [[ "$1" != --* ]] || { echo "--allow-unapplied-migrations needs a reason" >&2; exit 2; }
      ALLOW_UNAPPLIED="$1" ;;
    *) echo "usage: $0 [--dry-run] [--deploy <sha>] [--backup <release-id>] [--allow-older <reason>] [--allow-market-hours <reason>] [--allow-unapplied-migrations <reason>]" >&2; exit 2 ;;
  esac
  shift
done

read -r -a SSH_CMD <<<"${VERTEX_WEB_SSH:-ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 quantvps}"
SLEEP="${VERTEX_RESTART_SLEEP:-sleep}"
POLL="${VERTEX_RESTART_POLL:-5}"
QUIET="${VERTEX_RESTART_QUIET:-30}"
GIVE_UP_AFTER="${VERTEX_RESTART_GIVE_UP_AFTER:-3600}"
HEALTH_TIMEOUT="${VERTEX_RESTART_HEALTH_TIMEOUT:-120}"
BOT_PORT="${VERTEX_BOT_PORT:-47821}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
NYSE_CALENDAR="${VERTEX_DEPLOY_NYSE_CALENDAR:-$SCRIPT_DIR/nyse-calendar.txt}"
GIT_DIR_CHECK="${VERTEX_DEPLOY_GIT_DIR:-$(cd "$SCRIPT_DIR" && git rev-parse --show-toplevel 2>/dev/null || echo .)}"

remote() { timeout "${2:-60}" "${SSH_CMD[@]}" "$1"; }

alert() {
  if [ -n "${VERTEX_RESTART_ALERT:-}" ]; then $VERTEX_RESTART_ALERT "$1" || true; return; fi
  local body
  body="$(jq -nc --arg t "$1" '{channel:"omp-alerts",text:$t}')" &&
    curl -fsS --max-time 5 -H 'content-type: application/json' -d "$body" \
      "http://127.0.0.1:$BOT_PORT/post" >/dev/null 2>&1 ||
    echo "warning: #omp-alerts notice not delivered: $1" >&2
}

PROBE=": probe; echo \"@@NOW \$(date +%s)\"; echo \"@@ACTIVE \$(systemctl is-active $UNIT)\";
last=\$(journalctl -u $UNIT -n 1 -q -o short-unix --no-pager 2>/dev/null | awk '{print int(\$1)}');
echo \"@@LAST \${last:-none}\"; ss -Htni state established '( sport = :$PORT )' && echo @@END"

HEALTH=": health; r=\$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:$PORT/);
d=\$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 10 http://127.0.0.1:$PORT/dashboard);
echo \"root=\$r dashboard=\$d active=\$(systemctl is-active $UNIT)\""

STARTS=": starts; set -o pipefail; echo \"$UNIT \$(systemctl show $UNIT -p ActiveEnterTimestamp --value)\" &&
docker ps -aq | xargs -r docker inspect -f '{{.Name}} {{.State.StartedAt}}' | sort"

# Inspect atomic release state on QuantVPS in one read-only call.
RELEASE_STATE=": state; cd '$WEB_ROOT' || { echo 'err missing-root'; exit 1; }
cur=\$(readlink current 2>/dev/null || true)
cur_id=\${cur#releases/}
if [ -n \"\$cur\" ] && [ -d \"\$cur\" ] && [ -f \"\$cur/RELEASE_SHA\" ] && [ -f \"\$cur/apps/web/dist/server/index.js\" ] && [ -d \"\$cur/apps/web/dist/client\" ] && [ -f \"\$cur/infra/quant-vps/web/run-server.mjs\" ]; then
  echo \"current_target \$cur\"
  echo \"current_id \$cur_id\"
  echo \"current_sha \$(cat \"\$cur/RELEASE_SHA\" 2>/dev/null || echo none)\"
else
  echo \"current_target \${cur:-none}\"
  echo 'current_id none'
  echo 'current_sha none'
fi
echo \"deployed_sha \$(cat DEPLOYED_SHA 2>/dev/null || echo none)\"
staged=\$(cat .staged-release 2>/dev/null || true)
if [ -n \"\$staged\" ] && [[ \"\$staged\" =~ $RELEASE_ID_REGEX ]] && [ -d \"releases/\$staged\" ] && [ ! -L \"releases/\$staged\" ] && [ -f \"releases/\$staged/RELEASE_SHA\" ] && [ -f \"releases/\$staged/apps/web/dist/server/index.js\" ] && [ -d \"releases/\$staged/apps/web/dist/client\" ] && [ -f \"releases/\$staged/infra/quant-vps/web/run-server.mjs\" ]; then
  echo \"staged_id \$staged\"
  echo \"staged_sha \$(cat \"releases/\$staged/RELEASE_SHA\" 2>/dev/null || echo none)\"
  if [ -e \"releases/\$staged/FAILED\" ]; then echo 'staged_failed yes'; else echo 'staged_failed no'; fi
else
  echo 'staged_id none'
  echo 'staged_sha none'
  echo 'staged_failed no'
fi
cand=''
want='$BACKUP'
for d in \$(ls -1d releases/[0-9a-f]*-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z 2>/dev/null | awk -F'-' '{ print \$NF \"\t\" \$0 }' | sort -r | cut -f2-); do
  id=\${d#releases/}
  [[ \"\$id\" =~ $RELEASE_ID_REGEX ]] || continue
  [ -d \"\$d\" ] && [ ! -L \"\$d\" ] && [ -f \"\$d/RELEASE_SHA\" ] && [ ! -e \"\$d/FAILED\" ] || continue
  [ -f \"\$d/apps/web/dist/server/index.js\" ] && [ -d \"\$d/apps/web/dist/client\" ] && [ -f \"\$d/infra/quant-vps/web/run-server.mjs\" ] || continue
  if [ -n \"\$want\" ]; then
    [ \"\$id\" = \"\$want\" ] && { cand=\"\$id\"; break; }
  elif [ \"\$id\" != \"\$cur_id\" ]; then
    cand=\"\$id\"; break
  fi
done
echo \"fallback_id \${cand:-none}\""

same_sha() {
  [[ "$1" =~ ^[0-9a-f]{7,40}$ ]] && [[ "$2" =~ ^[0-9a-f]{7,40}$ ]] || return 1
  [[ "$1" == "$2"* || "$2" == "$1"* ]]
}

# Market hours guard (owner rule 2026-11-16): no restart of the web app on NYSE trading days from
# 08:30 to 16:00 New York time (08:30 to early close, 13:00, on NYSE early-close days).
ny_now() {
  if [ -z "${VERTEX_DEPLOY_NY_TIME:-}" ]; then TZ=America/New_York date +'%Y-%m-%d %u %H%M %Z' 2>/dev/null
  elif [ -f "$VERTEX_DEPLOY_NY_TIME" ] && [ -x "$VERTEX_DEPLOY_NY_TIME" ]; then "$VERTEX_DEPLOY_NY_TIME"
  else printf '%s\n' "$VERTEX_DEPLOY_NY_TIME"; fi
}
valid_ny_date() {
  local y m d dow leap maxd yy sun0 iso
  local -a t=(0 0 3 2 5 0 3 5 1 4 6 2 4)
  [[ "$2" =~ ^[1-7]$ ]] || return 1
  [[ "$1" =~ ^([0-9]{4})-([0-9]{2})-([0-9]{2})$ ]] || return 1
  y=$((10#${BASH_REMATCH[1]})); m=$((10#${BASH_REMATCH[2]})); d=$((10#${BASH_REMATCH[3]}))
  dow="$2"
  [ "$y" -ge 1970 ] && [ "$m" -ge 1 ] && [ "$m" -le 12 ] && [ "$d" -ge 1 ] || return 1
  leap=0
  if (( (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 )); then leap=1; fi
  case "$m" in
    1|3|5|7|8|10|12) maxd=31 ;;
    4|6|9|11) maxd=30 ;;
    2) maxd=$((28 + leap)) ;;
  esac
  [ "$d" -le "$maxd" ] || return 1
  yy=$(( m < 3 ? y - 1 : y ))
  sun0=$(( (yy + yy / 4 - yy / 100 + yy / 400 + t[m] + d) % 7 ))
  iso=$(( sun0 == 0 ? 7 : sun0 ))
  [ "$iso" -eq "$dow" ]
}
nyse_calendar_lookup() {
  local out
  if [ ! -e "$NYSE_CALENDAR" ]; then echo "error file not found ($NYSE_CALENDAR)"; return 0; fi
  if [ -d "$NYSE_CALENDAR" ]; then echo "error path is a directory ($NYSE_CALENDAR)"; return 0; fi
  if [ ! -f "$NYSE_CALENDAR" ] || [ ! -r "$NYSE_CALENDAR" ]; then echo "error file not readable ($NYSE_CALENDAR)"; return 0; fi
  if ! out="$(awk -v target="$1" '
    function is_leap(y) { return (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0) }
    function iso_dow(y, m, d,   yy, sun0) {
      yy = (m < 3) ? y - 1 : y
      sun0 = (yy + int(yy / 4) - int(yy / 100) + int(yy / 400) + t[m] + d) % 7
      return (sun0 == 0) ? 7 : sun0
    }
    function valid_date(s,   y, m, d, maxd) {
      if (s !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/) return 0
      y = substr(s, 1, 4) + 0; m = substr(s, 6, 2) + 0; d = substr(s, 9, 2) + 0
      if (y < 2000 || m < 1 || m > 12 || d < 1) return 0
      maxd = md[m] + (m == 2 && is_leap(y) ? 1 : 0)
      return (d <= maxd)
    }
    BEGIN {
      md[1]=31; md[2]=28; md[3]=31; md[4]=30; md[5]=31; md[6]=30
      md[7]=31; md[8]=31; md[9]=30; md[10]=31; md[11]=30; md[12]=31
      t[1]=0; t[2]=3; t[3]=2; t[4]=5; t[5]=0; t[6]=3
      t[7]=5; t[8]=1; t[9]=4; t[10]=6; t[11]=2; t[12]=4
      has_years = 0; err = ""
    }
    {
      if (err != "") next
      line = $0; sub(/#.*$/, "", line); sub(/^[ \t\r]+/, "", line); sub(/[ \t\r]+$/, "", line)
      if (line == "") next
      n = split(line, f, /[ \t]+/)
      if (f[1] == "years") {
        if (has_years) { err = "duplicate years header at line " NR; next }
        if (n != 2 || f[2] !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]$/) { err = "invalid years header at line " NR; next }
        y1 = substr(f[2], 1, 4) + 0; y2 = substr(f[2], 6, 4) + 0
        if (y1 < 2000 || y1 > y2) { err = "invalid years range at line " NR; next }
        has_years = 1; next
      }
      if (n != 2 || !valid_date(f[1])) { err = "invalid entry at line " NR; next }
      ey = substr(f[1], 1, 4) + 0; em = substr(f[1], 6, 2) + 0; ed = substr(f[1], 9, 2) + 0
      if (iso_dow(ey, em, ed) > 5) { err = "weekend entry " f[1] " at line " NR; next }
      if (f[1] in entries) { err = "duplicate date " f[1] " at line " NR; next }
      if (f[2] == "closed") { entries[f[1]] = "closed" }
      else if (f[2] ~ /^early:[0-9][0-9][0-9][0-9]$/) {
        ch = substr(f[2], 7, 2) + 0; cm = substr(f[2], 9, 2) + 0; chm = ch * 100 + cm
        if (ch > 23 || cm > 59 || chm <= 830 || chm >= 1600) { err = "invalid early close time at line " NR; next }
        entries[f[1]] = f[2]
      } else { err = "invalid action at line " NR; next }
    }
    END {
      if (err != "") { print "error " err; exit 0 }
      if (!has_years) { print "error missing years header"; exit 0 }
      for (d in entries) {
        ey = substr(d, 1, 4) + 0
        if (ey < y1 || ey > y2) { print "error entry " d " outside years " y1 "-" y2; exit 0 }
      }
      ty = substr(target, 1, 4) + 0
      if (ty < y1 || ty > y2) { print "uncovered " y1 "-" y2; exit 0 }
      if (target in entries) {
        if (entries[target] == "closed") print "ok closed"
        else print "ok early " substr(entries[target], 7, 4)
      } else { print "ok regular" }
    }
  ' <"$NYSE_CALENDAR" 2>/dev/null)" || [ -z "$out" ]; then
    echo "error cannot read calendar file ($NYSE_CALENDAR)"; return 0
  fi
  printf '%s\n' "$out"
}

MARKET_ALLOWED_LINE=""
MARKET_REFUSE_WHEN=""
market_window() {
  local ny_line a b c d extra day_date dow hm z hm_num when
  local cal_res cal_status cal_arg cal_rest close_hm close_fmt cal_warn cal_detail
  MARKET_ALLOWED_LINE=""; MARKET_REFUSE_WHEN=""
  if ! ny_line="$(ny_now)"; then MARKET_REFUSE_WHEN="New York time unknown (clock command failed)"; return 1; fi
  if [[ "$ny_line" == *$'\n'* ]]; then MARKET_REFUSE_WHEN="New York time unknown (multiline output)"; return 1; fi
  IFS=$' \t' read -r a b c d extra <<<"$ny_line" || true
  if [ -z "${extra:-}" ] && [ -n "${d:-}" ]; then
    if valid_ny_date "$a" "$b" && [[ "$c" =~ ^([01][0-9]|2[0-3])[0-5][0-9]$ ]] && [[ "$d" =~ ^E[SD]T$ ]]; then
      day_date="$a"; dow="$b"; hm="$c"; z="$d"; when="New York $day_date day $dow time $hm"
    else
      MARKET_REFUSE_WHEN="New York time unknown (date ${a:-?} day ${b:-?} time ${c:-?} zone ${d:-?})"; return 1
    fi
  elif [ -z "${extra:-}" ] && [ -n "${c:-}" ] && [ -n "${VERTEX_DEPLOY_NY_TIME:-}" ]; then
    if [[ "$a" =~ ^[1-7]$ ]] && [[ "$b" =~ ^([01][0-9]|2[0-3])[0-5][0-9]$ ]] && [[ "$c" =~ ^E[SD]T$ ]]; then
      day_date=""; dow="$a"; hm="$b"; z="$c"; when="New York day $dow time $hm"
    else
      MARKET_REFUSE_WHEN="New York time unknown (day ${a:-?} time ${b:-?} zone ${c:-?})"; return 1
    fi
  else
    MARKET_REFUSE_WHEN="New York time unknown (${ny_line:-empty})"; return 1
  fi
  hm_num=$((10#$hm))
  if [ -z "$day_date" ]; then
    if [ "$dow" -gt 5 ] || [ "$hm_num" -lt 830 ] || [ "$hm_num" -ge 1600 ]; then
      MARKET_ALLOWED_LINE="market hours: outside Monday to Friday 08:30-16:00 New York time ($when)"; return 0
    fi
    MARKET_REFUSE_WHEN="$when"; return 1
  fi
  cal_res="$(nyse_calendar_lookup "$day_date")"
  IFS=$' \t' read -r cal_status cal_arg cal_rest <<<"$cal_res" || true
  case "$cal_status" in
    ok)
      if [ "$dow" -gt 5 ]; then MARKET_ALLOWED_LINE="market hours: outside Monday to Friday 08:30-16:00 New York time ($when)"; return 0; fi
      if [ "$cal_arg" = "closed" ]; then MARKET_ALLOWED_LINE="market hours: NYSE holiday closed ($when)"; return 0; fi
      if [ "$cal_arg" = "early" ]; then
        close_hm=$((10#$cal_rest)); close_fmt="${cal_rest:0:2}:${cal_rest:2:2}"
        if [ "$hm_num" -lt 830 ] || [ "$hm_num" -ge "$close_hm" ]; then
          MARKET_ALLOWED_LINE="market hours: outside Monday to Friday 08:30-$close_fmt New York time (NYSE early close; $when)"; return 0
        fi
        MARKET_REFUSE_WHEN="$when (NYSE early close at $close_fmt)"; return 1
      fi
      if [ "$hm_num" -lt 830 ] || [ "$hm_num" -ge 1600 ]; then
        MARKET_ALLOWED_LINE="market hours: outside Monday to Friday 08:30-16:00 New York time ($when)"; return 0
      fi
      MARKET_REFUSE_WHEN="$when"; return 1 ;;
    uncovered)
      cal_warn="NYSE calendar covers $cal_arg, year ${day_date:0:4} not covered"
      if [ "$dow" -gt 5 ] || [ "$hm_num" -lt 830 ] || [ "$hm_num" -ge 1600 ]; then
        MARKET_ALLOWED_LINE="market hours: outside Monday to Friday 08:30-16:00 New York time ($when; WARNING: $cal_warn)"; return 0
      fi
      MARKET_REFUSE_WHEN="$when ($cal_warn; counting weekday as regular 08:30-16:00)"; return 1 ;;
    *)
      cal_detail="${cal_arg:-}${cal_rest:+ $cal_rest}"; cal_warn="NYSE calendar error: ${cal_detail:-unknown}"
      if [ "$dow" -gt 5 ] || [ "$hm_num" -lt 830 ] || [ "$hm_num" -ge 1600 ]; then
        MARKET_ALLOWED_LINE="market hours: outside Monday to Friday 08:30-16:00 New York time ($when; WARNING: $cal_warn)"; return 0
      fi
      MARKET_REFUSE_WHEN="$when ($cal_warn; counting weekday as regular 08:30-16:00)"; return 1 ;;
  esac
}
MARKET_ALERTED=0
market_guard() {
  if market_window; then
    [ -n "${1:-}" ] || echo "$MARKET_ALLOWED_LINE"
    return 0
  fi
  if [ -n "$ALLOW_MARKET" ]; then
    if [ "$DRY" != 1 ] && [ "$MARKET_ALERTED" = 0 ]; then
      MARKET_ALERTED=1
      echo "market hours: WARNING guard skipped ($MARKET_REFUSE_WHEN): $ALLOW_MARKET"
      alert "⚠️ **vertex-web restart run in US market hours** (QuantVPS): the market hours guard was skipped ($MARKET_REFUSE_WHEN). Reason: $ALLOW_MARKET"
    elif [ -z "${1:-}" ]; then echo "market hours: WARNING guard skipped ($MARKET_REFUSE_WHEN): $ALLOW_MARKET"
    fi
    return 0
  fi
  echo "NOT RESTARTED: market hours guard: $MARKET_REFUSE_WHEN. No restart of the web app on trading days from 08:30 to 16:00 New York time (08:30 to early close on NYSE early-close days; NYSE holidays are closed; an unknown time counts as market hours). Run this script after the close or before 08:30 New York time. --allow-market-hours <reason> skips this guard; use it only with an owner decision."
  return 1
}

MIGRATION_CHECKER="${VERTEX_MIGRATIONS_CHECKER:-$SCRIPT_DIR/../../../scripts/db-migrations-check.ts}"
run_migration_checker() {
  if [ -x "$MIGRATION_CHECKER" ]; then "$MIGRATION_CHECKER" "$@"
  elif command -v bun >/dev/null 2>&1; then bun "$MIGRATION_CHECKER" "$@"
  elif command -v node >/dev/null 2>&1; then node "$MIGRATION_CHECKER" "$@"
  else echo "neither bun nor node is available to run $MIGRATION_CHECKER"; return 2
  fi
}

CHECKED_SHA=""
DEPLOY_ACTION=none
RELEASE_ID=""
PREV_TARGET=""
FALLBACK_ID=""
CURRENT_ID=""
CURRENT_SHA=""
DEPLOYED_SHA=""
STAGED_ID=""
STAGED_SHA=""
STAGED_FAILED=""

load_release_state() {
  local raw
  raw="$(remote "$RELEASE_STATE" 2>/dev/null)" || return 1
  PREV_TARGET="$(sed -n 's/^current_target //p' <<<"$raw" | head -n 1)"
  CURRENT_ID="$(sed -n 's/^current_id //p' <<<"$raw" | head -n 1)"
  CURRENT_SHA="$(sed -n 's/^current_sha //p' <<<"$raw" | head -n 1)"
  DEPLOYED_SHA="$(sed -n 's/^deployed_sha //p' <<<"$raw" | head -n 1)"
  STAGED_ID="$(sed -n 's/^staged_id //p' <<<"$raw" | head -n 1)"
  STAGED_SHA="$(sed -n 's/^staged_sha //p' <<<"$raw" | head -n 1)"
  STAGED_FAILED="$(sed -n 's/^staged_failed //p' <<<"$raw" | head -n 1)"
  FALLBACK_ID="$(sed -n 's/^fallback_id //p' <<<"$raw" | head -n 1)"
  return 0
}

release_guard() {
  DEPLOY_ACTION=none
  RELEASE_ID=""
  if ! load_release_state; then
    echo "NOT RESTARTED: release guard: cannot read release state in $WEB_ROOT on QuantVPS"
    return 1
  fi
  if [ -n "$DEPLOY" ]; then
    if [ "$STAGED_ID" = "none" ] || [ -z "$STAGED_ID" ]; then
      echo "NOT RESTARTED: release guard: no staged release found in $WEB_ROOT/.staged-release; run infra/quant-vps/web/stage-release.sh"
      return 1
    fi
    if [ "$STAGED_FAILED" = "yes" ]; then
      echo "NOT RESTARTED: release guard: staged release $STAGED_ID is marked FAILED; fix and re-stage"
      return 1
    fi
    if ! same_sha "$STAGED_SHA" "$DEPLOY"; then
      echo "NOT RESTARTED: release guard: staged release $STAGED_ID holds $STAGED_SHA, not requested $DEPLOY"
      return 1
    fi
    DEPLOY_ACTION=swap
    RELEASE_ID="$STAGED_ID"
    CHECKED_SHA="$STAGED_SHA"
    echo "release: staged $RELEASE_ID ($STAGED_SHA) ready for atomic symlink swap"
    return 0
  fi
  if [ "$CURRENT_ID" = "none" ] || [ -z "$CURRENT_ID" ]; then
    echo "NOT RESTARTED: release guard: $WEB_ROOT/current does not point to a valid release"
    return 1
  fi
  RELEASE_ID="$CURRENT_ID"
  CHECKED_SHA="$CURRENT_SHA"
  if [ "$STAGED_ID" != "none" ] && [ -n "$STAGED_ID" ]; then
    echo "release: live $CURRENT_ID ($CURRENT_SHA); staged release $STAGED_ID ignored (no --deploy)"
  else
    echo "release: live $CURRENT_ID ($CURRENT_SHA)"
  fi
  return 0
}

version_guard() {
  local new="$CHECKED_SHA" deployed="$DEPLOYED_SHA" problem=""
  sha_ok() { [[ "$1" =~ ^[0-9a-f]{7,40}$ ]]; }
  if ! sha_ok "$new"; then problem="new build SHA unknown (${new:-none})"
  elif ! sha_ok "$deployed"; then problem="deployed SHA unknown ($WEB_ROOT/DEPLOYED_SHA: ${deployed:-none})"
  fi
  if [ -n "$problem" ]; then :
  elif [ "$new" = "$deployed" ]; then echo "version: new $new equals deployed"; return 0
  elif ! git -C "$GIT_DIR_CHECK" cat-file -e "$new^{commit}" 2>/dev/null ||
       ! git -C "$GIT_DIR_CHECK" cat-file -e "$deployed^{commit}" 2>/dev/null; then
    problem="cannot compare $new with deployed $deployed: a commit is missing in $GIT_DIR_CHECK (git fetch)"
  elif [ "$(git -C "$GIT_DIR_CHECK" rev-parse "$new^{commit}")" = "$(git -C "$GIT_DIR_CHECK" rev-parse "$deployed^{commit}")" ]; then
    echo "version: new $new equals deployed"; return 0
  elif git -C "$GIT_DIR_CHECK" merge-base --is-ancestor "$new" "$deployed"; then
    problem="new build $new is OLDER than deployed $deployed (strict ancestor)"
  else echo "version: new $new is not an ancestor of deployed $deployed"; return 0
  fi
  if [ -n "$ALLOW_OLDER" ]; then echo "version: WARNING $problem; allowed by --allow-older: $ALLOW_OLDER"; return 0; fi
  echo "NOT RESTARTED: $problem; use --allow-older <reason> for a deliberate rollback."
  return 1
}

migration_guard() {
  local sql cmd snap rc out check_rc summary
  if [ -n "${VERTEX_MIGRATIONS_CHECKER:-}" ]; then
    echo "migration guard: test hook VERTEX_MIGRATIONS_CHECKER replaces the checker"
  fi
  if [ -z "$CHECKED_SHA" ]; then
    echo "NOT RESTARTED: migration guard: the new build SHA is unknown, so its database migrations cannot be checked."
    return 1
  fi
  if ! sql="$(run_migration_checker --print-sql 2>&1)" || [ -z "$sql" ]; then
    echo "NOT RESTARTED: migration guard: cannot build the Postgres migration query (${sql:-no output})."
    return 1
  fi
  cmd=": migrations; docker exec -i vertex-postgres psql -U postgres -d vertex_research_development -X -A -t -F \"\$(printf '\\t')\" -v ON_ERROR_STOP=1 <<'VERTEX_MIGRATIONS_SQL'
$sql
VERTEX_MIGRATIONS_SQL"
  snap="$(remote "$cmd" 2>/dev/null)"; rc=$?
  if [ "$rc" -ne 0 ] || [ -z "$snap" ]; then
    echo "NOT RESTARTED: migration guard: cannot read database migration state from vertex-postgres on QuantVPS (exit $rc)."
    return 1
  fi
  out="$(printf '%s\n' "$snap" | run_migration_checker --git-dir "$GIT_DIR_CHECK" --sha "$CHECKED_SHA" 2>&1)"
  check_rc=$?
  if [ "$check_rc" -eq 0 ]; then echo "migrations: $out"; return 0; fi
  if [ "$check_rc" -eq 3 ] && [ -n "$ALLOW_UNAPPLIED" ]; then
    summary="$(head -n 1 <<<"$out")"
    echo "migrations: WARNING guard skipped ($summary): $ALLOW_UNAPPLIED"
    printf '%s\n' "$out" | tail -n +2
    [ "$DRY" = 1 ] || alert "⚠️ **vertex-web restart with the migration guard skipped** (QuantVPS): build $CHECKED_SHA has unapplied database migrations ($summary). Reason: $ALLOW_UNAPPLIED"
    return 0
  fi
  if [ "$check_rc" -eq 3 ]; then
    echo "NOT RESTARTED: migration guard: build $CHECKED_SHA has unapplied database migrations on QuantVPS."
    printf '%s\n' "$out"
    return 1
  fi
  if [ "$check_rc" -eq 4 ]; then
    echo "NOT RESTARTED: migration guard: the privileges of the web database role vertex_web differ from vertex_research on QuantVPS."
    printf '%s\n' "$out"
    return 1
  fi
  echo "NOT RESTARTED: migration guard: cannot verify database migrations for build $CHECKED_SHA: ${out:-checker failed (exit $check_rc)}"
  return 1
}

healthy() { [[ "$1" =~ ^root=200\ dashboard=307\ [^\ ]*/sign-in[^\ ]*\ active=active$ ]]; }
health_line() { remote "$HEALTH" 2>/dev/null | grep -m1 '^root=' || echo "no health answer"; }

wait_healthy() {
  local start h=""
  start="$(date +%s)"
  while :; do
    h="$(health_line)"
    if healthy "$h"; then echo "$h"; return 0; fi
    if [ $(($(date +%s) - start)) -ge "$HEALTH_TIMEOUT" ]; then echo "$h"; return 1; fi
    $SLEEP 3
  done
}

probe_decision() {
  local file out
  file="$(mktemp)"
  out="$(remote "$PROBE" 2>/dev/null || true)"
  printf '%s\n' "$out" >"$file"
  decide "$file" "$QUIET"
  rm -f "$file"
}

record_deployed_sha() {
  local sha="$1"
  remote ": record; cd '$WEB_ROOT' && printf '%s\n' '$sha' >DEPLOYED_SHA.tmp && mv -f DEPLOYED_SHA.tmp DEPLOYED_SHA"
}

if [ "$DRY" = 1 ]; then
  d="$(probe_decision)"
  echo "decision: $(head -n 1 <<<"$d")"
  tail -n +2 <<<"$d" | sed 's/^/  /'
  echo "health now: $(health_line)"
  [ -z "${VERTEX_DEPLOY_NY_TIME:-}" ] || echo "market hours guard: test hook VERTEX_DEPLOY_NY_TIME replaces the clock"
  [ -z "${VERTEX_DEPLOY_NYSE_CALENDAR:-}" ] || echo "market hours guard: test hook VERTEX_DEPLOY_NYSE_CALENDAR replaces the NYSE calendar"
  market_guard | sed -e 's/^NOT RESTARTED: market hours guard: /market hours guard would refuse: /' -e 's/\. No restart of the web app .*$//'
  rel_out="$(release_guard)"; echo "$rel_out" | sed 's/^NOT RESTARTED: release guard: /release guard would refuse: /'
  load_release_state >/dev/null 2>&1 || true
  if [ -n "$DEPLOY" ] && [ "$STAGED_ID" != "none" ]; then CHECKED_SHA="$STAGED_SHA"; elif [ "$CURRENT_ID" != "none" ]; then CHECKED_SHA="$CURRENT_SHA"; fi
  echo "rollback source: ${BACKUP:-$FALLBACK_ID}"
  echo "start times:"; remote "$STARTS" 2>&1 | sed 's/^/  /'
  version_guard | sed 's/^NOT RESTARTED: /version guard would refuse: /'
  migration_guard | sed 's/^NOT RESTARTED: migration guard: /migration guard would refuse: /'
  echo "dry run: no restart"
  [ "$(head -n 1 <<<"$d")" = idle ] && exit 0
  exit 10
fi

# Bash version guard (5.3+ required for safe trap handling in idle wait).
checked_bash="${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"
shown_bash="$BASH_VERSION"
if [ -n "${VERTEX_RESTART_BASH_VERSION:-}" ]; then
  echo "bash version guard: test hook VERTEX_RESTART_BASH_VERSION=$VERTEX_RESTART_BASH_VERSION replaces bash $BASH_VERSION"
  checked_bash="$VERTEX_RESTART_BASH_VERSION"
  shown_bash="$VERTEX_RESTART_BASH_VERSION"
fi
if ! [[ "$checked_bash" =~ ^([0-9]{1,3})\.([0-9]{1,3})$ ]] || [ "${BASH_REMATCH[1]}" -lt 5 ] ||
  { [ "${BASH_REMATCH[1]}" -eq 5 ] && [ "${BASH_REMATCH[2]}" -lt 3 ]; }; then
  echo "NOT RESTARTED: bash $shown_bash is older than 5.3. Run this script with bash 5.3 or newer"
  exit 2
fi

[ -z "${VERTEX_DEPLOY_NY_TIME:-}" ] || echo "market hours guard: test hook VERTEX_DEPLOY_NY_TIME replaces the clock"
[ -z "${VERTEX_DEPLOY_NYSE_CALENDAR:-}" ] || echo "market hours guard: test hook VERTEX_DEPLOY_NYSE_CALENDAR replaces the NYSE calendar"
market_guard || exit 14

LOCK="${VERTEX_RESTART_LOCK:-${XDG_STATE_HOME:-$HOME/.local/state}/vertex-web-restart.lock}"
mkdir -p "$(dirname "$LOCK")"
if ! { exec 9>"$LOCK"; } 2>/dev/null; then
  reason="$({ : >"$LOCK"; } 2>&1)"; reason="${reason##*: }"
  echo "NOT RESTARTED: cannot open lock file $LOCK: ${reason:-open failed}"
  exit 11
fi
flock -n 9
lock_rc=$?
if [ "$lock_rc" = 1 ]; then echo "NOT RESTARTED: another vertex-web restart waiter is active; exiting"; exit 8; fi
if [ "$lock_rc" != 0 ]; then echo "NOT RESTARTED: cannot lock $LOCK (flock exit $lock_rc)"; exit 11; fi

release_guard || exit 3

# Resolve rollback target (must never equal the release being deployed/restarted).
ROLLBACK_TARGET=""
if [ -n "$BACKUP" ]; then
  if [ "$BACKUP" = "$RELEASE_ID" ]; then
    echo "NOT RESTARTED: requested --backup $BACKUP equals the target release $RELEASE_ID; choose a distinct release"
    exit 3
  fi
  if [ "$FALLBACK_ID" = "$BACKUP" ]; then
    ROLLBACK_TARGET="releases/$BACKUP"
  else
    echo "NOT RESTARTED: requested --backup $BACKUP is missing, incomplete, or marked FAILED"
    exit 3
  fi
elif [ "$DEPLOY_ACTION" = swap ]; then
  if [[ "$PREV_TARGET" =~ ^releases/[0-9a-f]{40}-[0-9]{8}T[0-9]{6}Z$ ]] && [ "$PREV_TARGET" != "releases/$RELEASE_ID" ]; then
    ROLLBACK_TARGET="$PREV_TARGET"
  elif [ "$FALLBACK_ID" != "none" ] && [ -n "$FALLBACK_ID" ] && [ "$FALLBACK_ID" != "$RELEASE_ID" ]; then
    ROLLBACK_TARGET="releases/$FALLBACK_ID"
  fi
else
  if [ "$FALLBACK_ID" != "none" ] && [ -n "$FALLBACK_ID" ] && [ "$FALLBACK_ID" != "$RELEASE_ID" ]; then
    ROLLBACK_TARGET="releases/$FALLBACK_ID"
  fi
fi
echo "gate: release ok; rollback target: ${ROLLBACK_TARGET:-none}"

version_guard || exit 9
migration_guard || exit 15

PAUSE_FILE="${VERTEX_WORKER_PAUSE_FILE:-${XDG_STATE_HOME:-$HOME/.local/state}/vertex-nautilus-worker.pause}"
trap 'rm -f "$PAUSE_FILE"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
if mkdir -p "$(dirname "$PAUSE_FILE")" 2>/dev/null &&
  printf 'pid %s\nsince %s\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$PAUSE_FILE" 2>/dev/null; then
  echo "worker paused: $PAUSE_FILE"
else
  echo "warning: cannot write the worker pause file $PAUSE_FILE; a polling worker can keep vertex-web busy"
fi

busy_since=""; streak=0; d=""
while :; do
  market_guard quiet || exit 14
  d="$(probe_decision)"
  if [ "$(head -n 1 <<<"$d")" = idle ]; then
    streak=$((streak + 1))
    [ "$streak" -ge 2 ] && break
  else
    streak=0
    [ -n "$busy_since" ] || busy_since="$(date +%s)"
    if [ $(($(date +%s) - busy_since)) -ge "$GIVE_UP_AFTER" ]; then
      reasons="$(tail -n +2 <<<"$d" | head -n 3 | paste -sd ';' -)"
      alert "⚠️ **vertex-web restart abandoned** (QuantVPS): stayed busy for $((GIVE_UP_AFTER / 60)) min. Still busy: ${reasons:-unknown}."
      echo "gave up after ${GIVE_UP_AFTER}s busy: ${reasons:-unknown}"
      exit 4
    fi
  fi
  $SLEEP "$POLL"
done
echo "idle: $(tail -n +2 <<<"$d" | paste -sd ';' -)"
market_guard quiet || exit 14

WEB_RESTARTED=unknown
check_starts() {
  local after changed web_before web_after
  WEB_RESTARTED=unknown
  if ! after="$(remote "$STARTS" 2>/dev/null)"; then
    echo "protected containers: start-time check FAILED (probe error); check \`docker ps\` on QuantVPS"
    return 1
  fi
  changed="$(awk -v unit="$UNIT" '
    NF < 2 { next }
    NR == FNR { if ($1 != unit) base[$1] = $2; next }
    $1 != unit { now[$1] = $2 }
    END {
      for (n in base) {
        if (n in now) { if (now[n] != base[n]) print n " started " base[n] " -> " now[n] }
        else if (n !~ /-run-[0-9a-f]+$/) print n " missing (was started " base[n] ")"
      }
    }' <(printf '%s\n' "$before") <(printf '%s\n' "$after") | sort)"
  web_before="$(grep "^$UNIT " <<<"$before" | cut -d' ' -f2-)"
  web_after="$(grep "^$UNIT " <<<"$after" | cut -d' ' -f2-)"
  echo "$UNIT ActiveEnterTimestamp: $web_before -> $web_after"
  if [ "$web_before" != "$web_after" ]; then WEB_RESTARTED=yes; else WEB_RESTARTED=no; fi
  if [ -n "$changed" ]; then
    echo "protected containers: START TIME CHANGED"; echo "$changed"
    alert "⚠️ **vertex-web restart** (QuantVPS): a container start time changed during the restart window. Check \`docker ps\` on QuantVPS."
    return 1
  fi
  echo "protected containers: start times unchanged"
  [ "$web_before" != "$web_after" ] || return 2
}

if ! before="$(remote "$STARTS" 2>/dev/null)"; then
  echo "NOT RESTARTED: start-time probe failed (systemctl or docker on QuantVPS, or ssh)"
  exit 3
fi

if [ "$DEPLOY_ACTION" = swap ]; then
  # Single remote command logging to .restart.log before printing so SSH disconnect cannot
  # interrupt between atomic symlink flip (`mv -Tf`) and `systemctl restart`.
  RESTART=": restart; cd '$WEB_ROOT' || exit 1
L='.restart.log'
{ : >\"\$L\"; } 2>/dev/null || { echo 'release: cannot write .restart.log'; exit 1; }
(
  set -e
  [ -d 'releases/$RELEASE_ID' ] && [ ! -L 'releases/$RELEASE_ID' ] && [ ! -e 'releases/$RELEASE_ID/FAILED' ]
  [ \"\$(cat 'releases/$RELEASE_ID/RELEASE_SHA' 2>/dev/null)\" = '$CHECKED_SHA' ]
  ln -sfn 'releases/$RELEASE_ID' current.next
  mv -Tf current.next current
  echo 'release: flipped current -> releases/$RELEASE_ID'
  systemctl restart $UNIT
) >>\"\$L\" 2>&1
rc=\$?
cat \"\$L\"
exit \$rc"
else
  RESTART=": restart; systemctl restart $UNIT"
fi

echo "restarting $UNIT"
restart_out="$(remote "$RESTART" 300 2>&1)"; restart_rc=$?
[ -z "$restart_out" ] || printf '%s\n' "$restart_out"
[ "$restart_rc" = 0 ] || echo "warning: restart command failed (exit $restart_rc); checking health"

if h="$(wait_healthy)"; then
  echo "healthy: $h"
  check_starts; rc=$?
  if [ "$rc" = 2 ] || [ "$WEB_RESTARTED" = no ]; then
    if [ "$DEPLOY_ACTION" = swap ] &&
      [[ "$PREV_TARGET" =~ ^releases/[0-9a-f]{40}-[0-9]{8}T[0-9]{6}Z$ ]] &&
      [ "$PREV_TARGET" != "releases/$RELEASE_ID" ]; then
      remote ": unswap; cd '$WEB_ROOT' && ln -sfn '$PREV_TARGET' current.next && mv -Tf current.next current" 60 >/dev/null 2>&1 ||
        alert "⚠️ **vertex-web restart did not happen and symlink restore failed** (QuantVPS). Check $WEB_ROOT/current."
    fi
    echo "NOT RESTARTED: $UNIT ActiveEnterTimestamp did not change; the old process still serves"
    exit 3
  fi
  if [ "$DEPLOY_ACTION" = swap ]; then
    live_link="$(remote ": confirm; cd '$WEB_ROOT' && readlink current 2>/dev/null || true" 60 2>/dev/null | head -n 1)"
    if [ "$live_link" != "releases/$RELEASE_ID" ]; then
      echo "NOT DEPLOYED: $UNIT is healthy, but current symlink is '${live_link:-none}' instead of 'releases/$RELEASE_ID'"
      alert "⚠️ **vertex-web deploy not confirmed** (QuantVPS): current symlink is '${live_link:-none}', expected 'releases/$RELEASE_ID'."
      exit 3
    fi
  fi
  if record_deployed_sha "$CHECKED_SHA" >/dev/null 2>&1; then
    echo "recorded DEPLOYED_SHA $CHECKED_SHA"
  else
    echo "warning: DEPLOYED_SHA not recorded"
  fi
  if [ "$DEPLOY_ACTION" = swap ]; then
    echo "release: $RELEASE_ID ($CHECKED_SHA) is live (previous: ${ROLLBACK_TARGET:-none})"
  fi
  [ "$rc" = 0 ] || exit 7
  exit 0
fi

if [ "$h" = "no health answer" ]; then
  echo "HEALTH UNKNOWN: no health answer over ssh; no rollback."
  alert "⚠️ **vertex-web restart: state unknown** (QuantVPS): the health check got no answer over ssh, so no rollback was done."
  exit 6
fi

echo "UNHEALTHY after restart: $h"
if [ -z "$ROLLBACK_TARGET" ] || [ "$ROLLBACK_TARGET" = "releases/$RELEASE_ID" ]; then
  echo "ROLLBACK FAILED: no distinct rollback release available (refusing self-rollback to releases/$RELEASE_ID). For initial cutover rollback, run install-web-unit.sh --rollback <TS>."
  alert "❌ **vertex-web is down** (QuantVPS): health check failed ($h) and no distinct rollback release exists."
  check_starts
  exit 6
fi

ROLLBACK=": rollback; set -e
cd '$WEB_ROOT'
[ -d '$ROLLBACK_TARGET' ] && [ ! -L '$ROLLBACK_TARGET' ] && [ -f '$ROLLBACK_TARGET/RELEASE_SHA' ]
[ -d 'releases/$RELEASE_ID' ] && touch 'releases/$RELEASE_ID/FAILED' || true
ln -sfn '$ROLLBACK_TARGET' current.next
mv -Tf current.next current
systemctl restart $UNIT
cat '$ROLLBACK_TARGET/RELEASE_SHA'"

rb_out="$(remote "$ROLLBACK" 300 2>&1)"; rb_rc=$?
[ -z "$rb_out" ] || printf '%s\n' "$rb_out"
rb_sha="$(tail -n 1 <<<"$rb_out" | tr -d '[:space:]')"

if [ "$rb_rc" = 0 ] && h2="$(wait_healthy)"; then
  echo "rolled back to $ROLLBACK_TARGET: $h2 (failed release marked FAILED: releases/$RELEASE_ID)."
  alert "⚠️ **vertex-web restart failed its health check** (QuantVPS: $h). Atomically rolled back to $ROLLBACK_TARGET; web app is healthy again ($h2)."
  [[ "$rb_sha" =~ ^[0-9a-f]{40}$ ]] && record_deployed_sha "$rb_sha" >/dev/null 2>&1 || true
  check_starts
  exit 5
fi

echo "ROLLBACK FAILED: ${h2:-rollback command failed}"
alert "❌ **vertex-web is down** (QuantVPS): restart failed health check ($h) and atomic rollback to $ROLLBACK_TARGET did not recover it."
check_starts
exit 6
