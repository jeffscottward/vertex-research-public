# Failed break of a session level on Nasdaq-100 futures (NQ): pre-registered study

Status: rules frozen 2026-12-23, before any run of these rules on Vertex data (card `vertex-qliquidity-orderbook-signal`).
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

Prices are joined over contract rolls by the difference of the two contracts' RTH closes on the roll day, only for the
bias gate.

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
| In-sample | first session with a full history (about 2025-01) to 2025-12-31 | graded |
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

Pending. Written after the first run; the rules above do not change.
