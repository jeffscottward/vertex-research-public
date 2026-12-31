# Sealed backtests: strategy code cannot read future data

* **Author:** Jeff Scott Ward (drafted by Claude, card vertex-backtester-no-lookahead)
* **Date:** 2026-12-30

* **Status:** Superseded by [design.md](design.md). The reviews changed the seal (a system-call filter), the walk-forward and the result rules.

## Overview

Vertex runs strategies on real history through NautilusTrader (`services/research/nautilus_backtest`). The audit of 2026-12-30 found that every signal function receives the whole price history. The built-in rules do not use later prices, but nothing stops a rule that does: hand-made signals that looked one bar ahead were accepted and showed a 3,359.6x return.

The feature has two parts:

1. **Sealed decisions.** The strategy runs in a separate process. The backtest sends it one bar at a time. The strategy must return its decision for bar N before bar N+1 is sent. Before the strategy starts, the process gives up the right to open files or sockets. Future bars are therefore not in its memory and it has no channel to fetch them.
2. **One validation command.** It joins parts that exist but have no production caller: the optimizer's walk-forward, the Deflated Sharpe Ratio and the Probability of Backtest Overfitting. It adds a Monte Carlo play-forward: many possible future price paths, with the strategy run again on each path. All of it uses the Nautilus engine and sealed decisions.

## Analysis

* **Contradiction:** a strategy needs history to compute indicators, but giving it the history array also gives it the future. Separation in time (send bar N+1 after the decision for bar N is stored) removes the conflict.
* **Cost:** a rule definition is compiled again on each longer history. Measured on SPY with the Triple RSI definition: 0.9 ms at 500 bars, 3.2 ms at 2,000 bars, 12.6 ms at 8,000 bars. A full run on 8,537 daily bars needs about one minute per parameter set. One-minute bars are too many for this method.
* **Limits of the claim:** sealing stops a strategy from reading later data. It does not stop a person or a model from writing a rule that already knows what happened, does not repair revised or wrongly dated data, and does not add delisted symbols. Walk-forward and the overfitting statistics address the first limit in part. The report states the others.

## Goals vs. Non-Goals

* **In-Scope Goals:** sealed decisions on the same command that the web worker runs; tests that try to cheat and fail; walk-forward, Monte Carlo play-forward, overfitting, cost and regime checks for one existing strategy (Triple RSI on SPY).
* **Out-of-Scope Non-Goals:** orders, arming, risk settings, QuantVPS, paid data, intraday sealed runs, options runs, a new web page, a public product.

## Alternatives Weighed

* **Give the strategy a guarded array in the same process.** Rejected by author: Python code can reach the hidden data through object references, so the rule would depend on good behavior.
* **Test only: cut the history and compare signals (Freqtrade's method).** Rejected by author as the main control: it finds look-ahead only on the bars it tests. It stays useful as a regression test.
* **Compute decisions inside Nautilus `on_bar`.** Rejected by author: the strategy would still share a process with the full data feed.
* **A container or bubblewrap sandbox per run.** Rejected by author: it adds a host dependency that CI runners may not have. The kernel's file-descriptor limit gives the needed block with the standard library.

## Key Decisions & Staging for Next Steps

1. Sealed mode is opt-in per run (`"dataAccess": "sealed"`). The validation command always uses it. Existing web runs keep their speed and results.
2. The result of a sealed run must equal the result of the existing path for every rule that has no look-ahead. A difference is a finding.
3. Python strategy code is accepted only in sealed mode.
