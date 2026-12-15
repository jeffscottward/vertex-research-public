# Resolution of the goldfish findings (egm-resolve, auto accept)

Stage reports: [zoom out](zoom_out_report.md), [comprehension](comprehension_report.md), [critic](critic_report.md),
[implementation readiness](implementation_readiness_report.md), [intermediate zoom out](intermediate_zoom_out_report.md).
Resolution mode: "Auto accept" (standing owner rule 2026-11-13): every PROPOSE FIX is applied to `design.md`;
CONTEST and DECLINE stay as recorded here. No ESCALATE finding.

## Applied (PROPOSE FIX)

|Theme|Findings|Change|
|---|---|---|
|R4 threshold wording differs from code|Comprehension F1, F10; Style S1; Structural S7; Design F3; Zoom out F2; Readiness IR-1; Codebase F1|R2/R4 state: no constant, P90 of the absolute in-sample residuals of the same 663-observation fit, rank rule with interpolation; P90 term defined|
|Rules in code missing from the design|Style S1, S15; Design F10; Structural S10, S11; Readiness IR-2; Codebase F6, F13|Section 6 lists half-up rounding (code changed from Python banker's rounding), minimum 1 ES, β ≤ 0 and gap = 0 skips, same-contract path, ZN not traded; deviations list in section 3|
|Goals contradict section 4|Comprehension F2; Style S2, S3, S4|Goals rewritten: all 8 variants on train; V0 and chosen variant once on validation and holdout; verdict wording|
|Round 2 reuses seen data; variant count above KB limit|Comprehension F3, F20; Design F8; Zoom out F4; Catalyst IC-4; Codebase F10; Readiness IR-12|Round 2 at most 1 variant (9 total), capped at "Weak edge (exploratory)"|
|Unequal warm-up biases the choice|Comprehension F8; Structural S8; Design F5; Zoom out F8; Codebase F5; Readiness IR-10|One first train signal day for all variants (`first_full_day` on lookback 663); tie and no-eligible rules|
|"Edge shown" unreachable for strict quantiles|Design F6; Catalyst IC-1; Zoom out F3|Expected signal counts stated; limit accepted; `--dry-run` prints counts before the run|
|Random control has no threshold|Design F7; Readiness IR-5; Codebase F4|Control in the verdict: fewer than 5% of 1000 runs strictly higher; seed 20261215; fees and hedge kept|
|Pre-registration not enforced|Design F9; Zoom out F1; Catalyst IC-4; Readiness IR-7; Codebase F3|`run.py` guards: design hash, dirty tree, existing results, output inside repo; commit, design and data hashes recorded; `## 12. Results` heading|
|Holdout crosses the ES/NQ roll|Design F4; Zoom out F9; Codebase F8; Readiness IR-13|`fetch_data.py` switches ES/NQ to H7 from the 2026-12-09 18:00 session; ZN dates corrected to Friday 2026-11-20|
|Missing sections|Structural S1, S2, S3, S4, S5; Design F1, F2|Overview, The Problem, Alternatives considered, Technical plan (data flow), Risks; KB decisions moved above the implementation plan|
|Implementation plan too thin|Readiness IR-2, IR-3, IR-4, IR-6, IR-8, IR-9, IR-11; Codebase F2, F9, F12; Comprehension F16, F17, F18|Files table with change kind, `study.py` contract, test list, `run.py` steps, phases; variant choice, control and verdict moved into `study.py` with tests (Zoom out F6)|
|Undefined terms and sources|Comprehension F5, F6, F11, F12, F13, F14, F15, F19, F21; Style S5, S6, S7, S9, S10, S12, S13, S14; Structural S9, S12, S14; Design F13, F14|Terms added (β, notional, net P&L, t-statistic, iteration log, arming, kb-chat); KB question quoted, reels linked; $250 arithmetic shown; option claim rephrased as "not tested"; depth limit cites `DEPTH_HISTORY_MAX`; holidays stated|
|Missing infographic and report files|Comprehension F4; Structural S6, S13; Design F11|`before-after.svg` and all reports committed|
|Deployability buried|Zoom out F5|Overview states the verdict is not tradable without an owner exception|
|Missing README and repository guard|Readiness IR-8, IR-14; Codebase F2|README added; `run.py` refuses folders inside the repository|

## Contested (CONTEST)

- **Zoom out F10 (import ES/NQ specs from `backtesting.l2_feed`)**: importing the `backtesting` package pulls pydantic,
  which the plain-Python runner does not need. Kept local constants; a test checks they equal `CME_FUTURES_SPECS`.
- **Design F5 / Readiness IR-6 (rank by mean or t instead of total)**: with one common train period for every variant,
  total net P&L is the quantity the owner asked for; the 30-trade minimum blocks a variant that wins on a handful of
  trades. Kept total net P&L.
- **Catalyst IC-3 (cost-aware entry gate, residual-cross exit)**: P90 is about 4-5 bp, about $200-250 per NQ, already
  above the $43.50 cost at full reversion, so a gate without a fitted reversion fraction does not bind; a fitted
  fraction adds a parameter. Not in round 1; a candidate for the single round-2 slot.

## Declined (DECLINE)

- **Catalyst IC-2 (record depth now, emit trades through `futures_fills.py`)**: a depth recorder is a new service
  outside this card; recorded as a follow-up idea in the risks table.
- **Catalyst IC-5 (split P&L into gap capture and hedge mismatch)**: report detail with no effect on the verdict.
- **Catalyst IC-6 (use the gap as an option timing input)**: separate later card if an edge shows.
- **Catalyst IC-1 option 3 (walk-forward folds)**: listed under alternatives; a fixed split answers the question.

Counts: 15 themes applied (about 90 raw findings), 3 contested, 4 declined.

## Stage 8 (intermediate zoom out) resolution

|Finding|Class|Change|
|---|---|---|
|M1 reach numbers contradict "can reach 200"|PROPOSE FIX|Section 8 states V0 and V6 borderline, V1, V2, V7 below; the gate is not lowered after counts are seen; the report says when "Edge shown" is out of reach|
|M2 commit guard ignores untracked study files|PROPOSE FIX|`run.py` checks `git status --porcelain -- <study paths>` (trend-trio pattern), which includes untracked files|
|N1 control can never change the verdict|PROPOSE FIX|Control is a reported diagnostic row, not a verdict check|
|N2 round 2 blocked by the guards|PROPOSE FIX|Round 2 procedure: new commit, V8 alone, output to `<out>/round-2/`|
|N3 holdout wording conflicts with the verdict rule|PROPOSE FIX|Section 10 reworded|
|N4 `FlowMinute` not addressed|PROPOSE FIX|Risk row states it holds traded volume, not resting depth|
