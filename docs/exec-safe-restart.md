# Safe restart of a Vertex exec engine

Owner decision (2026-11-29, owner Discord message (private), card exec-restart-inflight-guard): restarts that load the latest code are wanted, as long as they do not interfere with submitting orders. `scripts/vertex-exec-restart.ts` is the only restart route for the Vertex exec engines. Run it on the rig; it reaches QuantVPS through the `quantvps` SSH alias, like [`infra/quant-vps/web/restart-when-idle.sh`](../infra/quant-vps/web/README.md) does for `vertex-web`.

```sh
bun run vertex:exec:safe-restart -- --engine nautilus --check   # report only, never restarts
bun run vertex:exec:safe-restart -- --engine nautilus           # wait up to 30 min, then restart
bun run vertex:exec:safe-restart -- --engine order-bridge --wait 120 --poll 60
```

The script restarts the engine only when both gates pass, in this order:

1. **Time.** Not from 07:00 to 16:00 New York time on an NYSE trading day. Weekends and NYSE full-day closures ([`infra/quant-vps/web/nyse-calendar.txt`](../infra/quant-vps/web/nyse-calendar.txt)) are allowed all day. An early-close day keeps the whole 07:00-16:00 block. A calendar that cannot be read, or that does not cover the year, counts the day as a trading day. The time is checked again after the order checks, right before the restart.
2. **No order in flight.** Every read-only check below reports nothing working. A probe that fails, times out or prints something unexpected blocks: an unknown state is never "no order".

When a gate blocks, the script prints each reason, waits `--poll` seconds (default 60) and checks again. After `--wait` minutes (default 30; `0` = one check) it stops with exit 3 and the reasons. `--check` runs the checks once and never restarts.

Exit codes: 0 restarted (or `--check` found it clear); 2 usage error; 3 blocked (nothing restarted); 4 the restart command failed.

## Engines and checks

| Engine | Restart command (only this) | Checks |
| --- | --- | --- |
| `nautilus` | `docker compose -p ibkr-nautilus-exec-node up -d --no-build --no-deps --force-recreate nautilus-trader` in `/opt/vertex-exec-node` (`--no-deps`: never touches `ib-gateway`) | engine state (`python -m nautilus.arm_gate arm-read --json`, a pure read of the signed arm record, its 7-day lifetime, the void marks and the kill switch: the node answers; the note prints `node ARMED until <expires_at>` or `node disarmed (<detail>)` and the kill switch, never changes the arm state and never blocks on it. `arm_cli status` writes nothing either; it no longer deletes a record. A node image without `arm-read` falls back to the legacy record read; on a current image that fallback fails, so the check is blocked); engine order ledger (`python -m nautilus.arm_gate reservations --json`: working closes, and `open-risk --json`: working opening orders that are not resolved); broker open orders of IBKR clients 61-62 and the live `IBKR_CLIENT_ID` and `SYNTHETIC_STOP_CLIENT_ID` |
| `order-bridge` | `systemctl restart vertex-order-bridge.service` | open connections to the bridge port 127.0.0.1:3470 (a request may be on its way to IBKR); the Vertex order journal (order refs of the last 7 days in `vertex-postgres` whose last row is an intent without outcome, has an unknown outcome, or was written in the last 120 s, because a just-placed order may not be in the broker snapshot yet); broker open orders of IBKR client 211 |

Broker open orders come from vertex-portfolio (`reqAllOpenOrders`: every client and every session, DAY and GTC, regular hours and outside them). An order blocks when its status is not final (`Filled`, `Cancelled`, `ApiCancelled`; `Inactive` can be a hold and blocks) and its client is one of the engine's clients (or the engine's client ids cannot be read: then every working order blocks). The snapshot must be live, its open-order read at most 90 s older than the snapshot (both QuantVPS clock times), and the snapshot time within 30 s of the rig clock (this also bounds clock skew between the two hosts). Working orders of other clients (TWS and orders without a reported client show as client 0, other bots) are counted in a note and do not block.

The checks only read. Nothing places, changes or cancels an order, arms or disarms the node, releases a ledger entry or changes a risk setting. To clear a block, let the order finish, or cancel it in TWS or the Orders screen yourself (an owner action). A Vertex order intent with an unknown outcome is reconciled by the next preview on the Orders screen.

Known limits: a new order can still start between the last check and the restart (seconds). Orders of market-watch-bot clients (for example the client-196 conditional LEAPS exits) belong to that repository's engines and are not checked here. The restart recreates the container from its current image; building a new Nautilus image is a separate step ([exec node README](../infra/quant-vps/exec-node/README.md)).

## Order schedule of the engines

What each engine can submit, and when (from the code in this repository, 2026-11-29):

| Engine (IBKR client) | What it submits | When |
| --- | --- | --- |
| Nautilus node (61-62) | Orders through the arm gate only while the owner has armed the node; it has no trade-intent source since 2026-11-04 | No time-of-day schedule in the node: whenever IBKR accepts the order (pre-market 04:00-09:30, regular 09:30-16:00, after-hours 16:00-20:00 New York time, for orders with outside-regular-hours set) |
| Synthetic stops (42, inside the Nautilus node) | Stop executions from the staged protection plan | Off by default (`SYNTHETIC_STOPS_ENABLED=false`); when on, `SYNTHETIC_STOP_EXECUTION_HOURS=regular`: 09:30-16:00 only |
| Order bridge (211) | Owner orders and cancels from the Orders screen, after the confirm step | Any time the owner sends one; LMT orders; the TIF is set by the bridge in market-watch-bot |
| Rig timers (`vertex-golive-drafts`, `vertex-autopilot`, research timers) | Nothing: records and research only | n/a |

GTC orders and orders resting at IBKR stay at IBKR through a restart, so they do not need the engine running; they block the guard only because the engine tracks their status (the arm gate ledger and the reconciliation of order intents). IBC also restarts `ib-gateway` cold every Sunday ([exec node README](../infra/quant-vps/exec-node/README.md#weekly-cold-restart)); that restart is not run by this script.
