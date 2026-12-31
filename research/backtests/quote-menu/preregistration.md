# Pre-registration: 10 option backtests on real quotes

- Card: `vertex-backtest-menu-1230`. Registered: 2026-12-31, before any run.
- Owner decision: "All 10" (2026-12-30, owner Discord message (private)).
- Status: research only. No result here gives permission to trade, arm, size or change a risk setting.
- Rule for changes: a change before the first run goes in "Amendments" at the end, with its reason. After the first run, no rule, parameter or pass mark changes. A bug fix after the first run is recorded with the old and the new result.

The parameters as code are in `services/research/strategies/quote_menu/prereg.py`. That file decides when it and this text differ. The runner refuses to start when this folder or the study package has uncommitted changes. It prints the commit in the report.

What a verdict leads to: a pass makes the arm a candidate for a forward paper test. A fail ends the arm. An inconclusive result names the missing evidence.

The later years are "held back" for this menu only. Earlier Vertex studies already used data from those years, for test 10 even the same rules. A pass is therefore a candidate, not a proof.

## Data

| Input | Source | Range |
| --- | --- | --- |
| Option quotes, end of day, bid and ask | `anahatsingh-ui/options-dataset-hist` (MIT mirror; the original vendor is not documented) | SPY 2008-01-02 to 2025-12-12, IWM to 2025-12-15, QQQ 2011-03-23 to 2025-12-15 |
| Daily bars, VIX, VIX3M, VXN, RVX, 13-week T-bill | Frozen copy of the host's daily research folder | 2004 to 2025 used |
| S&P 500 members by date | `fja05680/sp500` | 2007 to 2025 |
| Stock bars for breadth | Yahoo Finance | 2007 to 2025; many delisted members are missing |
| 5-minute bars SPY, QQQ | IBKR trades, stored on the host | 2004 to 2026-11 |
| 1-minute SPY 0DTE quotes | Own collector | 2026-11-19 to 2026-12-30, about 28 sessions |
| Fed decision days | federalreserve.gov meeting calendars, scheduled meetings only | 2008 to 2025 |
| CPI release days | bls.gov news release archive | 2008 to 2025 |

Data checks that run first: crossed quotes, zero bids, duplicate rows, missing sessions, the median spread per year, a put-call parity test of the quotes against the stored close, and the value of expiring options against the close.

## Rules that all tests share

1. **Signal time.** A price signal uses data up to the close of session t. The trade opens at the end-of-day quotes of session t+1. Calendar trades (tests 8, 10i, 10j) open on the named session itself, because the date is known before. A signal exit works the same way: signal at the close of t, fill at the end of t+1.
2. **Fill.** Every leg crosses the spread: buy at the ask, sell at the bid. Commission is USD 0.65 per contract per side. This is the 1x cost. The 2x cost doubles the half-spread and the commission.
3. **Structures.** Defined maximum loss only. No share position. One open position per symbol and arm.
4. **Leg choice.** The listed expiry nearest the target days to expiry (DTE) inside the band. The strike nearest the target delta, at most 0.10 away. Every leg needs a bid above zero and a spread of at most 50% of its mid. A protective wing with a mid under USD 0.25 needs only an ask. When a leg has no such quote, the next nearest expiry in the band is used; when none works, the signal is skipped and counted. Ties go to the earlier expiry and the lower strike.
5. **Size.** Maximum loss of each trade, with entry cost and both commissions, is 1% of account value. The owner's cap is 2%. Fractional contracts are allowed, so results do not depend on an account size. All symbols of an arm share one account: up to 3% is at risk with three symbols. Daily returns add up the open trades and compound.
6. **Daily value.** Mid quotes. A missing quote carries the last value. The value stays between the structure's lowest and highest payoff. An exit that falls on a session without quotes on every leg waits for the next session with them. No trade is dropped after entry, except when the data ends first; those are counted.
7. **Exits**, checked at the end-of-day quotes in this order: expiry; profit target; signal exit; time exit; owner rule. The result "if closed now" is after all spreads and commissions at 1x cost. The profit target is met when that result is at least the stated share of the maximum profit at mid. "21 DTE" means the first session with 21 or fewer calendar days left.
8. **Owner exit rule.** From 3 trading sessions before expiry on, a position whose result "if closed now" is below zero closes. A winner may run to expiry day. There it is worth its value at the close, and every leg in the money pays its last half-spread and commission. The close stands in for 15:45 New York time. Nothing is exercised. The rule cannot apply to a trade that lives 3 sessions or less.
9. **Re-entry.** One open position per symbol and arm. A signal during an open position is lost. The next trade opens after the exit session at the earliest. Tests 4 and 10h replace the position on the exit session itself. Tests 1 and 5 re-enter while their condition holds; a "first close" rule needs a new event.
10. **Early assignment.** Short American calls can be assigned before a dividend. The study does not model it.
11. **Periods.** In-sample: entries up to 2018-12-31. Held back: entries from 2019-01-01. Test 7 holds back entries from 2022-01-01, because daily expiries are rare before 2022. A trade belongs to the period of its entry.
12. **No tuning.** The primary rule of each test is fixed here. The variants measure stability only. The report never promotes a variant.

### Formulas

- Averages, returns and highs use total-return closes. Strikes and settlement use the raw close.
- Realized volatility: sample standard deviation of daily log returns x sqrt(252). Test 7 uses 5 returns, test 6 uses 21.
- Delta and implied volatility: the values in the archive. At the money = the quote nearest the price.
- "1 sigma" = at-the-money implied volatility x price x sqrt(calendar days / 365). The strike is the listed one nearest the computed level.
- Expected move: mid of the at-the-money straddle of the traded expiry at entry.
- IV rank: place of the VIX in its 252-session range, 0 to 100.

## The 10 tests

"KB" marks a source rule from a trading knowledge base. "Ours" marks a choice without a source. Knowledge bases were asked first; most answers were "not in my sources" (see `method-questions.md`).

### Test 1: regime router (SPY, QQQ, IWM)

- Label at the close: `up` = close above its 200-day average (total-return prices). `stressed` = VIX at or above 20, or VIX/VIX3M at or above 1.
- Up and calm: put credit spread, short 0.25 delta, long 0.10 delta. Up and stressed: call debit spread 0.50/0.25. Down and stressed: put debit spread 0.50/0.25. Down and calm: cash.
- 45 DTE (30 to 60). Exit at 50% of maximum profit or 21 DTE.
- Variants: VIX level 18; VIX level 25; no profit target and no 21 DTE exit; close when the label changes.
- Ours. Gate family: swing options.

### Test 2: VIX/VIX3M recovery (SPY, QQQ)

- Entry: the first close of VIX/VIX3M below 1 after one or more closes at or above 1 (KB threshold).
- Call debit spread 0.50/0.25, 45 DTE (30 to 60). Exit at 50% of maximum profit, at 21 DTE, or after a close of the ratio at or above 1.
- Variants: at least 3 closes at or above 1 first; recovery level 0.95; no ratio exit; deltas 0.60/0.30.
- Gate family: swing options.

### Test 3: breadth washout (SPY)

- Breadth: share of the S&P 500 members of that day, with price data, whose close is above their own 20-day average.
- Entry: the first close with breadth under 10% (KB). The signal re-arms after breadth closes above 30%, in every variant. A day with too little data changes nothing.
- Call debit spread 0.50/0.25, 45 DTE (30 to 60). Exit at 50% of maximum profit or 21 DTE.
- Variants: enter on the first close back above 10% (the KB prefers confirmation); threshold 15%; threshold 5%; 75 DTE (60 to 90).
- Limit: about one third of past members have no price data. Breadth days need data for at least 60% of the members.
- Gate family: swing options.

### Test 4: monthly strongest index (SPY, QQQ, IWM)

- At the last close of a month, take the index with the highest 126-session total return among those above their 200-day average. Cash if there is none. QQQ joins when its quotes start.
- Call debit spread 0.50/0.25, 60 DTE (45 to 75). Exit at the next monthly check, or by the owner rule.
- Variants: 63 sessions; 252 sessions; exit also at 50% of maximum profit; deltas 0.60/0.30.
- Ours. Gate family: swing options.

### Test 5: sharp 3-day fall in an uptrend (SPY, QQQ, IWM)

- Entry: close above the 200-day average, and a 3-session return at or below -1.5 x (20-session daily volatility) x sqrt(3). The volatility ends before the 3 sessions.
- Arm 5a: call debit spread 0.50/0.25. Arm 5b: put credit spread 0.25/0.10. Both 21 DTE (14 to 30), exit at 50% of maximum profit or by the owner rule.
- Variants for each arm: 1.0 and 2.0 instead of 1.5.
- Ours. Gate family: swing options.

### Test 6: cheap QQQ volatility after a fall (QQQ)

- Entry: the first close with VXN / (21-session realized volatility of QQQ) under 0.65 (KB level), while QQQ is at least 10% below its 252-session high. A new event needs a close at or above the level, and 21 sessions since the last signal.
- LEAPS call debit spread 0.60/0.30, the first expiry at or after 365 days (up to 800). Exit at 50% of maximum profit or at 180 DTE.
- Variants: ratio 0.75; ratio 0.55; fall of 5%; hold 63 sessions, with the same other exits.
- Note: the source calls a low ratio a warning, not a buy signal. An earlier Vertex study found the plain signal "not supported".
- Gate family: LEAPS.

### Test 7: 1-day iron condor (SPY)

- Signal at the close of session t-1: implied volatility at the money of the expiry nearest 7 days (5 to 10 DTE), divided by the 5-session realized volatility, is 1.5 or higher (KB compares these two; the level is ours).
- At the close of session t sell the condor that expires on session t+1. Short strikes: the nearest listed strikes at or beyond 1.0 x the expected move (mid of the at-the-money straddle) from the close. Wings: 1% of the price further out. No trade when session t+1 has a Fed decision or a CPI release (KB). No trade when the credit at bid and ask is under 5% of the wing width.
- Held to the expiry close. End-of-day quotes cannot test the source's exit at 25% of the credit.
- Variants: ratio 1.25; ratio 2.0; short strikes at 1.5 x the expected move; wings 2%.
- Control: the same condor, with the same event and credit filters, on the days without the signal. Each trade is compared with the mean control within 45 calendar days.
- Limits: few sessions before 2022. The owner rule for losers cannot apply.
- Gate family: daily 0DTE options (0 to 1 DTE).

### Test 8: Fed and CPI days (SPY)

- Events: scheduled Fed decision days and CPI release days. Two events on one day count once. A release on a market holiday moves to the next session. The Fed meeting of 2020-03-18 was cancelled on 2020-03-15: it counts for 8b (bought before) and not for 8a.
- Arm 8a, condor over the event: sell at the close of the session before the event. The first expiry on or after the event day, at most 7 days away. Short strikes at or beyond 1.0 x the expected move, wings 1% of the price. Close at the end of the event day, or settle when it expires that day.
- Arm 8b, straddle before the event: buy the at-the-money straddle at the close 5 sessions before the event, the first expiry two or more sessions after the event day, so that the owner rule never comes before the planned sale. Sell at the close of the session before the event. Skipped when a position is open.
- Variants: 8a with 1.5 x the expected move; 8b bought 3 sessions before; 8b bought 10 sessions before.
- Control: the same trade, overlaps allowed, around every other session, when no event falls between its entry session and one session after its centre session. Each trade is compared with the mean control within 45 calendar days. Placebo: the event dates moved 7 sessions later, with the same condition. The placebo test passes when the mean event result is above the mean placebo result and the 95% interval of the placebo result includes or lies below zero.
- Limits: few near expiries in the early years. The owner rule for losers cannot apply to 8a.
- Gate family: event trades.

### Test 9: four intraday rules with 0DTE debit spreads (SPY, QQQ, modelled prices)

- 9a, gap-down buy (KB): the open is 1% to 2% below the previous close. Buy a call spread at 09:35. Hold.
- 9b, opening range break with gap (KB; gap size and stop are ours): opening range 09:30 to 09:45. The open gaps at least 0.2%. Gap down: call spread on the first 5-minute close above the range. Gap up: put spread on the first 5-minute close below the range. Last entry 12:00. Exit when price reaches the previous close, or on a 5-minute close beyond the other side of the range.
- 9c, range-width breakout (KB, long only): opening range 09:30 to 10:00. Price breaks above it and reaches one full range width above it, without a 5-minute close under VWAP. Call spread at the first touch of VWAP after that. Exit after three 5-minute closes in a row under VWAP. Last entry 15:00.
- 9d, last 30 minutes (KB): at 15:30 take the direction of the move since the previous close. Exit at 15:55. The source's dealer-gamma filter has no history here, so it is left out.
- Structure: long the strike nearest the price, short 0.5% of the price further out. Every open trade closes at 15:45, except 9d.
- A trigger is a 5-minute close, or the bar's high or low for "reaches" and "touch". The fill is at the open of the next bar. VWAP uses typical price x volume of completed bars, so a touch compares a bar with the VWAP before it. 9c counts closes under VWAP from the break on.
- Price model: Black-Scholes with trading time to 16:00, no skew. Volatility = previous VIX (SPY) or VXN (QQQ) close x a factor by time of day (before 11:00, 11:00 to 14:00, from 14:00). The factor and the half-spread per leg are medians of the stored SPY 0DTE quotes. QQQ has no such quotes and uses the SPY factors. No rule parameter is fitted to them. The report also shows each arm with the factors at the lower and upper quartile.
- Data used: 2008 to 2025.
- Variants for each rule: short strike 0.3% and 1.0% further out.
- Control: the same side, entry time and exit time on the 10 sessions before and the 10 sessions after, signal days included.
- Limits: modelled prices; before 2022 there was no expiry on most days, so those trades could not have been made. The best possible verdict is "inconclusive".
- Gate family: daily 0DTE options.

### Test 10: entry rules of earlier option tests, now with real quotes (SPY, QQQ, IWM)

A replication with real quotes. Every earlier verdict was "fail", "no edge" or "reject". All arms run, because the owner chose the whole menu.

| Arm | Entry | Trade |
| --- | --- | --- |
| 10a relief bounce | `bearish_options_sleeve.signals.relief_bounce_signals`, VIX/VIX3M under 1.15 | Put debit 0.50/0.25, 45 DTE (30-60), exit at 50% |
| 10b downtrend M6 | `funnel_m6_vol_signals`, bearish | Put debit 0.55/0.30, or 0.55/0.35 in its "tight" mode, 60 DTE (45-90), exit at 50% |
| 10c 20-day average rejection | `qc_ports.bearish_put.PROXY_EXIT3`: high at or above yesterday's 20-day average, close below it by at most 2% | Put debit 0.425 delta, short 0.6 sigma lower, 52 DTE (45-75), exit on a close that crosses above the 200-day average |
| 10d triple RSI | `triple_rsi.rules.signal_bars`, `STATED` | Call debit 0.50 delta, 1 sigma wide, 30 DTE (21-45), exit when RSI(5) crosses above 50 |
| 10e calm-market put credit | last close of a month: VIX at most 25, VIX/VIX3M at most 1, SPY above its 200-day average (for all three symbols) | Put credit 0.25 delta, 0.5 sigma wide, 45 DTE (30-60), exit at 50% or 21 DTE |
| 10f VIX term gate | last close of a month: VIX/VIX3M under 1 | As 10e |
| 10g rich-volatility condor | `qc_ports.forms_other.vrp_entries` with VIX, VXN or RVX | Condor, shorts 0.16 delta, wings 0.5 sigma, 45 DTE (30-60), owner rule only |
| 10h 10-month trend | last close of a month above the mean of the last 10 month ends | Call debit 0.50 delta, 1 sigma wide, 60 DTE (45-75), closed at the next monthly check |
| 10i expiry week | opens on the last session before the week of the monthly expiry | Call debit 0.50 delta, 1 sigma wide, 30 DTE (21-45), exit on the monthly expiration session |
| 10j turn of the month | opens on the second-last session of the month | As 10i, exit on session 3 of the new month |
| 10k extreme-bar reversal | `gann_bar_extremes.engine.detect_signal_at_bar`, long only | Call debit 0.50/0.25, 35 DTE (25-50); signal exit on a close at the stop, or at 3 times the risk above the signal close; else 19 sessions |
| 10l moving-average cross | 20-day average crosses above the 50-day average | Call debit 0.50 delta, 1 sigma wide, 60 DTE (45-75); signal exit on the opposite cross, or on a close 4% under the highest close since the signal |

- Changes from the earlier studies: real quotes; the three symbols of this menu (the earlier studies used other lists); listed expiries inside a band instead of monthly expiries only; at-the-money volatility from the quotes; the shared owner rule; stops at end-of-day prices only; no cap on the debit in 10a and 10b.
- No variants. Stability is the share of the 3 symbols with a positive held-back net result, so all 3 must be positive.
- Gate family: swing options.

## Pass marks

Each arm is scored by the existing gate, `evaluate_strategy_family_gate` (`vertex-gate-profiles-v2`), without a change to any limit.

| Gate input | Definition |
| --- | --- |
| Family | Tests 1 to 5 and 10: `swing-options-short-medium`. Test 6: `leaps-options`. Tests 7 and 9: `daily-0dte-options`. Test 8: `event-calendar-non-0dte` |
| Held-back returns | Net 1x result of each held-back trade in shares of account value. Trades of one arm with the same entry session count as one observation, their sum. Trade counts are counts of entry sessions |
| Sharpe, drawdown, Calmar | From daily account returns, idle days included, 252 sessions a year |
| `trials_total` | The arms and variants of that test (each rule of test 9 counts alone: 3) |
| Deflated Sharpe ratio | Daily held-back returns. Number of trials = independent trials among all arms and variants of this menu (from the correlation of their daily returns) + 115 earlier option-form trials (108 options-forms, which include the quant ports, and 7 bearish sleeve), + 360 for 10d, + 84 for 10k. Variance of the Sharpe ratios: across this menu |
| q-value | Benjamini-Hochberg over the primary arms with real quotes; test 9 has its own pool of 4. One-sided p-value of the mean held-back observation: block bootstrap, 10,000 draws, centred at zero, block of 3 observations |
| Neighbours | Share of the variants with a positive held-back net result. Test 5: the two variants of that arm |
| Walk-forward folds | Three equal calendar parts of the held-back period |
| Regimes | Four cells at the signal: IV rank above 50 or not, VIX/VIX3M at 1 or higher or not. A cell counts with 5 or more held-back observations. The split holds when the net result is positive in at least two counted cells |
| Combo cost stress | Mid-to-mid result, the paid half-spread per leg and USD 0.65 per contract. For the 0 to 1 DTE family the exit spread is one cent wider |
| Net alpha, parameter plateau (test 6) | Regression alpha of the daily held-back returns on QQQ, per year. At least 3 of 4 variants with a positive whole-period net result |
| PBO (tests 7, 9) | Combinatorial cross-validation over the primary rule and its variants, daily returns of the whole period, 8 parts |
| Matched control (tests 7, 8, 9) | 95% bootstrap interval of the mean difference to the control |
| Not supplied by this data | Fresh intraday quotes and pin audit (tests 7 and 9), event-day spread widening (test 8) |

**Arms that cannot pass.** Tests 7, 8 and 9 miss evidence that end-of-day or modelled prices cannot give. Test 6 has 3 signals in the whole history, against a minimum of 6 trades (a count of signals only, made before the run). Their best verdict is "inconclusive".

**Baseline.** The same structure and exits, opened at every possible session with one position per symbol, for each arm of tests 1 to 5 and 10. An arm must beat it: each held-back trade minus the mean baseline trade of the same symbol and year; the 95% bootstrap interval of the mean difference must lie above zero.

Verdict of an arm, first match wins:

1. **Pass:** the gate status is `pass`, the q-value is at most 0.05, the held-back result at double cost is above zero, and the arm beats its baseline.
2. **Inconclusive, too few trades:** fewer observations than the gate minimum (total or held back).
3. **Fail:** the held-back net result at 1x cost, or the whole-period net result at double cost, is zero or less.
4. **Inconclusive:** everything else. The report names the checks that failed.

The report always shows the number of trades, the net result and its interval beside the verdict, so a small loss is not read as proof. A test with several arms gets a verdict per arm. In the summary row it passes when an arm passes, fails when every arm fails, and is inconclusive otherwise.

Diagnostic runs that cannot change a verdict: test 5 with the entry at the signal close; test 9 with other volatility factors.

## Design review

Four fresh-context reviewers (EGM) read the first draft before any code ran. The accepted findings are in the text above: the trial counts, the formulas, the settlement costs, the binding baseline, the control windows, and the arms that cannot pass. Not accepted: dropping the double-cost condition (the card asks for it), dropping test 10 arms (the owner chose the whole menu), and taking tests 6 to 8 out of the q-value pool (the stricter choice stays).

## Amendments

### 2026-12-31, amendment 1: bugs found by code review

Two fresh-context reviewers read the code at commit `217abfae8` while the first run was in progress. They did not open its results. The author made these changes before reading any result. `results.md` compares the first run with the final run.

Corrections of the code to this text:

- 10l: the baseline left on every session of a downtrend instead of on the cross only. It also had no trailing stop. 10k: the baseline had no stop and no target. It now uses a stop 5 basis points under the low of the 10 sessions before.
- Test 3: breadth used price closes; now total-return closes.
- Fills of a quote without a bid used the vendor's mark. Now every fill is at the bid or the ask.
- The 5% credit filter also applied to 8a and 10g. It belongs to test 7 only.
- Test 7: monthly expiries with a Saturday date were missed. They settle on the Friday.
- Test 6: the signal re-armed on the price condition. It now re-arms on the volatility ratio only.
- Tests 7 and 8: controls from before the held-back start now count for the first held-back trades. Test 9: the control gap of SPY and QQQ on one day is one observation, and the regime uses the previous session.
- The Sharpe ratios for the variance across trials use held-back trades only.
- Tests 8a and 8b try the next expiry when a leg has no usable quote.
- The interval of the control gap uses blocks of 3 observations, as the other intervals do. It used 1 before.
- The far leg of a credit spread by delta follows shared rule 4: a cheap wing needs only an ask.

Rules that the text did not have:

- An exit waits while a leg's quote is wider than USD 0.50 and wider than half its mid (a stub quote such as 0.07 to 2.47). It also waits while the price at bid and ask is worse than the lowest payoff, because holding to expiry is then better.
- 8b uses expiries up to 35 days away. Early years have events without one.
- 9b: no trade when the gap is already filled at the entry, because no target is left.
- 8b: a CPI release that a government shutdown moved counts on its real day, although the plan at entry was another day. This concerns the releases of late 2013 and late 2025.
