# Stage 9: implementation readiness

## Implementation readiness (egm-implementation-readiness)

**Next action:** add a `## Detailed Implementation Plan` to `design.md` before line 134. Use the layout of `docs/vertex-rebuild/designs/vertex-fom-netflow-veto-backtest/design.md:227-300`: a files table, a `study.py` contract, numbered `run.py` steps, phases and named tests. The draft code already exists, so this means writing down decisions already made. It should take 1–2 hours.

**Verdict: FAIL on the Implementation Readiness Standard.** I found 3 🔴, 8 🟡 and 3 🟢. Section 7 (lines 134–140) is 3 summary bullets. The draft `study.py` makes at least 8 rules that the document never states, and one of them contradicts the document's R4.

---

### 🔴 Blockers

**IR-1 · 🔴 · lines 136–137 (rule at line 27)**.

- **Problem:** The entry threshold is defined two different ways.
  - Line 27 (R4) says: P90 of the **previous 663 gaps**. Each of those gaps is out-of-sample, scored by the fit that existed at its own time.
  - The draft `gap_series()` uses P90 of the **absolute in-sample residuals of the current fit**.
  - These give different thresholds and different trades. Section 7 says only "P90 rank rule", so the implementer has to pick one.
- **Fix:** State one definition in section 7:
  - in-sample or out-of-sample;
  - signed or absolute values;
  - `rank = 1 + q(n−1)` with linear interpolation.
  - If you choose "previous gaps", also state that warm-up becomes 663 + 663 observations (about 17 sessions).

**IR-2 · 🔴 · lines 136–137**.

- **Problem:** There is no `study.py` contract: no dataclasses, no function signatures, no units. The draft contains rules found nowhere in the document:
  - the regression has no intercept (implied only by the formula at line 26);
  - signals with `β_ES ≤ 0` are skipped;
  - the hedge is at least 1 ES contract;
  - Python `round()` uses banker's rounding, so 2.5 rounds to 2 (line 33 says only "rounded");
  - a trade's path must stay on the same NQ and ES contracts;
  - `Trade.exit_t` is the exit bar's close time (start + 300 s);
  - multipliers are NQ $20 and ES $50 (derivable, but not stated).
- **Fix:** Add a "Data contract of `study.py`" list covering:
  - `Bar`, `Observation`, `Signal`, `Params`, `Costs`, `Trade`, `Summary`;
  - `observations()`, `rank_quantile()`, `gap_series()`, `hedge_contracts()`, `trade_fees()`, `backtest()`, `summarize()`, `session_days()`;
  - each rule above stated explicitly.

**IR-3 · 🔴 · line 138**.

- **Problem:** "Unit tests on synthetic bars" names no test cases. The standard requires happy-path and edge-case tests.
- **Fix:** List the cases. Include the 9 the draft already has:
  - rank 596.8 → 595.8 on the values 0..662;
  - contract change, missing bar, weekend, pre-09:30;
  - recovers betas of about 1.3 / −0.1;
  - hedge 1.306 → 2 ES, fee $43.50, stress fee;
  - side, entry and exit P&L;
  - date filter, skip minutes, broken paths;
  - `β ≤ 0`;
  - summary and drawdown.

  Add cases that are still missing:
  - the R4 threshold definition (IR-1);
  - a hedge ratio of exactly x.5;
  - the V7 boundary bars;
  - the variant choice, the verdict and the random control (IR-5, IR-6).

#### 🟡 Major

**IR-4 · 🟡 · lines 139–140**.

- **Problem:** `run.py` does not exist and the plan describes it in one clause. Undefined:
  - CLI flags (`--data`, `--out`, `--dry-run`?);
  - how `{ES,NQ,ZN}_5min.csv` rows map to `Bar`;
  - the output directory and file names;
  - the HTML contents;
  - the equity-curve format, which may need a new dependency such as matplotlib (choosing a dependency breaks the Zero-Decision Rule);
  - the iteration log's file name and columns;
  - whether `gap_series` runs once per window size with quantiles `(0.90, 0.95, 0.97)`.
- **Fix:** Add a numbered "`run.py` algorithm" like the fom design. Name the output files, e.g. `~/Documents/reports/web/vertex-residual-reversion/{results.json,index.html,iteration-log.csv}`. Specify the equity curve as inline SVG using the standard library only.

**IR-5 · 🟡 · lines 139–140 (rule at lines 110–111)**.

- **Problem:** No file is assigned the random-direction control. Undefined:
  - the seed value;
  - whether the coin flip is per trade;
  - whether hedge size and fees stay the same;
  - whether "higher" means strictly higher;
  - whether "each window" includes train.
- **Fix:**
  - Add a `random_control(trades, runs=1000, seed=<int>)` function to `study.py`.
  - Flip `side` per trade; keep `es_contracts` and fees.
  - Report the share of runs with a strictly higher net P&L, for validation and holdout.
  - Test it.

**IR-6 · 🟡 · lines 139–140 (rules at lines 101, 105–108)**.

- **Problem:** The variant choice and the verdict are not assigned to any testable function. Unhandled edge cases:
  - no variant reaches 30 train trades;
  - two variants tie on train net P&L;
  - the t-statistic is undefined when n < 2 or the standard deviation is 0.

  The draft's `summarize` returns `None` for that t-statistic, and the document does not say how the verdict treats `None`.
- **Fix:** Add `choose(train_summaries)` and `verdict(validation, holdout, untouched_base, untouched_stress)` to `study.py`.
  - Define what happens with no eligible variant (e.g. "No edge, reel V0 reported").
  - Define the tie-break (e.g. the lower V number).
  - Define the t-statistic as mean ÷ (sample sd with n−1 ÷ √n), with `None` counting as a fail.

**IR-7 · 🟡 · lines 139–140 (rule at lines 113–116)**.

- **Problem:** The rule "validation and holdout are each run once" has no enforcement. The fom convention (`fom-netflow-veto/run.py:145-155`) uses four guards; this plan has none:
  - a design SHA check;
  - refusing to run with uncommitted tracked files;
  - refusing when `results.json` already exists;
  - recording the commit and data hash.
- **Fix:** Copy those guards into the `run.py` steps. Add `design_sha256()` / `DESIGN_SHA256` to `study.py`, computed over the text above a `## Results` heading.

**IR-8 · 🟡 · lines 134–140**.

- **Problem:** The file list is incomplete, so it cannot serve as a write allowlist. Missing:
  - `services/research/strategies/residual_reversion/__init__.py`;
  - `research/backtests/residual-reversion/README.md` (the convention requires one);
  - the edit to `services/research/tests/ci-suites.txt`. There are 9 `ci-suites*.txt` files and line 138 does not say which one;
  - `before-after.svg` and the EGM report files in this design folder.
- **Fix:** Add a Files table with a "Change" column. Include: "Add the test file line (tests/test_residual_reversion.py) to `services/research/tests/ci-suites.txt`" (the draft already has it at line 204).

**IR-9 · 🟡 · lines 134–140**.

- **Problem:** There are no phases or checkpoints. The standard requires each phase to leave the code buildable and testable.
- **Fix:** Four phases, each with its checkpoint:
  1. `study.py`, tests and the ci-suites line. Checkpoint: pytest passes.
  2. `fetch_data.py`. Checkpoint: bar counts per week are printed.
  3. `run.py --dry-run`. Checkpoint: observation, warm-up and signal counts per window, with no P&L shown.
  4. The single real run, then the results go into the README.

**IR-10 · 🟡 · lines 139–140 (rules at lines 66, 82, 101)**.

- **Problem:** Train starts on 2026-09-14, but warm-up length depends on the variant's window:
  - window 663 starts trading about 8.5 sessions in (around 2026-09-24);
  - V6 (window 200) starts about 6 sessions earlier.

  "Highest train net P&L" therefore compares variants over different numbers of days.
- **Fix:** State one first train signal day for all variants: the first day on which the largest window (663) is warm. `--dry-run` should print that day.

**IR-11 · 🟡 · line 137 (rule at line 99, V7)**.

- **Problem:** The meaning of "Skip open/close 30/15" is not defined. The draft applies it to the signal bar: start ≥ 10:00 and close ≤ 15:45. Exits can still run past 15:45, and the document could also mean the entry or exit bar.
- **Fix:** Define it explicitly. For example: "signal bar start ≥ session open + skip_open, and signal bar close ≤ 16:00 − skip_close; the exit is not limited."

#### 🟢 Nits

**IR-12 · 🟢 · line 149**.

- **Problem:** Two mismatches with the knowledge-base advice:
  - The knowledge base says "t > 3"; the decision says "t ≥ 3".
  - The knowledge base says "fewer than 10 variants"; round 2 (line 115) allows 16 in total.
- **Fix:** Pick `>` or `≥` and state the reason. Say whether round 2 raises the t threshold or only reports the total variant count next to the verdict.

**IR-13 · 🟢 · line 139 (rule at lines 64–65)**.

- **Problem:** The study uses ESZ6/NQZ6 through 2026-12-11. The CME equity-index roll is Thursday 2026-12-10, so the last 2 holdout days are on the expiring, thinner contract. The `fetch_data.py` docstring says "front month by volume", which is wrong for those 2 days.
- **Fix:** Either fetch ESH7/NQH7 for 12-10 and 12-11, or state that Z6 is used on purpose and that the 0.5-tick slippage may be optimistic on those days.

**IR-14 · 🟢 · line 139**.

- **Problem:** `fetch_data.py` has two gaps:
  - it calls the private `ibkr_history._failure`;
  - it does not check that `--out` is outside the repository, unlike the fom runner's `outside_repository`.
- **Fix:** State that the private import is accepted, or expose a public helper. Add `outside_repository(args.out, ROOT)` to the plan.

---

**Next:** write the Files table first (IR-8). It takes about 10 minutes and sets the file boundary for every other fix.

## Codebase details (egm-codebase-details)

**Fix first:** rewrite R4 (line 27) and the P90 term (line 40) to match `rank_quantile`/`gap_series`. That threshold decides every trade, and the design describes it differently from the code.

Verdict: the plan **fails** the Implementation Readiness standard. The fill model, hedge formula, cost arithmetic, windows and `pairs.ols` reuse match the code. The threshold definition contradicts the code, and section 7 (lines 134–140) is too thin to build `run.py` without making design choices.

### Checked and matching (no action)

- **Fill model** (lines 71–74): signal at the close of bar i, entry at the open of i+1, exit at the close of i+hold. `backtest` checks that bars i..i+hold are consecutive and fall on the same day. It sets `busy_until = last − 1`, so a signal on the exit bar can open a new position. All of this matches.
- **Hedge**: `hedge_contracts` uses β_ES × NQ close × 20 ÷ (ES close × 50) at the close of bar i. Matches R8 and line 73.
- **Costs**: $2.25 commission and 0.5 tick per side. NQ tick is $5 and ES tick is $12.50. `trade_fees(2)` = $43.50, which matches line 77, and a test checks it.
- **Rank rule arithmetic**: rank = 1 + q(n−1), floor plus linear interpolation. 596.8 for 663 observations is correct.
- **`pairs.ols`**: exists, is imported as `from strategies.pairs import ols`, and adds no constant. Coefficient order is (ES, ZN).
- **Windows**: `backtest` filters on signal day, start and end inclusive. Matches "Dates (signal days)".
- **Data**: `fetch_data.py` fetches TRADES bars, `useRTH=0`, one request per week ending Saturday 00:00 UTC. The ZN roll week is 2026-11-23. Base commit `3d07386d8` exists. `test_residual_reversion.py` is in `ci-suites.txt` (line 204).

#### Findings

**F1 🔴 Blocker. Lines 27, 40. The P90 threshold contradicts the code.**.

- Doc says: "|gap| larger than the P90 of the previous 663 gaps", and P90 is "the value 90 % of the values are below".
- Code does: `gap_series` takes P90 of the **absolute in-sample residuals** of the *current* fit over those same 663 observations. It does not use the 663 earlier out-of-sample gaps, and it does not use signed values.
- Why it matters: signed P90 ≈ 1.28σ and |·| P90 ≈ 1.645σ, so the threshold and trade count change a lot. Goals (line 49) says "implement R1–R4 exactly", so an implementer following the doc would write different code.
- Fix: write R4 as "|gap| > P90 (rank 1 + q(n−1), linear interpolation) of |residuals| of the 663-observation fit, using the current β, in-sample". Put the same wording in Terms.

**F2 🟡 Major. Lines 134–140. Files are not marked Create/Modify, and the scope is incomplete.**.

- No file has a Create, Modify or Delete label.
- Missing from the list:
  - `services/research/tests/ci-suites.txt` (Modify; already modified in the worktree)
  - `services/research/strategies/residual_reversion/__init__.py` (Create)
  - `research/backtests/residual-reversion/README.md` (the fom-netflow-veto convention has one, with run steps and results)
- Fix: list every path with Create/Modify.

**F3 🟡 Major. Line 139. `run.py` is only a list of nouns. The standard's zero-decision rule fails.**.

- Missing: CLI arguments, input path, output files (results JSON or HTML), and how CSV rows become `Bar` objects (high, low and volume dropped).
- fom-netflow-veto's `run.py` has single-run guards: `--dry-run`, refuse a changed design hash, refuse an uncommitted tracked file, refuse an existing `results.json`. It records design and data hashes. This design says "run once" (line 114) but names no way to enforce it.
- Fix: specify the `run.py` interface and the once-only guards. Copy them from `research/backtests/fom-netflow-veto/run.py`.

**F4 🟡 Major. Lines 110–112. The random-direction control is underspecified.**.

- The seed value is missing ("fixed-seed" only).
- Not stated: whether the ES hedge count and fees are kept per trade; whether "higher" is strict; whether the 1 000 runs are per window or pooled.
- None of this exists in `study.py` yet.
- Fix: state seed = N, keep `es_contracts` and fees from the strategy trade, flip only `side`, use strict ">".

**F5 🟡 Major. Lines 84, 101. Variants get unequal train spans.**.

- `gap_series` starts at index `window`, and the data starts 2026-09-14, the same day train starts.
- V6 (window 200) gets signals about 6 sessions before V0–V5 and V7 (window 663, about 8.5 sessions of warm-up).
- The choice rule ranks by total train net P&L, so this gap biases the choice.
- Also undefined: what happens if no variant reaches 30 train trades, and how ties break.
- Fix: one common first signal day for all variants (the first day after 663 observations), plus a rule for "no eligible variant" and for ties.

**F6 🟡 Major. Lines 31, 73–74. Entry filters and rounding in the code are not in the doc.**.

- `backtest` skips signals with `beta_es <= 0` and `gap == 0`.
- `hedge_contracts` returns at least 1 (`max(1, round(ratio))`).
- Python `round` rounds half to even, so 2.5 → 2.
- Fix: add these three rules to section 3.

**F7 🟡 Major. Lines 99, 94. The skip-open/close columns have no unit definition.**.

- Code (`_allowed`): skip-open compares against the signal bar's **start** (≥ 10:00 for 30). Skip-close compares against the signal bar's **close** (≤ 15:45 for 15). The exit bar is not checked.
- Fix: state "measured on the signal bar: start ≥ 09:30+open; close ≤ 16:00−close".

**F8 🟡 Major. Line 65, plus the `fetch_data.py` docstring. Contract dates are wrong or questionable.**.

- ZNZ6 coverage ends Friday 2026-11-20. 2026-11-21 is a Saturday and only the `endDateTime` bound.
- `fetch_data.py` says it picks "the front month by volume". The CME equity roll is about 8 days before the 2026-12-18 expiry, around 12-10. So ESZ6/NQZ6 on 12-10 and 12-11 are likely the back month by volume, and those are holdout days. This is an inference from the standard roll calendar; I did not check volumes.
- Fix: write "ZNZ6 through 2026-11-20". Either verify the Dec/Mar volume on 12-10 and 12-11 and state it, or record it as a known limit of the holdout.

**F9 🟡 Major. Lines 138, 139. The test plan and data contract are missing.**.

- Line 138 says only "unit tests on synthetic bars". The standard asks for named cases. The draft already has 9 tests: rank rule, observation filter, β recovery, hedge and fees, long-after-negative-gap, date/skip/broken-path filters, non-positive β, summary, session days. List them.
- The data contract is not stated:
  - CSV output `~/Documents/reports/web/vertex-residual-reversion/data/{ES,NQ,ZN}_5min.csv`
  - columns `t,contract,open,high,low,close,volume`, where `t` is bar start in UTC epoch seconds
  - required env vars `VERTEX_HISTORY_URL` and `VERTEX_DEPLOY_STATUS_TOKEN`
  - 8 retries on 429 responses
- Fix: add the test-case list and a "Data contract" bullet.

**F10 🟡 Major. Line 149 against line 114. The variant count conflicts with the cited source.**.

- The decision cites "fewer than 10 variants".
- Section 4 allows round 2 to add up to 8 more, for 16 counted variants.
- Fix: cap the total at 9 or fewer, or say why going over is accepted.

**F11 🟢 Nit. Line 149. The t-statistic is stated two ways.**.

- The answer column says "t > 3"; the decision and line 106 say "t ≥ 3".
- The code's formula is not defined in the doc: mean ÷ (sample sd ÷ √n), returning `None` when n ≤ 1 or sd = 0.
- Fix: pick one bound and define t.

**F12 🟢 Nit. Line 137. "summary" leaves its contents unstated.**.

- `summarize` also returns wins, max drawdown, daily Sharpe (√252, days with no trade count as 0) and the equity curve keyed on exit time.
- Fix: list these fields.

**F13 🟢 Nit. Lines 26, 66, 72. Smaller undocumented details.**.

- The regression has no constant.
- A missing ZN bar inside the hold path voids the trade.
- The path check also requires the same NQ and ES contract.
- `ols` raises `ValueError` on a singular matrix, and `gap_series` does not catch it.
- Thanksgiving week (11-26, 11-27): the code does not exclude holidays or half days, so those shortened sessions count as normal days. I have not checked that the 5-minute data has bars for them.
- Code docstring drift: the `backtest` docstring says "bars from i + 1", but the code checks from bar i.

**Total: 1 🔴, 9 🟡, 3 🟢.**.

Next: correct R4 on line 27 using the F1 wording. It takes about 5 minutes.
