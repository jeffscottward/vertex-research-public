# Sealed backtests and one validation command

![Before and after: the strategy could read every bar; now it gets one bar at a time](before-after.png)

![Data flow: one bar goes in, one decision comes out, then the next bar is sent](data-flow.png)

* **Author:** Jeff Scott Ward (drafted by Claude, card vertex-backtester-no-lookahead)
* **Status:** Proposed
* **Date:** 2026-12-30

---

## Overview

Vertex backtests a trading rule on real price history with NautilusTrader, an open-source trading engine. The code is in `services/research/nautilus_backtest` (the "engine package"). The web worker on the research computer runs the same package.

This design adds two things:

1. **Sealed mode.** The strategy runs in its own process and receives one price bar at a time. It must answer for bar N before bar N+1 is sent. The process has no way to reach a file, the network or another process.
2. **A validation command.** It runs one strategy through walk-forward testing, overfitting statistics, a Monte Carlo play-forward, a higher-cost run, a delayed run and tables by market regime and year. Every step uses the Nautilus engine and sealed mode. The strategy gate that Vertex already has judges the numbers.

Research only. Nothing here creates an order, arms trading or changes a risk setting.

This change does not close the path that the audit used for its peeking test: study code can still hand its own signal arrays to the engine. Such a result has no proof block. Python source is a new kind of strategy without a user yet; the tests and new studies are its first users.

### Terms

| Term | Meaning |
| --- | --- |
| Bar | The open, high, low and close price of one period, here one trading day. |
| Look-ahead | A strategy uses a price that was not known yet at the time of the decision. |
| Decision | What the strategy wants after it sees the close of bar N: enter, exit or nothing, with optional stop and target distances. The order fills at the open of bar N+1. |
| Rule definition | A strategy written as data (JSON) that Vertex code compiles. A fixed rule is one of three built-in rules, for example a moving-average cross. |
| Case | One choice of the strategy settings, for example RSI length 5 and entry below 30. |
| Trial | One case that somebody tried, now or in an earlier study. |
| Fold | One train window and the test window that follows it. |
| Walk-forward | Choose the case on past bars (train), measure it on the bars that follow (test), then move both windows forward and repeat. |
| Out-of-sample | Results from test windows only. |
| Sharpe ratio | Average return divided by the variation of returns. |
| Probabilistic Sharpe Ratio (PSR) | The probability that the true Sharpe ratio is above 0, given the number and shape of the returns. |
| Minimum track record | The number of bars at which the PSR of the measured returns reaches 95%. |
| Deflated Sharpe Ratio (DSR) | PSR against the best Sharpe ratio that luck alone would give after all trials. |
| Probability of Backtest Overfitting (PBO) | How often the best case on one half of the data falls in the lower half on the other half. |
| Stationary bootstrap | Builds a new series from randomly chosen blocks of the old one, so that short-term patterns stay. |
| Family gate | `strategies/gate_profiles.py`: the existing checks and limits for one kind of strategy. |

## The Problem

The [audit of 2026-12-30](audit.md) ran real backtests. The engine works: SPY, a 50/200-day average rule, 2015 to 2026, gave 6 trades and a return of 133%. Three gaps remain.

* **Nothing enforces "no look-ahead".** `signals.plan_run` computes all signals from the complete price arrays before Nautilus starts. The built-in rules do not use later prices. But hand-made signals that looked one bar ahead were accepted without a warning and showed a 3,359.6x return.
* **The validation parts are not joined to the engine.** `backtesting/optimizer.py` has walk-forward, DSR and PBO. Eight study modules import its DSR function. No code outside tests calls `optimize` or the PBO function. `backtesting/walk_forward.py` says it is not connected to a host.
* **No play-forward exists.** Today's Monte Carlo reorders or resamples finished trades. Nothing builds possible future prices and runs the strategy on them.

## Goals

* A strategy in sealed mode cannot read a later bar. Every cheating attempt in the test list is blocked, through the same commands that the web worker runs (`python -m nautilus_backtest run` and `batch`).
* For every daily rule that both paths accept, sealed mode returns the same decisions, trades and equity as the existing path.
* One command validates one strategy and hands its numbers to the existing family gate.
* One existing strategy, Triple RSI on SPY, has a complete real run. The earlier study found a Sharpe ratio of 0.59 and a DSR of 0.39 for the same form (shares, fill at the next open). The command must agree: `oosSharpe` or `deflatedSharpe` must be among its failed checks. A control strategy with a real edge must fail no check, so that a failure means something.

## Non-Goals

* Orders, arming, risk settings, QuantVPS, paid data.
* Sealed mode for intraday bars, options and portfolio rules, Academy rules, and rules that read other daily series or sector data. Sealed mode refuses them by name. Date-window filters (for example the turn of the month) work, because they need only the date of the bar.
* Study code that calls `run_signal_backtest` with its own signal arrays. That path stays open and its results have no `seal` block.
* A new web page or a change to the web contract. Existing web runs keep their speed and results.
* New limits for a strategy. The family gate keeps its limits.
* Repair of revised prices, wrong dates or missing delisted symbols.

## Open Questions

None. Method choices come from the research report and the trading knowledge bases ([method record](method.md)).

## Critical User Journeys (CUJs)

### CUJ 1: A strategy tries to cheat

* **Given**: a Python strategy that reads the next element of the price list, opens the request file, opens a socket, loads a new module, starts a program, reads the memory of the parent, or leaves a note for a second run.
* **When**: the request with `"dataAccess": "sealed"` runs through `python -m nautilus_backtest run`.
* **Then**: the run ends with exit status 2 and an error that names the bar. In a `batch`, the cheating run gets the error and the other runs keep their results.

### CUJ 2: A rule definition runs sealed

* **Given**: a daily rule definition that runs today.
* **When**: the same request runs with `"dataAccess": "sealed"`.
* **Then**: trades and equity are equal, and the result has a `seal` block with 0 decisions changed by later bars.

### CUJ 3: Validate a strategy

* **Given**: a request file with daily bars, the cases, the cost, the strategy family and the number of earlier trials.
* **When**: the user runs `python -m backtesting.validation request.json report.json`.
* **Then**: `report.json` holds each part, the gate with every check, value and limit, and the seeds and hashes needed to repeat the run.

## Technical Plan (Architecture)

### 1. The seal

```text
 trusted parent process                          strategy process (new for every run)
 all bars, Nautilus, costs                       knows only what it was sent
        |  1. start: fresh interpreter, empty environment
        |------------------------------------------------->|
        |                                                  | 2. import the permitted modules
        |                                                  | 3. close all other descriptors, install the
        |                                                  |    system-call filter
        |                                                  | 4. prove it: open, readlink, socket must fail
        |<----------------------------- "sealed" ----------|
        |  5. rule or Python source ---------------------->|
        |  6. bar 0 -------------------------------------->|
        |<------------------------------ decision 0 -------|
        |  7. bar 1 (only after decision 0 is stored) ---->|
        |<------------------------------ decision 1 -------|
        v
 decisions for all bars -> existing Nautilus run, unchanged
```

Why a later bar cannot be read:

* **Memory:** the process starts as a new program, not as a copy of the parent. It never held the bars.
* **Pipe:** the parent has not written the next bar yet. An early answer is final: the parent stores it before it sends the next bar.
* **Everything else:** a Linux seccomp filter allows 18 system calls: read, write, memory, random numbers and exit. The kernel refuses all others. So files, links, sockets, shared memory, new processes and the memory of other processes are out of reach, also for native code. A filter cannot be removed.
* **Earlier runs:** each run gets a new process, and the filter leaves no place to store a note.

The process also ends when its parent dies, and so do the pool workers of the validation command.

If a proof step fails, or the computer is not Linux on x86_64 or aarch64, the run stops with an error.

**Decision record.** One JSON line per bar:

| Field | Meaning | Field in `Compiled` |
| --- | --- | --- |
| `signal` | 1 enter, -1 exit, 0 nothing | `signals` |
| `exit` | 1 when an exit condition holds, also on a bar that gives an entry | `exits` |
| `stop`, `target` | distance from the entry price in price units, or null | `stop_distance`, `target_distance` |
| `leverage` | position size as a multiple of the cash, or null | `leverage` |
| `trailAtr` | the average true range for the trailing stop, or null | `management["trail"]["atr"]` |

The parent compiles the rule on all bars too. It uses that result for three things: the run options, the constants (percent stops, breakeven and trail settings) and which fields the rule has. The per-bar values come only from the strategy process. The parent also counts the bars whose decision differs between the two: `changedByLaterBars`. A number above 0 shows look-ahead in the existing path. A strategy sees market data only. It does not see its position, fills or cash.

**Two kinds of strategy:**

* **Rule definitions and fixed rules.** The strategy process appends the bar and calls the existing `plan_run` on the bars it holds. It returns the value at the newest bar. The compiler refuses fewer bars than its longest indicator needs. So during the first bars, copies of the newest bar stand behind it. A copy holds no later price.
* **Python source** (new, sealed mode only): `{"kind": "python", "source": "..."}`. The source defines `decide(history)`. `history` has the lists `t, o, h, l, c, v` of the bars so far. It returns `"enter"`, `"exit"`, `None` or a dictionary with `signal`, `stop` and `target`. The web contract does not accept this kind, so only a local user can submit it. The engine refuses it without sealed mode. It reads the spec fields `costBps`, `costs`, `stopLossPct`, `takeProfitPct`, `maxHoldBars` and `initialCapital`; any other field is an error. The source has at most 100,000 characters.

**Proof in the result.** A sealed result has a `seal` block: protocol version, number of decisions, SHA-256 of all decisions and `changedByLaterBars` (null for Python source, which has no second path to compare with). An unknown `dataAccess` value is an input error.

**What stays outside the seal.** The trusted engine reads the coming bar's low (long) or high (short) to apply the "stop before target" fill rule. That chooses the worse exit. The strategy never sees it.

**Cost.** A rule definition is compiled again for each new bar. Measured on SPY with Triple RSI: 0.9 ms at 500 bars, 3.2 ms at 2,000 and 12.6 ms at 8,000. One case over 8,537 days takes about one minute on one core. Sealed mode therefore stays a choice per run, and it refuses more than 20,000 bars.

### 2. The validation command

| Step | What happens | Existing code used |
| --- | --- | --- |
| Decide | Every case gives sealed decisions and one Nautilus run over all bars. | `plan_run`, `run_signal_backtest` |
| Walk forward | The best Sharpe ratio in a train window picks the case for the next test window. | `optimizer.optimize`, mode `walk_forward` |
| Out-of-sample | The picked decisions of all test windows are joined into one continuous Nautilus run. An open position stays open when the pick changes; the new pick then decides its exit. | `run_signal_backtest` |
| Overfitting | PBO on the daily returns of all cases (16 blocks). DSR and false-discovery q-value of the best case with all trials. | `probability_of_backtest_overfitting`, `deflated_sharpe_ratio`, `benjamini_hochberg` |
| Stress | The joined run at double cost, and with every decision one bar late. | `run_signal_backtest` |
| Regimes and years | Out-of-sample results by trend, volatility and calendar year. A label uses earlier bars only. | `rolling_mean`, `realized_volatility` |
| Play forward | Possible next years of prices, built from blocks of past bars. The last picked case runs on each path, sealed and on Nautilus: once with the past average rise of the market and once without it. | none |
| Judge | The family gate gets the numbers and returns each check with its limit. | `evaluate_strategy_family_gate` |

Why the test windows are clean: a return at bar N depends only on bars up to N, because the decisions are sealed and Nautilus runs forward. So a train window holds nothing of its test window, and no gap between them is needed.

**Request.**

| Field | Type | Meaning |
| --- | --- | --- |
| `name`, `family` | text | the title and one of `macro-regime`, `trend-following`, `swing-mean-reversion`. The other families of the gate need option trades or intraday bars and are refused |
| `bars` | object of lists | `t` (ms), `o`, `h`, `l`, `c`, optional `v`; daily bars, at most 20,000 |
| `cases` | list of `{id, spec}` | 1 to 388 run specs. They always run sealed; they may differ in their decisions only, not in percent stops, sizing, side or cost. `costBps` is 1 to 250; a cost profile (`costs`) is refused |
| `priorTrials` | `{count, sharpeVariance}` | earlier trials of the same idea and the variance of their Sharpe ratios per bar (null only when the count is 0) |
| `settings` | object | `trainBars` 1008, `testBars` 252, `paths` 500, `horizonBars` 252, `warmupBars` 500, `blockBars` 21, `seed` 20261230, `workers` 8. The bars must cover one train window and two test windows |

**Statistics.** All Sharpe ratios are per bar inside the formulas. PSR is the lower one of two published formulas: Bailey and Lopez de Prado (2012), and Lopez de Prado, Lipton and Zoonekynd (2025), which adds the correlation between neighbouring returns. The gate gets the DSR of the shared optimizer function, so it can be compared with other studies; the stricter value of both formulas is shown beside it. The number of trials for DSR is the number of cases plus the earlier trials. The variance is the larger one of the cases and the earlier trials. Earlier trials enter the false-discovery test with a p-value of 1, because their real values are not known.

**What decides.** The gate decides with its own limits. It gets these numbers:

| Gate input | How it is made |
| --- | --- |
| Trades | the last picked case over all bars, and the joined out-of-sample run |
| Regimes covered | regimes with at least one out-of-sample trade |
| Returns, drawdown, Sharpe ratio, Calmar ratio, profit factor, average win to loss | the joined out-of-sample run. Without a losing trade the profit factor and the win to loss ratio are 1,000,000 |
| Profitable folds | how many thirds of the out-of-sample period earned money |
| Cost stress | the Sharpe ratio of the joined run at double cost |
| DSR, PBO, q-value | the overfitting step |
| Neighbours | share of the other cases that keep at least half the Sharpe ratio of the last pick in the out-of-sample period (`otherCasesThatHold`) |

The report lists failed checks under `failed`. Checks whose input this command never has are under `notTested`: the test of the same idea with options ("option twin") and the binomial test of `macro-regime`. With one case, PBO and neighbours are there too, because there is nothing to compare. All families need the option twin, so `status` cannot be `pass` today.

**What informs.** The minimum track record, the delayed run, the year table, buy and hold, and the play-forward change no check.

**Questions that the play-forward answers:** if the next year is built from blocks of past days, how often does the strategy lose money, and how deep is the fall? Does it still earn when the market does not rise on average? It uses the same history that picked the case. It is a stress test and not a forecast.

**Exit status.** 0: complete report, any gate result. 2: input, file or seal error, no report. 3: no NautilusTrader. 4: a worker process was killed. 64: wrong arguments.

### 3. Boundaries

`backtesting/validation.py` imports the engine package, the optimizer, the family gate and the q-value function of `strategies/gann_bar_extremes/metrics.py`. The engine package does not import `backtesting`. The strategy process imports `nautilus_backtest.signals`, `bars` and `costs`, `indicators` (used by `signals`) and ten standard modules for Python strategies. Modules that the process loaded for itself, such as `os`, can be imported too. They reach nothing, because the filter refuses the system calls.

## Risks and Mitigations

| Risk | Effect | Mitigation | What remains |
| --- | --- | --- | --- |
| A person or a model writes known history into the rule, its settings or the choice of the instrument | A false profit that no seal can see | walk-forward, DSR with earlier trials; the limit is printed in every report | Only new data can settle it |
| Earlier trials are counted too low | DSR is too good | `priorTrials` is required | The number is a statement of the user |
| PBO is high when all cases are equally good | A good strategy fails that check | The report shows the neighbour share beside it | The gate limit is unchanged |
| Two runs that start one after the other can still see the same clock. A strategy written for it could stop its first run at an exact time and so pass a few bits to the next run | A made-up advantage in the second run | none; only a strategy built to cheat does this, and its decisions change from run to run | Compare `decisionsSha256` of two runs when the source is not trusted |
| The filter is not available on a computer | No sealed run | Clear error, no silent fallback | macOS and Windows cannot run sealed mode |

## Alternatives Considered

### Alternative A: A guarded array in the same process

* **Pros**: no second process, fast.
* **Cons**: Python code can follow object references to the hidden data.
* **Reason for Rejection**: Rejected by author: strategy code could still read the hidden array.

### Alternative B: Only cut the history and compare signals

* **Pros**: small; other tools do this.
* **Cons**: finds look-ahead only on the bars that it tests, and only after the fact.
* **Reason for Rejection**: Rejected by author as the main control. `changedByLaterBars` keeps the idea as a check on every sealed run of a rule.

### Alternative C: An open-file limit of 0 instead of a system-call filter

* **Pros**: one line with the standard library.
* **Cons**: links need no file descriptor. Two reviewers stored prices in the target of a link in one run and read them in the next. Some Python builds also contain `ctypes`, so native calls stayed possible.
* **Reason for Rejection**: Rejected by author after the review: the filter closes both ways.

### Alternative D: The existing sandbox worker, a container or bubblewrap

* **Pros**: more isolation, for example limits on memory and processor time.
* **Cons**: `services/host/vertex_host/sandbox_worker.py` needs a fixed Python, a prepared control group and fixed paths, and it allows reading files. A container or bubblewrap is one more program on the CI computers and the worker.
* **Reason for Rejection**: Rejected by author: the seal needs only a filter. The method of `sandbox_worker.py` is used with a shorter list.

### Alternative E: Search rules on the fast path and seal only the selected cases

* **Pros**: saves about 36 core-minutes for 36 cases.
* **Cons**: the train results that select a case would not be sealed.
* **Reason for Rejection**: Rejected by author: the complete run stays under 20 minutes, and every number in the report then has the same proof.

### Alternative F: Decisions inside Nautilus `on_bar`

* **Pros**: the usual way of Nautilus; a strategy could see its position.
* **Cons**: the strategy shares a process with the complete data feed.
* **Reason for Rejection**: Rejected by author for the same reason as Alternative A.

### Alternative G: Own limits in the validation command, or `backtesting/walk_forward.py`

* **Pros**: the research report proposes stricter limits (300 trades, PBO up to 0.05). `walk_forward.py` has a complete approval protocol.
* **Cons**: a third set of limits beside the family gate and the Autopilot gate. `walk_forward.py` needs four separate reviewed services that do not exist.
* **Reason for Rejection**: Rejected by author: the family gate judges, and the optimizer already has the walk-forward windows.

---

## Non-Functional Requirements

* **Security**: the seal stops strategy code from reading later data. It is not a complete sandbox: a strategy can use processor time and memory until the time limit.
* **Performance**: at most `workers` strategy processes at once (default 8). The real run (36 cases, 8,537 bars, 1,000 paths) took 15 minutes with 14 processes at low priority on a busy computer, 114 processor minutes in total. The command runs outside the web worker.
* **Time limits**: 60 seconds per decision, for the answer and for taking the next bar. A strategy that hangs is stopped and the error names the bar. There is no limit for the whole run.
* **Failure**: a seal failure is a `SealError`, an input error of that run. In the validation command it stops the whole command. It is never counted as a weak case.
* **Rollback**: revert the pull request. No stored data or web contract changes.

---

### Additional Resources

* [Audit of the existing backtest code](audit.md)
* [Method record and sources](method.md)
* [Review report and decisions](review/goldfish_review_report.md)
* [Nautilus backtest engine](../../nautilus-backtest-engine.md)
* [Triple RSI specification](../../../specs/strategies/triple-rsi.md)

### Future Improvements

* **Web switch**: let a web run choose sealed mode and show the validation result on the optimizations page.
* **Other inputs**: send daily series rows one day at a time, with a "known since" date for late or revised data.
* **Option twin**: done, see [the option twin](../../backtest-validation.md#option-twin). The statements above about a missing option test hold for a request without `optionTwin`.

---

## Detailed Implementation Plan

### Target Files to Create/Modify

**Phase 1: the seal.** Test: `pytest tests/test_sealed_backtest.py`.

#### 1. `services/research/nautilus_backtest/sealed_child.py` (Create)

* **Type / Scope**: Python program: the strategy process.
* **Proposed Changes**: adds the `services/research` folder to its path (the isolated interpreter `-I` has no package path), imports the permitted modules, closes other descriptors, installs the filter with `ctypes` and `prctl`, proves it, writes `{"sealed": 1}`, reads the spec, then answers one decision per bar. `print` goes to a dummy stream. An exception becomes `{"error": "<type>: <text>"}`. `RuleDecider` doubles the number of copies behind the newest bar until the compiler accepts the length (at most 4,096).

#### 2. `services/research/nautilus_backtest/sealed.py` (Create)

* **Type / Scope**: Python module, parent side.
* **Proposed Changes**: `data_access(spec)`, `SealError(InputError)`, `sealed_plan(bars, spec, timeout=60.0) -> (Compiled, RunOptions, seal)`. It refuses unsupported requests by name, starts `sys.executable -I -B sealed_child.py` with an empty environment and two pipes, writes bar N+1 only after it has checked and stored decision N, and always stops the process group. For Python source, an entry without a stop (or target) distance is an error when the first entry has one, because the engine would skip it without a word. A distance must be above 0 and at most 100 times the close.

#### 3. `services/research/nautilus_backtest/engine.py` (Modify)

* **Type / Scope**: Engine entry point.
* **Proposed Changes**: `run_spec` uses `sealed_plan` for `"sealed"`. `RunResult` gets an optional `seal` field that `to_json` writes only when present.

#### 4. `services/research/nautilus_backtest/__main__.py` (Modify)

* **Type / Scope**: Command line.
* **Proposed Changes**: `_run_case` sends a sealed case to `run_spec` before the Academy and options branches, so they are refused.

**Phase 2: validation.** Test: `pytest tests/test_backtest_validation.py`.

#### 5. `services/research/backtesting/play_forward.py` (Create)

* **Type / Scope**: Pure functions, standard library.
* **Proposed Changes**: `stationary_indexes`, `synthetic_bars` (real warm-up bars, then bars rebuilt from the ratios of open, high, low and close to the prior close; weekday dates; volume of the drawn bar), `average_log_return`, `path_result`, `quantile`.

#### 6. `services/research/backtesting/validation.py` (Create)

* **Type / Scope**: The command.
* **Proposed Changes**: request checks, process pool with fresh interpreters, the steps of the table in section 2, the report and the exit status. A window without a trade has a Sharpe ratio of 0. The oldest bars that do not fill a window are left out, so the last test window ends at the newest bar.

#### 7. `services/research/strategies/triple_rsi/validation.py` (Create)

* **Type / Scope**: Request builder for the existing strategy.
* **Proposed Changes**: 36 cases from `dsl.definition`: RSI length 4, 5, 6; entry below 25, 30, 35; average 150, 200; exit above 50, 60. Cost 5 basis points per side, as in the earlier study. Earlier trials: 360, with the variance that the study stored.

**Phase 3: tests and documents.**

#### 8. `services/research/tests/test_sealed_backtest.py`, `services/research/tests/test_backtest_validation.py` (Create), `services/research/tests/ci-suites.txt`, `services/research/tests/ci-suites-nautilus.txt` (Modify)

* **Type / Scope**: Unit and end-to-end tests in the base lane and the Nautilus lane.

#### 9. `docs/vertex-rebuild/backtest-validation.md` (Create), `docs/vertex-rebuild/nautilus-backtest-engine.md` (Modify)

* **Type / Scope**: How to run it, the method and the limits.

### Verification Plan

| Test | Expected result |
| --- | --- |
| Thirteen cheating strategies through `run`: next bar, request file, low-level open, socket, new module, program, fork, parent files, note for the next run, parent memory, shared memory, clock of the parent, removing the filter | exit status 2 and the named error |
| Search of all lists and tuples in the process for a later price | not found before its bar; the search does find the first price |
| Two runs that try to share a note or a variable | equal decisions, no note |
| Forged, unreadable, oversized or missing answers, a hang, an exit | `SealError` that names the bar |
| All daily golden cases and seven more rules (volatility sizing, short side, more indicators), sealed and existing path | equal decisions, 0 changed by later bars |
| A compiler that peeks one bar ahead (simulated) | sealed decisions stay honest, `changedByLaterBars` above 0 |
| `batch` with an honest and a cheating case | result and error side by side |
| Published statistics: 0.379 and 0.329 (2025 formula), 59.895 months (2012 formula) | equal |
| Later returns changed, and one extreme return on the first test bar | walk-forward picks unchanged |
| The numbers that go to the gate, the double-cost run, the late run and the start of the paths | equal to the report |
| The command is killed | all its processes end |
| A random rule | complete report; `oosSharpe` and `deflatedSharpe` failed; equal report on a second run |
| A rule with a real edge on made-up prices | no failed check; only the option test is not tested |
| A strategy that does not read its input, or answers in advance | stopped with a named error |
| The parent is killed during a decision | the strategy process ends |
| Mutations: no filter, two bars sent at once, a train window one bar too long, a regime label of the same day | tests fail each time |

* **Commands**: the two lanes of `scripts/ci/research-python.sh`; `bun run verify:prepush`.
* **Real run**: Triple RSI on SPY, 1993 to 2026.

---

Drafted with EGM.
