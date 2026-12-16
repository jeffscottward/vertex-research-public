# Plan: Unblock Go-Live JEV=none, gex_missing, and LATE_ENTRY_NOT_TESTED Deadlocks

![Before vs after: Go-Live execution gate deadlock fixes](./before-after.png)

- **Card:** `vertex-golive-gate-deadlock-fix`
- **Owner decision:** 2026-12-15, owner Discord message (private) ("Do the fixes")
- **Requirement class:** Core gate behavior (execution pre-check and draft generation); no new capability or database migration
- **Review record:** [goldfish_review_report.md](./goldfish_review_report.md) (consolidated review, auto-accept applied)

## Glossary

- **JEV (TypeSafe JEV):** External read-only decision model that returns a directional research stance (`BULLISH`, `NEUTRAL`, `BEARISH`) from public daily price bars. It never receives account data, positions, Net Liquidation Value (NLV), or secrets.
- **GEX (Dealer Gamma Exposure):** Estimated dealer gamma wall strikes (`callWall`, `putWall`) and gamma flip level stored in Postgres (`flow_gex`) for collected index tickers (`SPY`, `SPX`, `QQQ`, `NDX`).
- **Net drift:** Cumulative intraday net call and put options premium flow (`flow_net_drift`) for collected index tickers (`SPY`, `SPX`, `QQQ`, `NDX`).
- **Go-Live draft queue:** Daily proposed defined-risk option drafts generated for the approved allocation plan (`funded-lower-bar-pie`), sized against 4 plan caps (sleeve budget, per-name cap, open-risk cap, max positions) and reviewed by the owner before execution through the Nautilus execution node on QuantVPS.
- **`last_day` and `trading_day`:** `trading_day` is the NYSE session for which drafts are collected; `last_day` is the previous NYSE trading day (the last completed daily bar).

## Files Touched

- **`packages/api`:**
  - Modify: `src/contracts/vertex-orders.ts`, `openapi.json`
  - Modify: `src/server/handler.ts`, `src/agent-api-keys.test.ts`
  - Modify: `src/server/jev-verdict.ts`, `src/jev-verdict.test.ts`
  - Modify: `src/server/final-order-gate.ts`, `src/server/final-order-gate-drift.ts`, `src/final-order-gate.test.ts`, `src/final-order-gate-drift.test.ts`
  - Modify: `src/server/golive-drafts.ts`, `src/golive-drafts-server.test.ts`
  - Modify: `src/server/vertex-orders.ts`, `src/vertex-orders.test.ts`
- **`apps/web`:**
  - Create: `src/components/portal/final-gate-model.ts`
  - Modify: `src/components/portal/final-gate-panel.tsx`, `src/components/portal/vertical-ticket.test.tsx`
  - Modify: `src/components/portal/golive-draft-queue-model.ts`, `src/components/portal/golive-draft-queue-model.test.ts`
  - Modify: `src/components/portal/golive-draft-queue.tsx`, `src/components/portal/golive-draft-queue.test.tsx`
- **`scripts` and root:**
  - Create: `scripts/jev/refresh-active.ts`, `scripts/jev/refresh-active.test.ts`, `scripts/vertex-jev-refresh-tick.ts`
  - Modify: `package.json` (add `"vertex:jev:tick"`)
- **`infra/jev-verdict` (rig user systemd units):**
  - Create: `infra/jev-verdict/vertex-jev-refresh.service`, `infra/jev-verdict/vertex-jev-refresh.timer`, `infra/jev-verdict/vertex-jev-refresh-run`, `infra/jev-verdict/units.test.ts`
- **`services/research`:**
  - Modify: `services/research/golive/generator.py`, `services/research/tests/test_golive_generator.py`
- **`docs`:**
  - Modify: `docs/vertex-rebuild/golive-draft-queue.md`

## Problem

On 2026-12-15, all 4 proposed drafts of `funded-lower-bar-pie` failed closed before the owner could approve them:

1. **`JEV = none` (4 of 4 drafts):** `evaluateFinalOrderGate` denies opening orders without a fresh JEV verdict (`<= 60 min`). Only manual clicks on `/charts` call `jevVerdict.refresh`, so cached verdicts are `none` after server restarts or after 60 minutes.
2. **`gex_missing` on non-index symbols (`USO`, `TLT`, `GLD`, `XLF`, single stocks):** `readFinalGateNetDrift` returns `gex_missing` and `drift_missing` for every symbol outside `SPY`, `SPX`, `QQQ`, and `NDX`. `evaluateFinalOrderGate` denies every `no-data` read, blocking non-index drafts permanently.
3. **`LATE_ENTRY_NOT_TESTED` monthly window deadlock (4 of 4 drafts):** `services/research/golive/generator.py` emits `signal_today` only on trading day 1 of the month. On days 2 through 21, it emits `model_holds_account_does_not` with stale first-of-month strikes and expiries (including spreads 3 trading days from expiry), triggering `LATE_ENTRY_NOT_TESTED`.

## Out of Scope

- Arming the Nautilus execution node or placing live orders.
- Changing the 2% max-loss gate, defined-risk options rule, no-shares rule, or premium caps.
- Deploying `vertex-web` to QuantVPS during market hours (file an off-hours `risk service-deploy` follow-up card after merge if needed).

## Design

### 1. Automatic and Scheduled JEV Verdict Refresh

1. **Server helper with single-flight coalescing (`packages/api/src/server/jev-verdict.ts`):**
   - Export `ensureFreshJevVerdicts(symbols: readonly string[], context: Pick<ApiContext, "jev" | "marketHistory" | "repositories" | "scheduleDatabaseTask">, options?: Readonly<{ logVerdict?: boolean }>): Promise<void>`.
   - Validate and normalize each symbol with `JevVerdictInputSchema.safeParse`; deduplicate valid symbols in deterministic order.
   - Return immediately when no valid symbols remain, or when `context.jev` or `context.marketHistory` is null or undefined.
   - Keep a per-symbol `inFlightRefreshes: Map<string, Promise<JevVerdictOutput>>` cleared in `finally` (and reset in `setJevVerdictForTesting`). Concurrent calls for the same symbol await the running promise instead of reading `state: "none"` while a refresh is in flight.
   - For each unique symbol whose cached `readCachedJevVerdict(symbol).state !== "fresh"`, run or join its refresh via `Promise.allSettled`.
   - **Privacy boundary:** `refreshJevVerdict` sends only `JEV_PUBLIC_FIELDS` derived from public daily bars. Account IDs, positions, NLV, orders, and secrets never reach JEV.
   - **Throttles and logging:** `refreshJevVerdict` enforces `JEV_MIN_INTERVAL_SECONDS` (1800 s), `JEV_MAX_CALLS_PER_HOUR` (12), and the 60 s pre-JEV cooldown. Pass `logVerdict: verdictLogWriter(context)` only when `options?.logVerdict !== false` (never after the request DB scope is released).

2. **Narrow on-demand trigger boundaries:**
   - **`goLiveDrafts.queue` (`packages/api/src/server/golive-drafts.ts`):** Only when `!forKey && context.callerCanWrite === true && dependencies.jevVerdict === undefined` (operator browser session, never API keys or read-only Agent Viewers). After `releaseDbBeforeExternal`, call `ensureFreshJevVerdicts(activeSymbols, context, { logVerdict: false })` in parallel with live quotes, account, and node reads, where `activeSymbols` are unique symbols of `proposed` and `approved` entry drafts. Passing `logVerdict: false` avoids touching the closed request DB scope; the scheduled timer and `jevVerdict.refresh` persist `jev_verdict_log`.
   - **`goLiveDrafts.approve` (`packages/api/src/server/golive-drafts.ts`):** Only when `dependencies.jevVerdict === undefined`, refresh only the single target draft's symbol if missing or stale (`logVerdict: true`; cache hit in 0 ms when already warm).
   - **`goLiveDrafts.reject` and `goLiveDrafts.collect`:** Never trigger JEV refreshes (`reject` needs no verdict; `collect` avoids holding DB slots or exceeding its 30 s client HTTP timeout). Keep `golive-drafts.ts` free of forbidden order-path identifiers (`golive-drafts-server.test.ts` static check).
   - **`vertex-orders.ts` (`finalGateFor`):** For non-risk-reducing orders when `!context.agentApiKeyPresented && context.callerCanWrite === true && deps().jevVerdict === undefined`, call `ensureFreshJevVerdicts([order.symbol], context)` before `evaluateFinalOrderGate` so live send and preview do not deadlock after a restart or 60-minute gap.

3. **API key allowlist (`packages/api/src/server/handler.ts`):**
   - Add `"jevVerdict.refresh"` to `AGENT_API_KEY_PROCEDURE_PATHS` and update `packages/api/src/agent-api-keys.test.ts`.
   - Do not add `jevVerdict.refresh` to `AGENT_API_KEY_READ_PROCEDURES`, so only an operator **write** API key can call it (read-only keys receive 403 `FORBIDDEN`). Keep `jevVerdict.get` session-only.

4. **Scheduled refresh tick (`scripts/jev/refresh-active.ts`, `scripts/vertex-jev-refresh-tick.ts`, `infra/jev-verdict/`):**
   - Add `"vertex:jev:tick": "bun --no-env-file scripts/vertex-jev-refresh-tick.ts"` to `package.json`.
   - Validate `VERTEX_ORIGIN` (plain `https:` or loopback `http:` only, `redirect: "error"`) and `VERTEX_AGENT_API_KEY` (redacted from all error output). Invalid args or missing/invalid env exit with code `2`.
   - Fetch `GET /api/orpc/goLiveDrafts/queue?data=${encodeURIComponent(JSON.stringify({ json: {} }))}` with `origin` and `x-api-key` headers (30 s timeout). Select unique active draft symbols, prioritizing `state === "proposed"` before `state === "approved"` (sorted alphabetically within each group), capped at `JEV_MAX_CALLS_PER_HOUR`.
   - With `--dry-run`, print the selected symbols and exit `0`. Otherwise, for each symbol, send `POST /api/orpc/jevVerdict/refresh` (`{ json: { symbol } }`, 65 s timeout) and print one status line (`<SYM> <state> refreshed=<bool> throttled=<bool>`). Continue across symbols if one symbol reports `lastFailure !== null`; exit `0` on transient HTTP 502/503/504 or network timeout (matching `scripts/flow/tick.ts`), exit `1` on HTTP 401/403, unexpected non-5xx HTTP error, or schema mismatch.
   - Add rig user systemd units in `infra/jev-verdict/` (`vertex-jev-refresh.service`, `vertex-jev-refresh.timer`, `vertex-jev-refresh-run`, `units.test.ts`), matching `infra/golive-drafts/` conventions (`~/.config/vertex/golive-drafts.env`, mode `0600` key file check exiting `64`, pinned mise bun check exiting `127`, `TimeoutStartSec=300`).
   - Schedule 10 explicit weekday `OnCalendar=` timestamps every 45 minutes (`08:45`, `09:30`, `10:15`, `11:00`, `11:45`, `12:30`, `13:15`, `14:00`, `14:45`, `15:30 America/New_York`, `Persistent=false`): `45 min > 30 min` min-interval and `< 60 min` stale limit, keeping 4 symbols at ~5.3 calls/hr (`< 12/hr`).

### 2. Explicit `not-applicable` State for Non-Index GEX / Net Drift

1. **Contract (`packages/api/src/contracts/vertex-orders.ts`):**
   - Extend `VertexFinalGateSchema.shape.netDriftRead` enum with `"not-applicable"`.
   - Regenerate `packages/api/openapi.json` via `bun run openapi:generate`.

2. **Gate reader (`packages/api/src/server/final-order-gate-drift.ts`):**
   - For any symbol outside `FLOW_INDEX_OPTION_TICKERS` (`SPY`, `SPX`, `QQQ`, `NDX`)—including `USO`, `TLT`, `GLD`, `SLV`, `IWM`, `DIA`, `XLF`, and single stocks—return `{ kind: "not-applicable" }`. (Note: `IWM` and `NVDA` in `FLOW_EXTRA_OPTION_TICKERS` do not have dealer GEX/net-drift collection in this reader today; non-index symbols return `not-applicable` off-hours as well because no intraday dealer flow feed exists for them.)
   - For `SPY`, `SPX`, `QQQ`, and `NDX`, preserve existing fail-closed behavior (off-hours, unconfigured storage, DB error, missing GEX, and missing or stale drift all deny).

3. **Gate evaluator (`packages/api/src/server/final-order-gate.ts`):**
   - Import `FLOW_INDEX_OPTION_TICKERS` directly from `../contracts/flow.ts` (single source of truth).
   - Extend `FinalGateNetDriftInput` with `Readonly<{ kind: "not-applicable" }>` and `FinalGateNetDriftRead` with `"not-applicable"`.
   - In `evaluateNetDrift(netDrift, orderSymbol, direction, now)`:
     - Normalize `const normalizedSymbol = orderSymbol.trim().toUpperCase()`.
     - When `netDrift` has `kind === "not-applicable"`:
       - If `normalizedSymbol === ""` or `COLLECTED_INDEX_TICKERS.has(normalizedSymbol)`, fail closed (`read: "no-data"`, reason: `Net drift + gamma validation cannot be marked not-applicable for collected index symbol ${normalizedSymbol || "(empty)"}`).
       - Otherwise return `{ direction: null, read: "not-applicable", reasons: [] }` so non-index orders continue through 2% max-loss, defined-risk, no-shares, and JEV checks.
     - Keep existing fail-closed behavior for `null`, `undefined`, and `{ drift, levels }`.

4. **Shared UI wording (`apps/web/src/components/portal/final-gate-model.ts`, `final-gate-panel.tsx`, `golive-draft-queue-model.ts`, `golive-draft-queue.tsx`):**
   - Export one pure `netDriftReadText(read, direction)` helper from `final-gate-model.ts` (zero React/I/O, reused by `final-gate-panel.tsx` and `golive-draft-queue-model.ts`):
     - `hold-A`: `"Hold A (price at wall, flow supports hold)"`
     - `break-risk`: `"Break risk (price at wall, flow pushes through)"`
     - `no-read`: `"No wall read (flow checked for opposing direction)"`
     - `no-data`: `"No data (feed missing, stale, or off-hours)"`
     - `not-applicable`: `"Not applicable (no dealer GEX/net-drift feed for non-index symbol; collected for SPY, SPX, QQQ, NDX)"`
     - `skipped`: `"Skipped (risk-reducing order)"`
     - `undefined`: `"Not reported by this server version"`
   - Render a `Net drift + GEX` row in `FinalGatePanel` (never displaying `"unknown"`).
   - Add `netDrift: string | null` to `GoLivePreCheckView` in `golive-draft-queue-model.ts` and render it in `golive-draft-queue.tsx` (`data-golive-precheck-net-drift=""`). Do not add `netDriftRead` to `unknownValueBlockers` (the server's `decision` and `PRECHECK_DENIED` already govern approval).
   - Update affected assertions in `final-order-gate-drift.test.ts`, `golive-draft-queue-model.test.ts`, `golive-draft-queue.test.tsx`, and `vertical-ticket.test.tsx`.

### 3. Monthly Entry-Window Refresh in Go-Live Draft Generator

1. **Monthly sleeve window refresh (`services/research/golive/generator.py`):**
   - Identify monthly sleeves (`portfolio.policy == "roll"` or `portfolio.cadence == "monthEnd"`).
   - **Two-pass collection:** First collect `(sleeve_key, symbol)` pairs that have a native `trade.entry_date == trading_day` trade (`signal_today`).
   - **Loser-close cutoff:** Compute 3 NYSE trading days before `trade.expiry` using `TradingCalendar(data.calendar).previous_trading_day` 3 times (matching `exitScheduleOf` in `golive-drafts-sizing.ts`).
   - For each open monthly model trade (`trade.entry_date <= last_day < trade.exit_date`):
     - **Skip rolling on exit day or duplicate:** If `trade.exit_date == trading_day` (for any `exit_reason`: `signal`, `ownerLoserCut`, `stale-iv`, `exitDte`) or `(sleeve_key, trade.symbol)` already has a native `signal_today` trade, keep it as `model_holds_account_does_not` (sort group `1`).
     - **Full entry, filter, and selection re-evaluation on `last_day`:**
       - For `frame == "daily"` sleeves (such as `vol-premium`), run `pf.leg_signals` on `data` and require `entries[-1]` to be `True` (verifying both `entry` conditions and `filters` such as `volRegime` on `last_day`).
       - For `frame == "monthly"` sleeves (such as `long-index` and `rotation`), append one synthetic next-month sentinel bar after `last_day` so `month_end_indices` includes `last_day`, then run `pf.leg_signals` and `pf._selection` (when `portfolio.select` is set) to verify `entry` conditions, `filters`, and top-N selection rank on `last_day`.
     - **When eligible (rules pass on `last_day`):**
       - Price one refreshed trade on `last_day` (`signal_index = len(data.bars[symbol].dates) - 1`) via `build_book` on `pending` using `al.hold_options(leg.definition["options"])` (enforcing `>= dteMin` and keeping the owner exit rule without re-enabling `profitTakePct`/`exitDte`).
       - If `build_book` skips the refreshed trade, or if `price_candidate` raises `NoChainError` solely because the rolled expiry is at the `high` DTE boundary (75 days after `trading_day`, `> 75` after `last_day`) before the 12:30 PM snapshot exists, fall back cleanly instead of aborting the batch: omit if `trading_day >= loser_close_day`, else keep original as `model_holds_account_does_not`.
       - Otherwise emit with `entryBasis = "signal_today"` (sort group `0`) and a dedicated refreshed-trade facts builder (never calling `_entry_facts` on a mid-month `frame="monthly"` bar, avoiding `NaN` lines, and keeping total lines `<= 14 < FACTS_MAX = 20` and each line `<= 200` chars).
     - **When ineligible (entry rule, filters, or selection fail on `last_day`):**
       - Do not roll into `signal_today`.
       - If `trading_day >= loser_close_day(trade.expiry)`, omit the stale expiring trade as past the entry cutoff.
       - Otherwise keep as `model_holds_account_does_not` (sort group `1`) with a fact explaining that entry rules or filters failed on `last_day`.
   - Non-monthly sleeves keep existing `signal_today` and `model_holds_account_does_not` behavior.
   - Server-side `notApprovableReasons` retains `LATE_ENTRY_NOT_TESTED` and the owner's `outsideTestedEntryRule` checkbox for remaining `model_holds_account_does_not` drafts (filter-failed held spreads and roll-day closing spreads). Live held-position caps remain enforced at send time by `golive-send-gate.ts`.

2. **Documentation (`docs/vertex-rebuild/golive-draft-queue.md`):**
   - Document automatic and scheduled JEV refresh, non-index `not-applicable` GEX/net-drift behavior, and monthly entry-window refresh rules.

## Acceptance Check

- Unit and contract tests prove:
  1. `ensureFreshJevVerdicts` (with single-flight coalescing), `goLiveDrafts.queue` (operator session only, never API key or Agent Viewer, no closed-DB logging), `goLiveDrafts.approve`, `vertex-orders.ts`, `handler.ts` (`jevVerdict.refresh` write-key allowlist), and `scripts/jev/refresh-active.ts` refresh missing or stale JEV verdicts for active Go-Live symbols while sending only public price features and respecting throttles.
  2. `readFinalGateNetDrift` and `evaluateFinalOrderGate` return explicit `netDriftRead: "not-applicable"` without denying non-index symbols (`USO`, `TLT`, `GLD`, `XLF`, `MSFT`), while preserving strict fail-closed GEX/net-drift checks on `SPY`, `SPX`, `QQQ`, and `NDX` (including rejecting forged `not-applicable` inputs on index tickers regardless of case/whitespace).
  3. `generator.py` rolls eligible monthly drafts into the current valid entry window (`signal_today`, fresh expiry `>= dteMin`, fresh strikes via `al.hold_options`), skips rolling when entry rules, filters, or selection fail on `last_day`, drops expiring spreads at or past the 3-trading-day loser-close cutoff, and keeps exit-day trades as `model_holds_account_does_not`.
  4. 2% max-loss, defined-risk, and no-shares gates remain strictly enforced; all touched TypeScript files maintain 100% coverage.
- `bun run verify:prepush`, `pytest services/research/tests/test_golive_generator.py`, and hosted PR `ci-gate` pass on the reviewed head.
