# Monkey-Test Entry Randomizer

The Monkey-Test entry randomizer (`packages/api/src/quant-lab/quant-monkey-test.ts`) tests whether a strategy's entry rule beats a 1,000-draw random-entry null distribution under identical market bars, transaction costs, side, and either identical exit/sizing mechanics (`sameExits`) or matched trade count and holding durations (`matchedHold`).

It is a research-only validation check. Passing a Monkey Test never authorizes a live order, arms trading, or changes risk limits.

## Motivation

A strategy can show a positive Sharpe ratio or positive return on historical bars solely because the underlying asset drifted upward or because its exit/stop/target structure captured market beta. Comparing the observed strategy against 1,000 random-entry strategies on the exact same bars isolates entry-timing alpha from market drift and exit structure.

## Randomization Modes

| Mode | What stays fixed | What is randomized |
| --- | --- | --- |
| `sameExits` (default) | Exact exit mask, stop-loss, take-profit, ATR distances, `maxHoldBars`, position management, `closeAt`, `riskPct` / `volTarget` sizing, strategy filters, session / intraday entry gates, side, and costs | Candidate entry bars sampled uniformly without replacement via Floyd's algorithm using the discrete renewal flat-bar hazard rate $p = N / (\max(1, E - H) + N)$ (strictly bounded in $[1, E - 1]$) |
| `matchedHold` | Exact trade count $N$, exact holding-bar duration multiset $(h_1, \dots, h_N)$ (with same-bar exits clamped to 1 bar for open-to-open fills), side, cost model, and `volTarget` leverage (stops, targets, `closeAt`, and stop-dependent `riskPct` are turned off so matched holds run to completion; use `sameExits` for stop-sized `riskPct` strategies) | Duration order (Fisher-Yates shuffle) and non-overlapping entry placements across the window via exact stars-and-bars uniform weak composition |

Every random draw runs through Vertex's authoritative `runSignalBacktest` fill, cost, and accounting engine (`packages/api/src/instant-backtest-engine.ts`), reusing typed-array scratch buffers across draws. For persistent-state instant rules such as `smaCross`, `runInstantRuleMonkeyTest` extracts exit transition edges (`signals[i] === -1 && signals[i - 1] !== -1`) so the strategy's entry regime is not leaked into the eligible bar set.

## Statistical Outputs

- **Deterministic PRNG:** Seeded with FNV-1a (`seedFrom`) and `mulberry32` (`createRandom`) from `packages/api/src/backtest-analytics.ts`.
- **Supported primary metrics:** `sharpe` (default), `totalReturn`, `profitFactor`, `expectancy`, `calmar`.
- **Right-tail preservation:** Random draws with $+\infty$ `profitFactor` (all winning trades, zero gross loss) or $+\infty$ `calmar` (positive CAGR, zero drawdown) are counted in `validDraws` and as strictly beating finite observed values in both `percentile` and `pValue` instead of being censored, while `nullDistribution` and `histogram` summarize the finite draws.
- **Mid-rank percentile:** $(\#\{\text{null} < \text{obs}\} + 0.5 \cdot \#\{\text{null} = \text{obs}\}) / B$, where $B$ is `validDraws` (including $+\infty$ right-tail draws).
- **Finite-sample one-sided Monte Carlo p-value:** $(1 + \#\{\text{null} \ge \text{obs}\}) / (B + 1)$ (never reports $p = 0$).
- **Pass rule:** `finiteDraws >= 10 && percentile >= passPercentile` (default `passPercentile = 0.95`, i.e., beats at least 95% / 950 of 1,000 random-entry draws, matching the Kwaant RE specification).
- **Compute budget:** Capped at `5,000,000` bar-steps (`draws * evalBars`) by default; any cap is reported explicitly via `requestedDraws`, `draws`, and `cappedByBudget`.
- **Out-of-sample slicing:** Optional `startIndex` (or `inSampleFraction` in the oRPC input) compiles indicators on the full series to preserve warmup, then evaluates both the observed strategy and all random draws starting flat at unit equity from `startIndex` so no in-sample trade leaks into out-of-sample equity. Direct `runMonkeyTest` callers with `startIndex > 0` are rejected if a pre-run observed trade straddles or fills on `startIndex`.

## Fail-Closed Insufficient States

When the null test cannot be run honestly, `runMonkeyTest` returns `status: "insufficient"` with `passed: false` and an explicit `reason`:

- `tooFewBars` — evaluated window has fewer than 4 bars.
- `tooFewTrades` — observed closed trades in the evaluated window are below `minTrades` (default `10`).
- `observedMetricUnavailable` — observed primary metric could not be computed (for example, zero-variance equity for Sharpe or zero losing trades for Profit Factor).
- `noExitMechanism` — `sameExits` mode was requested without an exit mask (active inside `[1, size - 1)`), stop-loss, take-profit, `maxHoldBars`, or `closeAt` (active inside `[1, size)`).
- `insufficientEligibleBars` — fewer than `max(minTrades, observedTrades + 1)` eligible entry bars remain after filtering session/exit/warmup constraints.
- `insufficientSlack` — `matchedHold` trades occupy too many bars to permit non-overlapping placement.
- `insufficientValidDraws` — compute budget or undefined draw metrics leave fewer than 10 finite draws.

## API Surface

- **Pure TypeScript engine (`@darkfactory/api`):**
  - `runMonkeyTest(input)`
  - `runInstantRuleMonkeyTest(input)`
  - `runStrategyMonkeyTest(input)`
  - `extractMonkeyMetric(run, metric)`
- **oRPC endpoint (`packages/api/src/contracts/monkey-test.ts`, `packages/api/src/server/monkey-test.ts`):**
  - `POST /monkey-test/run` (`monkeyTest.run`, operator-authenticated)
  - Accepts either `target.kind === "instantRule"` (`smaCross` / `breakout`) or `target.kind === "strategyDefinition"` (`StrategyDefinition`), loads cached `MarketBarColumns` via `columnsFor`, and returns the Zod-validated `MonkeyTestResult`.

## Verification

```bash
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/api/src/quant-monkey-test.test.ts \
  packages/api/src/monkey-test.test.ts
```
