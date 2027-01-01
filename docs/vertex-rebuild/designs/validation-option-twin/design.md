# Option twin of the validation command

![Before: the option check of the family gate was always empty. After: the same positions run as option spreads and the check gets a result](before-after.png)

* **Author:** Claude Opus 5.5 (Claude Code), for Jeff Scott Ward
* **Status:** Implemented
* **Date:** 2026-12-31
* **Card:** vertex-validation-option-twin
* **Builds on:** [sealed backtests and one validation command](../backtester-no-lookahead/design.md) (pull request 735, merged)
* **Review:** [findings and decisions](review/goldfish_review_report.md)

## Overview

Vertex trades options only. So the family gate (`services/research/strategies/gate_profiles.py`) asks every rule on an underlying for a second test: the same idea as defined-risk option spreads (`stage2OptionTwin`). The validation command had no such input. It listed the check under `notTested`, and no strategy could get the status `pass`.

Now a request can have an `optionTwin` block. The command then runs the out-of-sample positions again as option spreads and gives each spread with its costs to the gate. See the [option twin instructions](../../backtest-validation.md#option-twin).

## Goals

* The option check judges the same sealed positions as the other checks.
* A result that is too good for a known reason does not pass.
* Without the block, the report does not change.

## Non-Goals

* No order, no permission to trade, no change to a risk setting or to a limit of the family gate.
* No search for the best option structure.
* No proof with historical option quotes. They do not exist for the test years.
* The portal does not send the block yet.

## Terms

The [terms of the validation command](../backtester-no-lookahead/design.md#terms) also hold here.

| Term | Meaning |
| --- | --- |
| Option twin | The positions of a rule, held as option spreads |
| Owner exit rule | A losing spread closes 3 calendar days before expiry. A winner stays open until it closes on expiry day |
| Bid/ask cost | Half the difference between bid and ask, for each leg, when a spread opens and when it closes |
| Return on risk | Profit of a spread, divided by what it can lose. The gate divides by the entry value before costs |
| Liquidity gate v2 | A [measurement of option quotes](../../../specs/research/leveraged-etf-option-gate-v2.md) for leveraged and inverse funds |

## Decision

![Data flow: sealed decisions, positions, option spreads, family gate](data-flow.png)

The code is in `services/research/backtesting/option_twin.py`. `validation.py` calls it.

| Question | Choice | Reason |
| --- | --- | --- |
| What is copied? | The positions of the out-of-sample run, stops and targets included | The twin tests the trades that the other checks judge. Nothing is decided again, so the seal of the decisions holds |
| When does a spread trade? | At the close of the day on which the rule trades | The options runner prices closes only. The spread trades later than the rule. The move between the two prices is not in the option result |
| A position that ends on its first day? | No spread, and no gap | Who buys at the close sees that the rule is already out. The report counts these positions |
| Which exits? | The exit of the rule and the owner exit rule | `qc_ports.forms` already does both, and opens the next spread while the position lasts |
| Which costs? | Each spread sends its own entry and exit cost to the gate | At 1 times the bid/ask cost the gate sees the cost that the run paid. When the exit costs less than the entry, both sides get the average; the sum is the same |
| Which prices? | Black-Scholes values from `qc_ports/options.py` | The volatility index of the day times 0.9 is the volatility at the current price, and a measured slope adjusts it for each strike. The report says `priceBasis: "model"` and prints the limits |
| Who picks the structure? | The request, one structure | A search for the best structure would be a new, uncounted trial |
| How large is the account? | 100,000 dollars, not a setting | A free account size could remove the refused spreads until the check passes |
| Positions without a spread? | The check fails (`positions_without_spread`) | A result without the expensive spreads can be too good |
| How many spreads? | At least the out-of-sample trades that the family asks for, else `too_few_spreads` | The cost check of the gate accepts one good spread |
| The liquidity gate v2? | The command reads a [measured result](../option-twin-liquidity/design.md), the request cannot set it | A typed "passed" is no proof. Without a measured result, the check of `swing-mean-reversion` stays under `notTested` |

The check passes when the average profit and the average return on risk stay above 0 at 1.5 times the bid/ask cost, no spread can lose more than 2% of the account, and there is no gap.

## Verification

* `services/research/tests/test_option_twin.py`: prices again from the model functions of the day, NautilusTrader against the reference ledger, splits, costs in the terms of the gate, gaps, input errors, and the complete command. A control rule with a real edge gets the status `pass`.
* Thirteen wrong versions of the code were made on purpose (for example the volatility of the next day, or spreads one bar early). The tests found each one.

### Real run

* **Rule:** [Triple RSI](../../../specs/strategies/triple-rsi.md) on SPY, 36 parameter sets, family `swing-mean-reversion`
* **Data:** SPY, VIX and IRX daily values from Yahoo, 1993-01-29 to 2026-12-30, downloaded on 2026-12-31. `barsSha256` starts with `a0df9e0aba81`
* **Structure:** the call spread of the earlier study: 30 days to expiry, long leg 0.5 delta, 1 expected move wide
* **Size:** start with 100,000 dollars, at most 2% of the current equity for each spread. The run on the underlying puts all its equity in each trade, so compare the Sharpe ratios and not the returns
* **Out-of-sample period:** 1997-12-10 to 2026-12-30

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

| Volatility at the current price, as a part of the index | Net result at 1 times the cost | Average return on risk at 1.5 times the cost | Refused spreads |
| --- | --- | --- | --- |
| 0.9 (used) | 11,019 dollars | 8.1% | 0 |
| 1.0 | 7,267 dollars | 5.2% | 0 |
| 1.1 | 4,536 dollars | 3.1% | 1, so the check fails |

* The result depends more on this assumption than on the bid/ask cost.
* Ten of the 67 spreads are before 2005-01-10, the first day of listed SPY options. They made 3,281 of the 11,019 dollars. Nobody could trade them.
* Every one of the 66 positions had a spread. One position had two, because a new spread opens when the last one closes.
* The cost part of the option check holds. The check stays under `notTested`, because there is no liquidity result.
* The strategy fails the gate on the run on the underlying: `oosSharpe`, `oosMaxDrawdown`, `cvar95`, `deflatedSharpe` and `pbo`.
* The earlier study found **no edge** for this option form: Sharpe ratio 0.22 over all years, -0.07 in its last 40% of days, Deflated Sharpe Ratio 0.01. The numbers above do not change that verdict.
* The two computers that ran the command (a Boat sandbox and `omarchy-rig`) wrote the same report, byte for byte.

## Alternatives Considered

* **Trade the option at the open.** The runner prices closes only, and an expiry needs the close. The open with the volatility of the day before is possible, but it would be a second price basis without a use in the gate.
* **Real option quotes.** The samples of the [option model gap study](../../../../research/backtests/option-model-gap/README.md) have 21 to 73 trading days and miss strikes on many days. They cannot cover ten or more test years.
* **A second set of cost numbers in the command.** The runner already has a measured bid/ask spread for each symbol.
* **A list of volatility assumptions as a new limit.** The table above shows that the result depends on them. A new limit belongs to the family gate, not to this command.
