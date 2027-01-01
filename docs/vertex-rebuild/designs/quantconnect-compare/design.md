# Same backtest on Vertex and on QuantConnect's engine

- **Date:** 2026-12-31
- **Card:** vertex-quantconnect-compare
- **Scope:** research only. No order, arming, risk setting, deployment or broker link changes.

## Question

The owner asks: "Do I need QuantConnect, or can I rely on Vertex?" The answer needs the same strategy on the same prices in both systems, and an explanation of every difference.

LEAN is the open-source backtest engine that QuantConnect runs on its website. It also runs on our computer without an account. The owner decided on 2026-12-31 not to test the website (owner Discord message (private)). So this work compares Vertex with a local LEAN. Nobody has checked that the website gives the same numbers as the local LEAN.

## What existed before

`services/research/strategies/qc_ports/lean_runner.py` ([ADR-0002](../../../adr/0002-lean-external-parity-runner.md)) replays finished Vertex option trades in LEAN. It checks the bookkeeping only. Its tests use a stand-in for LEAN, and the real LEAN program had not been used.

## The one rule set

| Item | Rule |
| --- | --- |
| Strategy | Triple RSI, the stated parameters of `strategies/triple_rsi/rules.py` |
| Buy | RSI(5, Wilder) below 30, lower on each of the last 3 days, below 60 three days ago, and close above the 200-day average |
| Sell | RSI(5) crosses above 50 |
| Decision and fill | Decide at the close, fill at the next open |
| Cost | 5 basis points on each side. No other slippage |
| Size | All cash. Cash earns nothing. The usual LEAN order can borrow a little without interest, when the open is above the close before. LEAN starts with 1,000,000 dollars |
| Frozen prices | Daily SPY, 1993-01-29 to 2026-11-10, 8,504 days, rounded to 0.0001 dollar, without dividends. Source: `SPY.csv` of the options-forms study |
| Sample prices | The SPY file in the LEAN source repository, 1998-01-02 to 2021-03-31. LEAN pays its dividends in cash |

The price files stay outside this repository, because the terms of the sources do not allow sharing. The README gives their SHA-256 numbers.

## The runs

Each case runs once in Vertex and once in LEAN.

| Case | Prices | LEAN order | What it shows |
| --- | --- | --- | --- |
| `engine` | Frozen, from 1993 | Fractions of a share, sized at the fill price | Difference of the engines |
| `engine-same-cost` | Frozen, from 1993 | The same, with the Vertex cost formula | Cause of the small gap in `engine` |
| `usual-order` | Frozen, from 1998 | Whole shares, market-on-open, sized at the close before | Combined effect of the usual LEAN order |
| `qc-sample` | Sample | The same as `usual-order` | Engines on QuantConnect prices |
| `frozen-window` | Frozen, same dates as the sample | The same as `usual-order` | Its Vertex run against the Vertex run of `qc-sample` shows the effect of the prices |

The LEAN algorithm uses LEAN's own RSI, average, order and portfolio code. It shares no code with Vertex.

## Comparison

Trades are matched by entry date. The comparison lists trades without a partner, different exit dates and the largest gap in price and trade result. The totals are yearly return, Sharpe ratio, largest loss from a peak and total return. Both sides use the formulas of `nautilus_backtest/engine.py` for these totals.

LEAN also prints its own Sharpe ratio. It subtracts a risk-free interest rate and Vertex does not. With the frozen price points it also counts weekends and holidays as days without return. So the printed numbers differ also when the trades are equal.

The limits were set before the first comparison: each trade result within 0.000001, and yearly return, Sharpe ratio and largest loss within 0.00001. A larger difference must be explained, and a Vertex bug must be fixed.

## Safety

- The LEAN image is pinned by digest. It runs without network, keys, extra rights and host folders other than its workspace.
- GuardDog scanned the LEAN source of the same build (18387) before the first run. It reported one file, `run_benchmarks.py`, because it starts a process without output. That file is a developer speed test and is not used here.

## Limits

- One strategy with one instrument shows that the engines agree on daily stock signals. It does not prove the same for option chains, minute bars or stop orders inside a bar.
- Both systems can share one wrong idea, for example a strategy that was fitted to the past. Agreement is no sign of future profit.

## Detailed Implementation Plan

| File | Action | Content |
| --- | --- | --- |
| `research/backtests/quantconnect-compare/lean-offline` | Create | Runs the pinned LEAN image without network. It answers the two-flag contract of `lean_runner.py` |
| `research/backtests/quantconnect-compare/triple_rsi_algorithm.py` | Create | The LEAN algorithm |
| `research/backtests/quantconnect-compare/run.py` | Create | Steps `freeze`, `vertex`, `lean` and `compare` |
| `research/backtests/quantconnect-compare/README.md` | Create | Commands, results and limits |
| `services/research/tests/test_quantconnect_compare.py` | Create | Price files, log parser, comparison and limits, without LEAN |
| `services/research/tests/ci-suites.txt` | Modify | List the new test file |
| `docs/adr/0002-lean-external-parity-runner.md`, `docs/vertex-rebuild/architecture-decisions.md` | Modify | The real LEAN run and this second local use |

1. Write the tools and the tests. Check: the new test file passes without LEAN.
2. Run the live test of `lean_runner.py` on the real LEAN (`VERTEX_REQUIRE_LEAN=1`). Check: no test is skipped.
3. Run `freeze`, `vertex --sealed`, `lean` and `compare`. Check: every gap above a limit has a proven cause.
4. Write the results in the README and the owner report.

Revert: remove the folder, the test, its line in `ci-suites.txt` and the documentation lines. No stored data or contract changes.
