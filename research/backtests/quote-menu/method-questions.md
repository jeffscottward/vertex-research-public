# Method questions to the trading knowledge bases (2026-12-31)

One neutral question about structures went to five option knowledge bases, and one about statistics to three quant knowledge bases. The answers came before the pre-registration was final. No answer authorizes a trade.

| Question | Knowledge bases asked | What the sources support | Decision |
| --- | --- | --- | --- |
| Strikes, days to expiry and exits of a 14 to 45 day credit spread or condor | spreadstrader, trading-fraternity, inthemoneyadam, breadth-gamma-iv, bridgingcycles-instagram | No delta, width or time exit. A maximum loss of 2% of the account per entry (`breadth-washouts.md`). A separate extracted rule takes profit at 50% to 75% of the maximum (`trading-fraternity:exit:4`) | Deltas and 21-day exit of the earlier Vertex put-credit form; profit target 50% |
| Strikes, days to expiry and exits of a 14 to 60 day debit spread | same | None for this length. A one-year spread: long 0.60 delta, short at the expected price, close before expiry (`5MCwduQv2mI.md`) | 0.50/0.25 delta of the earlier Vertex debit form; the 0.60 long delta in test 6 |
| 1-day condor: strike distance and exit | same | Short strikes beyond the expected daily move, early profit at 25% of the credit, no major-news days (extracted rules `bridgingcycles-instagram:entry:2`, `exit:1`, `time_filter:1`). Close by 15:45, never exercise (`dealer-gamma.md`) | Strikes at the expected move, no news days. The 25% exit needs intraday quotes, so it is not tested |
| Straddle before an event: timing and expiry | same | "Not in my sources" from all five | Our own choice: 5 sessions before, sold the day before |
| Split of in-sample and held-back years | kish-quant-video-list, kwaant, not-a-lil-fish | Test on unseen data, walk forward, split by market condition (`ig-DfTpfgYP6Ew.md`, `ig-DgByTkeGwGk.md`). No ratio | 60/40 split of the existing gate |
| Correction for many tests | same | "Not in my sources" from all three. Few trades can look good by accident; a small change must not break the result | Deflated Sharpe ratio, Benjamini-Hochberg and variant checks of the existing gate |
| Cost stress | same | Stress costs; no multiplier | 2x costs, as the card asks |
| Inconclusive or failed | same | No source rule. Two answers propose, as their own view: too few trades or an interval around zero is inconclusive | Used in the verdict rule |

The answers cite only the two passages that each run retrieved. A missing answer does not show that the whole knowledge base has none.

## Data checks before the run

| Check | SPY | QQQ | IWM |
| --- | --- | --- | --- |
| Quote rows, 0 to 800 days to expiry | 24.1 million | 15.1 million | 13.2 million |
| Crossed quotes (refused) | 2,083 | 286 | 483 |
| Rows without a bid | 7.3% | 7.3% | 8.4% |
| Duplicate rows | 0 | 0 | 0 |
| Sessions without quotes | 4 of 4,517 | 6 of 3,705 | 9 of 4,517 |
| Put-call parity against the close: median gap | 0.007% | 0.025% | 0.011% |
| Put-call parity: worst gap in about 200 monthly samples | -0.86% | 1.12% | -0.79% |
| Median spread as a share of the price, 0.20 to 0.55 delta, 2008 | 2.7% | 2.0% (2011) | 3.8% |
| The same, 2025 | 0.9% | 1.4% | 2.1% |

Breadth: price data covers 58% of the S&P 500 members in 2008, 71% in 2015 and 96% in 2025. Days under 60% are left out, so test 3 starts in 2009 or 2010.
