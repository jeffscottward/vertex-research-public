# Option model gap: do large gaps earn money after costs?

Research only. No order, no account data. Card `vertex-option-model-gap-chain`, 2026-12-24. Method, inputs and the pass rule: [design](../../../docs/vertex-rebuild/designs/vertex-option-model-gap-chain/design.md).

![Mean result of all 18 variants on data A, at mid prices and after costs](../../../docs/vertex-rebuild/designs/vertex-option-model-gap-chain/result.png)

## Answer

**Not proven. No variant passes, so the options chain shows Model and Gap with the words "Not proven" and suggests no trade.**

- **Gaps close.** With the curve of the page (`local`), 88 % of the flagged gaps on data A were at least half as small one trading day later.
- **The close does not pay.** One day later the vertical made +2.6 % of its maximum loss at mid prices and -26.6 % after bid, ask and commissions (495 trades). The butterfly made +4.9 % and -63.4 % (290 trades).
- **All six variants of the page's curve lose** after costs on data A, and every one with a trade loses on data B.
- **Two of the 18 variants show a mean above 0, on samples too small to use:** `quadratic` vertical, 10 days, on data A (+2.7 %, t = 0.2, 3 blocks; the median trade lost 23.5 %) and `quadratic` butterfly, 10 days, on data B (one trade).
- **Large gaps are rare.** The model price of the `local` curve lies inside bid and ask for 93 % of the contracts, and 0.2 % of them are flagged.

The likely reason is an inference, not a measurement: a gap larger than the cost mostly marks a quote that is wrong or old for a moment. The quote moves back, and the wide market around it takes more than the move gives.

## What the samples can and cannot decide

|Sample|Dates|Symbols|Trading days|Decides|
|---|---|---|---|---|
|Data A|2026-11-11 to 2026-12-23|7 funds from the start; 24 funds and 98 stocks from 2026-12-07|30|1-day variants only|
|Data B|2025-04-08 to 05-02, 2026-05-01 to 05-29, 2026-08-03 to 08-28, 2026-10-14 to 11-06|SPY, AAPL, TSLA, KO, XOM, GME, F, NVDA|75|Nothing in practice: too few trades|
|Cross-check|2026-11-23 to 2026-12-22|The same 8|22|Not used for the decision|

- On data A the 1-day verticals of all three curves and the 1-day butterfly of `local` have enough trades. All four lose with a t-statistic of -7 or lower.
- The 5-day and 10-day variants need about 50 and 100 trading days. They are "too few", and that is no proof that they fail.
- DoltHub lists other strikes from day to day, so 50 % to 100 % of the exits of most data B variants have no quote. Data B can neither confirm nor refute the result.

## Limits

- The Yahoo quotes are 15 minutes or more old when they are stored. Entry at the next run avoids a trade on a price that is already gone, but the fill prices can still be wrong. The entry at the signal's own quotes (second table of each sample) is a best case, and it loses too for every variant of the page's curve.
- The funds SPY, QQQ, DIA, IWM, GLD, SLV and USO can contain some live IBKR quotes in data A. The files do not mark them.
- Cash dividends before expiry are only in the forward price. Early assignment, exchange fees and the size behind a quote are not modelled.
- Every structure has a short leg, so entries near an earnings week are left out (DoltHub earnings calendar). No 3x fund is in the data.
- A result is a share of the maximum loss of one structure ($10 to $2,000).
- The pass rule was made stricter after a first run on data A. The design names the changes.

## Repeat the test

```bash
D=~/Documents/reports/vertex-option-model-gap
F=research/backtests/option-model-gap/fetch_dolthub.py
# Public chains, about one hour; a rerun asks only for missing days. Then the earnings dates.
python3 $F --out $D/dolthub --workers 12 --range 2025-04-08:2025-05-02 --range 2026-05-01:2026-05-29 \
  --range 2026-08-03:2026-08-28 --range 2026-10-14:2026-11-06
python3 $F --out $D/dolthub --earnings AAPL,TSLA,KO,XOM,GME,F,NVDA
# One symbol; the output folder collects the files of all symbols.
bun run research:option-model-gap trades --dolthub $D/dolthub --earnings $D/dolthub.earnings.csv \
  --symbols SPY --until 2026-12-23 --out $D/trades-decide
bun run research:option-model-gap trades --store ~/.local/share/vertex/option-chain \
  --earnings $D/dolthub.earnings.csv --symbols SPY --until 2026-12-23 --out $D/trades-a
bun run research:option-model-gap report --trades $D/trades-a --name "Data A" --out $D/result-a.md
```

"Mean net", "Mean at mid" and t are over blocks of entry days as long as the holding period. "Gap halved" is the share of trades whose structure gap was at least half as small at the exit.

## Data A: stored Yahoo snapshots

Symbols: 129. Entry days: 2026-11-11 to 2026-12-23.

|Curve|Contracts judged|Model inside bid and ask|Flagged|Flagged share|
|---|---|---|---|---|
|quadratic|456249|74.0 %|5262|1.2 %|
|svi|456249|85.4 %|221|0.0 %|
|local|456249|92.8 %|725|0.2 %|

Entry at the next run (decides):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|1771|29|29|-23.9 %|-25.4 %|-10.3|13.4 %|2.3 %|18.5 %|0.8 %|78|not positive|
|quadratic|vertical|5|734|25|6|-14.5 %|-28.4 %|-2.0|34.1 %|11.5 %|39.1 %|3.8 %|220|too few|
|quadratic|vertical|10|411|20|3|2.7 %|-23.5 %|0.2|35.3 %|32.0 %|53.2 %|13.3 %|305|too few|
|quadratic|butterfly|1|60|17|17|-50.1 %|-53.2 %|-8.3|1.7 %|-4.0 %|47.7 %|1.6 %|4|too few|
|quadratic|butterfly|5|35|13|6|-67.8 %|-72.5 %|-9.9|5.7 %|-5.3 %|75.0 %|10.3 %|16|too few|
|quadratic|butterfly|10|21|10|3|-59.5 %|-79.2 %|-4.2|4.8 %|5.4 %|80.0 %|16.0 %|28|too few|
|svi|vertical|1|142|28|28|-22.5 %|-19.7 %|-7.4|15.5 %|-3.7 %|74.4 %|1.4 %|10|not positive|
|svi|vertical|5|102|22|6|-19.5 %|-22.1 %|-3.1|36.3 %|2.7 %|87.6 %|4.7 %|42|too few|
|svi|vertical|10|49|17|3|-18.9 %|-19.1 %|-2.8|38.8 %|6.7 %|85.1 %|16.9 %|83|too few|
|svi|butterfly|1|25|9|9|-50.6 %|-59.0 %|-4.9|0.0 %|3.0 %|78.3 %|3.8 %|1|too few|
|svi|butterfly|5|17|7|5|-55.8 %|-67.9 %|-3.5|5.9 %|4.9 %|93.3 %|0.0 %|10|too few|
|svi|butterfly|10|8|5|3|-41.3 %|-11.8 %|-1.4|12.5 %|60.3 %|85.7 %|11.1 %|18|too few|
|local|vertical|1|495|26|26|-26.6 %|-20.6 %|-7.9|10.1 %|2.6 %|87.6 %|1.0 %|16|not positive|
|local|vertical|5|318|22|6|-27.4 %|-26.6 %|-9.8|28.6 %|2.9 %|91.4 %|11.2 %|116|too few|
|local|vertical|10|155|17|3|-25.3 %|-17.4 %|-4.9|34.2 %|5.7 %|95.3 %|32.6 %|236|too few|
|local|butterfly|1|290|23|23|-63.4 %|-66.7 %|-16.4|0.0 %|4.9 %|89.2 %|0.3 %|4|not positive|
|local|butterfly|5|210|18|6|-55.7 %|-65.1 %|-19.2|1.9 %|17.6 %|93.6 %|8.3 %|47|too few|
|local|butterfly|10|100|13|3|-58.1 %|-93.4 %|-10.4|0.0 %|13.4 %|97.9 %|29.1 %|133|too few|

Entry at the signal's own quotes (best case, does not count):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|1746|29|29|-21.3 %|-23.8 %|-7.7|14.5 %|4.5 %|14.2 %|0.6 %|86|not positive|
|quadratic|vertical|5|729|25|6|-12.1 %|-24.3 %|-1.7|35.3 %|13.4 %|39.6 %|3.6 %|229|too few|
|quadratic|vertical|10|430|19|3|3.9 %|-17.9 %|0.2|36.5 %|34.6 %|54.5 %|12.8 %|295|too few|
|quadratic|butterfly|1|54|20|20|-39.6 %|-35.3 %|-6.6|3.7 %|7.3 %|39.5 %|0.0 %|6|too few|
|quadratic|butterfly|5|29|13|5|-42.2 %|-62.3 %|-4.0|13.8 %|-2.2 %|73.3 %|14.7 %|16|too few|
|quadratic|butterfly|10|20|9|3|-44.8 %|-48.7 %|-2.4|20.0 %|-11.9 %|87.5 %|20.0 %|22|too few|
|svi|vertical|1|147|25|25|-13.8 %|-14.2 %|-6.1|28.6 %|5.0 %|69.2 %|1.3 %|11|not positive|
|svi|vertical|5|102|21|6|-12.0 %|-14.7 %|-1.4|41.2 %|12.3 %|83.9 %|4.7 %|46|too few|
|svi|vertical|10|59|15|3|-8.6 %|-15.0 %|-1.1|39.0 %|28.5 %|87.5 %|13.2 %|78|too few|
|svi|butterfly|1|18|9|9|-37.3 %|-15.1 %|-2.8|11.1 %|28.6 %|76.5 %|5.3 %|4|too few|
|svi|butterfly|5|11|6|4|-17.6 %|-8.0 %|-2.3|27.3 %|38.5 %|100.0 %|0.0 %|12|too few|
|svi|butterfly|10|7|4|2|-4.5 %|-5.3 %|-0.8|42.9 %|43.4 %|100.0 %|12.5 %|15|too few|
|local|vertical|1|500|27|27|-14.4 %|-12.2 %|-8.5|26.0 %|13.8 %|86.5 %|1.0 %|11|not positive|
|local|vertical|5|317|23|6|-17.3 %|-17.4 %|-4.8|38.5 %|16.2 %|89.8 %|10.7 %|116|too few|
|local|vertical|10|185|17|3|-15.1 %|-8.3 %|-9.0|41.1 %|32.8 %|96.0 %|27.7 %|207|too few|
|local|butterfly|1|227|23|23|-37.3 %|-17.1 %|-9.7|4.4 %|62.1 %|86.3 %|0.0 %|4|not positive|
|local|butterfly|5|162|19|6|-35.8 %|-10.7 %|-11.5|10.5 %|75.2 %|93.0 %|6.9 %|43|too few|
|local|butterfly|10|88|12|3|-33.4 %|-7.3 %|-21.5|14.8 %|62.1 %|98.8 %|24.8 %|99|too few|

## Data B: DoltHub end-of-day chains, four deciding windows

Symbols: 8. Entry days: 2025-04-08 to 2026-11-06.

|Curve|Contracts judged|Model inside bid and ask|Flagged|Flagged share|
|---|---|---|---|---|
|quadratic|51927|74.6 %|4289|8.3 %|
|svi|51927|81.2 %|919|1.8 %|
|local|51927|93.9 %|201|0.4 %|

Entry at the next run (decides):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|77|23|22|-18.5 %|-6.9 %|-2.8|19.5 %|1.6 %|15.1 %|80.1 %|10|too few|
|quadratic|vertical|5|43|19|11|-5.5 %|-20.3 %|-0.2|25.6 %|9.5 %|31.0 %|73.5 %|194|too few|
|quadratic|vertical|10|17|6|4|-42.3 %|-1.4 %|-2.1|41.2 %|-43.3 %|53.3 %|81.5 %|244|too few|
|quadratic|butterfly|1|7|5|5|-12.3 %|-23.4 %|-0.7|28.6 %|5.0 %|25.0 %|93.5 %|3|too few|
|quadratic|butterfly|5|5|4|4|-40.2 %|-38.4 %|-1.9|20.0 %|-1.4 %|0.0 %|87.8 %|68|too few|
|quadratic|butterfly|10|1|1|1|9.0 %|9.0 %|none|100.0 %|66.4 %|0.0 %|95.2 %|85|too few|
|svi|vertical|1|19|10|10|-20.7 %|-2.1 %|-1.7|31.6 %|0.3 %|46.2 %|78.7 %|1|too few|
|svi|vertical|5|6|5|5|-47.9 %|-60.8 %|-2.4|16.7 %|-24.5 %|66.7 %|82.9 %|52|too few|
|svi|vertical|10|1|1|1|-100.0 %|-100.0 %|none|0.0 %|-94.4 %|none|95.5 %|60|too few|
|svi|butterfly|1|0|0|0|none|none|none|none|none|none|100.0 %|0|too few|
|svi|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|8|too few|
|svi|butterfly|10|0|0|0|none|none|none|none|none|none|100.0 %|11|too few|
|local|vertical|1|25|9|8|-51.5 %|-63.4 %|-6.2|0.0 %|-12.9 %|25.0 %|10.7 %|0|too few|
|local|vertical|5|7|4|2|-84.3 %|-100.0 %|-8.5|0.0 %|-79.3 %|14.3 %|0.0 %|3|too few|
|local|vertical|10|2|1|1|-100.0 %|-100.0 %|none|0.0 %|-150.7 %|0.0 %|0.0 %|3|too few|
|local|butterfly|1|3|2|2|-30.8 %|-29.0 %|-8.0|0.0 %|-4.7 %|100.0 %|40.0 %|0|too few|
|local|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|2|too few|
|local|butterfly|10|0|0|0|none|none|none|none|none|none|0.0 %|3|too few|

Entry at the signal's own quotes (best case, does not count):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|526|56|55|-11.7 %|-7.5 %|-2.6|17.9 %|2.1 %|9.0 %|82.0 %|155|not positive|
|quadratic|vertical|5|129|35|13|-10.2 %|-14.9 %|-1.2|38.0 %|1.9 %|17.7 %|93.7 %|638|not positive|
|quadratic|vertical|10|129|24|7|-16.1 %|-0.1 %|-2.7|49.6 %|-10.5 %|43.3 %|88.3 %|1364|too few|
|quadratic|butterfly|1|128|31|31|-16.8 %|-10.9 %|-3.4|7.0 %|2.6 %|5.9 %|87.7 %|49|not positive|
|quadratic|butterfly|5|20|9|8|-21.7 %|-10.3 %|-2.4|20.0 %|-4.4 %|0.0 %|97.4 %|262|too few|
|quadratic|butterfly|10|28|10|5|-19.7 %|-13.5 %|-2.6|28.6 %|-6.6 %|32.0 %|93.1 %|572|too few|
|svi|vertical|1|108|28|28|-9.5 %|-4.0 %|-1.2|27.8 %|4.3 %|21.2 %|79.5 %|41|not positive|
|svi|vertical|5|20|14|9|-21.6 %|-20.7 %|-1.5|30.0 %|-7.2 %|60.0 %|94.6 %|166|too few|
|svi|vertical|10|20|13|6|-4.7 %|-62.2 %|-0.1|15.0 %|9.0 %|76.5 %|87.5 %|365|too few|
|svi|butterfly|1|21|12|12|0.3 %|-6.3 %|0.0|23.8 %|6.3 %|15.0 %|89.7 %|15|too few|
|svi|butterfly|5|3|3|3|21.2 %|0.4 %|0.8|66.7 %|23.5 %|0.0 %|98.1 %|55|too few|
|svi|butterfly|10|3|3|2|1.8 %|-5.9 %|0.2|33.3 %|10.5 %|50.0 %|96.8 %|116|too few|
|local|vertical|1|35|12|12|-33.4 %|-36.4 %|-4.0|11.4 %|-0.2 %|41.2 %|55.7 %|2|too few|
|local|vertical|5|10|6|4|-59.4 %|-91.3 %|-4.8|0.0 %|-37.9 %|44.4 %|73.0 %|17|too few|
|local|vertical|10|3|2|2|-47.8 %|-100.0 %|-0.9|33.3 %|-72.1 %|33.3 %|70.0 %|40|too few|
|local|butterfly|1|6|4|4|-11.4 %|-8.8 %|-2.0|16.7 %|13.8 %|100.0 %|72.7 %|2|too few|
|local|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|9|too few|
|local|butterfly|10|0|0|0|none|none|none|none|none|none|0.0 %|20|too few|

## Cross-check: DoltHub end-of-day chains, 2026-11-23 to 2026-12-22 (overlaps data A)

Symbols: 8. Entry days: 2026-11-23 to 2026-12-22.

|Curve|Contracts judged|Model inside bid and ask|Flagged|Flagged share|
|---|---|---|---|---|
|quadratic|14357|83.0 %|580|4.0 %|
|svi|14357|87.3 %|157|1.1 %|
|local|14357|96.9 %|1|0.0 %|

Entry at the next run (decides):

|Curve|Structure|Days held|Trades|Entry days|Blocks|Mean net|Median net|t|Winners|Mean at mid|Gap halved|No exit quote|Still open|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|quadratic|vertical|1|21|4|4|-35.7 %|-13.5 %|-2.2|4.8 %|-14.4 %|14.3 %|50.0 %|1|too few|
|quadratic|vertical|5|4|3|2|-32.6 %|-26.2 %|-1.4|0.0 %|-13.1 %|33.3 %|88.9 %|3|too few|
|quadratic|vertical|10|11|4|2|-60.7 %|-7.3 %|-1.7|9.1 %|-43.6 %|100.0 %|68.6 %|4|too few|
|quadratic|butterfly|1|7|1|1|-15.1 %|-10.4 %|none|0.0 %|-2.6 %|0.0 %|56.3 %|0|too few|
|quadratic|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|0|too few|
|quadratic|butterfly|10|2|2|1|-34.3 %|-34.3 %|none|50.0 %|-26.3 %|100.0 %|85.7 %|1|too few|
|svi|vertical|1|3|1|1|-12.8 %|-13.0 %|none|0.0 %|-2.8 %|66.7 %|66.7 %|0|too few|
|svi|vertical|5|1|1|1|-67.5 %|-67.5 %|none|0.0 %|-58.4 %|100.0 %|87.5 %|0|too few|
|svi|vertical|10|4|3|2|-94.7 %|-97.2 %|-35.1|0.0 %|-87.7 %|100.0 %|50.0 %|0|too few|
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
|quadratic|vertical|1|70|14|14|-5.4 %|-14.5 %|-0.5|22.9 %|10.3 %|18.6 %|80.9 %|39|too few|
|quadratic|vertical|5|18|10|4|29.3 %|-30.2 %|0.5|27.8 %|43.6 %|35.3 %|92.6 %|113|too few|
|quadratic|vertical|10|15|6|2|-33.4 %|-55.3 %|-1.9|20.0 %|-12.4 %|72.7 %|89.1 %|206|too few|
|quadratic|butterfly|1|18|6|6|27.0 %|-5.4 %|1.0|16.7 %|37.0 %|17.6 %|82.4 %|10|too few|
|quadratic|butterfly|5|1|1|1|-15.3 %|-15.3 %|none|0.0 %|-13.2 %|100.0 %|98.5 %|35|too few|
|quadratic|butterfly|10|2|2|2|-38.4 %|-38.4 %|-0.8|50.0 %|-32.6 %|100.0 %|94.9 %|58|too few|
|svi|vertical|1|8|4|4|-21.1 %|-19.9 %|-2.0|12.5 %|-7.3 %|25.0 %|92.7 %|6|too few|
|svi|vertical|5|3|3|3|139.0 %|-53.6 %|0.7|33.3 %|152.4 %|66.7 %|96.7 %|20|too few|
|svi|vertical|10|5|4|1|-96.8 %|-98.0 %|none|0.0 %|-88.4 %|100.0 %|88.1 %|68|too few|
|svi|butterfly|1|1|1|1|-2.8 %|-2.8 %|none|0.0 %|-0.1 %|0.0 %|92.3 %|2|too few|
|svi|butterfly|5|0|0|0|none|none|none|none|none|none|100.0 %|5|too few|
|svi|butterfly|10|0|0|0|none|none|none|none|none|none|100.0 %|9|too few|
|local|vertical|1|1|1|1|-8.3 %|-8.3 %|none|0.0 %|25.9 %|100.0 %|0.0 %|0|too few|
|local|vertical|5|1|1|1|-5.9 %|-5.9 %|none|0.0 %|36.5 %|100.0 %|0.0 %|0|too few|
|local|vertical|10|1|1|1|1.1 %|1.1 %|none|100.0 %|115.2 %|100.0 %|0.0 %|0|too few|
|local|butterfly|1|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|
|local|butterfly|5|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|
|local|butterfly|10|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|
