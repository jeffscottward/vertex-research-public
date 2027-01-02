# Knowledge-base answers: same-day SPX condor at the expected move

Asked on 2027-01-01 through the local knowledge-base chat on the rig. Each knowledge base got the same question and answered alone, without seeing the others. The answers are research input. They authorize no trade. The text below is unchanged.

## Question

```text
Research design question for a historical backtest. Research only, no trade advice and no order.
Strategy under test, from a public video: a same-day-expiry (0DTE) SPX iron condor. The short put and the short call sit one expected move for the day away from spot. Wings are 20, 30, 40 or 50 points wide. The position closes as early in the day as possible at a profit of 15 to 30 percent. The video does not say when to enter, how to compute the expected move, or when to take a loss. The data are real SPX 0DTE bid and ask prices from January 2025 to December 2026, about 500 sessions.
Answer each point from your own archive. Cite the source and its date for each claim. Say 'no source' where your archive has nothing, and mark your own reasoning as reasoning.
1. Entry time: which entry time or window should be the primary test, and which one or two alternatives are worth a check?
2. Expected move: which definition should set the short strikes at entry (at-the-money straddle price, a fraction of it, implied volatility scaled by the time left, or VIX/16)?
3. Loss rule: which single loss rule should be tested against having none (for example a multiple of the credit, or a touch of the short strike)?
4. Time exit: when should a position that reached neither rule be closed?
5. Day filters: should any days be left out (for example scheduled news), and should that be the main test or a side check?
6. What evidence would show that the rule does not work?
Keep the answer under 450 words.
```

## define-your-risk-instagram

Thread `d73a2da3-d0e4-484c-8825-6cc0a548095a`.

```text
# 0DTE SPX Iron Condor Backtest Design (DefineYourRisk Instagram archive only)

**Evidence limits:** I found two relevant sources, and neither has a publication date or URL. The structured index is stale, so I left it out. I wasn't given archive coverage or missing-transcript counts, so both are unknown.

- **S1:** `source-index.md`, date unknown, no URL
- **S2:** `normalized/De4151GNHfD.md`, date unknown, no URL (Instagram ID De4151GNHfD, inferred from the filename)

### 1. Entry time
**No source.** My archive says nothing about when to enter a 0DTE trade.
*Reasoning:* Make a fixed time shortly after the open the primary test, for example 10:00 ET, when early quote noise has settled. Check two alternatives: 9:45 and 12:00 ET. Fix all three before running anything so you aren't picking the best one after the fact.

### 2. Expected move
S1 (date unknown): the one-standard-deviation expected move can be estimated from price, implied volatility and time left. S1 also says "the ATM straddle costs roughly 80% of the one-standard-deviation move." It calls this a simplified Black–Scholes approximation, not an exact price.
*Reasoning:* For the primary test, use implied volatility scaled by the time left in the day, taken from that day's 0DTE chain. This is the same as the ATM straddle mid divided by about 0.8. If you used the raw straddle price, your strikes would sit at about 0.8 standard deviations, not one. VIX/16 uses 30-day volatility and ignores the time of day, so make it a side check only.

### 3. Loss rule
S2 (date unknown): the iron condor passes a risk test because its maximum loss is defined. The strategy should come after you set a dollar loss limit. S2 does not give a stop rule.
*Reasoning:* Test one rule against no stop: close when the condor's ask reaches 2× the credit received. Fill the exit at the ask, not the mid. A touch of the short strike is a trigger based on the index price, which is more path-dependent, so keep it as an alternative.

### 4. Time exit
**No source.**
*Reasoning:* Close at a fixed time late in the day, such as 15:45 ET, at the bid or ask. Also run a version held to the settlement value, so you can see how much the late close changes results.

### 5. Day filters
**No source.**
*Reasoning:* The main test should use every session. Leaving out days with scheduled news (FOMC, CPI, jobs report) should be a side check. If those days are removed from the main test, the tail risk it measures shrinks, and that risk is exactly what a short-volatility structure needs tested.

### 6. Evidence the rule fails
S1 (date unknown): fixed profit targets can be "a substitute for thinking." The test that matters is the expected value of what is left in the trade against its remaining risk.
*Reasoning:* The rule fails if any of these hold:
- Average P&L per trade after bid/ask costs is zero or negative.
- A handful of loss days wipe out the gains.
- Results change sign across entry times, wing widths (20 to 50) or the 15% to 30% profit targets.
- The first year works and the second doesn't.
- The 15–30% early exit doesn't beat holding to the time exit.

Also report the worst day, maximum drawdown and average loss against average win, not just the win rate. With about 500 sessions and several settings tested, assume some of the apparent edge comes from picking the best result.

This is for research only. It is not trade advice.
```

## bridgingcycles-instagram

Thread `39e08bac-8a8e-4500-b4e0-15d105b93816`.

```text
# 0DTE SPX iron-condor backtest design (archive answer, research only)

**Evidence:** Two sources. The newest was published 2026-08-29.
- **S2:** `Dco_Zg9Rc7k`, "A creator's short-duration SPX iron-condor routine and its risk caveats", 2026-08-29, https://www.instagram.com/p/Dco_Zg9Rc7k/
- **S1:** `concepts/zero-dte-iron-condors.md`, "Zero-DTE iron condors". Publication date unknown, no URL. It refers to a September 5, 2026 lesson, but that lesson's source was not retrieved.

**Limits:** The structured index is stale. Archive coverage and missing or deferred transcript counts were not supplied, so they are unknown. S2 describes a different creator's routine from your video: 100-point wings and a 25% profit target. It is context, not the video under test.

### 1. Entry time
- **Archive:** The creator enters between 9:35 and 9:45 (S2).
- **Reasoning:** Make 9:35–9:45 ET the primary test. Check two alternatives: around 10:30 and around 12:00.

### 2. Expected move
- **Archive:** No source. S2 puts the short strikes "beyond the day's expected move." S1 says the expected-range calculation is missing.
- **Reasoning:** Primary: the at-the-money 0DTE straddle mid-price at entry. It is observable in your bid/ask data. Side check: implied volatility scaled by the square root of time left. Treat VIX/16 as a rough proxy only, because it measures 30-day volatility, not same-day volatility.

### 3. Loss rule
- **Archive:** No source. S1 says full loss rules are missing and that one large capped loss can outweigh many small gains.
- **Reasoning:** Test a 2× credit stop against no stop. Fill the stop at the ask, not the mid.

### 4. Time exit
- **Archive:** No source for a time exit. S1 and S2 say the profit exit often comes within one or two hours.
- **Reasoning:** Close at 15:45 ET to avoid settlement and pin risk. Side check: hold to settlement.

### 5. Day filters
- **Archive:** The creator usually skips major-news days. He prefers a falling VIX, a quiet one-day VIX, and a supportive comparison of 7-day implied vs 5-day realized volatility (S2, S1). The thresholds are not given.
- **Reasoning:**
  - Main test: every session, unfiltered. This avoids fitting the filter to the results.
  - Side check: leave out FOMC, CPI and NFP days using a calendar fixed in advance.
  - Report the filtered days separately.

### 6. Evidence that the rule does not work
- **Archive:** The creator's figures are unverified claims: about $30,000 in August, no losing August day, and the profit target hit about 93% of the time. S2 gives no sample size or backtest, and S1 calls these claims unverified.
- **Reasoning:** Any of these would count against the rule:
  - Mean P&L per trade at or below zero after bid/ask fills and fees, with a bootstrap confidence interval that includes zero.
  - Worst losses or drawdown wiping out months of gains.
  - Results that only hold for one wing width, one profit target, or one entry time. That points to data-mining across the 4 widths × profit-target range × entry times.
  - Results that fall apart out of sample. Split the data by time, for example develop on 2025 and test on 2026.
  - A real win rate well below the creator's ~93% figure, with losing trades that are larger than the rule implies.

Pre-register the full grid before running it and report every configuration.

This is research design only. It is not trade advice, and no order was placed.
```

## kwaant

Thread `b4aebca0-ee1f-4de4-94a8-fc2e42483733`.

```text
## 0DTE SPX iron condor: test design

**Archive scope:** My archive covers futures backtesting. I found nothing on options, 0DTE, iron condors, expected move or SPX. Every options-specific point below is my own **reasoning** and has no source. I wasn't given the archive coverage or the count of missing transcripts, so both are unknown.

**1. Entry time.** No source.
- *Reasoning:* Pick one primary time before looking at any results, for example 10:00 ET. That is after the opening volatility settles.
- Check 09:45 and 12:00 as alternatives.
- The archive does support fixing every rule up front. It says to write the exact entry, stop and target ([ig-Df_B4s9jUv1](https://www.instagram.com/p/Df_B4s9jUv1/), 2026-11-21; [ig-DgCMwtSv6zH](https://www.instagram.com/reel/DgCMwtSv6zH/), 2026-11-22).

**2. Expected move.** No source.
- *Reasoning:* Use the price of the at-the-money straddle at entry, with the mid taken from the real bid and ask. It comes straight from your data and needs no model.
- VIX/16 is a 30-day measure, so it is the wrong horizon for one day. Fractions of the straddle add free parameters.

**3. Loss rule.** No source specific to options.
- *Reasoning:* Test one rule against none: close at 2× the credit received, priced at the ask.
- The archive warns that small changes to a stop can flip the whole result ([ig-Dez7kVOS_Zc](https://www.instagram.com/reel/Dez7kVOS_Zc/), 2026-10-22).
- It also says to measure how far winners move against you before setting stops (concept note, undated, citing Df6ROOFtSrt).
- So run 1.5×, 2× and 3× only as a sensitivity check, not to pick a winner.

**4. Time exit.** No source.
- *Reasoning:* Close at 15:45 ET at the real bid and ask, rather than holding to settlement. Also report hold-to-settlement as a side check.

**5. Day filters.** No source on news days.
- *Reasoning:* Make the main test cover every session. Run a version without FOMC, CPI and jobs-report days only as a side check.
- The archive's view is that edges should have a reason, and that the raw behavior after the event comes before any filters ([ig-DgEsHGyPNV1](https://www.instagram.com/reel/DgEsHGyPNV1/), 2026-11-23).

**6. Evidence the rule doesn't work.**
- **Costs:** The result disappears once you fill at bid and ask on all four legs, opening and closing. The archive says to add real costs ([ig-Df_B4s9jUv1](https://www.instagram.com/p/Df_B4s9jUv1/), 2026-11-21).
- **Held-out data:** It fails on a period you held back. The archive says to lock data away and test there last (same source). *Reasoning:* Build the rules on 2025 and test on 2026.
- **Sensitivity:** It only works for one wing width, one profit target or one entry time ([ig-Dez7kVOS_Zc](https://www.instagram.com/reel/Dez7kVOS_Zc/), 2026-10-22).
- **Many trials:** The grid has 4 wing widths × a range of profit targets × entry times × loss rules. *Reasoning:* Adjust for the number of trials, for example with a deflated Sharpe ratio.
- **Tail losses:** A high win rate can hide a few large losses that wipe out months of gains. *Reasoning:* Report the worst day, the largest drawdown and the return on the margin at risk.
- **Sample size:** About 500 sessions is short, and a test on years you didn't build on is preferred ([ig-DgEsHGyPNV1](https://www.instagram.com/reel/DgEsHGyPNV1/), 2026-11-23).
- **Fills and delay:** The result drops sharply when every entry is delayed by one bar (concept note "Costs, fills and data pitfalls", undated, citing DgJ0PMkPGXb).

This is research design only, not trade advice.
```

## figuringoutmoney

Thread `2f8ff991-78ed-4996-ad8f-0396cfb0bd43`.

```text
# 0DTE SPX Iron Condor Backtest Design (research only)

**What the archive covers:** Only two retrieved sources apply, and neither has a publication date or URL. The structured index is stale, so structured evidence is left out. I can't report how complete the archive is or how many transcripts are missing or deferred, because this run didn't supply those counts. `newest_retrieved_publication_date`: null.

**1. Entry time**
- **No source.** My archive has nothing on when to enter 0DTE iron condors.
- *Reasoning:* Use a fixed entry around 9:45–10:00 ET as the main test, after the opening spread widening settles. Check 9:35 and 11:00 or 12:00 as alternatives. Later entries collect less credit but have less time to run.

**2. Expected move**
- The Signal Catalog (`kb-figuringoutmoney-3b3e9bc0611d:concepts/signals.md`, date unknown, no URL) says to take the daily expected move straight from the options chain. It says Silva prefers this to the VIX Rule of 16, which he claims "ignores current market conditions and prices risk too wide." This is unverified creator commentary, not a tested fact.
- *Reasoning:* Main test: the at-the-money 0DTE straddle mid at entry. Side check: VIX/16, as a contrast. The source doesn't say what fraction of the straddle to use, so don't add a fraction in the main test.

**3. Loss rule**
- **No source** for a stop based on a credit multiple or a strike touch.
- Related guidance from the Risk Management source (`.../concepts/risk-management-prop-firms-psychology.md`, date unknown), which cites post `C2TIaDOv2cp`: never add to a losing position, and never size up right after a loss. Sizing at about 25% of the maximum allowed is attributed there to Silva (post `C2TIaDOv2cp`, dated 2024-01-19 in its file path).
- *Reasoning:* Test one rule against no stop: close when the condor's ask reaches 2× the credit received. Price fills at bid/ask, not mid.

**4. Time exit**
- **No source.**
- *Reasoning:* Close at 15:45 ET at the ask. This avoids the last 15 minutes of gamma and settlement risk.

**5. Day filters**
- **No source** on leaving out days with scheduled news (FOMC, CPI, NFP).
- *Reasoning:* Run all days as the main test. Leaving out event days is a side check, defined in advance to avoid data-snooping.

**6. What would show the rule fails**
- *Reasoning:* Any of these would count against it:
  - Expectancy is negative or near zero after paying the full bid/ask spread.
  - A few days with large losses wipe out the many small wins.
  - Results only hold for one wing width or one entry time.
  - The first and second halves of the sample disagree.
  - Breach days come more often than the expected move implies.
  - Days where any single loss goes past the 2% max-loss cap in the Signal Catalog's Vertex policy reminder (that's a Vertex rule, not something Silva says).
  - The supporting example in the Risk Management source (post `DfIWxh3S4Cx`, file path dated 2026-10-31): losing 10% of equity on a day the S&P falls 2.5% means running about 4–5× index volatility.

None of this is trade advice.
```

## trading-verrillo-aleks

Thread `e274d78a-27a8-461a-bded-b9d4f3f11cb4`.

```text
# 0DTE SPX iron condor backtest design: what this archive supports

Both retrieved sources are **Aleks Rosme** videos. No VerrilloTrading source came back for this query. The archive coverage and missing or deferred transcript counts were not supplied, so I can't state them. The structured index is stale, so this answer rests on two excerpts only.

- **S1:** "How to Avoid Low Probability Conditions", 2026-09-05, video pIycqRtYYMU
- **S2:** "Hidden Force Behind SPX 0DTE Options", 2026-08-10, video o89Z7LyLkkE

Neither source tests iron condors.

**1. Entry time**
- No source gives a condor entry time. S2 mentions a 9:40 example, but it is a retest of a gamma level for a directional trade, not an entry rule.
- *Reasoning:* make 10:00 ET the main test, after the opening volatility settles. Check 9:45 and 12:00 as alternatives. Fix the entry time before looking at results.

**2. Expected move**
- S2 works out a daily implied range from 0DTE at-the-money implied volatility, using two deviations. In one case it capped the move near 7760, below a 7775 level.
- S1 says absolute implied volatility means little without IV rank.
- No source covers the straddle price or VIX/16.
- *Reasoning:* make the primary definition at-the-money implied volatility × √(time left). Compare it with the at-the-money straddle mid price as a robustness check. Record VIX/16 but don't use it to set strikes, because it isn't a 0DTE measure.

**3. Loss rule**
- No source.
- *Reasoning:* test a loss at 2× the credit received (marked on the ask) against having no loss rule. A short-strike touch is a reasonable second rule, but test one rule at a time.

**4. Time exit**
- No source. S2 notes that 0DTE gamma changes many times during the day and peaks near expiration.
- *Reasoning:* close at 15:30 ET, or at 15:45 as a variant. Fill at the quoted bid or ask, not the mid price.

**5. Day filters**
- S1 sorts days into regimes by VIX: below 15 is calm, about 15–25 is normal, above 25–30 is very high. Its example is April 2025, with VIX near 35. It also says to change risk and targets by regime, not the entry method.
- S2's example day was after NFP with a low VIX.
- No source says to leave out scheduled news days.
- *Reasoning:* run the main test on all days. Then add side checks that split the results by VIX bucket, with and without the main scheduled releases (CPI, FOMC, NFP). Don't tune the filter afterwards to fit the results.

**6. Evidence the rule doesn't work**
All of this is reasoning, since no source covers it:
- Expected value per trade is zero or negative after paying the bid/ask spread.
- The profit comes from a small number of sessions, or only from the April 2025 stress period (S1) or from calm periods, and doesn't hold across the VIX buckets.
- A handful of full-width losses wipe out the gains, which shows up as a large gap between average and median results and a bad worst decile.
- Results fall apart with small changes to entry time, wing width, or profit target (check 15%, 20% and 30%).
- The first half of the data (2025) and the second half (2026) give opposite results.
- The result doesn't beat random-strike condors with the same credit.

For future runs, S2 suggests gamma and charm levels as another way to split the results, but it gives no condor results.

This is research design only, not trade advice.
```

## inthemoneyadam

Thread `34e8de4b-cf38-4c0e-8eec-0663457d260b`.

```text
# 0DTE SPX Iron Condor Backtest Design: In The Money Adam Archive Only

**Evidence status:** My archive has almost nothing on 0DTE iron condor mechanics. None of the passages I retrieved has a declared publication date. Some dates below come only from the archive index listing (`index.md`), and the index file itself has no known date. The run did not supply archive coverage or missing/deferred transcript counts, so both are unknown.

**1. Entry time**
- No source.
- Reasoning: Use one fixed entry time as the primary test, such as 10:00 ET, after the opening auction. Check 09:45 and 12:00 ET as alternatives. Report every window you try, because testing many windows and keeping the best one overfits.

**2. Expected move**
- The index lists *Robinhood $500 Small Account Challenge Ep. 5* (index date 2019-04-30, `sources/K1eoO9UIzXI.md`). Its summary says it shows how to calculate an expected earnings move from a straddle price. I retrieved only the index summary, not the passage, and it covers earnings, not 0DTE SPX.
- Reasoning: For the primary test, use the at-the-money straddle mid at entry, from bid/ask. Check implied volatility × √(time left) as a side test. Skip VIX/16 as the primary: it is a 30-day measure, not a same-day one.

**3. Loss rule**
- *Risk Management 101* (UtZbnQfN7r8, date unknown, https://www.youtube.com/watch?v=UtZbnQfN7r8) says every trade needs an entry, a stop loss and a take profit before entry. It does not give a value.
- Reasoning: Test one rule against having none: close when the condor's ask reaches 2× the credit received. A touch-of-strike rule is noisier in 0DTE, so leave it as a possible later check.

**4. Time exit**
- No source.
- Reasoning: Close at a fixed late time, such as 15:45 ET. Treat holding to cash settlement as a separate variant.

**5. Day filters**
- *Ep. 4* (fhRiTrZjLAo, date unknown, https://www.youtube.com/watch?v=fhRiTrZjLAo) says to avoid holding biotech stocks through clinical trial results. That is a catalyst rule for single stocks, not SPX.
- *CPI Report: What to Expect (12/13/22)* (iVhCxX14Av0, https://www.youtube.com/watch?v=iVhCxX14Av0) covers CPI as a market event. The date is only in the title; publication date is unknown.
- Reasoning: Keep all days in the main test. Run a side check that excludes CPI, FOMC and jobs-report days, with the event calendar fixed before you look at results.

**6. Evidence the rule fails**
- The index lists *How People Get Rich Off 0DTE Options* (index date 2019-08-31 is a different video; this one is 2022-09-30, `sources/9JcBKt-B-Xo.md`). Its summary says I argue 0DTE is mostly gambling because gamma gives huge leverage. That is my view, not a test result, and I have only the summary, not the passage.
- Reasoning: Any of these would show the rule does not work:
  - Average P&L after fills at the quoted bid/ask is ≤ 0.
  - A few tail days erase months of gains (check worst-day loss against average credit).
  - Results flip sign across the two years, across entry windows, or when the expected-move definition changes.
  - Results are no better than randomly timed entries at the same width.

This is research design only. It is not trade advice, and I have placed no order.
```

## spreadstrader

Thread `43464613-19dd-4c8c-8fab-ca27e28edc78`.

```text
# 0DTE SPX iron condor backtest design: what my archive covers

**Archive scope:** Only two passages came back for this query, and neither has a publication date. The newest retrieved publication date is null. The structured index is missing or stale. I don't have the archive coverage figures or the missing/deferred transcript counts for this run, so I can't state them.

**What the archive does say:**
- No transcript explains iron condors. The one reel my topic map tags as "iron condor" (DfNe90Rir_k) is actually a calendar reel. Source: *Other options strategies he discusses*, kb-spreadstrader-2e5a99278c39:concepts/other-options-strategies.md (date unknown, no URL).
- From late 2025 on, the channel's message is "calendar spreads are all I teach" (same source).
- The archive has no 0DTE, SPX or expected-move rules. Even for calendars, the public corpus gives no hard stop-loss level, no rule for closing before expiry and no bid-ask minimums. The exact rules are said to sit in the paid mentorship (t8RRqxTnfpk [42:00]). Source: *Long call calendar spreads*, kb-spreadstrader-2e5a99278c39:concepts/calendar-spreads.md (date unknown; the video date isn't in the excerpt).

So I have **no source** for any of your six points. Everything below is **my own reasoning**, not channel guidance.

## 1. Entry time
**No source.**
- **Reasoning:** Make a fixed time after the open, such as 10:00 ET, the main test. That avoids the wide quotes right at the open. Check 9:45 and 12:00 ET as alternatives.
- Fix all three before you look at results.

## 2. Expected move
**No source.**
- **Reasoning:** Use the at-the-money straddle mid at the entry time as the main definition, because it comes straight from your bid/ask data.
- Run 0.85× straddle as a side check.
- IV scaled by the time left is a reasonable second check. VIX/16 is a full-day figure that ignores intraday time decay, so it's the weakest of the four.

## 3. Loss rule
**No source.** The nearest thing I have: the channel's calendar guidance gives no hard stop either (calendar-spreads.md).
- **Reasoning:** Test a stop at 2× the credit received, measured as the cost to close at the ask, against no stop.
- A touch of the short strike is a second candidate, but it's noisy at 0DTE.

## 4. Time exit
**No source.**
- **Reasoning:** Main test: close at 15:30 ET. Alternative: hold to settlement.
- Model the settlement risk explicitly, including the 16:00 versus 16:15 ET timing.

## 5. Day filters
**No source.**
- **Reasoning:** Run the unfiltered sample as the main test, so you don't go looking for the filter that works best.
- As a side check, leave out days with CPI, FOMC, NFP and triple-witching events. Use a calendar of those events set in advance.

## 6. Evidence the rule fails
**No source** on the channel's side.

**Reasoning:** The rule fails if any of these hold:
- Net expectancy is ≤0 after you fill at bid/ask (not mid) and pay fees.
- A few tail days wipe out the many small wins. Check max drawdown relative to the monthly wins.
- Results flip sign across the four wing widths, the entry times or split halves of the sample (2025 vs 2026).
- The win rate is high but below the breakeven rate implied by the ratio of average loss to average win.
- The stop variant doesn't beat the no-stop variant out of sample.

One caveat: about 500 sessions give you only a handful of real tail events. Add a bootstrap confidence interval on expectancy.

This is for research only. It isn't trade advice and no order was placed.
```
