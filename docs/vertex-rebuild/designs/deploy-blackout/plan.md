# QuantVPS deploy blackout: plan

![Blocked hours before and after](blackout.svg)

QuantVPS is the server that runs the Vertex web app (`vertex-web`) and the order engines (`nautilus` and
`order-bridge`). The rig is the workstation that deploys to it. The operator reference is
[Deploy blackout](../../../../infra/quant-vps/web/README.md#deploy-blackout).

## Cause

The installer guards block weekdays 08:30-16:00 New York time. The web guard blocks the same hours on NYSE
trading days, until 13:00 on early-close days. The engine guard blocks 07:00-16:00. The owner decided on
2026-12-24 (owner Discord message (private)) that no installer, upgrade or restart runs around the 08:30
data releases, the Fed statement and press conference, or the earnings hours. Any other time is allowed.
The old guards leave 07:00-08:30 and 16:00-19:00 open, and block 10:00-16:00 without need.

## Rules

New York time. Start minutes are blocked, end minutes are allowed. Weekends are open.

|Target|Blocked|Full-day NYSE closure|
|---|---|---|
|Web restart and deploy|07:00-10:00, 16:00-19:00; on Fed decision days also 13:00-16:00|Open|
|Installers and upgrades|The same|Blocked in the same hours|
|Release pruning|The same, plus its own 09:15-16:05 block|Blocked in the same hours|
|Engine safe restart|07:00-19:00|Open|
|`exec_node.py switch`|07:00-19:00|Blocked in the same hours|

- Early-close days keep all windows.
- An unknown time is blocked. A year without Fed dates counts every weekday as a Fed decision day. A NYSE
  calendar that cannot be read counts a weekday as a trading day.
- A Fed decision day is the second day of a scheduled meeting on the
  [Federal Reserve calendar](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm). The list
  covers 2026 and 2027 (16 dates).
- Rollbacks always run.

## Change

1. Create `infra/quant-vps/lib/deploy-blackout.sh`. Its function `deploy_allowed` holds the windows and the
   Fed dates. It returns success only when the time is proved allowed, so a broken copy refuses.
2. The block between the `market-hours-guard:start` and `:end` comments contains that function unchanged,
   the clock check and `exit 3`. `lib/market-hours-guard.sh` and these scripts carry identical copies:
   `history`, `recovery`, `portfolio`, `odte-quotes`, `status/deploy-status-v2-alert.sh`,
   `status/deploy-status-v2-ibkr-monitor.sh`, `status/install-tailnet.sh` and `status/install-remote.sh`.
   The last two had no guard.
3. `web/restart-when-idle.sh` and `web/prune-releases.sh` source the function.
4. `web/backfill-migrations-ledger.sh` and `lib/install-node-collector.sh` already source the guard. The
   flow, OpenBB, margin-alert, research-screen, sector-rotation and valuation-scan installers use the
   second one. The collector-worker installer, `web/install-web-unit.sh` and
   `web/recreate-tailnet-proxies.sh` had no guard and now source it. The proxy script has `--repair` for a
   proxy that is down.
5. `scripts/exec-restart/market-window.ts` ends the engine block at 19:00. `exec_node.py switch` had no time
   check and now refuses in the same hours.
6. `AGENTS.md`, `ARCHITECTURE.md`, the READMEs and the deploy documents state the new windows.

`web/stage-release.sh` stays without a guard: it copies files and restarts nothing.

## Risks

- The web guard now allows a restart from 10:00 to 16:00 on normal days. The owner allowed this. The idle
  check, migration check, health check and rollback stay.
- The Fed can move a meeting or hold an unscheduled one. The list does not know this until someone edits
  it. Someone must add the 2028 dates before 2028.
- Installers that run alone on the server check the time once. One that starts at 06:59 can end after 07:00.
- The test hook `VERTEX_DEPLOY_NY_TIME` replaces the clock, as before. It prints a line when it is set.

## Test

- `pnpm exec vitest run infra scripts/exec-restart`
- `python3 -m unittest` for `infra/quant-vps/status` and `infra/quant-vps/exec-node`

`infra/quant-vps/market-hours-guard.test.ts` covers the boundary minutes, a Fed day, a normal day, an
early-close day, a weekend, an unknown time and a missing Fed year. It also fails on a QuantVPS script
without a guard. It replaces `history/install-history-market-hours.test.ts`, which tested the same block.

## Rollback

A revert brings back the old windows, which break the owner decision, so prefer a fix. After a revert,
follow the new windows by hand. The scripts run from a checkout or are rendered from it for each run.
