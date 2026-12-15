# Stage 5: initial zoom out

## Initial zoom out (egm-zoom-out)

**Next action:** fix F1–F3 in `design.md` before any P&L run. Each takes about 10 minutes and changes text only.

**Stage 5 zoom-out review of `vertex-reel-residual-reversion/design.md`, lines 1–150:** 0 🔴, 5 🟡, 5 🟢.

**Context check:** passes. The goal, the reason for the study, the rules taken from the reel, what is out of scope and how it is limited are all clear. The study reuses the existing research layout (`research/backtests/<name>/` + `services/research/strategies/<name>/`) and `pairs.ols`.

---

### F1 🟡 The "pre-registered" claim has no lock (lines 1, 69, 80, 134–140)

- **Problem:** The title and §3/§4 say "fixed before any result". The sibling `fom-netflow-veto` study already enforces that in `run.py` with five guards:
  - `DESIGN_SHA256` over the text above a `## Results` heading
  - `dirty_paths()`, which refuses uncommitted files
  - `outside_repository()`
  - a refusal to run when `results.json` already exists
  - `--dry-run`, which prints counts but no outcomes

  This design names none of these guards and has no `## Results` heading to hash above. The bars are already fetched (`~/Documents/reports/web/vertex-residual-reversion/data`, 10:22 today). That is allowed, but nothing records that no P&L was computed before the design was frozen.
- **Fix:** Add one bullet in §7: "`run.py` reuses the fom-netflow-veto guards: a design hash over the text above `## 9. Results`, refusal on a dirty tree, refusal when `results.json` exists, and a `--dry-run` that prints signal counts only." Add an empty `## Results` section and a `README.md` in `research/backtests/residual-reversion/`, as in fom.

#### F2 🟡 R4 does not say which values the threshold uses (lines 28–29, 48)

- **Problem:** The goal is to implement R1–R4 "exactly". R4 says "P90 of the previous 663 **gaps**", which reads as past out-of-sample gaps, with or without absolute values. The draft `study.py:163-177` does something else: it takes P90 of the **|in-sample residuals| of the current fit**, and the fit has no constant. In-sample residuals are smaller than out-of-sample gaps, so the threshold comes out lower and the study takes more trades. The draft also adds two rules the design never states: skip when `beta_es <= 0` (`study.py:214`), and hedge with at least 1 ES (`study.py:184`).
- **Fix:** Rewrite R2–R4 and R8 to state four things:
  - no constant in the fit
  - the threshold is P90 of |residuals| of the same 663-observation fit
  - skip the signal when β_ES ≤ 0
  - hedge with at least 1 ES
  
  Add one sentence on why in-sample residuals match the reel: its 663 dots are the regression sample.

##### F3 🟡 The "Edge shown" verdict cannot be reached for most variants (lines 101–108)

- **Problem:** Validation plus holdout is about 18 full sessions, one half session and 5 more sessions. That is about 1,840 observations.
  - At q = 0.90, that gives about 180 signals, close to the 200-trade gate.
  - V3, V4 and V5 (q 0.95 / 0.97) give about 55–95 signals.

  So with the windows already fixed, only "Weak" or "No edge" is possible for most variants. This is a result of how the windows were set, not a finding about the strategy.
- **Fix:** Record the signal counts per variant from a `--dry-run` (counts only, no P&L) before freezing. Then make one change: lower the gate to a count the data can reach, lengthen validation, or state in §4 that "Edge shown" is unreachable for V3–V5.

##### F4 🟡 Round 2 reuses a holdout it has already seen (lines 114–116)

- **Problem:** Round 2 adds up to 8 new variants and tests them on the same validation and holdout weeks. Those weeks are no longer untouched after round 1. Reporting both rounds side by side keeps the record honest, but a round-2 verdict is still chosen after seeing the result. Round 2 is also a speculative extension, so it falls under YAGNI.
- **Fix:** Delete round 2. If it stays, add: "A round-2 variant can be rated at most *Weak (exploratory)*. *Edge shown* needs data after 2026-12-11."

##### F5 🟡 The deployability answer is buried in §6 (lines 14–16, 125–131)

- **Problem:** The owner asked how to make a profit. §6 answers that even a real edge cannot be traded under the owner rules: the position is a futures spread without defined risk, and the option version does not cover option spreads. A reader of §1 Goals does not learn this.
- **Fix:** Add one non-goal or goal line in §1: "The deliverable is a research verdict. A positive result is not tradable under the 2026-11-04 rules without an owner exception (§6)." The report verdict should say the same.

##### F6 🟢 The statistics sit in the untested script (lines 136–140)

- **Problem:** §7 puts the windows, the variant choice, the iteration log and (by omission) the 1,000-run random-direction control and the verdict in `run.py`. The tests only cover `study.py`. In fom, `study.study()` computes the verdict and `run.py` handles only reading and writing files.
- **Fix:** Move the variant choice, the random control and the verdict into `study.py` so the tests cover them. `run.py` should only load data, render and write.

##### F7 🟢 The iteration log has no defined place (lines 89, 114, 139)

- **Problem:** The log is required in three places but never located. It could be a file, a design section or a `results.json` key.
- **Fix:** Name one place, for example "`iterationLog` array in `results.json`, copied into `## Results`".

##### F8 🟢 V6 gets a longer train window than the other variants (lines 98, 66–67, 101)

- **Problem:** With window 200, V6 warms up about 6 sessions before the 663-window variants. Its train window therefore has more days, and the choice rule (highest train net P&L) compares unequal samples.
- **Fix:** Start every variant's first signal day at the 663-observation warm-up date.

##### F9 🟢 The contract choice spans the December equity roll (lines 65, 85)

- **Problem:** ESZ6 and NQZ6 are used through 2026-12-11. The December roll is around 2026-12-10, so the last two holdout days trade the contract that volume is leaving.
- **Fix:** Add one line in §2: either "Z6 kept through 12-11 for continuity; volume moves to H7 from 12-10" or switch to ESH7/NQH7 from 12-10.

##### F10 🟢 Existing contract specs and order-flow data are not mentioned (lines 120–123; draft `study.py:33-34`)

- **Problem:**
  - `backtesting/l2_feed.py:92-95` already defines ES/NQ tick size and multiplier. The draft redefines them as `MULTIPLIER` and `TICK`.
  - §5 says no depth data exists, which is true. It does not mention the minute-level order-flow summaries that `l2_feed.py` says exist.
- **Fix:** Import the instrument specs from `l2_feed`. Add one line in §5 on why the order-flow summaries are not a usable stand-in for the depth imbalance Q. Do not build a stand-in filter now.

---

**Not flagged:** keeping 8 variants is fine because the owner asked for profit-seeking variants. The random-direction control is fine because the knowledge base backs it. The cost arithmetic checks out at $43.50. The section altitude is right for a pre-registration.

**Next:** add the four precise rules from F2 to R2–R4 and R8 (lines 26–31). After that, every later fix has a fixed definition to build on.

## Inventive catalyst (egm-inventive-catalyst)

**Fix IC-1 first.** The verdict asks for at least 200 untouched trades (line 105), but the untouched window is about 24 sessions. That gives roughly 180 trades for V0 at best, so "Edge shown" is close to impossible no matter what the data says.

Result: 0 🔴, 4 🟡, 2 🟢. Review only; no files changed. One genuine invariant is respected: the owner's defined-risk rule (§6) is a hard limit, not a compromise to remove.

---

### IC-1 🟡 Major: the 200-trade bar fights the short validation and holdout windows

- **Lines:** 49, 65–67, 80–86, 105
- **False compromise:** The study uses only the ESZ6/NQZ6/ZNZ6 contracts, so it has 13 weeks of data. The 663-observation warm-up then uses up about 8.5 train sessions. The untouched pool is validation plus holdout:
  - About 24 sessions (Nov 26 is Thanksgiving, Nov 27 closes early) × about 78 bars ≈ 1,870 observations.
  - At about 10% P90 exceedances: about 180 V0 trades, about 90 at q = 0.95, about 55 at q = 0.97.
  - Any variant at q ≥ 0.95 cannot reach 200 untouched trades. V0 at about 180 falls short too, unless out-of-sample exceedances run well above 10%.
  - The design never says so. The verdict is effectively capped at "Weak" before any result exists.
- **Why the limit is self-imposed:** `study.py` already works on per-contract returns. `observations()` only requires the same contract between consecutive bars, so stitching earlier contract months costs nothing in the model.
- **Proposed fix:**
  1. Segment time and fetch earlier data. Fetch earlier front months (ESU6/NQU6/ZNU6, …M6) with the same `fetch_data.py` loop. `ibkr_history.py:31` notes that IBKR keeps expired contracts for about 2 years; confirm with one request.
  2. Fetch a warm-up block before 2026-09-14 so train keeps all its sessions.
  3. Optional: anchored walk-forward folds (`services/research/backtesting/walk_forward.py` exists), so every trade is out-of-sample exactly once.
  4. Add a `run.py --dry-run` step like the one in `fom-netflow-veto`. Before any P&L is read, it prints the expected signal count per variant and window. The doc then states whether the 200-trade bar is reachable.
- **Secondary liabilities:**
  - About 4× more paced IBKR requests (39 → 150+), meaning hours of fetching under 429 back-off.
  - Roll-week rules are needed for thin contracts.
  - Regime mixing across quarters can blur the β estimates.
  - Walk-forward adds fold orchestration and makes the report harder to read.

#### IC-2 🟡 Major: missing depth data is treated as permanent, and the fixed cost is built into the strategy code

- **Lines:** 59, 118–123 (and `study.py` `trade_fees`)
- **False compromise:** R5/R6 and realistic fills are declared untestable because no depth history exists. Line 121–122 also claims the result "understates the reel's selectivity." That direction is unproven: a depth filter can remove winners as easily as losers.
- **Proposed fix:**
  1. Preliminary Action: start persisting ES/NQ depth snapshots now. `vertex-history` already holds 60 minutes in memory. This builds the history that R5/R6 need.
  2. Extraction: emit trades in the shape `backtesting/futures_fills.py` already accepts (paired intents through the `FillModel` port). That bridge already fails closed with `status="data_gap"` when no L2 feed exists. Then the fixed-cost model is just one setting, and the same trades get re-priced automatically once depth data exists.
  3. Reword lines 121–122 neutrally: "the effect of the depth filter on the result is unknown."
- **Secondary liabilities:**
  - Recorder uptime and storage to run.
  - IBKR limits on concurrent market-depth subscriptions.
  - Weeks of recording before about 200 depth-filtered trades exist.
  - Adapter code and tests for the bridge.

##### IC-3 🟡 Major: every variant changes a statistical setting; none attacks cost

- **Lines:** 16, 50, 75–77, 88–99
- **False compromise:**
  - The goal is "find out how to make a profit."
  - All 8 variants only change the window, quantile, hold or skip times.
  - The threshold adapts to volatility in bp, but the cost is a fixed $43.50.
  - In calm sessions P90 can fall to about 4 bp, roughly $200 on one NQ. Only near-full reversion then clears the fees, so the threshold and the cost work against each other.
- **Proposed fix (use 1–2 of the 8 variant slots):**
  1. Dynamics: a cost-aware entry gate. Enter only if |gap| × NQ notional × reversion fraction > round-trip cost. Fit the reversion fraction on train only.
  2. Inversion on the exit: flatten when the residual crosses zero, with `hold` as a time stop.
- **Secondary liabilities:**
  - Each adds a fitted parameter and uses up variant budget, which raises overfit risk.
  - Fewer trades makes IC-1 worse.
  - A residual-based exit depends on the price path and needs a per-bar residual update after entry.

##### IC-4 🟡 Major: "run once" is a written rule, not enforced in code

- **Lines:** 114–116, 139–140
- **False compromise:**
  - Round 2 re-runs the same 2026-12-07..11 holdout, so it is no longer untouched. Reporting both rounds is honest, but round 2's "Edge shown" verdict would come from data already seen.
  - The t ≥ 3 bar stays fixed whether 8 or 16 variants were tried.
  - `run.py` (§7) has no run guard. `fom-netflow-veto/run.py:146` refuses to run if `results.json` already exists, and its README says it also refuses a changed design or uncommitted files.
- **Proposed fix:**
  1. Self-Service: copy the fom-netflow-veto guard. Refuse a changed design, a dirty tree or an existing results file. Keep a per-round ledger keyed by design hash and data hash.
  2. Segment time: round 2 gets a fresh forward holdout (2026-12-14..18 or later) instead of reusing the round-1 week.
  3. Scale the t threshold with total variants tried (Bonferroni-style or deflated Sharpe).
- **Secondary liabilities:**
  - Round 2's verdict waits at least a week.
  - A ledger stored outside the repository can be deleted; it guards against mistakes, not against a determined operator.
  - A stricter t threshold lowers power, which makes IC-1 worse.

##### IC-5 🟢 Nit: the rounded hedge and the unhedged ZN leg add noise to the per-trade P&L

- **Lines:** 30–31, 73, 78
- **False compromise:** Rounding 1.89 → 2 ES leaves about 5–10% ES beta mismatch per trade, and ZN is in the model but not traded. Per-trade P&L mixes the residual capture with directional noise, which lowers the t-statistic in the verdict.
- **Proposed fix:** Segmentation in the report, not in execution. Split each trade's P&L into a gap-capture part and a hedge-mismatch part. Do not switch to MNQ/MES micros to get finer hedge steps: commission per notional is higher.
- **Secondary liabilities:** Extra report columns, and the split depends on the β estimate.

##### IC-6 🟢 Nit: "Research only even with an edge" ends the study's value at a verdict

- **Lines:** 127–131
- **Invariant check:** The owner's defined-risk rule is a hard limit. It is correctly not treated as a trade-off.
- **Proposed fix (Blessing in Disguise, separate later card):** If an edge shows, record that the gap could serve as a timing or veto input for existing defined-risk option entries, the same pattern as `fom-netflow-veto`.
- **Secondary liabilities:**
  - Risk of scope creep.
  - A 5-minute signal against option holding periods of days may not carry over.

---

**Next action:** add one line under §4 stating the expected untouched trade count per variant, and either lower the 200-trade bar or extend the data window (IC-1). That is about 10 minutes of document editing. If you choose to fetch earlier contracts, add about 1 hour of paced requests.
