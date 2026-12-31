# Method record

Date: 2026-12-30. How each method choice was made. "Choice" marks a value that no source gives.

| Topic | Decision | Basis |
| --- | --- | --- |
| Fill | Signal at the close of bar N, fill at the open of bar N+1 | Orders for the closing auction end at 3:50 p.m. ([NYSE](https://www.nyse.com/publicdocs/nyse/markets/nyse/NYSE_Opening_and_Closing_Auctions_Fact_Sheet.pdf)) |
| Proof of no look-ahead | The strategy gets one bar at a time; cut-history comparison as a second check | [scikit-learn](https://scikit-learn.org/stable/common_pitfalls.html) defines leakage; statistics cannot repair it ([PBO paper](https://www.davidhbailey.com/dhbpapers/backtest-prob.pdf), section 5.2) |
| Train and test | 1,008 and 252 bars, rolling, no overlap | The test share of 20% is the default of the [TradeStation manual](http://help.tradestation.com/09_01/tswfo/topics/frequently_asked_questions.htm), a vendor source |
| Gap between train and test | None | A return at bar N uses bars up to N only, and no result period reaches into the test window. The purge of Lopez de Prado is for labels that do ([10 reasons](https://www.garp.org/hubfs/Whitepapers/a1Z1W0000054x6lUAA.pdf)) |
| PSR and minimum track record | The stricter one of two formulas | [2012 paper](https://www.davidhbailey.com/dhbpapers/sharpe-frontier.pdf); 2025 formula with serial correlation from [co-author code](https://github.com/zoonek/2025-sharpe-ratio/blob/main/functions.py), because the paper was not reachable |
| Kurtosis | Raw kurtosis, normal = 3 | Both papers above |
| DSR | All trials, earlier studies included; the larger variance | [DSR paper](https://www.davidhbailey.com/dhbpapers/deflated-sharpe.pdf). The larger variance is a choice: a narrow set of cases would make luck look small |
| PBO | 16 blocks, all 12,870 splits | [PBO paper](https://www.davidhbailey.com/dhbpapers/backtest-prob.pdf) |
| Limits | Those of the existing family gate | Choice: one place for limits |
| Bootstrap | Stationary bootstrap of whole daily bars | [Politis and Romano](https://www.stat.purdue.edu/docs/research/tech-reports/1991/tr91-03.pdf). Applying the rule again on resampled prices keeps the link between prices and decisions |
| Block length | 21 bars on average | Choice: one month. Automatic rules are made for the average return, not for changing volatility |
| Two markets | With and without the past average rise | Choice: it shows how much of the result is the rise of the market |
| Paths | 500 | Choice: the error of a 5% probability is about 1 percentage point |

## What the statistics cannot do

* PSR at 95% and "track record long enough" are the same test. The report shows both but counts neither twice.
* An annual Sharpe ratio of 0.5 needs about 11 years of daily returns to be above 0 with 95% probability.
* PBO is near 0.5 when all cases are equally good. A high PBO says that ranking the cases has no value. It does not say that the idea has no value.
* Bootstrap drawdowns were too mild in one [controlled study](https://bootstrap.marketmaker.cc/paper.pdf) (a preprint).
* The best result of 45 useless cases on 5 years of data has an expected annual Sharpe ratio of 1 ([Bailey and others](https://www.davidhbailey.com/dhbpapers/backtest-pseudo.pdf)).
