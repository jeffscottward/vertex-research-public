# Same-day SPX iron condor at the expected move: study design and preregistration

![Price path of one trading day between two short strikes, with the early exit, the loss exit and the time exit](./trade-day.svg)

![From the option tape to the verdict: real quotes, 32 condors a day, 2025 to choose, 2026 to check](./study-flow.svg)

- **Card:** `vertex-backtest-0dte-em-condor`
- **Registered:** 2027-01-02. The download was already running. No profit or loss had been calculated.
- **Owner request:** 2027-01-01, owner Discord message (private): "Backtest this", with Instagram reel `DhnuOeauZ-B` (More Tom Sosnoff, 55 seconds).
- **Scope:** historical research. No order, order draft, arming, paper-engine change, risk setting or deploy.
- **Requirement class:** research study. No Core or Capability change.

## 1. Question

Terms: **0DTE** means an option that expires the same day. An **iron condor** sells one put below the market and one call above it, and buys a put and a call further out (the **wings**) so that the loss has a limit. The **expected move** is the size of the day's move that option prices imply. The **credit** is the money received at the open. A **point** of SPX option price is $100. A **mark** is a five-minute point of the day at which the study looks at the quotes. **Mid** is halfway between bid and ask.

The reel says: sell a 0DTE SPX iron condor. Put both short strikes one expected move from the market. Use wings 20, 30, 40 or 50 points wide. Close as early in the day as possible at a profit of 15 to 30%.

**Does this rule make money after real spreads and fees, on days that were not used to choose the variant?**

**Goals:** a clear verdict, a table with every variant, and a run that others can repeat. **Not goals:** a trade, a forward test, or a better version of the rule.

The reel does not give an entry time, a formula for the expected move, or a loss rule. Section 3 fills these gaps.

## 2. Data

| Need | Source | Checked |
| --- | --- | --- |
| Bid and ask of each option leg | QuantData option tape (`order-flow/unconsolidated`). Each trade row carries the best bid, the best ask and the SPX price at that moment. Vertex already pays for this source. | The first session with data is 2025-01-02; 2024-12-31 and earlier return nothing. Quotes exist for the short strikes and the wings. |
| SPX price by minute | QuantData `stock-price-over-time` | Same period |
| VIX close of the day before | QuantData, daily bars | Same period |
| Federal Reserve days | `strategies/flow_control/fomc.py` | 2025 and 2026 |

The study period is every full session from **2025-01-02 to 2026-12-31**. Days with a 13:00 close are left out, because the 15:45 exit does not exist on them. The report names each day left out and the reason.

Earlier Vertex 0DTE studies priced options with a model from stored volatility. This study uses quoted prices. The quote rules below name the one exception.

The raw data are licensed. They stay on the rig, outside the repository. The repository holds the code, this design and summary results.

### Quote rules

- **Entry:** the last quote of each leg in the 60 seconds before the entry time. If a leg has none, the last quote in the 5 minutes before it. If a leg still has none, there is no trade that day for that variant.
- **Straddle:** the strike nearest to the SPX price. If one of its two options has no quote, the next nearest strike, at most 10 points away.
- **During the day:** the last quote in the 8 seconds before each mark, up to 15:45. Strikes that trade rarely get the last 45 seconds. At 15:45 a leg without a quote may use the last 5 minutes.
- **A leg without a quote at a mark**, in this order:
  1. (Amended, see the end.) An in-the-money leg takes its price from the other option at the same strike (put-call parity). Its half spread is the larger of the other option's half spread and 0.5% of the price.
  2. The leg keeps its last quote for at most 10 minutes.
  3. An out-of-the-money long leg counts as worth $0, which is against us.
  4. Otherwise the mark is unusable and no exit happens there.
- **Profit exit:** both short legs need a price from this mark (a quote or parity), and a long leg without one counts as $0. An old quote can never create a profit.
- **No price at 15:45:** the position goes to the 16:00 cash settlement. Every opened condor has a result. The report counts these days.
- Each price is from before its mark. One detail uses later data: a strike counts as "trades rarely" when a two-hour block has a quote at fewer than half of its marks. This changes how many quotes we see. It does not change a price.

## 3. Choices that the reel leaves open

Seven trading knowledge bases answered one neutral question (DefineYourRisk, BridgingCycles, Kwaant, FiguringOutMoney, Aleks Rosme, InTheMoneyAdam, SpreadStrader). Most answers are marked by the knowledge base as its own reasoning, not as a dated source. [kb-answers.md](./kb-answers.md) has the full text. They are research input and authorize no trade.

| Choice | Decision | Support |
| --- | --- | --- |
| Entry time | **10:00 New York time**. Checks: 09:45 and 12:00. | Five knowledge bases name 10:00 first. FiguringOutMoney names 09:45 to 10:00. BridgingCycles names 09:35 to 09:45. |
| Expected move | **Mid price of the at-the-money 0DTE straddle at entry**. Check: straddle ÷ 0.8, which is about one standard deviation. | Five choose the straddle. DefineYourRisk and Aleks Rosme choose one standard deviation. |
| Loss rule | Two versions: (a) no loss exit, (b) **close when the cost to close reaches 2× the credit** | All answers that name a rule choose 2× the credit. |
| Time exit | **15:45**. Check: hold to the 16:00 cash settlement. | Five choose 15:45. Two choose 15:30. It is also the Vertex rule for expiry day. |
| News days | All days count. Check: results without Federal Reserve days. | All agree on the main test. They also name inflation and jobs reports. Those days stay in, because the repository has no checked calendar of them for 2026. |
| Split | **2025 to choose, 2026 to check** | BridgingCycles and Kwaant |

"Profit of 25%" means 25% of the credit.

**Strikes:** short put = SPX at entry − expected move, and short call = SPX at entry + expected move, each rounded to the nearest 5 points. Long put = short put − width. Long call = short call + width.

## 4. Variants

- **Main grid, 32 variants:** widths 20, 30, 40, 50 × targets 15, 20, 25, 30% × loss rule none or 2×. Entry 10:00, straddle.
- **Checks, 96 variants:** the same grid at 10:00 with one standard deviation, at 09:45 and at 12:00.
- **Primary variant:** 20 points wide, 25% target, no loss exit, 10:00, straddle. It uses the reel's strikes, width range and target range. 20 points is the only width that always fits the 2% limit on a $100,000 account.
- **Information only, not in the count of 128:** the main grid at mid prices; at 1.5× and 2× costs; with the loss exit five minutes late; held to 15:45 without a target; and held to the 16:00 cash settlement instead of the 15:45 exit.

## 5. Fills and costs

| Item | Rule |
| --- | --- |
| Open | Sell at the bid, buy at the ask, on all four legs, minus $0.05 (one tick) |
| Profit exit | A resting order. It fills at its limit when the full cost to close, with the tick, reaches the limit. It never fills better. |
| Loss and time exit | Buy at the ask, sell at the bid, plus $0.05. The loss exit fills at the price of the mark, which can be worse than 2×. |
| Most that a close can cost | The width of the wings, because a condor is never worth more |
| Fees | $1.60 per contract, 8 contracts per round trip = $12.80 per condor. A cash settlement pays only the open: $6.40. |
| Cash settlement | SPX close of the last minute bar of the day |
| Cost stress | The half spread and the slippage are multiplied by 1.5 (must still pass) or by 2 (information) |
| Late stop | The loss exit fills five minutes later (information) |

Four full spreads is a cautious assumption. The report also shows profit at mid prices, for information. The verdict does not use it.

## 6. Tests and verdict

Results are dollars for one condor. Averages are per trade.

Two **decision variants** are judged on 2026: the primary variant, and the main-grid variant with the best 2025 average. A tie goes to the smaller width. The other variants are shown, but they cannot earn the verdict, because 2026 would then choose and check at the same time.

The verdict is **works** when one decision variant meets all four conditions:

1. Its 2026 average is above $0, and the lower end of its 97.5% interval is above $0. The interval is wider than 95% because two variants are judged. Method: block bootstrap, 5-day blocks, 5,000 draws.
2. Its p-value over both years, corrected for all 32 main variants, is below 5%. Method: single-step maximum test, 5-day blocks, 5,000 draws. A day without a trade counts as $0 here.
3. Its 2026 average is above $0 at 1.5× costs.
4. Its largest possible loss is at most $2,000, which is 2% of the $100,000 reference account.

The verdict is **does not work** when the 2026 average of both decision variants is $0 or less. In all other cases it is **not proven**, and the report shows the intervals.

The report also gives: results by year; results by the VIX close of the day before (below 15, 15 to 25, above 25); results without Federal Reserve days; and the smallest average profit that one year of data can show.

**0DTE profile.** The study takes three values from `daily-0dte-options` in `gate_profiles.py`: the 2% loss limit, the 5-day blocks and the cost stress. The full profile cannot pass here: it allows 5 registered variants, and this study has 128. It is shown as information for the primary variant and does not change the verdict:

| Profile item | In this study |
| --- | --- |
| 150 trades, 50 in the check period | Checked |
| Average above $0 with its interval | Checked on 2026 |
| Comparison group of 50 sessions | The same condor held to 15:45 without a target, paired by day |
| Overfitting probability at most 25% | Checked on the main grid (`probability_of_backtest_overfitting`, 8 parts) |
| Deflated Sharpe ratio | Checked with 128 variants |
| Drawdown, average of the worst 5%, chance of profit | Checked as a share of $100,000 |
| Split by intraday gamma and VIX1D | Not available. The VIX groups above are used instead. |

**Risk limits.** The largest loss of one condor is (width − credit) × $100 + fees. The 2% limit and the 2% premium cap for short options both apply to that amount. The report states the smallest account for each width. The reference account is $100,000; no real account value appears.

### Risks to the result

| Risk | Effect | What the study does |
| --- | --- | --- |
| Two years hold few market crises. The largest shock is April 2025. | The result can look better or worse than in other years | Shows results by year and by VIX group |
| Marks miss price spikes between them | A missed profit is against us. A missed loss exit can help a variant with a loss rule. | Shows the late loss exit. The primary variant has no loss exit. |
| Quotes appear only when a trade happens | Some marks cannot be used | Uses the quote rules, which are against us, and reports the share of usable marks |
| Licensed data or the access key could leak | Breach of contract | Raw data stay outside the repository. The script reads the key from a file and never prints it. |
| The data account is shared | Other jobs could slow down | At most 220 of 240 requests per minute, run on a market holiday and a weekend |

## 7. Alternatives rejected

- **Model prices from stored volatility:** longer code and weaker evidence, now that quoted prices exist.
- **Buying older quotes (2022 to 2024):** these data cost extra. Worth a question to the owner only if this study is positive.
- **A loss exit when SPX touches the short strike, and a 15:30 time exit:** some knowledge bases name them as second choices. Each adds trials, and the reel gives no reason for them.
- **Only the three checks of the primary variant instead of 96:** simpler, but the card asks for every variant. The checks cannot earn the verdict.

## Implementation Plan

| File | Change | Content |
| --- | --- | --- |
| `research/backtests/em-condor-0dte/fetch.py` | Create | Downloads quotes, SPX minute bars and daily VIX closes. It continues after a stop. All worker threads share one request budget, which the older QuantData scripts do not support. |
| `services/research/strategies/em_condor_0dte.py` | Create | Pure rules: grids, strikes, fills, exits, summary, corrected p-values, verdict |
| `services/research/tests/test_em_condor_0dte.py` | Create | Tests of the strikes, fills, exits, missing-quote rules, grids, choice of the 2025 winner, corrected p-value and verdict |
| `services/research/tests/ci-suites.txt` | Modify | One line for the new test file |
| `research/backtests/em-condor-0dte/run.py` | Create | `--data <folder> --out <folder>`. Writes `results.json` and `tables.md`. It stops when a weekday file is missing. |
| `research/backtests/em-condor-0dte/results.md` | Create | Verdict, a summary written from `results.json`, and the tables from `tables.md` |

Reused functions: `block_bootstrap_drawdown`, `cvar95` and `create_random` (`gate_profiles.py`), `deflated_sharpe_ratio` and `probability_of_backtest_overfitting` (`backtesting/optimizer.py`), `max_drawdown_usd` (`noise_band_futures_run.py`), `is_fomc_day` (`flow_control/fomc.py`), `is_closed` and `is_early_close` (`imom/data.py`).

Steps: 1) write the rules and tests; 2) commit this design, the rules and the tests; 3) finish the download; 4) check the prices of five fixed days by hand, without totals: 2025-01-15, 2025-04-08, 2025-09-17, 2026-03-18 and 2026-10-14; 5) run once; 6) write the results and the phone report.

After the first run, no rule in sections 2 to 6 changes. A correction is added below as a dated amendment with its reason.

**Revert:** delete these files and remove the line from `ci-suites.txt`. No file outside this study imports them.

## Amendments

- **2027-01-02, before the run.** Step 4 (the price check of fixed days) found a wrong price on 2025-04-08. At 15:45 both puts were about 200 points in the money. One quote was 116 seconds old, and SPX had moved since. The condor looked worth 8.5 points instead of its full 20. New rule: a quote of an in-the-money leg counts only when SPX has moved at most 1 point since that quote. Otherwise put-call parity comes first, and both legs then use the same SPX price, so the error cancels. Without a parity price, the old quote moves one for one with SPX, because that is how a deep in-the-money option moves. The rule was fixed after the single trades of the check days were seen and before any total was calculated.
- **2027-01-02, after the run, information only.** The registered profit exit fills at its limit, never better. The results showed that this costs more than expected: the price often passes the limit between two marks. A second version closes at the quoted price of the mark, which is the limit or better. A trader who looks every five minutes gets this price. It favors the strategy. The registered verdict stays as it is, and the results show both versions.
- **2027-01-02, after the run, from the code review.** At a few entries the SPX price feed was late or stood still, so the strikes were wrong. On 2026-02-13 at 10:00 the feed showed 6839, and the options implied 6817. An entry is now left out when the feed differs by more than 10 points from the SPX price that the at-the-money options imply. This removes two days at 10:00 (2025-01-27 and 2026-02-13, main grid and one-sigma check), two from the 09:45 check and one from the 12:00 check. The 2026 average of the primary variant was -$164 before this change. The verdict did not change.
- **2027-01-02, after the run, exact wording.** The comparison of design and code found details that the text above leaves out. The code did not change for them, except the first one:
  - A long leg without a quote is now worth exactly $0 at mid prices too. Before, it was worth $0.025 there. Only the mid-price information changes.
  - "At most 10 minutes" means at most two marks. The quote itself can be 45 seconds older, or up to 5 minutes older after the entry.
  - At 15:45, a quote of up to 5 minutes counts as a price from this mark.
  - The first block for rare strikes is 09:50 to 10:00, and the last one is shorter than two hours. Only the out-of-the-money option of a strike is counted.
  - The straddle strike is at most 10 points from the listed strike nearest to SPX.
  - A profit limit is rounded down to a full tick. A credit of $0.05 or less opens no trade.
  - A loss exit that triggers at 15:45 fills at once, also in the version with a late exit.
  - The cash settlement uses the 16:00 minute bar. A day is also left out when its SPX bars end before 15:55.
  - Drawdown, tail loss, chance of profit and the comparison group of the profile use 2026 only.
  - The comparison without a target is also shown at mid prices.
  - The smallest visible profit is 3.08 standard errors: 80% power with a 97.5% interval.
