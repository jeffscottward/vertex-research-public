# @figuringoutmoney signal checks (historical data only)

Card `vertex-figuringoutmoney-gap-analysis`, 2026-12-14. Source claims: knowledge base
`trading/figuringoutmoney`, `concepts/signals.md` (Michael Silva, Instagram @figuringoutmoney).
His claims are untrusted research input. This study measures what the index did after each signal.
It does not size, place or authorize a trade. Vertex would express any view with a defined-risk
option structure under the 2% max-loss gate; no share position is implied.

## How to run

```bash
uv run --python 3.12 --with yfinance python research/backtests/fom-signals/fetch_data.py --out ~/Documents/reports/vertex-fom-signals/data
python3 research/backtests/fom-signals/run.py --data ~/Documents/reports/vertex-fom-signals/data --out ~/Documents/reports/vertex-fom-signals/results.md
```

- Data: daily closes, IBKR history first and Yahoo for the rest (`ibkr_history.merged_daily`), fixed end 2026-12-11.
  The 2026-12-14 run had no IBKR history service configured on the rig, so every file is Yahoo
  (`manifest.json` records the source of each file). Data is not committed (provider terms).
- Logic: `services/research/strategies/fom_signals/` (standard library only), tests in
  `services/research/tests/test_fom_signals.py` (100% line and branch coverage).
- Method: an event study. The first day of each signal run (with a cooldown) is compared with an
  unconditional baseline (every 5th trading day, or every week). Each claim states its direction rule.
- Significance: a one-sided p-value per claim against 2,000 random sets of start days of the same size
  (seasonal claims: a permutation over all years, or a normal approximation of the window mean), then a
  Holm correction over all claims of the run. Evidence grade: **strong** = direction supported, at least
  20 events and Holm p below 0.05; **weak** = direction supported otherwise; **descriptive** = no test.
- Method source: three kb-chat answers of 2026-12-14 (retired macro source, Probably Profitable, QuantStackAI)
  agreed on an event study against a random baseline, a multiple-testing correction and about 20 to 30
  independent events. The answers are saved in `~/Documents/reports/vertex-fom-signals/kb/` on the rig.

## Limits

- Forward windows of nearby events overlap, so the events are not fully independent. This overstates the
  significance of #28 most (1,225 overlapping weeks).
- Several samples are small (QQQ IV/HV 12 events, Toothpaste 24, housing crosses 24, midterm windows 19).
- No train/test split: the thresholds are Silva's, not fitted here, but the windows were not held out.
- Index returns only. Option payoffs, costs and the defined-risk structures Vertex would use are not modelled.
- #25 uses a 10% zigzag (a 10% rise between two tops). It does not find 1995, one of Silva's examples.

## Results

| # | Signal | Direction | Events | p (random) | p (Holm) | Evidence | Data span |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | VIX Rule of 16 vs realized daily move | supported | 9304 | 0.000 | 0.000 | strong | 1990-01-02 to 2026-12-11 |
| 5 | QQQ implied / realized volatility below 0.65 | mixed | 12 | 0.894 | 1.000 | not supported | 2001-01-23 to 2026-12-11 |
| 6 | VIX / VIX3M above 1 (term-structure inversion) | supported | 73 | 0.216 | 0.864 | weak | 2006-07-17 to 2026-12-11 |
| 7 | Bitcoin / gold weekly ROC(4) zero-cross | mixed | 62 | 0.556 | 1.000 | not supported | 2014-09-19 to 2026-12-11 |
| 8 | Staples vs S&P 500 12-month change above +5% ('Toothpaste') | supported | 24 | 0.136 | 0.816 | weak | 1998-12-22 to 2026-12-11 |
| 9 | S&P 500 vs housing index 10-week correlation | supported | 24 | 0.156 | 0.816 | weak | 2002-07-05 to 2026-12-11 |
| 23 | Santa Claus rally (last 5 December + first 2 January sessions) | supported | 56 | 0.000 | 0.002 | strong | 1928-01-06 to 2026-12-11 |
| 23 | Missing Santa Claus rally as a warning | contradicted | 14 | 0.485 | 1.000 | not supported | 1928-01-06 to 2026-12-11 |
| 24 | Post-midterm window (Sep 30 to Jun 30) | supported | 19 | 0.000 | 0.004 | weak | 1928-01-06 to 2026-12-11 |
| 25 | Nasdaq-100: three or more 10% corrections in one year | mixed | 11 | no test | no test | descriptive | 1985-10-01 to 2026-12-11 |
| 28 | Above a rising 30-week moving average | supported | 1225 | 0.006 | 0.045 | strong | 1993-01-29 to 2026-12-11 |

### #3 VIX Rule of 16 vs realized daily move

- Claim (Silva): The Rule of 16 ignores current conditions and prices daily risk too wide; use the options-implied move.
- Test: Share of S&P 500 days whose close-to-close move stayed inside the prior close's VIX / 16.
- Verdict rule: supported if the share is above 70.3% (a one-sigma band holds 68.3%), contradicted if below 66.3%, else mixed.
- Verdict: **supported**; evidence grade: **strong** (events 9304, p 0.000, Holm p 0.000)

| Measure | Result |
| --- | --- |
| days tested | 9304 |
| inside VIX / 16 | 81.3% |

### #5 QQQ implied / realized volatility below 0.65

- Claim (Silva): Options price QQQ risk below what is realized (ratio < 0.65): an 'eye of the storm' complacency warning.
- Test: VXN over QQQ 21-day realized volatility; first day below 0.65 (21-day cooldown); QQQ 21- and 63-day forward return and 63-day drawdown vs every 5th day.
- Verdict rule: warning supported if the 63-day forward mean is lower AND the 63-day drawdown is deeper than the baseline; contradicted if neither; else mixed.
- Verdict: **mixed**; evidence grade: **not supported** (events 12, p 0.894, Holm p 1.000)

| Measure | Result |
| --- | --- |
| signal, 21-day return | n=11, mean +0.18%, median +0.79%, positive 54.5% |
| baseline, 21-day return | n=1298, mean +1.07%, median +1.63%, positive 63.6% |
| signal, 63-day return | n=11, mean +7.18%, median +4.91%, positive 72.7% |
| baseline, 63-day return | n=1290, mean +3.35%, median +4.50%, positive 70.2% |
| signal, 63-day drawdown | n=11, mean -7.55%, median -6.79%, positive 0.0% |
| baseline, 63-day drawdown | n=1290, mean -6.54%, median -4.02%, positive 0.0% |

### #6 VIX / VIX3M above 1 (term-structure inversion)

- Claim (Silva): Near-term fear above three-month fear marks a washout; with weak positioning it is a tactical bounce alert.
- Test: First day VIX closes above VIX3M (21-day cooldown); SPY 5-, 21- and 63-day forward returns vs every 5th day.
- Verdict rule: bounce supported if the 21-day forward mean AND hit rate beat the baseline; contradicted if neither; else mixed.
- Verdict: **supported**; evidence grade: **weak** (events 73, p 0.216, Holm p 0.864)

| Measure | Result |
| --- | --- |
| signal, 5-day return | n=72, mean +0.62%, median +0.52%, positive 63.9% |
| baseline, 5-day return | n=1026, mean +0.24%, median +0.40%, positive 58.6% |
| signal, 21-day return | n=72, mean +1.38%, median +2.30%, positive 70.8% |
| baseline, 21-day return | n=1023, mean +1.00%, median +1.63%, positive 67.8% |
| signal, 63-day return | n=71, mean +3.00%, median +4.48%, positive 70.4% |
| baseline, 63-day return | n=1015, mean +3.02%, median +4.21%, positive 74.0% |

### #7 Bitcoin / gold weekly ROC(4) zero-cross

- Claim (Silva): A weekly close with the BTC/gold ROC(4) crossing above 0 is an entry; crossing below 0 is an exit.
- Test: Weekly BTC-USD / gold-futures ratio, 4-week rate of change crossing 0; BTC 4- and 12-week forward returns after up-crosses, down-crosses and every week.
- Verdict rule: supported if the 12-week mean after up-crosses beats both down-crosses and the baseline; contradicted if it trails both; else mixed.
- Verdict: **mixed**; evidence grade: **not supported** (events 62, p 0.556, Holm p 1.000)

| Measure | Result |
| --- | --- |
| up-cross, 4-week return | n=62, mean +6.86%, median +2.28%, positive 59.7% |
| down-cross, 4-week return | n=62, mean +2.21%, median -1.02%, positive 48.4% |
| every week, 4-week return | n=635, mean +5.20%, median +1.77%, positive 55.1% |
| up-cross, 12-week return | n=62, mean +17.65%, median +5.89%, positive 59.7% |
| down-cross, 12-week return | n=61, mean +15.13%, median +4.30%, positive 52.5% |
| every week, 12-week return | n=627, mean +18.71%, median +7.85%, positive 57.7% |

### #8 Staples vs S&P 500 12-month change above +5% ('Toothpaste')

- Claim (Silva): Staples beating the S&P 500 by more than 5% over 12 months is a macro warning zone.
- Test: 12-month change of XLP / SPY (adjusted closes); first day above +5% (63-day cooldown); SPY 63-, 126- and 252-day forward return and 252-day drawdown vs every 5th day.
- Verdict rule: warning supported if the 252-day forward mean is lower AND the 252-day drawdown deeper than the baseline; contradicted if neither; else mixed.
- Verdict: **supported**; evidence grade: **weak** (events 24, p 0.136, Holm p 0.816)

| Measure | Result |
| --- | --- |
| signal, 63-day return | n=23, mean +2.62%, median +0.87%, positive 69.6% |
| baseline, 63-day return | n=1395, mean +2.38%, median +3.54%, positive 69.2% |
| signal, 126-day return | n=23, mean +5.08%, median +6.79%, positive 69.6% |
| baseline, 126-day return | n=1382, mean +4.84%, median +6.40%, positive 73.0% |
| signal, 252-day return | n=23, mean +6.10%, median +9.19%, positive 69.6% |
| baseline, 252-day return | n=1357, mean +9.87%, median +12.90%, positive 78.0% |
| signal, 252-day drawdown | n=23, mean -12.34%, median -7.49%, positive 0.0% |
| baseline, 252-day drawdown | n=1357, mean -9.99%, median -5.75%, positive 0.0% |

### #9 S&P 500 vs housing index 10-week correlation

- Claim (Silva): The 10-week correlation sits above 0 in 91.0% of weeks (2007 on); a drop below 0 is a volatility warning.
- Test: Pearson correlation of the last 10 weekly closes of ^GSPC and ^HGX; share of weeks above 0 since 2007-01-01; S&P 500 realized volatility of the next 8 weeks after each cross below 0 vs every week.
- Verdict rule: supported if the share is within 5 points of 91% AND volatility after a cross below 0 is higher than the baseline; contradicted if both fail; else mixed.
- Verdict: **supported**; evidence grade: **weak** (events 24, p 0.156, Holm p 0.816)

| Measure | Result |
| --- | --- |
| weeks above 0 | 91.0% of 1041 |
| 8-week realized volatility after a cross below 0 | n=23, mean 16.7%, median 14.7% (annualized) |
| 8-week realized volatility, every week | n=1268, mean 14.8%, median 12.2% (annualized) |

### #23 Santa Claus rally (last 5 December + first 2 January sessions)

- Claim (Silva): Positive in 41 of 56 windows since 1970 with a mean above 1%.
- Test: ^GSPC return over each Hirsch window, 1970 on.
- Verdict rule: supported if at least 70.0% of windows are positive AND the mean is above +1.00%; contradicted if both fail; else mixed.
- Verdict: **supported**; evidence grade: **strong** (events 56, p 0.000, Holm p 0.002)

| Measure | Result |
| --- | --- |
| window return | n=56, mean +1.17%, median +1.09%, positive 73.2% |
| negative windows | 1977, 1979, 1981, 1984, 1990, 1992, 1993, 1999, 2004, 2007, 2014, 2015, 2023, 2024, 2025 |

### #23 Missing Santa Claus rally as a warning

- Claim (Silva): A missing Santa Claus rally is a warning light, not a crystal ball.
- Test: ^GSPC return from each window's last close to the next Dec 31, after a negative vs a positive window.
- Verdict rule: supported if the mean after a negative window is more than +1.00% below the mean after a positive one AND its hit rate is lower; contradicted if neither; else mixed.
- Verdict: **contradicted**; evidence grade: **not supported** (events 14, p 0.485, Holm p 1.000)

| Measure | Result |
| --- | --- |
| next year after a positive window | n=41, mean +9.09%, median +11.66%, positive 73.2% |
| next year after a negative window | n=14, mean +9.06%, median +9.20%, positive 78.6% |

### #24 Post-midterm window (Sep 30 to Jun 30)

- Claim (Silva): Sep 30 of a US midterm year to Jun 30 of the next year is a bullish seasonal tailwind.
- Test: ^GSPC return over each Sep 30 to Jun 30 window, 1950 on; midterm years vs all other years.
- Verdict rule: supported if the midterm windows beat the other windows on mean AND hit rate; contradicted if neither; else mixed.
- Verdict: **supported**; evidence grade: **weak** (events 19, p 0.000, Holm p 0.004)

| Measure | Result |
| --- | --- |
| midterm windows | n=19, mean +20.13%, median +18.39%, positive 100.0% |
| other years | n=57, mean +5.04%, median +5.23%, positive 64.9% |
| 2026 window so far (to 2026-12-11) | -7.65% |

### #25 Nasdaq-100: three or more 10% corrections in one year

- Claim (Silva): Prior cases (1995, 1999, 2000, 2018) split into big rallies and big tops: the outcome is bimodal.
- Test: ^NDX 10% zigzag tops (a 10% rise between two tops) counted by the year the fall is confirmed; next calendar-year return.
- Verdict rule: descriptive: lists every such year; the verdict is 'mixed' when next-year returns include both a gain above 20% and a loss, 'too few events' under 3 years, else 'contradicted'.
- Verdict: **mixed**; evidence grade: **descriptive** (events 11, p no test, Holm p no test)

| Measure | Result |
| --- | --- |
| 1987 (3 corrections) | next year +13.54% |
| 1997 (3 corrections) | next year +85.30% |
| 1999 (4 corrections) | next year -36.84% |
| 2000 (9 corrections) | next year -32.65% |
| 2001 (5 corrections) | next year -37.58% |
| 2002 (6 corrections) | next year +49.12% |
| 2008 (3 corrections) | next year +53.54% |
| 2018 (3 corrections) | next year +37.96% |
| 2020 (3 corrections) | next year +26.63% |
| 2022 (4 corrections) | next year +53.81% |
| 2026 (3 corrections) | next year no value |

### #28 Above a rising 30-week moving average

- Claim (Silva): Higher highs and lows above the 30-week moving average keep a bullish swing bias.
- Test: SPY weekly close above its 30-week simple average while the average is higher than 4 weeks earlier; 13-week forward return vs all other weeks.
- Verdict rule: supported if those weeks beat the other weeks on mean AND hit rate; contradicted if neither; else mixed.
- Verdict: **supported**; evidence grade: **strong** (events 1225, p 0.006, Holm p 0.045)

| Measure | Result |
| --- | --- |
| above rising 30-week, 4-week return | n=1225, mean +0.93%, median +1.42%, positive 66.9% |
| other weeks, 4-week return | n=506, mean +0.73%, median +1.38%, positive 57.1% |
| above rising 30-week, 13-week return | n=1217, mean +3.14%, median +3.89%, positive 74.9% |
| other weeks, 13-week return | n=505, mean +2.17%, median +3.32%, positive 63.0% |
