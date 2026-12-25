# Plan: IBKR error 309 no longer stops the ES and NQ depth stream

![Before and after: the depth stream after IBKR error 309](./before-after.png)

- Card: vertex-history-depth-cap-halt
- Kind: bug fix. No new endpoint, module or data format. `/health` loses one field that no program reads (`depth.halted`).
- Base commit: e0405fad8
- Service: `vertex-history` on QuantVPS (the production server), version 1.8.0. The deployed file equals the base commit.

## Terms

- **Depth:** the order book levels (price and size) of one instrument, from the IBKR call `reqMktDepth`.
- **Depth slot:** one open depth subscription. IBKR allows 3 at the same time. One more request gets error 309.
- **Depth stream:** the permanent depth subscriptions of the service for the ES and NQ futures. The class `DepthStream` runs one pass (`step()`) per second. The subscription of one symbol is a **feed**.
- **One-shot:** a depth subscription that the service opens for one `/depth` request, keeps for 2 seconds and cancels. The service opens one at a time.
- **Flow collector:** the job that stores order book data for the `/flow` page. It reads the depth stream, and it asks for one-shots of SPY and QQQ.
- **Tape stream:** the separate stream of every ES and NQ trade in the same service.

## Goal

An error 309 fails only the request that got it. The depth stream continues, or it subscribes again without a service restart.

Not in this change: error 309 can still occur, and it still costs one SPY or QQQ snapshot. The tape stream has a similar permanent stop for its own error 10190. That error did not occur in the log period, and the stop stays.

## Problem

When any depth request gets error 309, `DepthStream` cancels ES and NQ and sets `halted`. Nothing clears `halted` or the flag `depth_cap_reached`, so the stream stays off until the process restarts. In that time `/depth-history` gets no new snapshots, `/flow` shows the last recorded order book (up to 72 hours old) in place of the live one, and the flow collector records "depth stream halted".

This happened two times between 2026-12-10 and 2026-12-24:

| Error 309 (UTC) | Refused request | Stream off until | Why it came back |
| --- | --- | --- | --- |
| 2026-12-16 18:00:23 | one-shot QQQ | 2026-12-17 23:45:33 | unrelated service restart |
| 2026-12-23 14:38:04 | one-shot SPY | still off on 2026-12-24 23:43 | not yet |

IBKR refused a SPY or QQQ snapshot both times. It did not refuse or end ES or NQ. The service itself cancelled those two.

## What used the depth slots

Source: the service log of the same period, and a search of the other IBKR programs on the server.

1. ES and NQ hold 2 of the 3 slots.
2. SPY and QQQ one-shots use slot 3, one after the other. The flow collector asks for both every minute from 04:00 to 20:00 New York time on trading days (about 18,100 one-shots in the log).
3. No other program on the server calls `reqMktDepth`: not the trading engine, the order bridge, the portfolio monitor or the IBKR monitor. Depth windows in other IBKR sessions of the account were not checked.
4. Before both errors, a one-shot got no data in its 2 seconds, and the service cancelled it:
   - 2026-12-23: QQQ was empty and cancelled at 14:37:09. The next one-shot (SPY, 14:38:04) was refused.
   - 2026-12-16: SPY and QQQ were empty at 17:59. SPY was served at 18:00:20 and cancelled at 18:00:22. QQQ was refused at 18:00:23.

The service had 2 subscriptions open when IBKR refused the third. The probable cause is that IBKR frees the slot of a cancelled one-shot late: at least 55 seconds on 2026-12-23, and at least 1 second on 2026-12-16. IBKR does not report who holds a slot, so this is an inference. The upper limit is unknown. In this period, 6 minutes had an empty SPY or QQQ one-shot while the stream was subscribed, and error 309 followed 2 of them. This count leaves out 2026-12-22 18:37 to 22:25 UTC, when 347 of 458 SPY and QQQ one-shots were empty (a data outage); no error 309 occurred then.

## Change

1. **Error 309 on a one-shot** fails that one-shot, as today (HTTP 502 with `ibkr_code` 309). ES and NQ stay subscribed. The collector asks again in the next minute.
2. **Error 309 on the ES or NQ request itself** uses the backoff that each feed already has for every other lost subscription. The feed waits 30 seconds, then 60, 120, 240 and at most 300 seconds, and subscribes again. The first order book update sets the wait back to 30 seconds. The other feed keeps its slot.

The code for the permanent stop is deleted. No new constant, timer or state is added.

The service opens at most 3 subscriptions: 2 for the stream and 1 for the one-shot. A refused request holds no slot. While the limit stays reached, a refused feed sends one request per 300 seconds after the first waits of 30 to 240 seconds. While a feed is down, the collector also asks for one-shots of that future each minute.

### Visible changes

- After error 309 on a feed, its state is `down` and its `error` holds the IBKR message. At each new request the state is `starting` and the error is empty for about 1 second. Before, the state was `halted`. The web app and the collector know both values. For `down`, the collector asks for a one-shot of that future as a replacement.
- The API contract keeps the value `halted`, because a rollback to 1.8.0 can send it again.
- `/health` has no `depth.halted` field. The log has no `depth_stream_halted` event. A refused feed logs `depth_stream_lost` with code 309.

### Options that were rejected

- **Cancel ES and NQ on every error 309 and subscribe again after a longer and longer wait.** This was the first version of this plan. It costs 2 to 30 minutes of ES and NQ depth per error, although IBKR refused neither. It would let another program use the slots, but the service sees only its own errors, so it cannot know that another program was refused.
- **Pause the one-shots after an empty one.** This could prevent some errors, but it loses more snapshots than it saves: 4 of the 6 empty one-shot minutes caused no error.
- **Restart the service on error 309.** This also cuts the tape stream.

## Risks

| Risk | Answer |
| --- | --- |
| IBKR keeps a slot for a long time | ES and NQ continue. SPY and QQQ snapshots fail with error 309 until the slot is free, and the collector records each failure |
| IBKR refuses ES or NQ for a long time | The feed tries again without end, and the collector stores one-minute snapshots when a slot is free |
| Another program of the account needs depth slots | The off switch `/etc/vertex-history/depth-off` cancels both subscriptions in about 1 second, as today. IBKR can free the slots later. No such program exists now |
| The deploy cuts the tape stream during the restart | Deploy only outside 07:00-16:00 New York time on trading days |

The change does not touch orders, the trading engine, the IB gateway or risk settings.

## Acceptance checks

1. Test: a one-shot that gets error 309 does not end ES or NQ, and the stream sends no new request.
2. Test: a feed that gets error 309 is requested again after 30, 60, 120, 240, 300 and 300 seconds, and it is `live` when a slot is free. The other feed keeps its slot.
3. Test: the service itself never has more than 3 subscriptions open, also when the server frees a cancelled slot 65 seconds late.
4. Test: the off switch still ends both subscriptions, and they come back when it is removed.
5. Deploy check: the file hash on QuantVPS equals the merged commit; `/health` shows version 1.8.1 and `connected` true.
6. Deploy check when the futures market is open: `/health` shows ES and NQ `live`, `lastUpdate` moves, and the snapshot count grows to at most 720.
7. Later, after the next real error 309 in the log: ES and NQ are still `live` without a restart. Checks 5 and 6 cannot prove this, because each restart cleared the old stop.

## Detailed Implementation Plan

### Files

| File | Action |
| --- | --- |
| `infra/quant-vps/history/vertex_history.py` | modify |
| `infra/quant-vps/history/test_vertex_history.py` | modify |
| `docs/vertex-rebuild/flow-pipeline.md`, `docs/vertex-rebuild/quantvps-status-endpoint.md` | modify |
| `docs/vertex-rebuild/designs/vertex-history-depth-cap-halt/` | create (plan, graphic, review reports) |

The older design `vertex-viz-liquidity-heatmap/design.md` describes the permanent stop. It stays as history.

### Phase 1: code and tests

In `vertex_history.py`:

1. `IbGateway`: delete `depth_cap_reached` and the code in `on_error` that sets it. `on_error` already gives error 309 to the holder of its request id, and to no other holder.
2. `DepthStream`: delete `halted` and both checks for error 309 in `step()`. A feed that failed goes through the existing `_drop(..., failed=not feed.updated())`, which doubles the wait of a feed that never got an update. `reason()` returns only "switched off" or `None`.
3. `DepthFeed.state` and `_state_locked`: delete the `halted` result. `HistoryService.health`: delete `depth.halted`.
4. Delete `DEPTH_CAP_CODE`. Set `VERSION` to `1.8.1` and describe the change in the file header.

In `test_vertex_history.py`:

- `test_error_309_on_a_one_shot_leaves_the_stream_subscribed` (checks 1 and 3)
- `test_error_309_on_a_feed_is_retried_with_backoff_until_a_slot_is_free` (checks 2 and 3)
- `test_the_off_switch_gives_both_slots_back_to_ibkr` (check 4)
- `test_depth_stream_lifecycle_and_off_switch` (check 4, renamed; the part about the permanent stop is deleted)
- `test_gateway_error_317_309_and_farm_notices_route_to_depth_feed` (error 309 goes only to its own request)
- The version checks and one state check in the live order book test change with the code.

The three new tests use the real `IbGateway` with a client that allows 3 slots.

Verify: `python3 infra/quant-vps/history/test_vertex_history.py` (216 tests).

### Phase 2: documents

- `flow-pipeline.md`: replace "IBKR error 309 halts both subscriptions until restart", limit the `halted` sentence to versions before 1.8.1, and remove `depth.halted` from the health check.
- `quantvps-status-endpoint.md`: version, test count, the `/depth-history` row, and the name of the deploy script (`deploy-history-from-dir.mjs`).

### Phase 3: pull request

`bun run verify:prepush`, a fresh-context review of the diff, CI, then `scripts/merge-pr`.

### Phase 4: deploy

`install-history.sh` is a template. A script on the rig (the development machine) fills it and runs it as root on QuantVPS.

1. Make a clean checkout of the merged commit. Check that `VERSION` is `1.8.1`.
2. Compare the live `/opt/vertex-status/Caddyfile.tailnet` with the version that the installer would write. Fill the three placeholders (host name, server addresses, rig addresses) before the comparison. Stop if they differ, because the installer replaces this file and reloads the `vertex-status-tailnet` container (it restarts the container if the reload fails).
3. Check the New York time. The installer refuses Monday to Friday 08:30-16:00. The operator must also not deploy from 07:00 to 08:30.
4. Run `VERTEX_INFRA_DIR=<checkout>/infra/quant-vps node ~/.local/state/vertex-vps-status/deploy-history-from-dir.mjs`. It saves the old files in `/opt/vertex-history/rollback-<ts>`, runs the tests on the server and restarts `vertex-history`. The last line must be `[ts=<ts> rc=0]`. If the switch or a live data check fails, the installer restores the old version itself. A later failure needs the manual rollback.
5. Do acceptance checks 5 and 6.

Rollback: `/opt/vertex-history/rollback-history.sh <ts>`. It also restarts the service and restores the old Caddyfile if it differs. It has no time guard.
