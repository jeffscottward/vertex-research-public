# Design Plan: Alpha and Marginal Value on Autopilot Candidates

![Before and after: a gated candidate showed only its gate checks; now it also shows its alpha over the symbol and its effect on the drawdown of an S&P 500 holding](./before-after.svg)

- **Card:** `vertex-autopilot-alpha-inputs`
- **Date:** 2026-12-26
- **Status:** implemented

## Problem statement

The family gate can check net alpha over the underlying and the effect of a strategy on a portfolio's drawdown (`packages/api/src/gate-profiles.ts`). Only tests supply these values. A person who reads a stored Autopilot candidate cannot see either number.

## Terms

| Term | Meaning |
| --- | --- |
| Underlying | The symbol of the campaign, for example QQQ. |
| SPY | An S&P 500 fund, the benchmark of `PORTFOLIO_RISK_BENCHMARK`. |
| Alpha | Return per year that holding a symbol does not explain (least squares regression). |
| Stored returns | Changes between the stored points of the candidate's equity curve (at most 300 points per candidate). |

## Acceptance check

1. A stored candidate shows both numbers, or "No estimate" with the reason.
2. A test proves that every stored candidate keeps its present gate result.
3. `ci-gate` is green on the exact merged head.

## Decisions

| Question | Decision | Reason |
| --- | --- | --- |
| Which returns? | The stored points from the out-of-sample split on | The earlier bars selected the candidate, so its alpha there is too high. The gate judges the same part. |
| Alpha over what? | The underlying, and SPY when that is another symbol | The gate field names the underlying; the card title names SPY. |
| Which portfolio? | Half the money in SPY. The other half in the candidate, or in cash | No record says which portfolio a candidate would join. Against cash, only the candidate's own gains and losses count: holding less SPY is not a benefit of the candidate. |
| When is there no estimate? | Fewer than 60 returns or 3 years, prices from other times, no prices, or a series that does not move | The limits of `portfolio-edge.ts`, unchanged. |
| Where is it calculated? | On each read of `autopilot.candidates.get`; nothing is stored | Candidates that were gated earlier show the numbers too, and no gate record changes. |

The method question was not put to the trading knowledge bases: the build host of this job cannot reach them. The regression and its limits are the ones of the [decision record of 2026-12-25](../ig-reel-dhyxbn0jxxx/kb-decision-record.md). The half-and-half reference portfolio is a convention of this plan, not a knowledge base answer.

## Why the gate does not get the numbers

- Autopilot accepts only families with the scope `underlying-signal-only`. None of them has either check, so no gate result could change today. A test fixes this.
- The two checks belong to option families (`leaps-options`, `bearish-hedge-sleeve`). They ask for option returns after time decay, financing and roll cost, and for a real portfolio. The new numbers come from backtests on the price of the underlying and a reference portfolio. A pass on them would claim more than was measured.

Thresholds, gate results and promotion rules do not change.

## Changes

| File | Change |
| --- | --- |
| `packages/api/src/autopilot-measured.ts` | New: the two numbers and the reasons (pure) |
| `packages/api/src/server/autopilot-measured.ts` | New: loads the stored bars and the SPY closes; a failure becomes a reason |
| `packages/api/src/portfolio-edge.ts` | `compareWithBenchmark`, taken out of the existing edge test |
| `packages/api/src/server/benchmark-prices.ts` | `loadBenchmark`, moved from `backtest-runs.ts` |
| `packages/api/src/contracts/autopilot.ts` | `measured` in the candidate detail |
| `apps/web/src/components/portal/autopilot-measured.tsx` | New: the section "Alpha and marginal value" on the tearsheet |

## Limits

- Long series store points several days apart, so a fall between two points is not seen.
- A daily campaign needs about 7.5 years of bars: the out-of-sample part is the last 40%.
- SPY prices are daily. An intraday campaign on another symbol gets no numbers against SPY.
- Prices leave dividends out, and the risk-free rate is 0, as in Portfolio Combos.
