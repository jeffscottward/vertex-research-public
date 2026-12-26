# Knowledge base decision record

Date: 2026-12-25. Host: the research workstation. Card: `vertex-reel-dhyxbn0jxxx`. The same neutral question went to six knowledge bases, all built from public sources.

Question: which test decides if a strategy adds something that the S&P 500 and the other strategies do not already give: (A) a pairwise correlation cutoff, (B) alpha and beta against the S&P 500, (C) a marginal Sharpe test, or (D) something else? Also: minimum sample, crisis behavior, and the reel's "combine and lever" claim.

| Knowledge base | Method | Sample and frequency | Crisis | Combine and lever |
| --- | --- | --- | --- | --- |
| vince-quant | Supports C: a strategy raises Sharpe only if its Sharpe is above correlation times existing Sharpe (reel Dd9td2ioU7M). A can reject a useful hedge. | No minimum. Mistimed samples push correlation down (Epps effect, reel DgBpXjhI4aY). | No direct source | Conditionally supported: borrowing at the cash rate and stable correlations |
| quantfinancetogo | Supports the idea of B and C (reel Dd_T9C6CP7I) | No source | No source | Partly supported; leverage costs are not covered |
| probably-profitable | Supports A and B in part; highly correlated strategies add leverage, not Sharpe | No source | No source | Partly supported |
| kwaant | Supports B in part: a 15% return with beta 2 in a 10% market is -5% alpha | No source | Title only: uncorrelated strategies lose together in a crash | No source |
| nicholas-crown | No source for a method; one example shows returns on down days | No source | No direct source | No source |
| lifegoalinvestments | No source | No source | No source | No source |

Decision: B and C in one regression on SPY and the rest together. The minimum sample is 60 returns (the repository value) and 3 years (a convention). Crisis behavior is shown as a mean return in the worst 10% of SPY periods.

Evidence that is still missing: no knowledge base gives a minimum sample or a t threshold. The bar of 3 comes from Harvey, Liu and Zhu (2016), not from a knowledge base, and is only a label on a research page.

Knowledge base answers are research input. They do not authorize a trade.
