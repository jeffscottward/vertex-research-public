# Horizon Driver Alignment for Vertex Research

![Before vs After: Horizon Driver Alignment](before-after.svg)

![Canonical 8x5 Horizon-Driver Weight Matrix and Defined-Risk DTE Spectrum](horizon-matrix.svg)

- **Card**: `vertex-horizon-driver-alignment`
- **Date**: 2026-12-05
- **Source**: Owner request, 2026-12-05, owner Discord message (private) — *"Is there some way we can bake this into our strategies on Vertex research"* (referencing the "What drives stock prices over time?" 8-horizon driver framework).
- **Review Record**: [goldfish_review_report.md](goldfish_review_report.md) (consolidated EGM Goldfish review; 7 `PROPOSE FIX` applied, `F3` resolved by preserving the owner exit rule verbatim, `F9`/`F10` guards upheld).
- **Requirement Classification**:
  - **Domain / Feature Vertical (Product Core for Vertex)**: Canonical 8-driver × 5-horizon taxonomy, weight matrix, mismatch detection, and defined-risk option DTE alignment in `@darkfactory/shared/horizon-drivers` and `@darkfactory/api`.
  - **Conventions Preserved**: Strict TypeScript, 100% coverage on all new files and all non-baseline touched files, Zod validation at contract boundaries, no JSON data files, no new paid data sources, options only / defined risk always, read-only research scoring (no live orders, no arming, no risk-setting or cap modifications).

## 1. Problem & Audit of Current Vertex Research

An audit of Vertex Research's strategy catalog (16 catalog migrations, 137 distinct tags), Strategy DSL (`packages/api/src/strategy-dsl.ts`), Research Lenses (`packages/api/src/deep-value-score.ts`, `packages/api/src/server/research-lenses.ts`), Research Screen (`packages/api/src/research-screen.ts`), and Pick-List Proposals (`packages/api/src/pick-lists/pick-list-proposal.ts`) identified four structural gaps:

1. **No shared horizon-driver model**: Strategies span intraday order flow (`market-intraday-momentum`, `flow-control-continuation`), weekly swing/sentiment (`qc-opex-week`, `triple-rsi`, `zscore-mean-reversion`), monthly macro/regime (`qc-gold-fed-model`, `qc-vix-term-gate`, `151-4-1-sector-momentum-rotation`), quarterly earnings (`post-earnings-strength-radar`, `analyst-upgrade-clusters`), and multi-year quality/compounder ideas (`quality-compounders-on-pullback`, `dividend-growth-buy-zones`), yet nothing models which price drivers actually govern each holding horizon.
2. **Flat, horizon-blind lens scoring**: TRUE SLAP Deep Value (`deep-value-score.ts`) weights all 8 criteria equally (`0–2` each), mixing 7 multi-year fundamental/durability/capital-allocation drivers (`price`, `upside`, `substance`, `timeHorizon`, `risk`, `longevity`, `alignment`) with 1 short-term timing proxy (`entry`: 52-week range and 50-day SMA). Rotation Matrix (`1D`, `1M`, `3M`, `6M`) carries no period-to-driver or defined-risk DTE mapping.
3. **Unchecked Strategy DSL DTE vs. signal horizon**: `StrategyOptionsSchema` validates numeric DTE invariants (`1 <= min <= target <= 400`, `target >= 7`, `exitDte < min`, `maxLossPct <= 2`), and `StrategyDefinitionSchema` enforces daily bars (`intraday` + `options` is already rejected), but does not warn when fast daily signals (`rvol`, short `rsi(2)`, `zscore`) pair with a `365–400 DTE` expiry, or when slow trend/macro signals (`sma(200)`, `vixTermStructure`, `volRegime`, `sectorRotation`, `series`) pair with a `7 DTE` expiry.
4. **Hardcoded Pick-List Proposal DTE window**: `packages/api/src/pick-lists/pick-list-proposal.ts` hardcodes `PROPOSAL_DTE_MIN = 90`, `PROPOSAL_DTE_MAX = 180`, and `PROPOSAL_TARGET_DTE = 120` without tying them to a canonical `1q` horizon profile or documenting that its 3 technical gates act as secondary entry-timing filters.

## 2. Canonical Taxonomy & Weight Matrix

### 2.1 Eight Price Drivers (Free & Existing Vertex Data Sources Only)

| Driver ID | Time Scale | Bucket Index | Price Driver | Existing Free / Paid-Already Vertex Sources |
| --- | --- | ---: | --- | --- |
| `news_headlines` | 1 day | 0 | News headlines | `market-news`, earnings calendar alerts, stress alerts, intraday volume spikes |
| `market_sentiment` | 1 week | 1 | Market sentiment | Options flow, put/call ratio, GEX/hedging pressure, Swinglytics, breadth-90, short RSI/momentum, congress/flow alerts |
| `macroeconomics` | 1 month | 2 | Macroeconomics | FRED / macro series, VIX term structure, vol regime, sector rotation (`1M`), IV rank, gold/Fed & oil macro models |
| `earnings_guidance` | 1 quarter | 3 | Earnings & guidance | Post-earnings strength radar, analyst upgrade clusters, quarterly SEC filings, `3M`/`6M` rotation |
| `growth_valuation` | 1 year | 4 | Growth & valuation | SEC EDGAR XBRL valuation & annual revenue growth (`price`, `upside`, `substance` in TRUE SLAP) |
| `earnings_cash_flow_growth` | 5 years | 4 | Earnings & cash flow growth | SEC EDGAR operating cash flow & cash runway (`timeHorizon` in TRUE SLAP), quality compounders, dividend growth |
| `competitive_advantages` | 10 years | 4 | Competitive advantages | SEC EDGAR multi-year reporting durability & balance-sheet strength (`longevity`, `risk` in TRUE SLAP) |
| `management_culture` | Decades | 4 | Management & culture | SEC EDGAR share-count buyback vs. dilution (`alignment` in TRUE SLAP), `insider-clusters` purchase confirmation |

### 2.2 Five Defined-Risk Option Horizons & Weight Matrix

Every column in `HORIZON_DRIVER_WEIGHTS` sums to **exact `1.00`** (checked via integer basis points in tests):

| Driver ID | `1d` (7–14 DTE, 7t) | `1w` (15–30 DTE, 21t) | `1m` (31–75 DTE, 45t) | `1q` (90–180 DTE, 120t) | `1y+` LEAPS (365–730 DTE, 450t) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `news_headlines` | **0.60** | 0.20 | 0.05 | 0.00 | 0.00 |
| `market_sentiment` | 0.25 | **0.45** | 0.20 | 0.05 | 0.00 |
| `macroeconomics` | 0.10 | 0.20 | **0.45** | 0.20 | 0.00 |
| `earnings_guidance` | 0.05 | 0.10 | 0.20 | **0.45** | 0.05 |
| `growth_valuation` | 0.00 | 0.05 | 0.10 | 0.20 | **0.30** |
| `earnings_cash_flow_growth` | 0.00 | 0.00 | 0.00 | 0.10 | **0.30** |
| `competitive_advantages` | 0.00 | 0.00 | 0.00 | 0.00 | **0.20** |
| `management_culture` | 0.00 | 0.00 | 0.00 | 0.00 | **0.15** |
| **Total** | **1.00** | **1.00** | **1.00** | **1.00** | **1.00** |

### 2.3 Defined-Risk Option-Form Mapping & Preserved Hard Rules

All horizons map exclusively to **defined-risk option structures** (never shares, never naked short options). Advisory `HorizonOptionForm` labels in `@darkfactory/shared/horizon-drivers` are explicitly distinct from the 4 executable vertical structures in `STRATEGY_OPTION_STRUCTURES` (`callDebitVertical`, `putDebitVertical`, `putCreditVertical`, `callCreditVertical`) and `StrategyOptionsSchema`'s `[1..400]` / `target: [7..400]` backtest-runner bounds (which are NOT widened in this card):

- **`1d` (Intraday / Event)**: `7–14 DTE` (`targetDte: 7`), `callDebitVertical`, `putDebitVertical`, `longCall`, `longPut`. Holding period is 1 day / event catalyst while maintaining calendar buffer above the owner's `-3 trading days` loser-cut rule; `1–6 DTE` maps to `1d` as `borderline` due to proximity to `-3 trading days`.
- **`1w` (Swing / Sentiment)**: `15–30 DTE` (`targetDte: 21`), `callDebitVertical`, `putDebitVertical`, `putCreditVertical`, `callCreditVertical`.
- **`1m` (Macro / Monthly)**: `31–75 DTE` (`targetDte: 45`), `callDebitVertical`, `putDebitVertical`, `putCreditVertical`, `callCreditVertical`, `longCalendarSpread`.
- **`1q` (Earnings / Quarterly)**: `90–180 DTE` (`targetDte: 120`), `callDebitVertical`, `putDebitVertical`, `longCall`, `longPut`. Matches `pick-list-proposal.ts` (`90–180 DTE`, target `120`).
- **`1y+` (LEAPS / Multi-Year)**: `365–730 DTE` (`targetDte: 450`), `leapsCallDebitVertical`, `leapsPutDebitVertical`, `leapsLongCall`, `leapsLongPut`. Matches `LEAPS_MIN_DTE = 365`.

Owner hard rules preserved verbatim (read-only metadata only; zero edits to execution, arming, orders, or risk-cap enforcement):

- Options only, defined risk always.
- Hard 2% max-loss gate per trade (`MAX_LOSS_PCT = 2`, `STRATEGY_OPTIONS_MAX_LOSS_PCT = 2`).
- Options exit rule (verbatim, no carve-outs): profitable options may run to expiry (closing at 15:45 ET on expiry day, never exercised); losing options close 3 NYSE trading days before expiry.

## 3. Architecture, Math Specification & Brick Boundaries

### 3.1 Pure Zero-Dependency Primitives (`packages/shared/src/horizon-drivers/index.ts`)

Exported via `"./horizon-drivers"` in `packages/shared/package.json` (`@darkfactory/shared/horizon-drivers`, zero runtime imports, `sideEffects: false`, 100% test coverage):

- **Disjoint DTE Bucket Mapping (`horizonBucketForDte(dte: number): OptionHorizonBucket | null`)**:
  - `!Number.isFinite(dte) || dte <= 0` → `null`
  - `(0, 14]` → `"1d"`
  - `(14, 30]` → `"1w"`
  - `(30, 89]` → `"1m"`
  - `(89, 364]` → `"1q"`
  - `[365, ∞)` → `"1y+"`
- **DTE Alignment Evaluation (`evaluateOptionDteAlignment(horizon, dte): OptionDteAlignment`)**:
  - Invalid `dte` (`null` bucket): `status: "mismatched"`, `dteBucket: null`, high-severity warning.
  - Inside optimal band (`minDte <= dte <= maxDte`): `status: "aligned"`.
  - Same canonical bucket as `horizon` (`dteBucket === horizon`) but outside optimal band (`1–6` for `1d`, `76–89` for `1m`, `181–364` for `1q`, `> 730` for `1y+`): `status: "borderline"` with an advisory note (for `1–6 DTE`, specifically noting proximity to the `-3 trading days` loser-cut rule).
  - Adjacent bucket (`|bucketIndex(dteBucket) - bucketIndex(horizon)| === 1`): `status: "borderline"` with a medium-severity mismatch warning.
  - Distant bucket (`|bucketIndex(dteBucket) - bucketIndex(horizon)| >= 2`): `status: "mismatched"` with a high-severity mismatch warning.
- **Signal Scoring & Mismatch Guard (`scoreHorizonSignals(horizon, signals): HorizonSignalScoreResult`)**:
  - Each `HorizonSignalInput` provides `{ driver, score, weight?, label?, role? }`, where `score` is clamped to `[0, 1]`, `weight` defaults to `1` (positive finite; non-positive/non-finite treated as `0`), and `role` defaults to `"thesis"` (`"entry_timing"` marks secondary entry filters).
  - Signals with `role === "entry_timing"` are recorded in `timingSignals` without entering core thesis scoring or firing thesis-mismatch errors.
  - For thesis signals: repeated signals for the same `driver` are first aggregated by simple (or `weight`-weighted) mean into one driver score, then weighted by `matrixWeight = HORIZON_DRIVER_WEIGHTS[horizon][driver]`.
  - Active weighted score: `weightedScore = sum(driverScore * matrixWeight) / sum(matrixWeight)` over supplied thesis drivers with `matrixWeight > 0`, or `null` when `sum(matrixWeight) === 0`.
  - `alignmentRatio`: `suppliedAlignedCount / totalThesisCount` (or `1` when no thesis signals are supplied).
  - Mismatch rule: a thesis signal fires a `HorizonMismatchWarning` **only when `matrixWeight === 0`** (positive canonical weights like `0.05` are intentional tail weights and do NOT fire mismatch warnings). Severity is `"high"` when `|driverBucketIndex - horizonBucketIndex| >= 2`, else `"medium"`.
  - `status`: `"aligned"` when `mismatches.length === 0`, `"mismatched"` when `weightedScore === null` or any `"high"` mismatch dominates (`alignmentRatio < 0.5`), else `"mixed"`.
- **Deterministic Strategy Classifier (`classifyStrategyHorizon(input)`)**:
  - Precedence: (1) explicit `declaredHorizon` (`confidence: "explicit"`), (2) explicit `timeframe` (`"5m"`/`"15m"` → `"1d"`, `"1w"` → `"1m"` when no stronger tag) or explicit DTE param/target (`dteTarget`), (3) deterministic token scoring across `tags`, `slug`, `name`, `section`, `description` mapped to driver/horizon keywords (highest score wins; tie-breaker favors shorter explicit horizon tag over generic text), (4) fallback `"1m"` with `confidence: "inferred"`.
  - Evaluates any detected off-horizon drivers against the inferred horizon and, when `dteTarget` is present, runs `evaluateOptionDteAlignment`.
- **Lens Helpers**:
  - `DEEP_VALUE_CRITERION_DRIVERS`: maps `price`, `upside`, `substance` → `growth_valuation` (`thesis`), `timeHorizon` → `earnings_cash_flow_growth` (`thesis`), `longevity`, `risk` → `competitive_advantages` (`thesis`), `alignment` → `management_culture` (`thesis`), and `entry` → `market_sentiment` (`entry_timing`).
  - `evaluateDeepValueHorizonAlignment(criteria, targetHorizon = "1y+")` scores the 8 criteria (`score / 2` normalized to `[0, 1]`, omitting `null` missing scores) via `scoreHorizonSignals`.
  - `rotationMatrixHorizonAlignment(period: "1D" | "1M" | "3M" | "6M")` maps `"1D" -> "1d"`, `"1M" -> "1m"`, `"3M" -> "1q"`, `"6M" -> "1q"` (with `1y+` growth/valuation secondary context).

### 3.2 API Contracts & Integrations (`packages/api/`)

Every runtime export in `@darkfactory/shared/horizon-drivers` and `packages/api` has an active production consumer (verified by `bun run lint:knip`). `scripts/research-lenses/*` is intentionally **not** modified to import workspace packages (it runs via `git archive` with zero `node_modules`). No Postgres migration is added (`horizonAlignment` is computed deterministically on read).

1. **`packages/api/src/contracts/horizon-drivers.ts`** (re-exported via `packages/api/src/index.ts`):
   - Zod schemas (`PriceDriverIdSchema`, `OptionHorizonBucketSchema`, `HorizonMismatchSeveritySchema`, `HorizonMismatchWarningSchema`, `HorizonOptionFormSchema`, `OptionDteAlignmentSchema`, `HorizonAlignmentSummarySchema`).
2. **Strategy Library** (`packages/api/src/contracts/strategy-library.ts`, `packages/api/src/strategy-library.ts`, `packages/api/src/server/strategy-library.ts`):
   - Add `horizonAlignment: HorizonAlignmentSummarySchema.optional()` to `StrategySummarySchema`.
   - `strategyLibrary.list` and `strategyLibrary.get` populate `horizonAlignment` on every returned strategy via `strategyHorizonAlignment(row)`.
3. **Strategy DSL Validation** (`packages/api/src/strategy-horizon-alignment.ts`, `packages/api/src/contracts/strategy-definitions.ts`, `packages/api/src/server/strategy-definitions.ts`):
   - `evaluateStrategyDefinitionHorizonAlignment(definition)` inspects `intraday`, `entry`/`exit` expressions (`rvol`, short `rsi`, `zscore`, `sma` lengths), `filters` (`vixTermStructure`, `volRegime`, `sectorRotation`, `series`), and `options.dte` / `portfolio.legs[].options.dte`.
   - Surfaces `horizonAlignment: HorizonAlignmentSummarySchema.optional()` on the `ok: true` branch of `StrategyDefinitionValidateOutputSchema`, populated by `backtestRuns.definitions.validate`.
4. **Research Lenses** (`packages/api/src/deep-value-score.ts`, `packages/api/src/contracts/research-lenses.ts`, `packages/api/src/server/research-lenses.ts`):
   - Add `horizonAlignment: HorizonAlignmentSummarySchema.optional()` to `RotationMatrixOutputSchema`, `DeepValueRowSchema`, `DeepValueOutputSchema`, and `DeepValueScoreOutputSchema`.
   - `scoreDeepValueTicker` computes per-row `horizonAlignment` (`1y+` LEAPS, keeping `total`/`normalized` unchanged for backwards compatibility).
   - `fetchRotationMatrix`, `fetchDeepValue`, and `scoreDeepValueSymbol` attach `horizonAlignment`.
5. **Pick-List Proposals & Research Screen** (`packages/api/src/contracts/pick-lists.ts`, `packages/api/src/pick-lists/pick-list-proposal.ts`, `packages/api/src/contracts/research-screen.ts`, `packages/api/src/research-screen.ts`, `packages/api/src/server/research-screen.ts`):
   - `PROPOSAL_RULES` derives `dteMin`, `dteMax`, `targetDte` directly from `OPTION_HORIZON_PROFILES["1q"]` (`90`, `180`, `120`) and attaches `horizonAlignment` to `PickListProposalSchema.shape.rules` (optional in schema).
   - `RESEARCH_SCREEN_HORIZON_ALIGNMENT` models the screen's `1m` holding horizon (`31–75 DTE`, target `45`) while explicitly documenting its technical/sentiment signal composition (`market_sentiment` entry timing, not a macro model), attached as optional `horizonAlignment` on `ResearchScreenStatusOutputSchema` (`z.strictObject`).

## 4. Verification & Acceptance Criteria

1. **Unit tests (`packages/shared/src/horizon-drivers/index.test.ts`)**:
   - Zero-import leaf test (matches `packages/shared/src/universes/index.test.ts`).
   - Exact column sums equal `1.00` (10000 bps) for all 5 horizons; every horizon weights its primary drivers highest.
   - Off-horizon thesis signals (`1d` news on `1y+` LEAPS, `5y` FCF on `1w` swing) are down-weighted to `0` and emit high-severity mismatch warnings; positive canonical tail weights (`0.05`) do NOT fire mismatch warnings; `entry_timing` signals stay separated.
   - Disjoint DTE buckets and `aligned`/`borderline`/`mismatched` coverage across `<= 0`, `NaN`, `Infinity`, `1`, `3`, `6`, `7`, `14`, `15`, `21`, `30`, `31`, `45`, `75`, `80`, `90`, `120`, `180`, `240`, `365`, `450`, `730`, `800`.
   - Deterministic `classifyStrategyHorizon` tests across all 5 Vertex strategy archetypes, conflicts, and fallback.
2. **API & Contract tests (`packages/api/`)**:
   - Strategy Library `list`/`get` and `strategyHorizonAlignment` tests across all 5 horizons + backwards-compatible schema parse without `horizonAlignment`.
   - Strategy DSL `validate` tests (`strategy-horizon-alignment.test.ts` + updated `strategy-definitions.test.ts`) verifying valid daily-bar mismatches (`rvol`/`rsi(2)` + `365 DTE`, `sma(200)`/macro + `7 DTE`, `intraday` without options -> `1d` advisory, aligned portfolios).
   - Research Lenses (`research-lenses.test.ts`, `deep-value-score.test.ts`) verifying TRUE SLAP per-row & document `1y+` LEAPS alignment + mismatched-horizon scoring (`1w` swing on TRUE SLAP) + Rotation Matrix `1D`/`1M`/`3M`/`6M` alignment.
   - Pick-List Proposal (`pick-list-proposal.test.ts`) and Research Screen (`research-screen.test.ts`, `research-screen-server.test.ts`) tests verifying `1q` / `1m` alignment metadata.
   - Regenerated `packages/api/openapi.json` (`bun run openapi:generate`) passing `bun run openapi:check`.
3. **Gates**:
   - 100% line/branch/function/statement coverage on all new files and all non-baseline touched files; no baseline regression.
   - Zero owner-decision path edits (`scripts/ci/merge-conditions.ts`).
   - `bun run verify:prepush` passes in foreground, fresh-context diff review at exact HEAD, PR `ci-gate` green, merged via `scripts/merge-pr`.
