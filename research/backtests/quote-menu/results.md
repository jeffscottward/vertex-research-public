# Results: 10 option backtests on real quotes

Card `vertex-backtest-menu-1230`, run 2026-12-31 at commit `eee3473a8`. Research only: no result gives permission to trade. Rules and pass marks: [preregistration.md](preregistration.md).

**No test passes.** Six fail (1, 2, 4, 5, 7, 8). Four are inconclusive (3, 6, 9, 10). Within test 10, nine arms fail and three are inconclusive.

Results are shares of the account with 1% at risk per trade; they add up and do not compound. "Before" is entries to 2018-12-31 (test 7: 2021-12-31). The drawdown covers all years.

## Rules on real quotes

| # | Rule | Trades: all / held back | Net before | Net held back | Held back, 2x costs | All years, 2x costs | Max drawdown | q-value | Verdict | Why |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Regime router | 848 / 368 | +2.1% | +0.8% | -5.9% | -19.7% | -10.6% | 0.91 | Fail | Costs eat it: +7.4% before costs, +0.8% after. |
| 2 | VIX/VIX3M recovery | 188 / 70 | -2.5% | +3.9% | +1.5% | -9.3% | -8.4% | 0.91 | Fail | Positive after 2018, but the whole period loses at double cost. |
| 3 | Breadth washout | 27 / 10 | +0.4% | +0.7% | +0.4% | -0.1% | -2.7% | 0.91 | Inconclusive: too few trades | 27 entry days; the gate needs 60. Small gain, no proven difference from the always-open spread. |
| 4 | Monthly strongest index | 163 / 66 | -3.0% | +3.5% | +1.0% | -8.2% | -6.9% | 0.91 | Fail | The strongest index was no better than any index. |
| 5a | 3-day fall, call debit | 249 / 103 | +5.4% | +5.1% | +1.1% | -7.0% | -10.0% | 0.91 | Fail | Whole period loses at double cost. |
| 5b | 3-day fall, put credit | 278 / 110 | +3.4% | -1.5% | -2.8% | -3.0% | -4.8% | 0.96 | Fail | 85% of its trades win, and it still loses. |
| 6 | Cheap QQQ volatility after a fall | 3 / 3 | +0.0% | +1.7% | +1.1% | +1.1% | -0.3% | 0.002 | Inconclusive: too few trades | 3 trades in 18 years, 3 small wins. No proof possible. |
| 7 | 1-day iron condor | 348 / 124 | -13.0% | -5.7% | -7.2% | -26.3% | -19.1% | 0.98 | Fail | The rich-volatility filter did worse than the days without it. |
| 8a | Condor over Fed and CPI days | 309 / 131 | -11.7% | -2.2% | -5.0% | -32.3% | -15.9% | 0.96 | Fail | Costs eat it: +0.6% before costs held back, -2.2% after. |
| 8b | Straddle before Fed and CPI days | 282 / 121 | -8.5% | -6.6% | -8.6% | -22.7% | -14.2% | 0.98 | Fail | Loses before and after 2019. |
| 10a | Relief bounce put debit | 86 / 39 | -11.1% | -8.5% | -10.3% | -24.9% | -21.6% | 0.98 | Fail | Loses after costs. |
| 10b | Downtrend M6 put debit | 61 / 33 | -7.1% | -7.1% | -8.5% | -18.4% | -15.8% | 0.98 | Inconclusive: too few trades | 56 entry days; the gate needs 60. Negative held back, but the range includes zero. |
| 10c | 20-day average rejection put debit | 267 / 103 | -51.4% | -26.4% | -31.2% | -103.2% | -56.1% | 0.98 | Fail | Worst real-quote rule. |
| 10d | Triple RSI call debit | 146 / 60 | +6.9% | -0.4% | -1.8% | -0.3% | -6.3% | 0.91 | Fail | Good before 2019, nothing after. |
| 10e | Calm-market put credit | 412 / 162 | +0.2% | -2.6% | -5.1% | -12.7% | -11.6% | 0.96 | Fail | Loses after costs. |
| 10f | VIX term gate put credit | 511 / 219 | -2.5% | +1.6% | -1.5% | -14.4% | -8.2% | 0.91 | Fail | Loses after costs. |
| 10g | Rich-volatility condor | 197 / 90 | -5.3% | -0.2% | -2.0% | -17.9% | -10.6% | 0.91 | Fail | Loses after costs. |
| 10h | 10-month trend call debit | 438 / 174 | +12.6% | +20.2% | +16.2% | +15.8% | -13.7% | 0.67 | Inconclusive | Best held-back result. It does not beat the always-open spread. |
| 10i | Expiry week call debit | 577 / 249 | -8.6% | -11.1% | -18.4% | -51.6% | -25.0% | 0.98 | Fail | Clearly worse than the always-open spread. |
| 10j | Turn of the month call debit | 550 / 248 | -22.2% | -1.0% | -8.0% | -50.0% | -25.4% | 0.91 | Fail | Clearly worse than the always-open spread. |
| 10k | Extreme-bar reversal call debit | 445 / 195 | +0.7% | +1.0% | -7.4% | -28.1% | -19.0% | 0.91 | Fail | Small gain; loses at double cost. |
| 10l | Moving-average cross call debit | 125 / 52 | +3.5% | +14.2% | +12.7% | +11.7% | -12.6% | 0.67 | Inconclusive | Positive in both periods. Only 48 held-back days and too weak after correction. |

## Test 9, modelled prices

| # | Rule | Trades: all / held back | Net before | Net held back | Held back, 2x costs | All years, 2x costs | Max drawdown | q-value | Verdict | Why |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 9a | Gap-down buy | 445 / 190 | +59.8% | +15.2% | +1.9% | +11.0% | -14.6% | 0.87 | Inconclusive | Best model result. At double cost almost nothing is left. |
| 9b | Opening range break with gap | 2976 / 1236 | -320.6% | -46.0% | -135.7% | -818.7% | -98.4% | 1.00 | Fail | Loses after costs. |
| 9c | Range-width breakout, VWAP touch | 619 / 241 | -93.6% | -10.6% | -32.9% | -257.4% | -68.6% | 1.00 | Fail | Loses after costs. |
| 9d | Last 30 minutes | 8954 / 3466 | -2345.4% | -279.2% | -914.8% | -6240.2% | -100.0% | 1.00 | Fail | Costs are far larger than the move. |

The model uses medians of 26 stored SPY sessions. Volatility factors: 0.56, 0.43, 0.52 (before 11:00, to 14:00, later). Half-spread per leg: USD 0.005. Full sessions: 4,479 SPY, 4,475 QQQ.

## Gate details

65 arms and variants count as 31 independent trials, plus the earlier trials. "Mean per day" is in percent of the account per entry day.

| Rule | Observations: all / held back | Held-back Sharpe | Deflated Sharpe | Mean per day, 95% range | Minus baseline or control, 95% range | Failed gate checks |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 645 / 280 | 0.03 | 0.00 | 0.003 (-0.070 to 0.073) | -0.055 (-0.126 to 0.011) | costStress, forwardFolds, regimeSplit, oosSharpe, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 2 | 101 / 35 | 0.24 | 0.00 | 0.111 (-0.194 to 0.396) | 0.146 (-0.157 to 0.433) | costStress, forwardFolds, regimeSplit, oosSharpe, expectancyCi, deflatedSharpe, fdr |
| 3 | 27 / 10 | 0.11 | 0.00 | 0.068 (-0.233 to 0.376) | 0.026 (-0.305 to 0.385) | minTrades, minRegimes, forwardFolds, regimeSplit, oosSharpe, expectancyCi, deflatedSharpe, fdr, blockBootstrap |
| 4 | 163 / 66 | 0.25 | 0.00 | 0.053 (-0.132 to 0.238) | -0.094 (-0.253 to 0.064) | minRegimes, regimeSplit, oosSharpe, expectancyCi, deflatedSharpe, fdr, blockBootstrap |
| 5a | 174 / 75 | 0.18 | 0.00 | 0.069 (-0.202 to 0.328) | -0.090 (-0.368 to 0.178) | oosSharpe, cvar95, expectancyCi, deflatedSharpe, fdr, blockBootstrap |
| 5b | 189 / 77 | -0.15 | 0.00 | -0.019 (-0.133 to 0.074) | -0.047 (-0.160 to 0.042) | costStress, forwardFolds, regimeSplit, oosSharpe, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 6 | 3 / 3 | 0.91 | 0.17 | 0.559 (0.397 to 0.641) | n/a | minTrades, minYears, minRegimes, regimeSplit |
| 7 | 348 / 124 | -0.79 | 0.00 | -0.046 (-0.108 to 0.011) | control: -0.117 to -0.000 | costStress, regimeSplit, matchedControl, expectancyCi, pbo, blockBootstrap, pinAudit, intradayQuoteFreshness |
| 8a | 309 / 131 | -0.19 | 0.00 | -0.017 (-0.084 to 0.047) | control: -0.068 to 0.063 | costStress, eventWidening, matchedControl, expectancyCi, placeboDateTest, looShockStress |
| 8b | 282 / 121 | -0.56 | 0.00 | -0.055 (-0.111 to 0.006) | control: -0.073 to 0.036 | costStress, eventWidening, matchedControl, expectancyCi, looShockStress |
| 10a | 72 / 31 | -0.34 | 0.00 | -0.273 (-0.716 to 0.194) | -0.300 (-0.671 to 0.137) | costStress, forwardFolds, regimeSplit, oosSharpe, cvar95, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10b | 56 / 30 | -0.38 | 0.00 | -0.237 (-0.644 to 0.202) | -0.354 (-0.703 to 0.039) | costStress, minTrades, forwardFolds, regimeSplit, oosSharpe, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10c | 232 / 91 | -0.60 | 0.00 | -0.290 (-0.570 to 0.017) | -0.051 (-0.293 to 0.222) | costStress, forwardFolds, regimeSplit, oosSharpe, oosMaxDrawdown, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10d | 118 / 50 | -0.03 | 0.00 | -0.008 (-0.169 to 0.159) | -0.083 (-0.264 to 0.090) | costStress, minRegimes, regimeSplit, oosSharpe, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10e | 143 / 55 | -0.24 | 0.00 | -0.048 (-0.248 to 0.127) | -0.077 (-0.266 to 0.090) | costStress, minRegimes, forwardFolds, regimeSplit, oosSharpe, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10f | 185 / 74 | 0.13 | 0.00 | 0.022 (-0.125 to 0.144) | 0.009 (-0.133 to 0.133) | oosSharpe, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10g | 161 / 77 | -0.02 | 0.00 | -0.003 (-0.096 to 0.083) | 0.068 (-0.023 to 0.152) | layer1Safety, costStress, oosSharpe, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10h | 168 / 66 | 0.50 | 0.02 | 0.306 (-0.158 to 0.761) | -0.206 (-0.647 to 0.219) | minRegimes, regimeSplit, oosSharpe, cvar95, deflatedSharpe, fdr, neighbours |
| 10i | 208 / 83 | -0.32 | 0.00 | -0.133 (-0.465 to 0.207) | -0.479 (-0.807 to -0.139) | costStress, regimeSplit, oosSharpe, oosMaxDrawdown, cvar95, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10j | 193 / 83 | -0.03 | 0.00 | -0.012 (-0.237 to 0.204) | -0.459 (-0.731 to -0.184) | costStress, forwardFolds, regimeSplit, oosSharpe, cvar95, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10k | 275 / 114 | 0.02 | 0.00 | 0.008 (-0.245 to 0.255) | -0.061 (-0.286 to 0.170) | costStress, regimeSplit, oosSharpe, cvar95, expectancyCi, deflatedSharpe, fdr, neighbours, blockBootstrap |
| 10l | 115 / 48 | 0.56 | 0.03 | 0.295 (-0.047 to 0.680) | 0.171 (-0.160 to 0.552) | minRegimes, regimeSplit, expectancyCi, deflatedSharpe, fdr |
| 9a | 304 / 132 | 0.29 | 0.00 | 0.115 (-0.171 to 0.420) | control: -0.203 to 0.360 | matchedControl, oosMaxDrawdown, cvar95, expectancyCi, deflatedSharpe, blockBootstrap, pinAudit, intradayQuoteFreshness |
| 9b | 1931 / 784 | -0.56 | 0.00 | -0.059 (-0.138 to 0.020) | control: 0.019 to 0.176 | costStress, regimeSplit, oosMaxDrawdown, expectancyCi, deflatedSharpe, blockBootstrap, pinAudit, intradayQuoteFreshness |
| 9c | 480 / 175 | -0.24 | 0.00 | -0.060 (-0.234 to 0.129) | control: -0.132 to 0.228 | costStress, matchedControl, oosMaxDrawdown, expectancyCi, deflatedSharpe, pbo, blockBootstrap, pinAudit, intradayQuoteFreshness |
| 9d | 4481 / 1734 | -1.04 | 0.00 | -0.161 (-0.281 to -0.034) | control: -0.042 to 0.193 | costStress, matchedControl, oosMaxDrawdown, cvar95, expectancyCi, deflatedSharpe, blockBootstrap, pinAudit, intradayQuoteFreshness |

The p-value and q-value of test 6 have no meaning: with 3 wins the bootstrap has no spread.

## Variants

| Rule | Variant | Trades: all / held back | Net before | Net held back | Held back, 2x costs |
| --- | --- | --- | --- | --- | --- |
| 1 | VIX 18 | 831 / 355 | +2.1% | +1.2% | -6.2% |
| 1 | VIX 25 | 868 / 371 | +3.9% | -5.0% | -10.2% |
| 1 | hold to expiry | 393 / 163 | -12.1% | +4.4% | +0.7% |
| 1 | close on label change | 1343 / 601 | -25.8% | -1.6% | -14.9% |
| 2 | 3 closes above | 53 / 16 | +1.0% | +5.2% | +4.5% |
| 2 | level 0.95 | 136 / 54 | +1.4% | -1.3% | -2.9% |
| 2 | no ratio exit | 107 / 43 | +6.6% | +5.9% | +4.0% |
| 2 | 0.60/0.30 delta | 188 / 70 | -4.7% | +2.6% | +0.0% |
| 3 | back above 10% | 28 / 12 | +1.0% | +0.1% | -0.2% |
| 3 | under 15% | 48 / 19 | +3.5% | +1.9% | +1.5% |
| 3 | under 5% | 12 / 4 | +0.4% | -0.7% | -0.8% |
| 3 | 75 DTE | 23 / 9 | +1.9% | +1.7% | +1.4% |
| 4 | 63 sessions | 163 / 67 | -0.3% | +7.6% | +5.2% |
| 4 | 252 sessions | 162 / 66 | -2.6% | +1.8% | -0.6% |
| 4 | 50% target | 163 / 66 | -1.6% | +3.3% | +0.9% |
| 4 | 0.60/0.30 delta | 163 / 65 | -2.1% | +1.5% | -0.6% |
| 5a | 1.0 x volatility | 355 / 153 | +2.5% | +17.4% | +11.0% |
| 5a | 2.0 x volatility | 152 / 64 | -6.0% | +0.4% | -2.0% |
| 5b | 1.0 x volatility | 408 / 169 | +5.5% | -0.0% | -1.6% |
| 5b | 2.0 x volatility | 164 / 68 | +1.1% | -2.5% | -3.4% |
| 6 | ratio 0.75 | 5 / 4 | +0.6% | +1.2% | +0.6% |
| 6 | ratio 0.55 | 2 / 2 | +0.0% | +1.0% | +0.6% |
| 6 | fall 5% | 5 / 2 | +1.2% | +1.0% | +0.6% |
| 6 | hold 63 sessions | 3 / 3 | +0.0% | +1.1% | +0.3% |
| 7 | ratio 1.25 | 518 / 201 | -10.9% | -10.2% | -12.7% |
| 7 | ratio 2.0 | 149 / 52 | -3.9% | -4.1% | -4.8% |
| 7 | 1.5 x expected move | 213 / 89 | -4.5% | +1.0% | +0.1% |
| 7 | 2% wings | 262 / 105 | -6.5% | -2.8% | -3.4% |
| 8a | 1.5 x expected move | 293 / 131 | -9.7% | -0.6% | -2.9% |
| 8b | 3 sessions before | 309 / 132 | -11.0% | -3.3% | -5.2% |
| 8b | 10 sessions before | 222 / 92 | -1.3% | -3.5% | -4.8% |
| 9a | 0.3% wide | 445 / 190 | +59.8% | +5.1% | -12.9% |
| 9a | 1.0% wide | 445 / 190 | +75.5% | +31.7% | +22.8% |
| 9b | 0.3% wide | 2976 / 1236 | -320.6% | -77.4% | -195.7% |
| 9b | 1.0% wide | 2976 / 1236 | -303.1% | -10.3% | -75.2% |
| 9c | 0.3% wide | 619 / 241 | -93.6% | -18.4% | -45.7% |
| 9c | 1.0% wide | 619 / 241 | -93.2% | +4.1% | -15.1% |
| 9d | 0.3% wide | 8954 / 3466 | -2345.4% | -433.0% | -1097.5% |
| 9d | 1.0% wide | 8954 / 3466 | -2260.2% | -102.7% | -728.8% |

## Diagnostic runs, no effect on a verdict

| Rule | Diagnostic | Trades | Net before | Net held back | Held back, 2x costs |
| --- | --- | --- | --- | --- | --- |
| 5a | entry at the signal close | 252 | +9.1% | +4.8% | +0.6% |
| 5b | entry at the signal close | 280 | +5.1% | -0.9% | -2.6% |
| 9a | low volatility factor | 445 | +91.1% | +25.0% | +11.0% |
| 9a | high volatility factor | 445 | +25.6% | +4.2% | -8.4% |
| 9b | low volatility factor | 2976 | -289.2% | +1.2% | -94.6% |
| 9b | high volatility factor | 2976 | -351.2% | -86.1% | -169.8% |
| 9c | low volatility factor | 619 | -79.4% | +0.1% | -25.8% |
| 9c | high volatility factor | 619 | -99.6% | -16.4% | -36.2% |
| 9d | low volatility factor | 8954 | -2122.9% | +180.0% | -589.4% |
| 9d | high volatility factor | 8954 | -2575.4% | -696.2% | -1202.9% |

## First run and final run

The first run (`217abfae8`) had the bugs that amendment 1 lists. The fixes came before the author read a result.

Both runs used these commits before a rebase onto a newer base branch (`217abfae8` was `e5870e32d`, `eee3473a8` was `37a88fb94`). The study files are identical.

| Rule | First run, held back | Final run, held back | First run, all years | Final run, all years | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | -0.4% | +0.8% | +0.4% | +2.9% | unchanged |
| 2 | +3.9% | +3.9% | +1.4% | +1.4% | unchanged |
| 3 | +1.5% | +0.7% | +2.9% | +1.1% | unchanged |
| 4 | +3.5% | +3.5% | +0.6% | +0.6% | unchanged |
| 5a | +5.8% | +5.1% | +11.6% | +10.5% | unchanged |
| 5b | -1.3% | -1.5% | +2.2% | +1.9% | unchanged |
| 6 | +1.7% | +1.7% | +1.7% | +1.7% | unchanged |
| 7 | -5.7% | -5.7% | -18.5% | -18.7% | unchanged |
| 8a | -2.2% | -2.2% | -14.1% | -13.9% | unchanged |
| 8b | -6.6% | -6.6% | -15.5% | -15.1% | unchanged |
| 10a | -8.5% | -8.5% | -19.7% | -19.6% | unchanged |
| 10b | -7.1% | -7.1% | -14.3% | -14.2% | unchanged |
| 10c | -26.4% | -26.4% | -78.7% | -77.8% | unchanged |
| 10d | -0.4% | -0.4% | +6.5% | +6.5% | unchanged |
| 10e | -2.6% | -2.6% | -2.4% | -2.4% | unchanged |
| 10f | +1.6% | +1.6% | -1.2% | -0.9% | unchanged |
| 10g | -0.3% | -0.2% | -8.0% | -5.5% | unchanged |
| 10h | +20.2% | +20.2% | +32.8% | +32.8% | unchanged |
| 10i | -11.1% | -11.1% | -19.6% | -19.7% | unchanged |
| 10j | -1.2% | -1.0% | -25.9% | -23.2% | unchanged |
| 10k | +1.3% | +1.0% | +1.8% | +1.6% | unchanged |
| 10l | +14.2% | +14.2% | +17.7% | +17.7% | unchanged |
| 9a | +15.2% | +15.2% | +75.0% | +75.0% | unchanged |
| 9b | -46.0% | -46.0% | -366.6% | -366.6% | unchanged |
| 9c | -10.6% | -10.6% | -104.2% | -104.2% | unchanged |
| 9d | -279.2% | -279.2% | -2624.6% | -2624.6% | unchanged |

## Known limits of the final run

- At expiry, every leg in the money pays its last half-spread. A few spreads that expire at their full width therefore lose more than the planned maximum. The largest case is 2.19% of the account (10g, SPY, opened 2008-10-13). It fails the maximum-loss check of 10g, which also fails on its net result. No verdict depends on it.
- Expiring options against the close: median gap 0.001% to 0.002% of the price over 85,307 quotes; 63 of them differ by more than 1%.
- The active owner market notes (25 on the run day) had no effect on a rule.

## Run it again

See the header of [run.py](run.py). The quote archive, bars and stored intraday data stay outside the repository.
