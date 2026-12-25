# vertex-portfolio (QuantVPS)

Read-only IBKR portfolio monitor for the Vertex dashboard Monitor view. It holds one IB API connection
(client id **78**) to the ib-gateway container (port 4003) and serves one sanitized JSON snapshot on
`127.0.0.1:8792`. The tailnet Caddy site (`../status/Caddyfile.tailnet`) proxies `/vertex-portfolio/v1/*`
to it, only for the rig with the bearer token.

## IB calls

Only these (a test enforces the list): `connect`, `disconnect`, `isConnected`, `run`, `reqPositions`,
`reqAccountSummary("All", tags)`, `reqAccountUpdates(True, main)`, `reqPnL`, `reqPnLSingle` (per held conId),
`reqAllOpenOrders` (15 s), `reqCompletedOrders(False)` (60 s), `reqExecutions` (30 s).
No order placement, change or cancel. No `reqOpenOrders` (client 0 semantics). The main account is the account
with the most positions, else the first managed account.

On disconnect or a fatal error (326, 502, 504, 1100, 1300) the service clears all account data, sets
`state=disconnected`, and reconnects after 10 s, doubling to 120 s. After 6 failed sessions in a row it exits
(code 75) so systemd runs the gateway resolver again.

Account codes never leave the process: allow-listed fields, and every output string is scrubbed.

## Account mode

The snapshot always has a definite account mode, also while the gateway is down:

- `accountMode` is `live` or `paper`. `modeSource` says where it comes from: `configured` (the trading mode
  of the gateway container, which `resolve-gateway.sh` writes to `/run/vertex-portfolio/mode` at each start) or
  `confirmed` (the managed account list of the current session agrees; without a configured mode it can be
  the list of the last session, see `modeConfirmedAt`). `modeConfirmedAt` is the last time an
  account list confirmed that mode.
- `stateSince` is the start of the current connection state (live since, or not live since).
- `modeError` names the two cases without a mode. `mismatch`: the configured mode and the account list
  disagree. The session ends before any account request and no account data is shown. With a configured
  mode the service waits for the account list first and requests nothing without it. The mismatch is stored
  too, so a restart keeps it until the configuration or the account list changes. `not-configured`: no
  configured mode and no confirmed mode yet. Fix: set `TRADING_MODE` on the ib-gateway container.

The last confirmed mode, its time and the outage start are kept in SQLite in the unit's `StateDirectory`
(`/var/lib/vertex-portfolio/account-mode.sqlite`), so a disconnect or a restart does not lose them. The file
holds mode words and times only, no account codes.

## Margin data time

`summaryAsOf` (1.2.0) is the time of the last account summary value (margin, equity, cash). `dataAsOf` also moves
with P&L callbacks, so it cannot show that the margin values stopped. The margin alert
([docs](../../../docs/vertex-rebuild/margin-alert.md)) uses `summaryAsOf`.

`summary` is the total of all accounts. `highestMarginUse` (1.2.0) holds the maintenance margin and equity of the
account with the highest margin use, without its code. `complete` is false when an account that sent some rows, or
has a position, sent no usable values. An account without rows and without positions has no margin and is skipped.

`noPositionsAsOf` (1.3.0) is the last time when no account had a position: the snapshot time while there is none, then
the time of the first position. It is null when the snapshot is not live or when a position was open during the whole
session. IBKR sends only changed values, so without positions `summaryAsOf` can be hours old although a margin of 0 is
right.

## Endpoints (bearer `VERTEX_STATUS_TOKEN`)

- `GET /vertex-portfolio/v1/snapshot` -> `vertex-portfolio-snapshot-v1`
- `GET /vertex-portfolio/v1/health` -> `vertex-portfolio-health-v1` (`state`, `connected`, `dataAsOf`)
- other paths 404, other methods 405, bad token 401.

## Test

    python3 infra/quant-vps/portfolio/test_vertex_portfolio.py

`fixtures/sample-snapshot.json` is the cross-language contract fixture. After a snapshot change, regenerate it with `json.dumps(populated_state(FakeClock()).snapshot(), indent=2) + "\n"` from the test module.

## Deploy

Order: deploy the Vertex API and web build first, then this service. The API before 1.1.0 support has a
strict upstream schema and rejects the new snapshot fields. The same applies to 1.2.0 (`summaryAsOf`, `highestMarginUse`)
and 1.3.0 (`noPositionsAsOf`).

From the rig: `node ~/.local/state/vertex-vps-status/deploy-portfolio.mjs`
(set `VERTEX_INFRA_DIR` to another `infra/quant-vps` checkout if needed). It runs `install-portfolio.sh` as
root over SSH. The installer checks the protected containers and compose hashes before and after, installs
`/opt/vertex-portfolio`, the unit, writes `Caddyfile.tailnet` in place and reloads `vertex-status-tailnet`
through its admin socket.

## Rollback

The installer prints `rollback=/opt/vertex-portfolio/rollback-<ts>`, a copy of the version that it replaced. Check its
`VERSION`: 1.2.0 sends a false stale margin alert when a second account is empty, so use a folder with 1.1.0 or 1.3.0.
Go back to that version on the VPS, outside 08:30-16:00 New York on weekdays:

    cd <rollback> && install -m 644 vertex_portfolio.py test_vertex_portfolio.py /opt/vertex-portfolio/
    install -m 755 resolve-gateway.sh /opt/vertex-portfolio/
    install -m 644 vertex-portfolio.service /etc/systemd/system/
    systemctl daemon-reload && systemctl restart vertex-portfolio

Remove the service (the margin alert then reports stale data):

    systemctl disable --now vertex-portfolio
    cat <rollback>/Caddyfile.tailnet.before > /opt/vertex-status/Caddyfile.tailnet
    docker exec vertex-status-tailnet caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//tmp/caddy-admin.sock
