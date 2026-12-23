# Intraday planner

Updated: 2026-12-23. Card `vertex-quants-md-gap-fill-orb-planner` (quants.md audit items 11 and 73). Research only: no order path, no share proposal, and no input to arming, sizing or risk settings.

Two views on `/quant-lab`, group "Intraday", operator only:

|View|Procedure|Question|
|---|---|---|
|Gap-fill and ORB planner (`#gap-orb-planner`)|`intradayPlanner.plan`|How often did gaps of this size fill, how did opening-range breakouts end, and where are today's levels?|
|Gapper catalyst triage (`#gapper-triage`)|`intradayPlanner.gappers`|Which watchlist stocks gapped, on what volume, and is there an 8-K or a headline behind it?|

## Data

|Need|Source|
|---|---|
|Gap-fill history|Stored `1d` bars (`market_bars`), the last 1, 3, 5 or 10 years|
|Opening-range history|Stored `1m` bars where a series exists (last 2 years), then live 5-minute bars for newer sessions: IBKR (`vertex-history`) first, Yahoo when IBKR cannot serve and for sessions before its first bar|
|Today's session|The same live 5-minute bars, extended hours included|
|Gapper quotes|Yahoo 5-minute bars, one month. The history service allows two IBKR requests a minute, too few for a watchlist|
|Premarket volume|IBKR, for the two largest gappers. Yahoo sends 0 for extended-hours volume, which is read as unknown|
|Catalysts|The news monitor's sources (SEC EDGAR 8-K, IBKR, Reuters, Seeking Alpha, Yahoo headlines). When EDGAR fails: the stored OpenBB 8-K rows, marked "time not stored"|

1-minute bars are joined into 5-minute buckets on the New York clock, so stored and live bars give the same statistics. NYSE holidays and 13:00 closes come from `nyse-calendar.ts`. A day takes bars from one source only, and relative volume compares sessions of the same source only.

## Method

- **Gap:** the session's open against the close of the NYSE session before it. Under 0.1% is flat. 40% or more counts as a suspected split and is left out of the history. A bar whose previous stored bar is not the previous NYSE session is left out.
- **Filled same day:** the regular session traded at the prior close. Daily bars do not hold the order of high and low, so the planner does not say when a gap filled.
- **Filled within 5 sessions:** only gaps with bars of five sessions in a row count, filled or not.
- **Opening range:** high and low of the first 5, 15, 30 or 60 minutes. The entry is the first 5- or 15-minute close outside it. The stop is the other side of the range. The target is 1, 1.5, 2 or 3 times the distance from the entry to the stop.
- **Exits:** checked on 5-minute buckets after the entry bar. One bucket that touches both levels counts as the stop. An open beyond the stop fills at that open, so a loss can exceed 1R. Open trades end at the session close.
- **Sessions:** a session counts when its opening range is whole, its last bucket exists and at least 90% of its buckets exist. The planned session is never part of its own history, for gaps and for breakouts.
- **Relative volume:** volume of a clock window over the average of the same window in the last 20 sessions, at least 5. A session with under 90% of the window's bars, or an early close, is not compared.
- **Rates** carry a 95% Wilson interval. Fewer than 20 cases show "small sample".
- **Levels:** trigger and stop are the two sides of today's range, and the target is measured from the trigger. Each side names a debit spread (long and short strike near trigger and target). No strike, expiry or price is looked up.

The breakout numbers describe the underlying. They hold no option premium, spread, commission or slippage, and the live history covers about 60 sessions. They are not evidence for a strategy; a strategy still needs the normal backtest gates.

### Gapper score

`score = catalyst (0 to 40) + gap (0 to 30, full at 10%) + relative volume (0 to 30, full at 5x)`

|Class|8-K items|Share of the catalyst points|
|---|---|---|
|Earnings or guidance|2.02|100%|
|Deal|1.01, 2.01, 5.01|100%|
|Distress|1.03, 1.05, 2.04, 2.06, 3.01, 4.02|90%|
|Share offering|3.02|80%|
|Executive change|5.02|60%|
|Analyst action, legal|headline tags only|50%|
|Other 8-K|all other items|40%|
|Untagged headline|none|20%|

A class that only headlines support earns half of its share. Only items since the prior close count; a stored filing dated on the prior day, or on the day of a session that has closed, is shown but not scored, because its time is unknown. A missing value adds no points. "None" means that every source answered; "None found, but not every source was read" (`not-read`) means that at least one failed or was not asked (IBKR headlines are read for two uncached symbols per load).

The weights are fixed reading-order heuristics chosen for this card. They are not fitted, and nobody has tested whether the score predicts a move. The trading knowledge bases were not reachable from the build sandbox, so no KB answer supports them.

## Limits

- The planner covers symbols with stored `1d` bars. Futures and indices are refused: they have no 09:30 opening gap in these bars.
- The gapper list covers the 25 symbols added to the watchlist last, not the whole market.
- The prior close is the last regular 5-minute bar, which can differ slightly from the official auction close.
- Ex-dividend opens count as gaps.

## Code

`packages/api/src/contracts/intraday-planner.ts`, `packages/api/src/intraday-planner/` (pure statistics), `packages/api/src/server/intraday-planner.ts`, `apps/web/src/components/portal/intraday-planner.tsx` and `gapper-triage.tsx`. Tests sit beside each file.
