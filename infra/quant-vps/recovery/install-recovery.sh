#!/usr/bin/env bash
# Installs the IBKR recovery service (systemd unit vertex-ibkr-recovery, 127.0.0.1:8793) and adds
# /vertex-ibkr-recovery/v1/* (rig and VPS-self only) to the tailnet Caddy site. Run as root on QuantVPS through
# the rig-side deployer, which substitutes __TS__ and the base64 payloads (__SERVICE_PY__, __TEST_PY__,
# __UNIT__, __TAILCADDY__, __SIGNER_PY__, __SIGNER_COMMON_PY__, __SIGNER_TEST_PY__). Touches only /opt/vertex-ibkr-recovery, the vertex-ibkr-recovery unit,
# /opt/vertex-status/Caddyfile.tailnet and a graceful reload of vertex-status-tailnet.
# Never touches ib-gateway, nautilus-trader, watchdog, postgres, redis or compose.
# Never runs the 2FA script: the only POST it sends is dryRun:true. Never arms or disarms the Nautilus node: it only
# reads GET /nautilus/status (docker exec ... python -m nautilus.arm_cli status --json, read-only).
# It installs the arm signer but never runs it (no init-key, arm or disarm); it only runs the signer tests.
# The recovery token (/opt/vertex-ibkr-recovery/token.env) is created once and never printed.
# Rollback: copy $R/vertex_ibkr_recovery.py (the previous service, if any) and the previous signer files to $H
# and restart the unit; or
# systemctl disable --now vertex-ibkr-recovery; restore $R/Caddyfile.tailnet.before in place and reload.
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
H=/opt/vertex-ibkr-recovery
R=$H/rollback-$TS
PORT=8793
UNIT=vertex-ibkr-recovery
SCRIPT=/opt/vertex-exec-node/scripts/request-ibkr-2fa-until-ready.sh
PROTECTED="ibkr-nautilus-exec-node-ib-gateway-1 ibkr-nautilus-exec-node-nautilus-trader-1 ibkr-nautilus-exec-node-watchdog-1 ibkr-nautilus-exec-node-postgres-1 ibkr-nautilus-exec-node-redis-1"
starts() { for c in $PROTECTED; do echo "$c $(docker inspect -f '{{.State.StartedAt}} {{.RestartCount}} {{.State.Status}}' "$c")"; done; }
compose_hash() { sha256sum /opt/vertex-exec-node/docker-compose.yml /opt/vertex-exec-node/deploy/Caddyfile | awk '{print $1}' | tr '\n' ' '; }

# 0) preconditions
STATE=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["BackendState"])')
[ "$STATE" = "Running" ] || { echo "tailscale not running; nothing changed"; exit 3; }
TS_IP4=$(tailscale ip -4 | head -1); TS_IP6=$(tailscale ip -6 | head -1)
TS_HOST=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
docker inspect vertex-status-tailnet >/dev/null
[ -x /usr/bin/docker ] || { echo "/usr/bin/docker missing; nothing changed"; exit 3; }
[ -x /usr/bin/openssl ] || { echo "/usr/bin/openssl missing (the arm signer needs it); nothing changed"; exit 3; }
[ -x "$SCRIPT" ] || { echo "recovery script missing or not executable; nothing changed"; exit 3; }
[ -f /opt/vertex-status/token.env ] || { echo "/opt/vertex-status/token.env missing; nothing changed"; exit 3; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' || { echo "python3 >= 3.10 required; nothing changed"; exit 3; }
if ss -ltnH | awk '{print $4}' | grep -q ":$PORT\$" && ! systemctl is-active -q "$UNIT"; then echo "port $PORT taken; nothing changed"; exit 3; fi
mkdir -p "$H" "$R"; chmod 755 "$H"; chmod 700 "$R"
starts > "$R/protected-starts.before"; BEFORE_HASH=$(compose_hash)
cp -p /opt/vertex-status/Caddyfile.tailnet "$R/Caddyfile.tailnet.before"
if [ -f "/etc/systemd/system/$UNIT.service" ]; then cp -p "/etc/systemd/system/$UNIT.service" "$R/"; fi
for f in vertex_ibkr_recovery.py test_vertex_ibkr_recovery.py vertex_arm_signer.py arm_record_common.py test_vertex_arm_signer.py; do if [ -f "$H/$f" ]; then cp -p "$H/$f" "$R/"; fi; done
echo "backup=$R"

STAGE=$(mktemp -d $H/.stage-XXXXXX)
trap 'rm -rf "$STAGE"' EXIT
echo __SERVICE_PY__ | base64 -d > "$STAGE/vertex_ibkr_recovery.py"
echo __TEST_PY__ | base64 -d > "$STAGE/test_vertex_ibkr_recovery.py"
echo __UNIT__ | base64 -d > "$STAGE/$UNIT.service"
echo __SIGNER_PY__ | base64 -d > "$STAGE/vertex_arm_signer.py"
echo __SIGNER_COMMON_PY__ | base64 -d > "$STAGE/arm_record_common.py"
echo __SIGNER_TEST_PY__ | base64 -d > "$STAGE/test_vertex_arm_signer.py"
echo __TAILCADDY__ | base64 -d | sed -e "s/__TS_HOST__/$TS_HOST/g" -e "s/__TS_IP__/$TS_IP4 $TS_IP6/g" -e "s/__RIG_IP__/$RIG_IPS/g" > "$STAGE/Caddyfile.tailnet"

# 1) tests (incl. the static spawn/docker-verb scan) with the VPS python3, then config validation
echo "python=$(python3 -V 2>&1)"
if ! (cd "$STAGE" && python3 -I -W ignore test_vertex_ibkr_recovery.py) > "$STAGE/tests.out" 2>&1; then
  tail -20 "$STAGE/tests.out"; echo "TESTS FAILED - nothing installed"; exit 4
fi
tail -3 "$STAGE/tests.out"
# Signer tests as root with the host python3 and openssl; arm_record_common.py sits next to the signer.
echo "openssl=$(/usr/bin/openssl version 2>&1)"
if ! (cd "$STAGE" && python3 -B -I -W ignore test_vertex_arm_signer.py) > "$STAGE/signer-tests.out" 2>&1; then
  tail -20 "$STAGE/signer-tests.out"; echo "SIGNER TESTS FAILED - nothing installed"; exit 4
fi
tail -3 "$STAGE/signer-tests.out"
# IBKR_2FA_* keys in /opt/vertex-exec-node/.env(.example) that would block a start (names only, never values).
echo "script env-file overrides: $(cd "$STAGE" && python3 -I -c 'import sys; sys.path.insert(0, "."); import vertex_ibkr_recovery as m; print(",".join(m.env_file_override_keys()) or "none")')"
# The script sources both files with bash (set -Eeuo pipefail, then set -a); a value with an unquoted space
# breaks that and the script exits before doing anything. Same shell options here: without -e a bad line that is
# not the last line goes unnoticed. Report only ok/FAILED (no values); this does not stop the install.
if (cd /opt/vertex-exec-node && bash -c 'set -Eeuo pipefail; set -a; if [ -f .env.example ]; then source .env.example; fi; if [ -f .env ]; then source .env; fi' >/dev/null 2>&1); then
  echo "script env-file bash-source: ok"
else
  echo "script env-file bash-source: FAILED"
fi
if ! docker run --rm --network none -e VERTEX_STATUS_TOKEN=x -v "$STAGE/Caddyfile.tailnet:/etc/caddy/Caddyfile:ro" caddy:2-alpine \
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then echo "TAILNET CONFIG INVALID - nothing installed"; exit 4; fi
echo "tailnet config valid; diff vs deployed:"
diff "$R/Caddyfile.tailnet.before" "$STAGE/Caddyfile.tailnet" || true
# The staged file replaces the deployed one. Refuse when the deployed file differs from the staged file in
# anything except the recovery block (another session may have added routes that the template lacks).
if ! python3 - "$R/Caddyfile.tailnet.before" "$STAGE/Caddyfile.tailnet" <<'PY'
import sys
deployed = open(sys.argv[1]).read().splitlines()
staged = open(sys.argv[2]).read().splitlines()

def without_block(lines):
    """Drops the recovery comment lines, the @recovery_caller matcher and its handle block."""
    out, i = [], 0
    while i < len(lines):
        text = lines[i].strip()
        if text.startswith("# IBKR recovery service"):
            while i < len(lines) and lines[i].strip().startswith("#"):
                i += 1
            for opener in ("@recovery_caller", "handle @recovery_caller"):
                if i < len(lines) and lines[i].strip().startswith(opener):
                    depth = 0
                    while i < len(lines):
                        depth += lines[i].count("{") - lines[i].count("}")
                        i += 1
                        if depth == 0:
                            break
            continue
        out.append(lines[i])
        i += 1
    return out


sys.exit(0 if without_block(deployed) == without_block(staged) else 1)
PY
then
  echo "DEPLOYED CADDYFILE DRIFTED (differs outside the recovery block) - nothing installed"; exit 4
fi
echo "tailnet config drift check: only the recovery block differs"

# 2) own bearer token, created only if absent (0600, never printed)
if [ ! -f "$H/token.env" ]; then
  (umask 077; printf 'VERTEX_RECOVERY_TOKEN=%s\n' "$(python3 -c 'import secrets;print(secrets.token_urlsafe(48))')" > "$H/.token.env.new")
  chmod 600 "$H/.token.env.new"; mv "$H/.token.env.new" "$H/token.env"
  echo "recovery token: created ($H/token.env, 0600)"
else
  chmod 600 "$H/token.env"; echo "recovery token: kept ($H/token.env)"
fi

# 3) install and start the service
install -m 644 "$STAGE/vertex_ibkr_recovery.py" "$H/vertex_ibkr_recovery.py"
install -m 644 "$STAGE/test_vertex_ibkr_recovery.py" "$H/test_vertex_ibkr_recovery.py"
install -m 644 "$STAGE/arm_record_common.py" "$H/arm_record_common.py"
install -m 644 "$STAGE/vertex_arm_signer.py" "$H/vertex_arm_signer.py"
install -m 644 "$STAGE/test_vertex_arm_signer.py" "$H/test_vertex_arm_signer.py"
install -m 644 "$STAGE/$UNIT.service" "/etc/systemd/system/$UNIT.service"
systemctl daemon-reload
systemctl enable "$UNIT.service" >/dev/null 2>&1
systemctl restart "$UNIT.service"
for _ in $(seq 1 20); do ss -ltnH | awk '{print $4}' | grep -q "^127.0.0.1:$PORT\$" && break; sleep 1; done
echo "listeners on $PORT: $(ss -ltnH | awk '{print $4}' | grep ":$PORT\$" | tr '\n' ' ')"
HDR=$(mktemp $H/.hdr-XXXXXX); BAD=$(mktemp $H/.hdr-XXXXXX); SHDR=$(mktemp $H/.hdr-XXXXXX)
OUT=$(mktemp $H/.out-XXXXXX); BODY=$(mktemp $H/.body-XXXXXX)
chmod 600 "$HDR" "$BAD" "$SHDR" "$OUT" "$BODY"
trap 'rm -rf "$STAGE" "$HDR" "$BAD" "$SHDR" "$OUT" "$BODY"' EXIT
printf 'Authorization: Bearer %s\n' "$(sed -n 's/^VERTEX_RECOVERY_TOKEN=//p' "$H/token.env")" > "$HDR"
printf 'Authorization: Bearer %s\n' "$(python3 -c 'import secrets;print(secrets.token_urlsafe(48))')" > "$BAD"
printf 'Authorization: Bearer %s\n' "$(sed -n 's/^VERTEX_STATUS_TOKEN=//p' /opt/vertex-status/token.env)" > "$SHDR"
C="cu""rl"
L=http://127.0.0.1:$PORT/vertex-ibkr-recovery/v1
field() { python3 -c 'import json,sys
try:
    d = json.load(open(sys.argv[1]))
    print(d.get(sys.argv[2]) if sys.argv[2] in d else d.get("outcome") or d.get("error"))
except Exception:
    print("unreadable")' "$OUT" "${1:-}"; }
CODE=$($C -s -o "$OUT" -w '%{http_code}' --max-time 15 -H @"$HDR" "$L/health" || true)
echo "local health: $CODE loginState=$(field loginState) (expect 200)"
echo "local no token: $($C -s -o /dev/null -w '%{http_code}' --max-time 5 "$L/health") (expect 401)"
echo "local wrong token: $($C -s -o /dev/null -w '%{http_code}' --max-time 5 -H @"$BAD" "$L/health") (expect 401)"
echo "local status-token: $($C -s -o /dev/null -w '%{http_code}' --max-time 5 -H @"$SHDR" "$L/health") (expect 401)"
RID="install-check-$(printf '%s' "$TS" | tr -cd 'A-Za-z0-9-' | cut -c1-40)"
python3 -c 'import json,sys; print(json.dumps({"requestId": sys.argv[1], "actorId": "installer", "statement": "I request IBKR recovery only; this does not authorize trading.", "dryRun": True}))' "$RID" > "$BODY"
grep -q '"dryRun": true' "$BODY" || { echo "dry-run body check failed; no request sent"; exit 5; }
CODE=$($C -s -o "$OUT" -w '%{http_code}' --max-time 20 -X POST -H @"$HDR" -H 'Content-Type: application/json' --data-binary @"$BODY" "$L/request" || true)
echo "local dry-run request: $CODE $(field) (expect 200 dry-run, 409 not_needed or 429 cooldown)"
CODE=$($C -s -o "$OUT" -w '%{http_code}' --max-time 15 -H @"$HDR" "$L/nautilus/status" || true)
echo "local node arm status (read-only): $CODE armError=$(field armError) (expect 200; armError None when the arm CLI is installed)"

# 4) tailnet Caddy: write in place (keeps the bind-mounted inode) and reload through the admin socket.
# A container restart is only the fallback when the graceful reload fails; it is reported.
cat "$STAGE/Caddyfile.tailnet" > /opt/vertex-status/Caddyfile.tailnet
if docker exec vertex-status-tailnet caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//tmp/caddy-admin.sock >/dev/null 2>&1; then
  echo "tailnet caddy: graceful reload"
else
  docker restart vertex-status-tailnet >/dev/null; echo "TAILNET CADDY: GRACEFUL RELOAD FAILED; restarted container at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi
sleep 5
T=https://$TS_HOST:8443
CODE=000
for _ in $(seq 1 20); do
  CODE=$($C -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$TS_HOST:8443:$TS_IP4" -H @"$HDR" "$T/vertex-ibkr-recovery/v1/health" || true)
  [ "$CODE" != "000" ] && break; sleep 3
done
CODE6=$($C -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$TS_HOST:8443:[$TS_IP6]" -H @"$HDR" "$T/vertex-ibkr-recovery/v1/health" || true)
echo "vps-self recovery health with token: v4=$CODE v6=$CODE6 (expect 200)"
CODE=$($C -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$TS_HOST:8443:$TS_IP4" "$T/vertex-ibkr-recovery/v1/health" || true)
echo "vps-self recovery health without token: v4=$CODE (expect 401)"
CODE=$($C -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$TS_HOST:8443:$TS_IP4" -H @"$SHDR" "$T/vertex-portfolio/v1/health" || true)
echo "vps-self (non-allowed source, valid token) portfolio: v4=$CODE (expect 403)"
rm -f "$HDR" "$BAD" "$SHDR" "$OUT" "$BODY"
if docker exec vertex-status-tailnet caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//tmp/caddy-admin.sock >/dev/null 2>&1; then
  echo "graceful reload via admin socket: ok"
else
  echo "graceful reload via admin socket: FAILED"
fi
ss -ltnH | awk '{print $4}' | grep -E ":(8443|$PORT)\$" | tr '\n' ' '; echo
starts > "$R/protected-starts.after"
if diff -q "$R/protected-starts.before" "$R/protected-starts.after" >/dev/null; then echo "protected containers: start times unchanged"
else echo "PROTECTED START TIMES CHANGED"; diff "$R/protected-starts.before" "$R/protected-starts.after" || true; fi
if [ "$BEFORE_HASH" = "$(compose_hash)" ]; then echo "compose + main Caddyfile: unchanged"; else echo "COMPOSE OR MAIN CADDYFILE CHANGED"; fi
cat "$R/protected-starts.after"
systemctl is-active "$UNIT"
systemctl is-active vertex-portfolio || true
systemctl is-active vertex-history || true
echo "rollback=$R"
