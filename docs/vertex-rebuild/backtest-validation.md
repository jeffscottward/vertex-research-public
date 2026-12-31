# Sealed backtests and strategy validation

Research only. Nothing on this page creates an order, arms trading or changes a risk setting. Design, audit and reviews: [designs/backtester-no-lookahead](designs/backtester-no-lookahead/design.md).

## Sealed mode

A backtest run spec with `"dataAccess": "sealed"` gives the strategy one daily bar at a time, in its own process. The strategy must answer for bar N before bar N+1 is sent. The process has no system call left for files, links, the network, other processes or shared memory. So a strategy cannot read a later price.

```sh
cd services/research
python -m nautilus_backtest run request.json     # also: batch in.json out.json
# request.json: {"bars": {...}, "spec": {"rule": {...}, "costBps": 5, "dataAccess": "sealed"}}
```

* **Default:** without `dataAccess` (or with `"full"`) nothing changes: the rule is compiled on all bars at once.
* **Result:** the same fields as before, plus `seal`: `protocol`, `decisions` (number of bars), `decisionsSha256`, and `changedByLaterBars`. The last one counts the bars whose decision differs when the rule is compiled with the later bars. It must be 0; a higher number is look-ahead in the rule or the compiler. It is `null` for Python rules.
* **Errors:** a strategy that cheats, crashes, hangs (60 seconds for one bar) or writes a wrong answer ends the run with exit status 2. The error names the bar. In a `batch`, that case gets the error and the other cases keep their results.
* **Refused by name:** intraday bars and `intraday` blocks, options, portfolio and Academy rules, rules that read other daily series or sector data, more than 20,000 bars, computers other than Linux on x86_64 or aarch64.
* **Time:** about one minute for 8,500 daily bars with a rule definition, about two seconds for a short Python rule.

### Python rules

Sealed mode also accepts Python source. The web contract does not accept this kind, so it runs from the command line only.

```json
{"rule": {"kind": "python", "source": "def decide(history):\n    ..."}, "costBps": 5, "dataAccess": "sealed"}
```

`decide(history)` runs once per bar. `history` has the lists `t` (ms), `o`, `h`, `l`, `c` and `v` (or `None`) of the bars so far. It returns `"enter"`, `"exit"`, `None`, or a dictionary with `signal` and the optional `stop` and `target` (distance from the entry price, above 0 and at most 100 times the close). Every entry gives a stop, or none does; the same holds for the target. The order fills at the next open. Variables of the module stay between bars of one run. These modules can be imported: `bisect`, `collections`, `datetime`, `functools`, `heapq`, `itertools`, `math`, `operator`, `random`, `statistics`.

### What the seal cannot see

* Known history that a person or a model wrote into the rule, its settings or the choice of the instrument.
* Prices that were corrected or adjusted later, and wrong dates in the data.
* The clock. A strategy that is built to cheat could pass a few bits from one run to the next through the time at which it ends. Its decisions then change from run to run: compare `decisionsSha256` of two runs when the source is not trusted.
* Study code that calls `run_signal_backtest` with its own signals. Such a result has no `seal`.

## Validation command

```sh
cd services/research
python -m strategies.triple_rsi.validation SPY.csv request.json      # example request: 36 cases
python -m backtesting.validation request.json report.json            # needs nautilus-trader
```

| Step | What it answers |
| --- | --- |
| Sealed runs of all cases | What does each parameter set do, without later prices? |
| Walk-forward (`folds`, `outOfSample`) | What happens when only past bars choose the parameter set? |
| `overfitting` | Is the best case better than luck after all trials? |
| `stress` | Does it survive double cost, and orders one bar late? |
| `regimes`, `years` | Where did the result come from? |
| `playForward` | How often would it lose money in possible next years, with and without the past average rise of the market? |
| `gate` | Does it meet the limits of its strategy family (`strategies/gate_profiles.py`)? |

The request fields and the statistics are in the [design](designs/backtester-no-lookahead/design.md#2-the-validation-command). The reasons for each method choice are in the [method record](designs/backtester-no-lookahead/method.md).

`settings.warmupBars` real bars stand before each play-forward path. They must cover the longest history that the rule needs. The command checks this for rule definitions. For Python source, set it yourself; the default is 500.

`priorTrials` is required. Count every variant of the idea that somebody tried before, also in other studies. A count that is too low makes the Deflated Sharpe Ratio too good. A count above 0 needs the variance of the Sharpe ratios of those trials.

`gate.status` is `pass`, `pilot-only` or `fail`. It never allows trading. Read `gate.failed` first. `gate.notTested` lists checks whose input this command does not have; with one case, also the checks that compare cases. A rule that trades the underlying always has `stage2OptionTwin` there, because the gate also needs the same idea tested with options. So its status is always `fail` now. The portal shows "Incomplete" when no tested check failed.

`family` is one of `macro-regime`, `trend-following` and `swing-mean-reversion`; the other families need option trades or intraday bars. The bars must be daily.

Exit status: 0 with a complete report (any gate result), 2 for a bad request, a file error or a seal error, 3 without NautilusTrader, 4 when a worker process was killed (often because memory ran out), 64 for wrong arguments. The statistics grow with the number of cases: with more than about 100 cases they alone take several minutes.

## Validation from the portal

The section "Sealed validation" of the Optimizations page (`/optimizations`) starts the same command on stored daily bars and shows its report. `?validation=<id>` opens one run.

| Step | Where |
| --- | --- |
| Start: `backtestRuns.validations.submit` checks the rules and the number of bars, then stores a queued run | `packages/api/src/server/strategy-validations.ts` |
| Store: table `strategy_validation_runs` (request, state, report) | `packages/db/src/server/strategy-validation-runs.ts` |
| Run: the research worker claims one run when no backtest waits, and runs it beside the backtests | `scripts/backtest-worker/validation-job.ts` |
| Report: `backtestRuns.validations.complete` accepts only a report of the same request on unchanged bars | `packages/api/src/server/strategy-validations.ts` |

* **Rules:** a moving-average cross or a breakout with a list of values for each parameter, or saved definitions. At most 64 cases. A moving-average cross or a breakout runs without stops. A saved definition keeps its own stops and size, and these must be equal in all cases. Python source, options, daily series and sector filters are not accepted.
* **Time:** about 15 minutes. The worker stops a run after 60 minutes. The API fails a run that is still running after 75 minutes, because its worker is gone.
* **Worker stop:** a run goes back to the queue, at most 5 claims for one run. When the worker cannot reach the API at that moment, the run fails after the 75 minutes; start it again. A queued run waits until a worker is there.
* **API keys:** a read key can list and read runs. Start and the worker procedures need a write key.
* **Sealed holdout:** a run has no strategy id, so the [sealed holdout guard](../sealed-holdout-guard.md) does not check its dates. Do not use the holdout window of a strategy here.

## Tests

`services/research/tests/test_sealed_backtest.py` holds the cheating strategies and the comparison with the existing path. `services/research/tests/test_backtest_validation.py` holds the published statistics, the walk-forward and the complete command. Both run in the base lane and the Nautilus lane of `scripts/ci/research-python.sh`.
