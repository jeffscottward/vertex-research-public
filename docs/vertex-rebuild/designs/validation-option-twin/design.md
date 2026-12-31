# Option twin of the validation command

* **Status:** Implemented
* **Date:** 2026-12-31
* **Card:** vertex-validation-option-twin
* **Builds on:** [sealed backtests and one validation command](../backtester-no-lookahead/design.md) (pull request 735, merged)

Research only. No order, no arming, no change to a risk setting or to a limit of the family gate.

## Problem

Vertex trades options only. So the family gate (`services/research/strategies/gate_profiles.py`) asks every rule on an underlying for a second test: the same idea as defined-risk option spreads (`stage2OptionTwin`). The validation command had no such input. It listed the check under `notTested`, and no strategy could get the status `pass`.

## Decision

An optional `optionTwin` block in the request. [How to use it](../../backtest-validation.md#option-twin).

```text
sealed decisions -> out-of-sample run on the underlying -> positions (day in, day out)
                                                              |
             volatility index, T-bill rate, splits --> qc_ports options runner
                                                              |
                         spreads with their own bid/ask cost -+-> family gate, stage2OptionTwin
```

| Question | Choice | Reason |
| --- | --- | --- |
| What is copied? | The positions of the out-of-sample run, stops and targets included | The twin tests the same trades that the other checks judge. Nothing is decided again, so the seal holds |
| When does a spread trade? | At the close of the day on which the rule trades at the open | The existing options runner prices closes only. It is later than the rule, so it cannot look ahead. A rule that earns in the first hours loses that part |
| Which exits? | The exit of the rule and the owner exit rule | `qc_ports.forms` already does both, and opens the next spread while the position lasts |
| Which costs? | Each spread sends its own entry and exit cost to the gate | At stress 1 the gate then sees the cost that the run paid. The exchange fee of the gate is part of both |
| Which prices? | The model of `qc_ports/options.py` | There is no history of option quotes for the test years. The report says `priceBasis: "model"` and prints the limits |
| Who picks the structure? | The request, one structure | A search for the best structure would be a new, uncounted trial |
| The liquidity gate v2? | The request states its result and where it is from | The command cannot measure it. Without it the check of `swing-mean-reversion` stays under `notTested` |
| Positions without a spread? | The check fails (`positions_without_spread`) | The account cannot pay for the expensive spreads of wild markets. A result without them is too good |

Without the block, the report does not change.

## Alternatives

* **Trade the option at the open.** The volatility index has no reliable open for all symbols, and the runner prices closes only.
* **Real option quotes.** Public chains cover a few weeks to a few years and miss strikes on many days ([option model gap](../../../../research/backtests/option-model-gap/README.md)). They cannot cover ten or more test years.
* **A second set of cost numbers in the command.** The runner has measured bid/ask spreads per symbol already.

## Real run

Triple RSI on SPY, 36 cases, 1993-01-29 to 2026-12-30, call spread of the earlier study (30 days to expiry, long leg 0.5 delta, 1 sigma wide, 2% of 100,000 dollars per spread). Out-of-sample period 1997-12-10 to 2026-12-30.

| Result | Underlying | Option twin |
| --- | --- | --- |
| Trades | 66 | 67 |
| Total return | 69.2% | 11.0% |
| Sharpe ratio | 0.29 | 0.24 |
| Largest fall | -28.7% | -4.2% |

| Times the bid/ask cost | Net result | Average return on risk |
| --- | --- | --- |
| 1 | 11,019 dollars | 9.0% |
| 1.5 (limit of the gate) | 9,908 dollars | 8.1% |
| 2 (warning only) | 8,798 dollars | 7.2% |

* Every one of the 66 positions had a spread. No spread was refused.
* The option check holds at 1.5 times the cost. It stays under `notTested`, because this run had no result of the liquidity gate v2.
* The strategy still fails the gate: `oosSharpe`, `oosMaxDrawdown`, `cvar95`, `deflatedSharpe` and `pbo`.
* The earlier study found a Sharpe ratio of 0.22 for the same option form with one fixed parameter set ([Triple RSI](../../../specs/strategies/triple-rsi.md)).

Data: SPY, VIX and IRX daily closes from Yahoo, downloaded on 2026-12-31.
