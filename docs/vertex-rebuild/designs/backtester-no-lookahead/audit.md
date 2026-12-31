# Audit of the existing backtest code

Date: 2026-12-30. Commit: `bfb97cb83`. This is the state before the design in [design.md](design.md).

**Answer: yes, Vertex has a backtester that works. It was not a validation system, and nothing enforced "no look-ahead".**

Status words: **works** = runs end to end. **Partial** = works on one path only. **Not connected** = code exists, no caller outside tests or studies. **Missing** = not found. `R/` is `services/research/`, `A/` is `packages/api/src/`.

| Capability | Status | Proof |
| --- | --- | --- |
| A strategy on real history through Nautilus | works | Run 1 and run 2 below; the web worker runs the same command |
| Costs | works | `R/nautilus_backtest/costs.py` `fill_costs`: commission, half spread, slippage, fees. No borrow fee, no margin interest |
| Fills | works, simple | `engine.py`: signal at the close, fill at the next open; stop before target. No partial fill, no market impact |
| Look-ahead control | partial | Every signal function gets all bars (`signals.plan_run`). Built-in rules passed cut-history and random-future tests. Hand-made signals that peeked one bar ahead were accepted: 3,359.6x return |
| Point-in-time data | missing | `market_bars` has no "known since" date. `R/backtesting/causality.py` checks cut-off times but only `replay.py` calls it |
| Delisted symbols | missing | The default universe is 7 futures and 7 ETFs, so the effect is small there |
| Parameter sweep | works, in-sample only | `/backtest-sweeps`; results are not stored |
| In-sample and out-of-sample split | partial | Autopilot gate (first 60%) and Quant Lab |
| Walk-forward with new choices | partial | Quant Lab only (run 3). `R/backtesting/walk_forward.py` says "NOT connected to a host"; `optimizer.walk_forward_windows` had callers only in tests |
| Optimizer | not connected | `R/backtesting/optimizer.py` `optimize`: tests only |
| Purged cross-validation | not connected | Checks in `R/backtesting/lineage.py` |
| Monte Carlo on finished trades | works | `A/backtest-analytics.ts` `monteCarlo` |
| Monte Carlo on possible future prices | missing | nothing found |
| Deflated Sharpe Ratio | partial | Autopilot gate and eight study modules; not in `/backtest-runs` |
| Probability of Backtest Overfitting | not connected | Python and TypeScript versions, no caller outside tests |
| Count of all trials | partial | Counts one table; sweep cells and instant runs are not counted |
| Stress and random-entry tests | partial | API routes without a web page |
| Regimes | partial | Groups trades by a label that the sender gives |
| Result storage and pages | works | `backtest_runs`, `backtest_results`, `optimization_runs` |

## Real runs

Environment: the worker's Python 3.12 with `nautilus-trader==1.227.0`. Data: SPY daily, split-adjusted, no dividends.

| Run | Command | Result |
| --- | --- | --- |
| 1 | `python -m nautilus_backtest run` with `smaCross` 50/200, 5 bp, 2015-01-02 to 2026-11-03 | return 133%, Sharpe 0.575, 6 trades; buy and hold 267% |
| 2 | the same with an RSI(2) rule definition | return 37%, Sharpe 0.495, 100 trades |
| 3 | `quantlab.engine.run_spec`, 12 walk-forward folds, 2003 to 2026 | Sharpe 0.612; buy and hold 0.555; verdict "inconclusive" |
| 4 | Nautilus test suites | 1,817 passed |

## Not checked

Production settings and rows, a click-through in a browser, and calls that a text search cannot see.
