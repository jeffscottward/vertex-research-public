#!/usr/bin/env bash
# Installs the SPY 0DTE option quote collector (research only, card vertex-noise-band-0dte-collect).
# Run on the rig from a checkout: infra/quant-vps/odte-quotes/install.sh [quantvps-ssh-host]
#
# QuantVPS (as root over ssh): /opt/vertex-odte-quotes/{odte_quotes.py,test_odte_quotes.py,resolve-gateway.sh}
# and the units vertex-odte-quotes{,-check}.{service,timer} in /etc/systemd/system. It runs the unit tests
# there first, keeps the old files in /opt/vertex-odte-quotes/rollback-<UTC time>/, then enables both
# timers. It never starts the collector, and it touches no other unit, container or the IB gateway.
# The script refuses to run during the QuantVPS deploy blackout (market-hours-guard block below).
# Rig (this user): the user units vertex-odte-quotes-pull.{service,timer} (rsync copy to
# ~/.local/share/vertex/odte-quotes).
set -euo pipefail
HOST="${1:-quantvps}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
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
FILES=(odte_quotes.py test_odte_quotes.py resolve-gateway.sh vertex-odte-quotes.service vertex-odte-quotes.timer
  vertex-odte-quotes-check.service vertex-odte-quotes-check.timer)

STAGE="$(ssh -o BatchMode=yes "${HOST}" 'mktemp -d /tmp/odte-quotes-stage-XXXXXX')"
trap 'ssh -o BatchMode=yes "${HOST}" "rm -rf ${STAGE}" || true' EXIT
for f in "${FILES[@]}"; do scp -q "${HERE}/${f}" "${HOST}:${STAGE}/${f}"; done

# shellcheck disable=SC2087 # expand STAGE and TS here, on purpose
ssh -o BatchMode=yes "${HOST}" bash -s <<EOF
set -euo pipefail
cd "${STAGE}"
[ -x /opt/vertex-history/venv/bin/python ] || { echo "no /opt/vertex-history venv; nothing changed"; exit 3; }
/opt/vertex-history/venv/bin/python -c 'import ibapi' || { echo "ibapi missing in the venv; nothing changed"; exit 3; }
docker inspect ibkr-nautilus-exec-node-ib-gateway-1 >/dev/null || { echo "ib-gateway container missing; nothing changed"; exit 3; }
/opt/vertex-history/venv/bin/python -B -I -W ignore test_odte_quotes.py || { echo "unit tests failed; nothing changed"; exit 3; }
D=/opt/vertex-odte-quotes
R=\$D/rollback-${TS}
mkdir -p "\$D" "\$R"; chmod 755 "\$D"; chmod 700 "\$R"
for f in odte_quotes.py test_odte_quotes.py resolve-gateway.sh; do [ -f "\$D/\$f" ] && cp -p "\$D/\$f" "\$R/" || true; done
for u in vertex-odte-quotes.service vertex-odte-quotes.timer vertex-odte-quotes-check.service vertex-odte-quotes-check.timer; do
  [ -f "/etc/systemd/system/\$u" ] && cp -p "/etc/systemd/system/\$u" "\$R/" || true
done
install -m 0644 odte_quotes.py test_odte_quotes.py "\$D/"
install -m 0755 resolve-gateway.sh "\$D/"
install -m 0644 vertex-odte-quotes.service vertex-odte-quotes.timer vertex-odte-quotes-check.service \
  vertex-odte-quotes-check.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now vertex-odte-quotes.timer vertex-odte-quotes-check.timer
echo "backup=\$R"
systemctl list-timers --no-pager vertex-odte-quotes.timer vertex-odte-quotes-check.timer
EOF

mkdir -p "${HOME}/.config/systemd/user" "${HOME}/.local/share/vertex/odte-quotes"
# The rig copy pulls from the same host this script installed to.
sed "s#^\(ExecStart=.*\) quantvps:#\1 ${HOST}:#" "${HERE}/vertex-odte-quotes-pull.service" \
  > "${HOME}/.config/systemd/user/vertex-odte-quotes-pull.service"
install -m 0644 "${HERE}/vertex-odte-quotes-pull.timer" "${HOME}/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now vertex-odte-quotes-pull.timer
systemctl --user list-timers --no-pager vertex-odte-quotes-pull.timer
