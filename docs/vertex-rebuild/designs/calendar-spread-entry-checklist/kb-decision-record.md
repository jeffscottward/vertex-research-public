# KB decision record: calendar spread entry checklist

- Card: `vertex-calendar-spread-checklist-spreadstrader`
- Date: 2026-11-29
- Scope: research checklist only ([calendar-spread-entry-checklist.md](../../../specs/strategies/calendar-spread-entry-checklist.md)). It touches no order, execution, arming, risk gate or capital allocation path.
- Rule: method questions of trading research jobs go to the trading knowledge bases, not to the owner (owner decision 2026-11-14, owner Discord message (private)). A knowledge-base answer is research input. It never authorizes a trade.

## Neutral method question

Sent unchanged to each knowledge-base agent of the kb-chat service on the research host:

> Neutral research question. Structure: a long calendar spread (sell a near-dated option, buy the same strike at a later expiry, net debit), held as a multi-week to multi-month position. (1) What should be checked before entry: implied-volatility level, IV term structure (near-leg IV versus far-leg IV), scheduled events (earnings, FOMC), strike choice, days to expiry of each leg, liquidity? (2) What are the main ways this trade loses money? Use only your own knowledge base. For each point your knowledge base does not cover, write 'not covered'. Do not argue a side. Answer in at most 230 words with source citations (file or post id).

## Answers

Each block is the agent's full reply, as plain text. The agents answer only from their own archive.

### `define-your-risk-instagram` (thread `cef17ad5-6912-430d-9e93-2e84da9195a3`, 28 s)

```text
# Long calendar spread: what my knowledge base covers

My archive has one relevant post, **DbY5IZqNwNh**. It is about a **diagonal** used for earnings, not a pure calendar, so it only partly applies. Publication date and URL are unknown. The archive's coverage and its count of missing transcripts were not supplied.

**(1) Pre-entry checks**
- **IV term structure:** Covered. The post calls the structure a "vol term structure bet" that applies when short-dated vol is high compared with longer-dated vol. Its example is 1 week versus 1 month (DbY5IZqNwNh).
- **IV level:** Partly covered. It calls the trade "an implied volatility bet" because a bought call diagonal is net long vega (DbY5IZqNwNh). It gives no level thresholds.
- **Scheduled events:** Earnings are covered as the use case (DbY5IZqNwNh). FOMC: not covered.
- **Strike choice:** Not covered for a same-strike calendar. The post only discusses the strike gap in a diagonal, which makes it a directional bet (DbY5IZqNwNh).
- **Days to expiry per leg:** Only the 1-week/1-month example. Otherwise not covered.
- **Liquidity:** Not covered.

**(2) Main ways it loses money**
- Not covered explicitly. The post doesn't list loss modes.
- One related point: if the stock drops and the short leg reaches 80–90% of its max profit with plenty of time left, the author buys back the short leg and waits for a rebound (DbY5IZqNwNh). This is a management step, not a loss analysis.
- My own reasoning, not from the source: losses would likely follow from being net long vega and betting on term structure. That means far-leg IV falling, the term-structure gap closing, or a large move away from the strike. The source does not confirm this.

Multi-week to multi-month holding periods: not covered.
```

### `breadth-gamma-iv` (thread `3fede8c4-3e34-427b-ba4a-e5235e000107`, 28 s)

```text
**Scope:** Two sources were retrieved. Neither has a publication date or URL, and neither mentions calendar spreads directly. The archive's coverage and missing or deferred transcript counts weren't supplied, so I can't state them.

**(1) Checks before entry**
- **IV level:** not covered.
- **IV term structure:** partly covered. The KB says a front-month IV inversion (near IV above far IV) usually comes from a scheduled catalyst in the front expiry. It also says backwardation "often mean-reverts" but can "spike further before peaking" under systemic stress. Source: `inverted-iv.md` (date unknown, no URL).
- **Scheduled events (earnings, FOMC):** partly covered. The KB lists earnings, FOMC, CPI, elections and biotech binary events as causes of inversion when they fall inside the front expiry (`inverted-iv.md`). It says nothing on how to place a calendar around them.
- **Strike choice:** not covered.
- **Days to expiry of each leg:** not covered.
- **Liquidity:** not covered.
- **Risk framing:** use defined-risk structures only, with a maximum loss of ≤2% of net liquidation value per position (`index.md`, `inverted-iv.md`; both undated). A long calendar is a net debit; calling it defined-risk is my own reasoning, not in the sources.

**(2) Main ways it loses money**
- **Further stress in near-leg IV:** the KB says inversions can keep widening before they peak (`inverted-iv.md`). How that affects a calendar's value is my inference and isn't spelled out.
- **Negative dealer gamma:** below the zero-gamma flip, intraday ranges, gap risk and spot moves away from the strike can be larger than expected (`index.md`). Linking this to calendar losses is my reasoning.
- **Far-leg IV falling, spot moving through the strike, early assignment, wide bid-ask costs:** not covered.

This is research context only, not trading advice (`index.md`).
```

### `quantfinancetogo` (thread `1eda97bf-9538-498e-af9e-0b701c7ea3a7`, 28 s)

```text
# Long calendar spread: what my knowledge base covers

**Sources used:**
- **[S1]** `concepts.md`, "QuantFinanceToGo concepts". Publication date unknown, no URL.
- **[S2]** Part 30, "the Black-Scholes formula", published 2026-10-22, https://www.instagram.com/reel/Dey6117Chzb/

**Archive coverage:** 48 of 51 reels count as lessons [S1]. I don't have the number of missing or deferred transcripts. The structured index is stale.

## (1) Checks before entry

- **IV level:** The option price depends on σ, which is assumed constant. Real options each carry their own implied volatility [S2]. My knowledge base has no guidance on what IV level suits a calendar.
- **IV term structure (near-leg vs far-leg IV):** not covered.
- **Scheduled events (earnings, FOMC):** not covered.
- **Strike choice:** Implied volatility changes with strike (the smile), so each strike prices differently [S2]. The best strike for a calendar is not covered.
- **Days to expiry:** At S=K=100, the call costs 4.49 with 3 months left, 9.93 with 1 year and 15.08 with 2 years [S2]. For a short option, theta is income [S1]. How to choose each leg's expiry is not covered.
- **Liquidity:** Market makers earn half the bid-ask spread per trade [S1]. My inference: two legs means paying that spread twice, at entry and at exit. Specific liquidity checks are not covered.

## (2) Main ways it loses money

- **Large moves:** On the short option, gamma is a cost. It is earned back only if the stock moves the way implied volatility priced [S1]. My inference: a big move away from the strike hurts the spread.
- **IV changes:** Vega is the risk of an IV jump [S1]. My inference: the spread is net long vega, so a fall in far-leg IV hurts.
- **Model breaks:** Black-Scholes assumes constant volatility and no jumps [S2].
- **Term-structure shifts, events, early assignment:** not covered.
```

### `bridgingcycles-instagram` (thread `c867861d-5db4-45fa-bfc5-53e5ee4ae9c6`, 28 s)

```text
**Scope:** Neither retrieved source discusses calendar spreads. Both have unknown publication dates and no URL. Archive coverage and missing-transcript counts were not supplied.

**(1) Pre-entry checks**
- **IV level:** Not covered for calendars. The only related point is that higher IV may help a long option through positive vega (`concepts/long-calls-and-leaps-stock-replacement.md`, "Long calls and LEAPS stock replacement", date unknown).
- **IV term structure (near vs. far leg):** Not covered.
- **Earnings and FOMC dates:** Not covered.
- **Strike choice:** Not covered for calendars. The same source compares only in-the-money calls with higher-strike long calls.
- **Days to expiry of each leg:** Not covered. The same source only describes rolling a long call to a later date before its final decay period.
- **Liquidity:** Not covered.

**(2) Ways it can lose money (general Greek risks only, not specific to calendars)**
- **Debit loss:** A bought option can lose its whole debit (`long-calls...md`). Whether a calendar can lose its full net debit is not covered.
- **Gamma:** Exposure can change fast near expiry, and a short holding period does not prevent losses. Adding contracts adds gamma exposure (`concepts/option-greeks-and-expiration-risk.md`, "Option Greeks and expiration risk", date unknown).
- **Time decay:** It hurts the option buyer (`long-calls...md`).
- **Vega:** IV changes affect the position (`option-greeks...md`). A drop in IV in the far leg is not covered.
- **Early assignment and execution:** The archive's expiry examples leave these out (`option-greeks...md`). Assignment risk on the short leg is not covered.
- **Large moves in the underlying price:** Not covered.

**Limit:** The Greeks summarize risks but do not predict outcomes (`option-greeks...md`).
```

### `spreadstrader` (the creator's own reels)

No answer. The chat service refused the run twice with HTTP 403: "Cloud inference is blocked by an excluded or unapproved knowledge origin". This knowledge base is not on the service's approved list. Its 41 records in the master rule list were read directly instead (rule IDs `spreadstrader:*`). Approving the knowledge base for the chat service is an access decision for the owner; it is not part of this job.

## Master rule list

The master rule list is the rule file of the knowledge-bases repository (`trading/_master-rules/rules.jsonl`). Read on 2026-11-29: 2,933 records; 27 of them mention a calendar, a diagonal, a time spread or a term structure in the statement or the quote. This repository held an export of at most 8 cited records per rule cluster (2,646 of the 2,933) in *packages/api/src/server/master-rules-sources.generated.ts* (now stored in Postgres `master_rules`). The ones used:

|Record|Statement|
|---|---|
|`define-your-risk-instagram:options_structure:15`|Favor trades that win in 4 of 5 scenarios; avoid condors, butterflies and calendars, which win in 3 of 5.|
|`breadth-gamma-iv:regime:5`|VIX/VIX3M above 1.00 is an inverted (stressed) volatility term structure; above 1.10 to 1.20 is severe stress.|
|`skydweller:time_filter:3`|Expect IV to build before CPI, FOMC, NFP and OPEX and get crushed after.|
|`spreadstrader:exit:1`|Take profit on a calendar once the stock price crosses the strike (reel CMNA9r7hKYo).|
|`spreadstrader:exit:2`|Hold the calendar while the stock trades between the two break-even points (reel DfNe90Rir_k).|
|`spreadstrader:risk:3`|Choose strikes and expiries so that the lower break-even sits about 10 to 15% below the price (reel DfNe90Rir_k).|
|`spreadstrader:risk:2`|Expect an earnings calendar's maximum profit to shrink after the report, because IV falls on both legs (reel DYkiW1BxYEt).|

## Decisions

The step and row numbers are those of the checklist.

|#|Question|Decision|Why|Sources|
|---|---|---|---|---|
|1|Does the checklist need an IV term-structure step? The video gives none.|Yes: step 4. Row 4.2 reuses rule 4 of the strategy definition (far-leg IV at most 1.10 x near-leg IV). Row 4.3 records an inversion and its named cause; it is not a gate, because every candidate has a Fed decision date before a near expiry of 100 days or more. Row 4.4 records VIX/VIX3M.|`define-your-risk-instagram` treats the structure as a term-structure bet. `breadth-gamma-iv` has no source on calendars; it says that an inversion usually has a scheduled cause and can widen first.|`define-your-risk-instagram` (DbY5IZqNwNh), `breadth-gamma-iv` (`inverted-iv.md`), `breadth-gamma-iv:regime:5`|
|2|Does the checklist gate entries before earnings or Fed decisions? The video only says "we can sell into that fear".|No gate. Row 5.1 records the dates and whether one is within 5 sessions.|The knowledge bases say that IV builds before scheduled events and falls after them, but their evidence is for short horizons. For legs of 100 days or more, a fall of IV on both legs hurts the spread and a fall in the near leg alone helps it. No Vertex test separates the two, so a fixed waiting period would be an untested number.|`skydweller:time_filter:3`, `spreadstrader:risk:2`, `define-your-risk-instagram` (DbY5IZqNwNh), model checks in the checklist|
|3|Is the creator's "300% or more profit potential" an entry rule?|No. Row 6.6 records the ratio.|In the model at IV 30% only a strike far above the price reaches 300%, and there the spread loses at an unchanged price and has negative theta at entry.|Model checks in the checklist|
|4|Are liquidity and early assignment covered by a knowledge base?|No. Row 3.5 reuses the quote limits that the pick-list design proposes and row 6.7 records the round-trip cost; rows 5.2, 7.4 and 8.5 are Vertex defaults (basis A).|None of the four answers gives a liquidity rule or an assignment rule for calendars.|The four answers above; `docs/vertex-rebuild/pick-list-portfolio-construction.md`|
|5|Is the opposing view (avoid calendars) shown?|Yes, in "Alternatives considered" of the checklist.|The record is in the master rule list (confidence "high" in the rule file). The Vertex classification (`research/master-rules/classification.json`, cluster C386) puts it in class D, replaced by the outcome of debate X08. It agrees with the result as of 2026-11-29 (no entry).|`define-your-risk-instagram:options_structure:15`|

## Pathway to proving the strategy

Gate checks that exist as of 2026-11-29:

- Modeled backtest with a fixed pass rule: FAIL ([long-calendar-spread.md](../../../specs/strategies/long-calendar-spread.md)). Config C (100 / 200 days, 0.30 delta) passes on SPY and QQQ only.
- Options forms study on SPY with an IV term structure and the owner exit rule: config C earns in all three cost models but does not pass the study gate.

Evidence still missing: see "What is still missing before any real use" in the checklist. It is one chain: data vendor (owner decision), real-chain test, one set test of the mechanical checklist rows, owner decision on a two-expiry structure.
