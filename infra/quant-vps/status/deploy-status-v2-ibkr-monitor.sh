#!/usr/bin/env bash
# Deploy collect.py (2.4.0: status-v2 positions, orders, fills & equity from ibkr-monitor.service)
# on QuantVPS and retire any transitional vertex-ibkr-open-orders-refresh.{service,timer} units.
# Run as root on QuantVPS outside the deploy blackout (market-hours-guard block below).
# Installs collect.py only and retires only the transitional open-orders timer AFTER verifying
# live status-v2 positions, orders, fills, and equity from ibkr-monitor.service. Never touches
# trading units, ibkr-monitor.service, Nautilus, IB Gateway, watchdog, compose, Caddy, or vertex-web.
set -euo pipefail
SRC_DIR="${1:-$(cd "$(dirname "$0")" && pwd)}"
# market-hours-guard:start
# deploy-blackout:start
# QuantVPS deploy blackout (owner decision 2026-12-24): no install, upgrade, deploy or web restart,
# New York time, Monday to Friday: 07:00-10:00 (08:30 data releases), 16:00-19:00 (earnings) and, on
# Fed decision days, 13:00-16:00 (statement and press conference). Starts are inclusive, ends are not.
# Dates: https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm (second meeting day; page
# updated 2026-12-09, read 2026-12-24). Add the next year here before the last covered year ends: in
# a year that is not listed every weekday counts as a Fed decision day.
FED_DECISION_YEARS="2026 2027"
FED_DECISION_DAYS="2026-01-28 2026-03-18 2026-04-29 2026-06-17 2026-07-29 2026-09-16 2026-10-28 2026-12-09
2027-01-27 2027-03-17 2027-04-28 2027-06-09 2027-07-28 2027-09-15 2027-10-27 2027-11-17"
# deploy_allowed "<YYYY-MM-DD, or - if unknown> <day 1-7> <HHMM> <zone>": exit status 0 = allowed; any
# other status = blocked, with the reason in BLACKOUT_REASON. A time that cannot be read is blocked. GNU
# date falls back to UTC without an error when the zone data is missing, so the zone must be EST or EDT.
deploy_allowed() {
  local day dow hm zone extra
  BLACKOUT_REASON="New York time unknown (${1:-empty})"
  read -r day dow hm zone extra <<<"${1:-}" || true
  { [ -z "$extra" ] && [[ "$day" =~ ^(-|[0-9]{4}-[0-9]{2}-[0-9]{2})$ ]] && [[ "$dow" =~ ^[1-7]$ ]] &&
    [[ "$hm" =~ ^([01][0-9]|2[0-3])[0-5][0-9]$ ]] && [[ "$zone" =~ ^E[SD]T$ ]]; } || return 1
  BLACKOUT_REASON=""
  [ "$dow" -le 5 ] || return 0
  case "$hm" in
    0[7-9]??) BLACKOUT_REASON="07:00-10:00 New York time, data releases" ;;
    1[6-8]??) BLACKOUT_REASON="16:00-19:00 New York time, earnings reports" ;;
    1[3-5]??)
      if [[ " $FED_DECISION_YEARS " != *" ${day%%-*} "* ]]; then
        BLACKOUT_REASON="13:00-16:00 New York time, no Fed calendar for this date, counted as a Fed decision day"
      elif [[ "$FED_DECISION_DAYS" == *"$day"* ]]; then
        BLACKOUT_REASON="13:00-16:00 New York time, Fed decision day"
      fi ;;
  esac
  [ -z "$BLACKOUT_REASON" ]
}
# deploy-blackout:end
# This script refuses during the blackout. Market holidays count as trading days. There is no override option.
# VERTEX_DEPLOY_NY_TIME is a test hook ("[YYYY-MM-DD] <day 1-7> <HHMM> <zone>"); a set hook is printed.
[ -z "${VERTEX_DEPLOY_NY_TIME:-}" ] || echo "market hours guard: test hook VERTEX_DEPLOY_NY_TIME replaces the clock"
NY_NOW="${VERTEX_DEPLOY_NY_TIME:-$(TZ=America/New_York date +'%F %u %H%M %Z' 2>/dev/null || true)}"
[[ ! "$NY_NOW" =~ ^[1-7]\  ]] || NY_NOW="- $NY_NOW"
if ! deploy_allowed "$NY_NOW"; then
  echo "deploy blackout (${BLACKOUT_REASON:-guard error}): no QuantVPS deploy now; nothing changed"
  exit 3
fi
# market-hours-guard:end

[ -f "$SRC_DIR/collect.py" ] || { echo "missing required file: $SRC_DIR/collect.py"; exit 2; }

# Preflight: dry-run the candidate collector against live ibkr-monitor.service into a temp directory.
# If ibkr-monitor is unreachable, disconnected, or stale, abort before installing or retiring anything.
STAGE=$(mktemp -d /tmp/vx-status-ibkr-monitor-XXXXXX)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/pub" "$STAGE/priv"
if ! python3 "$SRC_DIR/collect.py" --v2 --out "$STAGE/pub" --v2-out "$STAGE/priv" --verify-ibkr-monitor; then
  echo "preflight dry-run failed (ibkr-monitor positions/orders/fills/equity not fresh); nothing changed"
  exit 4
fi

# Record protected container start times before touching anything (same list as deploy-status-v2-alert.sh).
protected_starts() {
  for c in ibkr-nautilus-exec-node-ib-gateway-1 ibkr-nautilus-exec-node-nautilus-trader-1 \
           ibkr-nautilus-exec-node-watchdog-1 vertex-postgres vertex-web-tailnet; do
    printf '%s=%s\n' "$c" "$(docker inspect --format '{{.State.StartedAt}}' "$c" 2>/dev/null || echo absent)"
  done
}
BEFORE_STARTS=$(protected_starts)

# Back up the previous collector and any installed transitional open-orders units before modifying live state.
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
BAK_DIR="/opt/vertex-status/rollback-${STAMP}-ibkr-monitor"
mkdir -p "$BAK_DIR"
[ -f /opt/vertex-status/collect.py ] && cp -p /opt/vertex-status/collect.py "$BAK_DIR/collect.py.before"
for u in vertex-ibkr-open-orders-refresh.service vertex-ibkr-open-orders-refresh.timer; do
  [ -f "/etc/systemd/system/$u" ] && cp -p "/etc/systemd/system/$u" "$BAK_DIR/$u"
done
echo "backup=$BAK_DIR"

# Install the updated collector and trigger one live run before retiring the transitional timer.
# If either the live run or verification fails, roll back collect.py before exiting.
install -m 700 "$SRC_DIR/collect.py" /opt/vertex-status/collect.py
if ! systemctl start vertex-status-collect.service \
  || ! python3 /opt/vertex-status/collect.py --check-v2-dir /opt/vertex-status/private-v2 --check-public-dir /opt/vertex-status/public; then
  echo "live collector verification failed; restoring previous collect.py and leaving transitional timer untouched"
  if [ -f "$BAK_DIR/collect.py.before" ]; then
    install -m 700 "$BAK_DIR/collect.py.before" /opt/vertex-status/collect.py
    systemctl start vertex-status-collect.service || true
  fi
  exit 5
fi

# Retire the transitional open-orders refresh timer and service (idempotent if already absent).
systemctl disable --now vertex-ibkr-open-orders-refresh.timer 2>/dev/null || true
rm -f /etc/systemd/system/vertex-ibkr-open-orders-refresh.service \
      /etc/systemd/system/vertex-ibkr-open-orders-refresh.timer
systemctl daemon-reload
systemctl reset-failed vertex-ibkr-open-orders-refresh.service 2>/dev/null || true

if [ -e /etc/systemd/system/vertex-ibkr-open-orders-refresh.service ] \
  || [ -e /etc/systemd/system/vertex-ibkr-open-orders-refresh.timer ] \
  || [ "$(systemctl is-active vertex-ibkr-open-orders-refresh.timer 2>/dev/null || true)" = "active" ] \
  || [ "$(systemctl is-enabled vertex-ibkr-open-orders-refresh.timer 2>/dev/null || true)" = "enabled" ]; then
  echo "transitional timer retirement check failed"
  exit 5
fi
echo "retired_timer=ok"

AFTER_STARTS=$(protected_starts)
[ "$BEFORE_STARTS" = "$AFTER_STARTS" ] || { echo "PROTECTED CONTAINER START TIME CHANGED"; exit 6; }
echo "protected_containers=unchanged"
