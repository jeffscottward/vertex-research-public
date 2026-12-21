#!/usr/bin/env bash
# Installs the SPY 0DTE option quote collector (research only, card vertex-noise-band-0dte-collect).
# Run on the rig from a checkout: infra/quant-vps/odte-quotes/install.sh [quantvps-ssh-host]
#
# QuantVPS (as root over ssh): /opt/vertex-odte-quotes/{odte_quotes.py,test_odte_quotes.py,resolve-gateway.sh}
# and the units vertex-odte-quotes{,-check}.{service,timer} in /etc/systemd/system. It runs the unit tests
# there first, keeps the old files in /opt/vertex-odte-quotes/rollback-<UTC time>/, then enables both
# timers. It never starts the collector, and it touches no other unit, container or the IB gateway.
# Owner rule 2026-11-16: no QuantVPS deploy during market hours (only after 16:00 ET or before 08:30 ET);
# the script refuses to run from 08:30 to 16:00 ET on a weekday.
# Rig (this user): the user units vertex-odte-quotes-pull.{service,timer} (rsync copy to
# ~/.local/share/vertex/odte-quotes).
set -euo pipefail
HOST="${1:-quantvps}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
# market-hours-guard:start
# Owner rule 2026-11-16: no QuantVPS deploy during market hours. This script refuses on Monday to
# Friday from 08:30 to 16:00 New York time, and when the time cannot be read: GNU date falls back to
# UTC without an error when the zone data is missing, so the zone name must be EST or EDT. Market
# holidays count as trading days. There is no override: run it after 16:00 or before 08:30.
# VERTEX_DEPLOY_NY_TIME is a test hook ("<day 1-7> <HHMM> <zone>"); a set hook is printed.
[ -z "${VERTEX_DEPLOY_NY_TIME:-}" ] || echo "market hours guard: test hook VERTEX_DEPLOY_NY_TIME replaces the clock"
read -r NY_DOW NY_HM NY_Z _ <<<"${VERTEX_DEPLOY_NY_TIME:-$(TZ=America/New_York date +'%u %H%M %Z' 2>/dev/null || true)}" || true
if ! { [[ "${NY_DOW:-}" =~ ^[1-7]$ ]] && [[ "${NY_HM:-}" =~ ^([01][0-9]|2[0-3])[0-5][0-9]$ ]] && [[ "${NY_Z:-}" =~ ^E[SD]T$ ]] &&
  { [ "$NY_DOW" -gt 5 ] || [ $((10#$NY_HM)) -lt 830 ] || [ $((10#$NY_HM)) -ge 1600 ]; }; }; then
  echo "market hours (08:30-16:00 New York time on a weekday) or unknown time: no QuantVPS deploy now; nothing changed"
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
