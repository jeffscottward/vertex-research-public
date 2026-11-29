# Intermediate Zoom Out Review Report

**Target:** `docs/specs/strategies/calendar-spread-entry-checklist.md` (revised snapshot of 2026-11-29, 311 lines, after the fixes for stages 5, 6, 7 and 9; line numbers below refer to that snapshot)

Stage 8 of the Goldfish review. It ran after the fixes, as the one re-audit that the review allows. The reviewer started with no conversation history and read only its persona, the snapshot, the Stage 5 report and the reading list. The text below is the reviewer's full report; only Markdown spacing and heading levels were changed for the linter.

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-zoom-out` | completed |

## Report of `egm-zoom-out`

### Zoom Out review (Stage 8, REVIEW): `calendar-spread-entry-checklist.md`, lines 1-311

**Verdict: no 🔴 Blocker, 3 🟡 Major, 7 🟢 Nit.** The revision passes the context prerequisite and proposes no new code. The Stage 5 Majors are mostly closed, but three of the mitigations introduced new defects. Two of them are gates that cannot work as written; the third is a research mode that carries steps 7 and 8 into every run.

#### Findings

##### 🟡 Major 1: Gate 3.5 cannot be evaluated in order, and its cost test favors far strikes (lines 163, 166, 206, 120, 283)

- **Discrepancy (ordering):** Row 3.5 gates on "8% of the maximum profit of row 6.1". Row 6.1 is produced three steps later by the `play` run of step 6 (line 226).
  - Line 163 says "use the steps in order. The first failed gate stops the entry".
  - Line 166 says "a missing input fails the gates that need it".
  - Read literally, entry mode fails every candidate at step 3.
- **Discrepancy (denominator):** The 8% limit comes from the pick-list rule for verticals, where the maximum gain is contractual. For a calendar it is a model peak at one price and one far-leg IV. From the file's own numbers:
  - Row 1 (at the money): the budget is USD 80 against leg mids of 18.75 + 27.46, so the two quoted spreads must average about 1.7% of mid.
  - Row 3 (30% above the price): the budget is USD 148 against 2.99 + 8.84, about 12% of mid, so the 10% width test binds instead.
  - The gate is therefore loosest for far strikes with a high model peak. Lines 120 and 283 reject the 300% target for exactly that selection effect.
- **Rationale:** The Stage 5 fix (reuse the pick-list limits) was right in spirit. The 8% rule does not transfer to a structure whose maximum gain is a model value.
- **Recommendation:**
  - Keep the two quote limits (width at most 10% of mid, open interest at least 500) as the step 3 gate.
  - Move the round-trip cost to step 6 as a Record, stated against the debit and against the maximum profit.
  - Do not add a new threshold.

##### 🟡 Major 2: Gate 4.3 can never fail (lines 214, 194, 221, 157, 270, 293, 310)

- **Discrepancy:** Row 4.3 passes when "a dated event of row 5.1 before the near expiry" is named. Row 5.1 lists every Fed decision date before the near expiry. Row 2.2 forces the near expiry to be at least 100 days away. The Fed decides eight times a year, so every candidate has at least one such date. The gate is satisfied for any inversion on any underlying.
- **Rationale:**
  - It is counted as an entry filter (line 270), as the mitigation for near-leg IV stress (line 293), and as a member of the pre-registered test set (line 310). A filter that never filters adds nothing to that test.
  - Line 157 already says its knowledge-base evidence is about short horizons, "not about legs of 100 days or more".
  - Row 4.3 also depends on rows 4.4 and 5.1, which come after it. That is the same ordering defect as Major 1.
  - Consequence to state plainly: an inverted term structure passes 4.2, so the checklist has no working gate on it.
- **Recommendation:** Make 4.3 a Record ("near IV above far IV: yes or no, and the named cause or none"). Remove it from lines 270, 293 and 310.

##### 🟡 Major 3: Research mode runs the post-entry and account rows on every candidate (lines 164-167, 180, 243-247, 255-261, 302)

- **Discrepancy:** Stage 5 Major 1 asked to cut rows that only matter after entry. The revision added rows instead (7.4, 8.5, 8.7), and the file grew from 222 to 311 lines. Line 164 makes every run "evaluate every row", and line 302 concedes the procedure rows "can go out of date while step 1 fails".
- **Rationale:**
  - Steps 7 and 8 do not serve Goal 4 (line 26), which asks where a candidate "meets or breaks tested evidence and owner rules".
  - Rows 7.1 to 7.4 need a number of spreads, which is not in the Inputs table. A research candidate has none.
  - Rows 7.2 and 7.3 need the live account snapshot (line 180). Line 167 writes the result into "the report of the job that asked for it". That copies NLV and open positions into research reports for a trade that cannot be placed.
  - Step 8 "passes when the written plan states the rule" (line 161). In research mode that means writing exit dates for a position that will not exist.
  - Row 8.5 relies on the ex-dividend list of row 5.2 at entry. Issuers announce those dates only weeks ahead, so the list is incomplete for a near leg of 100 days or more. This is the kind of detail that goes out of date.
- **Recommendation:**
  - In research mode, evaluate steps 2 to 6 only.
  - Reduce step 7 to per-spread records (debit and assignment notional per spread).
  - Mark step 8 "not evaluated until step 1 passes".
  - Keep the step 7 and 8 text as the standing conflict map. Do not delete it.

##### 🟢 Nit 1: C4 states the wrong binding rule (line 135)

"The 2% maximum-loss rule of C2 binds first" is inverted. Row 7.3(b) is the debit plus open short-dated premium against 2% of NLV. It is at least as strict as row 7.2 and stricter whenever premium is open. Write "the short-dated cap binds; with nothing open it equals C2". C4 is still not a conflict (Stage 5 Nit 3); fold it into C3.

##### 🟢 Nit 2: Row 1.1 cannot match step 8 (lines 186, 258-260, 265, 272)

Row 1.1 requires a PASS with the same exit rule. Step 8 prescribes a composite exit (8.1, 8.2, the choice in 8.4, 8.5, 8.6), and line 272 says 8.6 cannot be backtested. No test can run "the same exit rule". Drop the enumerated sameness list from 1.1 and write "what counts as the same configuration is fixed with that test's pass rule".

##### 🟢 Nit 3: Missing-item 3 is over-specified and internally mixed (line 310)

- It names a model-priced vehicle (the forms study book) for a test that comes after real chains exist.
- Its row list includes 3.5, which needs real bid, ask and open interest, and 4.3 (see Major 2).
- The sample figure "70 to 96 cycles per underlying since 2011" is from the modeled backtest with rule-5 cycles on four underlyings. The forms book is SPY only, with 69 to 71 spreads since 2008.
- The same four-step chain also sits in `kb-decision-record.md`, where step 4 is worded more narrowly.

Shorten to "one pre-registered set test of the mechanical rows on the same data as the real-chain test". Keep the chain in one file.

##### 🟢 Nit 4: The risk table credits rows that do not mitigate (lines 290-293, 258)

- Line 290 labels its rows "(records)", but 3.3 is a gate, and it creates the far strike.
- Line 291 names 8.4. That row lets each run choose "no profit rule", and rule 5 does not fire on a gap through the strike.
- Line 292 lists two records and row 4.2, which says nothing about IV level.
- Line 293 rests on 4.3 and a record.

For these three price and IV risks the only real limits are size (7.2) and the loss exit (8.1). Rename the column "rows that show it" or list 7.2 and 8.1. Fix one default in 8.4 instead of a per-run choice.

##### 🟢 Nit 5: Line 165 is a redundant new rule

"One candidate per underlying per day" has basis A. Rows 2.1, 3.2 and 3.3 already derive the contracts from the written thesis, so there is no second strike or expiry to try. Delete it, or reduce it to "the thesis is not rewritten after a failed gate".

##### 🟢 Nit 6: Support labels still overstate (lines 205, 213)

- Row 3.4 calls a delta band of 0.25 to 0.35 "tested". Only 0.30 was run.
- Row 4.2 carries basis B. In the modeled backtest rule 4 never skipped a day for the 100 / 200-day configs (`long-calendar-spread.md`, "Deviations"). Add that sentence.

##### 🟢 Nit 7: Duplication and small provenance slips (lines 34-36, 80-87, 138, 142-157)

- "The backtest in short" restates the strategy file. Three lines and the link would do.
- The consult section still restates the decision record (Stage 5 Nit 3).
- The Source section still has the tab inventory and word count (Stage 5 Nit 4), which `source/video-metadata.txt` now holds.
- Line 157 says rows 4.4 and 5.1 cite `skydweller`. Row 4.4 cites `breadth-gamma-iv:regime:5`, a base that was asked.
- The C7 quote has no caption time. It is at [18:30].

#### Stage 5 mitigations: status

| Stage 5 finding | Status |
| --- | --- |
| Major 1 (no consumer, inert procedure) | Consumer and request added (lines 19-28). The cuts were not made; see Major 3. |
| Major 2 (forked rules) | Closed by "Differences from the tested rules" and the single set test. Residue: Nit 2. |
| Major 3 (gates against the evidence) | Closed. Step 6 is all records, the tension is stated (line 226), and row 3.4 names the underlying. |
| Major 4 (flat missing list) | Closed as a dependency chain, with the forms study cited. Residue: Nit 3. |
| Major 5 (restated rules, diverging thresholds) | Row 7.3 now matches `comboPremiumReasons` and `openPremium`. Row 3.5 reuses the pick-list limits but breaks; see Major 1. |
| Major 6 (unlock framed as one change) | Closed (rows 1.2 and 8.2, line 311). |
| Nits 1, 2, 5, 6 | Closed. |
| Nits 3, 4 | Open; see Nit 7 and Nit 1. |

#### Checked and found sound

- **Context prerequisite:** the objective, requester, consumer and non-goals are determinable from lines 17-30.
- **New code:** none proposed. "Check the rows in code" is correctly deferred (line 280).
- **`play` command:** the flags (`--rate`, `--dividend`, `--far-iv`, `--debit`) and every printed value used by rows 6.1 to 6.5 exist in `scripts/research/calendar-spread.ts`. `blackScholes` exists in `options-chain-greeks.ts`.
- **Model table arithmetic:**
  - The day counts for all four rows match the stated dates.
  - The percentages of debit (115, 173, 317, 268) are correct.
  - The claim ratios (46%, 196%, 10.5%, 7%, "about half") follow from the table.
  - I recomputed these by hand: the row 1 price (18.75), delta (0.58), vega (21.3) and far-IV-lower result (673); the row 3 unchanged-price P&L (-286).
- **Code citations:**
  - C1: the "no ratio or mixed-expiry shapes" refusal is in `final-order-gate.ts`.
  - C3: `openPremium` counts each held leg at `Math.max(0, premium)`, so the long leg counts gross.
  - Row 7.3 matches the two-cap logic and the caps-from-snapshot rule in `vertex-orders.md`.
- **Exit rule:** rows 8.1 and 8.2 and line 251 match section F4 of `paper-deploy-path.md`, including the case where both legs are out of the money.
- **Owner rules:** dates and values match the pick-list table. "No legging out" and "limit orders only" match `vertex-orders.md`.
- **Backtest summary:** lines 84-87 match the strategy file, apart from omitting "including SPY or QQQ" from the pass rule.
- **Knowledge base:** the consult table and record IDs match the decision record.
- **Charts:** both SVGs agree with the text (eight steps; rows 1 and 3; -286; 871 and 585; 24%).
- **Research record:** line 167 creates no new store and is correctly separated from `plays.md`.

#### Limits of this review

- The model was not rerun; execution tools were excluded by the contract. The row 2 and row 4 values and the "673, 680, 1,422, 5,519" line were checked for internal consistency only.
- The transcript was spot-checked at [18:30], [36:00], [42:00] and [48:00]. Quote accuracy elsewhere was not audited.
- The project `README.md` and `context.md` and the qc-ports files were not in the reading list. Project alignment was judged against the pick-list and paper-deploy documents.
