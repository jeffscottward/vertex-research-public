# Design Plan: Vertex `/markets` Main Tickers & Futures Market Health Board

![Before vs After Mockup (MOCK)](./before-after-mock.png)

> **MOCK notice:** The graphic above uses illustrative sample prices and is labeled `MOCK`. Under `vertex-history /bars` (which returns cached historical bars without `marketDataType: "live"`), v1 emits `IBKR Delayed`, `Yahoo Delayed`, and `Unavailable` only; `IBKR Live` is reserved in the contract and UI for a future live-entitled `MarketHealthQuoteProvider`.

## Goal

Add a read-only **Market Health — Main Tickers & Futures** dashboard board to `/markets` so traders can scan index futures, index ETFs, and cross-asset macro tickers in one view, with honest data-source freshness states and direct click-through links to `/charts` and `/stock/<SYMBOL>`.

## Scope

### In scope

1. **oRPC contract (`packages/api/src/contracts/market-health.ts`)**:
   - `marketHealth.snapshot` (`GET /market-health/snapshot`, `z.strictObject({})` input, `AGENT_OPS_API_ERRORS`, `.use(requireOperator)`).
   - Registered in `packages/api/src/contract.ts`, `packages/api/src/index.ts`, and `packages/api/src/server/router.ts`.
   - Returns `generatedAt` (`z.iso.datetime()`) and `tickers[]` for 13 core market-health tickers:
     - **Index Futures (CME / CBOT):** `ES` (`CME`), `NQ` (`CME`), `RTY` (`CME`), `YM` (`CBOT`).
     - **Index ETFs:** `SPY`, `QQQ`, `IWM`, `DIA`.
     - **Volatility & Cross-Asset Macro:** `VIX` (CBOE Volatility Index), `GC` (`COMEX`), `CL` (`NYMEX`), `DXY` (US Dollar Index, `DX-Y.NYB` only — never silently substituted with `UUP`), `TNX` (10Y Treasury Yield, Yahoo `^TNX`).
   - Strict Zod boundaries (`z.strictObject`) with `.superRefine` invariants:
     - `status === "unavailable"` ⇔ `lastPrice === null && source === null && sparkline.length === 0`.
     - `yahoo_delayed` ⇒ `source === "yahoo"`.
     - `ibkr_live` / `ibkr_delayed` ⇒ `source === "ibkr"`.
     - `href` is a nullable relative portal path (`/charts?...` for futures, `/stock/<SYMBOL>` for ETFs, `null` for `VIX`/`DXY`/`TNX`).
2. **Backend service & provider port (`packages/api/src/server/market-health.ts`)**:
   - Exposes `MarketHealthQuoteProvider` port so future live feeds (IBKR CME L1, QuantPad Live) plug in with zero UI rewrite.
   - IBKR first via `loadMergedBars` (`packages/api/src/server/merged-bars.ts`) respecting `IBKR_PACING` (`2 req / 60s`), `LIVE_HISTORY_TIMEOUT_MS`, `FUTURES_EXCHANGE` (`CME`/`CBOT`/`COMEX`/`NYMEX`), and `useRTH: false` for 24h `CONTFUT`.
   - Yahoo Finance second via `fetchBoundedJson` with `encodeURIComponent(yahooSymbol)` and a strict Zod schema over `meta` (`regularMarketPrice`, `chartPreviousClose`/`previousClose`, `regularMarketDayHigh/Low`, `regularMarketTime`) + closes.
   - Honest freshness: `vertex-history /bars` emits `ibkr_delayed` (never fake `ibkr_live`); Yahoo emits `yahoo_delayed`; missing/non-positive prices emit `unavailable` with `null` price/change/range/asOf/source and `[]` sparkline.
   - Per-isolate 60 s TTL cache using plain data only (no shared promises, workerd-safe). Zero JSON data files (Rule 13).
3. **`/charts` deep-link support (`packages/api/src/contracts/market-data.ts`, `apps/web/src/features/charts/symbol-param.ts`, `apps/web/src/components/portal/charts-workspace.tsx`)**:
   - Export `MarketExchangeSchema` from `packages/api/src/contracts/market-data.ts`.
   - Support validated `?secType=CONTFUT&exchange=<EXCH>` in `formFromUrl`, update `pushChartUrl` to clear `secType`/`exchange` for `STK` and preserve for `CONTFUT`, and add `CBOT`, `COMEX`, `NYMEX` to `DEFAULT_EXCHANGES`.
4. **Frontend UI (`apps/web/src/components/portal/market-health-board.tsx`, `market-health-client.ts`, `market-context-page.tsx`)**:
   - Rendered at the top of `/markets` inside `MarketContextPage`, wired to `refreshSignal`, `onBusyChange`, and `onStatusChange` (mapping delayed-only responses to `"stale"`, partial unavailable to `"partial"`, all unavailable to `"error"`, and live-only to `"ready"` so the `/markets` header never says `"Live"` over delayed quotes).
   - Single semantic `<Link prefetch={false}>` per linked card (`min-h-11 min-w-11`, `focus-visible:ring-2`, no hover jump, `tabular-nums`, `min-w-0`, `motion-safe:` skeletons, `aria-hidden="true"` sparkline SVG + `sr-only` trend summary, `OperatorAccessRequired` on `FORBIDDEN`).
5. **Docs**: Update `docs/data-sources-and-platform-roles.md` source-order table with `market-health.ts`.

### Out of scope

- Order placement, arming, execution, or risk-path edits; new paid vendor subscriptions; JSON data files; QuantVPS deploy during market hours (07:00–16:00 ET).

## Resolution Summary (EGM Auto-Accept)

- Accepted all 8 `PROPOSE FIX` findings (auth/errors/wiring, strict Zod + invariants, `YM`=`CBOT`, `merged-bars.ts` pacing + 60 s cache, `TNX` Yahoo-only + `fetchBoundedJson`, zero-coercion + `"stale"` header status, `/charts` `pushChartUrl` + `MarketExchangeSchema` + `DEFAULT_EXCHANGES`, A11y + 100% coverage on edited files + docs update).
- Accepted `DECLINE` on silent `DXY`→`UUP` substitution (`DXY` returns `unavailable` when `DX-Y.NYB` fails) and `DECLINE` on linking `VIX`/`DXY`/`TNX` to `/charts` or `/stock`.
- Resolved `CONTEST` on `ibkr_live`: v1 emits `ibkr_delayed` for `vertex-history /bars` and keeps `ibkr_live` reserved for a verified live-entitled provider on `MarketHealthQuoteProvider`.
