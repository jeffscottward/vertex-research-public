# Knowledge base answers: whale flow method

Asked on 2027-01-01 on the local `kb-chat` service, one thread per knowledge base. The answers are
research input. They do not authorize a trade. Source paths are paths inside the knowledge bases.

## Question

```text
Research method question for a read-only options flow view (no orders). We have stored option prints (time, contract, size, premium, side, sweep/block/split tag, prior-day open interest reported on each print) for SPY, SPX, QQQ, NDX, IWM and NVDA, plus option-chain snapshots with daily open interest. We want to mark a contract as unusual when one sweep, or several sweeps of the same contract on the same day, reach $1,000,000 of premium, with 30 to 365 calendar days to expiration, and total sweep size above the open interest known that day. The next trading day we compare open interest. Baseline example: prior open interest 5,000, print size 10,000. At 15,000 or more the position counts as still open; at 5,000 or less it counts as gone.
Please answer each part from your own knowledge base, with source citations, and say plainly when your sources do not cover it:
1. How should next-day open interest BETWEEN those two values (for example 9,000) be labelled: still open, gone, or a separate partial state? If a cut is used, which fraction of the print size?
2. Should blocks and splits count toward the $1M and the size, or only sweeps?
3. Which limits of this method matter most (hedges, spreads, closing trades, open interest being a net number)?
4. To test on history whether such prints say anything about the underlying, which horizons and which comparison group are fair, and how many cases are needed before a result means anything?
At most 300 words.
```

## inthemoneyadam

```text
# Options-flow method: what my sources cover

Evidence status: This run returned two sources, and neither has a publication date. Neither one covers how to analyze options flow. No archive coverage figures or counts of missing or deferred transcripts were supplied, so I can't state them. Anything below that isn't cited is my own reasoning, not sourced evidence.

What the sources do cover (only indirectly relevant):
- I trade slowly and "statistical", using limit orders below the spread. This is not flow-following. (*My Robinhood Portfolio*, kb-inthemoneyadam-3d362f21c3bd:raw/kfv8fO_ojU4.md, date unknown, youtube.com/watch?v=kfv8fO_ojU4)
- Liquidity checks: open interest (OI) over 1,000, daily volume and bid-ask width. I also explain that a roll closes one leg and opens another at the same time, so paired prints can be a roll rather than a new position. (*Bumble… Cash-Secured Put Turns Sour*, kb-inthemoneyadam-3d362f21c3bd:raw/fKSRDLx71uw.md, date unknown, youtube.com/watch?v=fKSRDLx71uw)

1. Partial state: Not covered. My reasoning is to use three states. Define retained = (next-day OI − prior OI) ÷ print size.
- 90% or more: still open.
- 10% or less: gone.
- Anything in between: partial.

In your example, 9,000 gives 40% retained, so it is partial. Keep the raw fraction in the data instead of only the label.

2. Blocks and splits: Not covered. My suggestion is to treat sweeps as the main definition. Track blocks and splits in separate columns, and run a variant that includes them. Blocks are often negotiated or hedged, so they mean something different.

3. Limits: Not covered, apart from the roll point above. In my view these matter most:
- OI is a net number. It can't tell you whether this buyer opened the position or whether someone else closed against it.
- The "side" tag is a guess.
- The print may be one leg of a spread, a roll, or a hedge against stock or futures. This is especially likely on SPX and NDX.
- Trades that close a position still count as prints.
- Index contracts and ETF contracts have different notional sizes and trader mixes.

4. Backtest: Not covered. My reasoning:
- Horizons: 1, 5, 20 trading days, and out to expiration.
- Comparison group: same underlying and same time period. Match on moneyness, days to expiration and premium bucket, but use prints that don't meet the OI test. Also compare against the underlying's unconditional drift.
- Sample size: at least a few hundred independent events per underlying and per side. Cluster events by date, and correct for testing many variants.

This is read-only research and not financial advice.
```

## spreadstrader

```text
# Options-flow OI method: what my KB covers

Coverage: I found 2 sources for this query, and neither has a publication date or URL. The structured index is stale and has been excluded. I have no counts for missing or deferred transcripts, so I can't say how complete the archive is.

Bottom line: My sources don't cover options-flow methodology. That means no sweep/block tagging, no open-interest follow-through and no event studies. Everything under "reasoning" below is my own view, not sourced guidance.

## 1. Next-day OI between the thresholds
- Sources: Not covered.
- Reasoning: Use a separate partial state. Measure retention as (next OI − prior OI) ÷ print size. In your example, 9,000 gives (9,000 − 5,000) ÷ 10,000 = 0.4. Store that ratio rather than a fixed cut. If you need a cut for display, 0.5 is arbitrary and not from any source.

## 2. Blocks and splits
- Sources: Not covered.
- Reasoning: Keep the trigger to sweeps only, as you defined it. Record blocks and splits as separate fields, because they often come from negotiated or spread trades.

## 3. Main limits
- Sources: Source 2 ("Earnings calendars, implied volatility and theta", date unknown) covers calendar trades: sell the near expiry, buy the next one at the same strike, with examples from DYkiW1BxYEt (2026-05-20). It supports only one point: a large print can be one leg of a spread, not a directional bet.
- Reasoning: Other limits:
  - OI is a net number, so opens and closes on the same day can cancel out.
  - Hedges look like directional bets.
  - You can't see trades that close existing positions.
  - Dealers take the other side of every print.
  - SPX and NDX are dominated by index hedging.

## 4. Historical testing
- Sources: Source 1 ("Trading routine for people with a 9-5", date unknown), citing C-ESELwiImq (2024-07-31), gives only the general point that backtests need a large sample ("out of 1,000 trades…") and a feedback loop.
- Reasoning:
  - Horizons: 1, 5, 20 trading days, plus the contract's expiration.
  - Comparison group: same ticker, matched by date, days to expiration and moneyness, drawn from prints that fall below the threshold. Also control for earnings dates and the move the underlying has already made.
  - Sample size: a few hundred independent events after grouping same-day repeats. Also correct for testing many signals at once.

I haven't pulled or rendered any market data.
```

## quantfinancetogo

```text
My knowledge base covers very little of this. Most of the answer below is my own reasoning, not cited guidance.

1. Partial open interest (e.g. 9,000)
- Not covered. None of my retrieved sources mention open interest, sweeps or partial states.
- My reasoning: treat it as a separate partial state and don't force it into open or gone. If you need a number, a common choice is the fraction retained: (next open interest − prior) / print size. Here that's (9,000 − 5,000) / 10,000 = 0.4. You could call 0.5 or more "mostly open", but that cut has no source behind it. Pick it before looking at results.

2. Blocks and splits
- Not covered.
- My reasoning: keep sweeps as the main rule. Record blocks and splits as separate labels so you can test them as variants later, rather than mixing them into the $1M and size totals.

3. Main limits
- Hedges (partly covered): market makers delta-hedge the direction of options they trade. A print may be a hedge, or the other side of one, and say nothing about direction. Source: concepts.md, "How market makers make money", Part 35, raw/ig-DfF_G7CRae2.md. Date and URL unknown.
- Not covered: spreads, closing trades, and open interest being a net number.
- My reasoning: open interest nets opening against closing trades, so a rise or fall doesn't show who holds what. A sweep's side also doesn't show intent. Spreads and rolls can make one leg look large on its own.

4. Historical test
- Covered, general backtesting only: build the rule on one part of history and judge it on another. Mining enough rules finds patterns even in noise (best of 498 rules: +11% in sample, −28% out of sample). Avoid look-ahead and survivorship bias, and include costs. Source: concepts.md, "Backtesting", Part 20, raw/ig-DeWlPe2id2c.md. Date and URL unknown. The numbers come from simulations, not market data.
- Not covered: horizons, comparison group, minimum case count.
- My reasoning:
  - Fix horizons in advance, e.g. 1, 5 and 20 trading days.
  - Compare against other big sweeps on the same ticker that missed the size-above-open-interest filter, matched on days to expiry and date.
  - Watch for look-ahead: the next-day open interest label isn't known on the print day.
  - Cases overlap heavily across SPY/SPX/QQQ/NDX. Count independent dates, not prints. Roughly 100+ per group is my rough starting point, not a sourced number.

Coverage: no archive coverage or missing/deferred transcript counts were supplied for this run, so both are unknown.
```

## skydweller

```text
My sources in this run only touch on this topic, so most of the answer is my own reasoning.

Evidence in this run: the newest relevant item is from 2026-10-01. The structured index is stale and was left out. Archive coverage and the number of missing or deferred transcripts were not supplied, so I can't state them.

1. Next-day OI between the two values (e.g., 9,000)
My sources don't cover this. The closest point is in *"Someone asked me if NQ gamma levels run on OI or today's volume for 0DTE"* (kb-skydweller-07b18e4adfdd:raw/ig-Dd9rRw6gYsM.md, 2026-10-01, https://www.instagram.com/p/Dd9rRw6gYsM/). It says open interest is yesterday's open positions, live flow is what trades today, and contracts opened and closed the same day never show up in OI. It gives no fraction for a cut.
- My suggestion: add a separate partial state and store the raw fraction retained, (OI_next − OI_prior) / print size. For 9,000 that's 0.4.
- Any cut, such as 0.5, would be an assumption you set before testing, not a sourced value.

2. Blocks and splits vs. sweeps only
My sources don't cover this. I'd keep sweeps only as the main rule. Run blocks and splits as a separate group rather than merging them in, so you can see whether they behave differently.

3. Limits that matter most (my reasoning; only the same-day point is sourced)
- OI is a net number. Other traders opening or closing the same contract can hide or fake whether this print stayed open.
- A print can be a closing trade. The side tag doesn't tell you opening vs. closing.
- Hedges and spread legs can look like directional bets when they aren't.
- Same-day round trips never show up in next-day OI (same source as above).
- Reported OI lags by a day.

4. Testing on history
My sources don't cover horizons, comparison groups or case counts. My suggestions:
- Horizons: 1, 5, 20 trading days, and the time to expiry.
- Comparison group: same symbol, days to expiry and premium range, but where size stayed at or below OI, plus randomly chosen dates.
- Timing: measure from the print time, not the close.
- Case count: several hundred cases per group at least. Adjust for testing many groups at once, and split the data by date so the rules aren't tuned on the same period you test.
- SPY, QQQ and NVDA move together a lot, so the cases aren't independent. That makes a large sample more important.

This isn't financial advice.
```

## kobeissi-letter

```text
Short answer: my retrieved sources don't cover this method. None of them define sweep thresholds, how to label open interest (OI) changes, or backtest design. Everything below marked "reasoning" is my own view, not sourced guidance.

Sources found (newest retrieved: 2026-10-16):
- raw/x-2097687531387043862, 2026-09-09, https://x.com/KobeissiLetter/status/2097687531387043862: EWZ call notional OI at a record $20B. This is aggregate OI, not prints.
- raw/x-2105695485214224684, 2026-10-01, https://x.com/KobeissiLetter/status/2105695485214224684: Nasdaq futures speculative net long near 50% of OI. This is futures positioning, not options flow.
- raw/x-2095533196687356126, 2026-09-03, https://x.com/KobeissiLetter/status/2095533196687356126: 15.2B US options contracts traded in 2025. This is context only.

I wasn't given archive coverage or missing/deferred transcript counts, so both are unknown.

1. OI between the two values. Not covered by my sources. Reasoning: use a separate "partial" state. Measure retained share as (next-day OI − prior OI) / print size. At 9,000 that's 0.4. A cut at 0.5 is arbitrary, so store the fraction and don't collapse it into a label.

2. Blocks and splits. Not covered. Reasoning: store the tags separately. Blocks are often negotiated or hedged trades, and splits can double-count one order. Test sweep-only against all types.

3. Limits. Not covered. Reasoning, roughly in order of weight:
- OI is a net number. Opens and closes by other traders offset each other.
- The side tag doesn't show whether a print opens or closes a position.
- Spread and roll legs look like single directional bets.
- Dealer or stock hedges cancel the directional read.
- SPX and NDX are dominated by index hedging.
- OI is reported once a day, so there's a lag.

4. Backtest. Not covered. Reasoning:
- Horizons: 1, 5 and 20 trading days, plus the time to expiry.
- Comparison group: same underlying, same day-of-week and volatility regime, with random or below-threshold prints as the control.
- Cases: a few hundred independent events per symbol. Group prints from the same day into one event. Correct for testing many symbols and horizons at once.

Research framing only, not financial advice.
```

## stock-talk-weekly

```text
Stock Talk Weekly: answer from this archive only

Evidence status: I found two relevant passages. Neither has a publication date, URL or video ID; dates appear only in the file names. The structured index is stale, so it was left out. I wasn't given the archive's coverage or its count of missing or deferred transcripts, so I can't report them.

1. Partial open-interest state between the two values: My sources don't cover this. They have no rule for labelling open interest between the two values and no fraction of print size for a cut. My own view, not sourced: use a separate "partial" state. Record the share of the print still open, (OI_next − OI_prior) / size, rather than one fixed cut.

2. Blocks and splits: My sources don't cover this either. None of the retrieved passages discusses sweep, block or split tags.

3. Limits of the method: The sources don't cover hedges, spreads, closing trades or open interest being a net number. The closest material:
- The host hedges his own portfolio when the S&P 500 closes below the daily 21 EMA, with hedges of about 2–3%. He adds size below the 50 SMA (2025-10-08 … workshop episode 5 …420376, date unknown). This shows index options are often hedges, but it says nothing about reading flow.
- Short interest above 15% counts as "significant" and above 25% as "explosive" (same source). That is a stock-level filter, not an options method.

My own view: for SPY, SPX, QQQ, NDX and IWM, hedges and spread legs are likely the biggest problem. One trade can open one leg and close another, and open interest can't separate those.

4. Back-testing horizons, comparison group and sample size: My sources don't cover this. There are no horizons, comparison groups or minimum case counts. One passage rejects low-probability "lotto ticket" trades in favour of strong fundamentals (2024-06-13 … thesis workshop 12 …637087, date unknown), but that doesn't help here.

My own view: test 1, 5 and 20 trading days. Compare against matched prints below the threshold and against random days for the same underlying. Treat a few hundred independent events per underlying as a minimum, and de-cluster same-day prints.

This is research method only, not financial advice.
```
