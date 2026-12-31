# Three-part profit-taking exit: study design

Card: `vertex-three-tranche-exit-backtest`. Research only. This study places no order and changes no live exit rule, size,
cap, gate, arming flag or risk setting.

## Question

A trader holds three equal parts of one option position. The first part is sold at a modest profit, the second at a
medium profit, the third at a large profit. Does this exit give a better result than the exit rule we use now, on the
same entries, after real bid/ask costs, for bullish and for bearish trades?

The source is a 60-second interview clip that the owner sent on 2026-12-31. The speaker label is Perry Kaufman. The
clip states: the medium target is "the ideal profit target"; the first target is a level that is hit "80%, 90% of the
time"; the last is hit about 25-30% of the time; the downside gets little protection. The clip gives no numbers for the
result.

## What we already know

- `research/backtests/sell-the-double`: calls on 12 stocks, model prices. On short-dated technology calls, selling half at +100% kept
  the return of our current rule and cut the drawdown; a full exit at +100% did better on 49-day calls. Other sectors failed as a standalone strategy.
  On 365-day calls the partial sale lost return.
- `research/backtests/stoploss-alt-exit`: real quotes of the same three funds and the same forms. It tested stops and the loss close three
  sessions before expiry, no profit targets. On 45-day options, holding losers to expiry looked better than the loss close, but the intervals on real quotes
  cross zero. The loss close stays in this study because it is the live rule.
- No earlier study has more than one profit target, a break-even stop on the last part, a bearish side with graded profits, or
  graded profits on real quotes.
- The owner's trading rule collection (private, outside this repository): 13 sources sell part at a first target, move the stop to break-even and keep a runner. In a listed conflict, 7 sources
  scale out and 1 source sells everything at one target. Rule (d) below is that common rule. See `review/kb-decision-record.md`.

## Goals and non-goals

Goals:

- Compare five exits on identical entries, in both directions, with real end-of-day option quotes.
- Set every target on an earlier period and score it on a later period.
- Give one fixed verdict per option form and direction (see "Fixed verdict").

Non-goals:

- No search for a better entry signal. The entries only supply trades for the exits.
- No intraday simulation. We have no multi-year intraday option quotes.
- No single-stock options. We have no multi-year single-stock quotes with bid and ask.

## Terms

- **Debit**: what one position costs at entry per share: ask of the bought leg plus $0.0065 commission, less the bid
  of the sold leg minus commission.
- **Net return**: (what a full close pays now) / debit − 1. A close sells the bought leg at the bid and buys back the sold leg at the ask, each
  with commission. The value of a close is never below $0, so −100% is the maximum loss.
- **Real quote**: a record for every leg with ask above 0. A record with ask 0 is empty and counts as missing.
- **Part**: one third of the position. The simulation uses exact thirds and halves. With real contracts, (a) and (b) need a multiple of three and (d) an even number.
- **T−3**: the session three sessions before the expiry session.
- **Cell**: one option form in one direction.
- **Paired difference**: the net return of an exit minus the net return of another exit on the same trade.
- **NLV**: net liquidation value of the account. **2% cap**: the owner rule that one position may lose at most 2% of NLV.
- **Calibration period**: entries from 2008 whose option expires on or before 2016-12-31.
- **Test period**: entries on or after 2017-01-01. The last expiry is inside the quote data (December 2025). Trades that are open at the change of
  period belong to neither. Halves are split by entry date: the first half ends with entries on 2021-06-30.

## Data

- Option quotes: end-of-day (4:00 PM New York) bid, ask and delta for SPY and IWM (2008-2025) and QQQ (2011-2025), from the
  public mirror `anahatsingh-ui/options-dataset-hist`. The original vendor is not documented. The files stay outside
  the repository. `results.json` records the SHA-256 of each input file.
- Daily bars of the three funds: Yahoo Finance.
- The quote loader, expiry and delta selection and `open_real_trade` of `services/research/strategies/stoploss_premium/real_quotes.py` are
  reused. Its ready-made builders are for calls only, so this study adds put legs and a real-quote flag per session.

## Trades

| Item | Choice | Reason |
| --- | --- | --- |
| Direction | bullish: calls; bearish: puts | The owner asked for both directions |
| Option forms | long option (delta 0.50); debit spread (buy delta 0.50, sell delta 0.30) | Both have a fixed maximum loss. Same forms as the earlier exit study, so results can be compared |
| Days to expiry | monthly expiry nearest 45 days, inside 30-60; no monthly expiry, no trade | The clip is about short-term traders; same as the earlier study |
| Main entries (`breakout`) | bullish: a close above the highest high of the 20 sessions before it, when the previous close was not above its own level; bearish: the mirror image with the lowest low; signals of one fund and direction at least 10 sessions apart; dividend-adjusted prices | A simple rule with an exact mirror image for both directions |
| Control entries (`schedule`) | every 10th session, both directions, no signal | Shows whether the verdict depends on the signal; larger sample |
| Entry fill | the close of the session after the signal, buy at ask, sell at bid; expiry and strikes come from the quotes of that session | The signal is known before the fill |

The first draft used 21 sessions between signals. Two reviewers counted fewer than 100 bearish test trades with it, so the spacing
is now 10 sessions for both directions. They looked at counts only, not at test-period returns.

A trade needs real quotes on at least 80% of its sessions. Dropped trades are counted by reason in the
results. All exits use the same trades, so a drop never favours one exit.

## The exits

Every exit has the same end rule, which is our current rule. At the first session at or after T−3 with a real quote, a position with a net
return below 0 is sold. The check is done once. Otherwise the position is held to the expiry session and sold at the bid, or it expires at $0.
Gains already taken on sold parts do not count in the check. The exits differ only in what they do before the end rule.

| Code | Rule |
| --- | --- |
| `a_three_part` | sell 1/3 at T1 (modest), 1/3 at T2 (medium), 1/3 at T3 (large) |
| `b_three_part_be` | as (a); after T2 is sold, the last part gets a break-even stop |
| `c_all_at_medium` | sell everything at T2 |
| `d_half_then_runner` | sell 1/2 at T1; the other half gets a break-even stop and has no target |
| `e_current_rule` | no target; the end rule only |

Two more rows, `all_at_modest` and `all_at_large`, exist for one check: the mean of (a) must equal the mean of the three
single-target exits.

**Target fill (main case).** A target is a resting limit order. It counts as filled when the net return at a close is at or above the target, and it pays
exactly the target. The order filled for certain, because the bid at the close is at or above the limit. Better fills on a gap are ignored, which works
against the target exits. Touches inside the day are missed; the sign of this error is unknown, because the part stays open and can end higher
or lower, and because a missed touch also arms the stop later. Hit rates in this study are hit rates at the close. They are lower than intraday hit rates.

**Break-even stop (main case).** It is checked at each close from the session after the one that reached the level that arms it. It sells at that close when
the net return is at or below 0. This is the same fill convention as the loss close at T−3. The stop can lose money on a gap, as a real stop can.

**Order at one close.** (1) targets; (2) stop check; (3) a level reached at this close arms the stop for later sessions; (4) end rule. A target and a stop cannot
both act at one close, because targets are above 0 and stops act at or below 0.

**Missing quotes.** A session without a real quote triggers nothing and fills nothing. The one exception is the expiry session: open parts are then settled
at intrinsic value less commission, and no target or stop is checked.

## How the targets are set (calibration period only)

Targets are net returns on debit, on a grid of 5 percentage points from +10% to +500%, for each cell and entry set, over the
three funds together. The hit rate of a level is the share of calibration trades in which a single target at this level fills.

1. **T1 (modest)**: the highest level with a hit rate of at least 80%. If no level reaches 80%, T1 is +10%, the lowest
   level on the grid, and the report states the real hit rate. The floor is fixed in advance.
2. **T2 (medium)**: the highest level with a hit rate of at least 50%.
3. **T3 (large)**: the highest level with a hit rate of at least 27.5%, the middle of the clip's 25-30%.

Neighbouring targets must be at least 10 points apart. If not, or if a level does not exist, the cell gets the result "no room for three targets".

The clip calls the medium target the "ideal" one. The first draft took the level with the best mean in calibration. A reviewer computed it on calibration trades:
it lands directly next to T3 or T1, and the three-part exit becomes a two-part exit. T2 is therefore set by its hit rate, like the
other two. The "ideal" version stays as a sensitivity run.

## Results reported

For each cell, entry set and exit, in the test period: number of trades, mean and median net return on debit, win
rate, standard deviation, 5th percentile, average win and average loss, realised hit rate of each target, and the paired difference to
(e). For (a) and (b) also the paired difference to (c) and (d).

- **Interval.** 90% interval of the mean and of the paired difference: 2,000 draws (seed 7) of circular blocks of 3 consecutive entry
  months, months without entries included. Trades of the three funds in one month move together, so a month is the smallest
  unit that is drawn.
- **Drawdown.** One account per cell. Each trade puts 2% of the starting NLV at risk, without compounding. Open
  parts are valued at the net return of the day. A day without a quote keeps the last value. Reported: total gain and maximum drawdown, in points of starting NLV, the ratio of
  the drawdown to that of (e) with a 90% interval over drawn calendar months, and the largest number of open trades. Idle
  cash earns nothing in all exits; this slightly favours (e), which holds longest.

## Fixed verdict (written before the first run)

The headline is the main entry set in the test period. For (a) and (b) in each of the four cells, the first line that applies is the result:

1. No valid T1, T2, T3: **no room for three targets**.
2. Fewer than 100 test trades: **not enough data**.
3. Mean net return at or below 0, in the main case or with doubled bid/ask spreads: **do not adopt**.
4. Neither "more return" nor "less risk" holds: **do not adopt**.
   - More return: the 90% interval of the paired difference to (e) is above 0, and the difference is at least 0 in both halves of the test period.
   - Less risk: the maximum drawdown is at least 10% smaller than with (e) (ratio at most 0.90), the 90% interval of the ratio is below 1, and total
     gain divided by maximum drawdown is higher than with (e) in both halves. When one of the two accounts loses money in a half, the ratio has no meaning; the
     exit must then gain more, with no larger drawdown.
5. (c) or (d) has a mean at least as high and a drawdown at least as small: **simpler exit preferred**. By the identity above, the mean of (a) can never beat the best single target.
6. Otherwise: **adopt for a paper test**.

Doubled spreads: each leg keeps its mid; bid = mid − 2 × half-spread (not below 0), ask = mid + 2 × half-spread, at entry, every day and at exit. Commission does not change. The
trades, strikes and targets stay the same.

There are eight headline tests (two exits, four cells). At a 90% interval a lucky pass is possible, so a pass permits a paper test and nothing more. A pass means "better than our live rule".

## Sensitivity runs (they never change the verdict)

Each run repeats all numbers and shows which verdict it would give.

- Target filled at the close bid instead of the limit price.
- Target filled at the next quoted close.
- Break-even stop filled at the next quoted close.
- All three targets 25% lower and 25% higher.
- T2 at the "ideal" level.
- Parts still open after the expiry close get the quote or intrinsic value less commission, whichever pays more. Targets still need a real bid (added after the code review).

## Position size

The maximum loss of a long option or a debit spread is its debit. For the 2% cap, three contracts need an account of at
least 3 × debit × 100 / 0.02. The report gives this for the scheduled entries of the last 12 months in the data, per fund and form.

## Alternatives considered

| Question | Chosen | Rejected, and why |
| --- | --- | --- |
| Fill on target | limit price | close bid (a good gap would flatter the targets); next close (a resting order does not wait a day). Both are sensitivity runs |
| Fill of the stop | the close that triggers it | next close: it would add a delay to (b) and (d) that the loss close at T−3 does not have. It is a sensitivity run |
| Target unit | % of debit | points of the fund: they do not scale over 17 years or between funds |
| End rule | our current rule in all exits | hold to expiry in (a) to (d): two things would change at once |
| Period split | 2008-2016 / 2017-2025 | walk-forward: more moving parts for five simple rules. The verdict asks for both halves of the test period instead |
| Prices | real quotes, three funds | model prices for stocks: model spreads decide the result of a rule that adds orders |

## Risks and limits

| Risk | Effect | What we do |
| --- | --- | --- |
| Three index funds that rose for most of 2009-2025 | Bearish long-premium trades start with a disadvantage | Judge the paired difference between exits as well as the level |
| 2017-2025 is later data, but not unseen: the earlier exit study used the same funds and years for the current rule | The verdict is weaker than a fresh sample | Targets use 2008-2016 only; a pass leads to a paper test |
| End-of-day quotes | Touches of targets and stops inside the day are missed | Stated in the report; no intraday history exists here |
| At the expiry close, quotes of in-the-money options are often very wide, and the main case sells at that bid | (e) holds to expiry most often, so it loses most. This favours the target exits | Sensitivity run at intrinsic value |
| Deltas are unusable on many days of 2008-2010 | Fewer calibration trades | Drops are counted by reason and year |
| The original vendor of the quotes is not documented | Quote errors | Empty records are dropped; input files are hashed; extreme returns are inspected by hand |
| Early assignment of a sold call or put | A spread can end early | Not simulated |
| Several trades open at once | More than 2% of NLV at risk at one time | The largest number of open trades is reported |

The knowledge bases that we asked do not cover this comparison (`review/kb-decision-record.md`). The result rests on this data set only.

## Detailed implementation plan

| File | Content |
| --- | --- |
| `services/research/strategies/tranche_exit/rules.py` | `Path`, `Part`, `Fill`, `simulate`, `calibrate` |
| `services/research/strategies/tranche_exit/stats.py` | trade summary, month blocks, account steps, drawdown, `verdict` |
| `services/research/strategies/tranche_exit/study.py` | entries, trade builder on real quotes, results per cell, sizing |
| `research/backtests/three-tranche-exit/run.py` | command line: fetch, load, hash inputs, write `results.json` outside the repository |
| `services/research/tests/test_tranche_exit.py` | unit tests; one new line in `services/research/tests/ci-suites.txt` |

The quote loader gets the fill dates of both entry sets, not the signal dates, because it keeps only contracts that qualify on the dates it gets.

Tests: hand-made paths for each exit; the order at one close; missing quotes at T−3 and at expiry; the identity (a) = mean of three single exits (tolerance 1e-12);
later prices never change an earlier fill; test-period trades never change the targets; debit and fills against a hand calculation, for calls and puts;
an empty 0/0 record never triggers an exit; shares add up to 1 on random paths; each verdict line; deliberate faults must make a test fail.

Run order: tests, trade counts without returns (`--counts-only`), full run, report page, code review, pull request. The change adds new files and one line in
`services/research/tests/ci-suites.txt`; to undo it, revert the pull request.

## Changes after the first run

The first full run used commit `e9c466a92`. All verdicts were "do not adopt". A fresh code review then found faults that did not change a verdict, and the study was run again with these corrections:

- Doubled spreads at expiry: a bid that the widening moves to 0 was read as a missing quote and paid intrinsic value.
- Saturday expiries of Good Friday months (March 2008, April 2014) were not accepted as monthly. The fix is in the shared `select_expiry`.
- Split by entry date in both half-period checks, an empty half fails the check, and the rule for accounts that lose money.
- New sensitivity run for the expiry close; drop reasons by year; open trades counted up to the last exit.

The second run used commit `ae5d6a06d`; again all verdicts were "do not adopt". A second fresh review led to these corrections before the final run:

- The expiry run now also applies to doubled spreads, and a target never fills on intrinsic value.
- Widened quotes can no longer drop a trade; drops are counted by year and reason; every sensitivity run keeps all its numbers.

## How to run

```sh
uv run --no-project --python 3.12 --with yfinance --with duckdb --with pydantic==2.13.4 python \
    research/backtests/three-tranche-exit/run.py --fetch \
    --data ~/.cache/vertex-exit-study --out ~/.cache/vertex-exit-study/results

cd services/research && uv run --no-project --python 3.12 --with pydantic==2.13.4 --with pytest \
    python -m pytest -q tests/test_tranche_exit.py
```
