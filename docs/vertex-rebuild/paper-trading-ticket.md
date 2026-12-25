# LuxAlgo Gap P7: Isolated Paper Trading Ticket & Replay Trading

![Before vs After: Isolated Paper Trading Ticket & Replay Trading](./paper-trading-ticket-before-after.svg)

## Purpose and Scope

### Problem Statement

Vertex Research currently has two gaps in its simulated practice workflow:

1. On `/portfolio`, the existing `Vertex orders` tab (`vertexOrders.*`) shares a single surface between the Interactive Brokers (IBKR) live order bridge and an in-memory mock that resets on every server restart. There is no persistent PostgreSQL-backed paper account for practicing option entries, fills, closes, and P&L tracking.
2. On `/charts`, bar-by-bar replay (`BarReplayControls`) steps through historical candles but does not allow placing simulated paper option trades, marking positions bar by bar, or displaying replay entry/exit markers on the chart.

LuxAlgo Gap Phase 7 (`vertex-luxalgo-p7`) is the seventh of eight phases in the Vertex LuxAlgo feature-parity roadmap (P1–P8, with P1–P6 and P8 already live). On 2026-11-04 (owner Discord message, private), the owner approved all phases P1–P8 with P7 explicitly scoped to a **paper-only** account: no live orders, no trading-engine arming, and no changes to live risk settings or live order gates.

### Goals (Included in P7)

- Add a persistent, PostgreSQL-backed paper trading ledger (`vertex_paper_*` tables) structurally isolated from every live IBKR path.
- Add a dedicated `paperOrders.*` oRPC contract and server router enforcing defined-risk options rules, the 2% max-loss gate, the 6%/2% per-name premium caps, buying-power collateral checks, and two-step HMAC preview/confirm discipline on order submissions.
- Add a **Paper orders** tab (`?tab=paper`) on `/portfolio` with single-leg option tickets, debit/credit vertical spread tickets, working paper orders (simulate fill or cancel), open paper positions (one-click close), fill history, and confirmed paper-account reset.
- Add a **Trade (Paper)** drawer and **Bar-by-bar Replay Trading** panel on `/charts`, reusing the existing Black-Scholes pricer (`packages/api/src/options/options-chain-greeks.ts`) for deterministic modeled option marks during historical equity/ETF bar replay and plotting entry/exit markers on the chart without look-ahead bias.

### Non-Goals (Out of Scope)

- Live IBKR order routing, `vertexOrders.*` bridge wiring, or `nautilusArm.*` (the live trading-engine arming router).
- Share (`STK`) opening orders, naked short options, or ratio/calendar/multi-expiry spreads.
- Paid market-data subscriptions or live streaming option quotes inside the paper ledger.
- Equity-option replay trading on continuous futures (`CONTFUT`) charts.
- Automatic execution from scripts, alerts, or AI models. Every paper order requires explicit human submission in the browser.

## Isolation Boundary (Paper vs Live)

Paper trading stays structurally incapable of reaching the live IBKR bridge or altering live account state:

1. **Separate oRPC namespace:** All paper procedures live under `paperOrders.*` (`/api/orpc/paper-orders/*`). `vertexOrders.*` and `nautilusArm.*` are untouched.
2. **Zero live-gateway imports:** `packages/api/src/server/paper-orders.ts` does not import `createBridgeOrderGateway`, `nautilusArmRouter`, `VERTEX_ORDER_BRIDGE_URL`, `VERTEX_ORDER_BRIDGE_TOKEN`, `VERTEX_ORDERS_ENABLED`, or `VERTEX_ORDER_SUBMISSION`. A static unit test verifies these imports remain absent.
3. **Domain-separated confirmation tokens:** Order preview endpoints (`preview`, `comboPreview`) issue HMAC-SHA256 tokens signed with an injected `paperOrdersConfirmSecret` derived from `BETTER_AUTH_SECRET` (`paper-orders-confirm:${secret}`) only after verifying `secret.length >= 32` (fail-closed `NOT_CONFIGURED` otherwise). Action strings use `paper:order:` and `paper:combo:` prefixes so a paper token cannot validate against `vertexOrders.*` and a live token cannot validate against `paperOrders.*`.
4. **Database-level paper invariant:** Every table in the paper ledger includes `account_mode text NOT NULL DEFAULT 'paper'` with `CHECK (account_mode = 'paper')`. Every API response returns `identity: "paper"`.
5. **UI labeling:** Every paper surface displays a persistent banner stating `Paper account · Simulated PostgreSQL ledger (no IBKR connection)`. Replay trading displays `Replay simulation · Modeled Black-Scholes option marks (constant IV, r = 4.5%)`. On `/portfolio`, the `Paper orders` tab renders its paper banner directly at the top of the tab content, clearly separating it from the live IBKR monitor chrome.

## Trading Rules Enforced in Paper Mode

Paper trading enforces the owner's deterministic risk rules by importing pure functions from `packages/api/src/server/vertex-orders-rules.ts` (`evaluateOrder`, `evaluateOpeningCombo`, `evaluateCombo`, `daysToExpiry`, `sameContract`) and `packages/api/src/server/final-order-gate.ts` (`classifyStructure`, `isRiskReducing`) without modifying those files, plus paper-specific NLV and buying-power guards:

1. **Options only, defined risk:**
   - Single-leg opening order: `secType = "OPT"`, `side = "BUY"`, `right in ("C", "P")`, `orderType = "LMT"`, `limitPrice > 0`, `expiry` strictly after the current UTC date (`daysToExpiry >= 1`).
   - Single-leg closing order: `secType = "OPT"`, `side = "SELL"`, quantity `<=` held long paper contracts on the exact `(symbol, expiry, strike, right)` contract, permitted on expiry day (`daysToExpiry >= 0`).
   - Multi-leg opening order: 2-leg vertical spread (`debit-vertical` or `credit-vertical`) classified by `classifyStructure` (same expiry, same right, opposite sides, distinct strikes, ratio 1:1; `limitPrice > 0 && limitPrice < width` for debit verticals, `limitPrice < 0 && -limitPrice < width` for credit verticals).
   - Multi-leg closing order: exact reversal of held paper vertical legs (`isRiskReducing` returns true and `evaluateCombo` accepts).
   - Rejected structures: shares (`STK`), naked short options, ratio spreads, mixed expiries, zero limit prices, expired contracts.
2. **Hard 2% max-loss gate:**
   - For every opening order (single or combo, not risk-reducing), `paper-orders.ts` checks `netLiquidation > 0` and verifies `maxLoss <= 0.02 * netLiquidation` (where `maxLoss` comes from `classifyStructure`).
   - If paper `netLiquidation <= 0`, all opening orders are denied (explicitly enforced for both single and combo orders, since `evaluateOpeningCombo` alone does not reject `nlv <= 0`).
   - Risk-reducing closes always bypass the max-loss gate and premium caps so open risk can always be closed.
3. **Per-name premium caps (6% LEAPS / 2% short-dated):**
   - Uses `evaluateOrder` and `evaluateOpeningCombo` with `{ leapsMinDays: 365, leapsPct: 6, shortPct: 2 }`.
   - Total option premium in one underlying (open paper long-option premium + new debit) stays `<= 6%` of paper NLV; short-dated (`< 365` DTE) option premium in one underlying stays `<= 2%` of paper NLV.
4. **Advisory JEV verdict display:**
   - JEV is the local TypeSafe market-stance verdict cache (`packages/api/src/server/jev-verdict.ts`, returning `state: "fresh" | "stale" | "none"` and `stance: "BULLISH" | "NEUTRAL" | "BEARISH" | null`).
   - Paper previews call `readCachedJevVerdict(symbol)` and return `jevAdvisory: { state, stance }` as an informational badge in the review panel. Missing or stale JEV verdicts do not block paper practice or historical replay on arbitrary tickers.
5. **Two-step confirmation and cross-isolate replay guard:**
   - Order previews (`preview`, `comboPreview`) return `{ accepted, review, confirmToken, expiresAt }`. Only accepted reviews receive a `confirmToken` (120 s TTL).
   - Order submits (`submit`, `comboSubmit`) verify HMAC signature, user binding, exact order payload binding, and expiry, consume the nonce in-process, and persist the nonce as `order_ref` with a PostgreSQL `UNIQUE (order_ref)` constraint in `vertex_paper_orders` so replay across worker isolates is rejected atomically.
   - Cancel (`cancel`) and Reset (`reset`) are single-step POST endpoints paired with explicit browser confirmation dialogs (avoiding unnecessary 4-endpoint HMAC ceremony on zero-money simulated bookkeeping).
   - Per-isolate rate limits per user: 30 previews/min, 10 submits/min.

## Paper Ledger Behavior

- **Read-only status vs. lazy account provisioning:** `paperOrders.status` (`GET`) is strictly read-only and never inserts into PostgreSQL. When a user has no row in `vertex_paper_accounts`, `status` returns a virtual default paper account (`startingCash: 100000`, `cash: 100000`, `reservedCollateral: 0`, `buyingPower: 100000`, `openPositionValue: 0`, `netLiquidation: 100000`, `realizedPnl: 0`, `resetCount: 0`, empty lists). The database row is created lazily inside the first human-operator write transaction (`createOrder` or `resetAccount`).
- **Signed mark valuation and exact collateral math:**
  - Open positions in `vertex_paper_positions` store signed `quantity` (`> 0` for long contracts, `< 0` for short legs of a credit vertical) and positive `avgPrice` (for a 2-leg combo fill, leg prices are allocated deterministically so `sum(legQty * legAvgPrice * 100)` equals the exact net cash delta).
  - Signed mark value of a position is `quantity * avgPrice * 100` (positive for long options, negative for short option legs). Therefore `openPositionValue = sum(quantity * avgPrice * 100)` and `netLiquidation = cash + openPositionValue` is NLV-neutral at entry for both debit and credit structures.
  - **Credit vertical collateral:** Opening a credit vertical (`width = |shortStrike - longStrike|`, `credit = -limitPrice > 0`) credits `cash += credit * quantity * 100` AND adds `width * quantity * 100` to `reserved_collateral` on `vertex_paper_accounts`. Available buying power is `buyingPower = cash - reservedCollateral`, which decreases by exact max loss `(width - credit) * quantity * 100`. Closing the credit vertical debits the closing cost from `cash` and releases `width * quantity * 100` from `reserved_collateral`.
  - **Buying-power guard:** Opening a debit order requires `debitCost <= buyingPower`; opening a credit vertical requires `(width - credit) * quantity * 100 <= buyingPower`. Both `preview` and the atomic `fillOrder` transaction verify `buyingPower >= requiredAmount` (so multiple concurrent working orders cannot overdraw buying power when filled).
- **Working orders and simulated fills:**
  - Submitting a confirmed order inserts a `working` row in `vertex_paper_orders`. When `fillImmediately: true` is passed, the server inserts the order and runs the simulated fill inside one `withTransaction` block.
  - For any `working` order, the user may trigger **Simulate fill** (`paperOrders.fill`, defaulting to `limitPrice`) or **Cancel** (`paperOrders.cancel`).
  - A simulated fill records an immutable row in `vertex_paper_fills`, transitions the order to `filled`, updates `vertex_paper_positions` (weighted average price on add, realized P&L on reduction, deletes position row at quantity 0), updates `cash` and `reserved_collateral`, and rejects any fill that violates held-position close limits or available buying power.
- **Mark valuation label:** Persistent `/portfolio` paper positions are valued at entry (`avgPrice`) and labeled `Marked at entry · no live IBKR option feed`.
- **Account reset:** `paperOrders.reset` deletes the user's paper fills, positions, and orders inside one transaction, sets `cash = startingCash`, `starting_cash = startingCash` (`$1,000`–`$10,000,000`, default `$100,000`), `reserved_collateral = 0`, and increments `reset_count`.

## Bar-by-Bar Replay Paper Trading on `/charts`

- **Activation:** Available inside `/charts` whenever Bar Replay is active (`BarReplayControls`) on equity/ETF (`STK`) charts; continuous futures (`CONTFUT`) charts display a clear notice that option replay applies to equity/ETF charts. A **Trade (Paper)** button on the chart header toggles the persistent `PaperOrders` drawer pre-filled with the active chart symbol.
- **Modeled Black-Scholes option pricing (`packages/api/src/paper-replay.ts`):**
  - Reuses `blackScholes` from `packages/api/src/options/options-chain-greeks.ts` (`dividendYield: 0`, `rate: 0.045`, user-adjustable constant IV default `0.25`, range `0.05`–`2.00`), returning intrinsic payoff `max(0, spot - strike)` (call) or `max(0, strike - spot)` (put) when `timeYears <= 0`.
  - Vertical spread mark = `longLegMark - shortLegMark`.
- **Event-sourced deterministic replay ledger:**
  - Managed via `replayPaperReducer` lifted into `ChartsWorkspace` so markers feed `allMarkers` before `useBarReplayView`.
  - Resets cleanly whenever the chart `symbol` or `interval` changes.
  - Stores replay trades as an ordered event log (`openedAtBarTs`, optional `closedAtBarTs`) so stepping backward or seeking before an exit re-opens the trade and stepping before an entry removes it cleanly with zero look-ahead bias or cash drift.
  - Supports defined-risk structures: `long-call`, `long-put`, `bull-call-debit`, `bear-put-debit` (debit structures keep replay UX fast and unambiguous; credit verticals are available in the persistent Paper ticket).
  - Enforces the 2% max-loss gate and 6%/2% per-name premium caps against current replay equity, evaluating DTE against the current replay bar timestamp (not wall-clock time).
  - Updates modeled marks on every bar step and auto-settles positions at intrinsic value when remaining DTE reaches `0`.
- **Chart markers & handoff:**
  - `replayTradesToChartMarkers` produces `ReplayChartMarker` entries structurally compatible with `ChartMarker`, merged into `allMarkers`.
  - `Load into Paper ticket` populates the persistent `PaperOrders` drawer with the active symbol, a future expiry computed from today (`today + selectedDTE`, never an expired historical bar date), strikes, right, quantity, and modeled limit price.

## Access Control and Privacy

- **Roles & sessions:** Vertex distinguishes human `operator` sessions (listed in `VERTEX_OPERATOR_EMAILS`, `callerCanWrite = true`), read-only `agent-viewer` sessions (listed in `VERTEX_AGENT_VIEWER_EMAILS`, `callerCanWrite = false`, restricted by `agentViewerReadOnlyInterceptor` to GET/safe-read routes), and `x-api-key` agent calls (`agentApiKeyPresented = true`).
- `paperOrders.status` (`GET`): protected by `requireOperator` (accessible to human operators/owner and read-only `agent-viewer` for live verification). Strictly read-only.
- All `POST` `paperOrders.*` procedures (both previews and mutations): protected by `requireOperator` plus a dedicated `requirePaperWriter` middleware refusing `agentApiKeyPresented === true` and requiring `callerCanWrite === true`.
- Audit logging: every mutating action emits an application `SemanticEvent` (`vertex.paper_order.*`) via `context.events` recording `userId`, `identity: "paper"`, action, symbol/label, and outcome — never secrets or live account numbers.

## Alternatives Considered

1. **Adding a `mode: "paper"` branch inside `vertexOrders.*` vs. separate `paperOrders.*` namespace:** Rejected branching inside `vertexOrders.*` because any bug or misconfiguration in shared gateway selection could affect the live IBKR order path. A dedicated namespace with a static zero-bridge-import test makes live coupling structurally impossible.
2. **Extending the in-memory mock gateway or JSON file storage vs. PostgreSQL `vertex_paper_*` tables:** Rejected in-memory mocks (lose all paper positions and fills on server restart) and JSON files (prohibited by repository Golden Rule 13: no JSON data files). PostgreSQL gives atomic transactions, `CHECK (account_mode = 'paper')` invariants, and `UNIQUE (order_ref)` replay protection.
3. **Server-persisted replay sessions vs. client-side event-sourced replay reducer:** Chose client-side event-sourced replay state for zero latency during rapid bar stepping (1x–10x playback) and zero database write amplification, paired with a one-click handoff to the persistent PostgreSQL Paper ticket when the user wants to record a paper order.
4. **Live/delayed option chain feed vs. constant-IV European Black-Scholes marks in replay:** Historical option chain tick data requires a paid feed not currently subscribed and does not exist for arbitrary historical replay bars. Reusing `blackScholes` from `options-chain-greeks.ts` provides deterministic, zero-cost modeled marks with explicit UI disclosure.
5. **Requiring a fresh JEV verdict on paper orders vs. advisory-only JEV display:** Blocking paper orders on a fresh live JEV verdict would prevent practicing on tickers without a recent JEV run and makes no sense on historical replay dates. Displaying cached JEV stance as an advisory badge preserves visibility without breaking practice usability.

## Risks & Mitigations

- **Black-Scholes modeling divergence:** European constant-IV pricing ignores American early-assignment risk, dividends (`q = 0`), volatility skew, and bid-ask slippage. *Mitigation:* Display explicit `Modeled Black-Scholes option marks (constant IV, r = 4.5%)` copy in the replay panel and never present modeled marks as live IBKR quotes.
- **Concurrent order/fill/reset race conditions:** Rapid double-clicks or parallel tabs could attempt simultaneous fills or resets against the same account row. *Mitigation:* Execute `createOrder`, `fillOrder`, `cancelOrder`, and `resetAccount` inside PostgreSQL `withTransaction` blocks locking the user's `vertex_paper_accounts` row (`FOR UPDATE`), re-validating buying power and held positions inside the transaction, and enforcing `UNIQUE (order_ref)`.
- **Unbounded order/fill history growth:** Heavy practice could accumulate many rows over time. *Mitigation:* `paperOrders.status` returns the newest 100 orders and newest 100 fills ordered by `created_at DESC` / `filled_at DESC`, and `reset` clears history cleanly.
- **Per-isolate rate limiting:** In-memory rate limits are per Node/Worker isolate, matching `vertexOrders.*`. *Mitigation:* Combined with `UNIQUE (order_ref)` in PostgreSQL and authenticated human-operator-only access, per-isolate limits suffice for single-owner practice usage.

---

## Detailed Implementation Plan

### Target File Scope

| Action | File | Purpose |
| --- | --- | --- |
| Create | `packages/db/src/schema/paper-orders.ts` | Drizzle tables `vertex_paper_accounts`, `vertex_paper_orders`, `vertex_paper_positions`, `vertex_paper_fills` |
| Modify | `packages/db/src/schema/index.ts` | Export `paper-orders.ts` schema tables |
| Create | `packages/db/migrations/0106_vertex_paper_orders.sql` | Generated SQL migration + `vertex_research` role grants |
| Create | `packages/db/rollback/0106_vertex_paper_orders.down.sql` | Guarded rollback dropping the 4 paper tables |
| Modify | `packages/db/migrations/meta/_journal.json` | Updated by `pnpm db:generate` |
| Create | `packages/db/migrations/meta/0106_snapshot.json` | Generated by `pnpm db:generate` |
| Create | `packages/db/src/server/paper-orders.ts` | `PaperOrdersRepository` with atomic transactions |
| Create | `packages/db/src/server/paper-orders.test.ts` | 100% coverage unit tests for paper repository |
| Create | `packages/db/src/server/paper-orders-migration.test.ts` | Migration SQL, rollback, CHECK, and grant checks |
| Modify | `packages/db/src/server/repositories.ts` | Add optional `paperOrders?: PaperOrdersRepository` and wire in `createRepositories` |
| Modify | `packages/db/src/server/index.ts` | Export paper repository types and factory |
| Create | `packages/api/src/contracts/paper-orders.ts` | `paperOrdersContract` & Zod schemas |
| Create | `packages/api/src/paper-replay.ts` | Black-Scholes wrapper + event-sourced replay paper reducer + `ReplayChartMarker` |
| Create | `packages/api/src/paper-replay.test.ts` | 100% coverage unit tests for replay pricing and reducer |
| Create | `packages/api/src/server/paper-orders.ts` | `paperOrdersRouter` reusing pure order rules + confirm tokens |
| Create | `packages/api/src/paper-orders.test.ts` | 100% coverage tests + static zero-live-bridge isolation test |
| Modify | `packages/api/src/contract.ts` | Register `paperOrders: paperOrdersContract` |
| Modify | `packages/api/src/index.ts` | Export paper contracts and `paper-replay.ts` helpers |
| Modify | `packages/api/src/server/context.ts` | Add `paperOrdersConfirmSecret?: string` to `ApiContextDependencies`, `ApiContext`, `createApiContext` |
| Modify | `packages/api/src/server/router.ts` | Register `paperOrders: paperOrdersRouter` |
| Modify | `apps/web/src/app/api/orpc/[...rest]/route.ts` | Inject `paperOrdersConfirmSecret` derived from `env.BETTER_AUTH_SECRET` |
| Create | `apps/web/src/components/portal/paper-orders-client.ts` | Browser oRPC gateway wrapper for `paperOrders.*` |
| Create | `apps/web/src/components/portal/paper-orders.tsx` | Persistent Paper Trading Ticket UI (single + verticals + fills + reset) |
| Create | `apps/web/src/components/portal/paper-orders.test.tsx` | 100% coverage UI tests for `PaperOrders` |
| Modify | `apps/web/src/components/portal/portfolio-tabs.tsx` | Add `"paper"` to `PORTFOLIO_VIEWS`, `paperOrdersGateway` prop, and `Paper orders` tab |
| Modify | `apps/web/src/components/portal/portfolio-tabs.test.tsx` | Cover `Paper orders` tab rendering and persistence |
| Create | `apps/web/src/features/charts/replay-trading-panel.tsx` | Bar-by-bar Replay Trading panel + Trade (Paper) drawer integration |
| Create | `apps/web/src/features/charts/replay-trading-panel.test.tsx` | 100% coverage UI tests for `ReplayTradingPanel` |
| Modify | `apps/web/src/components/portal/charts-workspace.tsx` | Lift replay paper reducer, merge `replayMarkers`, add `Trade (Paper)` drawer & `paperOrders` prop |
| Modify | `apps/web/src/components/portal/charts-workspace.test.tsx` | Cover Trade (Paper) drawer & replay trading integration |

### 1. Database Layer (`packages/db`)

1. **Schema (`packages/db/src/schema/paper-orders.ts`):**
   - `vertexPaperAccounts` (`vertex_paper_accounts`):
     - `userId`: `text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" })`
     - `accountMode`: `text("account_mode").notNull().default("paper")` with `CHECK (account_mode = 'paper')`
     - `startingCash`: `doublePrecision("starting_cash").notNull().default(100000)` with `CHECK (starting_cash >= 1000 AND starting_cash <= 10000000)`
     - `cash`: `doublePrecision("cash").notNull().default(100000)`
     - `reservedCollateral`: `doublePrecision("reserved_collateral").notNull().default(0)` with `CHECK (reserved_collateral >= 0)`
     - `resetCount`: `integer("reset_count").notNull().default(0)` with `CHECK (reset_count >= 0)`
     - `createdAt`, `updatedAt`: `timestamp(..., { withTimezone: true }).defaultNow().notNull()`
   - `vertexPaperOrders` (`vertex_paper_orders`):
     - `id`: `text("id").primaryKey()` (UUID via `deps.generateId()`)
     - `userId`: `text("user_id").notNull().references(() => vertexPaperAccounts.userId, { onDelete: "cascade" })`
     - `accountMode`: `text("account_mode").notNull().default("paper")` with `CHECK (account_mode = 'paper')`
     - `orderRef`: `text("order_ref").notNull().unique()`
     - `kind`: `text("kind").notNull()` with `CHECK (kind IN ('single', 'combo'))`
     - `symbol`: `text("symbol").notNull()`
     - `structure`: `text("structure").notNull()`
     - `side`: `text("side").notNull()` with `CHECK (side IN ('BUY', 'SELL', 'COMBO'))`
     - `quantity`: `integer("quantity").notNull()` with `CHECK (quantity > 0)`
     - `limitPrice`: `doublePrecision("limit_price").notNull()`
     - `legsJson`: `jsonb("legs_json").notNull()` (array of `{ expiry, strike, right, side, ratio }`)
     - `status`: `text("status").notNull()` with `CHECK (status IN ('working', 'filled', 'cancelled'))`
     - `fillPrice`: `doublePrecision("fill_price")`
     - `maxLoss`: `doublePrecision("max_loss")`
     - `collateralDelta`: `doublePrecision("collateral_delta").notNull().default(0)` (positive for opening credit vertical, negative for closing credit vertical, `0` otherwise)
     - `createdAt`, `updatedAt`: `timestamp(..., { withTimezone: true }).defaultNow().notNull()`
   - `vertexPaperPositions` (`vertex_paper_positions`):
     - `id`: `text("id").primaryKey()` (UUID via `deps.generateId()`)
     - `userId`: `text("user_id").notNull().references(() => vertexPaperAccounts.userId, { onDelete: "cascade" })`
     - `accountMode`: `text("account_mode").notNull().default("paper")` with `CHECK (account_mode = 'paper')`
     - `symbol`: `text("symbol").notNull()`
     - `expiry`: `text("expiry").notNull()`
     - `strike`: `doublePrecision("strike").notNull()` with `CHECK (strike > 0)`
     - `right`: `text("right").notNull()` with `CHECK (right IN ('C', 'P'))`
     - `quantity`: `integer("quantity").notNull()` with `CHECK (quantity <> 0)` (signed: positive = long, negative = short leg of credit vertical)
     - `avgPrice`: `doublePrecision("avg_price").notNull()` with `CHECK (avg_price > 0)`
     - `updatedAt`: `timestamp(..., { withTimezone: true }).defaultNow().notNull()`
     - `uniqueIndex("vertex_paper_positions_contract_uidx").on(table.userId, table.symbol, table.expiry, table.strike, table.right)`
   - `vertexPaperFills` (`vertex_paper_fills`):
     - `id`: `text("id").primaryKey()` (UUID via `deps.generateId()`)
     - `userId`: `text("user_id").notNull().references(() => vertexPaperAccounts.userId, { onDelete: "cascade" })`
     - `orderId`: `text("order_id").notNull().references(() => vertexPaperOrders.id, { onDelete: "cascade" })`
     - `accountMode`: `text("account_mode").notNull().default("paper")` with `CHECK (account_mode = 'paper')`
     - `symbol`: `text("symbol").notNull()`
     - `label`: `text("label").notNull()`
     - `kind`: `text("kind").notNull()` with `CHECK (kind IN ('single', 'combo'))`
     - `quantity`: `integer("quantity").notNull()` with `CHECK (quantity > 0)`
     - `fillPrice`: `doublePrecision("fill_price").notNull()`
     - `netCashDelta`: `doublePrecision("net_cash_delta").notNull()`
     - `realizedPnl`: `doublePrecision("realized_pnl")`
     - `filledAt`: `timestamp(..., { withTimezone: true }).defaultNow().notNull()`
   - Export from `packages/db/src/schema/index.ts`.
2. **Migration & Rollback:**
   - Run `DATABASE_URL=... pnpm db:generate` to generate `packages/db/migrations/0106_vertex_paper_orders.sql`, `meta/_journal.json`, and `meta/0106_snapshot.json`.
   - Append the `IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research')` `GRANT SELECT, INSERT, UPDATE, DELETE` block for all 4 tables.
   - Create `packages/db/rollback/0106_vertex_paper_orders.down.sql` dropping the 4 tables in FK-safe order (`vertex_paper_fills`, `vertex_paper_positions`, `vertex_paper_orders`, `vertex_paper_accounts`).
   - Add `packages/db/src/server/paper-orders-migration.test.ts` verifying SQL grants, `CHECK (account_mode = 'paper')` constraints, and rollback file order.
3. **Repository (`packages/db/src/server/paper-orders.ts`):**
   - `createPaperOrdersRepository(database, deps)` using `withTransaction(database, ...)` from `packages/db/src/server/client.ts`:
     - `getState(userId)`: read-only query; returns virtual default account when no row exists (zero DB writes), plus newest 100 orders, all open positions, and newest 100 fills.
     - `createOrder(input)`: ensures account row exists inside transaction (`INSERT ... ON CONFLICT DO NOTHING`), locks account row (`FOR UPDATE`), inserts `working` order (throwing conflict on duplicate `orderRef`), and when `fillImmediately: true` runs the fill transition in the same transaction.
     - `fillOrder(userId, orderId, fillPrice)`: locks account row, verifies order is `working`, checks buying-power and held-position invariants, updates order to `filled`, computes signed position updates and realized P&L, updates `cash` and `reserved_collateral` (flooring at `0` for floating-point rounding), and inserts the immutable `vertex_paper_fills` row.
     - `cancelOrder(userId, orderId)`: transitions `working` -> `cancelled` atomically.
     - `resetAccount(userId, startingCash)`: ensures account row exists, deletes user's fills/positions/orders, sets `cash = startingCash`, `starting_cash = startingCash`, `reserved_collateral = 0`, increments `reset_count`.
   - Add optional `paperOrders?: PaperOrdersRepository` to `Repositories` in `packages/db/src/server/repositories.ts`, wire in `createRepositories`, and export from `packages/db/src/server/index.ts`.
   - Unit test `packages/db/src/server/paper-orders.test.ts` reaching 100% coverage.

### 2. API Layer (`packages/api`)

1. **Contract (`packages/api/src/contracts/paper-orders.ts`):**
   - `PAPER_ORDERS_ERRORS`: `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `CONFIRM_INVALID` (409), `ORDER_REJECTED` (422), `RATE_LIMITED` (429), `NOT_CONFIGURED` (503), `AUDIT_UNAVAILABLE` (503). (No IBKR bridge `UPSTREAM_ERROR`.)
   - `PaperOrderAccountSchema`: `identity: z.literal("paper")`, `startingCash`, `cash`, `reservedCollateral`, `buyingPower`, `openPositionValue`, `netLiquidation`, `realizedPnl`, `resetCount`, `valuationNote`.
   - `PaperJevAdvisorySchema`: `{ state: z.enum(["fresh", "stale", "none"]), stance: z.enum(["BULLISH", "NEUTRAL", "BEARISH"]).nullable() }`.
   - Preview outputs include `review`, `jevAdvisory`, `confirmToken`, `expiresAt`, and `identity: z.literal("paper")`.
   - Routes under `/paper-orders/*`:
     - `GET /paper-orders/status` (`paperOrders.status`)
     - `POST /paper-orders/preview` (`paperOrders.preview`)
     - `POST /paper-orders/submit` (`paperOrders.submit`)
     - `POST /paper-orders/combo-preview` (`paperOrders.comboPreview`)
     - `POST /paper-orders/combo-submit` (`paperOrders.comboSubmit`)
     - `POST /paper-orders/fill` (`paperOrders.fill`)
     - `POST /paper-orders/cancel` (`paperOrders.cancel`)
     - `POST /paper-orders/reset` (`paperOrders.reset`)
   - Register in `packages/api/src/contract.ts` and re-export from `packages/api/src/index.ts`.
2. **Pure Replay Pricing & Ledger Engine (`packages/api/src/paper-replay.ts`):**
   - `priceOptionBS`: thin wrapper over `blackScholes` from `./options-chain-greeks.ts` (`dividendYield: 0`, mapping `"C" | "P"` to `"call" | "put"`, returning intrinsic payoff when `timeYears <= 0`).
   - `ReplayChartMarker` type structurally compatible with `apps/web/src/features/charts/types.ts` (`ChartMarker`).
   - `evaluateReplayOptionOrder`, `replayPaperReducer` (event-sourced action log supporting clean rewind/seek), `createInitialReplayPaperState`, `replayTradesToChartMarkers`.
   - Export from `packages/api/src/index.ts`; unit test `packages/api/src/paper-replay.test.ts` at 100% coverage.
3. **Server Router (`packages/api/src/server/paper-orders.ts`):**
   - `requireOperator` on all procedures; `requirePaperWriter` on all POST procedures (refusing `agentApiKeyPresented === true` and `!callerCanWrite`).
   - Validates `paperOrdersConfirmSecret` (`>= 32` chars, else `NOT_CONFIGURED`), derives `paper-orders-confirm:${secret}`, uses `paper:order:` / `paper:combo:` prefixes with `issueConfirmToken` / `consumeConfirmToken`.
   - Converts paper state into `OrderAccount` (`gates: { killSwitch: false, optionsOnly: true }`, `caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 }`), runs `evaluateOrder` / `evaluateOpeningCombo` / `evaluateCombo` + `classifyStructure` + `isRiskReducing` + explicit `netLiquidation > 0` + `maxLoss <= 2% NLV` + `requiredCash <= buyingPower` checks, attaches `jevAdvisory` via `readCachedJevVerdict(symbol)`, and emits `SemanticEvent` (`vertex.paper_order.*`) on every mutation.
   - Update `packages/api/src/server/context.ts` (`ApiContextDependencies`, `ApiContext`, `createApiContext`), `packages/api/src/server/router.ts`, and `apps/web/src/app/api/orpc/[...rest]/route.ts`.
   - Unit test `packages/api/src/paper-orders.test.ts` at 100% coverage including static zero-bridge-import assertion.
4. **Generated artifacts:** Run `bun run openapi:generate` and `bun run docs:generate`.

### 3. Web UI (`apps/web`)

1. **Client Gateway (`apps/web/src/components/portal/paper-orders-client.ts`):**
   - Typed oRPC browser client wrapper `createBrowserPaperOrdersGateway()` and `paperOrderErrorMessage()`.
2. **Persistent Paper Trading Ticket (`apps/web/src/components/portal/paper-orders.tsx`):**
   - Persistent `Paper account · Simulated PostgreSQL ledger (no IBKR connection)` banner.
   - Account summary strip: Cash, Reserved collateral, Buying power, Open position value (`Marked at entry · no live IBKR option feed`), Paper NLV, Realized P&L, and Reset button (with inline confirmation dialog).
   - Mode tabs: **Single option** and **Vertical spread** (Bull Call Debit, Bear Put Debit, Bull Put Credit, Bear Call Credit).
   - `Fill immediately at limit` checkbox (default checked).
   - Review card showing contract/spread label, structure, max loss ($ and % vs 2% cap), per-name premium cap usage, JEV advisory badge, rule reasons, and **Send paper order** button.
   - Tables for Working paper orders (`Simulate fill`, `Cancel`), Open paper positions (`Close` pre-fill), and Paper fills.
   - Optional `initialDraft` prop for `/charts` handoff; 44x44 px controls; responsive at 375/768/1024/1440 px; light/dark/system theme tokens.
   - Unit test `apps/web/src/components/portal/paper-orders.test.tsx` at 100% coverage.
3. **Portfolio Integration (`apps/web/src/components/portal/portfolio-tabs.tsx`):**
   - Append `"paper"` to `PORTFOLIO_VIEWS`.
   - Add optional `readonly paperOrdersGateway?: PaperOrdersGateway` to `PortfolioTabsProps` (defaulting to `createBrowserPaperOrdersGateway()`).
   - Add `{ value: "paper", label: "Paper orders", content: <PaperOrders gateway={paperOrdersGateway} /> }` to `extraTabs`.
   - Update `portfolio-tabs.test.tsx`.
4. **Charts Integration (`apps/web/src/features/charts/replay-trading-panel.tsx` + `apps/web/src/components/portal/charts-workspace.tsx`):**
   - Lift `replayPaperState` + `dispatchReplayPaper` into `ChartsWorkspace` (resetting on symbol/interval change, syncing cursor timestamp on replay step/seek), compute `replayMarkers = replay.active ? replayTradesToChartMarkers(replayPaperState) : NO_MARKERS` before `allMarkers`.
   - Add optional `readonly paperOrders?: PaperOrdersGateway` prop to `ChartsWorkspaceProps`.
   - Add `Trade (Paper)` toggle button on the chart header opening the persistent `PaperOrders` drawer pre-filled with the chart symbol.
   - Render `ReplayTradingPanel` under `BarReplayControls` when `replay.active` is true (disabling equity-option controls cleanly on `CONTFUT` charts), with `Load into Paper ticket` handoff computing a future expiry (`today + DTE`).
   - Unit tests `replay-trading-panel.test.tsx` (100% coverage) and updated `charts-workspace.test.tsx`.

### 4. Verification, Review, Merge, and Deploy

1. Achieve 100% line/branch/function/statement coverage on every new file and no baseline regression across `packages/db`, `packages/api`, and `apps/web`.
2. Regenerate OpenAPI and docs, pass `bun run test:json-data` and `bun run verify:prepush`.
3. Complete fresh-context code review at the exact pushed head SHA and resolve all findings.
4. Open PR against `vertex/rebuild-darkfactory-20260921` with dark before-vs-after visual, `Agent review: <SHA>`, and `Owner decision:` lines; wait for green `ci-gate`; merge via `scripts/merge-pr`.
5. Deploy to QuantVPS outside the [deploy blackout](../../infra/quant-vps/web/README.md#deploy-blackout) under `fm claim vertex-luxalgo-p7 deploy:quantvps-web` following `infra/quant-vps/web/README.md`: apply `0106_vertex_paper_orders.sql` to prod PostgreSQL first, stage & restart `vertex-web` via `restart-when-idle.sh`, verify `/portfolio?tab=paper` and `/charts` (desktop + 375 px mobile, dark mode, headless Chrome with read-only agent-viewer), and write `fm receipt vertex-luxalgo-p7 done`.
