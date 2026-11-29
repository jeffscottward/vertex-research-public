# Zoom Out Review Report

**Target:** `docs/specs/strategies/calendar-spread-entry-checklist.md` (draft snapshot of 2026-11-29, 222 lines; line numbers below refer to that draft, not to the merged file)

Stage 5 of the Goldfish review (consolidated flow). Each reviewer started with no conversation history and read only its persona, the snapshot and the reading list. The text below is each reviewer's full report; only Markdown spacing and heading levels were changed for the linter.

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-zoom-out` | completed |
| `egm-inventive-catalyst` | completed |

## Report of `egm-zoom-out`

### Zoom Out review: `calendar-spread-entry-checklist.md` (lines 1-222)

**Verdict: no Blockers, 6 Majors, 6 Nits.** The document passes the context prerequisite, proposes no new code, and reuses the existing model CLI. Its problems are scope and structure: it builds an operational procedure for a strategy that is FAIL and cannot be placed, forks the strategy rules into a second file, and plans more follow-up work than the evidence justifies.

#### Findings

##### 🟡 Major 1: An operating procedure for a trade that cannot happen, with no stated consumer (lines 7-9, 105-182)

- **Discrepancy:** The file says what it is (line 7) and what it extends (line 9). It never says who asked for it, who runs the checklist (owner, agent, or a future engine), or what decision it feeds. Gate 1 (lines 113-114) fails today on two independent conditions, and line 113 says "every row below is a research exercise". Sections 2 to 8 still specify about 30 rows of live procedure, including tranche re-gating (7.4), a dividend-assignment close (5.3) and a review cadence (8.6).
- **Rationale:** This is speculative scope. The durable value today is the claim audit (lines 76-89), the conflict map (91-103) and the model checks (57-74). The procedure rows will go stale before either unlock happens.
- **Recommendation:**
  - Add two sentences after line 9 giving the request (card or owner ask), the consumer and the decision served.
  - Label sections 2 to 8 as "draft, inactive until gate 1 passes".
  - Cut rows that only matter after entry (5.3's close action, 7.4, 8.6) down to one-line notes.

##### 🟡 Major 2: The checklist forks the strategy rules, so gate 1.1 can never validate it (lines 9, 113, 121, 130, 180, 201)

- **Discrepancy:** Line 9 says `long-calendar-spread.md` "holds the rules". The checklist then changes them:
  - Row 3.3 (line 130) allows a strike at or below the target; rule 3 puts the strike at the expected price.
  - Row 8.4 (line 180) adds a "price crosses the strike" exit to rule 5.
  - Row 2.2 (line 121) adds a 100-day floor that rule 2 does not have.
  - Rows 3.5, 5.2 and 6.2-6.4 add entry filters.
- **Rationale:** No tested variant used this combination. The modeled backtest used rule 5 only, and the options forms study used the owner exit rule only. Gate 1.1 keys on a PASS of the strategy file's rules, which are a different rule set. Line 201 patches this with seven separate gate tests, which is a larger and statistically weaker program than one test.
- **Recommendation:** Keep one source of truth.
  - Either limit the checklist to pre-entry filters and point exits at rules 5 and 7 unchanged, demoting the strike-cross exit to a Record.
  - Or add a short "differences from the tested rules" table and replace line 201 with one pre-registered test of the mechanical gates as a set against config C.
  - State which gates are judgment-only (2.1, 2.3, 4.3) and can never be backtested.

##### 🟡 Major 3: The numeric gates point away from the only evidence Vertex has (lines 63-65, 131, 158-159)

- **Discrepancy:** The only passing modeled result is config C: 0.30 delta, 100/200 days, SPY and QQQ. The checklist only records delta (3.4, line 131) and has no underlying row. It does gate "theta above 0" (6.2) and "unchanged-price P&L at least 0" (6.3). In the file's own model row (line 64), config C clears 6.3 by USD 8 on a USD 551 debit, before costs.
- **Rationale:** Rows 6.2 and 6.3 admit everything from the 0.30-delta strike inward to at the money. At-the-money configs A and B failed the pre-set rule on all four underlyings. The gates were derived from checking the creator's verbal claims 2 and 3, not from the backtest. The file does not mention this tension.
- **Recommendation:** Do not add a new gate. State the tension in one sentence under section 6, make 6.3 a Record until tested, and add the underlying to the 3.4 record.

##### 🟡 Major 4: The "still missing" list is flat and inflated, and ignores existing evidence and tooling (lines 59, 131, 139, 198-203)

- **Discrepancy:**
  - Items 1 to 4 (lines 200-203) read as parallel tasks. Item 2 is pointless unless item 1 passes, and item 3 is pointless unless both do.
  - Item 4 lists the creator's paid course as "missing before any real use". Line 17 calls that source untrusted and sales-driven.
  - The file never mentions the options forms study in `long-calendar-spread.md`. That study already ran configs A, B and C on SPY with a real VIX/VIX3M/VIX6M term structure, rule 4 at entry and the owner exit rule, on the existing qc-ports two-expiry book and NautilusTrader.
  - Line 201 says rule 4 was "tested on SPY config A only", which omits that run.
- **Rationale:** The list creates backlog and suggests new test work where a vehicle already exists.
- **Recommendation:**
  - Rewrite the list as a dependency chain: vendor decision, then real-chain test, then (only on PASS) one checklist-set test on the existing qc-ports calendar book, then the owner order-path decision.
  - Delete item 4 or reword it as "out of scope, not required".
  - Cite the options forms result next to line 131.

##### 🟡 Major 5: Manual restatement of code-enforced rules, and thresholds that diverge from existing designs (lines 96-101, 132, 168-170, 177-179)

- **Discrepancy:** `pick-list-portfolio-construction.md` states the principle that later paths reuse the existing checks and never add a parallel gate. Sections 7 and 8 restate owner rules that are already in rule 7 of the strategy file, the pick-list owner-rules table and `vertex-orders-rules.ts`. The file states them three times: in C2-C6, in the gates and in the failure table.
  - Row 7.3 (line 170) already drifts from the code. `comboPremiumReasons` checks the debit plus all open premium against the LEAPS cap, and separately the debit plus short-dated open premium against the short cap. The row compresses this to one 2% test on all open premium.
  - Row 3.5 (line 132) sets a half-spread limit of 2% of mid per leg. The pick-list design already proposes a bid-ask spread of at most 10% of mid, open interest of at least 500 per leg, and round-trip cost of at most 8% of maximum gain. Row 3.5 does not reference it and has no open-interest check.
- **Rationale:** Duplicated rules drift, and two liquidity defaults in two designs will need reconciling later.
- **Recommendation:**
  - Replace 7.2, 7.3, 8.1 and 8.2 with pointers to the owner-rules table, plus the calendar-specific deltas only: "expiry" means the near expiry, all tranches count as one position, and the long leg is never kept alone.
  - In 3.5, cite the pick-list liquidity proposal and state why this row is tighter.

##### 🟡 Major 6: The unlock is framed as a single change in the final order gate (lines 95, 114, 202)

- **Discrepancy:** C1, gate 1.2 and missing item 3 all name only `final-order-gate.ts` and "mixed-expiry". The baseline shows more layers:
  - `classifyVertical` also rejects equal strikes, and the maximum-loss derivation is specific to verticals.
  - `evaluateOpeningCombo` and `comboPremiumReasons` are written for verticals, which line 98 itself admits.
  - The bridge runs engine policy `options_only_defined_risk_v3` on every opening combo (`vertex-orders.md`).
  - The owner exit rule in `paper-deploy-path.md` lets a spread with both legs out of the money expire with no order. For a calendar that leaves the far leg open alone, which rows 8.2 and 8.3 (lines 178-179) forbid.
- **Rationale:** Gate 1.2 as written could pass while the order path and the exit rule still cannot honour the checklist. The owner decision is also presented as smaller than it is.
- **Recommendation:** Do not enumerate the layers. Reword 1.2 and line 202 to "the owner approved calendars as an allowed structure and the whole order and exit path supports two expiries", with one sentence noting that the current exit rule assumes one expiry.

##### 🟢 Nit 1: Row 6.4 cannot be read from the cited command (lines 67-72, 153, 160)

The `play` command prints peak, break-evens and unchanged-spot P&L. It prints no P&L at a target price. Do not add a flag. Reword 6.4 as "the target price lies inside the break-evens of a rerun with `--far-iv` 5 points lower", which is equivalent. Claim 5 (line 84) also quotes a vega that the tool defines as a move on both legs, while the stress it describes moves the far leg only. Say so.

##### 🟢 Nit 2: The Gate/Record taxonomy is not held (lines 107, 129, 141, 149, 177-181)

- Row 4.4 is a Record that prescribes an action.
- Row 5.3 is a Gate made of a list plus a post-entry action.
- Row 3.2 gates on "about twice".
- Section 8 gates pass only by being written.
One sentence at line 107 saying "plan rows pass when written" would fix this, along with making 4.4 either a gate or a plain record.

##### 🟢 Nit 3: Redundant sections (lines 49-55, 98, 184-196, 205-222)

- Failure modes appear twice, and the closing table only cross-references rows.
- The knowledge-base section restates the linked decision record nearly in full.
- C4 is not a conflict; its own result is "the 2% rule binds".
Cut the second failure table or the first list, shrink the consult section to the decisions line plus the link, and fold C4 into C2 or C3.

##### 🟢 Nit 4: Provenance weeds in Source (lines 13-15)

The tab inventory, tool name and caption word count belong in the source record, not the spec. Code symbol names in a strategy document (lines 74, 98) are acceptable as pointers but should stay minimal.

##### 🟢 Nit 5: Basis labels overstate support (lines 28, 121, 201)

- Row 2.2's 100-day floor is labelled M. The model only shows that 30/60 failed, and config B at 100/200 also failed. The threshold is a default (A).
- Line 201's list of basis-A gates omits 1.1, 2.3 and 8.5, while line 28 says every A row is untested.
Say "numeric A thresholds" or complete the list.

##### 🟢 Nit 6: No comparison with a structure that is already allowed (lines 120, 128)

A bullish thesis with a target price and date is what the pick-list call debit spread (90 to 180 days) expresses, and that structure already passes every order gate. The strategy pass rule compares the calendar only with a naked call. One Record row would keep this visible: "why a calendar instead of the allowed debit vertical for this thesis".

#### Checked and found sound

- **Context prerequisite (§0):** the objective is determinable from lines 1-9.
- **New code and premature optimization:** none proposed; the model checks reuse `calendar-spread.ts play` and `blackScholes`.
- **Code and rule citations verified against the baseline:**
  - mixed-expiry refusal in `final-order-gate.ts`;
  - the short-dated bucket test in `comboPremiumReasons`;
  - the owner-rule dates and values in the pick-list table;
  - 15:45 and 12:45 ET in `paper-deploy-path.md`;
  - "no legging out" in `vertex-orders.md`;
  - rule numbers and config results in `long-calendar-spread.md`.
- **Charts:** both match the text. The flow chart shows eight gates, and the payoff chart shows rows 1 and 3 of the model table.
- **Knowledge-base section:** consistent with the decision record.
- **Transcript:** spot-checked only for the presence of the key quoted phrases; quote accuracy was not audited.

#### Limits of this review

- The project `README.md` and `context.md` were not in the reading list. Project alignment was judged against the principles stated in the pick-list and paper-deploy documents.
- Code search was limited to the baseline snapshot. The qc-ports files named by `long-calendar-spread.md` are not in it, so that reuse claim rests on the strategy file's text.

## Report of `egm-inventive-catalyst`

### Inventive Catalyst review (Stage 5, REVIEW): `calendar-spread-entry-checklist.md`, lines 1-222

The document's foundation is balanced, but seven accepted compromises are worth challenging: 4 🟡 Major and 3 🟢 Nit, no 🔴 Blocker. All are advisory, because gate 1 blocks every entry today.

I did not challenge the fixed bounds, which are limits and not contradictions:

- the owner rules in lines 95-103;
- the final order gate's refusal of mixed-expiry shapes;
- the missing historical option chains (vendor is an owner decision);
- the cloud-inference block on the `spreadstrader` knowledge base.

#### Findings

##### 1. 🟡 Major: the strike gates select the region the Vertex backtest rejected (lines 64, 81-83, 131, 158-159, 188)

**False compromise.** Row 3.4 keeps near-leg delta as a Record only. Gates 6.2 (theta above 0) and 6.3 (P&L at an unchanged price at least 0) turn creator claims 2 and 3 into hard gates.

**Rationale.**

- In the model table an at-the-money strike passes both gates with a wide margin (+1.42 theta, +1,004).
- At the money is where configs A and B failed on all four underlyings in `long-calendar-spread.md`.
- The only configuration with modeled support (config C, 0.30 delta) passes 6.3 by USD 8 on a USD 551 debit, in a flat-IV, zero-cost model. A real debit near the ask, or lower IV on out-of-the-money calls, would likely turn that into a fail.
- Line 83 rejects the 300% target because it "selects strikes where claims 2 and 3 fail". The same selection logic applies here in the other direction and is not examined.
- Underneath is a physical contradiction: the strike must be far from the price (bullish thesis, row 3.3, tested edge) and near the price (gates 6.2 and 6.3).

**Proposed resolution: Segmentation.**

- Declare the regime in gate 2: neutral time-decay calendar or directional calendar.
- Give each regime a consistent gate set. For the directional regime, bound the loss at an unchanged price as a fraction of the debit instead of requiring at least 0.
- Add a "tested envelope" row covering delta band and tenor pair. It should mark at-the-money as "failed in the modeled test" and anything outside 100/200 days at 0.30 delta as "no Vertex test". This includes the 182/364 rows in the document's own table.

**Secondary liabilities.**

- Two rule sets to maintain and test, which doubles the number of trials.
- More basis-A thresholds.
- Gating toward config C anchors the checklist to the result the baseline calls "the weakest part of the model".

##### 2. 🟡 Major: tranche entry conflicts with per-tranche re-gating and with the premium-cap analogy (lines 97-98, 121, 129, 168-171)

**False compromise.** C3 and rows 7.1-7.4 accept staged entry ("plan the whole size first", "each later tranche passes gates 2 to 8 again on its own day"). The consequences of that rule are not examined.

**Rationale.**

- A tranche "a few weeks to a few months" later (line 44) is re-tested against row 2.2 (target date at least 100 days away) and row 3.2.
- A near leg at the tested 100 days therefore fails 2.2 on every later tranche. The alternative is a different expiry pair, which is a separate structure with different 8.1 and 8.2 dates.
- Row 7.3 counts "option premium already open in the name". The code named in C4 (`openPremium` in `vertex-orders-rules.ts`) counts each held leg's cost basis gross: `Math.max(0, p.premium)`, with no netting of the short leg.
- In the at-the-money example the long leg costs 27.46 against a net debit of 8.71, a factor of 3.15.
- A first tranche of 0.5% of NLV net debit then registers as about 1.58% open premium. A second 0.5% tranche gives 2.08%, which breaches the 2% short-dated cap.
- Under the C4 analogy the tranche plan permitted by 7.1 and 7.2 is not executable under 7.3. The document does not say whether "premium already open" is net or gross.

**Proposed resolution: Segmentation plus Preliminary Action.**

- Split the rows into plan-level gates, evaluated once before tranche 1 with expiries and tranche dates fixed: 2.1-2.3, 3.1-3.3, 7.1-7.3, 8.x.
- Keep tranche-day gates on that day's quotes: 3.5, 4.x, 5.x, 6.x.
- State in 7.3 whether a calendar's open premium is its net debit or its gross long leg. Add this to the owner decision in line 202.

**Secondary liabilities.**

- A plan fixed up front can be stale by the later tranche; the thesis-wrong condition (row 2.3) must still be re-checked.
- Net-debit accounting for calendars would differ from the gross code path used for other positions. That is a second accounting rule to maintain.

##### 3. 🟡 Major: the hard stop at gate 1 discards the evidence that "What is still missing" needs (lines 107, 113-114, 200-201)

**False compromise.** Safety ("one failed gate stops the entry"; gate 1 fails today) is bought by leaving gates 2-8 as an unrecorded "research exercise".

**Rationale.**

- Item 2 in line 201 needs a test of seven basis-A gates. Item 1 in line 200 waits on a vendor decision.
- Rows 3.5, 4.1 and 6.1 already require real quotes and both leg IVs. Each checklist run therefore captures the real-quote data point that the modeled backtest lacks.
- The document defines no artifact for "write the value down". The values are lost, and stop-at-first-fail hides which later gates would also fail.

**Proposed resolution: Blessing in Disguise plus Segmentation.**

- Separate the standing preconditions (1.1, 1.2: system state, not per candidate) from the per-candidate evaluation (2-8).
- While gate 1 fails, run 2-8 to the end and record every row in a fixed research record, with all failures listed.
- Label the record as not a play and not a paper order.
- Fix each gate's pass rule before the first record, as line 201 already requires.

**Secondary liabilities.**

- The log could be misread as a trade plan.
- Samples accrue slowly: holds are 100 days or more, so 30 cycles is far off.
- It adds a multiple-testing burden and upkeep of the record format.
- Candidates are hand-picked, so the sample is biased.

##### 4. 🟡 Major: claim 5 is rebutted, but the only IV-level defense is a fixed 5-point shock (lines 84, 141, 153, 160-161, 190)

**False compromise.** Vertex has no IV history, so the checklist has no IV-level gate. It relies on rows 6.4 and 6.5 with an absolute shock of 5 IV points; row 4.4 is a Record.

**Rationale.**

- The shock does not scale. At IV 30% it is 17% of the level.
- On the creator's universe it is about 4%: SOXL at 126-134% and leveraged ETFs at 60-150% in `long-calendar-spread.md`.
- Gate 6.4 is therefore weakest exactly where "enter at high IV" is most dangerous.
- `research:calendar-spread play` prints P&L only at the unchanged spot. Row 6.4 (P&L at the target price) is not directly computable with "the command above", and the method is not stated.

**Proposed resolution: Dynamics plus Preliminary Action.**

- Scale the shock to the level: either a fraction of far-leg IV, or a fall to the 60-day realized volatility that the backtest already uses as a proxy (B2).
- Compute one price-by-far-IV scenario grid per candidate.

**Secondary liabilities.**

- Realized volatility is not implied volatility.
- A relative threshold is one more untested basis-A number.
- A grid output is a change to the research script.
- A stricter gate may exclude all leveraged-ETF candidates.

##### 5. 🟢 Nit: per-leg half-spread gate against a one-combo execution (lines 128, 132, 192)

**False compromise.** Row 3.5 carries the backtest's per-leg slippage parameter over as a quote filter, although row 3.1 requires one combo order.

**Rationale.**

- By my arithmetic from line 74, the same 2% per leg costs about 21% of the debit round trip at the money: 0.02 × (18.75 + 27.46) per side on a debit of 8.71.
- At strike 260 it costs about 8%.
- The reel's own SOXL far leg (half-spread 7.7%) fails outright.
- The baseline notes that a combo order would cost less than the per-leg charge.

**Proposed resolution: Inversion.** Gate on estimated round-trip cost as a share of the net debit, and keep the per-leg figures as Records.

**Secondary liabilities.**

- Combo quotes are often not displayed.
- The new threshold has no direct mapping to the 2% and 3% sensitivity runs without recomputation.

##### 6. 🟢 Nit: date-proxy event gate overlaps the measured term structure (lines 140, 148)

**False compromise.** Row 5.2 blocks entry for 5 trading days before an event on a parallel "long vega" argument.

**Rationale.**

- Row 4.3 admits an event-driven inversion once its cause is written.
- The `define-your-risk-instagram` answer describes the structure as a bet for when short-dated IV is high.
- With legs of 100 days or more, every single-stock near leg contains earnings anyway. Row 5.2 only shifts entry by a week.
- My confidence here is moderate; this is domain reasoning, not a model run.

**Proposed resolution: Dynamics.** Make 5.2 a Record until its test exists, or condition it on the measured near/far IV gap of row 4.1. State how 4.3 and 5.2 interact.

**Secondary liabilities.**

- One fewer hard stop.
- More judgment at entry.

##### 7. 🟢 Nit: early assignment has prevention but no response (lines 86, 149, 193)

**False compromise.** Row 5.3 only prevents assignment near a dividend.

**Rationale.**

- If assignment happens, the position is short shares plus a long call.
- "Never exercise" removes the standard remedy.
- "Options only" and "no legging out" constrain the unwind.
- Claim 7's "maximum loss is the debit plus costs" then depends on an unwritten procedure.

**Proposed resolution: Beforehand Cushioning.** Add a row in section 8 with the pre-written unwind: buy back the shares and sell the long call on the next session, and name which order path allows it.

**Secondary liabilities.**

- A fallback path that is rarely used and must be kept in step with the order rules.
- It may need an owner statement on the share-closing exception.

#### Checked, no false compromise detected

- Status and scope (lines 7-9).
- Source handling and basis codes (lines 11-28).
- The model table against the `play` usage and the payoff chart (lines 57-74).
- Claims 1-4 and 6-10 (lines 80-89).
- C1, C2 and C5-C7 against `final-order-gate.ts`, `vertex-orders.md`, `paper-deploy-path.md` and the owner-rules table.
- Gates 2.1, 2.3, 3.1-3.3 and 4.1-4.2.
- Gates 8.1-8.3, 8.5 and 8.6.
- The knowledge-base consult against the decision record (lines 205-222).
- The flow chart's eight gates against section order.
