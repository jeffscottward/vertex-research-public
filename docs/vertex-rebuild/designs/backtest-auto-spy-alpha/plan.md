# Design Plan: Backtest Detail Compares a Run with SPY

![Before: the page shows an equity curve and no comparison. After: the same page shows beta, alpha with t, returns and years against stored SPY closes, and lists the dates of a gap](./before-after.svg)

- **Card:** `vertex-backtest-auto-spy-alpha`
- **Date:** 2026-12-26
- **Status:** implemented; review findings are in [review_report.md](./review_report.md)

## Problem Statement

Vertex has two backtest detail pages, and neither answers "is this more than the market?" without extra work:

| Page | Data | Today |
| --- | --- | --- |
| `/backtest-runs?run=` | Runs of the Vertex engines, for example the oil signal, momentum rotation, same-month season and asset-class trend | No comparison at all. Only Portfolio Combos shows one. |
| `/backtests?id=` | Results that an agent sent | A comparison only when the agent also sent a benchmark. Else "No benchmark reported." |

Portfolio Combos already compares its runs with SPY (`loadBenchmark` and `packages/api/src/portfolio-edge.ts`). "Unproven" there means alpha above 0 with t below 3; it does not mean that a benchmark is missing. This change does not alter that label. With other runs in the combination, the label tests against SPY and those runs together, so it can differ from the detail page, which compares with SPY only.

## Goals and Non-Goals

Goals: show beta, alpha per year with t, the number of returns and the years against SPY on both pages; name the dates of missing SPY closes; keep the numbers of a result that has its own benchmark.

Non-goals: no new formula, table, stored value, order, arming, sizing, cap or gate. No change to Portfolio Combos.

## Design

1. `packages/api/src/run-market-edge.ts` (new, pure): `runMarketEdge(points, closes)` calls `edgesFor` with the run as the only slot. It adds the shared window, the missing days and the checks below.
2. `packages/api/src/server/market-benchmark.ts` (new): `loadRunMarketEdge`, which both detail reads use. The closes come from `loadBenchmark` in `server/benchmark-prices.ts`, shared with Portfolio Combos and the autopilot.
3. Contract: an optional `marketEdge` on `backtestRuns.get` (finished runs) and on `agentOps.backtests.get` (null when the result has its own benchmark). It is calculated on each read, so stored runs have it at once. `submit`, `list` and `record` leave it out.
4. One panel, `apps/web/src/components/portal/run-market-edge.tsx`, on both pages.

| Rule | Decision |
| --- | --- |
| Formula, minimum sample | Those of Portfolio Combos: 60 returns and 3 years |
| Missing SPY close | A stored day of the run that is an NYSE trading day (`nyse-calendar.ts`) and has no stored SPY close. Such days are left out of both series and never filled, so one return then covers the gap in both. |
| Closes missing on more than 10% of the trading days between the first and last shared day | No alpha (`benchmark-gaps`). `alignSeries` does not catch this: it counts against the sparsest series, and that is then SPY. |
| The run and SPY share fewer than 90% of the days of the one with fewer days | No alpha (`different-dates`), as on Portfolio Combos |
| Run on days when the NYSE is closed | Not a missing close. The day is not used. |
| Equity from inside the day | No alpha (`not-daily`). A value is a close when it has a date only, New York midnight, or a time at or after the NYSE close, once per day. |
| No equity curve | `no-equity`, and no SPY read |
| SPY store missing or failing | The run still opens. The panel gives the reason. |

## Risks

| Risk | Handling |
| --- | --- |
| Each detail read loads up to about 8,500 SPY rows | Only for a finished run, limited to the days of the run |
| A reader takes the numbers as approval | The panel says that it does not authorize a trade |
| SPY is without dividends and the risk-free rate is 0. Engine bars are too, but an agent may count dividends. | The panel says that the alpha of such a result reads too high |

## Tests

| Test | Expected result |
| --- | --- |
| Agent result with a benchmark | Same `analytics.benchmark` as before, `marketEdge` null, no SPY read |
| Run without a benchmark | Beta, alpha, t, returns and years equal to `backtestRuns.combine` with this run alone |
| Missing SPY days in the middle, at the start and above 10% | Dates listed; the gap is not filled; no alpha above 10% in the middle |
| Equity marked at the open, two values per day, month ends | No alpha, with the reason |
| Too few returns | `too-short`, with the shared window |
| Store off, failing or empty | The read succeeds with a reason |

Revert: revert the merge commit. There is no migration.
