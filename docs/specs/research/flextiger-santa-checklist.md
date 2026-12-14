# FlexTiger "Santa" re-entry checklist (frozen test rules and monitor)

Status: research only. No live or paper orders. No broker changes. Nothing here arms an engine, changes a risk setting or deploys to QuantVPS (the trading server). A sign, an alert or a test result does not authorize a trade.

Result of the first run (2026-12-14): no rule passes. Four signs and every count rule FAIL; S5 and S6 are INCONCLUSIVE. The monitor is a watch list that the owner asked for. It is not a validated entry rule, and every message says so.

Rules frozen: 2026-12-14, before the first study run. The frozen sections are "Data", "Shared definitions", "The six signs", "Context flag" and "Study". They do not change after the first run; a change found later is listed under "Deviations" with its reason. "Operating rules" decide no verdict. They can change, and each change goes into their change log.

## Terms

- Vertex: this research and trading-control repository. A Vertex market note is a stored copy of an outside text with a check of each of its claims (`vertex-market-note list` on the rig).
- Rig: the owner's Linux workstation that runs research timers (systemd user units). It is a different machine from QuantVPS.
- Owner: the person who decides trades, risk settings and deploys. Card: the work item in the owner's tracker, here `vertex-flextiger-santa-signals`.
- FlexTiger: a market newsletter on Substack (`flextiger.substack.com`).
- InstFlow: the author's proprietary monthly indicator. It shows a red "OUT alarm" when he leaves the market and a "green arrow" when he goes back in. "Re-entry" means going back long QQQ or SPY after such an exit. "Santa" refers to the seasonal year-end rally.
- MACD: moving average convergence divergence, rule D2. "Dark-red bar" on the author's charts: a negative histogram bar that is higher (closer to 0) than the bar before; "bright red": a negative bar lower than the bar before.
- SRF: the Fed's Standing Repo Facility (since 2021-07-28). Banks borrow cash from the Fed overnight against Treasuries.
- Tickers: QQQ (Nasdaq-100 ETF), SPY (S&P 500 ETF), HYG (high-yield corporate bonds), IEF (7-10 year Treasuries), XLK (technology), XLY (consumer discretionary), XLP (consumer staples), XLU (utilities).

## Source

- FlexTiger newsletter, 2026-12-12, "Is Santa Still Coming This Year?" (public part; the owner forwarded it on 2026-12-13, card `vertex-flextiger-santa-signals`, owner Discord message (private)). Vertex market note `92241d84-6c8b-42f7-89c9-97f8ceeb3b82` stores the text and the check of each claim: 9 supported, 2 contradicted, 1 cannot check.
- The author lists six signs to see before he calls a real turn ("Six signs. One yes."). At publication one of six was met (QQQ weekly MACD histogram shrinking).
- The author gives no formula for any sign and no count that opens a "window". Signs 5 and 6 use InstFlow. Vertex does not have that formula and does not claim to.

Basis codes: S = stated by the source; I = implied by the source (Vertex chose one reading); A = Vertex default, fixed here before the run; C = chosen with data inside the study period: the values the source prints for 2026-11 and 2026-12. A rule with basis C is not an out-of-sample test of that choice.

## Data

|#|Rule|Basis|
|---|---|---|
|G1|Daily bars from the Yahoo Finance chart API, `interval=1d`, full history: QQQ, SPY, HYG, IEF, XLK, XLY, XLP, XLU.|A|
|G2|MACD rules use `close`: split-adjusted, not dividend-adjusted. Relative-return rules use `adjclose` (dividends included). A bar without a positive `adjclose` uses its `close` for both.|A|
|G3|A bar with a missing or non-positive close is dropped.|A|
|G4|Completed session: a bar is complete when its New York date is before today, or it is today and the New York time is 16:15 or later (15 minutes after the 16:00 close, so the closing auction is in the bar). Yahoo can still revise a close or an `adjclose` (for example a dividend booked a day late) after that time; a recomputed past session can then differ from what was alerted.|A|
|G5|Completed week: the ISO week of a completed bar is complete when no NYSE session (a weekday that is not a regular NYSE holiday, `services/research/strategies/qc_ports/calendar.py`) remains in that week after the bar. The week's close is its last completed bar. Completed month: the same rule over the calendar month. Unscheduled closures are not modeled: one on a Friday delays that week's completion to the next session.|A|
|G6|FRED `RPONTTLD` (all Fed temporary repo operations, USD billions, daily). Since 2021-07-28 these operations are the SRF, so the series is SRF use. Context flag L1 only.|S (the source quotes SRF use) / A (series)|
|G7|The data is not committed (Yahoo terms). The study prints the row count, first and last date and a SHA-256 of each series, so a rerun shows whether Yahoo restated the data.|A|

## Shared definitions

|#|Rule|Basis|
|---|---|---|
|D1|`EMA(n)`: seed with the first value, then `e = v·k + e·(1 − k)`, `k = 2 / (n + 1)`. Charting tools often seed with an n-day average instead; the difference fades within a few years of data, and every series here starts at least 8 years before the study period.|A|
|D2|`MACD = EMA12(close) − EMA26(close)`; `signal = EMA9(MACD)`; `hist = MACD − signal`. Weekly MACD uses completed weekly closes; monthly MACD uses completed monthly closes. A series with fewer than 35 closes (26 + 9) has no MACD value.|S (MACD) / A (12, 26, 9)|
|D3|`r21(X, t) = adjclose(t) / adjclose(t − 21 sessions) − 1`, from X's own bars, and only when X has a bar on day `t`. A basket return is the mean of its members' `r21`. Values are shown in percentage points.|S ("one month") / A (21 sessions)|

## The six signs

Each sign has exactly one state at each evaluation: MET or NOT MET, with the value, the threshold, a reason and the date of the data it used. A sign whose history is too short is NOT MET with the reason "warm-up". There is no unknown state.

|#|Sign (source words)|Rule: MET when|Cadence|Basis|
|---|---|---|---|---|
|S1|QQQ sellers getting tired|QQQ weekly `hist` of the last completed week is below 0 and each of the last three completed weekly `hist` values is higher than the one before (`h[w] > h[w−1] > h[w−2] > h[w−3]`, `h[w] < 0`).|weekly|I ("three shrinking dark-red bars": three rises toward 0 while negative)|
|S2|Lenders back above the line|`r21(HYG) − r21(IEF) > 0` at each of the last three completed sessions.|daily|C (on 2026-11-13 the spread was +0.28 and on 2026-12-02 +0.65, the source's two crosses) / C (three-session hold: both 2026 crosses failed within days)|
|S3|Growth beating safety|`mean r21(XLK, XLY) − mean r21(XLP, XLU) > 0` at the last completed session.|daily|C (same sign and direction as the source: −15.3 on 2026-11-05, −11.9 on 2026-11-25, −4.1 on 2026-12-11, against the source's about −18, −13 and above −6) / A (baskets with data from 1998)|
|S4|Weekly MACD lines turned up|The weekly `MACD` line of QQQ and that of SPY are both higher than their value one completed week earlier.|weekly|I ("lines": read as the MACD line of each index, not the signal line or a crossover)|
|S5|InstFlow green arrow on QQQ (PROXY)|QQQ monthly `hist` of the last completed month is above 0.|monthly|C. Proxy only. It turned negative in 2025-03, 2026-03 and 2026-11; the source's OUT alarms were 2025-03, 2026-03 and 2026-10.|
|S6|InstFlow green arrow on SPY (PROXY)|SPY monthly `hist` of the last completed month is above 0.|monthly|C. Proxy only, as S5. The source's SPY OUT alarm was 2026-11; the proxy turned negative in 2026-11.|

Count: `met` = the number of MET signs (0 to 6).

## Context flag

|#|Flag|Rule|Basis|
|---|---|---|---|
|L1|Year-end funding stress|ON when the largest `RPONTTLD` value of the last 5 FRED observations is at least 25 (USD billions); OFF when below; UNAVAILABLE when the run has no FRED data. FRED data is one or more days old. The flag is shown in every message and never changes the count.|S (the source's SRF numbers: 74.6 on 2025-12-31 and about 65 over two days at the end of 2026-11, which FRED shows as 23.15 on 2026-11-27 plus 41.67 on 2026-11-30) / A (25)|

## Study (historical data only)

|#|Rule|Basis|
|---|---|---|
|H1|Study period: every completed session on which no sign is in warm-up, up to 2026-12-11. Halves: the sessions split into two halves of equal count; an episode belongs to the half of its start date.|A|
|H2|Point in time: the state of each sign at session `t` uses only bars up to `t`, with the completion rules of G5 applied as of `t`.|A|
|H3|Outcome horizon, on QQQ `close` (QQQ is the author's re-entry vehicle): `fwd63(t) = C(t + 63) / C(t) − 1`; `mdd63(t) = min(0, lowest C(t + k) / C(t) − 1 for k = 1..63)`. A session whose horizon ends after the last bar is open and is not counted. The outcome starts at the close that produced the sign; an alert sent after that close can act at the next session at the earliest.|A|
|H4|Onset episode of a rule: a session where the rule is true and was false at the session before, and at least 63 sessions after the previous episode of the same rule (outcome horizons do not overlap).|A|
|H5|Rules tested: each sign alone (S1 to S6; onset = flip to MET); the count rules `met ≥ k` for k = 1..6.|A|
|H6|Base rate: all sessions of the study period with a complete horizon. Hit = `fwd63 > 0`. Binomial test: exact, one-sided `P(X ≥ hits)` against the base hit rate.|A|
|H7|Context subset, report only: episodes that start while QQQ closes at least 10% below its 252-session closing high (the source's setting: a turn after a fall).|S / A|

Pass rule of a rule (fixed before the run), with `n` = complete episodes:

1. `n < 8`: INCONCLUSIVE. Deviation 1 adds: INCONCLUSIVE also when `n` hits out of `n` cannot reach p ≤ 0.05.
2. Else PASS when all three hold: (a) binomial p ≤ 0.05; (b) the mean `fwd63` of the episodes is above the base mean; (c) in each half with 3 or more episodes, the episode hit rate is at least the base hit rate of the whole study period. Otherwise FAIL.

## Trials

Twelve rules are tested, each at p ≤ 0.05, with no correction for multiple tests. The primary rule is `met ≥ 4`, the count that the monitor reports; the other eleven are descriptive. Without a correction, a single PASS among twelve rules would be weak evidence. A future rerun that gives a PASS must apply Holm's correction over the twelve p-values before it uses the result.

## Operating rules (not frozen)

These rules decide no verdict. Each change goes into "Change log (operating rules)".

|#|Rule|
|---|---|
|O1|The monitor evaluates the six signs at the last completed session `t` and at the session before it, `t−1`, from one fetch. Nothing is stored between runs: the bars are the state. The journal of the systemd unit keeps each run's printed checklist.|
|O2|A run with `--send` after 16:15 New York on an NYSE session day needs today's bar in all eight series. If one is missing, the run exits 1 with "data incomplete" and the unit retries (O7). Without `--send` the monitor uses the latest date every series has.|
|O3|Count alerts: `count-reached` when `met` rises from below 4 to 4 or more; `count-dropped` when it falls from 4 or more to below 4. Each message names the count rule's study verdict (FAIL) and its numbers. The source names no count; 4 is a majority of six.|
|O4|Weekly digest: on the session that completes a week, when there is no count alert, the monitor sends the full checklist. A count alert on that session replaces the digest; both have the same content.|
|O5|Every message is non-urgent, starts with "RESEARCH" and, on its second line, "Research only, not an instruction to trade". It lists each sign with its state, value, threshold, reason, data date and study verdict, the signs that flipped since the last session of the previous week, and L1. The text is cut at 1,900 characters; the disclaimer is at the top so the cut never removes it.|
|O6|Only a run with `--send` posts its alert, and only for a session dated today in New York (an NYSE holiday therefore sends nothing). A `--test-alert` run posts one message marked TEST at any time, to check the channel. The 16:40 timer is the only scheduled sender; a manual `--send` run on the same day sends again. A missed day is not re-sent; the next weekly digest shows the state and the week's flips.|
|O7|The timer runs Monday to Friday at 16:40 New York on the rig. On exit 1 the unit retries every 15 minutes, at most 4 starts in 2 hours, then stays failed for the rig's failed-unit checks. A post that reached Discord but whose reply was lost can repeat once on a retry.|
|O8|Delivery: the omp-discord-bot (the owner's Discord bot, running on the rig) through its loopback route `POST http://127.0.0.1:47821/post` with `{channel, text, urgent: false}`, with no proxy and no redirects, channel `trading-alerts` (also used by the breadth-90 timer, `docs/vertex-rebuild/breadth-90.md`). The monitor prints the HTTP result; a failed post exits 1.|
|O9|No path to orders, arming, sizing or risk settings. The monitor loads no live broker, order-routing, execution or go-live module; a test checks the loaded modules. It reads no key or secret.|

## Use

- Every sign and the count are shown whatever their verdict: the owner asked to watch them. Each message prints the verdicts (O5).
- A PASS in a later rerun would make a rule a candidate input for manual review. It would not connect to an engine, the regime composite (`services/research/strategies/composite.py`) or any order path. That needs its own card and an owner decision.
- S5 and S6 are always labeled PROXY. They never stand for the author's InstFlow.

## Code and tests

- Rules: `services/research/strategies/santa_checklist/` (`rules.py` pure; `data.py` fetch; `study.py` study arithmetic; `monitor.py` the command line).
- Tests: `services/research/tests/test_santa_checklist.py` (rules, data parsing, monitor with fakes, study arithmetic, loaded-module check); `infra/santa-checklist/units.test.ts` (timer, service, wrapper).
- Study: `research/backtests/flextiger-santa/run.py`.
- Rig timer: `infra/santa-checklist/` (install steps in the service file header).
- Not reused, on purpose: `packages/api` signal alerts compare two lines on one symbol and fetch two years of bars, so they cannot express weekly or monthly MACD or cross-symbol spreads. `services/research/indicators/core.py` seeds its EMA with an average (D1 differs). The monitor reuses `is_nyse_holiday`, which loads the research package (the research interpreter is required).

## Results (2026-12-14, rig)

Data to 2026-12-11. The tables from "Data" to "Readings at the last bar" are the output of `research/backtests/flextiger-santa/run.py` (the rerun of deviation 5), not edited. "Verdicts", "After the run" and "Limits" are written after the run and decide no verdict.

### Data (fetched 2026-12-14T16:37:44+00:00)

|Series|Rows|First|Last|SHA-256 of date,close,adjclose (first 12)|
|---|---|---|---|---|
|QQQ|6984|1999-03-10|2026-12-11|`f7b8d034856f`|
|SPY|8526|1993-01-29|2026-12-11|`0b5b739fb640`|
|HYG|4951|2007-04-11|2026-12-11|`12f124acd1a6`|
|IEF|6133|2002-07-30|2026-12-11|`cc69984bbf4b`|
|XLK|7036|1998-12-22|2026-12-11|`d529af8a5940`|
|XLY|7036|1998-12-22|2026-12-11|`24b312406246`|
|XLP|7036|1998-12-22|2026-12-11|`e724b4cb49ee`|
|XLU|7036|1998-12-22|2026-12-11|`b40c694ade9b`|
|RPONTTLD (FRED)|2946|2003-01-02|2026-12-11|n/a|

Study period (rule H1): 2007-05-14 to 2026-12-11, 4928 sessions; complete 63-session outcome horizons 4865. Base: hit rate 72.97%, mean `fwd63` 4.00%. Half 2 starts 2017-02-24.

### Rules (H5) against the base (H6)

|Rule|Days true|Raw crossings per year|Episodes (complete)|Hits|Hits needed for p ≤ 0.05|Hit rate|p|Mean `fwd63`|Mean `mdd63`|Half 1 hits|Half 2 hits|In 10% drawdown: hits / n, mean `fwd63`|Verdict|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|S1|378|3.4|27 (26)|22|24/26|84.62%|0.1297|5.78%|-4.67%|11/13|11/13|5/7, 4.68%|FAIL|
|S2|2483|15.0|56 (55)|40|46/55|72.73%|0.5850|4.51%|-5.63%|21/28|19/27|5/9, 3.22%|FAIL|
|S3|2721|22.6|59 (59)|45|50/59|76.27%|0.3427|3.53%|-5.96%|23/28|22/31|5/9, -1.60%|FAIL|
|S4|2459|12.7|55 (55)|39|46/55|70.91%|0.6960|3.61%|-5.69%|20/29|19/26|8/12, 3.66%|FAIL|
|S5|3306|1.0|9 (9)|7|none|77.78%|0.5439|6.46%|-2.39%|3/4|4/5|1/1, 6.69%|INCONCLUSIVE|
|S6|3224|1.1|9 (9)|6|none|66.67%|0.7944|2.94%|-4.57%|2/4|4/5|1/1, 8.82%|INCONCLUSIVE|
|met ≥ 1|4579|4.3|15 (14)|9|14/14|64.29%|0.8492|4.78%|-7.93%|5/8|4/6|6/10, 5.30%|FAIL|
|met ≥ 2|4170|6.8|24 (24)|17|22/24|70.83%|0.6887|5.97%|-5.84%|9/13|8/11|7/10, 8.32%|FAIL|
|met ≥ 3|3113|14.1|50 (50)|37|42/50|74.00%|0.5079|3.15%|-6.62%|17/25|20/25|6/10, -1.02%|FAIL|
|met ≥ 4|1860|14.2|51 (51)|36|43/51|70.59%|0.7113|3.76%|-5.06%|18/24|18/27|4/7, 2.45%|FAIL|
|met ≥ 5|783|10.9|37 (37)|29|32/37|78.38%|0.2965|3.88%|-4.14%|14/17|15/20|0/0|FAIL|
|met ≥ 6|66|1.6|12 (12)|10|12/12|83.33%|0.3305|5.04%|-3.92%|4/6|6/6|0/0|FAIL|

### Study onsets of `met ≥ 4` (non-overlapping; the live monitor reports every crossing)

|Start|`fwd63`|`mdd63`|QQQ ≥ 10% below 252-session high|
|---|---|---|---|
|2007-07-13|5.53%|-8.92%|no|
|2007-12-26|-17.16%|-21.41%|no|
|2008-04-03|-1.93%|-3.31%|yes|
|2008-12-23|8.09%|-11.42%|yes|
|2009-07-31|6.69%|-2.46%|yes|
|2009-11-02|6.71%|0.00%|no|
|2010-02-24|0.20%|-0.58%|no|
|2010-07-23|11.35%|-5.64%|no|
|2010-12-03|6.16%|-0.04%|no|
|2011-04-08|1.77%|-5.55%|no|
|2011-09-16|-3.27%|-9.63%|no|
|2012-02-29|-3.23%|-5.59%|no|
|2012-06-22|10.73%|-1.93%|no|
|2012-10-01|-2.37%|-9.41%|no|
|2013-01-04|2.39%|-0.48%|no|
|2013-05-03|6.72%|-3.31%|no|
|2013-08-26|9.49%|-2.05%|no|
|2014-02-26|0.54%|-6.78%|no|
|2014-07-18|-4.50%|-4.50%|no|
|2014-11-07|2.76%|-1.92%|no|
|2015-02-13|2.50%|-1.74%|no|
|2015-05-15|0.85%|-3.24%|no|
|2016-03-04|4.15%|-1.44%|no|
|2016-11-30|11.51%|-1.73%|no|
|2017-04-24|7.91%|0.00%|no|
|2017-09-01|5.82%|-2.19%|no|
|2017-12-11|10.12%|-1.57%|no|
|2018-04-23|10.91%|-2.12%|no|
|2018-07-25|-5.22%|-7.23%|no|
|2019-01-22|17.52%|-0.23%|yes|
|2019-09-13|7.26%|-4.41%|no|
|2019-12-13|-12.09%|-18.29%|no|
|2020-04-24|19.51%|-1.09%|no|
|2020-08-03|0.00%|-1.94%|no|
|2020-11-04|15.49%|-1.22%|no|
|2021-04-05|8.33%|-4.28%|no|
|2021-07-23|2.46%|-4.23%|no|
|2021-10-29|-5.97%|-11.66%|no|
|2022-03-23|-19.04%|-22.86%|yes|
|2022-07-21|-12.00%|-15.17%|yes|
|2023-06-30|-3.02%|-4.12%|no|
|2023-10-05|10.61%|-4.19%|no|
|2024-01-11|7.06%|-0.52%|no|
|2024-05-17|6.53%|-3.76%|no|
|2024-09-04|12.21%|-2.59%|no|
|2024-12-23|-7.89%|-10.43%|no|
|2025-05-06|17.85%|0.00%|yes|
|2025-08-12|7.44%|-2.89%|no|
|2025-11-12|-3.08%|-5.70%|no|
|2026-03-25|21.87%|-5.03%|no|
|2026-07-13|5.55%|-7.03%|no|

### Funding stress flag L1 (context, report only)

FRED days with `RPONTTLD` ≥ 25 bn since 2021-07-28 (SRF start): 2025-10-31 (50.4), 2025-12-01 (26.0), 2025-12-29 (25.9), 2025-12-31 (74.6), 2026-02-17 (30.5), 2026-11-30 (41.7), 2026-12-01 (34.0).

### Readings at the last bar (2026-12-11)

Units: S1, S4, S5, S6 in USD per share (MACD of the ETF price); S2, S3 in percentage points of 21-session return. Arrows read oldest to newest.

|Sign|State|Value|Data date|
|---|---|---|---|
|S1|MET|-14.19 → -13.54 → -12.26 → -11.75|2026-12-11|
|S2|NOT MET|-0.74 pt → -1.98 pt → -2.29 pt|2026-12-11|
|S3|NOT MET|-4.13 pt|2026-12-11|
|S4|NOT MET|QQQ -7.93 → -10.35; SPY -0.23 → -3.12|2026-12-11|
|S5|NOT MET|-2.17|2026-11-30|
|S6|NOT MET|-0.86|2026-11-30|

Count: 1 of 6.

### Verdicts

|Rule|Episodes|Hit rate (base 72.97%)|p|Verdict|
|---|---|---|---|---|
|S1 QQQ sellers getting tired|26|84.62%|0.1297|FAIL|
|S2 Lenders back above the line|55|72.73%|0.5850|FAIL|
|S3 Growth beating safety|59|76.27%|0.3427|FAIL|
|S4 Weekly MACD lines turned up|55|70.91%|0.6960|FAIL|
|S5 InstFlow proxy QQQ|9|77.78%|0.5439|INCONCLUSIVE|
|S6 InstFlow proxy SPY|9|66.67%|0.7944|INCONCLUSIVE|
|`met ≥ 4` (primary, the monitor's count)|51|70.59%|0.7113|FAIL|
|`met ≥ 1, 2, 3, 5, 6`|14 to 50|64.29% to 83.33%|0.2965 to 0.8492|FAIL|

### After the run

- No rule passes. At a 63-session horizon no single sign and no count of signs beats the base rate of QQQ (72.97% of sessions up 63 sessions later, mean +4.00%) with p ≤ 0.05. S1 comes closest: 22 of 26 episodes up (84.62%, p = 0.13, mean +5.78%); a PASS needed 24 of 26.
- The primary count rule (`met ≥ 4`) had 51 onsets with a hit rate of 70.59%, below the base. Its worst onsets were 2022-03-23 (−19.04%), 2007-12-26 (−17.16%) and 2019-12-13 (−12.09%).
- The test asks whether the signs beat holding QQQ at any time of year, which is the question for a monitor that runs all year. The source's own claim is narrower: the signs mark a turn after a fall. That subset (H7) has 7 to 12 episodes per rule and is report only, so the narrower claim is untested.
- The source's readings reproduce: 1 of 6 met on 2026-12-11, the count the author reports.

### Limits

- S2 (cross dates and three-session hold), S3 (the baskets) and S5 and S6 (the proxy) were chosen with 2025-2026 data inside the study period (basis C).
- One outcome horizon (63 sessions) and one outcome series (QQQ). QQQ rose in 73% of all 63-session windows, so beating its base rate is a high bar.
- The study measures from the signal close; an alert is actionable one session later at the earliest.
- The monitor reports every crossing of the count (14.2 per year, both directions together, over the study period); the study counts non-overlapping onsets. The alert stream as sent is not tested.
- Yahoo data is not stored; a rerun can differ when Yahoo restates prices (G7 prints hashes to show it).

## Deviations

1. Pass rule, after the first run (2026-12-14): a rule whose `n` hits out of `n` cannot reach p ≤ 0.05 is INCONCLUSIVE, not FAIL. At the base hit rate of 72.97% that is every rule with fewer than 10 episodes. This moved S5 and S6 (9 episodes each) from FAIL to INCONCLUSIVE. It can only move a verdict away from PASS. Found by the design review.
2. Monitor rules, after the first run: M1-M6 were inside the frozen block. They decide no verdict, so they moved to "Operating rules" (O1-O9). Changes made at the same time: the "entry window" alert names and the urgent flag were removed (the count rule failed the study), per-sign flip alerts were replaced by the weekly digest's "flipped this week" line, a FRED failure no longer stops the run, a send run fails on incomplete data so the unit retries, and posting needs `--send`.
3. The spec was not committed before the first run. The rules were written to the file before the run, and the run printed the tables pasted below, but no commit proves the order. Every later rerun uses a committed spec.
4. H1 first said the study period starts "about 2007-06" and "from the first day all six signs have data". The code starts at the first session with no sign in warm-up, 2007-05-14. The rule text now says what the code does.
5. The study arithmetic moved from `run.py` into `study.py` with tests, and the study was run again the same day. The numbers are the same as the first run; the tables now show more columns (raw crossings per year, hits needed) and two decimals.

## Change log (operating rules)

- 2026-12-14: O1-O9 written (deviation 2). Same day, after the code review: O6 names the `--test-alert` run; O8 states no proxy and no redirects.
