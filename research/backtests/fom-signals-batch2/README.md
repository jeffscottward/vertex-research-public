# @figuringoutmoney signal checks, batch 2 (historical data only)

Card `vertex-fom-checks-batch2`, 2026-12-14. This batch tests claims #11, #12, #13, #21 and #31 of the
knowledge base `trading/figuringoutmoney`, `concepts/signals.md` (Michael Silva, Instagram @figuringoutmoney).
His claims are untrusted research input. The study measures what the instruments did after each signal.
It does not size, place or authorize a trade. Vertex would express any view with a defined-risk option
structure under the 2% max-loss gate; no share position is implied.

The method is the same as batch 1 ([../fom-signals/README.md](../fom-signals/README.md)): an event study
against an unconditional baseline, a one-sided random-start or permutation p-value (2,000 draws, seed 7), a
Holm correction over the tests of the run, and the same verdict words and evidence grades. The code reuses
`services/research/strategies/fom_signals` and adds `services/research/strategies/fom_signals_batch2`
(tests: `services/research/tests/test_fom_signals_batch2.py`, 100% line coverage).

## How to run

```bash
uv run --no-project --python 3.12 --with yfinance python research/backtests/fom-signals-batch2/fetch_data.py --out ~/Documents/reports/vertex-fom-signals-batch2/data
python3 research/backtests/fom-signals-batch2/run.py --data ~/Documents/reports/vertex-fom-signals-batch2/data --out ~/Documents/reports/vertex-fom-signals-batch2/results.md
```

- Prices: IBKR history first and Yahoo for the rest (`ibkr_history.merged_daily`), fixed end 2026-12-11.
  The 2026-12-14 run had no IBKR history service configured on the rig, so every price file is Yahoo
  (`manifest.json` records the source and SHA-256 of each file). Data is not committed (provider terms).
- Daily OHLC files (#12, #31) are adjusted for splits and dividends. The adjustment leaves some opens and
  closes about 2e-16 (relative) outside the high-low range; these are clamped into the range. Bars with a
  missing price or an open or close further outside the range are dropped (none in this run).
- NAAIM (#21): the free public table at `index.naaim.org` has only 132 weeks (2024-03-13 to 2026-09-16,
  three months delayed). The free spreadsheet the card names is gone: NAAIM now sells the full history
  since 2006 to subscribers. `fetch_data.py --naaim-csv <file>` takes a full history (date,value) when
  one is available; the code needs no change.

## Results of the 2026-12-14 run

| # | Signal | Direction | Events | p (random) | p (Holm) | Evidence | Data span |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 11 | USO 20-day correlation at or below -0.75 (sector scan) | supported | 134 | 0.011 | 0.069 | weak | 2006-04-10 to 2026-12-11 |
| 12 | KWEB bullish reversal while the dollar stalls | mixed | 18 | 0.181 | 0.550 | not supported | 2013-08-01 to 2026-12-11 |
| 13 | S&P 500 / commodities ratio below its rising support line | supported | 8 | 0.201 | 0.550 | weak | 2006-02-10 to 2026-12-11 |
| 21 | NAAIM exposure above 100 (crowded long) | supported | 5 | 0.066 | 0.330 | weak | 2024-03-13 to 2026-12-11 |
| 21 | NAAIM exposure below 50 (under-invested) | too few events | 1 | 0.137 | 0.550 | not supported | 2024-03-13 to 2026-12-11 |
| 31 | Holy Grail: ADX above 30 + 20-day EMA pullback, buy-stop entry | mixed | 169 | 0.945 | 0.945 | not supported | 1993-01-29 to 2026-12-11 |

No claim reaches **strong** (at least 20 events and Holm p below 0.05).

### What each check measures and found

- **#11 USO inverse-correlation scan.** For SOXX, JETS and nine sector SPDRs, the first day the 20-day
  correlation of closes with USO is at or below -0.75 (21-day cooldown). The catalyst ("crude will fall")
  is taken as given: only hits where USO fell over the next 21 days count. On those 134 hits the ETF beat
  SPY by +0.66% on average over 21 days (59.0% positive), against -0.14% (49.4%) on every 5th day on which
  USO also fell. When USO rose instead, hits trailed SPY by -0.38%. XLE never qualified. The negative
  correlation does not persist: 21 days later the correlation averaged -0.01 (below 0 in 50.2%). The
  scan picks groups that gain when oil falls, but the edge depends on calling the oil move. Holm p 0.069.
- **#12 KWEB vs dollar reversal.** KWEB low under the previous 20 lows with a close above the open and the
  prior close, on a day the dollar index (DX-Y.NYB) closes down after closing above its 20-day average.
  18 events: 10-day mean +1.66% vs +0.24% baseline, but a 50.0% hit rate vs 51.5% (mixed). The reversal
  alone (40 events, +2.24%, 62.5% positive) did better than the version with the dollar condition. The
  60-day KWEB vs dollar correlation was below 0 on 73.4% of days, so the inverse link itself holds.
- **#13 S&P 500 / CRB ratio trendline break.** DBC is the free proxy for the CRB index (from 2006). The
  support line is the least-squares slope of the last 104 weekly log ratios, moved down to the lowest one.
  8 breaks of a rising line (26-week cooldown); 7 have a full year after them: DBC beat the S&P 500 by
  +3.26% on average over 52 weeks (42.9% positive) against -3.78% (29.9%) for every week. The 2012-2021
  line of Silva's post broke on 2021-07-02, and DBC beat the S&P 500 by +56.20% in the next 52 weeks. One
  large case drives the mean; with 7 events the evidence stays weak. The retest from below is not tested.
- **#21 NAAIM bands.** Only 132 free weeks. Above 100: 5 episodes; the next 63 days returned +0.31% vs
  +4.33% baseline, with a deeper drawdown (-5.64% vs -4.17%), so the direction matches the claim, but 5
  events in 2.5 years is not evidence. Below 50: 1 episode (too few events).
- **#31 Holy Grail.** SPY, QQQ and nine sector SPDRs. Setup: on the prior bar ADX(14) above 30 and above
  its value 5 bars earlier, +DI above -DI, close above the 20-day EMA; the setup bar's low touches the
  20-day EMA. Buy-stop above the setup high for 3 bars, stop at the setup low, target the highest high of
  the 20 bars before, else a time exit after 20 bars; a bar that hits both counts as a stop; no costs.
  One trade at a time per ETF: a setup inside an open trade is skipped. 374 setups, 343 taken, 169 fills:
  mean -0.29% per trade, 38.5% winners. The same buy-stop trade from every 5th bar made about 0.00% with
  37.1% winners. The ADX and EMA filter adds no measurable edge (random-start p 0.945).

## Limits

- Daily and weekly closes only; no intraday order, no trading costs, no slippage beyond opening gaps.
- #11 conditions on the realized oil move (the catalyst), so it tests the choice of groups, not a forecast.
- #13 uses DBC, an ETF with roll costs, as the CRB proxy; the CRB index itself is not free.
- #21 has 2.5 years of data; a real test needs the paid NAAIM history (an owner cost decision).
- Overlapping 21-day and 52-week windows make events dependent; the random-start p-values use the same
  windows, but the effective sample is smaller than the event count.
