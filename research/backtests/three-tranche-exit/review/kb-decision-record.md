# Knowledge base record: method of the three-part exit study

Date: 2026-12-31. One neutral question went to six trading knowledge bases of the owner (private, on the research machine) before the
study was designed. The answers are research input. They never authorize a trade.

## Question

> We compare exit rules on the same option entries (defined risk: long options or debit spreads, bullish and bearish, broad index
> ETFs, end-of-day quotes): (a) three equal parts sold at a modest, a medium and a large profit target; (b) the same with the stop moved to break-even
> after part two; (c) everything out at one target; (d) half out at the first target and a runner with a break-even stop; (e) winners held to expiry
> and losers closed three trading days before expiry. What do your sources say for and against scaling out, about break-even stops, about setting
> and testing targets without lookahead, about entry, holding period, days to expiry, delta and form, and about the statistics and costs that decide the result?

## Answers and decisions

| Knowledge base | What its sources say | Not covered | Decision in the study |
| --- | --- | --- | --- |
| `kwaant` (futures, short posts, 2026-11 to 2026-12) | Same entries, different exits is the right test. Win rate is not edge. Pick settings on early years, test on held-out years. Test neighbouring settings. Use real costs, then double them. Measure how far winners fall before you tighten a stop | Scaling out, break-even stops, options | Same entries for all exits; expectancy before win rate; early/late split; targets ±25%; doubled spreads |
| `breadth-gamma-iv` | Debit spreads carry less volatility risk than one long call. Risk at most 2% of NLV | Exit rules | Debit spread is one of the two forms; 2% per trade |
| `inthemoneyadam` | Fix the target before entry. Crossing the bid/ask spread is a real cost. SPY and QQQ options are liquid. Prefers in-the-money calls | Scaling out, break-even stops, bearish trades | Fixed targets; buy at ask, sell at bid; index funds. Delta 0.50 stays, to match the earlier exit study |
| `spreadstrader` | Takes "a good chunk of profit" on calendar spreads and leaves "free runners"; no fraction, level or stop is given | Data that compares exits | Supports testing rule (d) |
| `quantmarkov`, `brandon-kioseff` | Nothing on these questions | All five points | None |

Three answers gave their own reasoning, without a source: fill at the next end-of-day quote. The study uses a certain limit fill for targets and the same close for stops,
and reports the next-quote fills as sensitivity runs.

The owner's cross-source rule collection has the common rule "take partial profits (often about 50%) at the first target, move the stop on the remainder to breakeven, and
let a runner work" (13 sources), an open conflict "scale out" (7 sources) against "one full exit" (1 source), and an open conflict "early break-even stop" (4) against "give it room" (3).

Path to proof: this historical test, then a paper test for each exit that passes, then a separate owner decision. Missing evidence: intraday option history and single-stock option quotes.
