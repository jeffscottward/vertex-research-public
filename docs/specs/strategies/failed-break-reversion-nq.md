# Failed break of a session level on Nasdaq-100 futures (NQ): pre-registered study

Status: **NO EDGE** (2026-12-23, see [Results](#results)). The rules were frozen on the same day before any run (card `vertex-qliquidity-orderbook-signal`).
Research only: no order, no draft, no arming, no risk setting. A result here does not authorize a trade.

## Source

- An Instagram reel ([DhRxvb-gzXw](https://www.instagram.com/reel/DhRxvb-gzXw/)) that advertises "QLiquidity", a paid
  automated system of the vendor QuantVue. The transcript and two frames are the only evidence. Nothing was bought.
- The vendor states that its entry logic is proprietary. This study rebuilds the public description. It is not the
  vendor's system, and a result here says nothing certain about the vendor's results.

What the reel shows (vendor claims, not verified):

| Item | Claim |
| --- | --- |
| Market and session | NQ, 09:35-16:55 New York, one position at a time |
| Level | "Session highs and lows where resting orders cluster" |
| Signal | "Price pushes through, finds no follow-through, and closes back inside"; entry on a closed candle |
| Bias | "Only sweeps that resolve with the daily bias are taken"; the bias gate is listed as optional |
| Exit | Volatility-sized bracket, hold-time ceiling, flat at the end of the New York session |
| Discipline | One level, one trade; skips US holidays and half-days |
| Example | 2026-06-29: the morning low 29,273.75 swept at 10:15:34, long 29,381.50 at 10:20, target hit at 12:16 for +503.2 points net |

## Terms

- **Regular hours (RTH):** 09:30-16:00 New York. **Overnight:** 18:00 of the previous evening to 09:30.
- **Sweep:** price trades at least one tick (0.25) beyond a level.
- **Failed break:** a sweep, then a confirmation candle that closes back inside the level.
- **D:** the mean RTH high-low range of the 14 sessions before today, in points. It sizes the bracket.
- **R:** the distance from the entry to the stop, in points.
- **Wall:** a resting order-book level much larger than the usual level size.

## Corrections before the first NQ run

A design review on 2026-12-23 found places where the text was open or the code did not match it. They were settled before
any NQ bar was tested. The QQQ proxy had already run once at that time: it lost money before and after costs. None of the
points below was chosen from that result, and the proxy was run again afterwards.

1. "Previous RTH" and D never use an NYSE holiday, although NQ trades until 13:00 on most of them. Half-days count.
2. A session high or low that was swept is used up at that price, also after 16:00, when the RTH extreme no longer moves.
3. The grade is NO EDGE as soon as a mean is 0 or lower. A positive mean with fewer than 100 trades is NOT PROVEN.
4. The wall filter splits the primary trades of the recorded sessions. Each group needs 100 trades for a verdict.
5. The gate comparison leaves out sessions in which the gate has no value (fewer than 20 or 6 sessions of history).
6. The QQQ proxy gives its last signal at 15:30.
7. The study ends on 2026-12-22 in code. The primary result is also given without 2026-06-29, the vendor's example.
8. "Out-of-sample" is a weak claim here: nothing was fitted on the first window, so the two windows are two periods of
   history. Only sessions after 2026-12-23 are a true forward test.

## Knowledge-base record

Method questions go to the trading knowledge bases (owner rule 2026-11-14). One neutral question with six parts went to
ten knowledge bases on 2026-12-23. Answers are stored on the rig in `~/Documents/reports/vertex-qliquidity/kb/`.

| Question | What the sources support | Decision |
| --- | --- | --- |
| Level | Raschke, "Turtle Soup" (*Street Smarts*, ch. 4): the old extreme must be some time old before it is swept. No source ranks the intraday levels. | Test each level set by itself and all together. A developing session extreme must be at least 15 minutes old. |
| Confirmation | Cimitan: fade at the close of the candle that ends the stop run. | Close back inside, on 1-, 5- and 15-minute candles. |
| Stop | Raschke: one tick beyond the sweep extreme. Hoffmann: just beyond the large resting order. A volatility stop is the vendor's description. | Primary: volatility bracket. Variant: stop beyond the sweep extreme. |
| Bias | DeltaTrend: a filter chosen because it looks good needs its own validation. Quant Markov: 12-month trend persistence. | Bias is a variant, never the primary, with three fixed definitions. |
| Order-book wall | DeltaTrend: a heatmap makes the view explicit but does not show an edge. No source gives a tested threshold. | Test the filter; claim nothing without enough trades. |
| Validation | Valentini: 100-200 samples and out-of-sample data. Not-a-lil-Fish: a mechanical sweep-and-reclaim model had no surviving variant (median trade −0.175 R). | At least 100 trades per graded window; out-of-sample window; costs; a day-block bootstrap. |

## Rules (frozen)

Basis: **V** stated in the reel; **K** from a knowledge base; **A** a Vertex assumption.

| # | Rule | Basis |
| --- | --- | --- |
| 1 | Instrument: the front NQ contract, 1-minute IBKR TRADES bars, all hours. The front contract of a session is the one with the most RTH volume in the previous session. All levels of a session come from that one contract. | A |
| 2 | Levels: `PDH`/`PDL` previous RTH high and low; `ONH`/`ONL` overnight high and low; `SH`/`SL` the high and low of today's RTH so far, where the extreme was printed at least 15 minutes before the sweep candle starts. | V ("session highs and lows"), K (age) |
| 3 | Candles of 5 minutes on the clock. A break starts on the first candle that trades beyond the level. The break fails when that candle or one of the next 2 candles closes back inside (below a high, above a low). With no such close the level is used up. | V, A (3 candles) |
| 4 | One level, one trade: a level is used up after its first signal. A new session extreme makes a new `SH`/`SL` level once it is 15 minutes old. `SH`/`SL` levels must be used from 09:45. | V |
| 5 | A failed break of a high gives a short, of a low gives a long. If one candle confirms several levels on the same side, that is one signal. If it confirms both sides, there is no signal. | A |
| 6 | Candles that close from 09:35 to 16:25 can give a signal. Entry at the open of the next 1-minute bar. | V, A |
| 7 | One position at a time. A signal while a position is open uses up its level and is not traded. | V |
| 8 | Bracket: stop 0.25 D and target 0.50 D from the entry price. | V (volatility-sized), A (multiples) |
| 9 | Hold limit 120 minutes. Flat at 16:55. On each 1-minute bar the stop is checked before the target. | V (limit exists), A (120) |
| 10 | Skipped: US market holidays, half-days, and sessions with fewer than 380 of the 390 RTH minutes. | V |
| 11 | No bias gate and no order-book filter in the primary run. | V (optional) |

### Costs

Per contract and round trip, in NQ points ($20 per point):

- Commission and fees 0.225 point ($4.50).
- Entry 0.50 point against the trade: half of the spread that Vertex recorded (median 0.75 point, RTH, 4 sessions
  between 2026-12-16 and 2026-12-22; the recorder was off on 2026-12-17) plus slippage.
- Stop, hold-limit and session-end exits 0.50 point against the trade; a stop that opens beyond its price fills at that
  open. A target needs a trade 1 tick beyond its price and has no slippage.
- Stress run: all three amounts doubled.

### Variants (all are run and all are reported)

One change at a time from the primary:

| Family | Values |
| --- | --- |
| Level set | only `PDH/PDL`; only `ONH/ONL`; only `SH/SL` |
| Candle | 1 minute; 15 minutes |
| Bias gate | `sma20`: long only when the previous RTH close is above the mean of the last 20 RTH closes, short only below. `prevday`: long only after a session that closed above its open, short only after one below. `mom5`: the sign of the last 5-session change of the RTH close. |
| Bracket | 0.15 D / 0.30 D; 0.25 D / 1.00 D (near the reel example); stop 0.02 D beyond the sweep extreme with a 2 R target |
| Hold limit | 60 minutes; 240 minutes; none (session end) |
| Diagnostics, not tradable | no costs; the same entries in the opposite direction; doubled costs |

Prices are joined over contract rolls by the difference of the two contracts' RTH closes on the last session before the roll, only
for the bias gate.

### Order-book filter

- Data: `flow_book_snapshots`, NQ, one snapshot about every 5 seconds. Vertex deletes rows after 7 days, so the whole
  history is 2026-12-16 to 2026-12-22 when the study starts. A copy is on the rig.
- **Limit of the data:** the book holds the best 10 price levels per side. For NQ that reaches 2.25 points from the best
  price. It is price-level data (L2), not the order-by-order book (MBO) that the vendor says it uses. In the reel example
  the wall sat about 20 points below the sweep low. The Vertex book cannot see such a wall before price is next to it.
- Rule: in the 1-minute bar that made the sweep extreme, at least 2 snapshots show, on the swept side, a level of at
  least 3 times the median level size of that session so far. For a long the bid side counts, for a short the ask side.
- The result is given with its exact dates and trade count. With fewer than 100 trades the verdict is **not proven**,
  whatever the numbers are.

## Windows

| Window | Sessions | Role |
| --- | --- | --- |
| In-sample | first session with a full history (2024-12-20) to 2025-12-31 | graded |
| Out-of-sample | 2026-01-02 to 2026-12-22 | graded |
| Long proxy check | QQQ 5-minute RTH bars 2005 to 2026-11-06; levels `PDH/PDL` and `SH/SL`; flat at 16:00 | reported |

The proxy uses the ratio NDX close / QQQ close of the previous session to express NQ costs in QQQ prices. Overnight levels
do not exist in that file.

## Pass/fail rule

Statistic: mean net points per trade, with a 95% interval from 10,000 day-block bootstrap samples (seed 7).

- **EDGE**: the lower end of the interval is above 0 in both graded windows, with at least 100 trades in each.
- **WEAK**: the mean is above 0 in both windows, but an interval includes 0.
- **NO EDGE**: the mean is 0 or lower in a graded window.
- A variant that looks better than the primary is a hypothesis. It gets the same grade, and the report states how many
  variants were run. The chance that one of them passes by luck rises with that count.
- The bias gate "helps" only when the gated trades beat the trades that the gate removed, in both windows, with an
  interval of the difference above 0.

## Options expression

Owner rule: a new Vertex position is a defined-risk option structure, never a futures order. This study grades the signal
on futures prices only. Vertex stores no history of same-day QQQ option quotes, so an option result is not claimed. If the
signal is NO EDGE on futures, an option form that adds spread and time decay does not repair it.

## Results

Run on 2026-12-23 at the rules above. **Verdict: NO EDGE.** Fading failed breaks lost money on average in both periods, also
without costs. No version of the rule reached EDGE.

![Mean result per trade with 95% intervals for every version of the rule, 2025 and 2026](./failed-break-reversion-nq-results.svg)

Data: 497 NQ sessions from 2024-12-20 to 2026-12-22; five half-days skipped, no trading day missing. The first run lacked
three Mondays, because IBKR moves a one-week request around holidays. The days were fetched, the program now stops on such a
hole, and the study ran again. The grade of the primary rule was the same in both runs. One other grade
changed: "only previous-day levels" went from NO EDGE to WEAK.

### NQ, points per trade after costs (95% interval)

| Version | 2024-12-20 to 2025-12-31 | 2026-01-02 to 2026-12-22 | Grade |
| --- | --- | --- | --- |
| Primary rule | 591 trades, −4.72 [−11.81, 2.67] | 534 trades, −9.18 [−18.43, 0.55] | NO EDGE |
| Bias gate `sma20` | 308 trades, −4.20 [−13.23, 5.51] | 295 trades, −4.84 [−17.24, 8.68] | NO EDGE |
| Bias gate `prevday` | 353 trades, −6.29 [−14.88, 2.69] | 285 trades, −2.38 [−15.85, 12.47] | NO EDGE |
| Bias gate `mom5` | 306 trades, −3.40 [−12.36, 6.31] | 284 trades, −5.85 [−18.30, 7.23] | NO EDGE |
| Only previous-day levels | 116 trades, 0.70 [−14.40, 16.21] | 110 trades, 0.29 [−23.02, 23.53] | WEAK |
| Only overnight levels | 194 trades, −12.13 [−24.20, 0.40] | 182 trades, −14.61 [−32.34, 3.58] | NO EDGE |
| Only session levels | 441 trades, −5.97 [−13.35, 1.87] | 381 trades, −1.47 [−12.33, 10.11] | NO EDGE |
| 1-minute candle | 535 trades, −7.43 [−14.57, −0.06] | 472 trades, −4.08 [−13.80, 5.94] | NO EDGE |
| 15-minute candle | 541 trades, −0.02 [−8.33, 8.46] | 482 trades, −9.01 [−18.72, 1.52] | NO EDGE |
| Bracket 0.15 D / 0.30 D | 711 trades, −3.66 [−8.59, 1.32] | 645 trades, −0.99 [−7.22, 5.26] | NO EDGE |
| Bracket 0.25 D / 1.00 D | 568 trades, −4.19 [−12.05, 4.15] | 508 trades, −10.71 [−20.42, −0.25] | NO EDGE |
| Stop beyond the sweep extreme, 2 R | 789 trades, −1.59 [−6.13, 3.28] | 683 trades, −3.41 [−9.52, 2.83] | NO EDGE |
| Hold limit 60 minutes | 681 trades, −4.09 [−9.82, 1.78] | 597 trades, −0.93 [−8.89, 7.26] | NO EDGE |
| Hold limit 240 minutes | 541 trades, −5.46 [−13.79, 3.33] | 504 trades, −10.62 [−20.66, −0.11] | NO EDGE |
| No hold limit | 517 trades, −5.59 [−14.41, 3.80] | 490 trades, −11.02 [−22.01, 0.57] | NO EDGE |
| Diagnostic: no costs | 591 trades, −3.45 [−10.42, 3.89] | 534 trades, −8.30 [−17.54, 1.43] | NO EDGE |
| Diagnostic: costs doubled | 591 trades, −5.76 [−12.89, 1.60] | 535 trades, −10.84 [−19.91, −1.17] | NO EDGE |
| Diagnostic: opposite direction | 578 trades, −2.43 [−9.47, 4.68] | 522 trades, 0.10 [−9.33, 9.40] | NO EDGE |

One NQ point is $20 on NQ and $2 on MNQ. The primary rule won 39% of its trades in both periods.

- 15 tradable versions were run. One, "only previous-day levels", is WEAK: its two means are close to 0 and its intervals are
  wide. With 15 tries, one such row is expected by luck. It is not a candidate.
- The opposite direction (follow the break) also earns nothing. The pattern carries no usable direction at these costs.

### Bias gate

The gated versions lose less in 2026, but the gate itself shows no effect. The table splits the ungated trades into those that
the gate keeps and those that it removes.

| Gate | Period | Kept / removed trades | Mean kept / removed | 95% interval of the difference |
| --- | --- | --- | --- | --- |
| `sma20` | 2025 | 270 / 312 | −4.30 / −6.06 | [−11.90, 15.79] |
| `sma20` | 2026 | 259 / 275 | −8.61 / −9.71 | [−19.41, 21.23] |
| `prevday` | 2025 | 312 / 279 | −7.05 / −2.12 | [−18.51, 8.51] |
| `prevday` | 2026 | 256 / 278 | −9.02 / −9.32 | [−19.92, 20.19] |
| `mom5` | 2025 | 267 / 324 | −3.91 / −5.39 | [−11.94, 15.42] |
| `mom5` | 2026 | 255 / 279 | −7.37 / −10.83 | [−16.62, 23.45] |

Every interval contains 0. By the rule of this spec, no bias gate helps.

### Order-book wall filter: not proven

- Dates: 2026-12-16, 12-18, 12-21 and 12-22. The recorder was off on 12-17, and on 12-16 and 12-22 it covers part of the day.
- Count: 9 trades. 2 had a wall (mean 59.65 points), 6 had none (mean −18.91), and for 1 the book was not recorded.
- 9 trades say nothing about the filter. The rule needs 100 in each group. At about 2 trades per session, and with walls in about a
  quarter of them, that needs roughly 200 recorded sessions.
- The recorded book reaches 2.25 points from the best price and is not order-by-order, so it cannot repeat the vendor's
  method even with more days.

### The vendor's example

The IBKR bars confirm the prices of the example of 2026-06-29: the low of 10:15 is 29,273.75, and the last trade before 10:20 is
29,381.50. The rebuilt rule gives the same long at 10:20, through the overnight low 29,280.25. With the frozen bracket it earned
328.6 points. So the rebuild catches the advertised trade, and the same rule still loses over two years. Without that day the
2026 mean is −10.16 [−19.28, −0.53].

### QQQ check, 2004-12-21 to 2026-11-06

| Version | Trades | NQ points per trade (95% interval) |
| --- | --- | --- |
| Primary rule | 10,214 | −2.05 [−2.85, −1.25] |
| Bias gate `sma20` | 5,453 | −1.52 [−2.62, −0.40] |
| Bias gate `prevday` | 5,445 | −2.38 [−3.53, −1.23] |
| Bias gate `mom5` | 5,437 | −1.59 [−2.70, −0.47] |
| Primary rule, no costs | 10,124 | −0.81 [−1.63, −0.01] |

The mean was negative in every year from 2005 to 2026, and the whole interval is below 0. This check has no overnight levels.

### Live rule against study

The runner (`--live`) put the live tape rows of `flow_minutes` and the IBKR bars through the same rules and levels, for the 16 sessions since 2026-11-16 that
the tape recorded in full. Both gave the same 60 signals. 7 of 6,237 regular minutes had a different high, low or close.
The endpoint is stricter than this check: it leaves out the levels of a previous day with missing minutes. On these sessions
that rule would remove 4 of the 60 signals.

### What would change the verdict

- A longer order-book history with more price levels, best order by order, would be needed to test the wall idea. That data costs
  money, and the price-only result gives no reason to buy it.
- Sessions after 2026-12-23 are the first true forward test.
- An option structure on this signal is not proposed. It adds spread and time decay to a signal with no edge.
