# London Strategic Edge (LSE) Data 3.0 & REA Tool Endpoints

![Before and after: LSE Data 3.0 port, adapter shield, and 15 typed oRPC endpoints in Vertex Research](londonstrategicedge-rea-architecture.svg)

![REA audit of LSE API surfaces, auth boundaries, and Free-plan quotas](londonstrategicedge-rea-endpoints-map.svg)

Card `vertex-lse-data-rea-endpoints`, 2026-12-06 (owner request, 2026-12-06, owner Discord message (private)). Research and read-only data sourcing only: nothing here arms trading, places or changes orders, modifies risk settings, writes to Postgres, enqueues Nautilus comparison runs, or deploys live trading units.

## Requirement classification

- **Capability (optional, operator-configured):** `LSE_API_KEY` and optional `LSE_API_BASE_URL` configure the LSE Data 3.0 adapter (`packages/api/src/server/lse-data-client.ts`). When absent, `lseData.status` reports `configured: false` cleanly, `lseData.factorModel` still runs locally (zero external key dependency), and LSE-backed data procedures return Vertex's standard `NOT_CONFIGURED` (`503`, `LSE Data 3.0 is not configured (LSE_API_KEY)`).
- **Convention:** Contracts first (`packages/api/src/contracts/lse-data.ts`), ports and adapters (`LseDataPort` behind `lse-data-port.ts`), strict TypeScript, zero JSON data files (`AGENTS.md` Golden Rule 13), operator-only access (plus read-only agent API key allowlist), 100% coverage on every new file.
- **Implementation:** Workerd-safe HTTP adapter reusing `effect-pipeline.ts`, `bounded-wait.ts`, and `@darkfactory/state/provider-gate` against LSE Data 3.0 (`https://download.londonstrategicedge.com/v3/*`), RFC 4180 CSV parser for OHLCV and reference exports (`lse-data-csv.ts`), local stateless backtesting over LSE candles reusing `runInstantBacktest` (`lseData.backtest`), and local deterministic factor-tilted portfolio model (`lse-factor-model.ts`, `lseData.factorModel`) replacing LSE's auth-gated internal `/compute/factor-investing` endpoint.

## REA endpoint audit (verified 2026-12-06)

Static analysis of the `londonstrategicedge.com` SPA bundles (`/assets/index-CrBqpNsG.js` and 150+ lazy chunks), official `londonstrategicedge/lse-data` Python client (`lse/data3.py`, `lse/client.py`, and its upstream API reference), `robots.txt`, `sitemap.xml` (235 URLs), `/data-licence/`, and live unauthenticated read-only probes revealed **four distinct API surfaces**:

### Surface 1: Official LSE Data 3.0 API (`https://download.londonstrategicedge.com/v3/*`) — INTEGRATED

Personal use, own research, backtesting, storing data in a private database/cloud, and AI-agent fetching with the user's own API key are explicitly permitted by LSE's Data Licence (`https://londonstrategicedge.com/licence.md`, updated 2026-11-10). Redistribution is prohibited.

- **Auth:** User-issued `X-API-Key` header (never sent in URL query parameters by Vertex so keys cannot leak into logs). Every `/v3/*` endpoint returned `401 {"code":"key-missing","message":"send the key as X-API-Key or ?key="}` on live unauthenticated probe (2026-12-06).
- **Free-plan quotas:** 60 requests/min (`429 calls-exhausted` + `Retry-After`), 2.5M rows/export, 12.5M rows/day (resets 00:00 UTC), 50 GB/month CSV/Parquet, 10-year rolling history across 10 included markets (`403 history-limit` for older dates). Paid plans raise limits up to 5,000 req/min and unlock CME Globex / Nasdaq TotalView L2/L3 feeds (`403 plan-required` / `403 level-required`).

|Endpoint|Method|Auth / Plan|Purpose & Schema Summary|Vertex oRPC Procedure|
|---|---|---|---|---|
|`/v3/health`|`GET`|Any key|Service health (`ok`, server metadata)|`lseData.status` (`probe=true`)|
|`/v3/usage`|`GET`|Any key|Key plan, `calls_per_minute`, daily/export row caps, `data_history.first`|`lseData.status` (`probe=true`)|
|`/v3/markets`|`GET`|Any key|13 markets catalogue (`folder`, `code`, `name`, `time_zone`, `pairs`, `allowed`)|`lseData.markets`|
|`/v3/pairs`|`GET`|Any key|Instrument search & paging (`market`, `q`, `symbol`, `limit`, `offset`, `sort`, `cursor`, `group_by`, `underlying`, `expiry`, `instrument_type`, `option_type`)|`lseData.pairs`|
|`/v3/overview`|`GET`|Any key|Archive coverage & history bounds (`market`, `symbol`/`pair_id`)|`lseData.overview`|
|`/v3/factors`|`GET`|Any key|Corporate action splits and dividends (`market`, `symbol`/`pair_id`)|`lseData.factors`|
|`/v3/preview`|`GET`|Any key (included markets)|Last 10 rows of `candles`, `trades`, `quotes`, `greeks`|`lseData.preview`|
|`/v3/estimate`|`GET`|Any key|Pre-flight `rows`, `measured_rows`, `estimated_bytes`, `mode`, `filename`|`lseData.estimate`|
|`/v3/export`|`GET`|Account key|CSV/Parquet OHLCV candles (`market`, `symbol`, `timeframe`, `from`, `to`, `adjusted`, `data`)|`lseData.candles` & `lseData.backtest`|
|`/v3/dataset/export`|`GET`|Account key|Dataset Builder: OHLCV + server indicators (`rsi:14,sma:20`), companion asset (`close,return,corr`, `corr_window`), session `hour_start`/`hour_end`/`tz`/`day_of_week`|`lseData.dataset` (`POST` for nested structured inputs)|
|`/v3/options/chain`|`GET`|Account key|US options chain (`underlying`, `type`, `expiry`, `strike`, `strike_min/max`, `min_dte/max_dte`)|`lseData.optionsChain`|
|`/v3/options/flow`|`GET`|Account key|US options flow (`underlying`, `type`, `min_premium`, `expiry`, `from`, `to`, `order`)|`lseData.optionsFlow`|
|`/v3/macro` & `/v3/macro/series`|`GET`|Any key / Account key|Macro & sovereign yield series catalogue (`kind=observation\|release\|yield`, `country`, `q`) and time series rows|`lseData.macro`|
|`/v3/reference`, `/preview`, `/export`|`GET`|Any key / Account key|18 reference datasets (`company_profiles`, `financial_reports`, `insider_trades`, `dividends`, `splits`, `earnings_calendar`, `economic_calendar`, `cot`, fundamentals/screener)|`lseData.reference`|
|`/v3/catalogue`, `/v3/tables`, `/v3/photo/*`, `/v3/macro/chart/export`|`GET`|Any key / Account key|Archive directory, table sizes, logos, multi-series chart export|Documented; covered by `markets`/`pairs`/`overview`/`macro`|

### Surface 2: Internal LSE SPA Backend (`https://api.londonstrategicedge.com/*`) — AUDITED, NOT BYPASSED

Live unauthenticated probes returned `401 {"error": "Unauthorized"}` on every PostgREST table, `/compute/*`, `/exchange-catalog`, `/iso`, and `401 {"detail":"missing x-api-key"}` on `/vault/*`.

- **SPA PostgREST & RPCs:** `site_symbols`, `site_prices`, `rpc/site_search`, `rpc/site_resolve`, `rpc/site_last`, `rpc/site_candles`, `rpc/site_candles_packed`, `rpc/site_ticks`, `stock_screener`, `stock_fundamentals`, `z_financial_reports`, `z_company_profiles`, `z_insider_trades`, `z_company_calendar`, `z_bonds`, `z_country_economics`, `economic_calender`, `news_articles`, `ship_stats`, `ship_positions`, `chokepoint_traffic`. The web SPA injects an internal frontend `x-api-key` and Firebase JWTs (`Authorization: Bearer`) on user-scoped tables. Vertex **never** extracts, embeds, or reuses LSE's internal SPA key; equivalent data is accessed legally through Surface 1 (`/v3/*`) with the operator's own `LSE_API_KEY`.
- **Online Backtesting (`Backtesting-fPtUB9cw.js` + `index-CrBqpNsG.js`):** LSE's Strategy Builder and Manual Replay execute **client-side** over OHLCV candles; backend routes (`POST /terminal_backtest`, `POST /terminal_backtest_trade`, `POST /backtest_reports`, `GET /api/session/{id}/trades|count`) are Firebase-authenticated session storage/sharing tables, not a public backtest execution engine. Vertex's `lseData.backtest` sources OHLCV candles from `/v3/export?format=csv` and executes Vertex's deterministic `runInstantBacktest` engine (SMA cross, Donchian breakout, Wilder RSI mean reversion) server-side in memory.
- **Server-side Quant Compute (`POST /compute/*`):** REA uncovered 6 SPA compute endpoints (`var`, `kelly`, `drawdown`, `correlation`, `efficient-frontier`, `factor-investing`), all gated behind the internal SPA key (`401`). Five of the six are already implemented deterministically in Vertex Quant Lab (PR #505); `lseData.factorModel` adds the sixth (`factor-investing`) deterministically in strict TypeScript (`lse-factor-model.ts`) with zero external key dependency.

### Surface 3: Exchange L2/L3 & WebSocket Feeds — AUTH-GATED (PAID PLANS)

- `https://cme.londonstrategicedge.com/v1/symbols?level=3` returned `401 {"code":"key-unknown","message":"send a valid API key"}`.
- Streaming hosts discovered: `wss://data-ws.londonstrategicedge.com`, `wss://london-ws.londonstrategicedge.com`, `wss://cme.londonstrategicedge.com/v1/stream`, `wss://nasdaq.londonstrategicedge.com/v1/stream`. Documented here; out of scope for stateless Cloudflare Worker oRPC procedures.

### Surface 4: Retired Legacy Hosts — SKIPPED

- `https://data-api.londonstrategicedge.com/*` returned `410 Gone` (`{"detail":"Look at the new documentation: https://londonstrategicedge.com/docs/api","status":410}`).
- `/v3/jobs/{id}` async export jobs are retired (`404 export-unknown`).

## Architecture and safety controls

1. **Configuration & Fail-Closed Production Validation (`packages/config/src/server.ts`, `.env.example`):**
   - `LSE_API_BASE_URL`: optional HTTPS URL (`tailnetServiceUrl("LSE_API_BASE_URL")` enforces HTTPS and rejects embedded `username`/`password`, query strings, and fragments in all environments; defaults to `https://download.londonstrategicedge.com`). `resolveLseDataConfig` enforces `https:` by default (matching `resolveQuantDataConfig`) and permits exact loopback `http:` (`127.0.0.1`, `localhost`, `[::1]`) only via an explicit test-only option.
   - `LSE_API_KEY`: optional printable-ASCII secret (`/^[\x21-\x7e]+$/`, bounded 8–512 chars, no whitespace); never logged, never echoed in errors, never placed in URL query strings, never exposed in `toClientEnv`.
2. **Workerd-Safe Port & Adapter (`packages/api/src/server/lse-data-port.ts`, `lse-data-client.ts`):**
   - `LseDataPort` isolates all upstream HTTP details behind a narrow read-only interface; all server-only code stays behind `@darkfactory/api/server` (guarded by `unsupported.ts`).
   - Reuses `effect-pipeline.ts` (`withAbortTimeoutEffect`, `fetchWithSignalEffect`, `readCappedBodyEffect`, `parseJsonEffect`), `bounded-wait.ts` (`waitAtMost`), and `@darkfactory/state/provider-gate` (`ProviderGateState`) with a time-leased `TurnWaiter` pacer (default 60 req/min matching Free plan, workerd-safe against aborted request contexts).
   - Config-keyed client memoization (mirroring `quantDataClientFor`) ensures key rotation takes effect cleanly without stale credentials.
   - **Scoped cooldown discipline:** `429 calls-exhausted` triggers `ProviderGateState` rate-limit cooldown (`Retry-After` / `retry_after`, capped 1–3600 s). Only `401` (`key-missing`, `key-unknown`) and key-wide `403` (`plan-ended`, `key-withheld`) trip the shared `AUTH_FAILED` cooldown (300 s). Per-query `403` refusals (`history-limit`, `plan-required`, `market-not-in-plan`, `level-required`, `account-required`) return typed `FORBIDDEN` immediately without tripping the global auth gate.
   - **Complete HTTP status & security mapping:** `redirect: "manual"` treats any `3xx` as `BAD_GATEWAY` without following or logging `Location`; `404` maps to `NOT_FOUND`; `400`/`413` map to `BAD_REQUEST`; `429` maps to `TOO_MANY_REQUESTS`; `5xx` and non-JSON error bodies map to `BAD_GATEWAY` with generic safe messages (never echoing raw upstream payloads). Strict regex validation on all query/path identifiers (`market`, `symbol`, `dataset`, `timeframe`) prevents path traversal.
   - Bounded 200-entry TTL cache stores only settled plain values (never pending promises or errors); `ttlMs: 0` bypasses cache. 15 s abort timeout; 2 MiB JSON / 4 MiB CSV byte caps.
3. **Strict RFC 4180 CSV & OHLCV Parser (`packages/api/src/server/lse-data-csv.ts`):**
   - Strips UTF-8 BOM, handles `\r\n` and `\n`, parses quoted fields with embedded commas, escaped `""`, and embedded newlines; rejects unclosed quotes or ragged row widths as `BAD_GATEWAY`.
   - Enforces max-row cap (50,000 rows) and max-column cap (64 columns) in addition to the 4 MiB byte cap.
   - Normalizes OHLCV header names case-insensitively (`timestamp`/`date`/`datetime`/`time`, `open`/`high`/`low`/`close`/`volume`), converts timestamps to finite strictly ascending epoch milliseconds, rejects `open/high/low/close <= 0`, `volume < 0`, `high < max(open, close)`, `low > min(open, close)`, or non-monotonic timestamps as `BAD_GATEWAY`. Header-only empty CSVs yield `bars: []` for `lseData.candles` and `BAD_REQUEST` for `lseData.backtest`.
4. **Stateless Backtest & Deterministic Factor Model (`lseData.backtest`, `lse-factor-model.ts`):**
   - `lseData.backtest` is purely stateless and in-memory: it fetches LSE CSV candles, validates OHLCV columns, calls `runInstantBacktest` and `downsampleIndexes(size, INSTANT_BACKTEST_EQUITY_MAX_POINTS)` (`2000` points) directly from `instant-backtest-engine.ts`, reuses `InstantBacktestStatsSchema`, catches `InstantBacktestInputError` as `BAD_REQUEST`, and **never** writes to Postgres or enqueues Nautilus comparison runs.
   - `lseData.factorModel` (`packages/api/src/server/lse-factor-model.ts`) implements LSE's `/compute/factor-investing` portfolio factor-tilt model deterministically (zero external key required):
     - Inputs (all percentages in `%` matching LSE's `/compute/factor-investing` contract, bounded to 1–20 factors): `marketReturn`, `marketVol` (`> 0`), `riskFreeRate`, and `factors[]` (`name`, `premium`, `vol >= 0`, `tilt` in `[-3, 3]`, optional `correlation` with market in `[-1, 1]` defaulting to `0`).
     - Formulas:
       - Per-factor excess contribution: $\Delta r_i = \text{tilt}_i \cdot \text{premium}_i$; total excess return $E_{\text{excess}} = \sum_i \Delta r_i$.
       - Portfolio expected return: $R_p = R_m + E_{\text{excess}}$.
       - Active variance (tracking error squared, assuming orthogonal factor tilts): $\text{TE}^2 = \sum_i (\text{tilt}_i \cdot \sigma_i)^2$, $\text{TE} = \sqrt{\text{TE}^2}$.
       - Orthogonal PSD check: for factors with $\sigma_i > 0$, require $\sum_i \rho_i^2 \le 1$ (else `BAD_REQUEST`). Portfolio variance with market-factor correlations $\rho_i$: $\sigma_p^2 = \sigma_m^2 + \text{TE}^2 + 2 \sigma_m \sum_i \rho_i \cdot \text{tilt}_i \cdot \sigma_i$, clamping tiny IEEE 754 negative rounding noise around exact hedges (`[-1e-12, 0)`) to `0`.
       - Portfolio volatility $\sigma_p = \sqrt{\sigma_p^2}$, Sharpe ratio $(R_p - R_f) / \sigma_p$ (`null` if $\sigma_p === 0$), Information ratio $E_{\text{excess}} / \text{TE}$ (`null` if $\text{TE} === 0$).
5. **oRPC Surface, Context Wiring & Access Boundaries:**
   - **Contracts (`packages/api/src/contracts/lse-data.ts`):** `.strict()` Zod schemas with explicit array/string/cell caps (max 64 columns, scalar cell union `string | number | boolean | null`, bounded row limits) and full error map (`UNAUTHORIZED`, `FORBIDDEN`, `NOT_CONFIGURED`, `NOT_FOUND`, `BAD_REQUEST`, `TOO_MANY_REQUESTS`, `BAD_GATEWAY`).
   - **Wiring:** `packages/api/src/contract.ts` (`lseData`), `packages/api/src/server/context.ts` (`lseData?: LseDataConfig | null`, `lseDataPort?: LseDataPort | null`), `packages/api/src/server/router.ts` (`lseData: lseDataRouter`), `packages/api/src/server/index.ts` (re-export `resolveLseDataConfig`, `LseDataConfig`, `LseDataPort`), `apps/web/src/app/api/orpc/[...rest]/route.ts` (wire `resolveLseDataConfig(env.LSE_API_BASE_URL, env.LSE_API_KEY)`), and regenerated `packages/api/openapi.json`.
   - **Access control:** All 15 procedures require `requireOperator`. `"lseData"` is added to `AGENT_API_KEY_PROCEDURE_ROOTS` (`handler.ts`, plus `agent-api-keys.test.ts`), and all 15 stateless read-only `lseData.*` procedures (12 `GET` + 3 stateless `POST` tools, consistent with `masterRules.search` and `semanticTerms.query`) are added to `AGENT_API_KEY_READ_PROCEDURES` (`operator-access.ts`). `agentViewerReadOnlyInterceptor` auto-allows the 12 `GET` procedures (recorded in `agent-viewer.test.ts`) and keeps the 3 `POST` tools blocked for read-only agent viewers consistently with `instantBacktest.run`.
   - **100% coverage decomposition:** Pure modules (`lse-data-csv.ts`, `lse-factor-model.ts`, `lse-data-client.ts`, `lse-data.ts`, type-only `lse-data-port.ts`) ensure every new file reaches 100% statements, branches, functions, and lines with zero regressions on touched baseline files.
6. **Setup for live data:**
   - Obtain a free personal API key at `https://londonstrategicedge.com/data` and set `LSE_API_KEY` in the server environment. No paid subscription is required for the 10 included markets, 10-year history, macro series, options chains/flow, and 18 reference collections.

## EGM plan review

Because the `egm@egm` plugin is not installed in this Boat cloud sandbox, plan and diff reviews follow the EGM rubric explicitly with fresh-context subagents (scope, safety, auth/licence boundaries, contract schemas, rate-limit/timeout hygiene, 100% coverage, and visual checks).

- **Plan Review Round 1 (fresh-context Goldfish reviewer):** 14 `PROPOSE FIX` findings (4 P1, 7 P2, 3 P3), 0 `CONTEST`, 0 `DECLINE`, 0 `ESCALATE`. Auto-accepted all 14 fixes into this document and both SVGs:
  - P1s resolved: added `AGENT_API_KEY_READ_PROCEDURES` allowlist plan, fail-closed production HTTPS/no-URL-secrets enforcement on `LSE_API_BASE_URL` + printable-ASCII `LSE_API_KEY`, switched unconfigured error to Vertex's standard `NOT_CONFIGURED` (503), and specified `runInstantBacktest` epoch-ms/monotonic/positive OHLCV preconditions + `InstantBacktestInputError -> BAD_REQUEST` + 2000-point equity downsampling.
  - P2s resolved: scoped `403` refusals out of global `AUTH_FAILED` cooldown, reused `effect-pipeline.ts`/`bounded-wait.ts`/`ProviderGateState` time-leased pacer + config-keyed memoization, listed full `ApiContext`/route/server-export/OpenAPI touchpoints, bounded `.strict()` tabular/scalar Zod schemas, specified RFC 4180 CSV parser edge cases + caps, defined exact `lseData.factorModel` formulas & zero/PSD guards, mapped `404`/`3xx`/non-JSON/path-traversal safely, and fixed all 6 SVG text collisions/overflows.
  - P3s resolved: explicitly forbade DB/Nautilus queue side effects in `lseData.backtest`, documented `lseData.dataset` `POST`/agent-viewer rationale, planned 100% branch-coverage decomposition, updated Row 2 badge to `V3 + LOCAL MATH`, and replaced uncalibrated SVG progress bars with clean quota cards.

## Acceptance check

- Verified REA endpoint map saved in this design doc with live unauthenticated probe receipts for all 4 LSE surfaces.
- Contracts, port, CSV parser, factor model, HTTP adapter, oRPC handlers, OpenAPI spec, and config schema implemented in strict TypeScript with 100% statements/branches/functions/lines coverage on every new file.
- Live read-only probe via `createLseDataClient` against `https://download.londonstrategicedge.com/v3/health` verifies real upstream `401 key-unknown` typed refusal handling (and unauthenticated probes verified `401 key-missing`).
- `bun run verify:prepush` passes, fresh-context exact-head diff review has 0 open findings, PR passes required `ci-gate` with dark before-vs-after visual at top, and merges cleanly.

## Verification

- **Unit & contract coverage (100% on every new file):** `pnpm --filter @darkfactory/api exec vitest run src/lse-data.test.ts src/contracts/lse-data.contract.test.ts src/server/lse-data-csv.test.ts src/server/lse-factor-model.test.ts src/server/lse-data-client.test.ts --coverage` passed 29/29 tests with **100% statements (772/772), 100% branches (512/512), 100% functions (96/96), and 100% lines (733/733)** across `contracts/lse-data.ts`, `server/lse-data-csv.ts`, `server/lse-factor-model.ts`, `server/lse-data-client.ts`, and `server/lse-data.ts`.
- **Config & access gates:** `packages/config/src/server.test.ts` (123/123), `packages/api/src/agent-api-keys.test.ts`, and `packages/api/src/agent-viewer.test.ts` all pass.
- **Live read-only upstream probe (2026-12-06):** `createLseDataClient` probed real `https://download.londonstrategicedge.com/v3/health` with a fictional probe key and returned typed `{"code":"key-unknown","kind":"auth_failed","status":401,"retryAfterSeconds":300}` without echoing the key, followed by immediate `{"code":"auth-cooldown","kind":"auth_failed","status":401}` on the second call. Unauthenticated probes returned `401 key-missing` on `/v3/*`, `401 Unauthorized` on `api.londonstrategicedge.com/*`, `401 key-unknown` on `cme.londonstrategicedge.com/v1/symbols`, and `410 Gone` on `data-api.londonstrategicedge.com/*`.
- **Pre-push & repository gates:** `bun run verify:core`, `bun run test:unit`, `bun run test:contract` (64 files, 697 tests), `bun run test:operations` (169 files, 3,728 tests), `bun run test:json-data` (15/15), and `node scripts/public-names.ts` (`clean`) all passed. Both dark SVG infographics rendered cleanly in headless Chrome (`1200x660` and `1200x540`).
