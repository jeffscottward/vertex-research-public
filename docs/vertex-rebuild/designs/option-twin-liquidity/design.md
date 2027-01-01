# Option liquidity of the option twin

![Before: one counted read per session gives no result. After: a run at 10:20 gives two counted reads](before-after.svg)

- **Author:** Claude Opus 5.6 (Claude Code), for Jeff Scott Ward
- **Status:** Tool and reader implemented, and run on the chain store of `omarchy-rig`. No result yet: the measurement needs two sessions with a run at 10:20
- **Date:** 2026-12-31
- **Card:** vertex-option-twin-liquidity-result
- **Builds on:** [option twin](../validation-option-twin/design.md) (pull request 740) and the [liquidity gate v2](../../../specs/research/leveraged-etf-option-gate-v2.md)

## Overview

The family `swing-mean-reversion` asks for a passed liquidity gate v2. That gate measures leveraged and inverse funds only. So the option check stayed under `notTested` for SPY, QQQ, DIA, IWM, GLD, SLV and USO.

`research/backtests/option-chain/liquidity.py` applies the rule of the gate to the stored chains of these seven symbols. `services/research/strategies/option_liquidity.py` keeps the results, and `backtesting/option_twin.py` reads them.

## Why the present store gives no result

The gate needs 2 counted reads in one session, from two sessions. The store does not have them:

| Condition of the gate | What the store has |
| --- | --- |
| A Yahoo read counts when it was fetched from 10:15 to 15:30:00 New York time | The timer runs at 12:30 and 15:30. The second run starts some seconds after 15:30:00, so it never counts. One read per session is left |
| The expiry is the next Friday with 3 sessions before it | `snapshot.py` stores monthly expiries of 21 days or more |
| The fund price has a time, at most 30 minutes old | `summary.json` has the price without its time |

A test (`test_runs_at_1230_and_1530_never_give_a_result`) shows the first point. It holds for every price in the store. The rows with the reads are still useful: `observations` in the result shows the measured half spread of each run, marked as counted or not.

`summary.json` has the start of a run in whole seconds. The run of 15:30 on 2026-12-11 is stored as `15:30:00`, but its quotes were written from 15:30:01 to 15:31:53. The tool does not count a run that is stored as the end of the entry hours (`started_in_hours`). Otherwise, one of two sessions could rest on the cut fraction of a second.

The tool read all 123 runs of the store on 2026-12-31. No symbol had a judged session. The median half spread of all reads, which is no gate result, was: SPY 0.35%, QQQ 0.27%, DIA 4.02%, IWM 0.48%, GLD 1.12%, SLV 1.35%, USO 2.35%. The limit is 4%.

## Decision

| Question | Choice | Reason |
| --- | --- | --- |
| Which rule? | The functions of `spread_gate.py`, unchanged: 4 strikes nearest to the price, half spread at most 4%, at least 3 two-sided quotes, 1,000 contracts of open interest within 10% of the price, 2 reads in each of 2 sessions | One rule for all funds. The card allows no change of a limit |
| Which expiry? | The monthly expiry nearest to 30 days, at least 21 days away | It is the default of the option twin, and the store has it. The gate reads the expiry that its study trades; this study trades another one |
| A second read? | One more run of the Core 7 timer at 10:20 | Counting the 15:30 run would need a later end of the entry hours, which is a changed limit. At 10:20 no other chain timer runs (the next one starts at 10:45). A slot after 13:00 is not possible: on a half day `snapshot.py` would store the quotes after the close, and the calibration takes the latest run of a day |
| No time of the fund price? | The newest option trade of the symbol in the run, at most 30 minutes old | It is in the stored files, and it shows that the data of the symbol is current |
| Open interest of 0? | A sum below 1,000 with a 0 in it is no fact; an older complete one decides | Yahoo sends 0 for contracts that have open interest ([evidence](../vertex-chain-oi-yahoo-false-zero/plan.md)). Such a gap must not become a fail |
| Where is the result? | A table in the code, with the build day, the sessions and the hash of the result document | The same way as the measured bid/ask spreads in `qc_ports/options.py`. The repository allows no JSON data files, and the command has no database |
| A twin with other expiries? | No result (`expiry-not-measured`) | The measured expiries are 21 to 56 days away |
| A measured fail? | The option check is under `failed` | Before, the command could not tell a fail from a missing result |

## What is left to do

1. Merge, then install the timer on `omarchy-rig` (`infra/option-chain/vertex-option-chain.timer`, a research collector).
2. After two full sessions with runs at 10:20 and 12:30, run the script and copy the printed entries into `RESULTS`. With the timer installed before Monday 2027-01-04 10:20, that is Tuesday 2027-01-05 after 12:40.
3. Run the Triple RSI request of pull request 740 again.

DIA can fail: the median of its reads is at the limit. The calibration of 2026-12-09 found median half spreads of 5.1% for DIA and 5.5% for USO. It read four legs, three of them away from the price, so its numbers are not the numbers of the gate.

## Limits

- A result describes the days on which it was measured. The validation command uses it for all years and says so in `optionTwin.limits`. A result does not expire in the code; `build_day` in `optionTwin.liquidity` shows its age.
- The gate reads the strikes nearest to the price. The second leg of a spread is about one expected move away, where the percentage is often higher. The cost check of the option twin uses the measured spreads of `qc_ports/options.py` for it.
- `fetchedAt` is the start of a run, not the time of each symbol. A trade that is more than 5 minutes newer than the start makes a read not count. That can delay a result; it cannot make a pass or a fail. A run that starts a few minutes before the end of the entry hours counts, and some of its quotes are from after the end. A run at its slot time never does this. A run by hand can, and so can a catch-up run of the timer (`Persistent=true`).

## Alternatives considered

- **Add the seven symbols to the store of the leveraged funds.** That gives the unchanged gate, at an expiry 3 to 10 days away. The option twin never trades that expiry.
- **Use the measured spreads of the calibration as the result.** They are one read per day, at other strikes, without open interest.
- **Two sessions with one read each.** That is a changed limit.
