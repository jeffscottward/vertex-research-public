# Margin alert: accounts without positions

![Before: an empty second account causes a false stale alert. After: margin use is 0% and no message is sent.](flat-accounts.svg)

Bug-fix plan for the [margin alert](../../margin-alert.md) (2026-12-24, tracker card `vertex-margin-alert-deploy`). The alert sends a false "margin data is stale" message when the login has an empty second account. The alert is read-only: it reads the IBKR account and sends messages. No order gate, size or limit reads it.

## Terms

- **Reader**: the Python service `vertex-portfolio` on the QuantVPS server. It holds the IBKR connection and serves one JSON snapshot.
- **API**: the Vertex web app. It reads the snapshot every 5 minutes and decides about the alert (`assessMargin`).
- **Maintenance margin**: the equity that IBKR requires for the open positions. Without positions it is 0. **Margin use** is maintenance margin divided by equity with loan value.
- **Account summary**: the IBKR feed with margin and equity per account. IBKR sends the full list once, then only changed values. `summaryAsOf` is the time of the last value.
- **Stale alert**: the message "margin data is stale". The API sends it only from 09:50 New York to the NYSE close. Missing values cause it at the first check. A lost connection, a failed reader or an old value causes it after 20 minutes.

## Cause

Reader 1.2.0 went live on 2026-12-24. The login has two accounts, and no account holds a position. A read-only check on that day showed two things. Account A has cash and sends all margin values; its maintenance margin is 0. Account B sends no account summary row at all. Two rules then give a false stale alert at 09:50 on 2026-12-28, the next trading day:

1. The reader sets `highestMarginUse.complete` to false when any account sent no values. The API then reports missing values. The alert does not clear while account B sends no values.
2. Without positions the values can stay the same all day. The API accepts an old zero only when the login has one account, because the snapshot lists the positions of one account. With two accounts the zero is stale after 20 minutes.

## Fix

1. **Reader, `complete`:** an account that sent no account summary row and holds no position does not make the result incomplete. The snapshot is live only after IBKR sent the end of the first account summary list and of the first position list (reader 1.2.0 already waits for both). A missing row in a live snapshot thus means that IBKR has no values for this account.
2. **Reader, new field `noPositionsAsOf` (version 1.3.0):** the last time when no account held a position. It is the snapshot time while there is no position. After a position opens, it stays at the time of that change. It is null when the snapshot is not live or when there was a position during the whole session. Both IBKR feeds count: `reqPositions` (all accounts) and the account updates of the main account. A quantity that is not a number counts as a position.
3. **API:** the field becomes the optional `status.noPositionsAsOf`. A maintenance margin of 0 is known to be right at that time, so its age counts from the later of `marginAsOf` and `noPositionsAsOf`. This replaces the one-account rule. A new position in an account that sent values thus gets the normal 20 minutes, not an alert at once.

These cases still give the stale alert:

- no connection, or no answer from the reader, for 20 minutes
- no account sent a usable margin and equity pair
- an account with a position sent no values, or an account sent some rows without a usable pair
- values are 20 minutes old, and the margin is above 0 or the last time without positions is unknown or also 20 minutes old

A known high margin use still alerts when another account is incomplete. The 50% and 80% limits do not change.

## Options not chosen

- **Send a count of open positions.** The first position after a quiet period makes hours-old values stale at once, before IBKR sends new ones (about every 3 minutes).
- **Request the account summary again every few minutes.** The gateway can answer from its own memory, so stopped values would look current. This hides the case that `summaryAsOf` was added for.
- **Let the reader move `summaryAsOf` forward while there is no position.** This needs no API change. But the field would then no longer be the time of a value that IBKR sent, and the message and the page would show a wrong data time.
- **Ignore account B by its code.** Account codes must not be in the repository or in the output, and the rule would be wrong when account B gets money.
- **Go back to reader 1.1.0 for good.** It sends no margin time, so stopped values are not visible (the API reports `not-reported` and sends no stale alert). It is the rollback.

## Limits

- When all position feeds and the account summary feed stop and the connection stays up, a new position is not visible, and margin use stays 0%. A lost connection (code 1100) ends the session. The one-account rule had the same limit.
- `summaryAsOf` is one time for all accounts. An update of one account can hide stopped values of another account. This is not new, and today only account A sends values.
- When the first position opens in an account that sent no values at all, the alert does not wait 20 minutes. This is unlikely: an account needs money before it can hold a position, and IBKR then sends values for it.
- That account B is empty is a conclusion from two IBKR feeds: no account summary row and no position.

## Detailed Implementation Plan

|Step|File (all exist, modify)|Change|
|---|---|---|
|1|`packages/api/src/margin-alert.test.ts`, `packages/api/src/portfolio-monitor.test.ts`|Failing tests: values 200 minutes old are fresh when `noPositionsAsOf` is now or 2 minutes ago, and stale when it is 20 minutes ago, null or absent; a margin above 0 ignores the field; the mapping passes the field, omits it when absent, and sets null on a mode mismatch|
|2|`packages/api/src/contracts/portfolio-monitor.ts`, `packages/api/src/server/portfolio-monitor.ts`, `packages/api/src/margin-alert.ts`|Upstream `noPositionsAsOf: epoch.nullable().optional()`, output `status.noPositionsAsOf` next to `marginAsOf`, the age rule, comments on `complete`. Then `bun run openapi:generate`|
|3|`infra/quant-vps/portfolio/test_vertex_portfolio.py`|Failing tests: no rows and no position is complete; no rows with a position, and rows without a pair, are incomplete; `noPositionsAsOf` while flat, after a position opens, after it closes, before the first position list ends, with an unreadable quantity, after a disconnect; exact key set|
|4|`infra/quant-vps/portfolio/vertex_portfolio.py`, `fixtures/sample-snapshot.json`|The two reader changes, `VERSION = "1.3.0"`, fixture as the README describes|
|5|`docs/vertex-rebuild/margin-alert.md`, `docs/vertex-rebuild/quantvps-status-endpoint.md`, `infra/quant-vps/portfolio/README.md`|Rules, field, version, reader rollback commands|
|6|QuantVPS, outside 07:00-16:00 New York on trading days|Merge with `scripts/merge-pr`; full CI on the merged SHA; web release ([README](../../../../infra/quant-vps/web/README.md)); then the reader ([README](../../../../infra/quant-vps/portfolio/README.md#deploy)). Web first: the API before this change rejects unknown fields|

**Verify live.** The snapshot shows version 1.3.0, `complete: true` and a current `noPositionsAsOf`. Then replay two saved live snapshots (1.2.0 and 1.3.0) through `toPortfolioMonitorOutput` and `assessMargin` of the deployed SHA, with `summaryAsOf` moved back 200 minutes and the clock at 2026-12-28 10:30 New York. The age comes from the snapshot, so moving only the clock does not test the new rule. Expected: 1.2.0 `stale`; 1.3.0 `fresh` with 0%; 1.3.0 without `noPositionsAsOf` `stale`.

**Rollback.** The 1.3.0 installer prints a folder with reader 1.2.0, which has this bug. Use the folder with 1.1.0, `/opt/vertex-portfolio/rollback-20261224T234432Z`: copy its service files and unit back, run `systemctl daemon-reload`, and restart `vertex-portfolio`. Roll the reader back before the web release. If the fix is not live on 2026-12-28 at 06:00 New York, do this rollback and finish it before 07:00: reader 1.1.0 gives no false alert. The web restart and the reader restart touch no trading unit.
