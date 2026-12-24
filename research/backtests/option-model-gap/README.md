# Option model gap: do large gaps earn money after costs?

Research only. No order, no account data. Card `vertex-option-model-gap-chain`, 2026-12-24. Method, inputs and the pass rule: [design](../../../docs/vertex-rebuild/designs/vertex-option-model-gap-chain/design.md).

![Mean result of all 18 variants on data A, at mid prices and after costs](../../../docs/vertex-rebuild/designs/vertex-option-model-gap-chain/result.png)

## Answer

**Not proven. No variant passes, so the options chain shows Model and Gap with the words "Not proven" and suggests no trade.**

- **Most gaps close on data A.** With the curve of the page (`local`), 81 % of the vertical gaps and 85 % of the butterfly gaps were at least half as small one trading day later. Data B has too few cases to confirm it (20 % of the vertical gaps, 11 trades).
- **The close does not pay.** One day later the vertical made +2.6 % of its maximum loss at mid prices and -26.6 % after bid, ask and commissions (494 trades). The butterfly made +4.9 % and -63.5 % (290 trades).
- **All six variants of the page's curve lose** after costs on data A, and every one with a trade loses on data B and in the cross-check.
- **With entry at the next run, two results of the other curves are above 0, on samples too small to use:** `quadratic` vertical, 10 days, on data A (+2.7 %, t = 0.2, 3 blocks; the median trade lost 23.5 %) and `quadratic` butterfly, 10 days, on data B (one trade).
- **Large gaps are rare.** The model price of the `local` curve lies inside bid and ask for 93 % of the contracts of data A. About 1 contract in 700 has a structure whose gap is larger than its cost.

The likely reason is an inference, not a measurement: a gap larger than the cost mostly marks a quote that is wrong or old for a moment. The quote moves back, and the wide market around it takes more than the move gives.

## What the samples can and cannot decide

|Sample|Dates|Symbols|Trading days with data|Decides|
|---|---|---|---|---|
|Data A|2026-11-11 to 2026-12-23|7 funds from the start; 24 funds and 98 stocks from 2026-12-07|30|1-day variants only|
|Data B|2025-04-08 to 05-02, 2026-05-01 to 05-29, 2026-08-03 to 08-28, 2026-10-14 to 11-06|SPY, AAPL, TSLA, KO, XOM, GME, F, NVDA|73|Nothing in practice: too few trades|
|Cross-check|2026-11-23 to 2026-12-22|The same 8|21|Not used for the decision|

- On data A the 1-day verticals of all three curves and the 1-day butterfly of `local` have enough trades. All four lose with a t-statistic of -7 or lower.
- The 5-day and 10-day variants need about 50 and 100 trading days. They are "too few", and that is no proof that they fail.
- DoltHub lists other strikes from day to day, so for most variants with trades on data B more than half of the exits have no quote. Data B can neither confirm nor refute the result. It has no rows for 2026-05-01, 05-13 and 05-14.

## Limits

- The Yahoo quotes are 15 minutes or more old when they are stored. Entry at the next run mostly avoids a trade on a price that is already gone (some runs of 2026-11-11 and 2026-12-17 are only 1 to 10 minutes apart), but the fill prices can still be wrong. The entry at the signal's own quotes (second table of each sample) is a best case. On data A it loses too, for every variant of the page's curve.
- The funds SPY, QQQ, DIA, IWM, GLD, SLV and USO can contain some live IBKR quotes in data A. The files do not mark them.
- Cash dividends before expiry are only in the forward price. Early assignment, exchange fees and the size behind a quote are not modelled.
- Every structure has a short leg, so entries near an earnings week and stocks without a date in the DoltHub earnings calendar are left out. A date that the calendar misses is not detected (FDX has none for December 2026). No 3x fund is in the data.
- A result is a share of the maximum loss of one structure ($10 to $2,000).
- The pass rule was made stricter after a first run on data A. The design names the changes. Two code reviews then corrected the test itself (holidays, late exits, half-dollar strikes); no verdict changed.

## Repeat the test

```bash
D=~/Documents/reports/vertex-option-model-gap
STORE=~/.local/share/vertex/option-chain
F=research/backtests/option-model-gap/fetch_dolthub.py
# All symbols of the store, by file name.
ls $STORE/2026-*/*/ | sed -n 's/-20[0-9-]*-calls.csv$//p' | sort -u > /tmp/symbols

# Public chains, about one hour; a rerun asks only for missing days. Then the earnings dates.
python3 $F --out $D/decide --workers 12 --range 2025-04-08:2025-05-02 --range 2026-05-01:2026-05-29 \
  --range 2026-08-03:2026-08-28 --range 2026-10-14:2026-11-06
python3 $F --out $D/check --workers 12 --range 2026-11-23:2026-12-22
python3 $F --out $D/all --earnings "$(tr - . < /tmp/symbols | paste -sd,),GME"

# One process per symbol; each output folder collects the files of its symbols.
run() { xargs -P 16 -I{} bun run research:option-model-gap trades "$@" \
  --earnings $D/all.earnings.csv --until 2026-12-23 --symbols {}; }
run --store $STORE --out $D/trades-a < /tmp/symbols
for S in decide check; do
  printf '%s\n' SPY AAPL TSLA KO XOM GME F NVDA | run --dolthub $D/$S --out $D/trades-$S
done
for S in a decide check; do
  bun run research:option-model-gap report --trades $D/trades-$S --name $S --out $D/result-$S.md
done
```

"Mean net", "Mean at mid" and t are over blocks of entry days as long as the holding period. "Gap halved" is the share of trades whose structure gap was at least half as small at the exit, among the trades with a model price for every leg at the exit. "Judged" and "flagged" count contracts that all three curves can price.

## Data A: stored Yahoo snapshots

Symbols: 129. Entry days: 2026-11-11 to 2026-12-23.

|Curve|Contracts judged|Model inside bid and ask|Flagged|Flagged share|
|---|---|---|---|---|
|quadratic|456249|74.0 %|5198|1.1 %|
|svi|456249|85.4 %|221|0.0 %|
|local|456249|92.8 %|659|0.1 %|

Entry at the next run (decides):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|1770|29|29|-24.0 %|-25.4 %|-10.3|13.4 %|2.3 %|18.0 %|0.8 %|78|not positive|
|quadratic|vertical|5|734|25|6|-14.5 %|-28.4 %|-2.0|34.1 %|11.5 %|36.7 %|3.8 %|220|too few|
|quadratic|vertical|10|411|20|3|2.7 %|-23.5 %|0.2|35.3 %|32.0 %|45.7 %|13.3 %|304|too few|
|quadratic|butterfly|1|60|17|17|-50.1 %|-53.2 %|-8.3|1.7 %|-4.0 %|47.7 %|1.6 %|4|too few|
|quadratic|butterfly|5|35|13|6|-67.8 %|-72.5 %|-9.9|5.7 %|-5.3 %|70.0 %|10.3 %|16|too few|
|quadratic|butterfly|10|21|10|3|-59.5 %|-79.2 %|-4.2|4.8 %|5.4 %|70.0 %|16.0 %|28|too few|
|svi|vertical|1|142|28|28|-22.5 %|-19.7 %|-7.4|15.5 %|-3.7 %|69.8 %|1.4 %|10|not positive|
|svi|vertical|5|102|22|6|-19.5 %|-22.1 %|-3.1|36.3 %|2.7 %|82.0 %|4.7 %|42|too few|
|svi|vertical|10|49|17|3|-18.9 %|-19.1 %|-2.8|38.8 %|6.7 %|78.7 %|16.9 %|81|too few|
|svi|butterfly|1|25|9|9|-50.6 %|-59.0 %|-4.9|0.0 %|3.0 %|78.3 %|3.8 %|1|too few|
|svi|butterfly|5|17|7|5|-55.8 %|-67.9 %|-3.5|5.9 %|4.9 %|93.3 %|0.0 %|10|too few|
|svi|butterfly|10|8|5|3|-41.3 %|-11.8 %|-1.4|12.5 %|60.3 %|71.4 %|11.1 %|18|too few|
|local|vertical|1|494|26|26|-26.6 %|-20.7 %|-7.9|10.1 %|2.6 %|81.3 %|1.0 %|16|not positive|
|local|vertical|5|318|22|6|-27.4 %|-26.6 %|-9.7|28.6 %|2.9 %|82.5 %|11.2 %|116|too few|
|local|vertical|10|155|17|3|-25.3 %|-17.4 %|-4.9|34.2 %|5.7 %|87.2 %|32.6 %|233|too few|
|local|butterfly|1|290|23|23|-63.5 %|-66.7 %|-16.5|0.0 %|4.9 %|84.9 %|0.3 %|4|not positive|
|local|butterfly|5|210|18|6|-56.0 %|-66.9 %|-19.2|1.9 %|17.6 %|82.4 %|8.3 %|47|too few|
|local|butterfly|10|100|13|3|-58.1 %|-93.4 %|-10.4|0.0 %|13.4 %|91.8 %|29.1 %|132|too few|

Entry at the signal's own quotes (best case, does not count):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|1743|29|29|-21.4 %|-23.9 %|-7.7|14.5 %|4.4 %|13.7 %|0.6 %|86|not positive|
|quadratic|vertical|5|729|25|6|-12.1 %|-24.3 %|-1.7|35.3 %|13.4 %|36.9 %|3.4 %|229|too few|
|quadratic|vertical|10|430|19|3|3.9 %|-17.9 %|0.2|36.5 %|34.6 %|47.3 %|12.8 %|294|too few|
|quadratic|butterfly|1|54|20|20|-39.6 %|-35.3 %|-6.6|3.7 %|7.3 %|39.5 %|0.0 %|6|too few|
|quadratic|butterfly|5|29|13|5|-42.2 %|-62.3 %|-4.0|13.8 %|-2.2 %|66.7 %|14.7 %|16|too few|
|quadratic|butterfly|10|20|9|3|-44.8 %|-48.7 %|-2.4|20.0 %|-11.9 %|87.5 %|20.0 %|22|too few|
|svi|vertical|1|147|25|25|-13.8 %|-14.2 %|-6.1|28.6 %|5.0 %|62.4 %|1.3 %|11|not positive|
|svi|vertical|5|102|21|6|-12.0 %|-14.7 %|-1.4|41.2 %|12.3 %|78.5 %|4.7 %|46|too few|
|svi|vertical|10|59|15|3|-8.6 %|-15.0 %|-1.1|39.0 %|28.5 %|83.9 %|13.2 %|76|too few|
|svi|butterfly|1|18|9|9|-37.3 %|-15.1 %|-2.8|11.1 %|28.6 %|76.5 %|5.3 %|4|too few|
|svi|butterfly|5|11|6|4|-17.6 %|-8.0 %|-2.3|27.3 %|38.5 %|100.0 %|0.0 %|12|too few|
|svi|butterfly|10|7|4|2|-4.5 %|-5.3 %|-0.8|42.9 %|43.4 %|100.0 %|12.5 %|15|too few|
|local|vertical|1|498|27|27|-14.3 %|-12.2 %|-8.4|26.1 %|13.7 %|79.0 %|1.0 %|11|not positive|
|local|vertical|5|317|23|6|-17.3 %|-17.4 %|-4.9|38.5 %|16.3 %|81.6 %|10.5 %|116|too few|
|local|vertical|10|185|17|3|-14.9 %|-8.3 %|-8.5|41.1 %|33.1 %|89.3 %|27.7 %|204|too few|
|local|butterfly|1|226|23|23|-37.3 %|-17.1 %|-9.7|4.4 %|62.2 %|81.2 %|0.0 %|4|not positive|
|local|butterfly|5|161|19|6|-35.9 %|-11.1 %|-11.5|10.6 %|75.4 %|84.0 %|6.9 %|43|too few|
|local|butterfly|10|87|12|3|-33.7 %|-7.7 %|-23.1|14.9 %|62.7 %|96.4 %|25.0 %|98|too few|

## Data B: DoltHub end-of-day chains, four deciding windows

Symbols: 8. Entry days: 2025-04-08 to 2026-11-06.

|Curve|Contracts judged|Model inside bid and ask|Flagged|Flagged share|
|---|---|---|---|---|
|quadratic|50599|74.6 %|4103|8.1 %|
|svi|50599|81.1 %|895|1.8 %|
|local|50599|93.9 %|124|0.2 %|

Entry at the next run (decides):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|62|19|19|-12.7 %|-0.8 %|-1.6|25.8 %|1.2 %|13.8 %|79.3 %|10|too few|
|quadratic|vertical|5|38|15|10|-2.7 %|-19.8 %|-0.1|23.7 %|10.0 %|24.3 %|73.4 %|135|too few|
|quadratic|vertical|10|13|4|3|-29.7 %|0.0 %|-1.3|53.8 %|-21.0 %|63.6 %|82.4 %|176|too few|
|quadratic|butterfly|1|5|4|4|-8.6 %|-15.6 %|-0.4|40.0 %|6.2 %|25.0 %|93.7 %|3|too few|
|quadratic|butterfly|5|5|4|4|-40.2 %|-38.4 %|-1.9|20.0 %|-1.4 %|0.0 %|85.7 %|46|too few|
|quadratic|butterfly|10|1|1|1|9.0 %|9.0 %|none|100.0 %|66.4 %|0.0 %|93.8 %|54|too few|
|svi|vertical|1|17|10|10|-23.5 %|-1.1 %|-1.9|35.3 %|-1.6 %|54.5 %|78.5 %|1|too few|
|svi|vertical|5|3|3|3|-29.5 %|-0.2 %|-1.0|33.3 %|-21.9 %|66.7 %|86.4 %|52|too few|
|svi|vertical|10|0|0|0|none|none|none|none|none|none|100.0 %|49|too few|
|svi|butterfly|1|0|0|0|none|none|none|none|none|none|100.0 %|0|too few|
|svi|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|8|too few|
|svi|butterfly|10|0|0|0|none|none|none|none|none|none|100.0 %|8|too few|
|local|vertical|1|11|4|4|-66.8 %|-74.4 %|-8.6|0.0 %|-32.6 %|20.0 %|15.4 %|0|too few|
|local|vertical|5|3|1|1|-96.4 %|-100.0 %|none|0.0 %|-117.4 %|0.0 %|0.0 %|3|too few|
|local|vertical|10|0|0|0|none|none|none|none|none|none|0.0 %|2|too few|
|local|butterfly|1|1|1|1|-34.7 %|-34.7 %|none|0.0 %|-9.4 %|100.0 %|66.7 %|0|too few|
|local|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|2|too few|
|local|butterfly|10|0|0|0|none|none|none|none|none|none|0.0 %|2|too few|

Entry at the signal's own quotes (best case, does not count):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|476|52|52|-9.4 %|-7.1 %|-2.1|18.5 %|3.5 %|8.4 %|82.8 %|155|not positive|
|quadratic|vertical|5|121|34|13|-6.0 %|-16.2 %|-0.6|37.2 %|4.1 %|14.5 %|94.0 %|627|not positive|
|quadratic|vertical|10|125|23|7|-10.9 %|0.1 %|-2.0|51.2 %|-3.3 %|41.4 %|88.6 %|978|too few|
|quadratic|butterfly|1|120|30|30|-15.3 %|-10.5 %|-3.0|7.5 %|3.0 %|5.3 %|88.2 %|49|not positive|
|quadratic|butterfly|5|20|9|8|-21.7 %|-10.3 %|-2.4|20.0 %|-4.4 %|0.0 %|97.4 %|259|too few|
|quadratic|butterfly|10|28|10|5|-19.7 %|-13.5 %|-2.6|28.6 %|-6.6 %|24.0 %|93.1 %|397|too few|
|svi|vertical|1|104|27|27|-10.6 %|-3.0 %|-1.3|27.9 %|3.3 %|21.0 %|79.6 %|41|not positive|
|svi|vertical|5|16|11|8|-14.9 %|-0.8 %|-0.9|37.5 %|-4.4 %|60.0 %|95.6 %|164|too few|
|svi|vertical|10|18|11|6|8.1 %|-51.0 %|0.1|16.7 %|21.6 %|70.6 %|88.6 %|214|too few|
|svi|butterfly|1|20|12|12|0.2 %|-6.7 %|0.0|25.0 %|6.2 %|15.8 %|89.9 %|15|too few|
|svi|butterfly|5|3|3|3|21.2 %|0.4 %|0.8|66.7 %|23.5 %|0.0 %|98.1 %|55|too few|
|svi|butterfly|10|3|3|2|1.8 %|-5.9 %|0.2|33.3 %|10.5 %|50.0 %|96.8 %|67|too few|
|local|vertical|1|20|8|8|-32.7 %|-38.7 %|-3.2|10.0 %|1.2 %|47.4 %|68.8 %|2|too few|
|local|vertical|5|8|5|3|-58.6 %|-91.3 %|-3.4|0.0 %|-43.9 %|57.1 %|77.1 %|17|too few|
|local|vertical|10|1|1|1|4.3 %|4.3 %|none|100.0 %|6.5 %|100.0 %|87.5 %|27|too few|
|local|butterfly|1|3|2|2|-7.1 %|-3.3 %|-1.1|33.3 %|24.6 %|100.0 %|84.2 %|2|too few|
|local|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|9|too few|
|local|butterfly|10|0|0|0|none|none|none|none|none|none|0.0 %|16|too few|

## Cross-check: DoltHub end-of-day chains, 2026-11-23 to 2026-12-22 (overlaps data A)

Symbols: 8. Entry days: 2026-11-23 to 2026-12-22.

|Curve|Contracts judged|Model inside bid and ask|Flagged|Flagged share|
|---|---|---|---|---|
|quadratic|13730|82.8 %|561|4.1 %|
|svi|13730|87.2 %|154|1.1 %|
|local|13730|96.8 %|1|0.0 %|

Entry at the next run (decides):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|19|3|3|-26.9 %|-13.0 %|-1.4|5.3 %|-7.5 %|15.8 %|47.2 %|1|too few|
|quadratic|vertical|5|2|2|1|-9.3 %|-9.3 %|none|0.0 %|7.4 %|100.0 %|93.5 %|3|too few|
|quadratic|vertical|10|10|3|2|-60.5 %|-5.3 %|-1.7|10.0 %|-44.3 %|87.5 %|66.7 %|3|too few|
|quadratic|butterfly|1|7|1|1|-15.1 %|-10.4 %|none|0.0 %|-2.6 %|0.0 %|50.0 %|0|too few|
|quadratic|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|0|too few|
|quadratic|butterfly|10|2|2|1|-34.3 %|-34.3 %|none|50.0 %|-26.3 %|0.0 %|83.3 %|1|too few|
|svi|vertical|1|3|1|1|-12.8 %|-13.0 %|none|0.0 %|-2.8 %|66.7 %|57.1 %|0|too few|
|svi|vertical|5|1|1|1|-67.5 %|-67.5 %|none|0.0 %|-58.4 %|100.0 %|83.3 %|0|too few|
|svi|vertical|10|3|2|2|-94.4 %|-96.9 %|-38.3|0.0 %|-88.4 %|100.0 %|50.0 %|0|too few|
|svi|butterfly|1|0|0|0|none|none|none|none|none|none|100.0 %|0|too few|
|svi|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|0|too few|
|svi|butterfly|10|0|0|0|none|none|none|none|none|none|100.0 %|0|too few|
|local|vertical|1|1|1|1|-25.7 %|-25.7 %|none|0.0 %|0.0 %|100.0 %|0.0 %|0|too few|
|local|vertical|5|0|0|0|none|none|none|none|none|none|100.0 %|0|too few|
|local|vertical|10|1|1|1|-18.1 %|-18.1 %|none|0.0 %|72.4 %|100.0 %|0.0 %|0|too few|
|local|butterfly|1|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|
|local|butterfly|5|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|
|local|butterfly|10|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|

Entry at the signal's own quotes (best case, does not count):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|67|14|14|-4.8 %|-14.6 %|-0.4|22.4 %|10.4 %|17.9 %|80.9 %|36|too few|
|quadratic|vertical|5|18|10|4|29.3 %|-30.2 %|0.5|27.8 %|43.6 %|35.3 %|92.4 %|112|too few|
|quadratic|vertical|10|15|6|2|-33.4 %|-55.3 %|-1.9|20.0 %|-12.4 %|72.7 %|89.1 %|129|too few|
|quadratic|butterfly|1|18|6|6|27.0 %|-5.4 %|1.0|16.7 %|37.0 %|17.6 %|82.0 %|10|too few|
|quadratic|butterfly|5|1|1|1|-15.3 %|-15.3 %|none|0.0 %|-13.2 %|100.0 %|98.5 %|35|too few|
|quadratic|butterfly|10|2|2|2|-38.4 %|-38.4 %|-0.8|50.0 %|-32.6 %|0.0 %|94.9 %|32|too few|
|svi|vertical|1|8|4|4|-21.1 %|-19.9 %|-2.0|12.5 %|-7.3 %|25.0 %|92.7 %|6|too few|
|svi|vertical|5|3|3|3|139.0 %|-53.6 %|0.7|33.3 %|152.4 %|66.7 %|96.7 %|20|too few|
|svi|vertical|10|5|4|1|-96.8 %|-98.0 %|none|0.0 %|-88.4 %|100.0 %|88.1 %|38|too few|
|svi|butterfly|1|1|1|1|-2.8 %|-2.8 %|none|0.0 %|-0.1 %|0.0 %|92.3 %|2|too few|
|svi|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|5|too few|
|svi|butterfly|10|0|0|0|none|none|none|none|none|none|100.0 %|6|too few|
|local|vertical|1|1|1|1|-8.3 %|-8.3 %|none|0.0 %|25.9 %|100.0 %|0.0 %|0|too few|
|local|vertical|5|1|1|1|-5.9 %|-5.9 %|none|0.0 %|36.5 %|100.0 %|0.0 %|0|too few|
|local|vertical|10|1|1|1|1.1 %|1.1 %|none|100.0 %|115.2 %|100.0 %|0.0 %|0|too few|
|local|butterfly|1|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|
|local|butterfly|5|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|
|local|butterfly|10|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|
