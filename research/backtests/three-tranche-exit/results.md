# Results: three-part profit-taking exit

Final run 2026-12-31 with the code of commit `9086dc00e`. Research only; no live rule changes. Method: [design.md](design.md).

## Verdict

**Do not adopt the three-part exit, in either direction.** No cell passes the verdict that was fixed before the first run, with or without the break-even stop.

- Bullish calls: three parts earned +6.0 per $100 at risk; the current rule earned +19.6.
- Bearish puts and put spreads: every exit lost money.
- Splitting did not help: one exit at the medium target had a higher average and a smaller largest fall than three parts in all four cells.
- The three-part exit lowered the largest fall by 41% to 56% against the current rule. In the bullish cells it gave up more return than that is worth under the fixed test.
  In the bearish cells it lost less than the current rule on average, but it still lost money.

The bullish result depends on the fill method. When a position is checked once a day at the close and sold at the bid, three parts on breakout calls earned +16.0 against
+19.6 for the current rule, with a third of its largest fall, and would pass. On call spreads only the version with the break-even stop would pass. The scheduled control entries do not pass with this fill. One exit at the medium target was again at least as good on average.
This was seen after the fact, so it is an idea to test, not a pass.

## Main entries (20-day breakout), entries 2017-2025

**Bullish, call: 262 test trades. Targets +10%, +60%, +130%; hit in calibration 78%, 50%, 28%; hit in the test 86%, 61%, 36%.**

| Exit | Average per $100 at risk (90% interval) | Wins | Against (e) (90% interval) | Total gain / largest fall, points |
| --- | --- | --- | --- | --- |
| (a) three parts | +6.0 (−3.5 to +15.1) | 55% | −13.5 (−28.5 to +1.6) | +32 / 24 |
| (b) three parts, break-even stop after part 2 | +5.7 (−3.1 to +14.2) | 63% | −13.8 (−29.8 to +2.4) | +30 / 24 |
| (c) all out at the medium target | +7.9 (−1.9 to +17.3) | 62% | −11.7 (−27.4 to +5.0) | +41 / 21 |
| (d) half at the first target, runner with break-even stop | +8.4 (+0.2 to +16.5) | 53% | −11.1 (−26.0 to +4.3) | +44 / 22 |
| (e) current rule, no target | +19.6 (−2.7 to +40.7) | 41% | – | +103 / 55 |

**Bullish, call spread: 262 test trades. Targets +10%, +60%, +95%; hit in calibration 80%, 51%, 31%; hit in the test 86%, 62%, 40%.**

| Exit | Average per $100 at risk (90% interval) | Wins | Against (e) (90% interval) | Total gain / largest fall, points |
| --- | --- | --- | --- | --- |
| (a) three parts | +4.3 (−4.7 to +13.0) | 57% | −4.9 (−12.6 to +3.2) | +22 / 30 |
| (b) three parts, break-even stop after part 2 | +4.1 (−4.5 to +12.4) | 62% | −5.0 (−13.4 to +3.6) | +21 / 29 |
| (c) all out at the medium target | +7.1 (−3.4 to +17.1) | 62% | −2.0 (−9.6 to +6.2) | +37 / 27 |
| (d) half at the first target, runner with break-even stop | +2.4 (−3.3 to +7.8) | 59% | −6.7 (−18.2 to +5.4) | +12 / 18 |
| (e) current rule, no target | +9.1 (−7.0 to +24.8) | 50% | – | +48 / 51 |

**Bearish, put: 114 test trades. Targets +10%, +25%, +75%; hit in calibration 66%, 53%, 28%; hit in the test 74%, 65%, 38%.**

| Exit | Average per $100 at risk (90% interval) | Wins | Against (e) (90% interval) | Total gain / largest fall, points |
| --- | --- | --- | --- | --- |
| (a) three parts | −20.9 (−33.7 to −10.2) | 41% | +3.4 (−30.4 to +34.6) | −48 / 48 |
| (b) three parts, break-even stop after part 2 | −18.1 (−30.2 to −7.8) | 62% | +6.3 (−29.2 to +39.1) | −41 / 41 |
| (c) all out at the medium target | −17.3 (−29.5 to −6.9) | 65% | +7.1 (−29.4 to +40.4) | −39 / 39 |
| (d) half at the first target, runner with break-even stop | −16.8 (−30.9 to −3.8) | 38% | +7.6 (−24.1 to +35.9) | −38 / 50 |
| (e) current rule, no target | −24.4 (−61.9 to +14.6) | 20% | – | −56 / 105 |

**Bearish, put spread: 114 test trades. Targets +10%, +20%, +80%; hit in calibration 62%, 53%, 30%; hit in the test 75%, 68%, 33%.**

| Exit | Average per $100 at risk (90% interval) | Wins | Against (e) (90% interval) | Total gain / largest fall, points |
| --- | --- | --- | --- | --- |
| (a) three parts | −22.0 (−34.5 to −11.3) | 36% | +14.8 (−4.3 to +33.9) | −50 / 50 |
| (b) three parts, break-even stop after part 2 | −18.8 (−29.2 to −10.2) | 65% | +17.9 (−4.2 to +40.0) | −43 / 43 |
| (c) all out at the medium target | −17.2 (−28.2 to −7.8) | 68% | +19.6 (−3.2 to +42.3) | −39 / 39 |
| (d) half at the first target, runner with break-even stop | −20.8 (−30.3 to −12.4) | 33% | +16.0 (−5.7 to +37.4) | −47 / 47 |
| (e) current rule, no target | −36.8 (−62.3 to −11.3) | 23% | – | −84 / 89 |

"Points" are points of starting account value with 2% at risk per trade, without compounding.

The numbers behind the "less risk" and "both halves" checks (halves split at entries from 2021-07-01):

| Cell | Exit | Largest fall / that of (e) (90% interval) | Against (e), first half | Against (e), second half | Most trades open at once |
| --- | --- | --- | --- | --- | --- |
| Bullish, call | (a) | 0.44 (0.31 to 0.66) | −27.8 | +6.2 | 9 (current rule 10) |
| Bullish, call | (b) | 0.43 (0.28 to 0.63) | −28.8 | +6.9 | 9 (current rule 10) |
| Bullish, call spread | (a) | 0.59 (0.46 to 0.78) | −11.3 | +4.1 | 8 (current rule 10) |
| Bullish, call spread | (b) | 0.56 (0.42 to 0.77) | −11.2 | +3.5 | 8 (current rule 10) |
| Bearish, put | (a) | 0.46 (0.31 to 0.75) | +3.6 | +3.3 | 6 (current rule 9) |
| Bearish, put | (b) | 0.39 (0.26 to 0.69) | +8.1 | +4.9 | 6 (current rule 9) |
| Bearish, put spread | (a) | 0.56 (0.38 to 0.82) | +35.9 | −1.7 | 6 (current rule 9) |
| Bearish, put spread | (b) | 0.48 (0.30 to 0.77) | +42.1 | −0.9 | 6 (current rule 9) |

Each open trade had 2% of the starting account at risk, so up to 20% was at risk at one time.

## Control entries (every 10th session, no signal), average per $100 at risk

| Cell (641 or 640 trades) | (a) | (b) | (c) | (d) | (e) |
| --- | --- | --- | --- | --- | --- |
| Bullish, call | +5.2 | +4.8 | +5.9 | +4.2 | +22.3 |
| Bullish, call spread | +3.4 | +3.5 | +6.0 | +0.7 | +9.6 |
| Bearish, put | −27.4 | −25.8 | −28.0 | −20.1 | −26.0 |
| Bearish, put spread | −25.4 | −24.3 | −27.6 | −22.7 | −29.4 |

All results in the control set are "do not adopt", in the main case and in every sensitivity run.

## Sensitivity runs, average per $100 at risk

| Bullish, call | (a) | (b) | (c) | (d) | (e) | Result it would give for (a) / (b) |
| --- | --- | --- | --- | --- | --- | --- |
| One sell check at the close: sold at the bid when at or above the target | +16.0 | +15.5 | +17.2 | +15.2 | +19.6 | adopt for a paper test / adopt for a paper test |
| Same, sold at the next quoted close | +17.0 | +16.5 | +18.8 | +16.2 | +19.6 | adopt for a paper test / adopt for a paper test |
| Break-even stop filled one session later | +6.0 | +6.0 | +7.9 | +8.9 | +19.6 | do not adopt / do not adopt |
| Open parts at expiry paid at least intrinsic value | +6.3 | +5.9 | +8.0 | +9.1 | +21.8 | do not adopt / do not adopt |
| Targets 25% lower | +3.5 | +3.2 | +5.8 | +7.1 | +19.6 | do not adopt / do not adopt |
| Targets 25% higher | +7.7 | +7.6 | +9.2 | +8.2 | +19.6 | do not adopt / do not adopt |
| Medium target at the best calibration mean | +7.7 | +7.7 | +12.8 | +8.4 | +19.6 | do not adopt / do not adopt |
| Doubled bid/ask spreads | +4.8 | +4.8 | +7.0 | +5.9 | +16.4 | part of the main verdict |

| Bullish, call spread | (a) | (b) | (c) | (d) | (e) | Result it would give for (a) / (b) |
| --- | --- | --- | --- | --- | --- | --- |
| One sell check at the close: sold at the bid when at or above the target | +9.3 | +9.0 | +11.6 | +6.5 | +9.1 | simpler exit preferred / adopt for a paper test |
| Same, sold at the next quoted close | +9.8 | +9.4 | +11.5 | +7.3 | +9.1 | simpler exit preferred / adopt for a paper test |
| Break-even stop filled one session later | +4.3 | +4.5 | +7.1 | +3.7 | +9.1 | do not adopt / do not adopt |
| Open parts at expiry paid at least intrinsic value | +5.1 | +4.9 | +7.2 | +4.9 | +16.9 | do not adopt / do not adopt |
| Targets 25% lower | +2.4 | +3.0 | +5.0 | +0.8 | +9.1 | do not adopt / do not adopt |
| Targets 25% higher | +4.9 | +5.0 | +7.7 | +1.7 | +9.1 | do not adopt / do not adopt |
| Medium target at the best calibration mean | +5.1 | +5.2 | +9.5 | +2.4 | +9.1 | do not adopt / do not adopt |
| Doubled bid/ask spreads | +0.1 | −0.4 | +2.9 | −3.2 | −0.2 | part of the main verdict |

In both bearish cells every run gives "do not adopt" for (a) and (b), and every average is below 0.

## Why three parts do not beat one good target

Without a moved stop, the average of (a) is exactly the average of three single-target exits (checked to 1e-16). For bullish calls, the first target is hit most often and costs the most: selling everything at +10% won
86% of the bullish call trades and still lost 3.4 per $100, because the few losers lose almost everything and the winners are cut at +10%.

## Position size

Median maximum loss of three contracts or spreads → account that the 2% cap needs. Quotes from 2024-10-20 to 2025-10-20.

| Fund | Call | Call spread | Put | Put spread |
| --- | --- | --- | --- | --- |
| SPY | $3,362 → $168,000 | $2,074 → $104,000 | $3,788 → $189,000 | $1,690 → $84,000 |
| QQQ | $4,322 → $216,000 | $2,395 → $120,000 | $4,619 → $231,000 | $2,050 → $102,000 |
| IWM | $1,958 → $98,000 | $1,100 → $55,000 | $2,247 → $112,000 | $1,165 → $58,000 |

## Data and limits

- 5,929 trades built from 6,886 attempts. Drops: 418 without quotes on the entry day, 210 without a monthly expiry in 30-60 days, 268 without a usable delta (mostly 2008-2010),
  60 that expire after the data end, 1 with too many missing quotes.
- Only bullish call spreads had a level with an 80% hit rate in calibration. The other cells use +10%, the lowest level, as the first target. It was hit 62% to 78% of the time in calibration.
- End-of-day quotes only. Targets that are touched only inside the day are missed.
- Three index funds. No single stocks.
- The current rule sells at the closing bid on expiry day, which is often far below fair value. With at least intrinsic value at expiry it does better: in the bullish cells three parts fall further behind, in the bearish cells their lead shrinks.
