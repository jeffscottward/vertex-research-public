# Stage 6: comprehension test

## Comprehension test (egm-comprehension)

### What this proposes

A pre-registered backtest of the stat-arb strategy from an Instagram reel. On each 5-minute bar, the NQ (E-mini Nasdaq-100) return is regressed on the ES (E-mini S&P 500) and ZN (10-year Treasury note) returns. When the leftover NQ return ("gap") is larger than the 90th percentile of recent gaps, the strategy trades against it: long NQ / short ES, or the reverse, with a hedge sized by β_ES. It flattens after one bar.

The rules were fixed before any results were seen. They cover:

- **Data:** IBKR 5-minute bars, 2026-09-14 to 2026-12-11, regular-hours bars only.
- **Fills:** at the next bar's open.
- **Costs:** $43.50 per base round trip for 1 NQ + 2 ES, plus a stress case.
- **Windows:** a train window (8 weeks), a validation window (4 weeks) and last week as the holdout.
- **Variants:** a fixed list of 8 (V0 = the reel's rules). The pick is the variant with the highest net P&L on train among those with at least 30 trades. That pick runs once on validation and once on the holdout.
- **Verdict:** Edge shown / Weak / No edge, from validation and holdout P&L, at least 200 trades, a t-statistic of at least 3 and a stress-cost check. A random-direction control is reported alongside.

The depth rules R5 and R6 are left out because there is no depth history. No orders are placed. Even if an edge shows, the strategy cannot be deployed, because owner rules require defined-risk option positions. The work is research-only Python under `services/research/strategies/residual_reversion/` and `research/backtests/residual-reversion/`.

#### How the existing system works, per this document

- A read-only IBKR history service, `vertex-history`, serves historical bars. It keeps only about 60 minutes of order-book depth, and only in memory.
- Research backtests follow a two-folder convention: `research/backtests/<name>/` plus `services/research/strategies/<name>/`. The example is `fom-netflow-veto`. Reports live outside the repository.
- A least-squares helper, `strategies.pairs.ols`, already exists.
- Unit tests are registered in `ci-suites.txt`.
- Vertex owner rules require every new position to be a defined-risk option structure with maximum loss of at most 2 % of the account.
- Quant knowledge bases can be queried through "kb-chat".

---

#### Findings

##### Feature range (lines 1–133)

**F1 · 🟡 Major · lines 25–27, 67 (R2/R4 and warm-up)**.

- **Problem:** It is unclear what "the previous 663 gaps" in R4 are. They could be in-sample residuals of the current fit. Or each could be the out-of-sample gap from its own rolling fit. If they are out-of-sample, the warm-up is about 1 326 observations, not 663 (line 67). The two readings give different P90 thresholds and different trade counts. It is also unstated whether the regression has an intercept. The on-screen formula `NQ − (1.306 ES − 0.085 ZN)` suggests it does not.
- **Fix:** In R2/R4 or section 3, state:
  1. Whether there is an intercept.
  2. That the fit for bar t uses observations t−663 … t−1.
  3. Exactly which 663 gaps the P90 is taken over.
  4. The warm-up length that follows from 1–3.

**F2 · 🟡 Major · lines 48, 50 vs. 88–102**.

- **Problem:** Two contradictions:
  - The Goals say the variants are tried only "if the reel's rules lose money". Section 4 compares all 8 variants on train unconditionally, and V0 is one of them. The reader cannot tell whether the variant search is conditional, or what "lose money" means: on train, on validation, or net of costs.
  - The Goals say R1–R4 and R7–R9 are implemented "exactly". The study adds things the reel does not state: next-bar-open fills, an observation filter of 09:30–15:55 only, same-contract and same-day rules, and costs. Those are deviations from the reel.
- **Fix:**
  - Make the Goals match section 4: "all 8 variants are run on train".
  - Add a short "Deviations from the reel" list: fill timing, session filter, roll handling, and hedge rounding.

**F3 · 🟡 Major · lines 114–116 (round 2)**.

- **Problem:** Round 2 runs after round 1 has already shown validation and holdout results. Those windows are then no longer untouched. The document does not say whether round 2 can produce an "Edge shown" verdict, or which verdict counts if the rounds disagree.
- **Fix:** Add one sentence. Either round 2 verdicts are capped at "Weak", or round 2 needs a new untouched window. Name which round's verdict is final.

**F4 · 🟡 Major · lines 8, 4 (missing files)**.

- **Problem:** `before-after.svg` is referenced, but the folder contains only `design.md`. Line 4 says "EGM review reports are in this folder", and none are there. The infographic renders broken, and the reader cannot find the reviews.
- **Fix:** Add the SVG and the reports, or remove the references. Spell out what EGM is, or link it.

**F5 · 🟡 Major · lines 4, 55, 127–128 (undefined project terms)**.

- **Problem:** These are used with no definition or link:
  - "arming" and "risk settings" (lines 4, 55).
  - "Vertex owner rules (2026-11-04, 2026-11-02)": dates are given, but there is no document or link.
  - "Card" (line 3) and "portal page" (line 58).
- **Fix:** Add one line each to Terms, or link the owner-rules document and the card.

**F6 · 🟡 Major · lines 31, 75 (hedge ratio)**.

- **Problem:** R8 uses "notional" but never gives the contract multipliers. The reader has to work them out from the tick values ($50 per ES point, $20 per NQ point). "Rounded" is not defined: nearest, half-up, or floor. Nothing says what happens if rounding gives 0 ES contracts.
- **Fix:**
  - Add to Terms: "Notional = price × multiplier (ES $50, NQ $20)".
  - State the rounding rule and the minimum of 1 ES contract (or skip the signal).

**F7 · 🟢 Nit · lines 88–100 vs. 82–86 ("Window" overloaded)**.

- **Problem:** "Window" is both a date range (train/validation/holdout) and the column for the regression/percentile lookback length (663, 200).
- **Fix:** Rename the variant column "Lookback (obs)".

**F8 · 🟢 Nit · lines 67, 84, 98 (warm-up vs. window start)**.

- **Problem:** The data starts on the same day as train (2026-09-14). Gaps in the description:
  - The first about 8.5 sessions of train cannot produce signals.
  - V6 (lookback 200) warms up sooner. It is unclear whether it gets extra train trades, which would bias "highest train P&L".
  - Nothing says whether validation and holdout fits use lookback bars from earlier windows.
- **Fix:** State a common first signal bar for all variants. State that lookback may reach into earlier windows.

**F9 · 🟢 Nit · line 99 (V7 skip rule)**.

- **Problem:** It is unclear whether "Skip open/close 30 / 15" filters signal bars or entry bars, and whether it is measured from 09:30 and 16:00.
- **Fix:** Example: "no signal whose bar starts before 10:00 or at or after 15:45".

**F10 · 🟢 Nit · lines 40, 27 (P90)**.

- **Problem:** Terms defines P90 loosely. R4's rank 596.8 implies linear interpolation between the 596th and 597th sorted values, but this is never said.
- **Fix:** Add "linear interpolation between order statistics" to the P90 term.

**F11 · 🟢 Nit · lines 76–77 (cost arithmetic)**.

- **Problem:** The factors in `2 × 2 × (2.25 + 6.25)` are not labelled. The example also assumes a 2-ES hedge, but the hedge size varies per trade.
- **Fix:** Label the factors: "2 sides × 2 ES contracts × …". Add "costs scale with the hedge size of each trade".

**F12 · 🟢 Nit · lines 104–108 (verdict edge cases)**.

- **Problem:**
  - "Per-trade t-statistic" is never defined: the mean of net per-trade P&L divided by its standard error, tested against 0?
  - Nothing covers the case where no variant has at least 30 train trades.
  - It is unclear whether the random-direction control (lines 110–112) affects the verdict, or is only reported.
- **Fix:** One sentence on each.

**F13 · 🟢 Nit · lines 121–122**.

- **Problem:** "The measured result understates the reel's selectivity" is vague. Selectivity is not a result. The likely intended meaning is that the result may understate per-trade edge and overstate trade count.
- **Fix:** Rephrase in those concrete terms.

**F14 · 🟢 Nit · line 131**.

- **Problem:** "$250 on one NQ" depends on an NQ price level that is never stated. The claim that a 5 bp gap "does not pay option bid-ask spreads" has no supporting number.
- **Fix:** Give the assumed NQ price and a typical option spread, or cite the source.

**F15 · 🟢 Nit · line 1 / title**.

- **Problem:** "Residual reversion" is never stated as a thesis: the gap is expected to close within the hold, so fading it pays.
- **Fix:** Add one sentence to the Problem section.

##### Detailed range (lines 134–150)

**F16 · 🟡 Major · lines 139–140, 57–58 (outputs)**.

- **Problem:** `run.py` writes the "iteration log, report HTML and the equity curve". The design never says:
  - where these go ("outside the repository" — which path?),
  - what format the iteration log uses,
  - how a reader reproduces a run (the command and its arguments).
- **Fix:** Give the output path, the log format (for example JSONL with variant number, round, reason and metrics) and the run command.

**F17 · 🟡 Major · line 138 (tests)**.

- **Problem:** Goals promise R1–R4 and R7–R9 "exactly, with tests". Section 7 says only "unit tests on synthetic bars". There is no list of the behaviours the tests check. `ci-suites.txt` has no path and no explanation.
- **Fix:**
  - List the test cases: known-β recovery, P90 rank at n=663, sign → direction, next-open fill, the same-day/consecutive skip, hedge rounding, and the $43.50 cost.
  - Give the path of `ci-suites.txt` and what it controls.

**F18 · 🟢 Nit · lines 136–137**.

- **Problem:** "reuses `strategies.pairs.ols`" does not say what that helper returns or whether it fits an intercept. This links to F1.
- **Fix:** Add a short description of the helper.

**F19 · 🟡 Major · lines 144, 149 (knowledge bases)**.

- **Problem:**
  - "kb-chat", `kb-quantmarkov` and `kb-quantstackai` are undefined and unlinked.
  - The source reel IDs have no links.
  - "The agent's own reasoning" does not say which agent.
  - The "one neutral question" is not quoted, so it cannot be audited.
  - Line 74 says "the quant knowledge base" (singular), but section 8 names two.
- **Fix:** Define kb-chat in one line, link the reels, quote the question, and make line 74 name the specific knowledge base.

**F20 · 🟡 Major · line 149 vs. 114–116**.

- **Problem:** The knowledge base advised "fewer than 10 variants". The decision turns that into "8 variants per round", and round 2 allows 16 in total. That conflicts with the advice the section cites as its reason.
- **Fix:** Cap the total at 9 or fewer across both rounds, or state why per-round counting is acceptable.

**F21 · 🟢 Nit · line 149**.

- **Problem:** The knowledge base says "t > 3"; the decision says "t ≥ 3", without explanation.
- **Fix:** Use the same threshold, or note the deliberate difference.

---

**Counts:** 0 🔴 Blocker · 11 🟡 Major · 10 🟢 Nit.

The six findings that most affect whether the rules can be read one way only:

- **F1:** which gaps the P90 uses, and the warm-up length.
- **F2:** whether the variant search is conditional, and the deviations from the reel.
- **F3:** round 2's verdict status.
- **F4:** the missing infographic and review files.
- **F16:** where outputs go and how to reproduce a run.
- **F17:** the missing test list.

Next: fix F1 first. Add the intercept and gap-set definition to R2/R4 (lines 25–27); that also settles F8 and F18.
