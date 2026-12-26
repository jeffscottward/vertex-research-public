# Margin alert

![Before and after](designs/margin-alert/before-after.svg)

The margin alert tells the owner when the IBKR account uses much of its margin, or when the margin numbers in the portfolio monitor stopped updating (card `vertex-margin-use-alert`). It is read-only for the account: it never places, changes or cancels an order, and no order gate, size, cap or kill switch reads its limits.

## What it checks

Margin use is the maintenance margin as a percent of equity with loan value, the same number as on the Portfolio page. At 100% IBKR can liquidate positions.

|Condition|Alert|Clear|
|---|---|---|
|Margin use, warning|50% or more|below 45%|
|Margin use, critical|80% or more|below 75%|
|Margin data stale|no account value from IBKR for 20 minutes in the regular session|a new value from every account that needs one|

The limits are constants in `packages/api/src/margin-alert.ts`. They were chosen for this alert and are not an owner risk setting. IBKR sends changed account values about every 3 minutes, so 20 minutes means about six missed updates.

Stale data has these causes, and the message names the one it found:

- The IBKR reader gave no answer, or no usable answer, for 20 minutes.
- The gateway is not connected, or is logged in to the wrong kind of account, for 20 minutes.
- IBKR sent no margin values.
- The last account value is 20 minutes old or older, although the connection is live.

The last cause was not visible before. `dataAsOf` of a live snapshot is always the snapshot time, so stopped margin values looked current. `vertex-portfolio` 1.2.0 sends `summaryAsOf`, the time of the last account value.

Rules that prevent wrong messages:

- A shorter gap waits, so a restart of the reader or the gateway sends nothing. The start of a reader failure is kept in the monitor state table (monitor `margin-reader`).
- IBKR applies margin to each account. With more than one account the alert uses the account with the highest margin use (`highestMarginUse`, reader 1.2.0), not the total on the page. When an account that needs margin values sent none, a known high use of another account still alerts, but a low one counts as unknown and clears nothing. An account without a position for which IBKR sends no values at all (reader 1.3.0) needs none.
- Stale or missing data means that margin use is **unknown**, never zero. It does not clear an active margin use alert.
- The stale check runs from 09:50 New York until the NYSE close (13:00 on an early close, never on a holiday). IBKR disconnects every night, and that is normal.
- IBKR sends only changed values, so without positions they can stay the same all day. A margin requirement of 0 is right while no account has a position, so its age counts from the later of the last account value and the last time without positions (`noPositionsAsOf`, reader 1.3.0). A first position thus starts the normal 20 minutes ([plan](designs/margin-alert/flat-accounts-plan.md)).
- A reader before 1.2.0 sends no margin time. Margin use is still checked, and `dataState` is `not-reported`.

## Message flow

`vertex-margin-alert.timer` runs every 5 minutes, 09:00 to 16:55 New York on weekdays. The tick (`scripts/margin-alert/tick.ts`) calls `marginAlert.check` with an agent write key. The server reads the snapshot with GET, compares it with the stored state (`price_freshness_state`, monitor `margin-use`) and sends one ntfy message for each newly crossed limit, and one when everything is clear. When ntfy is not configured or fails, the tick posts the message to the chat route and records it with `marginAlert.recordChat`. An undelivered message is sent again on the next tick.

Messages contain percentages, times and the account mode. They contain no money amounts and no account code. Browser sessions and read keys cannot call these procedures.

The Portfolio page and the dashboard account card use the same assessment: the Maintenance Margin stat shows `(warning)`, `(critical)` or `Stale: <cause>`. Both read `ibkr-monitor`, which does not send the margin time yet, so they show the level but not the stale text.

## Deploy

No part of this restarts a trading unit. Order:

1. Deploy the web release. The API before this change has a strict schema and rejects the new `summaryAsOf`, `highestMarginUse` and `noPositionsAsOf` fields.
2. Dry run: `VERTEX_ORIGIN=... VERTEX_AGENT_API_KEY=... bun run vertex:margin-alert:tick --dry-run`. It writes nothing and sends nothing.
3. Install the timer from the rig: `infra/quant-vps/margin-alert/install.sh`. For the chat fallback, first create `/etc/vertex-margin-alert/alert.env` (mode 0600) with `VERTEX_ALERT_POST_URL` and `VERTEX_ALERT_CHANNEL`.
4. Deploy `vertex-portfolio` 1.3.0 ([README](../../infra/quant-vps/portfolio/README.md#deploy)). Until then the last stale cause and the per-account margin use are missing. Do not run 1.2.0 with a second account that has no positions: it causes a false stale alert.

Rollback: `systemctl disable --now vertex-margin-alert.timer`. This also stops the storage of IBKR fills for the fill cost report ([order-costs.md](../order-costs.md)); fills of a missed day are lost. Roll the reader back before the web release.
