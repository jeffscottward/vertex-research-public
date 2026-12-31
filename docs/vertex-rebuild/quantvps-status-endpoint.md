# QuantVPS read-only status endpoints

These endpoints let Vertex show the trading-stack state and a read-only session snapshot, with no write or trade path.

## Endpoints

| Endpoint | Audience | Document |
| --- | --- | --- |
| `https://quant-vps-host.example-tailnet.ts.net:8443/vertex-status/v1` | tailnet only, the rig and the VPS's own tailnet addresses, bearer token (checked by `vertex-status`) | `vertex-deploy-status-v1` only, also for `?schema=v2` and the v2 Accept header. The public `https://vertex.xyz/vertex-status/v1` route is retired (2026-11-05, owner decision "No use of vertex.XYZ at all"). |
| `https://quant-vps-host.example-tailnet.ts.net:8443/vertex-status/v2` | tailnet only, the rig and the VPS's own tailnet addresses (`@status_v2_caller`), bearer token | `vertex-deploy-status-v2`: v1 fields plus session, positions, orders, fills, equity, risk, logs |
| `https://quant-vps-host.example-tailnet.ts.net:8443/vertex-history/v1/bars` | tailnet only, **rig only**, bearer token (checked by Caddy and again by the service) | `vertex-history-bars-v1`: IBKR historical bars (read-only service, IB client id 77; closing option quotes: client id 79) |
| `https://quant-vps-host.example-tailnet.ts.net:8443/vertex-ibkr-recovery/v1/*` | tailnet only, rig and the VPS's own tailnet addresses, **own** bearer token `VERTEX_RECOVERY_TOKEN` (checked by the service) | `vertex-ibkr-recovery-status-v1` / `-request-v1`: gateway login state and one human 2FA request (see below) |

The status, history and portfolio endpoints use the same token. The rig copy is `private/basic-app/.dev.vars` `VERTEX_DEPLOY_STATUS_TOKEN`. The recovery endpoint has its own token, because the shared token also opens the v1 route.

The tailnet URL is not secret. It is reachable only by tailnet members that use MagicDNS (the rig does), and not by Cloudflare-hosted runtimes.

## Timeline

| When | Event |
| --- | --- |
| 2026-09-30T00:20Z | v1 deployed. |
| 2026-10-03T11:30Z | Collector v2 deployed. v2 was briefly public through `?schema=v2` from 11:30:33Z to 11:35:39Z. |
| 2026-10-03T11:35:39Z | v2 public serving disabled. The user's condition for account data is token **plus** IP allow-list. |
| 2026-10-03T11:42Z | VPS joined the tailnet; the user approved the device. |
| 2026-10-03T11:49:55Z | v2 served on the tailnet interface, to the rig only. |
| 2026-11-05T17:41Z | Public vertex.xyz retired. v1 moved to the tailnet listener; `vertex-status` published on 127.0.0.1:8790; the web app's `VERTEX_DEPLOY_STATUS_URL` points to the tailnet URL. |
| 2026-11-16T01:10Z | Live QuantVPS `Caddyfile.tailnet` allowed `/vertex-status/v2` from the VPS's own tailnet IPs with bearer token (`vertex-deploy-status-v2-403-from-vps`). |
| 2026-11-24 | Committed `@status_v2_caller` into `infra/quant-vps/status/Caddyfile.tailnet` (fixing template overwrite regression on 2026-11-20), added `status_v2_alert.py` + `vertex-status-v2-alert.{service,timer}` (2-min probe alerting `#omp-alerts`), and added `deploy-status-v2-alert.sh`. |
| 2026-11-27 | Extended `status_v2_alert.py` (`vertex-status-v2-alert.service`) with a third independent `stale_*` state machine alerting `#omp-alerts` after 3 consecutive ticks when `generatedAt` or any monitored broker block (`orders`, `fills`, `positions`, `equity`) is stale, unavailable, or missing (card `vertex-status-v2-stale-block-alert`). |

## Tracked sources (`infra/quant-vps/status/`)

| File | Purpose |
| --- | --- |
| `collect.py` (2.4.0) | Collector, stdlib Python. Reads live `positions`, `orders`, `fills`, and `equity` via one read-only `GET /api/snapshot` to `ibkr-monitor.service` (IBKR client id 195). Tests: `python3 infra/quant-vps/status/test_collect.py`. |
| `vertex-status-collect.service.tailnet` | Deployed unit: `VERTEX_STATUS_V2=1`, `VERTEX_STATUS_V2_DIR=/opt/vertex-status/private-v2`. |
| `vertex-status-collect.service` | v1-only unit (`VERTEX_STATUS_V2=0`). |
| `vertex-status-collect.timer` | Runs the collector every 30 s. |
| `Caddyfile.status` | Public status container config (v1 only, deployed). |
| `Caddyfile.status.v2` | Public v2 routing. **Not deployed; do not use.** |
| `Caddyfile.tailnet` | Tailnet-only site template (deployed). |
| `install-tailnet.sh` | Phase 2 installer (used). |
| `deploy-status-v2-alert.sh` | Market-hours-guarded deployer for `Caddyfile.tailnet` (graceful reload) and `vertex-status-v2-alert.{service,timer}`. |
| `status_v2_alert.py` | Read-only stdlib Python probe alerting `#omp-alerts` on `/vertex-status/v2` 403/failures (3 consecutive ticks), stale/unavailable broker blocks (`orders`, `fills`, `positions`, `equity`) or frozen `generatedAt` (3 consecutive ticks), or auth bypass (immediate). Tests: `test_status_v2_alert.py`. |
| `vertex-status-v2-alert.{service,timer}` | Hardened `DynamicUser=yes` unit (`LoadCredential` for token) running every 2 minutes. |
| `deploy-status-v2-ibkr-monitor.sh` | Market-hours-guarded deployer for `collect.py` (2.4.0) that dry-runs and verifies live `positions`/`orders`/`fills`/`equity` from `ibkr-monitor.service` before retiring `vertex-ibkr-open-orders-refresh.{service,timer}` (no container restarts). Tests: `test_deploy_status_v2_ibkr_monitor.py`. |
| `install-remote.sh` | Public-v2 installer. Refuses to run unless `VERTEX_STATUS_ENABLE_V2=1`. **Do not use.** |
| `Caddyfile.route.snippet` | Retirement note for the former public main-Caddy route. |
| `SCHEMA.md` | v2 contract. |

Rig-side deployers live in `~/.local/state/vertex-vps-status/`: `deploy-tailnet.mjs`, `deploy-v2.mjs`, and `vps.mjs` (read-only shell). The SSH password is read in-process from `vertex-quant/.env` and never printed.

## What runs on QuantVPS

| Item | Location | Notes |
| --- | --- | --- |
| Collector | `/opt/vertex-status/collect.py` + `vertex-status-collect.{service,timer}` (30 s, oneshot, `Nice=10`, `TimeoutStartSec=25`) | Writes the public `public/status.json` (v1). Writes v2 **only** to `/opt/vertex-status/private-v2/status-v2.json` (0700); it refuses the public dir and deletes any v2 file found there. Reads `positions`, `orders`, `fills`, and `equity` from local `ibkr-monitor.service` (`GET /api/snapshot`, IBKR client id 195, redirects refused, 4 MiB cap, 5 s timeout). Never starts or stops containers, never calls portfolio-ui, never opens an IBKR client, never touches kill-switch files. |
| v1 status server | container `vertex-status` (caddy:2-alpine; network `ibkr-nautilus-exec-node_prototype`; published on `127.0.0.1:8790` only; read-only; caps dropped except NET_BIND_SERVICE; 64 MB) | Mounts only `/opt/vertex-status/public`. Bearer token required, otherwise 401. |
| Public route | none (retired 2026-11-05) | No public site is served (the exec-node compose file defines no `caddy` service since 2026-11-29). v1 is served by `vertex-status-tailnet` (`@status_v1_caller`). |
| Tailnet status server | container `vertex-status-tailnet` (caddy:2-alpine; `--network host`; read-only; caps dropped except NET_BIND_SERVICE; 64 MB; restart unless-stopped) | Binds **only** 100.64.0.10:8443 and [fd7a:115c:a1e0::10]:8443. TLS certificate for `quant-vps-host.example-tailnet.ts.net` comes from tailscaled through the mounted socket. `@status_v2_caller` allows the rig (`100.64.0.20`, `fd7a:115c:a1e0::20`) and VPS self (`100.64.0.10`, `fd7a:115c:a1e0::10`) with a valid bearer token on `/vertex-status/v2` (200); rig without/wrong token 401; VPS without/wrong token 403; other sources 403; `/vertex-history/v1/*` and `/vertex-portfolio/v1/*` stay rig-only. Mounts `private-v2` read-only. |
| v2 alert probe | `/opt/vertex-status/status_v2_alert.py` + `vertex-status-v2-alert.{service,timer}` (2 min, `DynamicUser=yes`, `LoadCredential=status-token:/opt/vertex-status/token.env`, `TimeoutStartSec=60`) | Probes `/vertex-status/v2` with valid token (expect 200 + `vertex-deploy-status-v2` schema) plus no-token and wrong-token guards (expect 401/403), and checks `generatedAt` plus the four `ibkr-monitor` broker blocks (`orders`, `fills`, `positions`, `equity`) for `available: true`, `stale: false`, and wall-clock age `<= 360 s`. Alerts `#omp-alerts` via `http://127.0.0.1:47821/post` after 3 availability failures or 3 stale/unavailable broker-block ticks (once per incident + recovery each), or immediately on any unauthorized 2xx bypass. State persists in `/var/lib/vertex-status-v2-alert/state.txt`. |
| Tailscale | `tailscale 1.102.4` from the official apt repo (key `2596A99EAAB33821893C0A79458CA832957F5868`), node `quant-vps-host` | Prefs: `--accept-dns=false --accept-routes=false --ssh=false --netfilter-mode=off`; no exit node. Main routes, DNS and iptables are unchanged against `/opt/vertex-status/net-baseline-20261003T1140Z/`. tailscaled adds ip rules 5210–5270, and table 52 holds only tailnet routes. |
| Token | `/opt/vertex-status/token.env` (0600) | Used by both status containers and `vertex-status-v2-alert.service` (via `LoadCredential`). |
| Web app | `vertex-web.service` (persistent Node.js HTTP server + `pg.Pool` running `/opt/vertex-web/current/infra/quant-vps/web/run-server.mjs` on 127.0.0.1:3450; tailnet proxy container `vertex-web-tailnet` on :3451) | Deploy and restart only through `infra/quant-vps/web/stage-release.sh` + `infra/quant-vps/web/restart-when-idle.sh` (atomic symlink cutover, idle wait, health check, rollback; see [infra/quant-vps/web/README.md](../../infra/quant-vps/web/README.md)). |

Collector inputs (all read-only):

- `docker inspect` and `docker logs --tail`.
- Local `ibkr-monitor.service` (`GET /api/snapshot`, IBKR client id 195; loopback `127.0.0.1:3461` with fallback to `VERTEX_TAILNET_IPV4:3461` from `/etc/vertex/hosts.env`): live `positions`, `orders` (`ordersAsOf`), `fills` (`executions`), and `equity` (`summary` + `pnl`), all stamped from `ibkr-monitor` timestamps (`ordersAsOf` / `status.dataAsOf`).
- Files under `/opt/vertex-exec-node/data` (formerly `/opt/vertex-quant/data`): `health.json`, and the tails of `watchdog.log` and `prototype-runner.log`. (`collect.py` 2.4.0+ never reads `/opt/vertex-exec-node/data/nautilus/reports/`: `ibkr-account-snapshot-*.json`, `ibkr-open-orders.json`, and `ibkr-fills.json` are all replaced by `ibkr-monitor.service`, and the transitional `vertex-ibkr-open-orders-refresh.{service,timer}` bridge is retired.)
- Redis `HGETALL` of the heartbeat hash.
- Postgres inside `BEGIN READ ONLY` with a 4 s statement timeout, cached 300 s in `/opt/vertex-status/state/`.
- Allow-listed non-secret nautilus-trader env keys.

## Schema v2 (summary; contract in `infra/quant-vps/status/SCHEMA.md`)

v2 keeps all v1 fields with identical values. Every block has `available`, `source` and `as_of` (report files add `age_seconds` and `stale`), or `{available:false, reason}`.

| Block | Contents |
| --- | --- |
| `session` | `state` (starting, running, paused, degraded, halted, stopping, stopped, error, missing, unreadable, unrecognised) plus `raw_state`, strategies, symbols, `account_masked` (`****NNNN` or `null`), start/stop/heartbeat times |
| `positions`, `equity` | live positions, account summary, and P&L from `ibkr-monitor.service` (`GET /api/snapshot`, IBKR client id 195; fails closed when bridge != live, mode mismatch, or `dataAsOf` is null; stays fresh 24/7 including off-hours) |
| `orders` | live open orders from `ibkr-monitor.service` (`GET /api/snapshot`, IBKR client id 195; fails closed when bridge != live, mode mismatch, or `ordersAsOf` is null) |
| `fills` | last 50 executions from the same `ibkr-monitor.service` `/api/snapshot` call (newest first; fails closed when bridge != live, mode mismatch, or `dataAsOf` is null) |
| `risk` | kill switch (engaged, clear or unknown) with indicators; risk limits; last risk check; watchdog summary |
| `logs` | at most 50 scrubbed WARNING/ERROR entries |

Size stays under 60 KiB (the app reads at most 64 KiB); the hard cap is 256 KiB. A final secret-pattern and token guard withholds the v2 blocks if anything suspicious remains.

The app's current parser is strict v1. To adopt v2 it needs a separate tailnet URL setting and a v2 parser. Its `https:` requirement is already satisfied.

State on 2026-10-03:

- `session.state = stopped`: nautilus-trader container is in state `created` since 2026-09-25.
- IB Gateway API is not logged in.
- Kill switch `clear`.
- Report files are stale.

## Receipts (2026-10-03)

### Backups

| Directory | Contents |
| --- | --- |
| `/opt/vertex-status/rollback-20260930T002044Z/` | original v1 deploy |
| `/opt/vertex-status/rollback-20261003T113025Z/` | before collector v2: main Caddyfile, v1 collect.py, status Caddyfile, both units |
| `/opt/vertex-status/rollback-20261003T114820Z/` | before the tailnet site: collect.py 2.0.1, V2=0 unit, main Caddyfile, table 52 after login |
| `/opt/vertex-status/net-baseline-20261003T1140Z/` | network state before Tailscale |

### Tailnet verification from the rig, 11:51:07Z

| Request | Result |
| --- | --- |
| valid token | 200 v2 (9,656 bytes); token not in body; leak scan clean |
| no token | 401 |
| wrong token | 401 |
| other path | 404 |

**Non-allowed source:** from the VPS itself (its own tailnet IP) with a valid token, 403 over IPv4 and IPv6. The public IP:8443 has no listener.

**Public endpoint:** default, `?schema=v2` and Accept header all return 200 v1 with no v2 blocks; no token returns 401.

**No restarts:** ib-gateway, nautilus-trader, watchdog, portfolio-ui, postgres, redis and main caddy were not restarted, stopped or recreated. The compose file and main Caddyfile are untouched (hash `294d672e…` throughout), and main Caddy was not reloaded. The public `vertex-status` was restarted only at 11:30:33Z and 11:35:39Z (deploy, then disable).

## Read-only IBKR history service (2026-10-04)

Sources: `infra/quant-vps/history/` (`vertex_history.py` 1.14.1, `test_vertex_history.py` 282 tests incl. a static scan that fails on any order, account or position API name and an AST allow-list of IB client calls, `vertex-history.service`, `resolve-gateway.sh`, `install-history.sh`, `python-history.test.ts`, which runs the test file in pre-push and the full CI lane). Rig deployer: `VERTEX_INFRA_DIR=<clean checkout of the merged commit>/infra/quant-vps node ~/.local/state/vertex-vps-status/deploy-history-from-dir.mjs` (the older `deploy-history.mjs` there reads a retired checkout with service version 1.0.0; do not use it).

| Item | Value |
| --- | --- |
| Unit | `vertex-history.service` (systemd, `DynamicUser`, `ProtectSystem=strict`, no capabilities, `IPAddressAllow=127.0.0.0/8 172.16.0.0/12`, 256 MB, `Restart=on-failure`) |
| Runtime | `/opt/vertex-history/venv`, a link to `venv-<tree12>` (`python3 -m venv --without-pip`, Python 3.10.12) with `ibapi` 10.30.1 (API 187) from the PyPI wheel `nautilus_ibapi-10.30.1-py3-none-any.whl` (sha256 `2aa0df65…`; only `ibapi/` is extracted). Its tree hash `bb1de64d…` (SHA-256 over the sorted top-level `ibapi/*.py` bytes) equals the Nautilus trader container's client. The service refuses to start below API 163. The first 1.6.0 install moves the 9.81.1 venv to `venv-legacy-9.81.1`. Rollback: `/opt/vertex-history/rollback-history.sh <ts>` restores the code, unit, resolver, Caddy file and venv link saved in `rollback-<ts>/`. Design: `docs/vertex-rebuild/designs/history-ibapi-10-30/design.md` |
| Listener | `127.0.0.1:8791` only; Caddy route `/vertex-history/v1/*` in `Caddyfile.tailnet` |
| IB session | client id 77 to the ib-gateway bridge IP, port 4003 (resolved at start by `resolve-gateway.sh` via `docker inspect`). Calls: connect, disconnect, reqContractDetails, reqHistoricalData, cancelHistoricalData, reqHistoricalTicks, reqMktDepth, cancelMktDepth, reqNewsProviders, reqHistoricalNews (all read-only). Service 1.4.0 adds reqSecDefOptParams, reqMktData (one-shot snapshot only) and cancelMktData for `/option-chain`, also read-only and unused while the switch is off. Service 1.5.0 adds reqTickByTickData and cancelTickByTickData for `/tape`: the only streaming subscriptions of the service (for ES and for NQ the quote stream `BidAsk` with price changes only, then the trade stream `AllLast`), also read-only. Service 1.10.0 opens a second session, client id 79, with the first `/option-chain?dataType=frozen` request; only that session sends `reqMarketDataType` (2, frozen) |
| Requests | `GET /vertex-history/v1/bars?symbol=&secType=STK\|FUT\|CONTFUT\|CASH\|IND&exchange=&currency=&barSize=&duration=&whatToShow=TRADES\|MIDPOINT\|BID_ASK\|ADJUSTED_LAST&useRTH=1&contractMonth=&endDateTime=`; `GET /vertex-history/v1/health` |
| `endDateTime` (bars, optional, service 1.2.0+) | `YYYYMMDD-HH:MM:SS` in UTC (IBKR's form), passed to `reqHistoricalData` as the end of the range; `duration` counts back from it. Absent = now (IBKR's empty end), and the request, its cache key and its echo are unchanged. Present: exactly that form (ASCII digits, a real calendar date and time), not before `19900101-00:00:00`, strictly before the service clock, otherwise 400 `bad_request`; refused with 400 for `secType=CONTFUT` (IBKR rejects an end date there; use `FUT` with `contractMonth`). Echoed as `request.endDateTime`; part of the cache key. Not accepted by `/ticks` or `/depth` |
| `whatToShow=BID_ASK` (bars, service 1.2.0+) | `secType=STK` only (400 for FUT, CONTFUT and CASH; CASH stays MIDPOINT). IBKR semantics: open = time-average bid, high = max ask, low = min bid, close = time-average ask, volume n/a (`v: null`). Same bounds, pacing and cache as TRADES |
| `whatToShow=ADJUSTED_LAST` (bars, service 1.3.0+) | `secType=STK`, `barSize=1 day`, no `endDateTime` (IBKR refuses an end date for it); split- and dividend-adjusted daily bars. Replaces Yahoo's adjusted close (card vertex-yahoo-terms-decision) |
| `secType=IND` (bars, service 1.3.0+) | indices, `exchange` required (for example `VIX` on `CBOE`), `whatToShow=TRADES` only; refused for ticks and depth. Needs the account's index data line; IBKR answers an entitlement error otherwise |
| `GET /vertex-history/v1/news` (service 1.3.0+) | `symbol` (STK only), `count` 1 to 50 (default 20): newest headlines from every API news provider the account has (`reqNewsProviders`, cached 24 h; `reqHistoricalNews`), metadata prefix `{...}` stripped, account numbers masked. One request at a time, ≥ 3 s apart, cached 300 s, stale copy up to 1 h when IBKR is unavailable. Schema `vertex-history-news-v1` (camelCase like ticks/depth). `t`/`time` read IBKR's zone-less news time as UTC (IBKR: "UTC assumed"); to be confirmed against one live headline after deploy. Code 10276 (news feed not allowed) = `entitlement` |
| `GET /vertex-history/v1/depth-history` (service 1.7.0+) | `symbol` (`ES` or `NQ`), `since` (epoch seconds): continuous CME L2 depth snapshots recorded every 5 s in a 720-entry ring (`DepthStream`, `reqMktDepth` 10 rows per side, `isSmartDepth=false`; uses 2 of IBKR's 3 simultaneous L2 slots). Zero extra IBKR requests per poll; `/v1/depth` reuses the live stream snapshot for ES/NQ when ready. Kill switch `/etc/vertex-history/depth-off` cancels both subscriptions within ~1 s without restart; IBKR error 309 (no free slot) fails only the request that got it: a refused one-shot leaves both subscriptions alone, and a refused feed is `down` and subscribes again after 30 s, doubled up to 300 s (1.8.1; before, any 309 halted both until restart). Schema `vertex-history-depth-history-v1`; `/health` reports `depth` (`off`, `feeds.ES`, `feeds.NQ`). Design: `docs/vertex-rebuild/designs/vertex-viz-liquidity-heatmap/design.md`; error 309: `docs/vertex-rebuild/designs/vertex-history-depth-cap-halt/plan.md` |
| `GET /vertex-history/v1/dom` (service 1.8.0+) | `symbol` (`ES` or `NQ`), `rows` (`1`–`10`, default `10`), `windowSeconds` (`300`, `900`, `1800`, `3600`, default `900`), optional `since` (epoch seconds): uncached live CME L2 book + live unsettled signed traded volume per price from `DepthStream` and `TapeStream` (`vertex-history-dom-v1`). Since 1.12.0 `volumeTotals` has the bought, sold and unsigned contracts and the number of trades of the whole window at all prices, `windowStart`, and `coveredSince`, the start of the unbroken trade stream (epoch seconds, `null` when no span is open or the last trade is more than 60 s old). Zero IBKR requests and zero disk cache. |
| `GET /vertex-history/v1/option-chain` (service 1.4.0+, off by default) | `symbol` (stock underlying; always STK on SMART in USD, no `secType`), `expiry` optional `YYYYMMDD` (omitted = first listed expiration whose 16:00 America/New_York close is still ahead), `strikes` 1 to 60 (default 8; at most 12 before service 1.9.0): bid, ask and last of the call and the put at the listed strikes nearest the underlying price. Works only with `VERTEX_HISTORY_OPTION_QUOTES=1`, otherwise 403 `disabled` and no IB call. One request at a time, starts ≥ 5 s apart, 14 s budget, cached 30 s, stale copy up to 300 s when IBKR is unavailable. Schema `vertex-history-option-chain-v1` (camelCase like news). Details in "Option chain quotes" below |
| `GET /vertex-history/v1/order-market` (service 1.11.0+, same switch as `/option-chain`) | Market checks of the order ticket: `symbol` (US stock), `legs` (0 to 6 of `YYYYMMDD:C\|P:strike`, comma separated; none = a share order), `live` 1 or 0. Halt status (IBKR tick 49), bid and ask, and price steps. 14 s budget, cached 5 s, never a stale copy. Details in "Order ticket checks" below |
| `GET /vertex-history/v1/tape` (service 1.5.0+) | `symbol` (`ES` or `NQ`), `since` (epoch second): the streamed tape of the front-month contract. The service keeps four tick-by-tick subscriptions without a web request and holds the newest 200,000 prints per symbol in memory, each with the bid and ask in force when it arrived. The answer holds whole exchange seconds from `since` up to 3 s before now, oldest first, at most 20,000 prints (`more`, `until`: the next request starts at `until + 1`), the covered intervals (`covered`, inclusive pairs of seconds between received prints at most 60 s apart and before the second of the newest print), `previousPrice`, `previousDifferentPrice` (the seed of the reader's tick rule) and `stream` (`state` `live`, `down` or `off`, and `error`). No IBKR request, no cache, no pacing. Schema `vertex-history-tape-v1`. Off switch without a restart: while the file `/etc/vertex-history/tape-off` exists, the service holds no tick-by-tick subscription. IBKR error 10190 (subscription cap) stops the tape until the process restarts. `/health` shows the feeds under `tape` (state, contract, counts of prints, quotes, late and out-of-order prints). Design: [flow-streaming-tape/plan.md](designs/flow-streaming-tape/plan.md) |
| Bounds | bar sizes 1 min, 5/15/30 mins, 1 hour, 1 day; duration ≤ 30 Y daily (service 1.3.0+; above 365 days in `Y` units only, IBKR's rule), ≤ 1 M intraday, ≤ 2 D for 1 min |
| Pacing | historical requests ≥ 10 s apart, ≤ 6 per 120 s, identical ≤ 1 per 15 s, 10 min back-off after an IBKR pacing violation; a request waits at most 20 s, otherwise 429 with `retry_after_seconds` |
| Cache | `/var/cache/private/vertex-history`, TTL 3600 s daily, 300 s intraday, 120 s for 1 min; with `endDateTime`, a copy fetched at least 24 h after that end is served for up to 24 h (`cache.ttl_seconds` = min(86400, now − end − 86400), never below the normal TTL); stale copies up to 24 h served (`cache.stale=true`) while paced or the gateway is down |
| Volume | bars answer `vertex-history-bars-v2` (service 1.6.0+) names its unit in `volume_unit`: `shares` (STK in USD), `contracts` (FUT, CONTFUT), `unqualified` (STK in another currency; volume null) or null (IND, CASH; volume null). Readers never scale: `marketData.bars` (/charts) accepts v1 and v2 and shows no volume for v1 stocks (v1 stock volume came in lots of `mdSizeMultiplier`, 40 for SPY); `packages/api/src/server/ibkr-history.ts`, `scripts/research-lenses/history-bars.ts` and `services/research/ibkr_history.py` accept only v2 and fall back to Yahoo on v1. IBKR's count is lower than Yahoo's consolidated tape (SPY 2026-11-19: 52.9 M against 76.5 M). Sizes that IBKR leaves unset are null in bars and dropped from ticks, tape and depth (health counter `unsetSizes`). Stock depth sizes with `ibapi` 10.30.1 were verified as shares on 2026-11-24 UTC (`docs/vertex-rebuild/designs/history-ibapi-10-30/evidence.md`); `vertex_history.py` 1.7.1 sets `STOCK_DEPTH_VERIFIED = True` and reports `sizeMultiplier` 1 (setting `STOCK_DEPTH_VERIFIED = False` restores the HTTP 503 `depth_unit_unverified` guard); futures depth is unchanged |

Note: `secType=CASH` (forex on IDEALPRO, MIDPOINT only, no volume) is verified live on service 1.8.0 (read-only probe of 2026-11-25: `EUR.USD`, `GBP.USD` and `USD.JPY`, daily and hourly bars). The web/API side (`MARKET_SEC_TYPES`, the charts picker, `marketData.bars`) and the MCP tool `market_bars` expose it for bars; ticks and depth refuse it.

### Option chain quotes: `GET /vertex-history/v1/option-chain` (service 1.4.0, 2026-11-13)

Status (checked on the server on 2026-11-21 UTC): service 1.5.0 is deployed (active since 2026-11-20 03:41 UTC; `/option-chain` first installed with 1.4.0 on 2026-11-13); 1.6.0 and 1.6.1 are not yet deployed. The switch is set by the systemd drop-in `option-quotes.conf` (card `vertex-options-chain-ibkr`). An install of a later service version keeps the drop-in. The account also needs OPRA top-of-book market data for API use; without it, when IB refuses every option row, the request answers 502 `not_subscribed` and the service asks IB at most once per 15 minutes (see "Account without option market data" below).

Switch: the endpoint works only when the service environment has `VERTEX_HISTORY_OPTION_QUOTES` set to exactly `1` (read once at start, so a change needs a restart; a systemd drop-in with `Environment=VERTEX_HISTORY_OPTION_QUOTES=1` does it). Reason: market data snapshots use the market data lines of the IB gateway that the live engine shares. While it is off the answer is 403 `{"error":"disabled","message":...}` before validation and without any IB call. `/health` reports the state as `optionQuotes: true|false`.

Time zone data: the expiry rule needs the `America/New_York` zone, so the host must have tz data (the `tzdata` package of the system, or the Python `tzdata` package). The service resolves the zone once at start. If that fails it forces the switch off and logs one line, `option_quotes_forced_off` with `reason=tz_data_missing`; `/health` then reports `optionQuotes: false` and every request gets the 403 above.

Parameters:

| Parameter | Value |
| --- | --- |
| `symbol` | required; stock symbol rule of the other endpoints. The underlying is always STK on SMART in USD |
| `expiry` | optional; exactly 8 digits `YYYYMMDD` and a real date. Given: must be a listed expiration whose 16:00 America/New_York close is after the service clock, else 404 `expiry_not_listed` (an expiry that has closed is refused before any IB call). Omitted: the first listed expiration whose close is after the service clock |
| `strikes` | optional; integer 1 to 60, default 8 (at most 12 before service 1.9.0, else 400). That many listed strikes nearest the underlying price (ties: the lower strike first) get one call and one put quote, in waves of 12 strikes, nearest first (see "More than 12 strikes"). Strikes whose wave did not fit in the budget have no row |
| `dataType` | optional; `live` (default) or `frozen` (service 1.10.0; an older one answers 400). See "Closing quotes" |

Any other parameter (including `secType`, `exchange`, `currency`) or a repeated one is 400 `bad_request`.

Known limit of the expiry rule: the close is always taken as 16:00 America/New_York. Early-close days (13:00) and options that trade until 16:15 are not handled: on an early-close day an expiry still counts for three hours after its real close, and from 16:00 a given expiry is refused with no IB call also for a class that still trades.

Response (HTTP 200; the usual `cache` envelope `{hit, ageSeconds, ttlSeconds, stale}` is added as for news):

```json
{
  "schema": "vertex-history-option-chain-v1",
  "source": "ibkr-gateway",
  "client_id": 77,
  "request": {"symbol": "SPY", "expiry": "20261120", "strikes": 8},
  "expirations": ["20261116", "20261120"],
  "expiry": "20261120",
  "tradingClass": "SPY",
  "multiplier": "100",
  "underlying": {"bid": 600.1, "ask": 600.14, "last": 600.12, "close": 598.0, "price": 600.12, "dataType": "live"},
  "quotes": [
    {"strike": 600.0, "right": "C", "bid": 4.1, "ask": 4.15, "last": 4.12, "dataType": "live", "error": null},
    {"strike": 600.0, "right": "P", "bid": null, "ask": null, "last": null, "dataType": "live", "error": "timeout"}
  ],
  "count": 2,
  "fetchedAt": "2026-11-13T15:00:00Z"
}
```

- `request.expiry` is `null` when the caller gave none; `expiry` is the one used.
- `expirations`: every listed expiration of the chosen SMART row, ascending. The row is the SMART one whose trading class equals the symbol (for a class share such as `BRK B` also the class without the space, `BRKB`). No SMART row, or no SMART row of that class, is 404 `no_option_chain`: the service never uses another class, because it may be an adjusted chain. The list is cached 24 h, so an expiration that has closed can stay in it for up to a day; it is never chosen.
- `quotes`: ascending by strike, call before put. `count` is their number.
- `dataType`: what IB reported for that request (`marketDataType`): `live`, `frozen`, `delayed`, `delayed-frozen` or `null`. When `marketDataType` did not arrive for the request (a request can be done before it comes): `delayed` if any of its prices came from a delayed tick type (66, 67, 68, 75), else `null`. Prices from the live tick types alone are not reported as `live`; read `null` as "not known to be live". Client id 77 never calls `reqMarketDataType`; client id 79 calls it once per connection (see "Closing quotes").
- A price is published only when it is finite, not negative and below 1e9 (`OPTION_PRICE_MAX`); a tick with any other value (-1, NaN, the `DBL_MAX` sentinel) is ignored. It never replaces a price that the field already has, so a request that is done stays done. A field without a valid tick is `null`. The latest valid tick of a field wins. ibapi 9.81 decodes an empty price field as 0, so that case is published as `0.0`. Delayed ticks (66, 67, 68, 75) fill the same fields as live ones (1 bid, 2 ask, 4 last, 9 close).
- No bid (service 1.6.1+, card `vertex-history-no-bid-rows`): IB sends a bid tick of -1 (`IB_NO_PRICE`, tick type 1 or 66) when nobody bids for the contract, for example a far out-of-the-money option on its expiry day. The bid stays `null`, but the service records that IB answered for the bid. A later real bid replaces it; a -1 after a real bid is ignored (rule above).
- `underlying.price` is last if above 0, else the bid/ask midpoint (both above 0), else close. In a 200 body it is always a number: without one the request fails with 502 or 504 (table below). The other `underlying` fields are what had arrived when the underlying snapshot was done and can be `null`.
- When a request is done. The service does not wait for `tickSnapshotEnd`, which IB can hold for about 11 s. A request of a wave is done at the first of:
  - `tickSnapshotEnd`;
  - an error that IB addressed to that request;
  - for an option: an ask above 0 and a bid, where a bid is a bid that is not `null` (0 is a real bid) or IB's "no bid" tick (-1, published as `null`). Before 1.6.1 a row with no bid waited for the whole window and answered `timeout` (live 2026-11-13: AAPL `strikes=12` took 12.5 s for 2 such rows);
  - for the underlying: a last above 0, or a bid and an ask above 0. A close alone does not end the wait. The underlying waits at most 4 s (`OPTION_UNDERLYING_SECONDS`); then the price rule takes what is there, the close included, and the option wave is sent.
- The wave ends when every request is done, or when its window ends. Ticks that arrive until that moment are kept, so `last` is in a row when it came with the first burst and `null` when it did not.
- `error` per quote, one of:
  - `null`: a good row. It has a bid and an ask (rule above), or IB ended the snapshot with `tickSnapshotEnd` and no error. In the second case a price that IB did not send is `null`. A good row with `bid: null` and an ask has no bid at IB (service 1.6.1+). The Vertex IBKR adapter (`packages/api/src/server/options-chain-ibkr.ts`) uses only rows with a bid, so such a row falls back to the other quote sources, as a `timeout` row did before.
  - `no_security_definition`: IB code 200, that strike is not listed for the expiry.
  - `not_subscribed`: only the market data subscription codes 354, 10089, 10090, 10091, 10167, 10168.
  - `timeout`: at the end of the window the row had no bid and ask, no `tickSnapshotEnd` and no error. The window is 12 s, or what is left of the 14 s request budget when that is less. The service decides this once, at the moment it stops listening to the wave; what IB sends later changes nothing.
  - `ib_error`: every other error for that request, for example 10197 (competing live session), 10092, 10186 or a permission message.
- Codes 10090, 10091 and 10167 are warnings: IB can still send prices after them. The service records the warning and keeps waiting. A row that gets a bid and an ask after the warning (bid not `null` or IB's "no bid" tick, ask above 0) is a good row with `error: null`. A warning row without them at the end of the window, or at `tickSnapshotEnd`, is `not_subscribed`.
- A row whose `error` is not `null` has `bid`, `ask` and `last` `null`, also when some ticks arrived before the error or the end of the window; `dataType` is what IB reported for it, or `null`.
- Strikes (service 1.13.0, card `vertex-options-chain-unlisted-strikes`): only the strikes IB lists for the chosen expiry count. The chain definition has the strikes of all expirations together, and for a far expiry most of them do not exist: of the 60 nearest for SPY 2027-02-19, 12 did (2026-12-28). The service asks IB for the calls of the expiry (`reqContractDetails` without a strike; every listed strike has a call and a put) and keeps the strikes for the New York day, per expiry and IB session (client ids 77 and 79 each ask once). The request goes out with the underlying snapshot. IB answers in 0.1 to 2.1 s, and requests that follow each other only once per 5 s, so the first wave waits at most 2 s for it (`STRIKE_LIST_WAIT_SECONDS`) and never so long that it loses its own 3 s minimum window. Without the list the waves start with the strikes of all expirations, as before 1.13.0: rows of unlisted strikes answer `no_security_definition`. A list that arrives later counts from the next wave or the next request, and the unlisted rows are then left out. A list that was refused or lost is asked for again after 30 s.
- One failed contract never fails the response. The one exception is the rule below for an account without option market data.

Account without option market data: when every option row of a wave is `not_subscribed`, the service remembers this for 900 s (`OPTION_NOT_SUBSCRIBED_SECONDS`), in memory, for the whole process and for every symbol. One `not_subscribed` row among other rows (good rows, `no_security_definition`, `timeout`, `ib_error`) does not set the memo. That request and the later requests in the next 900 s answer 502 `{"error":"not_subscribed","message":...,"retry_after_seconds":N}` (N is the rest of the 900 s). Order of the checks: switch, validation, a fresh cached answer (it is still served while the memo is fresh), then the memo, then the lock. So while the memo is fresh a request without a fresh cached answer gets the 502 with no IB call, no connect and no wait for the lock; a stale copy is not served in its place. The refusal itself is not cached. The service logs one line, `option_chain_not_subscribed`, when it sets the memo. After 900 s the next request asks IB again. So an account without OPRA costs at most one wave per 15 minutes. After the owner adds the subscription, wait up to 15 minutes or restart the service.

Other answers:

| Status | Body `error` | When |
| --- | --- | --- |
| 400 | `bad_request` | invalid, unknown or repeated parameter |
| 403 | `disabled` | the switch is off (also for an invalid request) |
| 404 | `no_option_chain`, `expiry_not_listed` | unknown symbol, no SMART option chain of the symbol's trading class, expiry not listed or already closed, or no listed expiry still open. A service older than 1.4.0 answers 404 `not_found` |
| 422 | `no_contract` | IB knows the stock but answers code 200 (no security definition) to the option chain request or to the underlying snapshot |
| 429 | `busy`, `pacing_violation` | `busy`: another option chain request held the lock for the whole wait (2 s), or the 5 s spacing would leave less than the 3 s minimum window of the budget (not possible with the present numbers). `pacing_violation`: IBKR reported pacing. Both carry `retry_after_seconds` (5, or the rest of the spacing). There is no `paced` answer on this endpoint |
| 500 | `internal` | an unexpected failure inside the service; the body carries no detail |
| 502 | `ibkr_error`, `entitlement` | the underlying snapshot ended without a usable price, or IB refused the underlying or the chain definition. An underlying that got only a warning code (10090, 10091, 10167) and no price answers 502 `entitlement`, also when its window ran out |
| 502 | `not_subscribed` | the account has no option market data (rule above); with `retry_after_seconds` up to 900 |
| 503, 504 | `unavailable`, `timeout` | 503: gateway down or lost during the request. 504: the underlying snapshot got no price at all (not even a close), no warning and no answer in its 4 s window; or the 14 s budget ended; or less than 3 s of it were left when a wave had to start (no snapshot of that wave is sent). A stale copy (up to 300 s) is served instead when there is one |

IB calls per request, all read-only: `reqContractDetails` (cached 24 h), `reqSecDefOptParams` (cached 24 h), `reqContractDetails` for the strikes of the expiry (service 1.13.0, kept for the New York day), then `reqMktData` once for the underlying and once per call and put, in waves (a second time for a silent contract, see "Second request for a silent contract"). When a wave ends the service first stops listening to its request ids and only then sends `cancelMktData`, and only for the sent requests that are still open at IB: no `tickSnapshotEnd` and no error that IB addressed to that request. In the usual case that is every request of the wave: a request that is done on its prices is still open at IB, and the cancel closes its market data line at once. It also covers a request that got only a warning code, a request without prices when the window ends, the requests left by a failure in the middle of a wave, and the open requests after a gateway loss that IB reported for all requests. A request that IB ended with `tickSnapshotEnd` or with its own error (200, 354 and so on) gets no cancel. If IB answers a cancel with code 300, the message is logged and changes no row, because the service no longer listens to that id.

Closing quotes (service 1.10.0, card `vertex-options-chain-frozen-quotes`): with `dataType=frozen` IBKR sends the last bid and ask recorded at the close (market data type 2). `reqMarketDataType` holds for a whole IB session, so these requests use their own one, client id 79 (`ClosingGateway`), which opens with the first of them. Client id 77 keeps the live type for the tape, the depth and the live quotes. Lock, spacing, budget, waves and the limit of 24 lines are shared with the live requests; the `not_subscribed` memo is not. A row is done when its ask arrived, also after a warning code (the rules for a bid above are for live requests): a contract without a bid at the close has `bid: null`. IBKR sends no time with these quotes. The answer has `client_id` 79, `request.dataType` and `complete` (false when a strike has no wave, IBKR sent nothing for a row, a row is still `live`, or the strike list is not known and an asked strike does not exist; a row with `dataType: "frozen"` and no price is an answer: nobody quoted that contract). While the market is open IBKR answers with live quotes and the rows say `dataType: "live"`. It does the same before the open (seen 2026-12-28 at 09:00 New York time, other prices than at the close) and for some minutes after the close (AAPL: live at 16:03, frozen at 16:21); the page then names them quotes from outside the session, not closing quotes. The second session has 4 s for the TCP connection, 4 s for the connect of the IB client and 4 s for the handshake, because the lock is held meanwhile; then the request answers 503. That does not count for the restart rule and does not touch client id 77. Client id 79 has its own limiter of 40 messages per second. `/health` shows it as `closing: {client_id, connected}`; `false` is normal before the first frozen request.

Load on the shared gateway, which is what the live engine cares about:

More than 12 strikes (service 1.9.0, card `vertex-options-chain-yahoo-last`): the options go out in up to five waves of 12 strikes, one after the other, so the number of lines open at one time stays 24. The next wave starts only when 3 s of the 14 s budget are left and IB did not refuse every row of the wave before it for the subscription. With more than one wave the first waits at most 5 s and the others 3 s, so one silent row does not use up the budget. The numbers below are for one wave (`strikes` up to 12); a request for 60 strikes sends at most 121 snapshot requests and 121 cancels, and with second requests (next paragraph) more, through the same 40 per second limiter (a strike list that arrives between two waves adds the unlisted strikes asked before it). Measured on 2026-12-28 with the market closed (`dataType=frozen`, service 1.13.0): all five waves fit when the strike list is cached (SPY 2027-02-19: 60 strikes in 10.9 s); four or five fit on the first request of an expiry.

Second request for a silent contract (service 1.14.1, card `vertex-history-first-wave-timeout-retry`): IB sometimes sends nothing for some contracts, or for a whole wave, and quotes the same contracts when they are asked again. A row that timed out is therefore asked once more, before strikes further from the price, as soon as IB has quoted another contract of the request. Only the silent contract is asked again, not the other side of its strike. While more strikes wait for a wave, a few repeated contracts get no waiting time of their own, so a contract that stays silent takes one place and no time; in the last wave, and when at least half of the wave is asked again, the service waits for all of them, at most 3 s. A `frozen` row without a price is an answer and is not asked again, except when it came before the first quote of the request: then its whole wave can have failed. While IB quotes nothing at all (a chain without quotes before the open) nothing is asked again. A request with only one wave (12 strikes or fewer) has no time for a second request. A second row without a quote does not remove the `dataType` of the first. The log line `ib_option_chain` counts `repeated` (contracts asked twice) and `recovered` (of these, with a quote after the second request).

- Requests: at most 25 snapshot requests per wave call (1 underlying, then up to 24 options).
- Lines: at most 24 market data lines open at one time. A line is normally open only for the first burst of ticks: until the bid and the ask of that request have arrived and its wave has ended, then it is cancelled. It is open for the whole window only when prices do not come: 4 s at most for the underlying, 12 s at most for an option, and never past the 14 s budget. First the underlying alone (1 line), then, after it is closed, the option wave (up to 24 lines). One wave at a time.
- Messages: at most 53 per wave call: 3 lookups, 25 `reqMktData` and at most 25 `cancelMktData`. A usual call with `strikes=12` sends all of them; with the default `strikes=8` it is 3 + 17 + 17. A wave that IB refuses at once (354 on every option, the likely answer without OPRA) is 25 requests and, in the usual case, 1 cancel: the underlying is done on its prices and is cancelled; the refused options get none.
- Message rate: `reqMktData` and `cancelMktData` go through one limiter, at most 40 in any one second (`OPTION_MESSAGES_PER_SECOND`), counted over all calls. The three lookups are not counted, so this endpoint sends at most 43 messages in a second. IB documents a limit of 50 messages per second per client; these messages count for client 77, not for the client of the engine. Up to `strikes=9` a call that runs alone stays under 40 and does not wait; the limiter also counts the cancels of the call before it, so a call that follows another at once can wait. With `strikes=12` the 50 messages can fall in one second; then the last 10 cancels wait until one second after the first message, so up to 10 lines stay open about 1 s longer. One wait of the limiter is 1 s at most. It is not cut to the rest of the budget, but the time it takes is gone from the budget of the request.
- Account without OPRA: at most one wave per 15 minutes (rule above). If IB refuses at once, the lines close at once. If IB sends only warning codes and nothing after them, that one wave holds up to 24 lines for the whole window.

Budget: one request has 14 s (`OPTION_DEADLINE`), because the consumer waits 15 s. All waits share it: the wait for the lock (2 s at most, then 429 `busy`), the 5 s spacing, the two lookups, the wait for the strike list (2 s at most), a wait of the message limiter, and both waves. The lock wait, the lookups and the wave windows are cut to what is left, so the option wave gets 12 s or the rest of the budget, whichever is less. A wait of the limiter is 1 s at most and is not cut. The spacing is measured from the start of the fetch before. A wave is not started with less than 3 s of budget left (`OPTION_MIN_WINDOW`): the answer is then 504 and no snapshot of that wave is sent. This holds for the underlying and for the option wave. The wave maximum stays at 12 s and is not lowered to 10 s: IB ends a snapshot without a market by itself after about 11 s, and a window of 10 s would turn such a row into `timeout` even when the budget has room. A usual call is much shorter than the budget, because each wave ends when its prices are in. The underlying waits 4 s at most (`OPTION_UNDERLYING_SECONDS`). Worst case: 2 s for the lock, 5 s of spacing and 4 s for the underlying leave 3 s, the minimum window, for the option wave when the two lookups are cached; uncached lookups that take time can then lead to 504. Known limit: a reconnect to the gateway (TCP connect, then up to 10 s for the handshake, code shared with the other endpoints) is not cut to the budget. When the connection is down, a call can therefore take longer than 14 s; it then answers 503 or 504 and sends no market data request.

Caps and safety rules, and what `test_vertex_history.py` pins for each:

- `reqMktData` is always sent as `(reqId, contract, "", True, False, [])`: a one-shot snapshot, never a streaming subscription, never a regulatory snapshot (those cost money per request), no generic ticks. Pinned by a static test on the source: exactly one call, with these literal arguments, inside `_snapshots`; any other `.reqMktData` attribute (an alias, for example), any `getattr` with a computed name, and the text `reqMktData` in any string value outside the `IB_CALLS` allow-list fail it. Docstrings are not counted. The test reads the source of this one file; it cannot see code that builds the name in another way at run time.
- At most 24 snapshot requests at one time. Per endpoint call at most 2 × 60 + 1 = 121, plus unlisted strikes asked before a late strike list, plus second requests for silent contracts since 1.14.1 (each contract at most twice; the 14 s budget and the 40 messages per second hold the sum down). There is no single runtime counter: `_snapshots` refuses a wave of more than 24, the gateway cuts `strikes` to 60, and `fetch_option_chain` calls `_snapshots` for the underlying and then for each wave of 12 strikes. Pinned by tests that count the requests the fake IB client receives (25 for `strikes=12`, 121 for a request that skipped validation, and at most two per contract when IB is silent), by a test that no request is open when a wave starts, and by the static test that only `fetch_option_chain` and `fetch_order_quotes` (`/order-market`) may call `_snapshots`.
- One option chain fetch at a time, at least 5 s between the starts of two fetches (a fetch that ran longer than 5 s is followed at once), results cached 30 s, so at most 25 snapshot requests per 5 s with `strikes=12`. Tests pin the numbers (14 s budget, 2 s lock wait, 5 s spacing, 4 s underlying window, 12 s wave maximum, 3 s minimum window), the spacing, the cache, the `busy` answer while the test holds the lock and when the spacing does not fit, that the lock wait, the lookups and the wave windows are cut to the rest of the budget, that an underlying with only a close answers after its 4 s window and the option wave is still sent in the worst case (2 s lock, 5 s spacing), that no wave is sent with less than 3 s left, and that the lock is free again after a failure in the middle of a wave. No test runs two real concurrent requests.
- No IB call while the switch is off: pinned by tests that count the calls of the fake client (zero, and no connect), also for the forced-off case without tz data.
- When a request is done: tests pin that the tick which brings the bid and the ask (or the last of the underlying) ends the wait, with the fake client and with ticks from a second thread, that such a row is a good row and is cancelled, and that a row with only a bid at the end of the window is `timeout`.
- Cancels: tests with the fake client pin which requests get `cancelMktData` (done on prices, warning only, still open at the end of the window, after an exception between two sends, after a gateway loss) and which do not (ended by `tickSnapshotEnd` or by an error for that request), and the message counts above (28 for a refused wave with the cancel of the underlying, 52 at most). A test with a limiter that fails pins that every open request still gets its cancel. A test with a fake cancel that answers code 300 and late ticks at once pins that such answers change no row.
- Message rate: a test with `strikes=12`, where every request is done on its prices, pins that no window of one second holds more than 40 `reqMktData` and `cancelMktData` sends (40 at once, 10 one second later), also over two calls in a row, and that the wait of the limiter shortens the wave window. Other tests pin that one wait sleeps 1 s at most and that a clock that goes back starts a new window. The limiter runs on a fake clock in the tests; the real one uses `time.monotonic` and `time.sleep`.
- Account without option market data: tests pin that the memo is set only when every option row is `not_subscribed`, that a fresh cached answer is still served, that no IB call follows for 900 s, and that IB is asked again after that.
- The IB call allow-list grew by exactly `reqSecDefOptParams`, `reqMktData`, `cancelMktData` (pinned). The scan for order, account and position API names is unchanged.
- Log lines (`ib_option_chain`, `option_chain`, `option_chain_not_subscribed`) carry symbol, expiry, counts and error labels only; IB messages in error bodies have account numbers masked.

Not yet verified against the live gateway (no deploy in this change; every test runs against a fake IB client, and one test checks the callback signatures against ibapi 9.81.1):

- the real `securityDefinitionOptionParameter` rows for a symbol with several trading classes;
- which of 354, 10090, 10091 or 10167 the account gets without OPRA, whether prices follow the warning codes, and whether `tickSnapshotEnd` follows a warning code;
- whether IB really closes a snapshot after every error it addresses to that request. The service sends no cancel then; a snapshot that IB still holds ends by itself about 11 s after its start;
- whether IB answers a cancel with code 300;
- whether the underlying gets a last, or a bid and an ask, outside trading hours. If IB sends only a close, the request answers after the 4 s window with the close as price;
- whether `marketDataType` always arrives before the first tick of a request. If not, a row can be done with `dataType` `null` (live tick types) or `delayed` (delayed tick types);
- whether an account with OPRA gets 10090 on single rows, for example on a strike without a market. Such rows are `not_subscribed`; they set the memo only when every row of the wave is `not_subscribed`;
- how fast the bid and the ask of an option arrive after the request, and whether both always come for a quoted option. A row whose bid or ask does not come in the window is `timeout` with null prices;
- whether a `cancelMktData` for a snapshot that is still open really frees its market data line at once.

The tailnet Caddy config had `admin off`, so adding the route required one restart of `vertex-status-tailnet` (2026-10-04T02:16:41Z). The admin API now listens only on `unix//tmp/caddy-admin.sock` inside the container; reload with `docker exec vertex-status-tailnet caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//tmp/caddy-admin.sock`.

Verification from the rig, 2026-10-04T02:17Z: no token 401, wrong token 401, health 200, other path 404, `/vertex-status/v2` still 200; SPY STK SMART 1 day 1 Y 200 (251 bars, conId 756733); ES CONTFUT CME 1 day 1 Y 200 (250 bars, front contract ESZ6). Pacing: requests logged 10 s apart; the 7th distinct request within 120 s got 429 `paced` (retry 61 s). From the VPS itself (non-allowed source) 403 over IPv4 and IPv6. The public IP has no listener on 8791 or 8443. Protected containers kept their start times; compose file and main Caddyfile hashes unchanged. Backup: `/opt/vertex-history/rollback-20261004T021635Z/`.

Roll back: `systemctl disable --now vertex-history; rm /etc/systemd/system/vertex-history.service; systemctl daemon-reload; cat /opt/vertex-history/rollback-20261004T021635Z/Caddyfile.tailnet.before > /opt/vertex-status/Caddyfile.tailnet; docker restart vertex-status-tailnet; rm -rf /opt/vertex-history`.

### Order ticket checks: `GET /vertex-history/v1/order-market` (service 1.11.0, live since 2026-12-28 UTC)

Design: [vertex-order-ticket-market-checks](designs/vertex-order-ticket-market-checks/design.md). Schema
`vertex-history-order-market-v1`: `underlying {bid, ask, dataType, error, increments, halted}`, `legs[] {expiry, right,
strike, bid, ask, dataType, error, increments}`, `liveError`, `fetchedAt` (the time just before the snapshots).

- Price steps first, without the option chain lock: `reqContractDetails` per leg (for a share order, the stock), then
  `reqMarketRule`: the rule of `SMART` for a share order, the rules of all venues for an option leg (1.14.0; see "Price
  step of options"). `increments` is `[{lowEdge, increment}]` or `null`; `minTick` is never used
  instead. Kept 24 h. Row errors: `no_security_definition`, `ambiguous_contract`.
- With `live=1`, one snapshot wave (the stock and each leg, at most 7 requests, at most 4 s) under the option chain lock
  and message limit, so the number of open market data lines does not grow. Waves start at least 2 s apart.
- `halted`: 0 not halted, 1 general halt, 2 volatility halt, `null` when IB sent no usable tick 49. A missing tick does
  not remove the prices.
- When only the live part fails, the answer is 200 with the steps, empty live fields and `liveError` (`busy`, `timeout`,
  `unavailable`, `internal` or another IB error kind). It is not cached.
- Errors: 400 bad parameters, 403 switched off, 409 more than one stock
  matches, 422 no such stock or no option chain, 429 busy or pacing, 503, 504.
- The IB call allow-list grew by exactly `reqMarketRule` (pinned).

**Probe, Sunday 2026-12-27, 19:32 New York time (read-only, overnight session):** IBKR sent tick 49 in every snapshot:
`halted` 0 for 10 liquid stocks and 1 for 7 stocks that Nasdaq listed as halted, so no fallback source is needed. The
quotes of a halted stock time out (`error` `timeout`); `halted` is still set. The regular session was not probed yet.

**Price step of options (1.14.0):** `increments` of an option leg is the largest step that any venue
of the contract reports at that price. `SMART` alone is wrong: a read-only probe on 2026-12-28 showed $0.01 at every price
for `SMART`, `NASDAQOM` and `IBUSOPT` in all 16 classes read. The other venues report $0.01 for SPY, QQQ and IWM (rule
32); $0.01 below $3 and $0.05 from $3 for AAPL, NVDA, TSLA, F, KO and SOFI (rule 109); $0.05 below $3 and $0.10 from $3
for CASY, WING, DECK, POOL, CHE, MUSA and AZO (rule 110). IBKR documents a price in between as a
[discretionary order](https://www.interactivebrokers.com/support/faq/content/submit-penny-increment-price-option-40363789).
Versions 1.11.0 to 1.13.x send the `SMART` step. `increments` is `null` when a venue has no usable rule or the steps do not
divide each other. All cases:
[vertex-ticket-option-step-exchange](designs/vertex-ticket-option-step-exchange/plan.md).

## Read-only IBKR portfolio service (2026-10-10)

Sources: `infra/quant-vps/portfolio/` (`vertex_portfolio.py` 1.3.0 in the repository, 54 tests incl. the AST allow-list of IB calls and a cross-language snapshot fixture, `vertex-portfolio.service`, `resolve-gateway.sh`, `install-portfolio.sh`, `README.md`). Rig deployer: `~/.local/state/vertex-vps-status/deploy-portfolio.mjs` (uses the `quantvps` SSH key alias only; it reads no `.env` file). Consumer: `portfolioMonitor.snapshot` (operator-only; not reachable with agent API keys or MCP tools). Since the Mission control account card (audit P1-2, phase 2) no page reads it: `/dashboard` and `/portfolio` both read `ibkrMonitor.snapshot`. `marginAlert.check` (agent write key, card `vertex-margin-use-alert`) also reads the service and needs its fields `summaryAsOf`, `highestMarginUse` (1.2.0) and `noPositionsAsOf` (1.3.0), which `ibkr-monitor` does not send ([margin alert](margin-alert.md)). `scripts/exec-restart/inflight.ts` reads the snapshot too. Do not retire the service while they use it.

| Item | Value |
| --- | --- |
| Unit | `vertex-portfolio.service` (same hardening as `vertex-history.service`) |
| Listener | `127.0.0.1:8792` only; Caddy route `/vertex-portfolio/v1/*` in `Caddyfile.tailnet` (rig IP allow-list plus bearer token) |
| IB session | client id 78, read-only subscriptions: reqPositions, reqAccountSummary, reqAccountUpdates, reqPnL, reqPnLSingle, reqAllOpenOrders (15 s), reqCompletedOrders (60 s), reqExecutions (30 s). Reconnects with back-off 10 s to 120 s; clears all account data while disconnected |
| Requests | `GET /vertex-portfolio/v1/snapshot` (`vertex-portfolio-snapshot-v1`), `GET /vertex-portfolio/v1/health` |
| Privacy | Account codes never leave the service; the Vertex server removes them again. `accountMode` reports live or paper only |
| Rig setting | `VERTEX_PORTFOLIO_URL` in `private/basic-app-named/.dev.vars` (backup `~/.local/state/vertex-vps-status/dev.vars.before-portfolio-20261010`) |

Deployment 2026-10-10T11:15:34Z: tests 23 run, 1 skipped (fixture not shipped), ibapi hash matches the watchdog, Caddy config valid, graceful reload through the admin socket (no container restart), protected containers kept their start times, compose file and main Caddyfile unchanged, `vertex-history` still active. First snapshot: state live, live account. Browser E2E from the rig (headless, operator test account): values matched a fresh ibkr-monitor snapshot (net liquidation, 12 positions, 94 open orders, three position sizes). Backup: `/opt/vertex-portfolio/rollback-20261010T111534Z/`.

Readiness fix, redeployed 2026-10-10T11:33:04Z from commit `95edf0d` (deployed `vertex_portfolio.py` sha256 `ef0f9394…` equals the commit): the service reports `live` only after positionEnd, accountSummaryEnd, openOrderEnd, completedOrdersEnd and execDetailsEnd (completedOrdersEnd: superseded by the 2026-10-28 change below); until then the snapshot withholds all account data (state `starting`, empty lists, no data time). The gateway did not send accountDownloadEnd to client 78 within 30 s, so that wait is bounded to 10 s and logged as `account_updates_pending`; missing per-position account prices stay null. Live reached 10 s after start. Backups: `/opt/vertex-portfolio/rollback-20261010T113015Z/`, `…T113102Z/`, `…T113304Z/`.

Access checks from the rig after redeploy: no token 401, wrong token 401, valid health 200, unknown path 404, POST 405; from the VPS itself (non-rig source) 403 over IPv4 and IPv6. Browser E2E after redeploy: Live badge; Today tab shows "Executions today (0)" and "Completed / cancelled today (0)" (ibkr-monitor also reported 0 and 0); Charts tab shows the allocation donut (12 slices), P&L by position and 12 stop ladders.

Source change 2026-10-28 (commit `6d05809`, ported to this branch 2026-10-30, card civet-20-port): `live` no longer waits for completedOrdersEnd. On 2026-10-28 the gateway answered every other initial request in about 3 s but did not send completedOrdersEnd, so the service never went live. The service now waits 10 s more for completed orders, then goes live with an empty completed list and logs `completed_orders_pending`. Each completed-orders request starts a new row buffer, so rows without an end do not accumulate or repeat. A timeout of the core feeds logs `initial_feeds_missing` with the missing feed names. Known limit: while completed orders are pending, the dashboard shows "Completed / cancelled today (0)", which looks like a real zero; a pending flag needs a coordinated change of the strict snapshot schema and is not part of this change. Deployment state (read-only check 2026-10-30): `/opt/vertex-portfolio/vertex_portfolio.py` on QuantVPS has the same SHA-256 as `6d05809` (`3e8929a0…`); the deploy of 2026-10-28 left the backup folder `/opt/vertex-portfolio/rollback-20261028T133615Z/`. The per-request buffer reset above is not deployed yet.

Roll back: `systemctl disable --now vertex-portfolio; rm /etc/systemd/system/vertex-portfolio.service; systemctl daemon-reload; cat /opt/vertex-portfolio/rollback-20261010T111534Z/Caddyfile.tailnet.before > /opt/vertex-status/Caddyfile.tailnet; docker exec vertex-status-tailnet caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//tmp/caddy-admin.sock; rm -rf /opt/vertex-portfolio`. On the rig, remove `VERTEX_PORTFOLIO_URL` from `.dev.vars` and restart `vertex-web`.

## Human IBKR 2FA recovery service (2026-10-28)

Card vertex-2fa-button. Sources: `infra/quant-vps/recovery/` (`vertex_ibkr_recovery.py` 1.0.0, tests, `vertex-ibkr-recovery.service`, `install-recovery.sh`, `README.md`, interface contract `SCHEMA.md`). Rig deployer: `~/.local/state/vertex-vps-status/deploy-recovery.mjs` (uses the `quantvps` SSH key alias only). Consumer: `ibkrRecovery.status` and `ibkrRecovery.request` (operator-only; not reachable with agent API keys or MCP tools), shown as the "Send IBKR 2FA request" button on the Mission control account card (`/dashboard`).

| Item | Value |
| --- | --- |
| What it may start | Only `/opt/vertex-quant/scripts/request-ibkr-2fa-until-ready.sh`, no arguments, no shell, after an operator presses the button and confirms "I request IBKR recovery only; this does not authorize trading." Never automatic, never retried. |
| Script environment | `IBKR_2FA_NOTIFY_ENABLED=0`, `IBKR_2FA_MAX_ATTEMPTS=1`, `IBKR_2FA_APPROVAL_TIMEOUT_SECONDS=180`, `IBKR_2FA_VERIFY_ACCOUNT_SNAPSHOT=0`, `IBKR_2FA_VERIFY_API_HANDSHAKE=0` (with the script defaults its readiness check runs `docker compose up -d nautilus-trader`). No extra IB client id is used: with both checks off the script opens no IB session, and the account check reads vertex-portfolio (client id 78). `IBKR_RECOVERY_SNAPSHOT_CLIENT_ID` is therefore not needed. A start is refused when `/opt/vertex-quant/.env(.example)` would override these keys. |
| Gates (VPS, persisted) | gateway login state `logged-out` or `stopped`; no request in flight and the script not running; 15 min cooldown after each start (`state.json`, temp file + rename). The Vertex server checks the same gates and writes an audit record (`vertex.ibkrRecovery.requestIntent`) before it calls the VPS. |
| Login state | Derived from the IBC lines of the ib-gateway container logs since its start (`Login has completed`, `Second Factor Authentication initiated`, `Re-login after second factor authentication timeout not required`, existing-session messages) plus the container state. States: logged-in, awaiting-2fa, starting, logged-out, stopped, unknown. |
| Progress | requested → waiting-for-approval → verifying → logged-in (vertex-portfolio health live with data newer than the login) / timed-out / failed |
| Listener | `127.0.0.1:8793` only; Caddy route `/vertex-ibkr-recovery/v1/*` in `Caddyfile.tailnet` before the rig-only block |
| Token | `/opt/vertex-ibkr-recovery/token.env` (0600, created by the installer, never printed). Vertex reads it as `VERTEX_IBKR_RECOVERY_TOKEN` with `VERTEX_IBKR_RECOVERY_URL`. |

Deployment 2026-10-28T14:38:27Z (redeploy with the log cursor fix; first install 14:32:22Z reported `unknown` because `--tail 4000` dropped the login event): 68 tests on the VPS python3, env-file overrides none, Caddy config valid, graceful reload, protected containers kept their start times, compose file and main Caddyfile unchanged. Checks: local health 200 `logged-in`; no token, wrong token and the status token 401; dry-run POST 409 `not_needed`; from the rig through the tailnet: status 200 (`logged-in` since the 23:45 auto-restart), no token 401, dry-run 409 `not_needed`, GET on `/request` 405, unknown path 404; VPS-self 200 with token, 401 without, portfolio 403. No real request was sent (`runs/` empty, no `request_started` log line). Backups: `/opt/vertex-ibkr-recovery/rollback-20261028T143222Z/`, `…T143827Z/`.

Prerequisite fixed the same day: `/opt/vertex-quant/.env` line 104 had `AUTO_RESTART_TIME=11:45 PM` unquoted (added 2026-10-26 for the daily auto-restart). Docker Compose reads it, but bash `source` stops with exit 127 (`PM: command not found`), so every vertex-quant script that loads `.env` (the 2FA script, `healthcheck.sh`, and the ibkr-monitor 2FA button) failed before doing anything. The value is now quoted (`"11:45 PM"`). `docker compose --profile ibkr config` is byte-identical before and after (hash `432908369200e4c2`); backup `/opt/vertex-quant/.env.bak-quote-20261028T143216Z`.

Roll back: see `infra/quant-vps/recovery/README.md` (disable the unit, restore `Caddyfile.tailnet.before` from the printed rollback folder in place, reload through the admin socket).

### Nautilus arm switch on the same service (2026-10-30, not yet deployed)

Owner decision 2026-10-30: the Nautilus node runs 24/7 and is disarmed by default. The recovery service adds `GET /nautilus/status`, `POST /nautilus/arm` and `POST /nautilus/disarm` (same token, same Caddy route). They run only `docker exec <node container id> python -m nautilus.arm_cli status|arm|disarm ... --json` in three fixed forms (contract: `infra/quant-vps/recovery/SCHEMA.md`, section "Nautilus arm switch"). Consumer: `nautilusArm.status`, `nautilusArm.arm` and `nautilusArm.disarm` (operator session only; agent API keys refused). Arm needs the owner's password, a 10..280 character reason and the statement "I arm the Nautilus node; it may submit live orders."; the server writes an `audit_records` intent row before the call and a result row after it. Disarm is one click. Mission control shows the badge "Running · Disarmed", "Running · Armed" or "Down" (plus "Unknown" and "Unreachable"). Signed arm record (7-day lifetime): the arm record is `/opt/vertex-exec-node/arm/ARMED`, written only by the host arm signer `vertex_arm_signer.py`, which the service runs for arm and disarm; status still runs `arm_cli status`. Void marks end a record early (kill switch, image version change, disarm). The status adds `expiresAt` and `closeOnly`, and the details `arm_record_expired`, `arm_record_voided`, `void_mark_unreadable`, `arm_signature_unchecked` and `gate_not_configured`. New 409 refusals: `key_missing`, `void_mark_unreadable`, `void_mark_ahead`, `invalid_image_version`; HTTP 502 `arm_unconfirmed` means the record was written but the node did not confirm it.

## Roll back

On QuantVPS as root.

### Roll back `@status_v2_caller` and the v2 alert probe

```sh
cat /opt/vertex-status/Caddyfile.tailnet.bak-<UTC>-v2alert > /opt/vertex-status/Caddyfile.tailnet   # keep inode
docker exec vertex-status-tailnet caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//tmp/caddy-admin.sock
systemctl disable --now vertex-status-v2-alert.timer
rm -f /etc/systemd/system/vertex-status-v2-alert.{service,timer} /opt/vertex-status/status_v2_alert.py
systemctl daemon-reload
```

### Roll back the `ibkr-monitor` status-v2 migration (collector 2.4.0)

```sh
R=/opt/vertex-status/rollback-<UTC>-ibkr-monitor
install -m 700 "$R/collect.py.before" /opt/vertex-status/collect.py
# Optional: if the transitional open-orders timer was installed before the migration, restore it:
for u in vertex-ibkr-open-orders-refresh.service vertex-ibkr-open-orders-refresh.timer; do
  [ -f "$R/$u" ] && install -m 644 "$R/$u" "/etc/systemd/system/$u"
done
systemctl daemon-reload
[ -f /etc/systemd/system/vertex-ibkr-open-orders-refresh.timer ] && systemctl enable --now vertex-ibkr-open-orders-refresh.timer
systemctl start vertex-status-collect.service
```

### Remove the tailnet v2 site (keep the public v1 endpoint)

```sh
docker rm -f vertex-status-tailnet
R=/opt/vertex-status/rollback-20261003T114820Z
install -m 700 "$R/collect.py.before" /opt/vertex-status/collect.py              # 2.0.1, v1-only
install -m 644 "$R/vertex-status-collect.service.before" /etc/systemd/system/vertex-status-collect.service
systemctl daemon-reload
rm -rf /opt/vertex-status/private-v2 /opt/vertex-status/Caddyfile.tailnet /opt/vertex-status/state
```

### Leave the tailnet

```sh
tailscale logout
apt-get remove -y tailscale
rm -f /etc/apt/sources.list.d/tailscale.list /usr/share/keyrings/tailscale-archive-keyring.gpg
```

Also remove the device in the Tailscale admin console. Afterwards, compare with `/opt/vertex-status/net-baseline-20261003T1140Z/`.

### Back to the pre-v2 collector

```sh
R=/opt/vertex-status/rollback-20261003T113025Z
install -m 700 "$R/collect.py.before" /opt/vertex-status/collect.py
install -m 644 "$R/vertex-status-collect.service.before" /etc/systemd/system/vertex-status-collect.service
install -m 644 "$R/vertex-status-collect.timer.before" /etc/systemd/system/vertex-status-collect.timer
systemctl daemon-reload
```

### Remove the public endpoint entirely

Retired record (2026-11-29): the public endpoint is gone since 2026-11-05 and the exec-node compose file defines no `caddy` service, so the block below no longer reloads a Caddy (its `caddy reload` line is a comment now).

```sh
R=/opt/vertex-status/rollback-20260930T002044Z
cat "$R/Caddyfile.before" > /opt/vertex-quant/deploy/Caddyfile   # keep inode (bind mount)
# retired 2026-11-29: no exec-node caddy container to reload (see the note above)
docker rm -f vertex-status
systemctl disable --now vertex-status-collect.timer
rm -f /etc/systemd/system/vertex-status-collect.{timer,service}; systemctl daemon-reload
rm -rf /opt/vertex-status
```

Then remove `VERTEX_DEPLOY_STATUS_URL` and `VERTEX_DEPLOY_STATUS_TOKEN` from the rig's `private/basic-app/.dev.vars`. The pre-change copy is `~/.local/state/vertex-vps-status/dev.vars.before`.

## Rotate the token

1. Write the new value to `/opt/vertex-status/token.env` and to the rig `.dev.vars`.
2. Run `docker restart vertex-status vertex-status-tailnet` outside the [deploy blackout](../../infra/quant-vps/web/README.md#deploy-blackout). This restarts the status containers only.
