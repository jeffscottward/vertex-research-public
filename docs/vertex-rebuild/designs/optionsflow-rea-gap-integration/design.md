# OptionsFlow REA Gap Integration (GEX Strike Profile, Heatmap Expiry Scope, Option Tape Filters)

![Before and after: Vertex GEX strike profile, heatmap expiry scope, and option tape filters (MOCK)](before-after.svg)

Figure 1 is a mock illustrating the GEX strike-bar profile (Net GEX, Call vs Put, Call GEX, Put GEX modes), hedged dealer regime banner, heatmap expiry scope controls, and option tape multi-filter chips with Sweep Share and Break-Even Price.

![OptionsFlow REA feature coverage breakdown and Vertex clean-room data flow](data-flow.svg)

## Overview

Research view only. Nothing in this change places, changes, or cancels an order, arms trading, or changes a risk setting. Zero proprietary source code, styles, or copyrighted assets from third-party platforms are copied.

- **Card:** `vertex-optionsflow-rea-gap-integration`
- **Surfaces:**
  - `OptionsAnalyticsPanel` on `/charts` and `/stock/<symbol>?tab=analytics`: adds `GexStrikeProfilePanel` above the strike table and adds an expiration-window scope control to `GreekHeatmapPanel`.
  - `FlowOptionTapePanel` on `/flow`: raises the loaded print window from `50` to `200` (`FLOW_OPTION_PRINTS_MAX_LIMIT`), adds an inline multi-filter chip bar, displays filtered-slice metrics separately from full-window server totals, and adds `DTE` and `BEP` columns.
- **Contracts touched:** `packages/api/src/contracts/options-analytics.ts` (`ExposureStrikeSchema`, `ExposureSectionSchema`), regenerated `packages/api/openapi.json`. `flow.optionPrints` (`FlowOptionPrintsSchema`) already returns every field required by the `/flow` option tape and needs no contract change.
- **Data sources and quota:** Zero extra QuantData requests and zero new vendors. All added fields derive from existing cached QuantData payloads (`optionsAnalytics.snapshot`, `optionsAnalytics.greekHeatmap`) and existing stored Postgres prints (`flow.optionPrints`).

## Acceptance Check

1. `optionsAnalytics.snapshot` returns non-optional nullable `callGex`, `putGex`, and `shareOfGrossGammaPct` on every `exposure.strikes[]` item and `totalCallGex`, `totalPutGex` on `exposure`, with zero additional QuantData requests.
2. `GexStrikeProfilePanel` renders a hedged dealer regime banner, 4 mode toggle buttons (`Net GEX`, `Call vs Put`, `Call GEX`, `Put GEX`), horizontal strike bars with explicit level badges (`Spot`, `Flip`, `Call wall`, `Put wall`, `King`, `+1σ EM`, `−1σ EM`), and a keyboard-accessible strike inspector card.
3. `GreekHeatmapPanel` supports 4 cumulative expiry scopes (`All`, `0DTE`, `≤7D`, `≤35D`) applied uniformly to both single-metric and `Compare all` views, hiding the all-expiry gamma flip on narrowed scopes with an explicit scope caveat.
4. `FlowOptionTapePanel` requests up to `200` prints, provides inline multi-filter chips with explicit reset, displays `DTE` and `BEP` per row, and clearly distinguishes full-window server totals from filtered loaded-print metrics (`Matched`, `Net premium`, `Put/Call vol`, `Sweep share`).
5. Every created and touched source file reaches 100% statements, branches, functions, and lines coverage; `bun run verify:prepush` and hosted `ci-gate` pass green.

## Contracts and Formulas

### 1. Split Call/Put/Net GEX Exposure (`packages/api/src/contracts/options-analytics.ts`, `packages/api/src/server/options-analytics-engine.ts`)

`exposure()` is updated to compute call and put gamma exposure separately using zero-rate Black-Scholes (`blackScholesGamma`), the sign convention **dealers long calls (+), short puts (−)**, and scale `100 · S² · 0.01`:

- **All-or-nothing nullity rule:** when `spot === null`, `spot <= 0`, `model === null`, `callIv === null`, or `putIv === null`, all three fields (`callGex`, `putGex`, `gex`) and `shareOfGrossGammaPct` are `null`.
- **Per-strike values (when priced):**
  - `callGex = row.callOpenInterest * blackScholesGamma(spot, row.strike, callIv, model.years) * scale` (always `>= 0`).
  - `rawPut = row.putOpenInterest * blackScholesGamma(spot, row.strike, putIv, model.years) * scale`; `putGex = rawPut === 0 ? 0 : -rawPut` (normalizes `-0` to `0`, always `<= 0`).
  - `gex = callGex + putGex` (exact additive identity).
- **Gross gamma concentration (`shareOfGrossGammaPct`):**
  - Denominator `totalGrossGamma = Σ_i (Math.abs(callGex_i) + Math.abs(putGex_i))` summed across all priced strikes in `ExposureEstimate.strikes` (all in-range strikes, not only the 80 displayed rows).
  - For each priced strike: `totalGrossGamma === 0 ? 0 : Math.round(((Math.abs(callGex) + Math.abs(putGex)) / totalGrossGamma) * 1000) / 10`.
  - Measures total gross gamma concentration at the strike so opposing call and put gamma do not cancel to 0%. The UI explicitly notes that displayed strikes are a subset of in-range strikes, so displayed percentages may sum to less than 100%.
- **Totals on `ExposureSectionSchema`:**
  - `totalCallGex`: sum of `callGex` across all priced strikes in `ExposureEstimate.strikes` (`null` when no strike is priced).
  - `totalPutGex`: sum of `putGex` across all priced strikes in `ExposureEstimate.strikes` (`null` when no strike is priced; `-0` normalized to `0`).
  - `totalGex`: `totalCallGex + totalPutGex` (`null` when no strike is priced).
- **Required nullable schema fields:** `callGex`, `putGex`, `shareOfGrossGammaPct`, `totalCallGex`, and `totalPutGex` use `finite.nullable()` (not `.optional()`). All test and lab fixtures are updated alongside the schema.
- **Client-derived fields (not duplicated on the wire):** `distanceFromSpotPct`, `expectedMoveHigh` (`spot + dailyMove`), and `expectedMoveLow` (`spot - dailyMove`) are derived in the client view model from existing `spot`, `strike`, and `context.levels.dailyMove`.
- **Wall/King pinning:** `displayStrikes()` continues selecting up to 55 strikes nearest spot plus top 25 by OI, and `exposure()` pins the strikes with largest positive `gex` (call wall), most negative `gex` (put wall), and largest `|gex|` (king node) into `section.strikes` so strike-bar badges never miss a wall.
- **MCP compact summary:** `packages/api/src/server/mcp.ts` keeps its existing compact summary unchanged; `totalCallGex` and `totalPutGex` remain available on the full `optionsAnalytics.snapshot` response.

### 2. Hedged Dealer Regime Banner (`apps/web/src/features/options-analytics/gex-strike-profile-model.ts`)

Pure view-model builder honoring the caveat policy in `packages/api/src/server/gex-context.ts`:

- **Regime headlines (one-to-one mapping with `GexContext["regime"]`):**
  - `"positive"`: `"Positive GEX — dealer hedging tends to dampen moves (estimate, not a range promise)"`
  - `"negative"`: `"Negative GEX — dealer hedging tends to amplify moves (estimate, not a trend promise)"`
  - `"zero"`: `"Net GEX is exactly $0"`
  - `"no_data"`: `"No GEX estimate (missing spot or option-chain IV)"`
- **Spot-vs-flip placement (when both `spot` and `flip` are non-null):**
  - Near threshold: `dailyMove !== null && dailyMove > 0 ? 0.25 * dailyMove : spot * 0.0025`.
  - `|spot - flip| <= threshold` → `"Spot is near Gamma flip ($X.XX)"`.
  - `spot > flip` → `"Spot is above Gamma flip ($X.XX)"`.
  - `spot < flip` → `"Spot is below Gamma flip ($X.XX)"`.
- **Expected move band:** when `spot !== null` and `dailyMove !== null`, displays `"±1σ daily expected move: $LOW – $HIGH"`.
- **Price-level markers on strike rows:** `Spot`, `Flip`, `+1σ EM`, and `−1σ EM` are attached to their nearest strike row within the displayed range (or shown in the summary strip when outside the ladder), alongside exact-strike badges for `Call wall`, `Put wall`, and `King`.

### 3. Expiration Scope Filter on Greek Heatmap (`apps/web/src/features/options-heatmap/view-model.ts`, `apps/web/src/components/portal/greek-heatmap-panel.tsx`)

Four cumulative expiry-window scopes (`GreekHeatmapExpiryScope = "all" | "0dte" | "7d" | "35d"`, displayed as `All`, `0DTE`, `≤7D`, `≤35D`):

- `all`: identity — returns `GreekHeatmapOutput` verbatim (server totals, server marks, and server flip untouched).
- `0dte`: keeps expiries with `exp.dte === 0`.
- `7d`: keeps expiries with `exp.dte <= 7` (cumulative, includes 0DTE).
- `35d`: keeps expiries with `exp.dte <= 35` (cumulative, capped by server's `MAX_HEATMAP_EXPIRIES = 10`).

Pure function `filterGreekHeatmapByScope(data: GreekHeatmapOutput, scope: GreekHeatmapExpiryScope): FilteredGreekHeatmap`:

- Applied **once** in `GreekHeatmapPanel` before both the single-metric grid and `HeatmapCompareGrid` (`compareAll`).
- Resets to `"all"` when `symbol` changes (local `useState`, kept across manual refresh).
- Filters `expiries` and every metric's `rows[].values`, `expiryTotals`, `total`, `grandTotal`, and `marks` across **all five metrics** (`gex`, `vex`, `charm`, `dex`, `volumeGex`).
- Sets `marks.flip = null` on **all five metrics** whenever `scope !== "all"` so `buildHeatmapGridView`'s reference-flip fallback never renders an all-expiry flip on a narrowed scope.
- Reuses the exact tie-break rules of `greek-heatmap-engine.ts` (`betterTie`: nearer spot, then higher strike for king/callWall and lower strike for putWall).
- Emits an explicit `scopeNote` rendered in `data-heatmap-scope-note`:
  - Empty match: `"No returned expiries fall inside this window."`
  - Matches all returned expiries (`filteredCount === totalCount`): `"Showing all N returned expiries (same as All)."`
  - Narrowed subset: `"Totals and marks cover the N displayed strikes in the selected expiry window; gamma flip is shown on All expiries only."`

### 4. Multi-Filter Option Tape, Sweep Share, BEP, and DTE (`apps/web/src/features/flow/format.ts`, `apps/web/src/features/flow/option-tape-view-model.ts`, `apps/web/src/components/portal/flow/flow-option-tape-panel.tsx`)

- **Fetch limit:** raise `FlowOptionTapePanel`'s `optionPrints` request from `limit: 50` to `limit: 200` (`FLOW_OPTION_PRINTS_MAX_LIMIT`, no wire change).
- **NY calendar date helper:** add `nyIsoDate(isoTimestamp: string): string` in `apps/web/src/features/flow/format.ts` (`America/New_York` `YYYY-MM-DD`) and `printDte(expiry: string, at: string): number` (calendar days from NY trade date to `expiry`, floored at `0`).
- **Explicit filter predicates (`OptionTapeFilters`):**
  - `right`: `"all" | "call" | "put"` → `print.right === right`
  - `sentiment`: `"all" | "bullish" | "bearish" | "neutral"` → `print.sentiment === sentiment`
  - `kind`: `"all" | "sweep" | "block" | "split" | "other" | "unusual" | "golden"` →
    - `"sweep"`: `print.consolidation === "sweep" || print.goldenSweep`
    - `"block"`: `print.consolidation === "block"`
    - `"split"`: `print.consolidation === "split"`
    - `"other"`: `print.consolidation === "other"`
    - `"unusual"`: `print.unusual`
    - `"golden"`: `print.goldenSweep`
  - `side`: `"all" | "above_ask" | "ask" | "mid" | "bid" | "below_bid" | "not_classified"` → `print.side === side`
  - `minPremium`: `0 | 50_000 | 100_000 | 250_000 | 500_000` → `print.premium >= minPremium`
  - `dte`: `"all" | "0dte" | "7d" | "30d" | "leaps"` → `0dte` (`=== 0`), `7d` (`<= 7`), `30d` (`<= 30`), `leaps` (`>= 365`).
- **State lifetime:** local `useState`, reset to default when `ticker` changes, preserved across window change and manual refresh.
- **Per-row columns (`OPTION_TAPE_HEADERS`):** `["Time (ET)", "Contract", "DTE", "Side", "Sentiment", "Size", "Price", "BEP", "Premium", "Kind"]`.
  - `dte`: `${dte}d` (`0d`, `3d`, etc.).
  - `bep`: `print.price === null ? "no price" : formatPrice(print.right === "call" ? print.strike + print.price : print.strike - print.price)`.
- **Honest separation of metrics:**
  - Full-window server summary stays labeled `"Full window totals"` (`data.summary`).
  - Filtered slice strip renders below the filter chips labeled `"Loaded tape slice (newest N prints)"` showing:
    - `Matched`: `${matched} / ${loaded}` (`loaded = data.prints.length`)
    - `Net premium`: `callPremium - putPremium` over matched prints
    - `Put/Call vol`: `putContracts / callContracts` formatted `0.00x` (`"no calls"` when `callContracts === 0`)
    - `Sweep share`: `(sweepPremium / totalPremium) * 100` formatted `0.0%` (`"no premium"` when `totalPremium === 0`), where sweeps include golden sweeps (`print.consolidation === "sweep" || print.goldenSweep`).

## UI and Accessibility

- **GEX Strike Profile (`GexStrikeProfilePanel`):** rendered above the raw strike table in `OptionsAnalyticsPanel` (existing strike table remains intact without duplicating its bar column or keeping it compact for tabular scan). Uses `role="group"` + `aria-pressed` toggle buttons (`min-h-11`), semantic `--vx-viz-*` tokens, explicit text badges, and clickable/keyboard-selectable strike rows opening an inline Strike Detail card.
- **Greek Heatmap Expiry Scope:** 4 `aria-pressed` toggle buttons (`min-h-11`) in a `role="group"` bar (`aria-label="Expiration window"`) next to the metric tabs.
- **Option Tape Filter Chips:** compact `role="group"` filter chip rows (`min-h-11` buttons with `aria-pressed`), active filter count + `Reset filters` button, and explicit empty-match guidance.

## Files Created and Changed

- **Created:**
  - `docs/vertex-rebuild/designs/optionsflow-rea-gap-integration/design.md`
  - `docs/vertex-rebuild/designs/optionsflow-rea-gap-integration/goldfish_review_report.md`
  - `docs/vertex-rebuild/designs/optionsflow-rea-gap-integration/before-after.svg`
  - `docs/vertex-rebuild/designs/optionsflow-rea-gap-integration/data-flow.svg`
  - `apps/web/src/features/options-analytics/gex-strike-profile-model.ts`
  - `apps/web/src/features/options-analytics/gex-strike-profile-model.test.ts`
  - `apps/web/src/components/portal/gex-strike-profile-panel.tsx`
  - `apps/web/src/components/portal/gex-strike-profile-panel.test.tsx`
- **Modified:**
  - `packages/api/src/contracts/options-analytics.ts` + generated `packages/api/openapi.json`
  - `packages/api/src/server/options-analytics-engine.ts`
  - `packages/api/src/options/options-analytics.test.ts` (and fixtures matching `ExposureStrikeSchema` / `ExposureSectionSchema`)
  - `apps/web/src/components/portal/options-analytics-panel.tsx` + `.test.tsx`
  - `apps/web/src/features/options-heatmap/view-model.ts` + `.test.ts`
  - `apps/web/src/components/portal/greek-heatmap-panel.tsx` + `.test.tsx`
  - `apps/web/src/features/flow/format.ts` + `.test.ts`
  - `apps/web/src/features/flow/option-tape-view-model.ts` + `.test.ts`
  - `apps/web/src/components/portal/flow/flow-option-tape-panel.tsx` + `.test.tsx`
  - `apps/web/src/lab/fixtures/market.ts` (and any test fixtures constructing `ExposureSection`)

## Verification Plan

1. Regenerate and verify OpenAPI (`bun run openapi:generate && bun run openapi:check`).
2. Run focused Vitest suites with `--coverage` confirming **100% statements, branches, functions, and lines** on every created and modified source file.
3. Run `bun run verify:prepush`.
4. Verify responsive rendering and dark/light visuals + attach dark before-vs-after graphic via `pr-visual`.
5. Run fresh-context diff review (`omp --no-session --model anthropic/claude-opus-5-5`) at exact pushed HEAD, confirm `ci-gate` green, and merge via `scripts/merge-pr`.
