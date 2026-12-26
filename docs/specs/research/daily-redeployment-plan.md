# Daily Midnight 24/7 Vertex Redeployment Plan

![Before vs After: Daily Midnight 24/7 Vertex Redeployment Plan](./daily-redeployment-plan-before-after.svg)

![Architecture and Data Flow: Midnight 24/7 Redeployment Pipeline](./daily-redeployment-plan-architecture.svg)

Card: `vertex-daily-redeployment-plan`  
Date: 2026-12-18 (EGM consolidated review and auto-accept resolution applied: 5 Goldfish audits, 19 PROPOSE FIX applied, 1 CONTEST recorded, 0 ESCALATE)  
Owner request: 2026-12-18, owner Discord message (private)  
Scope: Drizzle schema + migration + rollback SQL, pure option payoff and safety-gate math (`@darkfactory/api`), typed oRPC contract and service (`dailyRedeployment.*`), Vertex Research portal page (`/redeployment`) with portfolio risk allocation donut chart, phased deployment Gantt timeline, clickable both-sides option payoff detail drawer, and proposal-only operator preference controls; plus the operator-host 24/7 midnight (`00:00 ET`) generator producing dark PDF (`md2pdf`), interactive HTML (`report-page`), operator channel posts, `ntfy` notifications, and initial `mutt` CLI email delivery.

Out of scope: Live order placement, broker writes, arming or disarming trading engines, changing live risk caps, restarting trading engines, or proposing share positions.

---

## Glossary and External Dependencies

| Term | Definition |
| --- | --- |
| **NLV** | Net Liquidation Value of the trading account (USD). In API-key contexts, account NLV is redacted; plans carry a labeled reference NLV (`configured_reference` or `model_reference`). |
| **IBKR** | Interactive Brokers (brokerage; supports 24/7 weekend awareness on eligible contracts). |
| **DTE / 0DTE / LEAPS** | Days To Expiration / Zero-DTE intraday option / Long-Term Equity Anticipation Securities (`>= 365` DTE). |
| **Vertex Research (`vertex-web`)** | Authenticated portal (`apps/web`) and oRPC API (`packages/api`) backed by PostgreSQL (`packages/db`), deployed on the QuantVPS host behind tailnet Caddy (separate from edge/public hosting). |
| **Isolated Execution Stack** | Nautilus Trader engine, `vertex-order-bridge`, IBKR Gateway, and `ARM` / risk-cap enforcement on QuantVPS. Zero procedures in this feature touch these systems. |
| **Read-Only Agent Viewer** | Session identity on `VERTEX_AGENT_VIEWER_EMAILS` allowed to call `GET` procedures only (`packages/api/src/server/agent-viewer.ts`); blocked from all `POST` mutations. |
| **Operator Host (`omarchy-rig`)** | Private operator workstation running scheduled research timers (`md2pdf`, `report-page`, `omp-notify`, `mutt`), never committing private hostnames, emails, or credentials to this repository. |
| **FIRSTMATE / `ntfy` / `mutt`** | Operator Discord hub (via loopback `/post`), push notification transport (`omp-notify`), and CLI email client (`mutt`, used for the initial build email with PDF attached). |
| **JEV** | External browser-vision helper; strictly forbidden on Vertex pages or financial/account data. |
| **Breadth 90 (`breadth90.get`)** | 90% up/down volume thrust signal and armed dip-buying basket state stored in Vertex PostgreSQL. |
| **Go-Live Drafts (`goLiveDrafts.queue`)** | Existing approved allocation plan (`funded-lower-bar-pie`) and sleeve definitions stored in Vertex PostgreSQL (`packages/db/src/schema/golive.ts`). |

---

## 1. Standing Trading, Security, and Architecture Constraints

- **Defined-risk options only — no shares ever** (owner decision, 2026-12-10, owner Discord message (private)): Every v1 proposed position is one of six single-expiry defined-risk option structures (`callDebitVertical`, `putDebitVertical`, `putCreditVertical`, `callCreditVertical`, `longCall`, `longPut`), matching single-expiry entries in `GOLIVE_STRUCTURE_VALUES` (`packages/api/src/contracts/golive-drafts.ts`). Both the Zod contract `.superRefine` leg-geometry check and the SQL `CHECK` constraint reject share proposals, undefined-risk legs, or malformed spreads.
- **Hard 2% NLV max-loss gate** (owner decision, 2026-11-02, owner Discord message (private)): Every proposed position must carry a server-recomputed max loss `<= 2.0%` of reference NLV (`GOLIVE_STANDING_MAX_LOSS_PCT = 2`). Proposals breaching 2.0% are stored with `allGatesPassed: false`, rendered visibly as `Blocked`, and refused by `dailyRedeployment.setPreference` for `approved_proposal` or `auto_rebalance_eligible`.
- **Premium caps per underlying** (owner decision, 2026-10-22, owner Discord message (private)): Cumulative long/debit premium per underlying (existing open premium plus all proposed debit positions for the same symbol in the same plan) is capped at `6.0%` NLV for LEAPS (`>= 365` DTE, matching `OWNER_RISK_CAPS.leapsPremiumPending.pct` and `OWNER_RISK_CAPS.leapsMinDte` in `packages/api/src/risk-allocator.ts`) and `2.0%` NLV for shorter-dated options (`< 365` DTE, `OWNER_RISK_CAPS.shortPremiumPct`). Note: proposals use the owner's 6% LEAPS policy cap (`leapsPremiumPending.pct: 6`) while clearly noting live gateway enforcement state.
- **Options selling exclusions** (owner decision, 2026-12-12, owner Discord message (private)): Short-option structures (`putCreditVertical`, `callCreditVertical`) are excluded on 3x leveraged ETFs (checked server-side against `leveraged_etf_universe` where `abs(leverage) >= 3`, with canonical fallback constant `LEVERAGED_3X_ETF_DENYLIST`: `TQQQ`, `SQQQ`, `SOXL`, `SOXS`, `SPXL`, `SPXS`, `UPRO`, `SDOW`, `UDOW`, `LABU`, `LABD`, `TECL`, `TECS`, `FNGU`, `FNGD`, `UVXY`), on any ticker during its earnings week (`earningsWithin7Days === true`), or on underlyings failing the quality-hold-through-30%-drawdown screen (`qualityHoldPassed === false`).
- **Standing options exit rule** (owner decision, 2026-11-03, owner Discord message (private)): Every position carries typed `exitRule: "owner_standing_rule_v1"` (`GOLIVE_EXIT_RULE`): winners may run to expiry and close at `15:45 ET` on expiry day (never exercised); losers close `3 trading days` before expiry.
- **Active Market Notes as research context only**: `marketNotes.list` active notes are stored with their `theme`, `stance`, `confidence`, `reviewBy`, and `claimCounts` (`supported`, `contradicted`, `unverified`, `cannotCheck`) so every surface displays claim verification status. Market notes never alter orders, risk caps, or arming state.
- **Proposal / draft / preference only**: Zero files in `daily-redeployment*` import order gateways, `vertex-orders`, or `nautilus-arm` (enforced by a static source-scan test). `dailyRedeployment.setPreference` persists operator intent (`manual_pending | approved_proposal | auto_rebalance_eligible | skipped`) only. `/redeployment` stays out of `EXECUTION_CONTROL_ROUTES` (`apps/web/src/lib/research-notice.ts`).
- **API-key account-data redaction**: Matching `packages/api/src/server/golive-drafts.ts`, whenever `context.agentApiKeyPresented === true`, `dailyRedeployment.latest` strips/nulls `nlvReferenceUsd`, `maxLossUsd`, `maxProfitUsd`, `contracts`, `reportUrls`, `operatorNote`, and `preferenceUpdatedBy`, returning `% NLV` and per-contract parameters only. All `dailyRedeployment.*` responses emit `Cache-Control: private, no-store`.
- **PostgreSQL and oRPC only**: Zero JSON data files in the application (`bun run test:json-data`).
- **UI Constitution compliance**: Follow `design-system/darkfactory/MASTER.md` and `.impeccable.md` — shadcn semantic tokens only (light/dark/system, zero hardcoded page hex colors in portal components), Geist Sans + Geist Mono, minimum `44×44 px` interactive targets, visible `:focus-visible` rings, zero layout shift, responsive at `375 / 768 / 1024 / 1440 px`, and explicit labels (never `"unknown"` or `"N/A"`).
- **100% test coverage ratchet**: Every new or modified `.ts`/`.tsx` file reaches 100% line, branch, function, and statement coverage without editing `scripts/ci/coverage-baseline.json`.
- **Public repository privacy**: Zero real tailnet hostnames (`*.ts.net` outside placeholder allowlist), zero real Discord links or channel IDs, zero personal emails, and zero secrets or account IDs in tracked files (`node scripts/public-names.ts`).

---

## 2. Brainstorm and Alternatives Weighed

### Problem Statement

Vertex already stores market regime (`marketRegime.get`), 90% breadth signals (`breadth90.get`), sector rotation (`sectorRotation.snapshot`), active owner Market Notes (`marketNotes.list`), go-live allocation sleeves (`goLiveDrafts.queue`), and local option-chain snapshots. Those inputs live on separate pages with no daily midnight (`00:00 ET`, 24/7 including weekends) synthesis that:

1. Reconciles current vs target risk-budget buckets into a terse, visual-heavy PDF with allocation pies, a phased deployment Gantt chart, and a portfolio rebalance table.
2. Provides clickable per-position detail screens showing **both-sides option payoff diagrams** (long leg, short leg, combined net curve, breakevens, max profit/loss), Greeks/parameters, and gate verdicts.
3. Persists daily snapshots in Vertex PostgreSQL so the authenticated `/redeployment` portal page lets the owner inspect daily proposals and record **Approve Proposal** vs **Auto-Rebalance Eligible (intraday/0DTE)** preferences.

### Alternatives Weighed

| Option | Approach | Pros | Cons | Decision |
| --- | --- | --- | --- | --- |
| A | Static rig script only (PDF + HTML, no Vertex DB/UI) | Faster to ship | Fails the Vertex dashboard requirement and cannot persist Approve / Auto-Rebalance preferences in Postgres | Rejected |
| B | Compute plans dynamically inside `vertex-web` on page load | No midnight timer | Loses midnight 24/7 snapshot reproducibility, cannot run `md2pdf`/matplotlib/local chain reads inside the web app, cannot push midnight alerts | Rejected |
| C | Add redeployment columns to `goLiveDrafts` tables | Fewer tables | Couples advisory rebalancing & Gantt timelines to execution-adjacent `goLiveDrafts` (`OWNER_DECISION_PATH_PREFIXES`) | Rejected |
| D | Dedicated proposal-only `daily_redeployment_*` Postgres tables + `dailyRedeployment.*` oRPC + `/redeployment` portal page + operator-host 24/7 midnight generator pushing snapshots via write key | Clean isolation from execution paths, reproducible daily snapshots, zero JSON files in app, full PDF + interactive HTML + portal parity | Requires one Drizzle migration, one oRPC slice, one portal route, and an off-hours QuantVPS `vertex-web` deploy | **Selected** |

---

## 3. Technical Design

### 3.1 Database Schema and Repository (`packages/db`)

Requirement classification: **Implementation** (proposal-only tables; zero edits to execution or order tables).

1. **Schema file**: `packages/db/src/schema/daily-redeployment.ts` (re-exported from `packages/db/src/schema/index.ts`).
2. **Migration & rollback**: Next generated Drizzle migration via `pnpm db:generate` (run `pnpm db:renumber` if base advances before merge), paired with rollback SQL in `packages/db/rollback/<NNNN>_daily_redeployment_plans.down.sql` dropping `daily_redeployment_positions` then `daily_redeployment_plans`.
3. **Tables**:
   - `daily_redeployment_plans`:
     - `plan_date` (`date("plan_date", { mode: "string" })`, primary key — always `YYYY-MM-DD` in `America/New_York`, validated by `CalendarDateSchema`)
     - `generated_at` (`timestamp with time zone`, not null)
     - `updated_at` (`timestamp with time zone`, not null)
     - `regime_summary` (`text`, not null — `CHECK` in `('risk_on','mixed','risk_off','incomplete')`, matching `REGIME_SUMMARY_STATES`)
     - `nlv_reference_usd` (`double precision`, not null, `CHECK (> 0)`)
     - `nlv_source` (`text`, not null — `CHECK` in `('configured_reference','model_reference')`)
     - `current_at_risk_pct` (`double precision`, not null, `CHECK (>= 0 and <= 100)`)
     - `target_at_risk_pct` (`double precision`, not null, `CHECK (>= 0 and <= 100)`)
     - `summary_headline` (`text`, not null, `CHECK (char_length(...) between 1 and 280)`)
     - `bottom_verdict` (`text`, nullable — `CHECK` in `('wait','confirmed_bottom')`) and `bottom_verdict_reason` (`text`, nullable, 1 to 400 characters); both are null or both are set
     - `blocked_proposals_json` (`jsonb`, not null, default `[]` — `CHECK (jsonb_typeof(...) = 'array')`: `{ positionKey, symbol, structure, reason }[]`)
     - `buckets_json` (`jsonb`, not null — `CHECK (jsonb_typeof(...) = 'array')`: `{ id, name, currentPct, targetPct, status: 'funded' | 'underweight' | 'overweight' | 'paused' }[]`; `deltaPct` derived on read)
     - `phases_json` (`jsonb`, not null — `CHECK (jsonb_typeof(...) = 'array')`: `{ id, label, startDayOffset, durationDays, triggerCondition, executionMode: 'manual_approval' | 'auto_eligible_intraday' }[]`)
     - `market_notes_json` (`jsonb`, not null — `CHECK (jsonb_typeof(...) = 'array')`: `{ id, theme, stance: 'risk-on' | 'risk-off' | 'neutral', confidence: 'low' | 'medium' | 'high', reviewBy: string | null, claimCounts: { supported, contradicted, unverified, cannotCheck } }[]`)
     - `report_urls_json` (`jsonb`, not null — `{ htmlUrl: string | null; pdfFilename: string | null }`)
     - `source_metadata_json` (`jsonb`, not null — `{ planId, planVersion, regimeAsOf, optionChainAsOf, generatorVersion, scheduledSlot }`)
   - `daily_redeployment_positions` (composite PK `(plan_date, position_key)`, unique `(plan_date, rank)`):
     - `plan_date` (`date("plan_date", { mode: "string" })`, not null, FK -> `daily_redeployment_plans.plan_date` on delete cascade)
     - `position_key` (`text`, not null, `CHECK (position_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$')`)
     - `rank` (`integer`, not null, `CHECK (>= 1)`)
     - `symbol` (`text`, not null, `CHECK (symbol ~ '^[A-Z]{1,6}(?:[.-][A-Z])?$')`)
     - `bucket_id` (`text`, not null)
     - `action` (`text`, not null — `CHECK` in `('open','add','rebalance','roll','hold','trim')`)
     - `structure` (`text`, not null — `CHECK` in `('callDebitVertical','putDebitVertical','putCreditVertical','callCreditVertical','longCall','longPut')`)
     - `execution_mode` (`text`, not null — `CHECK` in `('manual_approval','auto_eligible_intraday')`)
     - `phase_id` (`text`, not null)
     - `current_nlv_pct` (`double precision`, not null, `CHECK (>= 0 and <= 100)`)
     - `target_nlv_pct` (`double precision`, not null, `CHECK (>= 0 and <= 100)`)
     - `max_loss_nlv_pct` (`double precision`, not null, `CHECK (>= 0 and <= 100)`)
     - `max_loss_usd` (`double precision`, not null, `CHECK (>= 0)`)
     - `max_profit_usd` (`double precision`, nullable, `CHECK (max_profit_usd IS NULL OR max_profit_usd >= 0)`)
     - `spot_price` (`double precision`, not null, `CHECK (> 0)`)
     - `contracts` (`integer`, not null, `CHECK (>= 0)`)
     - `dte` (`integer`, not null, `CHECK (>= 0)`)
     - `exit_rule` (`text`, not null — `CHECK (exit_rule = 'owner_standing_rule_v1')`)
     - `legs_json` (`jsonb`, not null — `CHECK (jsonb_typeof(...) = 'array' and jsonb_array_length(...) between 1 and 2)`)
     - `gate_inputs_json` (`jsonb`, not null — `{ existingOpenPremiumUsd, earningsWithin7Days, qualityHoldPassed }`)
     - `gates_json` (`jsonb`, not null — `CHECK (jsonb_typeof(...) = 'array' and jsonb_array_length(...) between 5 and 6)`; the sixth gate is present only when the generator sent `bidAskCheck`)
     - `rationale` (`text`, not null, `CHECK (char_length(...) between 1 and 1000)`)
     - `operator_preference` (`text`, not null, default `'manual_pending'` — `CHECK` in `('manual_pending','approved_proposal','auto_rebalance_eligible','skipped')`)
     - `operator_note` (`text`, nullable, `CHECK (operator_note IS NULL OR char_length(operator_note) <= 500)`)
     - `preference_updated_at` (`timestamp with time zone`, nullable)
     - `preference_updated_by` (`text`, nullable)
     - Table `CHECK`: `(operator_preference <> 'auto_rebalance_eligible' OR execution_mode = 'auto_eligible_intraday')` and `((preference_updated_at IS NULL) = (preference_updated_by IS NULL))`.
4. **Repository**: `packages/db/src/server/daily-redeployment-repository.ts` (wired into `createRepositories` in `packages/db/src/server/repositories.ts` and exported from `packages/db/src/server/index.ts`):
   - `upsertPlan(plan, positions)`: single transaction. Computes canonical structural fingerprint `{ structure, contracts, legs: sortedBy(side, optionType, expiry, strike).map(({ side, optionType, strike, expiry }) => ({ side, optionType, strike, expiry })) }` per position; preserves `operator_preference`, `operator_note`, `preference_updated_at`, `preference_updated_by` on identical fingerprints (so live Greek/mid ticks never wipe operator intent), resets to `manual_pending` if structure/strikes/expiry/contracts changed, if an approved or auto-eligible position no longer passes every gate, or if an auto-eligible position lost its intraday execution mode, and deletes positions no longer present for that `plan_date`.
   - `getByDateOrLatest(planDate?)`: returns the requested date's plan + ordered positions (or latest `plan_date` when omitted) plus the most recent 30 plan summaries (`planDate`, `regimeSummary`, `targetAtRiskPct`, `positionCount`, `passedGateCount`, `approvedCount`, `autoEligibleCount`).
   - `setPreference({ planDate, positionKey, preference, note, updatedBy })`: updates `(plan_date, position_key)` and returns the updated row or `null`.

### 3.2 Pure Option Payoff & Safety-Gate Math (`packages/api/src/daily-redeployment-math.ts`)

Requirement classification: **Core domain logic** (pure TypeScript, deterministic, 100% tested, shared by server ingest validation and portal SVG payoff plotting; standalone from `@darkfactory/academy` to return separate long-leg and short-leg curves without bundling academy dependencies into the client).

1. **Leg geometry validation (`validateOptionStructureLegs`)**:
   - `longCall` / `longPut`: exactly 1 leg, `side === "long"`, matching `optionType`.
   - `callDebitVertical`: 2 call legs, same `expiry`, 1 `long` and 1 `short`, `long.strike < short.strike`.
   - `putDebitVertical`: 2 put legs, same `expiry`, 1 `long` and 1 `short`, `long.strike > short.strike`.
   - `putCreditVertical`: 2 put legs, same `expiry`, 1 `short` and 1 `long`, `short.strike > long.strike`.
   - `callCreditVertical`: 2 call legs, same `expiry`, 1 `short` and 1 `long`, `short.strike < long.strike`.
2. **`computeOptionPayoffProfile(input)`**:
   - Accepts `{ structure, spotPrice, contracts, legs }`.
   - Computes `scaleMode: contracts > 0 ? "position" : "per_contract"` and `effectiveContracts: contracts > 0 ? contracts : 1`.
   - Builds a sorted price grid covering `[max(0.01, min(spot, minStrike) * 0.85), max(spot, maxStrike) * 1.15]` including exact strike knots and `spotPrice`.
   - At each price `S`, evaluates exact expiration P&L for `longLegPnlUsd`, `shortLegPnlUsd`, and `netPnlUsd = longLegPnlUsd + shortLegPnlUsd` using `100 * effectiveContracts`.
   - Computes analytical breakevens across segments `[0, ...sortedStrikes, upperBound]` (skipping flat `y0 === y1` segments except exact-zero endpoints), exact `maxLossUsd` (positive USD magnitude; for `contracts === 0`, position risk is `0` while `perContractMaxLossUsd` reports single-contract risk), `maxProfitUsd` (`null` for `longCall`, finite positive USD for spreads and `longPut`), and `netDebitOrCreditUsd` (negative = net debit, positive = net credit).
   - Computes aggregate Greeks (`delta`, `gamma`, `theta`, `vega`, `ivAvg`) directly from `legs` (`long` adds, `short` subtracts, scaled by `effectiveContracts`).
3. **`evaluateRedeploymentGates(positions, nlvReferenceUsd, extra3xSymbols?)`**:
   - Server-side evaluator called inside `dailyRedeployment.ingest` on every position (using server-recomputed `maxLossUsd` and `maxLossNlvPct`, never trusting client-submitted risk numbers):
     1. `defined_risk_options_only`: valid single-expiry defined-risk structure and valid leg geometry (zero shares).
     2. `max_loss_2pct_nlv`: `maxLossNlvPct <= GOLIVE_STANDING_MAX_LOSS_PCT` (`2.0%`, evaluating 1-contract risk when `contracts === 0` so a staged trade cannot hide a >2% unit risk).
     3. `premium_cap_per_name`: sums `existingOpenPremiumUsd` + all proposed debit premium (`max(0, -netDebitOrCreditUsd)`) for the same `symbol` across the plan; verifies `<= 6.0%` NLV if all positions in that symbol are LEAPS (`dte >= OWNER_RISK_CAPS.leapsMinDte`), else `<= 2.0%` NLV (`OWNER_RISK_CAPS.shortPremiumPct`).
     4. `short_option_exclusions`: for `putCreditVertical` and `callCreditVertical`, verifies symbol is NOT in `LEVERAGED_3X_ETF_DENYLIST` union `extra3xSymbols` (from `leveraged_etf_universe` where `abs(leverage) >= 3`), `earningsWithin7Days === false`, and `qualityHoldPassed === true`.
     5. `standing_exit_rule`: verifies `exitRule === GOLIVE_EXIT_RULE` (`"owner_standing_rule_v1"`).
     6. `bid_ask_spread` (section 3.6): recorded as the generator reported it, because the payload carries no bid/ask quotes.

### 3.3 oRPC Contract, Server Router, and Auth Boundaries (`packages/api`)

Requirement classification: **Core API contract**.

1. **Contract & Router**:
   - Contract: `packages/api/src/contracts/daily-redeployment.ts` registered as `dailyRedeployment: dailyRedeploymentContract` in `packages/api/src/contract.ts`, exported from `packages/api/src/index.ts`, with OpenAPI regenerated (`bun run openapi:generate`).
   - Server router: `packages/api/src/server/daily-redeployment.ts` registered as `dailyRedeployment: dailyRedeploymentRouter` in `packages/api/src/server/router.ts`.
   - Enforce `Cache-Control: private, no-store` on `dailyRedeployment.*` responses in `packages/api/src/server/handler.ts`.
2. **Three Procedures**:
   - `dailyRedeployment.latest` (`GET /daily-redeployment/latest`, `{ planDate?: CalendarDate }`): returns `{ proposalOnly: true, liveExecutionEnabled: false, viewerReadOnly: boolean, plan, recentDates }`. Derived fields (`deltaPct`, `deltaNlvPct`, `isLeaps`, `allGatesPassed`, `greeks`, `cashReservePct`, `bucketName`, `phaseWindowLabel`) are computed in one pure mapper on read. Redacts `nlvReferenceUsd`, `maxLossUsd`, `maxProfitUsd`, `contracts`, `reportUrls`, `operatorNote`, and `preferenceUpdatedBy` when `context.agentApiKeyPresented === true`.
   - `dailyRedeployment.ingest` (`POST /daily-redeployment/ingest`): validates full payload with Zod (bounds: max 50 positions, max 20 buckets, max 12 phases, max 40 market notes, NUL-free strings via `isStorableText`, exact leg geometry `.superRefine`), loads 3x ETF symbols from `repositories.leveragedEtfUniverse`, recomputes `maxLossUsd` / `maxProfitUsd` / `maxLossNlvPct` / all 5 standing gates server-side, appends the reported bid/ask gate, upserts into Postgres, and returns `{ planDate, positionCount, allPassedCount, blockedCount, quotesNotLiveCount, storedAt }`.
   - `dailyRedeployment.setPreference` (`POST /daily-redeployment/preference`): `{ planDate, positionKey, preference, note? }`. Returns `NOT_FOUND` if missing; returns `BAD_REQUEST` if `preference === "auto_rebalance_eligible"` and `executionMode !== "auto_eligible_intraday"`, or if `preference` is `"approved_proposal"` / `"auto_rebalance_eligible"` and `!allGatesPassed`. Records `preferenceUpdatedBy = context.principal.userId` and returns `{ proposalOnly: true, liveExecutionEnabled: false, position }`.
3. **Access Control Matrix**:

| Procedure | Operator Browser Session | Read-Only Agent Viewer | Operator Read API Key | Operator Write API Key | Unauthenticated / Non-Operator |
| --- | --- | --- | --- | --- | --- |
| `dailyRedeployment.latest` (GET) | Allowed (full) | Allowed (read-only) | Allowed (account fields redacted) | Allowed (account fields redacted) | 401 / 403 |
| `dailyRedeployment.ingest` (POST) | Allowed | 403 (blocked by `agentViewerReadOnlyInterceptor`) | 403 (read-only key) | Allowed | 401 / 403 |
| `dailyRedeployment.setPreference` (POST) | Allowed | 403 (blocked by `agentViewerReadOnlyInterceptor`) | 403 (not in key allowlist) | 403 (not in key allowlist) | 401 / 403 |

- Add `"dailyRedeployment.latest"` and `"dailyRedeployment.ingest"` to `AGENT_API_KEY_PROCEDURE_PATHS` (`packages/api/src/server/handler.ts`).
- Add `"dailyRedeployment.latest"` to `AGENT_API_KEY_READ_PROCEDURES` (`packages/api/src/server/operator-access.ts`).
- Keep `"dailyRedeployment.setPreference"` out of `AGENT_API_KEY_PROCEDURE_PATHS` (strictly session-only).
- Update `packages/api/src/agent-viewer.test.ts` for the new `GET` route and verify `ingest` and `setPreference` remain blocked for agent viewers.

### 3.4 Vertex Research Portal UI (`apps/web`)

Requirement classification: **Feature vertical slice** (`apps/web/src/app/(portal)/redeployment/page.tsx` + `apps/web/src/components/portal/daily-redeployment-*.ts(x)`).

1. **Exact Wiring**:
   - `apps/web/src/lib/navigation.ts`: add `{ href: "/redeployment", icon: Repeat, label: "Redeployment" }` to `PORTAL_PORTFOLIO_NAVIGATION`, and add `"/redeployment"` to both `VERTEX_PORTAL_ROUTE_PATHS` and `OPERATOR_PORTAL_ROUTE_PATHS`. Verify sidebar visibility fits `1440×900`.
   - `apps/web/src/lib/server-session.ts`: add `"/redeployment"` to `PORTAL_PATH_ROOTS`.
   - `apps/web/src/app/robots.ts`: add `"/redeployment"` to `disallow`.
   - Keep `"/redeployment"` OUT of `EXECUTION_CONTROL_ROUTES` in `apps/web/src/lib/research-notice.ts`.
   - Update `apps/web/src/app-foundation.test.ts`, `apps/web/src/app/(portal)/layout.test.ts`, and add route/component tests.
2. **Visual & Interaction Structure** (`design-system/darkfactory/MASTER.md` & `.impeccable.md`):
   - **Header & Guardrail Strip**: Page title `"Daily redeployment"`, plan date selector (`44px` target, closes open detail drawer on date change), market regime badge (explicit color + label), active Market Notes count badge, and explicit non-dismissible notice: `"Proposal and preference view only. Approve and Auto-rebalance save operator intent only and never place orders, arm trading, or modify risk caps."`
   - **KPI Summary Row**: 4 semantic tiles with fixed min-height (Reference NLV + source label, Current vs Target At-Risk %, Target Cash Reserve %, Proposals Passing All Gates).
   - **Visual Charts Row** (pure semantic-token SVGs, explicit empty/zero-sum fallbacks so arcs never produce `NaN`):
     - **Portfolio Risk Allocation Donut Chart** (reusing the `donutArc` SVG pattern from `portfolio-monitor-model.ts`): target risk buckets + Current / Target / Delta legend.
     - **Phased Deployment Gantt Timeline**: horizontal SVG bars across upcoming day offsets with trigger labels and execution class badges.
   - **Portfolio Breakdown & Rebalance Table**: Symbol + Structure, Bucket, Action, Current % / Target % / Delta %, Max Loss % NLV, Execution Mode (`Manual approval` vs `Auto-eligible intraday/0DTE`), Gate Verdict (`Pass`, `Blocked`, or `Quotes not live`), Saved Preference badge, and `"Inspect payoff"` button (`>= 44×44 px`). Responsive at `375 / 768 / 1024 / 1440 px` with zero page-level horizontal scroll.
   - **Clickable Option Position Detail Drawer** (keyboard accessible, `Escape` closes and restores focus):
     - **Both-Sides Option Payoff SVG Chart** powered by `computeOptionPayoffProfile`: plots Long Leg(s) dashed curve, Short Leg(s) dashed curve, Combined Net Structure solid curve, vertical Spot Price line, Breakeven vertical markers, Max Profit (`"Unlimited"` when `null`) and Max Loss callouts, and `scaleMode` subtitle (`"0 staged (per-contract preview)"` when `contracts === 0`).
     - **Parameters & Greeks Table**: per-leg side, call/put, strike, expiry, DTE, entry price, delta/gamma/theta/vega/IV, net debit/credit, breakevens.
     - **Gate-by-Gate Breakdown & Standing Exit Rule**: all 5 Vertex safety gates, and the bid/ask gate when the plan has one, with status icon + text + detail, plus the standing exit rule text.
     - **Preference Controls**: radio/button selection (`Manual pending`, `Approve proposal`, `Auto-rebalance eligible` [disabled unless `executionMode === "auto_eligible_intraday"` and `allGatesPassed`], `Skip`) + optional note input (max 500 chars) + `"Save preference"` button (`>= 44×44 px`). Shows disabled pending state while saving, preserves typed note on error with inline error alert, and renders disabled with `"Read-only viewer"` notice when `viewerReadOnly === true`.
   - **Active Market Notes Context (`<details>`)**: lists each note's theme, stance, confidence, review-by date, and explicit claim verification counts (`supported / contradicted / unverified / cannotCheck`).
   - **Complete States**: Loading skeleton (fixed height), Empty state (no daily plan ingested yet), Error state with retry, and Viewer read-only state.

### 3.5 Operator-Host 24/7 Midnight Generator, PDF, Interactive HTML, Timer, and Delivery

Requirement classification: **Host automation** (installed on the private operator host at `~/.local/bin/vertex-daily-redeployment` and `~/.config/systemd/user/vertex-daily-redeployment.{service,timer}`; private hostnames, emails, channel IDs, and credentials live only in host env files with mode `0600` and never in this repository).

1. **Configuration & Security**:
   - Reads `$VERTEX_ORIGIN`, `$GOLIVE_KEY_FILE`, optional `$REDEPLOYMENT_REFERENCE_NLV_USD`, `$RIG_REPORTS_ORIGIN`, `$FIRSTMATE_CHANNEL_ID`, and `$REDEPLOYMENT_EMAIL_TO` from host env config (`0600` owner-only key check; HTTPS required for non-loopback origins; no userinfo/path/query/fragment; `redirect: "error"`; keys never logged or printed).
   - Guards concurrent runs with `flock -n`.
2. **Data Collection (read-only)**:
   - Queries live Vertex oRPC (`?data=` + `x-api-key` + `origin` header): `marketRegime/get`, `goLiveDrafts/queue` (authoritative target sleeves), `breadth90/get`, `sectorRotation/snapshot`, and `marketNotes/list` (`scope: "active"`).
   - Reads local daily CSVs (`$GOLIVE_DATA_DIR`) and real option-chain snapshots (`$GOLIVE_CHAIN_STORE/<latest-date>/`) for live strikes, bids/asks, and Greeks. Never fabricates Black-Scholes quotes if an underlying lacks real chain/spot inputs; marks missing feeds explicitly.
   - Determines `nlvReferenceUsd` from `$REDEPLOYMENT_REFERENCE_NLV_USD` (`nlvSource: "configured_reference"`) or the documented model reference NLV (`$360,000`, `nlvSource: "model_reference"`), stamped transparently in `sourceMetadata`.
3. **Defined-Risk Proposal Engine**:
   - Reconciles the target buckets (`Trend & index beta`, `Option premium`, `Momentum rotation`, `High-beta / AI satellite`, `Dip buying`, `Copy trading`) against live `marketRegime` (`risk_off` / `mixed` / `risk_on`), `breadth90`, and `sectorRotation` quadrants.
   - Emits only valid single-expiry defined-risk option structures (`callDebitVertical`, `putDebitVertical`, `putCreditVertical`, `callCreditVertical`, `longCall`, `longPut`) with phased Gantt windows (`Immediate Open`, `T+1..T+3 Confirm`, `Conditional Thrust / Regime Flip`, `Monthly Roll`, `Intraday 0DTE Auto-Eligible`).
   - Verifies all 5 standing gates locally before rendering charts and reports.
4. **Static Dark Charts + PDF + Interactive HTML**:
   - High-DPI dark static PNG charts (zero pan/zoom): `allocation-pies.png`, `deployment-gantt.png`, and per-position `payoff-<positionKey>.png` showing Long Leg(s), Short Leg(s), Combined Net P&L, Spot, Breakevens, and Max Profit/Loss.
   - **PDF (`md2pdf`)**: terse, visual-heavy dark PDF saved to `~/Documents/reports/vertex-daily-redeployment-YYYY-MM-DD.pdf` (plus `latest` symlink), page images verified via `pdftoppm`.
   - **Interactive HTML (`report-page`)**: built atomically in a temp directory and swapped into `~/Documents/reports/web/vertex-daily-redeployment/` (served at `https://omarchy-rig.example-tailnet.ts.net/reports/vertex-daily-redeployment/`), zero stale PNGs left behind, static `<img>` charts, clickable native `<dialog>`/drawer per position showing both-sides payoff PNG + parameters + Greeks + gate verdicts, safely escaped `<script type="application/json">` (`</` -> `\u003c/`) rendered via `textContent`, plus foldable syntax-highlighted plan JSON.
5. **Vertex Postgres Push, CLI Flags, Exit Codes, and Delivery**:
   - Pushes `POST ${VERTEX_ORIGIN}/api/orpc/dailyRedeployment/ingest` with `x-api-key` and `redirect: "error"`.
   - **CLI Flags & Exit Codes**:
     - `--date YYYY-MM-DD`: override `America/New_York` plan date.
     - `--dry-run`: writes artifacts to `/tmp/vertex-daily-redeployment-dry-run-<date>/` and implies `--no-post --no-ntfy --no-ingest --no-email`.
     - `--no-post`, `--no-ntfy`, `--no-ingest`: skip respective delivery step.
     - `--email`: opt-in `mutt` CLI email with PDF attached to `$REDEPLOYMENT_EMAIL_TO` (used for the initial build verification; OFF in the nightly systemd timer).
     - `--allow-predeploy-404`: tolerates HTTP `404` on `dailyRedeployment/ingest` prior to off-hours `vertex-web` deploy and stamps a visible `PORTAL_SYNC_SKIPPED (pre-deploy)` note in the FIRSTMATE post; non-404 ingest errors fail with exit `1`.
     - Exit codes: `0` success, `1` generation/ingest/delivery failure or missing both live and local data, `2` invalid CLI args or insecure key-file permissions.
   - **Schedule**: Systemd user unit `vertex-daily-redeployment.service` + `vertex-daily-redeployment.timer` on `*-*-* 15:45:00 America/New_York` with `AccuracySec=1s` (pre-16:00 ET close, 24/7 including weekends; moved from `00:00 ET` on 2026-12-19 per owner Discord message (private) after benchmarking runtime under 5 minutes) with `Persistent=true` (guarded by `flock -n` and explicit `scheduledSlot` vs `generatedAt` timestamps).

### 3.6 Bid/Ask Check, Blocked List, and Bottom Verdict

Added 2026-12-24 (card `vertex-portal-redeploy-bid-ask-gate`, migration `0128_redeployment_bid_ask_gate`). Display and proposal intent only: no order, arming, or risk-cap change.

All three `dailyRedeployment.ingest` fields may be absent or `null`, so older payloads and stored plans stay valid:

| Field | Shape | Without the field |
| --- | --- | --- |
| `positions[].bidAskCheck` | `{ status: "pass" \| "blocked" \| "not_live", detail }` | The position keeps five gates (`Pass (5/5)`); the page does not invent a sixth verdict |
| `blockedProposals` | Up to 50 `{ positionKey, symbol, structure, reason }` | Empty list, section hidden |
| `bottomVerdict` | `{ verdict: "wait" \| "confirmed_bottom", reason }` | `null`, banner hidden |

- **Sixth gate**: `latest` returns it as `gates[]` entry `bid_ask_spread` with `status` next to `passed`. Only `pass` sets `passed: true`. `not_live` means that the spread was not verified, so it is shown as `Quotes not live`, never as a pass or a block.
- **Approval**: `setPreference` refuses `approved_proposal` and `auto_rebalance_eligible` for `blocked` and `not_live`, the same rule as the other gates. A same-day re-ingest whose check is no longer `pass` resets such a saved preference to `manual_pending`.
- **Ingest counts**: `allPassedCount + blockedCount + quotesNotLiveCount = positionCount`. A position with any blocked gate counts as blocked, also when its quotes were not live.
- **Blocked list**: every trade that the bid/ask check blocked. The generator reports the trades that it left out of `positions`; ingest adds each blocked position that the list omits, with its check detail as the reason. A listed trade that is also in `positions` must have `bidAskCheck.status: "blocked"` and the same symbol and structure. Ingest rejects contradictions and duplicate keys.
- **Free text**: `detail` and `reason` are returned unredacted to API keys, like `rationale`. The generator must keep account dollar amounts and contract counts out of them.
- **Generator**: it must send these fields only after the off-hours `vertex-web` deploy, because an older portal rejects unknown keys.

---

### 3.7 Overlap with Holdings (card `vertex-redeployment-overlap-column`)

**Problem.** The plan checks max loss and premium caps. Nothing said that an idea moves with a name already held.

**Design.** A separate operator read, `dailyRedeployment.holdingsOverlap({ planDate? })`, gives for each symbol of a stored plan:

- the highest correlation of one year of daily returns with a held name, that name, the number of common returns and how many held names were compared;
- the beta to SPY and its number of returns;
- or `no_estimate` with the reason, for each of the two.

| Decision | Choice | Why |
| --- | --- | --- |
| Where it is calculated | At read time, not in the generator and not in the stored plan | Works for every stored plan; `latest`, ranking, sizes and gates cannot change. A test pins the SHA-256 of a `latest` answer computed with the code before this change |
| Return loader | `loadRiskHistory` (`server/portfolio-risk.ts`) and `historyReturns` (`portfolio-risk/history-returns.ts`), both shared with the portfolio risk report | One cache, one IBKR pacing budget, the same limits: 60 to 250 daily returns |
| Load order | SPY, held names, ideas | A maximum over a part of the held names can miss the real one |
| Held names | Underlyings of open stock and option rows of `ibkr-monitor` | Other rows (for example futures) are counted as not compared |
| Share classes | `BRK-B`, `BRK.B` and `BRK B` are one name, requested as `BRK B` | The IBKR form that the history service takes and the risk report requests |
| Unknown holdings | A failed read, or no stock or option name without a live connection, gives "no estimate"; the beta stays | An unready position feed is unknown, not zero |
| Access | Operators and the read-only agent viewer; no API key and no guest | The answer names held positions |

**Limits.** The numbers compare share prices, not option direction or size: a put gains when its underlying falls. The highest value is signed, so a strong negative correlation is not shown when another name is higher. An idea on a name already held shows 1.00 with itself and "Name already held". With a cold cache the history service serves about 6 symbols in 2 minutes, so a large plan fills in over several reads; the "Check overlap again" button reads only the overlap. No gate, size or rank reads these numbers.

## 4. Acceptance Criteria & Verification Plan

1. **Contract, Math, Isolation, and DB tests**: Unit tests for `validateOptionStructureLegs`, `computeOptionPayoffProfile`, `evaluateRedeploymentGates` (all 5 gates + aggregate per-name premium cap + 3x ETF exclusion + `contracts === 0`), `daily-redeployment-repository` (idempotent upsert, structural-fingerprint preference preservation vs reset, `setPreference`), oRPC `dailyRedeployment.*` access control (operator session, agent viewer read-only, API-key redaction, read key vs write key, `Cache-Control: private, no-store`), and a static source-scan test verifying zero imports of order gateways, `vertex-orders`, or `nautilus-arm`.
2. **UI tests**: Vitest + React Testing Library tests for `/redeployment`, donut chart (including zero-sum fallback), Gantt timeline, rebalance table, clickable payoff detail drawer (`Escape` close, date-change close, `maxProfitUsd === null` -> `"Unlimited"`, `contracts === 0` label), preference staging/saving/error/viewer-disabled states, Market Notes claim-status badges, and navigation/session/robots tests.
3. **Repository gates**: `node scripts/public-names.ts`, `bun run test:json-data`, `bun run openapi:generate`, `bun run verify:prepush`, 100% coverage on all new/modified files, fresh-context review at exact HEAD, PR with dark before-vs-after graphic + `Agent review:` + `Owner decision:` lines, full CI green, merged via `scripts/merge-pr`.
4. **Follow-up deploy card**: File a `risk=service-deploy` follow-up card for off-hours QuantVPS `vertex-web` deployment.
5. **Live host verification**: Enable `vertex-daily-redeployment.timer`, run `~/.local/bin/vertex-daily-redeployment` live, verify PDF page PNGs (`pdftoppm`), verify `HTTP 200` and headless dark-mode Chrome screenshots (`1440px` and `375px`) on the HTML report, verify FIRSTMATE post + `ntfy` push + initial `mutt` CLI email with PDF attached.

---

## 5. Failure Modes and Mitigations

| Failure Mode | Behavior | Mitigation / Recovery |
| --- | --- | --- |
| Live Vertex endpoint unreachable at midnight | Logs exact HTTP error and falls back to local CSVs + option-chain snapshots with explicit stale `asOf` timestamps; exits `1` if both live and local data are absent | Operator sees exact data age; no `"unknown"` placeholder |
| `dailyRedeployment.ingest` returns `404` before off-hours `vertex-web` deploy | With `--allow-predeploy-404`, logs `PORTAL_SYNC_SKIPPED (pre-deploy)` in output + FIRSTMATE post and completes PDF/HTML/ntfy delivery; non-404 errors exit `1` | Once off-hours `vertex-web` deploy lands, remove `--allow-predeploy-404` and backfill Postgres cleanly |
| Proposal breaches 2% max loss, premium cap, or selling exclusion | Server recomputes metrics from `legs`, stores position with `allGatesPassed: false` (`Blocked`), and `setPreference` refuses `approved_proposal` / `auto_rebalance_eligible` | Visible as `Blocked` with exact failing gate detail |
| Re-run on same date after operator saved preference | Compares canonical structural fingerprint `(structure, contracts, sorted legs)` | Preserves preference across Greek/price ticks; resets to `manual_pending` only if structure/strikes/expiry/contracts changed, an approved position no longer passes every gate, or an auto-eligible position lost its intraday mode |
| Local `md2pdf`, `report-page`, FIRSTMATE, or `ntfy` error | Atomic temp staging prevents corrupting previous live HTML; script prints failing step and exits `1` | Prior live HTML report remains intact; systemd flags unit failure for retry/triage |
| Weekend / holiday midnight run | Uses latest Friday close + option-chain snapshot with explicit `asOf` timestamps | Proposals remain valid for next session open and 24/7 review |
