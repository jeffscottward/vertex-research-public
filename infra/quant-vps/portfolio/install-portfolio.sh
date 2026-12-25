#!/usr/bin/env bash
# Installs the read-only IBKR portfolio monitor (systemd unit vertex-portfolio, 127.0.0.1:8792, IB client id 78)
# and adds /vertex-portfolio/v1/* to the tailnet Caddy site. Run as root on QuantVPS through the rig-side
# deployer, which substitutes __TS__ and the base64 payloads. Touches only /opt/vertex-portfolio, the
# vertex-portfolio unit, /opt/vertex-status/Caddyfile.tailnet and a graceful reload of vertex-status-tailnet.
# Never touches ib-gateway, nautilus-trader, watchdog, postgres, redis or compose.
# Rollback: systemctl disable --now vertex-portfolio; restore $R/Caddyfile.tailnet.before in place and reload.
set -euo pipefail
TS=__TS__
# The rig's tailnet IPv4 and IPv6 are host config on QuantVPS (VERTEX_RIG_IPS in /etc/vertex/hosts.env,
# not in git; public repository 2026-11-05). Missing or malformed: stop before any change.
RIG_IPS=$(sed -n 's/^VERTEX_RIG_IPS=//p' /etc/vertex/hosts.env 2>/dev/null | tail -1 || true)
[[ "$RIG_IPS" =~ ^[0-9a-f.:]*[0-9][0-9a-f.:]*( [0-9a-f.:]*[0-9][0-9a-f.:]*)*$ ]] || { echo "VERTEX_RIG_IPS missing or malformed in /etc/vertex/hosts.env; nothing changed"; exit 3; }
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
H=/opt/vertex-portfolio
R=$H/rollback-$TS
IBAPI_URL=https://files.pythonhosted.org/packages/cc/78/8f1322aa1be1fe7d747d06d445ede80141e873525120bde809ccae5484fa/ibapi-9.81.1.post1.tar.gz
IBAPI_SHA=49f6678bf4cced996920f32ad4b48e6897749ac30ba14a661082285f4ec09cd6
PROTECTED="ibkr-nautilus-exec-node-ib-gateway-1 ibkr-nautilus-exec-node-nautilus-trader-1 ibkr-nautilus-exec-node-watchdog-1 ibkr-nautilus-exec-node-postgres-1 ibkr-nautilus-exec-node-redis-1"
starts() { for c in $PROTECTED; do echo "$c $(docker inspect -f '{{.State.StartedAt}} {{.RestartCount}} {{.State.Status}}' "$c")"; done; }
compose_hash() { sha256sum /opt/vertex-exec-node/docker-compose.yml /opt/vertex-exec-node/deploy/Caddyfile | awk '{print $1}' | tr '\n' ' '; }

# 0) preconditions
STATE=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["BackendState"])')
[ "$STATE" = "Running" ] || { echo "tailscale not running; nothing changed"; exit 3; }
TS_IP4=$(tailscale ip -4 | head -1); TS_IP6=$(tailscale ip -6 | head -1)
TS_HOST=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
docker inspect vertex-status-tailnet >/dev/null
if ss -ltnH | awk '{print $4}' | grep -q ':8792$' && ! systemctl is-active -q vertex-portfolio; then echo "port 8792 taken; nothing changed"; exit 3; fi
mkdir -p "$H" "$R"; chmod 755 "$H"; chmod 700 "$R"
starts > "$R/protected-starts.before"; BEFORE_HASH=$(compose_hash)
cp -p /opt/vertex-status/Caddyfile.tailnet "$R/Caddyfile.tailnet.before"
[ -f /etc/systemd/system/vertex-portfolio.service ] && cp -p /etc/systemd/system/vertex-portfolio.service "$R/" || true
for f in vertex_portfolio.py test_vertex_portfolio.py resolve-gateway.sh; do [ -f "$H/$f" ] && cp -p "$H/$f" "$R/$f" || true; done
echo "backup=$R"

STAGE=$(mktemp -d $H/.stage-XXXXXX)
trap 'rm -rf "$STAGE"' EXIT
echo __SERVICE_PY__ | base64 -d > "$STAGE/vertex_portfolio.py"
echo __TEST_PY__ | base64 -d > "$STAGE/test_vertex_portfolio.py"
echo __UNIT__ | base64 -d > "$STAGE/vertex-portfolio.service"
echo __RESOLVER__ | base64 -d > "$STAGE/resolve-gateway.sh"
echo __TAILCADDY__ | base64 -d | sed -e "s/__TS_HOST__/$TS_HOST/g" -e "s/__TS_IP__/$TS_IP4 $TS_IP6/g" -e "s/__RIG_IP__/$RIG_IPS/g" > "$STAGE/Caddyfile.tailnet"

# 1) isolated venv with the ibapi release the stack's watchdog uses (9.81.1.post1, pure Python, no pip)
if [ ! -x "$H/venv/bin/python" ]; then python3 -m venv --without-pip "$H/venv"; fi
SITE=$("$H/venv/bin/python" -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')
if [ ! -f "$SITE/ibapi/client.py" ]; then
  python3 - "$IBAPI_URL" "$IBAPI_SHA" "$SITE" <<'PY'
import hashlib, io, sys, tarfile, urllib.request
url, sha, site = sys.argv[1:4]
data = urllib.request.urlopen(url, timeout=60).read()
assert hashlib.sha256(data).hexdigest() == sha, "ibapi sdist sha256 mismatch"
with tarfile.open(fileobj=io.BytesIO(data)) as t:
    members = [m for m in t.getmembers() if m.isfile() and m.name.startswith("ibapi-9.81.1.post1/src/ibapi/") and ".." not in m.name]
    for m in members:
        m.name = m.name.split("/", 2)[2]
    t.extractall(site, members=members)
print("ibapi installed files=%d" % len(members))
PY
fi
LOCAL_IBAPI=$("$H/venv/bin/python" -c 'import ibapi,os,hashlib; d=os.path.dirname(ibapi.__file__); h=hashlib.sha256(); [h.update(open(os.path.join(d,f),"rb").read()) for f in sorted(os.listdir(d)) if f.endswith(".py")]; print(h.hexdigest())')
STACK_IBAPI=$(docker exec ibkr-nautilus-exec-node-watchdog-1 python3 -c 'import ibapi,os,hashlib; d=os.path.dirname(ibapi.__file__); h=hashlib.sha256(); [h.update(open(os.path.join(d,f),"rb").read()) for f in sorted(os.listdir(d)) if f.endswith(".py")]; print(h.hexdigest())')
echo "python=$("$H/venv/bin/python" -V 2>&1) ibapi_sha=$LOCAL_IBAPI stack_ibapi_sha=$STACK_IBAPI match=$([ "$LOCAL_IBAPI" = "$STACK_IBAPI" ] && echo yes || echo no)"

# 2) tests (incl. the static no-order scan) with the venv interpreter, and config validation
(cd "$STAGE" && "$H/venv/bin/python" -W ignore test_vertex_portfolio.py 2>&1 | tail -3)
"$H/venv/bin/python" -c 'import ibapi.client as c; assert all(hasattr(c.EClient, m) for m in ("reqPositions","reqAccountSummary","reqAccountUpdates","reqPnL","reqPnLSingle","reqAllOpenOrders","reqCompletedOrders","reqExecutions"))'
if ! docker run --rm --network none -e VERTEX_STATUS_TOKEN=x -v "$STAGE/Caddyfile.tailnet:/etc/caddy/Caddyfile:ro" caddy:2-alpine \
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then echo "TAILNET CONFIG INVALID - nothing installed"; exit 4; fi
echo "tailnet config valid; diff vs deployed:"
diff "$R/Caddyfile.tailnet.before" "$STAGE/Caddyfile.tailnet" || true

# 3) install and start the service
install -m 644 "$STAGE/vertex_portfolio.py" "$H/vertex_portfolio.py"
install -m 644 "$STAGE/test_vertex_portfolio.py" "$H/test_vertex_portfolio.py"
install -m 755 "$STAGE/resolve-gateway.sh" "$H/resolve-gateway.sh"
install -m 644 "$STAGE/vertex-portfolio.service" /etc/systemd/system/vertex-portfolio.service
systemctl daemon-reload
systemctl enable vertex-portfolio.service >/dev/null 2>&1
systemctl restart vertex-portfolio.service
for i in $(seq 1 20); do ss -ltnH | awk '{print $4}' | grep -q '^127.0.0.1:8792$' && break; sleep 1; done
echo "listeners on 8792: $(ss -ltnH | awk '{print $4}' | grep ':8792$' | tr '\n' ' ')"
HDR=$(mktemp $H/.hdr-XXXXXX); chmod 600 "$HDR"
printf 'Authorization: Bearer %s\n' "$(sed -n 's/^VERTEX_STATUS_TOKEN=//p' /opt/vertex-status/token.env)" > "$HDR"
C="cu""rl"
echo "local snapshot keys: $($C -s --max-time 5 -H @"$HDR" http://127.0.0.1:8792/vertex-portfolio/v1/snapshot | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["state"], d["accountMode"], len(d["positions"]), len(d["orders"]))' || echo failed)"
echo "local health: $($C -s --max-time 5 -H @"$HDR" http://127.0.0.1:8792/vertex-portfolio/v1/health)"
echo "local no token: $($C -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8792/vertex-portfolio/v1/health)"

# 4) tailnet Caddy: write in place (keeps the bind-mounted inode) and reload through the admin socket.
# A container restart is only the fallback when the graceful reload fails; it is reported.
cat "$STAGE/Caddyfile.tailnet" > /opt/vertex-status/Caddyfile.tailnet
if docker exec vertex-status-tailnet caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//tmp/caddy-admin.sock >/dev/null 2>&1; then
  echo "tailnet caddy: graceful reload"
else
  docker restart vertex-status-tailnet >/dev/null; echo "TAILNET CADDY: GRACEFUL RELOAD FAILED; restarted container at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi
sleep 5
CODE=000
for i in $(seq 1 20); do
  CODE=$($C -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$TS_HOST:8443:$TS_IP4" -H @"$HDR" "https://$TS_HOST:8443/vertex-portfolio/v1/health" || true)
  [ "$CODE" != "000" ] && break; sleep 3
done
CODE6=$($C -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$TS_HOST:8443:[$TS_IP6]" -H @"$HDR" "https://$TS_HOST:8443/vertex-portfolio/v1/health" || true)
rm -f "$HDR"
echo "vps-self (non-allowed source, valid token) portfolio: v4=$CODE v6=$CODE6 (expect 403)"
docker exec vertex-status-tailnet caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//tmp/caddy-admin.sock >/dev/null 2>&1 \
  && echo "graceful reload via admin socket: ok" || echo "graceful reload via admin socket: FAILED"
ss -ltnH | awk '{print $4}' | grep -E ':(8443|8792)$' | tr '\n' ' '; echo
starts > "$R/protected-starts.after"
diff -q "$R/protected-starts.before" "$R/protected-starts.after" >/dev/null && echo "protected containers: start times unchanged" || { echo "PROTECTED START TIMES CHANGED"; diff "$R/protected-starts.before" "$R/protected-starts.after"; }
[ "$BEFORE_HASH" = "$(compose_hash)" ] && echo "compose + main Caddyfile: unchanged" || echo "COMPOSE OR MAIN CADDYFILE CHANGED"
cat "$R/protected-starts.after"
systemctl is-active vertex-portfolio
systemctl is-active vertex-history || true
echo "rollback=$R"
