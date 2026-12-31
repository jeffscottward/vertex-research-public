# Gateway health alert: detect a lost IBKR connection

![Before: the alert stays green while IBKR is unreachable. After: one alert, then one recovery message.](before-after.svg)

Status: reviewed (see [goldfish_review_report.md](goldfish_review_report.md)) and implemented.
Card: `vertex-gateway-alert-lost-ibkr`. Date: 2026-12-31. Type: bug fix.

## Terms

- **Gateway**: the IB Gateway container on QuantVPS. Vertex programs connect to its API. The gateway holds the only
  connection to the IBKR servers.
- **API handshake**: the first message exchange between a program and the gateway. The gateway answers it locally.
- **QuantVPS**: the server that runs the gateway and the programs below.
- **Watchdog**: a container that tests the gateway socket and the API handshake about once per minute.
- **Health alert**: `nautilus_health_alert.py`, a script that a systemd timer starts once per minute as root on
  QuantVPS. It reads state, writes only its own state file and posts to the `#omp-alerts` Discord channel.
- **Portfolio monitor**: `vertex-portfolio.service`, a read-only program that holds one gateway connection and
  requests positions, account summary, orders and executions from IBKR.
- **Night reset**: a short daily IBKR server reset, seen between 00:10 and 00:50 New York time.
- **Incident**: starts at the first failed check (for a lost connection, at the outage start that the portfolio monitor
  recorded). It has one definite alert at most, and possibly one earlier "cannot verify" alert. It ends at the first good
  check whose recovery message is posted.

## Problem

On 2026-12-30 the gateway lost its IBKR connection at 13:15:38 UTC (08:15 New York time). No account data arrived
until 14:47:11 UTC. The health alert logged `gateway_ok: true` until 14:33, when the owner's recovery restarted the
gateway. The first alert came at 14:37, 81 minutes after the loss, and it named only the restart. A second loss on the
same day (23:19 to 23:45 UTC) gave no alert.

Cause: the health alert uses only the watchdog result. The watchdog passes when the API handshake passes, and the
gateway answers the handshake also when its IBKR connection is broken.

## Goals and non-goals

- Goal: one alert 6 to 7 minutes after a lost IBKR connection, with the owner step, and one recovery message.
- Goal: no message for the night reset and the daily gateway restart.
- Non-goals: automatic recovery; changes to or restarts of the watchdog, the gateway, the portfolio monitor or a trading
  program.

## Evidence that already exists

The portfolio monitor becomes `live` only after IBKR has sent positions, account summary, open orders and executions. It
ends its session on IBKR error 1100 (connection lost) or a closed connection. It records the start of each outage in its
own state file and removes the record when it is live again. The record survives a restart of the monitor. The file holds
no account numbers and no credentials.

Outages from 2026-12-10 to 2026-12-31, from the `ib_live` and `ib_disconnected` lines of `journalctl -u vertex-portfolio`:

| Kind | Count | Length |
| --- | --- | --- |
| IBKR connection lost, handshake passes (December 14, 22, 28, 30 and 30) | 5 | 25, 75, 91, 175 and 619 minutes |
| Restart in the weekly slot, Sunday 17:00 UTC (December 13 and 27) | 2 | 2.5 and 6.5 minutes |
| Short: daily gateway restart (23:45 UTC), night reset, others | 45 | 112 seconds or less (the longest was a night reset) |

The third Sunday (December 20) had only a short outage.

## Fix

The only runtime change is in the health alert script. When the watchdog result is good, the script also reads the state
of the portfolio monitor. The first matching row decides:

| Order | Portfolio monitor | Result |
| --- | --- | --- |
| 1 | The service is not `active`, `activating` or `reloading` | cannot verify |
| 2 | The state file is not readable, or its outage time is not valid | cannot verify |
| 3 | The account type is wrong (`mismatch` record) | cannot verify |
| 4 | Outage recorded, less than 240 s after the later of its start and the last failed handshake | waiting |
| 5 | Outage recorded, 240 s or more after that time | IBKR connection lost |
| 6 | No outage recorded, service `active` | good |
| 7 | No outage recorded, service `activating` or `reloading` | cannot verify |

- **Alert for a lost connection**: 3 checks in a row with this result for the same outage. Other failures do not
  count toward the 3. The alert comes about 6 to 7 minutes after the loss.
- **Other alerts**: a failed handshake and "cannot verify" keep the threshold of 5 failed checks. Waiting
  checks between them do not reset the count, so the text says "since the last good check".
- **Waiting** changes no counter and sends nothing. The later of the two times is used, because the monitor needs time to
  reconnect after a gateway restart: up to 200 s (120 s wait and 80 s session start), and 260 s when the first new session
  fails quickly. The last failed handshake check can be 60 s older than the restart. 240 s plus 3 new failed checks is at least
  360 s after that check, so such a reconnect sends nothing.
- **One incident**: the lost connection uses the incident state of the existing gateway check. If the owner's recovery
  restarts the gateway during an open incident, no second alert is sent.
- **"Cannot verify" must not hide a failure**: an incident that opened as "cannot verify" gets one more message when the
  cause becomes definite (3 lost-connection checks or 5 failed handshakes of that kind). Without this, a stopped portfolio monitor
  would hide a failed gateway.
- **Alert text**: the gateway lost its connection to IBKR, the time since when no account data arrives, the source (the
  portfolio monitor, with the command that shows its log), and the owner step: "Send IBKR 2FA request" on the account
  card of Vertex Mission control, then approve the push on the phone. The "cannot verify" text for the portfolio monitor
  names its log command and has no 2FA step.
- **Weekly restart**: a Sunday restart of 6.5 minutes sends the existing "not reachable" alert when 5 handshake checks
  fail. This is unchanged, but the text now names both restart times.

## Alternatives considered

- Change the watchdog handshake test to detect error 1100: needs a restart of a container of the trading stack. A failed
  watchdog gateway check can also start an automatic gateway restart when that option is enabled.
- Call the HTTP health endpoint of the portfolio monitor: reports the same state from memory, but this unit would need the
  shared status token. The owner has not approved a new use of a credential for this card.
- Read the gateway container log: both losses of 2026-12-30 show the dialog "Existing session detected". The log has only
  dialog events of a third-party program, so the script would have to guess the connection state from them.
- Use only a higher threshold (8 checks) and no waiting result: simpler, but the owner's rule is 3 failed checks, and the
  handshake alert would come 3 minutes later.
- Extend `vertex-margin-alert`: it reports a disconnected monitor after 20 minutes, only in the regular session. A long
  loss in the session can therefore send that message also.

## Risks and mitigations

- The recorded outage proves that the portfolio monitor gets no data. A fault of the monitor alone looks the same, and a
  2FA request then restarts a healthy gateway. All 5 long outages started with error 1100. The alert names the monitor as
  its source and gives the log command, so the owner or an agent can check before the request.
- The monitor ignores a failed write to its state file. A failed write at the start of an outage makes the check report
  good. A failed delete at its end makes the check report a lost connection while the monitor is live. This is accepted:
  the file has one writer, and no such case is known.
- A first new session can also use its full time limits (up to 80 s) before it fails. After a gateway restart of more than
  about 75 s, the health alert can then report a lost connection for a short time, followed by a recovery message. This
  was not seen in December 2026. The daily restart is too short for it.
- When the gateway container is recreated with a new address, the monitor uses the old address until 6 sessions fail. The
  health alert can then report a lost connection for about 2 minutes. This happens only on a planned change of the
  container, not in the daily or weekly restart.
- A loss that IBKR does not report (no error 1100, connection still open) stays undetected.
- [vertex-portfolio-retirement-plan.md](../../vertex-portfolio-retirement-plan.md) plans to remove the monitor. The health
  alert is now in its list of users. Without a new source, the alert would report "cannot verify" once.

## Detailed Implementation Plan

One phase. All files exist.

1. Modify `infra/quant-vps/exec-node/runtime/scripts/nautilus_health_alert.py`.
   - `GatewayResult(kind, detail, since, check)`; kinds `ok`, `waiting`, `api`, `link`, `unverified`.
   - `ibkr_link_check`: the table above. It reads the printed word of `/usr/bin/systemctl is-active vertex-portfolio`
     (limit 5 s; the exit code is not used, because `activating` is not 0) and `/var/lib/vertex-portfolio/account-mode.sqlite`,
     table `account_mode (k, v)`, rows `downSince` (epoch seconds) and `mismatch`, opened with `mode=ro` (limit 2 s).
   - `gateway_result`: watchdog check first; a gateway that the watchdog does not require skips the new check.
   - `gateway_step`: new state fields `failure_kind`, `failure_since`, `kind_failures`, `alert_kind` and `api_failed_at` (UTC, ISO 8601;
     set only by a failed handshake). An old state file without these fields works.
   - The log line has `gateway_ok: null` while waiting. When the monitor is checked, the detail of a good
     result ends with `portfolio_monitor_live`.
2. Modify `infra/quant-vps/exec-node/test_nautilus_health_alert.py`.
   - Replay of 2026-12-30 at 12 check offsets: one alert after 360 to 419 s, one recovery.
   - Night reset (112 s), daily restart, and a 4-minute restart with a 260 s reconnect: no message at 15 check offsets.
   - `main` with the 2026-12-30 state: fails on the old script, which sends no alert.
   - Boundary at 240 s, each row of the table, a stopped monitor followed by a gateway failure, a
     second outage between two checks, an open alert of the old script, a failed post.
   - The tests write the state file with the code of the portfolio monitor, so a change of its records fails the tests.
3. Modify `infra/quant-vps/exec-node/test_exec_node.py`: the expected SHA-256 of the script in `status_text_fix`.
   `frozen-manifest.sha256` does not change.
4. Modify `infra/quant-vps/exec-node/README.md` and the list of users in the retirement plan.

Test commands: `python3 infra/quant-vps/exec-node/test_nautilus_health_alert.py` and
`python3 infra/quant-vps/exec-node/test_exec_node.py`.

Install on QuantVPS, outside the [deploy blackout](../../../../infra/quant-vps/web/README.md#deploy-blackout):

1. Check that `synthetic_stops.enabled` is `false` in `/opt/vertex-exec-node/data/nautilus/health.json`. The installed
   script is older than the synthetic-stop alert of 2026-11-30, so this install also adds that alert. It is silent while
   synthetic stops are disabled. Check also that no gateway alert is open in the state file: an open alert of the old
   script would hide a lost connection until the next good check.
2. Copy `/opt/vertex-exec-node/scripts/nautilus_health_alert.py` to the same name with `.bak-<UTC time>`.
3. Write the merged file to a temporary name in the same folder (root:root, mode 775), compare its SHA-256 with the
   merged commit, run it with `--dry-run`, then rename it over the installed script. The timer
   `vertex-nautilus-health-alert.timer` starts the new version at its next run. No unit is restarted.
4. Live check: `journalctl -u vertex-nautilus-health-alert` shows `gateway_ok: true` and `portfolio_monitor_live`. This
   proves the healthy path only; the replay test covers the loss.

Rollback: rename the backup over the script. If a lost-connection incident is open at that time, the old script sends a
recovery message that is not true.
