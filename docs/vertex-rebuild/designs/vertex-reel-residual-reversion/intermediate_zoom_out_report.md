# Stage 8: intermediate zoom out

## Intermediate zoom out (egm-zoom-out)

**Fix first:** add a sentence to §8 (lines 174–177) saying what happens if `--dry-run` shows fewer than 200 untouched signals. As written, the design's own estimate already shows that V0 does not reach 200. About 10 minutes of text, no code change.

**Stage 8 intermediate zoom-out, `design.md` (all 286 lines): 0 🔴, 2 🟡, 4 🟢.** Context passes. Most Stage 5–7 fixes hold up. Two mitigations have a gap: the trade-count reach and the pre-registration lock.

### 🟡 Major

#### M1: the "reach" mitigation contradicts its own numbers (lines 174–177, 277–282)

- **Problem:**
  - Line 175 estimates about 190 signals at q = 0.90 over about 1,870 untouched observations (187 by its own arithmetic). Line 175 then says V0, V1, V2, V6 and V7 "can reach 200". 190 is less than 200.
  - Trades come out lower than signals:
    - V1 and V2 hold 2–3 bars, so one position at a time drops clustered signals.
    - Signals are also skipped when β_ES ≤ 0, at the 15:55 bar, or when the bar path breaks.
    - V7 only allows 69 of 78 bars, so about 166 signals.
  - 200 can be reached only if the out-of-sample |gap| beats the in-sample P90 more than about 10.7% of the time. That is possible because volatility clusters, but the design never says so.
  - The ordering adds to this. The dry-run checks the design hash first (`run.py:169–171`, then `:190`), so the design is frozen before anyone sees the counts. ZO F3 asked for the counts *before* freezing. Phase 3 (line 281) has no step for what to do with them.
  - `choose` (line 171) can also pick V3, V4 or V5, which cannot reach "Edge shown" at all.
- **Fix:** keep the rule as it stands and add one fixed rule to §8. Example: "If the dry-run shows fewer than 200 untouched V0 signals, the design is amended once before any P&L run. Either the gate drops to the counted figure with t ≥ 3 kept, or the report states that 'Edge shown' is out of reach." Also fix line 175 to say "V0 is borderline (about 187); V1, V2 and V7 are below that."

##### M2: the "commit first" guard does not see new files, and every file in this study is new (lines 183–185, 272)

- **Problem:**
  - `dirty_paths()` runs `git status --porcelain --untracked-files=no` (`run.py:98`), so it only checks tracked files.
  - `study.py`, `run.py`, the test file and `design.md` are all untracked right now (`??`). Only `ci-suites.txt` is tracked and modified, so the guard trips on it by accident.
  - Once that file is committed, the run would pass while the study files are still uncommitted. It would record `commit = 3d07386d8`, a commit that contains neither the design nor `DESIGN_SHA256`.
  - This is the lock that answers ZO F1 and critic F9. It fails for exactly the files it is meant to protect.
- **Fix:** copy the pattern already in `research/backtests/trend-trio/run.py:44,94`: `git status --porcelain -- <watched paths>`, which also reports untracked files. Watch the design folder, `services/research/strategies/residual_reversion` and `research/backtests/residual-reversion`. In §8, change "a tracked file is not committed" to "a file of the study is not committed".

#### 🟢 Nit

##### N1: the random-direction control can never change the verdict (lines 77–78, 82–83)

- **Problem:** with at least 200 trades, t ≥ 3 on net needs a mean of at least 0.21 sd per trade. The flipped-sign control only needs about 0.12 sd to pass at 5%, and fees only make it easier. So whenever every other "Edge shown" check passes, the control check passes too. It adds 1,000 runs per window and gives no extra decision power.
- **Fix:** keep the share as a reported diagnostic (the knowledge base asked for it) and remove it from the verdict checks. If a control should carry weight, randomise the entry *bars* instead; that tests whether the P90 trigger itself adds value.

##### N2: round 2 is speculative, and the run guards block it (lines 179–185)

- **Problem:**
  - Adding V8 changes the text above `## 12. Results`, so the design hash changes.
  - `results.json` already exists, so the runner refuses.
  - The only way through is a new `--out` folder, which the design never mentions.
  - The design also leaves open whether `choose` reranks all 9 variants or V8 runs alone.
  - The output is capped at "Weak edge (exploratory)" either way.
- **Fix:** delete round 2 and move any follow-up to a new card that uses data after 2026-12-11. If it stays, add one line: "round 2: amend §8, new commit, output to `<out>/round-2/`, V8 alone on validation and holdout".

##### N3: §10's claim conflicts with the verdict rule (line 222 vs line 80)

- **Problem:** §10 says "the holdout week alone never decides the verdict". Line 80 makes holdout net ≤ 0 alone give "No edge". That is about 39 V0 signals deciding on their own.
- **Fix:** reword §10 to "a profitable holdout week alone never shows an edge; a losing one gives No edge".

##### N4: ZO F10 is only half done (lines 129 and 193)

- **Problem:** the contract-spec duplication is handled: the code keeps its own copy and a test checks it against `CME_FUTURES_SPECS`. The other half is missing. `l2_feed.py:4,484` says Vertex stores minute `FlowMinute` order-flow summaries, and §7 and §9 do not say why these cannot stand in for R5's depth imbalance.
- **Fix:** add one clause to the R5/R6 risk row, for example: "FlowMinute holds traded volume (aggressor delta), not resting depth, so it cannot measure Q." Do not build a proxy filter.

#### Stage 5–7 fixes that hold up

- **Pre-registration and reproducibility:** results heading, design hash, `--dry-run`, existing-`results.json` guard, `iterationLog` in `results.json` (ZO F1/F7, IC-4); M2 is the one gap.
- **R2–R4/R8 definitions now match `study.py`:** no constant, P90 of in-sample |residuals|, skip when β ≤ 0 or gap = 0, hedge rounded half up with at least 1 ES (ZO F2, S7/S10/S11).
- **Statistics live in the tested module:** `choose`, `random_control` and `verdict` are in `study.py` (ZO F6).
- **Common first train day:** fixes the V6 bias (ZO F8, critic F5).
- **ES/NQ roll to H7 from the 12-09 18:00 session:** checked, `INDEX_ROLL_T` decodes to 2026-12-09 23:00 UTC (ZO F9).
- **"Not tradable" stated in §1 Overview** (ZO F5).
- **Round-2 cap** (ZO F4, critic F8).
- **Alternatives table:** walk-forward and Databento are rejected for sensible reasons. Reuse of `pairs.ols` and `ibkr_history` is right.
- **Cost check:** the $43.50 base cost is correct.

**Next:** in §8 line 184, change "a tracked file is not committed" to "a file of the study is not committed" (M2, about 2 minutes). Then make the matching `dirty_paths()` change in `run.py` using the trend-trio watched-paths pattern (about 15 minutes with a test).
