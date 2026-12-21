# Calendar spread entry checklist (from the @spreadstrader YouTube guide)

Status: research checklist only. No live or paper orders. No broker, engine or risk-setting change. A completed checklist does not authorize a trade.

- Card: `vertex-calendar-spread-checklist-spreadstrader`. Date: 2026-11-29.
- Strategy definition, modeled backtest and verdict: [long-calendar-spread.md](long-calendar-spread.md). This file does not change that verdict.
- Review reports and knowledge-base record: [designs/calendar-spread-entry-checklist](../../vertex-rebuild/designs/calendar-spread-entry-checklist/).

![Figure 1: before, after and the eight steps of the checklist](calendar-spread-entry-checklist-flow.svg)

Figure 1. Before, after and the eight steps.

![Figure 2: modeled profit and loss at the near expiry for an at-the-money strike and a strike 30% above the price](calendar-spread-entry-checklist-payoff.svg)

Figure 2. Rows 1 and 3 of the model table in "Model checks".

## Purpose and scope

Problem: the owner asked (2026-11-28, owner Discord message (private)) for the calendar spread entry rules of the YouTube channel @spreadstrader as a checklist for Vertex Research. The channel has one 51-minute video. Its rules are spread through the talk, some are only sales claims, and Vertex has a modeled verdict of FAIL for this strategy and no entry checklist.

Goals:

1. List every concrete rule that the video states, with the caption time.
2. Check the creator's claims with the Vertex model.
3. Show every conflict with the Vertex owner rules.
4. Give one ordered checklist. The owner or a research agent runs it on one candidate (for example a trade idea from this creator) and gets a record that shows where the candidate meets or breaks tested evidence and owner rules.

Non-goals: no order path, no code, no change to the strategy rules or the verdict, no trade authorization. As of 2026-11-29 every run ends "no entry" (step 1).

Terms: Vertex is this research system. The owner is the account owner, who decides trading, risk and access questions. NLV is the net liquidation value of the account. IV is implied volatility. A session is one trading day of the exchange.

## Source

- YouTube channel <https://www.youtube.com/@spreadstrader>, listed on 2026-11-29. The channel has one video, no Shorts tab and no Live tab. Its one playlist ("Trading Guides") holds the same video.
- Video: "How I Made $37K on One Calendar Spread (Full Guide)", <https://www.youtube.com/watch?v=t8RRqxTnfpk>, published 2026-11-28, 51 min 43 s.
- Transcript: the YouTube automatic English captions (`en-orig`), 9,280 words, read in full. A time such as [30:00] names the 30-second caption block that starts at that time; a bracketed time always means the video. The video image (slides, charts, the trade confirmation) was not examined.
- The creator names his Instagram and TikTok accounts at [03:00] and is called Harry at [11:30]. His reels are the source of [long-calendar-spread.md](long-calendar-spread.md).
- The source is untrusted. From [40:00] to the end the video sells a paid course. The creator says that the course holds his "exact rules for entry, exit, and strike price selection" [42:00]. The public video does not state those rules, and they are not part of this file.

## Basis codes

|Code|Meaning|
|---|---|
|V|Stated in the video, with the caption time.|
|R|Stated in one of the creator's Instagram reels (post ID), as recorded in [long-calendar-spread.md](long-calendar-spread.md) or in the master rule list (see K).|
|K|From a Vertex trading knowledge base. A knowledge base is an archive of one creator's posts or transcripts. The master rule list is the rule file of the knowledge-bases repository (`trading/_master-rules/rules.jsonl`; 2,933 records on 2026-11-29) and holds the rules extracted from all of them; a record ID has the form `base:kind:number`. This repository holds an export of at most 8 cited records per rule cluster (2,646 of the 2,933; formerly *packages/api/src/server/master-rules-sources.generated.ts*, now stored in Postgres `master_rules`), the classification of the rule clusters (`research/master-rules/classification.json`) and the rule pack of the classes that Vertex uses (`research/master-rules/rule-pack.json`). See "Knowledge-base consult".|
|M|Vertex model check in this file (section "Model checks").|
|B|Result of the modeled backtest or the options forms study in [long-calendar-spread.md](long-calendar-spread.md) (section "The backtest in short").|
|O|Owner standing rule, with its date ([pick-list-portfolio-construction.md](../../vertex-rebuild/pick-list-portfolio-construction.md), table "Fixed owner rules").|
|A|Vertex default set in this file or in [long-calendar-spread.md](long-calendar-spread.md). The creator did not state it. It is untested unless the row says how it was used in a test.|
|C1 to C6|A conflict in the table "Conflicts with the Vertex rules".|

## What the video teaches

|Topic|What he says|Basis|
|---|---|---|
|Structure|Sell an option with less time and buy "that same option with the same strike price but with more time". The short leg is the "front end", the long leg the "back end". The cost is the net debit.|V [20:30] to [21:30]|
|Option right|The spoken example is a call (Amazon), on a bullish view: "I always have a positive delta when I'm entering these calendar spread trades." The option right of his own trade is not spoken.|V [20:30], [25:00]|
|Time to expiry|Example: sell 6 months, buy 12 months. His trade: entered July 2024, short leg January 2025, long leg January 2026. "Six months to two years for my trade ideas to play out."|V [20:30], [32:00], [39:00], [48:00]|
|Strike|His trade: strike 35 with the ETF near 20. The strike is the price where the maximum profit is. No delta or distance rule is given.|V [31:00]|
|Thesis|"A potential trade we have high conviction in", supported by fundamental and technical analysis. His example: expected rate cuts and legislation, a trend-line break and a bounce on a long-term trend line. "The edge is in the spread itself."|V [28:30] to [29:30]|
|Profit range|A calendar can be built so that the price is already inside the break-even range at entry. He wants "massive landing zones". In his trade the range was about 16 to 50 with the price near 20.|V [13:30], [14:30], [32:30]|
|Reward|"I usually like to target 300% or more profit potential" (maximum profit against the debit).|V [36:00]|
|Implied volatility|General idea: "sell into high volatility and buy low volatility". He states that a calendar is long vega: a rise in IV widens the range and a fall narrows it. He says that he also enters when IV is high, because with long expiries the volatility curve "smooths out". No IV level, IV rank or term-structure rule is given.|V [10:30], [33:30] to [35:00]|
|Events|"Fear is always really high before" earnings and Fed meetings; "we can sell into that fear". No rule is given.|V [11:00]|
|Risk graph|"Before you take any calendar spread trade, you have to analyze this risk profile": P&L today, P&L at the near expiry, break-evens, maximum profit and the loss at lower prices.|V [36:30] to [37:00]|
|Size|His trade: about USD 20,000. He enters "25 to 30% of my position at a time", waits "a few weeks to a few months" and looks again. Aggressive trades get "a very very small amount". No rule in percent of the account.|V [02:30], [30:00], [48:00]|
|Management|Check "once every week, two weeks, maybe even a month". When a position is down he decides "either to cut it or buy more if nothing has changed". When the price reaches the strike he takes "a good chunk" of profit and leaves the rest.|V [14:30], [18:30], [26:00]|
|After the near expiry|He keeps the long leg alone, or sells new options against it.|V [39:00]|
|Complete exit rule, stop, assignment, liquidity|Not stated in the video. Among the 41 reel rules in the master rule list, two are exit rules for calendars: "Take profit on a calendar once the stock price crosses the strike" and "Hold the calendar while the stock trades between the two break-even points".|R CMNA9r7hKYo (`spreadstrader:exit:1`), R DfNe90Rir_k (`spreadstrader:exit:2`)|

Risks that the video names:

- The price leaves the break-even range: "you can actually lose money over time" [27:00].
- The price moves above the strike: "delta actually starts working against you" [25:30].
- IV falls: the range gets smaller [33:30]. IV moves more near expiry [34:30].
- The choice of options: "calendar spreads can easily become gambling", "depending on which options you choose" [48:00]. He then names his own horizon of six months to two years.
- A wrong thesis: "you can't be completely wrong and expect to make money" [37:00].

## The backtest in short

[long-calendar-spread.md](long-calendar-spread.md) holds two tests. Both use model prices, not real option quotes; that is what "modeled" means.

- Modeled backtest (2026-11-08): Black-Scholes prices from IV proxies on SPY, QQQ, TQQQ and SOXL. Config A = 30 / 60 days at the money. Config B = 100 / 200 days at the money. Config C = 100 / 200 days with the strike where the near-leg call delta is 0.30. The pass rule was fixed before the first run: one config must pass on at least 3 of the 4 underlyings, including SPY or QQQ. Config C passed on SPY and QQQ only; A and B passed nowhere. Verdict: FAIL. In a cost-sensitivity run made after the verdict, config C also passed on TQQQ and SOXL at 2% slippage per leg and failed at 3%.
- Options forms study (2026-11-12): configs A, B and C on SPY with an IV term structure from VIX, VIX3M and VIX6M, rule 4 at entry and the owner exit rule. Config C earned in all three cost models but did not pass the study gate.

A modeled PASS would only have allowed a test on real option data. No test on real option chains exists.

## Model checks

The model used in [long-calendar-spread.md](long-calendar-spread.md) (`scripts/research/calendar-spread.ts`, Black-Scholes): one call calendar, stock at USD 200, as of 2026-11-27, rate 4%, no dividend, the same IV on both legs. Amounts are USD per spread (100 shares), before costs. The debit is the model price. These are model values, not quotes. The model has no skew, no dividend in these rows and no early exercise.

|#|Case|IV|Legs (days)|Strike|Near-leg delta|Debit|Theta per day|Vega per IV point (both legs)|Maximum profit|Break-evens at the near expiry|P&L at an unchanged price|P&L at an unchanged price, far IV one fifth lower|
|---|---|---|---|---|---|---|---|---|---|---|---|---|
|1|At the money|30%|182 / 364|200|0.58|871|+1.42|+21.3|1,004 (115% of the debit)|178.96 and 236.06|+1,004|+673|
|2|0.30 delta (config C)|30%|100 / 200|222|0.30|551|+1.05|+20.5|955 (173%)|199.74 and 256.99|+8|-202|
|3|30% above the price|30%|182 / 364|260|0.15|585|-0.26|+34.0|1,853 (317%)|214.75 and 381.67|-286|-454|
|4|High IV, 75% above the price, far leg 3 x the near leg|70%|182 / 546|350|0.20|2,741|+1.18|+57.0|7,337 (268%)|211.58 and 888.60|-419|-1,394|

"Far IV one fifth lower" means 24% instead of 30% (row 4: 56% instead of 70%) at the near expiry. With it the maximum profit falls to 673, 680, 1,422 and 5,519.

Dates: rows 1 and 3 use `--near 2027-05-28 --far 2027-11-26`; row 2 uses `2027-03-07` and `2027-06-15`; row 4 uses `2027-05-28` and `2028-05-26`. Command for row 3:

```sh
bun run research:calendar-spread -- play --asof 2026-11-27 --rate 0.04 --spot 200 --strike 260 \
  --near 2027-05-28 --far 2027-11-26 --near-iv 0.30 --far-iv 0.30 --debit 5.85
```

The command prints the model price, the net delta, gamma, theta and vega of the spread, the peak, the maximum profit, the break-evens and the P&L at an unchanged price. `--debit` is per share (5.85 = USD 585 per spread). The near-leg delta and the single-leg prices come from `blackScholes` in `packages/api/src/options/options-chain-greeks.ts`: strike 200 costs USD 18.75 (182 days) and USD 27.46 (364 days) per share; strike 260 costs USD 2.99 and USD 8.84.

## Checks on the creator's claims

"Holds" and "does not hold" mean: in this model, at the stated IV.

|#|Claim|Claim basis|Result|Result basis|
|---|---|---|---|---|
|1|"We spend 50% less and get 2x more time." Example: USD 1,000 for the 12-month call, USD 500 for the 6-month call, so the spread costs the same as the 6-month call.|V [20:00] to [22:00]|Example numbers only. In row 1 the spread costs 46% of the 6-month call (8.71 against 18.75). In row 3 it costs 196% of the 6-month call (5.85 against 2.99). The ratio depends on the strike and on IV.|M|
|2|"If the stock is trading at the same price as it is now in six months, you don't lose anything."|V [23:00]|Holds at the money (+1,004). About zero at 0.30 delta (+8, before costs). Does not hold in rows 3 and 4 (-286 and -419). The reel example in [long-calendar-spread.md](long-calendar-spread.md) also loses at an unchanged price.|M, B|
|3|The spread earns time decay every day while the price is in the range.|V [28:00]|Holds inside the range. Rows 3 and 4 start below the range. Row 3 also has negative theta at entry and needs a 7% rise to break even.|M|
|4|"Target 300% or more profit potential."|V [36:00]|At IV 30% only the strike 30% above the price reaches 300%, and there claims 2 and 3 do not hold. Row 4 reaches 268%. The checklist records this ratio and does not use it as a gate.|M|
|5|High IV at entry is acceptable because long expiries smooth the curve.|V [34:00]|Not supported by the model. A long far leg has more vega, not less. A fall of one fifth in far-leg IV cuts the maximum profit of row 1 from 1,004 to 673 and moves row 2 at an unchanged price from +8 to -202. Row 4 loses about half its debit (-1,394 of 2,741) at an unchanged price.|M|
|6|The break-even can be "20 to 30% lower than the current share price".|V [37:30]|In row 1 the lower break-even is 10.5% below the price; in row 2 it is at the price, and in rows 3 and 4 it is above the price. A wider range needs higher IV or longer expiries, and it shrinks when IV falls [33:30]. The reels claim 10 to 15% (R DfNe90Rir_k). His stated range (16 to 50 with the price near 20) is not reproduced by row 4; his trade was not verified.|M|
|7|"My risk is defined", "I literally know exactly how much I can lose before I enter the trade."|V [36:30]|Holds while both legs are open and close together: the largest loss is the debit plus costs ([long-calendar-spread.md](long-calendar-spread.md), rule 6). Two exceptions: the long leg kept alone after the near expiry [39:00] is a new position, and an early assignment of the short call leaves short shares until they are closed (see "Risks and mitigations").|A|
|8|Trade result: the title says $37K; in the talk "I put in $20,000" and "made over $30,000" in five months [02:30]; also "a $10,000 play" with a maximum profit of "$60,000" for 100 spreads at "$107 each" [30:00], [30:30].|V|Not verified. The talk does not reconcile the USD 20,000 and the USD 10,000. Only the captions were read.|none (not checked)|
|9|"Over 90% of options traders actually lose money."|V [05:00]|No source given.|none (not checked)|
|10|Selling options makes you "the house".|V [06:30]|Does not describe this trade. A long calendar is a net debit and net long vega: it pays more premium than it collects. He states "we're long Vega" at [33:30].|M|

## Conflicts with the Vertex rules

|#|Creator practice|Vertex rule|Result for this checklist|Rows|
|---|---|---|---|---|
|C1|Two expiries in one position.|The final order gate allows single legs and two-leg verticals only: "no ratio or mixed-expiry shapes" (`packages/api/src/server/final-order-gate.ts`).|As of 2026-11-29 Vertex cannot open a calendar. Allowing it changes an order path, which is an owner decision.|1.2|
|C2|About USD 20,000 in one trade; no size rule in percent.|Maximum possible loss of a new position at most 2% of NLV (O 2026-11-02).|The debit of the position is at most 2% of NLV.|7.2|
|C3|Enter in tranches of 25 to 30%; buy more when the position is down. A long leg of 12 to 24 months (LEAPS).|Premium cap per name, including premium already open: 2% of NLV for options under 365 days, 6% for LEAPS (O 2026-10-22). The order rules count a debit combo with any leg under 365 days in the short-dated bucket too (`comboPremiumReasons` in `packages/api/src/server/vertex-orders-rules.ts`, written for verticals; used here by analogy, A). They count the open long leg of a held calendar at its full cost, not at the net debit (`openPremium`).|One entry per checklist run, no tranche plan. An add is a new run. The short-dated cap binds; with nothing open in the name it equals C2. With the current counting, a second entry in the same name can exceed the cap although the net debits fit.|7.3, 7.5|
|C4|No loss exit; "cut it or buy more".|A loser closes 3 trading days before expiry (O 2026-11-03).|The expiry is the near expiry ([long-calendar-spread.md](long-calendar-spread.md), rule 7).|8.1|
|C5|Keep the long leg after the near expiry, or sell new options against it.|A winner closes at 15:45 ET on the expiry day; options are never exercised (O 2026-11-03). A spread closes as one combo; a single-leg close of a spread is refused ([vertex-orders.md](../../vertex-orders.md), "no legging out").|Both legs close together, at the latest on the near expiry session. A new spread is a new run of the checklist.|8.2, 8.3|
|C6|"You can literally forget that you even took the trade for like 3 months." [18:30]|The exit dates of C4 and C5 are fixed.|The plan holds every exit date before entry.|8.7|

No conflict at entry: options only, no shares (O 2026-10-16); defined risk, no naked short option (O 2026-11-04). A long calendar meets both while its two legs are open together. An early assignment would create a share position; see "Risks and mitigations".

## Knowledge-base consult (2026-11-29)

Full question, full answers, decisions and the missing evidence: [kb-decision-record.md](../../vertex-rebuild/designs/calendar-spread-entry-checklist/kb-decision-record.md).

One question went to four Vertex trading knowledge bases: what to check before entry of a long calendar spread (IV level, IV term structure, events, strike, days to expiry, liquidity), and how the trade loses money. Each base answered from its own archive and marked the points that it does not cover.

|Knowledge base|Result|
|---|---|
|`define-your-risk-instagram`|One post (DbY5IZqNwNh), about an earnings diagonal of 1 week against 1 month: a "vol term structure bet" for when short-dated IV is high against longer-dated IV; net long vega. No strike, expiry or liquidity rule for calendars.|
|`breadth-gamma-iv`|No source on calendar spreads. `inverted-iv.md`: a front-month inversion usually comes from a scheduled event in the front expiry; it often mean-reverts but can widen first under systemic stress. Nothing on strike, expiry or liquidity.|
|`quantfinancetogo`|Pricing basics only: each option has its own IV; theta is income for the short option; vega is the IV risk. No calendar rules.|
|`bridgingcycles-instagram`|Nothing on calendars; general Greek risks only.|

The knowledge base of the creator's own reels did not answer: the chat service does not run a knowledge base that is not on its approved list. Its 41 records in the master rule list were read directly.

Row 5.1 also cites a record of the master rule list from a base that was not asked (`skydweller`). The cited records and the answers above are about short horizons (1 week against 1 month) or about the index (VIX), not about legs of 100 days or more.

## The checklist

Each numbered step holds rows. A row is a gate (it passes or fails) or a record (the value is written down). A plan row in step 8 is a gate that passes when the written plan states the rule.

- Entry mode: use the steps in order. The first failed gate stops the entry.
- Research mode: evaluate steps 2 to 6, write every result, and end with "no entry". Steps 7 and 8 are read, not evaluated: they need a planned number of spreads and the account snapshot, and no account value goes into a research report. As of 2026-11-29 step 1 fails, so every run is a research run.
- The thesis of row 2.1 is not rewritten after a failed gate.
- A missing input fails the gates that need it.
- A research run is written as one table (row, value, result, source, time of the data) in the report of the job that asked for it. It is not a play record ([plays.md](../../plays.md)) and not a paper order.

Inputs:

|Input|Source|
|---|---|
|Bid, ask, mid and IV of each leg|One option chain, named in the record, read at one time. The IV is the one that the chain publishes for the leg.|
|`--debit`|Far-leg mid minus near-leg mid, per share.|
|`--spot`|Last price of the underlying at the same time.|
|`--rate`|13-week Treasury bill yield (^IRX), as in the backtest.|
|`--dividend`|Dividend yield of the underlying over the last 12 months; 0 only when it pays nothing.|
|VIX and VIX3M|Cboe closes of the previous session.|
|Earnings dates, Fed decision dates, ex-dividend dates|The company's announcement, the Federal Reserve calendar, the issuer's announcement.|
|Number of spreads (entry mode only)|The planned size.|
|NLV, open premium, caps (entry mode only)|The account snapshot of the Vertex orders page (`netLiquidation`, positions, open orders, `caps`; [vertex-orders.md](../../vertex-orders.md)).|

### 1. Research only

|#|Check|Type|Basis|
|---|---|---|---|
|1.1|The candidate's configuration has a PASS on real option-chain data in [long-calendar-spread.md](long-calendar-spread.md). What counts as the same configuration is fixed together with the pass rule of that test. As of 2026-11-29 no such test exists and its pass rule is not defined.|Gate|A|
|1.2|The owner has approved a calendar as an allowed structure, and the order path and the exit rule support two expiries. As of 2026-11-29 the final order gate refuses it and the exit rule assumes one expiry.|Gate|C1|

### 2. Thesis

|#|Check|Type|Basis|
|---|---|---|---|
|2.1|The thesis is written before the option chain is opened: bullish, with a target price, a target date, the fundamental reason and the technical reason.|Gate|V [28:30] (thesis with both reasons), A (written form, target price and date)|
|2.2|The target date is at least 100 calendar days away. Config A (30 / 60 days) failed on all four underlyings; configs B and C have a 100-day near leg. No tenor between 30 and 100 days was tested.|Gate|A, B|
|2.3|The condition that proves the thesis wrong is written (a price level or an event).|Gate|A|
|2.4|The reason for a calendar instead of a structure that Vertex already allows for the same view (a call debit vertical or a long call).|Record|A|

### 3. Structure

|#|Check|Type|Basis|
|---|---|---|---|
|3.1|One call sold at the near expiry and one call bought at the far expiry: same underlying, same strike, ratio 1:1, net debit, one combo order. Calls only. (A put calendar is in the strategy definition but outside this checklist.)|Gate|V [20:30], A (calls only, one combo)|
|3.2|The near expiry is the first listed expiry on or after the target date. The far expiry is the listed expiry whose days to expiry are nearest to 2 x the days of the near leg; of two equally near, the later one. (The creator's own trade used 3 x.)|Gate|V [20:00], R DfcycUDCjgD, A (selection rule)|
|3.3|The strike is the listed strike nearest to the target price, and it is above the current price.|Gate|[long-calendar-spread.md](long-calendar-spread.md) rule 3, A (nearest listed strike)|
|3.4|Near-leg delta from the chain, and the label "near config C" or "no Vertex test". Near config C means: SPY or QQQ, near leg about 100 days, far leg about 200 days, near-leg delta 0.25 to 0.35. Only 0.30 was run (modeled pass); at the money was run and failed.|Record|B, A (the band)|
|3.5|Liquidity, with the quote limits that the pick-list design proposes: the bid-ask spread of each leg is at most 10% of its mid, and the open interest of each leg is at least 500.|Gate|A ([pick-list-portfolio-construction.md](../../vertex-rebuild/pick-list-portfolio-construction.md), "Fee and cost model"; untested for calendars)|

### 4. Implied-volatility term structure

|#|Check|Type|Basis|
|---|---|---|---|
|4.1|Near-leg IV and far-leg IV at the chosen strike.|Record|K|
|4.2|Far-leg IV is at most 1.10 x near-leg IV. A much richer far leg makes the spread expensive. The backtest and the forms study applied this rule at entry; neither compared results with and without it, and in the modeled backtest it never skipped a day for the 100 / 200-day configs.|Gate|A ([long-calendar-spread.md](long-calendar-spread.md) rule 4), B|
|4.3|Near-leg IV above far-leg IV: yes or no, and the named cause (a dated event of row 5.1, index stress of row 4.4) or "none". This is not a gate: an inverted term structure passes row 4.2, and the checklist has no tested gate for it.|Record|K (`breadth-gamma-iv`, `inverted-iv.md`)|
|4.4|VIX / VIX3M. Above 1.00 the index term structure is inverted (stressed); above 1.10 to 1.20 the stress is severe.|Record|K (`breadth-gamma-iv:regime:5`)|

### 5. Events

|#|Check|Type|Basis|
|---|---|---|---|
|5.1|Every earnings date of the underlying (none for an ETF) and every Fed decision date between today and the near expiry, and whether one of them is within the next 5 sessions. This is not a gate: a fall of IV on both legs after an event hurts the spread (long vega), a fall in the near leg alone helps it, and no Vertex test separates the two.|Record|V [11:00], K (`skydweller:time_filter:3`, `spreadstrader:risk:2`), M|
|5.2|Every ex-dividend or distribution date before the near expiry. Row 8.5 uses the list.|Record|A|

### 6. Risk graph

Run the `play` command of "Model checks" with the inputs above. Run it a second time with `--far-iv` at 0.8 x the far-leg IV of row 4.1. All values are before costs. No row of this step is a gate: rows 6.2 to 6.4 show whether the creator's own claims hold for this candidate, and the backtest does not support them as entry rules (at the money meets all three and failed; config C meets 6.3 by USD 8 in the model).

|#|Check|Type|Basis|
|---|---|---|---|
|6.1|First run: debit, maximum profit, both break-evens at the near expiry, net delta, theta and vega.|Record|V [36:30], A (the Greeks)|
|6.2|Theta today, and whether it is above 0 (claim 3).|Record|V [28:00], M|
|6.3|P&L at the near expiry if the price does not move, and whether it is at least 0 (claim 2).|Record|V [23:00], M|
|6.4|Distance of the lower break-even from the current price in percent. The creator's reel rule is 10 to 15% below the price.|Record|R DfNe90Rir_k, M|
|6.5|Second run: maximum profit and P&L at an unchanged price with the far-leg IV one fifth lower.|Record|M, A (one fifth)|
|6.6|Maximum profit against the debit. Not a gate (claim 4).|Record|M|
|6.7|Estimated round-trip cost (four half-spreads plus USD 0.65 per contract per side), in percent of the debit and in percent of the maximum profit of row 6.1. The pick-list limit of 8% of the maximum gain is written for verticals, where the maximum gain is fixed by the strikes; here it is a model value, so the cost is a record.|Record|A ([pick-list-portfolio-construction.md](../../vertex-rebuild/pick-list-portfolio-construction.md), "Fee and cost model")|

### 7. Size

This step is evaluated in entry mode only. The owner rules are in the table "Fixed owner rules"; the order rules enforce them in `packages/api/src/server/vertex-orders-rules.ts` and `final-order-gate.ts`. The rows state how they read for a calendar.

|#|Check|Type|Basis|
|---|---|---|---|
|7.1|Maximum loss = net debit x 100 x number of spreads, the same measure as the order gate. The estimated cost of row 6.7 is written next to it.|Record|V [21:30], A|
|7.2|The maximum loss is at most 2% of NLV.|Gate|O 2026-11-02, C2|
|7.3|Per-name premium, counted as the order rules count it. (a) The debit plus all option premium open in the name is at most the LEAPS cap (6% of NLV). (b) When a leg has under 365 days, the debit plus the short-dated premium open in the name is at most the short-dated cap (2% of NLV). Open premium is the cost of the held long options plus resting buy orders for options. The caps are read from the account snapshot, because the gateway can use lower values.|Gate|O 2026-10-22, C3, A (use for a calendar)|
|7.4|Assignment notional = strike x 100 x number of spreads, in percent of NLV. After an early assignment the account is short that many shares until they are bought back.|Record|A|
|7.5|This run plans one entry. A later add is a new run from step 1, on the data of that day, with the open position counted in row 7.3.|Gate|C3, A|

### 8. Exit plan, written before entry

This step is evaluated in entry mode only. Times follow the owner exit rule as [paper-deploy-path.md](../../vertex-rebuild/paper-deploy-path.md) defines it: the expiry session is the last session on or before the expiry date, and the exit time is 15:45 ET (12:45 ET on an early-close day).

|#|Check|Type|Basis|
|---|---|---|---|
|8.1|Loss exit: one check, 3 sessions before the near expiry session, at the exit time. If the spread shows a loss after the closing cost, both legs close.|Gate|O 2026-11-03, C4|
|8.2|Final exit: on the near expiry session at the exit time both legs close as one combo, in every case. Options are never exercised. (For a vertical the owner exit rule lets a spread with both legs out of the money expire without an order. For a calendar that would leave the long leg alone, so this row always closes.)|Gate|O 2026-11-03, C5, A (always close)|
|8.3|Both legs always close together. No new option is sold against the long leg.|Gate|C5|
|8.4|No early profit exit: a winner runs to the final exit of row 8.2, as the owner exit rule allows and as the forms study ran it. Two other exits are not used: rule 5 of the strategy definition (close at 1.5 x the debit; the exit of the modeled backtest) and the creator's "take profit when the price crosses the strike" (untested; it triggers almost at once when the strike is near the price).|Gate|O 2026-11-03, B, R CMNA9r7hKYo|
|8.5|Dividend exit: on the session before each date of row 5.2, at the exit time: if the short call is in the money and its time value (mid minus intrinsic value) is below the payment, both legs close on that session. The list of row 5.2 is updated at each review, because issuers announce these dates only weeks ahead.|Gate|A|
|8.6|Thesis exit: when the condition of row 2.3 happens, both legs close at the next exit time.|Gate|A|
|8.7|Review dates: every date of rows 8.1, 8.2 and 8.5, and at least one review every two weeks.|Record|V [14:30] ("once every week, two weeks, maybe even a month"), A (two weeks), C6|

## Differences from the tested rules

The checklist is not the rule set that the backtest ran. A PASS for row 1.1 covers only what the test ran.

|Part|Backtest and forms study|This checklist|
|---|---|---|
|Tenor and strike|Fixed configs A, B, C; continuous strikes in the modeled backtest, listed monthly expiries in the forms study.|Rows 2.2, 3.2 and 3.3 pick listed contracts from a target price and date.|
|Entry filters|Rule 4 only.|Rule 4 (4.2) plus the quote limits (3.5).|
|Exit|Modeled backtest: rule 5. Forms study: owner exit rule.|Owner exit rule (8.1, 8.2, 8.4), dividend exit (8.5), thesis exit (8.6).|
|Judgment|None.|Rows 2.1, 2.3, 2.4 and 8.6 depend on a written thesis and cannot be backtested.|

## Alternatives considered

|Alternative|Decision|Reason|
|---|---|---|
|Stop at the FAIL verdict and write no checklist.|Rejected|The owner asked for the checklist. The claim checks and the conflict table are needed to judge later ideas from this creator. The cost is a procedure that cannot be used for an entry yet; step 1 and the status line say so.|
|Add the rows as rules to [long-calendar-spread.md](long-calendar-spread.md) and rerun its backtest.|Rejected for now|The rules and the pass rule of that file were fixed before its first run. New rules after the result are a new trial. "What is still missing" plans one such test, after a real-chain PASS.|
|Check the rows in code (in the `play` command).|Deferred|No candidate can be entered while step 1 fails. Code for a structure that the order gate refuses is speculative.|
|Allow only the tested configuration (config C on SPY and QQQ).|Adopted in part|Row 1.1 asks for a PASS of the candidate's own configuration and row 3.4 records "near config C" or "no Vertex test". A hard gate on config C would rest on the modeled result that its own file calls the weakest part of the model.|
|Express the view with a structure that Vertex already allows (call debit vertical, long call).|Kept visible|Row 2.4 records the comparison. As of 2026-11-29 it is the only way to a real position.|
|Use the creator's numbers as gates: 300% target, break-even 10 to 15% below the price, profit exit at the strike.|Rejected as gates|They are recorded or named (6.6, 6.4, 8.4). In the model the 300% target selects far strikes at IV 30%, the buffer exists only near the money, and the exit is untested.|
|Follow the opposing rule of the master rule list and avoid calendars (`define-your-risk-instagram:options_structure:15`: they win in 3 of 5 scenarios).|Not adopted as a rule|It agrees with the result as of 2026-11-29 (no entry). The Vertex classification puts its rule cluster (C386) in class D, replaced by the outcome of debate X08, so it is not in the rule pack. The decision on the strategy belongs to the real-chain test, not to one creator's rule.|

## Risks and mitigations

|Risk|Where it shows|Rows that show or limit it|
|---|---|---|
|The price does not reach the range of a far strike.|Model rows 3 and 4: loss at an unchanged price.|Shown by 3.4, 6.2, 6.3. Limited by 7.2 and 8.1.|
|The price runs far above the strike before the near expiry.|Figure 2: the P&L falls on the right side of the peak; [25:30].|Limited by 7.2, 8.1 and 8.2. No profit exit is used (8.4).|
|Far-leg IV falls (after an event, or from a high level).|Model: one fifth lower costs 331 of 1,004 in row 1.|Shown by 4.1, 5.1, 6.5. Limited by 7.2 and 8.1.|
|Near-leg IV rises more than far-leg IV (stress, inversion). IV moves more near expiry [34:30].|K: an inversion can widen before it ends.|Shown by 4.3, 4.4. Limited by 7.2 and 8.1. No gate.|
|A wrong thesis [37:00].|The debit is lost.|2.1, 2.3, 7.2, 8.6|
|Costs on two legs, twice.|B: the result on leveraged ETFs changes between 2% and 3% slippage per leg.|3.5, 6.7|
|Early assignment of the short call near a dividend. The account is then short shares and owes the dividend, so the loss can exceed the debit; under the owner rules the shares are bought back and the long call is sold, never exercised. Vertex has no procedure for this.|Not covered by the video or the knowledge bases.|5.2, 7.4, 8.5|
|The closing combo does not fill at the exit time on the near expiry session. Vertex takes limit orders only and refuses a single-leg close, so there is no fallback.|[vertex-orders.md](../../vertex-orders.md).|None. Part of the owner decision of row 1.2.|
|Adding to a losing position without a new reason [18:30].|C3.|7.5|
|Holding the long leg alone after the near expiry [39:00].|The risk is no longer the first debit.|8.2, 8.3|
|Short expiries.|B: config A lost on all four underlyings.|2.2|

Limits of this file: only the captions of one video were read; the video image and the creator's trade were not verified. Model values are Black-Scholes values without skew, not quotes. Every row with basis A is untested unless it says otherwise. The procedure rows can go out of date while step 1 fails.

## What is still missing before any real use

The items depend on each other in this order:

1. An owner decision on a vendor for historical option chains ([long-calendar-spread.md](long-calendar-spread.md), "Verdict: FAIL (modeled)").
2. A test of the strategy on real option chains, with a pass rule fixed before the first run. Only this can pass row 1.1.
3. Only after a PASS: one test of the mechanical rows as a set (2.2, 3.2, 3.3, 3.5, 4.2, 8.5), on the same data as the real-chain test, with a pass rule fixed before the first run. It counts as one more trial.
4. Only then: an owner decision on the calendar as an allowed structure. It touches the final order gate, the engine order policy, the per-name premium counting (C3) and the exit rule, and it needs a fallback for a closing combo that does not fill.
