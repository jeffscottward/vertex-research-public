# Pre-registered study: ES / NQ / ZN residual reversion (Instagram reel Dg-TNT-hA3o)

Card `ig-reel-dg-tnt-strategy` (FIRSTMATE tracker card), 2026-12-15. Base `origin/vertex/rebuild-darkfactory-20260921`
at `3d07386d8`. Research only: no orders. EGM (Elephant-Goldfish Model, the design review process of this project)
reports are in this folder: [zoom out](zoom_out_report.md), [comprehension](comprehension_report.md),
[critic](critic_report.md), [intermediate zoom out](intermediate_zoom_out_report.md),
[implementation readiness](implementation_readiness_report.md), [consolidated](consolidated_review_report.md) and
[resolution](goldfish_review_report.md).

![Before: a reel claims a stat-arb profit with no test. After: ES, NQ and ZN 5-minute bars feed a rolling fit, the gap is traded only past P90, and the result is split into train, validation and last week, with a verdict](before-after.svg)

## 1. Overview

The owner sent an Instagram reel that shows a 5-minute statistical arbitrage trade between Nasdaq-100 (NQ) and S&P 500
(ES) futures. This study codes the reel's rules, runs them on 13 weeks of IBKR 5-minute bars, and tests a fixed list
of 8 variants without tuning on the last week. The deliverable is a research verdict. A positive result is still not
tradable: Vertex allows only defined-risk option positions, and this strategy is a futures spread (section 9).

## 2. The Problem

The owner sent reel [Dg-TNT-hA3o](https://www.instagram.com/reel/Dg-TNT-hA3o/) by @thatonequant ("How I trade
statistical arbitrage", 96 s, posted 2026-12-15) and asked to build it, test it on last week's historical data and
find out how to make a profit with it (owner Discord message (private), 2026-12-15).

The reel's thesis (residual reversion): NQ usually moves with ES and the 10-year Treasury note. When NQ's 5-minute
move departs from what ES and ZN imply, the departure (the gap) tends to close within the next 5 minutes, so a
position against the gap earns money whichever leg moves.

## 3. Strategy rules from the reel

Source: a local Whisper transcript of the reel and its on-screen formulas (frames at 6 s steps).

|#|Rule|Reel evidence|
|---|---|---|
|R1|Markets: E-mini S&P 500 (ES), E-mini Nasdaq-100 (NQ), 10-year Treasury note (ZN) futures|"ES on the left, NQ on the right, and 10-year treasury futures down here"|
|R2|Every 5 minutes, fit the NQ return on the ES and ZN returns (bp) by least squares without a constant, on the 663 observations before the current bar|"every five minutes, my model takes the movement of ES and treasuries and estimates where NQ should be trading"; on screen `β = (XᵀX)⁻¹Xᵀy, least squares, 663 dots` and `gap = NQ − (1.306 ES − 0.085 ZN)` (no constant term)|
|R3|Gap = NQ return − (β_ES × ES return + β_ZN × ZN return) for the bar that just closed|"NQ just closed five basis points below my estimate"|
|R4|Enter only when \|gap\| is larger than P90 of the absolute residuals of the same 663-observation fit (in-sample, with the current β)|`rank = 1 + 0.9 × (663 − 1) = 596.8`, `P90 = 4.45 bp`, "larger than 93% of them"; the reel's histogram is centred on 0 and shows the 663 regression dots|
|R5|Order book depth imbalance Q must agree with the sign of the gap|"depth Q is negative, meaning it agrees with the direction of the gap"|
|R6|Adding depth to the model must reduce the model error|"incorporating depth is actually reducing my model's error" (`4.012 → 3.987 bp`)|
|R7|gap < 0: buy 1 NQ and sell the ES hedge; gap > 0: the opposite|`gap < 0 → buy NQ, short ES`|
|R8|Hedge = β_ES × NQ notional ÷ ES notional, rounded|"my calculated hedge ratio is 1.89 ES, so I'm going to short two"|
|R9|Flatten both legs 5 minutes later|"let's fast-forward five minutes and flatten both positions"|

The reel's example trade: +$265 before commissions (NQ −$360, ES +$625).

Deviations from the reel that this study adds (the reel does not state them): fills at the next bar's open, costs,
regular-session bars only, the same-contract and same-day rules, half-up rounding with at least 1 ES, and skipping a
signal when β_ES ≤ 0 or gap = 0 (section 6).

## 4. Terms

- **bp (basis point)**: 0.01%. A 5-minute return in bp is `(close_t / close_{t−1} − 1) × 10000`.
- **β_ES, β_ZN**: the two least-squares coefficients of R2.
- **Residual / gap**: the part of the NQ return that β_ES × ES + β_ZN × ZN does not explain.
- **P90**: the value at rank `1 + 0.9 × (n − 1)` of the sorted values, with linear interpolation between neighbours.
- **Notional**: price × multiplier (NQ $20 per point, ES $50 per point). **Hedge**: ES contracts per NQ contract.
- **Tick**: the smallest price step, 0.25 points ($5 on NQ, $12.50 on ES).
- **Net P&L**: gross P&L minus commission and slippage (section 6), in USD for 1 NQ and its ES hedge.
- **t-statistic (per trade)**: mean net P&L per trade ÷ (sample standard deviation ÷ √n). None when n < 2 or the
  standard deviation is 0; None fails a check.
- **Train, validation, holdout**: three date ranges that do not overlap. Variants are compared on train only.
  **Untouched trades**: the validation and holdout trades of one variant, pooled.
- **Iteration log**: the list of every variant tried, with its round, reason and train result (section 8).
- **Arming, risk settings**: Vertex owner gates that allow live orders and set size limits; this study touches none.
- **kb-chat**: the local service that answers questions from the trading knowledge bases (section 10).

## 5. Goals and non-goals

### Goals

- Implement R1–R4 and R7–R9 as section 3 states them, with tests.
- Run all 8 variants of section 8 on train; run the reel rules (V0) and the chosen variant once on validation
  (2026-11-09 to 2026-12-04) and once on the holdout (2026-12-07 to 2026-12-11); report net P&L after commission
  and slippage, at base and stress costs.
- A verdict by the section 8 rules, with the number of variants tried and the random-direction control share.

### Non-goals

- No orders, no paper orders, no arming, no risk setting changes, no deployment.
- No Postgres tables and no oRPC route (section 7).
- R5 and R6 are not tested (section 9).
- No defined-risk option form of the strategy (section 9).

## 6. Technical plan

### Data flow

1. `research/backtests/residual-reversion/fetch_data.py` reads `VERTEX_HISTORY_URL` and `VERTEX_DEPLOY_STATUS_TOKEN`
   from the environment (on the rig from `~/.config/vertex/research-lenses.env`; the token is never printed or
   written) and requests 5-minute TRADES bars, all hours, one request per symbol, contract and week from the read-only
   `vertex-history` service.
2. It writes `~/Documents/reports/web/vertex-residual-reversion/data/{ES,NQ,ZN}_5min.csv`, outside the repository.
3. `research/backtests/residual-reversion/run.py` loads the CSV files and calls `study.py` for observations, fits,
   trades, the variant choice, the random control and the verdict.
4. `run.py` writes `results.json`, `report.md` and `equity.svg` to `~/Documents/reports/web/vertex-residual-reversion/`;
   `report-page report.md vertex-residual-reversion` makes the tailnet report page.

### Data

- Contracts: ESZ6 and NQZ6 from 2026-09-14 until the CME roll; ESH7 and NQH7 from the session that opens 2026-12-09
  18:00 New York time (the roll date is Thursday 2026-12-10). ZNZ6 for the weeks through Friday 2026-11-20; ZNH7 from
  the week of 2026-11-23 (before first notice day 2026-11-30).
- Observations: bars that start 09:30 to 15:55 New York time on weekdays where NQ, ES and ZN all have the bar and the
  bar before it on the same contract. Holidays and half days (2026-11-26 closed, 2026-11-27 early close) keep the bars
  that exist; no other day filter.
- Warm-up: a fit needs 663 earlier observations (about 8.5 sessions). All variants use one first train signal day:
  the first session day whose first observation has 663 earlier observations (computed and printed by `--dry-run`).
  A fit may use observations from an earlier window.

### Fill and cost model

- The signal is known at the close of bar i. Both legs fill at the open of bar i + 1 and exit at the close of bar
  i + hold. Bars i to i + hold must be consecutive 5-minute bars of the same day and the same NQ and ES contracts;
  else the signal is skipped.
- Hedge = β_ES × NQ close × 20 ÷ (ES close × 50) at bar i, rounded half up, at least 1 ES contract. A signal with
  β_ES ≤ 0 or gap = 0 is skipped. ZN is in the fit only; it is not traded.
- One position at a time. A signal at the exit bar may open a new position.
- Costs per contract and side: commission $2.25 (IBKR tiered commission plus CME exchange and regulatory fees,
  approximate) plus slippage of 0.5 tick (base, 1 tick per round trip). Stress: 1.5 ticks per side (3 ticks per round
  trip), the value `kb-quantmarkov` suggested (section 10). Costs scale with each trade's hedge size: for 1 NQ and
  2 ES, 2 sides × (2.25 + 2.50) + 2 sides × 2 ES × (2.25 + 6.25) = $43.50.

## 7. Alternatives considered

|Option|Why not chosen|
|---|---|
|Store results in Postgres and show them on a portal page|Needs a migration, a contract and a page for a study that may show no edge. The existing research convention (`fom-netflow-veto`) writes outside the repository. A portal page can follow if an edge shows.|
|Buy historical depth data (for example Databento MBP-10) to test R5/R6|New paid data source and adapter: an owner cost decision. Out of scope for this card.|
|1-minute bars|`vertex-history` allows 2 days per 1-minute request, so 13 weeks need about 150 paced requests per symbol; the reel itself uses 5-minute bars.|
|Fill at the close of bar i|The close is the price that creates the signal; a real order fills after it. The next bar's open is the first price a market order can get.|
|Walk-forward folds|Gives more out-of-sample trades but more parts to explain; one fixed split with an untouched last week answers the owner's question directly.|
|Earlier contract months (ESU6, NQU6) for more data|`vertex-history` has no `includeExpired` option, so expired contracts cannot be fetched.|
|Fit with a constant|The reel's formula has none; a constant would absorb a drift that the reel trades.|

## 8. Windows, variants and verdict (fixed before any result)

|Window|Signal days|Use|
|---|---|---|
|Train|first train signal day (section 6) to 2026-11-06|Compare variants|
|Validation|2026-11-09 to 2026-12-04|One run of V0 and of the chosen variant|
|Holdout (last week)|2026-12-07 to 2026-12-11|One run of V0 and of the chosen variant|

Round 1 variants (the iteration log lists each with its train result):

|#|Fit lookback (obs)|Quantile|Hold (bars)|Skip open / close (min)|Reason|
|---|---|---|---|---|---|
|V0|663|0.90|1|0 / 0|The reel's rules|
|V1|663|0.90|2|0 / 0|The gap may need more than 5 minutes to close|
|V2|663|0.90|3|0 / 0|Same, 15 minutes|
|V3|663|0.95|1|0 / 0|Fewer, larger gaps may pay the costs|
|V4|663|0.97|1|0 / 0|Same, stricter|
|V5|663|0.95|3|0 / 0|Larger gaps and a longer hold|
|V6|200|0.90|1|0 / 0|A shorter fit follows the current ES/NQ relation|
|V7|663|0.90|1|30 / 15|Open and close bars are noisy|

Skip open/close is measured on the signal bar: its start must be at or after 09:30 + skip open, and its close at or
before 16:00 − skip close. The exit is not limited.

Choice: the highest train net P&L (base costs) among variants with at least 30 train trades; a tie goes to the lower
V number. All variants share the same train days. If no variant has 30 train trades, the verdict is "No edge" and V0
is reported.

Verdict (base costs; checks on the untouched trades of the chosen variant):

- **Edge shown**: all of: validation net > 0; holdout net > 0; at least 200 untouched trades; t ≥ 3; stress net > 0.
- **Weak edge**: validation net > 0 and holdout net > 0, and at least one other check fails.
- **No edge**: validation net ≤ 0 or holdout net ≤ 0.

Random-direction control (reported, not a verdict check): 1000 runs, seed 20261215. Each run keeps every untouched
trade's entry, exit, hedge size and fees, and flips its direction with a coin (the gross P&L changes sign). The
report states the share of runs with a strictly higher net P&L. It is not a verdict check because with at least 200
trades, t ≥ 3 already implies a share far below 5%.

Expected reach: at about 78 observations per session and 24 untouched sessions, about 1870 untouched observations.
A quantile of 0.90 gives about 187 signals if out-of-sample gaps pass the in-sample P90 as often as in-sample
residuals do; more if volatility clusters. Trades are fewer than signals (one position at a time, skips). So V0 and
V6 are borderline, V1, V2 and V7 are below, and V3, V4 and V5 (about 95 and 55 signals) cannot reach 200 untouched
trades. The 200-trade gate stays as the knowledge bases advise (section 10). If the untouched trades are fewer than
200, "Edge shown" is out of reach and the report says so; the gate is not lowered after the counts are seen.

Overfit control: 8 variants in round 1. If round 1 gives "No edge", round 2 may add one variant, V8 (9 in total,
under the knowledge base's limit of 10). Round 2 procedure: add V8 and its reason to this section in a new commit
(the design hash changes on purpose), run V8 alone on train, validation and holdout, and write to
`<out>/round-2/`. A round-2 result is capped at "Weak edge (exploratory)", because validation and holdout are no
longer untouched; "Edge shown" then needs data after 2026-12-11.

### Round 2 amendment (2026-12-15, after round 1 gave "No edge")

Round 1 result (section 12): every variant lost money on train after costs, and V0's gross P&L before costs was
about 0 (−$600 over 260 trades). Before choosing V8, one train-only diagnostic ran (validation and holdout not
read): the mean gross P&L per trade of the round-1 rules for quantiles 0.90, 0.95, 0.97 and holds of 1, 2, 3, 4, 6,
9 and 12 bars (21 cells, read in both directions, so 42 looks). Holds of 4 bars or more had a negative mean gross for
the reel's direction (for example −$282 per trade at quantile 0.97 and 12 bars, 39 trades; `run.py --scan` repeats the scan): the gap continued
instead of closing. V8 trades with the gap. Among the reversed cells with at least 30 train trades, V8 is the one
with the highest train net P&L, the section 8 choice rule.

|#|Fit lookback (obs)|Quantile|Hold (bars)|Skip open / close (min)|Direction|Reason|
|---|---|---|---|---|---|---|
|V8|663|0.97|12|0 / 0|With the gap (`direction = −1`)|The train-only scan shows that gaps continue over 30-60 minutes|

V8 runs alone (`run.py --round 2`, output `<out>/round-2/`). Its verdict is capped at "Weak edge (exploratory)": the
42 looks at train plus the round-1 validation and holdout results make every V8 number exploratory. "Edge shown"
for V8 needs data after 2026-12-11 that no run has read.

### Run guards

Run guards (as in `fom-netflow-veto` and `trend-trio`): `run.py` refuses to run when the design text above the
results heading has a different SHA-256 than `study.DESIGN_SHA256`, when a file of the study (design folder,
`residual_reversion` package, test file, backtest folder) is not committed, tracked or not, when `results.json`
exists in the output folder, or when the output folder is inside the repository. It records the commit, the design hash and the
data hash (SHA-256 of the three CSV files). `--dry-run` prints counts only (observations, first train day, signals per
variant and window), no P&L.

## 9. Risks, limits and trading rules

|Risk|Effect|Mitigation|
|---|---|---|
|R5/R6 untested: `vertex-history` keeps at most 720 depth snapshots (60 minutes) in memory (`DEPTH_HISTORY_MAX`), no history; the stored minute order-flow summaries (`FlowMinute`) hold traded volume (aggressor delta), not resting depth, so they cannot measure Q|The study takes every signal that passes R4; the result does not measure what R5 and R6 add|Stated in the report; a depth recorder is a separate card|
|5-minute bars hide intrabar fills and spreads|Real fills may be worse|Next-bar-open fills, half-tick base slippage, stress at 1.5 ticks per side|
|Contract rolls|A return across two contracts is wrong|Returns and trade paths need the same contract; ES/NQ switch to H7 on the roll date|
|Variant search overfits train|A chosen variant fails later|8 variants, untouched validation and holdout, the random control, a round-2 cap|
|Thin holiday sessions|Few observations|Kept; their bars count like any other|
|History service pacing (429)|Slow fetch|The fetcher waits and retries up to 8 times|
|Pre-registration not enforced|Rules changed after results|Run guards in section 8|

Trading rules: Vertex owner rules allow only defined-risk option structures for new positions, with a maximum loss of
at most 2% of account value (owner rules 2026-11-02 and 2026-11-04, owner Discord message (private)). A long-short
futures spread has no defined maximum loss. So even "Edge shown" does not make the strategy deployable; it would need an
owner exception or a separately tested defined-risk option form. No option form is tested here: a gap of about 5 bp is
about $250 on one NQ contract at 25000 (25000 × $20 × 0.0005), and the study has no option bid-ask history to show
whether that pays option spreads. No shares are involved (owner rule 2026-12-10, no shares ever).

## 10. Decisions from the trading knowledge bases

One neutral question went to two quant knowledge bases on kb-chat (2026-12-15): what costs per contract to assume, how
to validate variants without overfitting one week, and whether 5-minute bars can show this edge. Question text:
"A 5-minute intraday stat-arb trades the residual of NQ futures returns regressed on ES and 10-year Treasury futures
returns (rolling 663-bar OLS, enter when |residual| exceeds its 90th percentile, long 1 NQ / short about 2 ES or the
reverse, exit 5 minutes later). Backtest uses IBKR 5-minute TRADES bars only (no order book history). (1) What
round-trip cost per contract (commission plus slippage, in ticks) is a realistic assumption for ES and NQ market
orders? (2) How should parameter variants be validated so that a one-week profit is not overfit? (3) Is 5-minute bar
data enough to test a residual reversion edge of this size?"

|Knowledge base|Answer (short)|Decision|
|---|---|---|
|`kb-quantmarkov` (reels [Dfr3jQpxi9f](https://www.instagram.com/reel/Dfr3jQpxi9f/), [DgINsE3DdYJ](https://www.instagram.com/p/DgINsE3DdYJ/); the cost and validation numbers are that agent's own reasoning)|1-2 ticks slippage per round trip plus commission; stress at 3 ticks; fewer than 10 variants; untouched holdout; at least 200 trades and t > 3 after costs; fill at the next bar's open|Base 1 tick per round trip, stress 3; 8 variants plus at most 1 in round 2; 200 trades; t ≥ 3 (the boundary value 3.00 is counted as passing); next-bar-open fills|
|`kb-quantstackai` (reels [DfTtlg8xPSe](https://www.instagram.com/reel/DfTtlg8xPSe/), [DfWG4bXOwKP](https://www.instagram.com/reel/DfWG4bXOwKP/))|Count every variant; compare with random entries at the same times; one profitable week shows nothing|Iteration log; random-direction control in the report; a profitable holdout week alone never shows an edge (a losing one gives "No edge")|

## 11. Detailed Implementation Plan

### Files

|Path|Change|
|---|---|
|`services/research/strategies/residual_reversion/__init__.py`|Create (empty)|
|`services/research/strategies/residual_reversion/study.py`|Create: the study logic below|
|`services/research/tests/test_residual_reversion.py`|Create: unit tests below|
|`services/research/tests/ci-suites.txt`|Modify: add the test file path relative to `services/research/` (the core-lane suite list of `scripts/ci/research-python.sh`)|
|`research/backtests/residual-reversion/fetch_data.py`|Create: bar fetch (section 6)|
|`research/backtests/residual-reversion/run.py`|Create: runner below|
|`research/backtests/residual-reversion/README.md`|Create: how to run, and the result after the run|
|`docs/vertex-rebuild/designs/vertex-reel-residual-reversion/*`|Create: this design, the infographic and the EGM reports|

### `study.py` contract

- Data classes: `Bar(t, contract, open, close)` (t = bar start, UTC epoch seconds); `Observation(index, t, day, minute,
  r_nq, r_es, r_zn, nq, es)`; `Signal(index, gap, threshold, beta_es, beta_zn)`; `Params(window=663, quantile=0.90,
  hold=1, skip_open_minutes=0, skip_close_minutes=0)`; `Costs(commission=2.25, slippage_ticks=0.5)`; `Trade(entry_t,
  exit_t, day, side, es_contracts, gap, threshold, nq_pnl, es_pnl, gross, fees)` with `net`; `Summary(trades, wins,
  gross, fees, net, mean_net, t_stat, max_drawdown, days, daily_sharpe, equity)`; `Verdict(label, checks)`.
- `observations(nq, es, zn)`, `rank_quantile(values, q)`, `gap_series(obs, window, quantiles)` (uses
  `strategies.pairs.ols`, which fits the given columns with no constant), `hedge_contracts`, `trade_fees`,
  `backtest(obs, signals, params, costs, start, end)`, `summarize(trades, days)` (daily Sharpe × √252, days without
  trades count as 0), `session_days`, `first_full_day(obs, window)`, `total`, `stress_net`, `choose(train, order)`,
  `random_control(trades, runs, seed)`, `verdict(validation, holdout, stress, round_no)`, `design_sha256(path)`.
- Constants: `DESIGN_SHA256`, `RESULTS_HEADING = "## 12. Results"`, NQ/ES multipliers and ticks (the same values as
  `backtesting.l2_feed.CME_FUTURES_SPECS`; not imported because that package needs pydantic; a test checks equality).

### Tests (`test_residual_reversion.py`)

Rank rule (596.8 on 663 values, interpolation, empty input); observation filters (contract change, missing bar,
pre-09:30, weekend); β recovery (about 1.3 / −0.1) and the out-of-window score of a shocked bar; hedge 1.306 → 2 ES,
half-up rounding at 2.5, $43.50 base fee and the stress fee; a negative gap buys NQ with next-open entry and exit P&L;
date filters, skip minutes, a hold past the data and a broken path; β ≤ 0 and gap = 0 skips; the V7 bounds; summary,
drawdown, t and daily Sharpe; first train day and totals; `choose` (30-trade minimum, tie, none eligible); the random
control (fees kept, direction flipped, fixed seed); the verdict labels including the round-2 cap and the diagnostic control row; the design hash;
contract specs equal to the backtesting presets.

### `run.py` steps

1. Arguments: `--data` (default `~/Documents/reports/web/vertex-residual-reversion/data`), `--out` (default
   `~/Documents/reports/web/vertex-residual-reversion`), `--dry-run`.
2. Check the design hash; refuse an output or data folder inside the repository.
3. Load the CSV files into `Bar` rows (high, low and volume are not used); build observations; compute the data hash.
4. Compute `gap_series` once per lookback (663 and 200) with quantiles 0.90, 0.95, 0.97.
5. `--dry-run`: print observation count, first train day and the signal count per variant and window; stop.
6. Refuse a dirty tree or an existing `results.json`.
7. Run every variant on train; `choose`; run V0 and the chosen variant on validation and holdout; `verdict` for each.
8. Write `results.json` (commit, design hash, data hash, iteration log, per-window summaries, verdicts, last week's
   trades), `report.md` and `equity.svg` (standard-library SVG, dark).

### Phases

1. `study.py`, tests, the suite line. Check: `pytest tests/test_residual_reversion.py` passes.
2. `fetch_data.py`. Check: bar counts per symbol and week are printed.
3. Commit the design and code; `run.py --dry-run`. Check: counts printed, no P&L.
4. One real run; copy the result into section 12 and the README; report page.

## 12. Results

Single runs at commits `5ecdaccf4` (round 1) and `c7b1ddb8a` (round 2), 2026-12-15, data hash `d94407c2687e`.
5001 observations; first train day 2026-09-25. Report page (tailnet): `/reports/vertex-residual-reversion/`.

|Run|Trades|Net (base)|Net (stress)|t|Verdict|
|---|---|---|---|---|---|
|V0 (reel) train / validation / last week|260 / 134 / 38|−$11,910 / +$1,571 / −$4,428|−$27,510 / −$6,469 / −$6,708|−1.85 / 0.32 / −1.87|No edge|
|V5 (chosen on train) train / validation / last week|99 / 44 / 14|−$946 / −$2,169 / +$5,621|−$6,886 / −$4,809 / +$4,781|−0.15 / −0.49 / 2.15|No edge|
|V8 (round 2) train / validation / last week|39 / 23 / 5|+$9,304 / −$7,340 / −$3,742|+$6,964 / −$8,720 / −$4,042|1.37 / −1.49 / −1.53|No edge|

All 8 round-1 variants lost money on train after costs; V0's gross P&L before costs was −$600 over 260 trades. The
reel's 5-minute gap does not close often enough on IBKR 5-minute bars to pay the costs. R5 and R6 (depth) stay
untested. Every number is USD per 1 NQ and its ES hedge.

Errata (found by the code review after the runs; the frozen text above stays as it was hashed):

- Section 6 says 2026-11-26 was closed. The CME equity and Treasury futures had an early close that day: the data
  holds 42 observations (09:30 to 13:00) on 2026-11-26 and 45 on 2026-11-27. The code keeps the bars that exist, as
  intended.
- Section 11 does not list `Params.direction` and the `run.py` options `--round` and `--scan`; the round-2 amendment
  in section 8 adds them.
- After the runs, one line of section 11 was reworded so the repository's docs path check passes (a backticked
  relative test path read as a missing root path). No rule changed. Design hashes at run time: round 1
  `1a2ae790d959`, round 2 `d71c32bd52cf` (after the V8 amendment); after this rewording `c3b249228bd0`.
