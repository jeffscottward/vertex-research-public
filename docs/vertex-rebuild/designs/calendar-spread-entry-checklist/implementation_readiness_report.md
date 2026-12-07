# Implementation Readiness Report

**Target:** `docs/specs/strategies/calendar-spread-entry-checklist.md` (draft snapshot of 2026-11-29, 222 lines; line numbers below refer to that draft, not to the merged file)

Stage 9 of the Goldfish review (consolidated flow). Each reviewer started with no conversation history and read only its persona, the snapshot and the reading list. The text below is each reviewer's full report; only Markdown spacing and heading levels were changed for the linter.

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-implementation-readiness` | completed |
| `egm-codebase-details` | completed |
| `egm-style` | completed |

## Report of `egm-implementation-readiness`

### Stage 9 Implementation Readiness: `## The checklist` (lines 105-183)

**Verdict: not ready.** Two fresh executors would not reach the same pass/fail result from this text. There are 2 Blockers, 9 Majors and 4 Nits. Gate order, the stop rule, the thresholds that are stated as numbers and the basis citations are sound.

I did not read the payoff SVG or `video-metadata.txt`. I read the transcript only to confirm that the cited caption times exist. I did not check the video claims themselves.

#### 🔴 Blockers

**B1. Lines 153, 157-162 (rows 6.1 to 6.5): the cited command cannot compute gate 6.4, and its inputs are not mapped to real data.**

- The `play` command in `scripts/research/calendar-spread.ts` (`describePlay`) prints the model price, net spread Greeks, peak, break-evens and one P&L line at `--spot`. It has no target-price flag (`USAGE` lists none), so row 6.4 has no documented computation.
- The only route is to rerun with `--spot <target price>` and read the "If spot is unchanged" line, or to call `valueAtNearExpiry` directly. The executor would have to invent that.
- Line 153 says "with the real quotes and both IVs" but does not define the inputs:
  - `--debit`: mid, natural (far ask minus near bid) or planned limit; it is per share, while the tables show USD per spread.
  - `--rate`: the CLI defaults to 0.04, while the backtest used ^IRX.
  - `--dividend`: the CLI defaults to 0, and row 5.3 expects dividend payers.
  - `--spot`: last or mid.
  - Whether P&L in 6.3 and 6.4 is before or after costs. The 0.30-delta model case is +8 at an unchanged price, so costs flip gate 6.3.
- Recommendation: add an input table (flag, source, unit) and one literal command per row 6.2 to 6.5. For 6.4 and 6.5, write "`--far-iv` = row 4.1 far IV minus 0.05"; for 6.4, name the `--spot <target>` rerun and the output line to read, or add a `--target` flag as a separate change. State whether costs are included.

**B2. Lines 128-131 (rows 3.1 to 3.4): the structure is not determined; the executor chooses the right, the strike and the far expiry.**

- Right: row 3.1 says only "same right". The video is calls-only (line 34), the strategy file allows call or put, row 2.1 asks for a "direction", and rows 3.3, 5.3 and 8.4 are worded for a bullish call. A bearish thesis has no defined path, and row 3.3 would put the strike on the wrong side.
- Strike: row 3.3 passes any strike at or below the target, including strikes at or below the current price. Row 3.4 is a record only. No rule picks one strike from the listed grid.
- Retry: the text does not say whether a failed gate 6 allows another strike on the same day. Without a rule, "one failed gate stops the entry" (line 107) can be bypassed by trying strikes until one passes.
- Far expiry: row 3.2 is a gate whose test is "about twice the days". It has no tolerance and no tie-break among listed expiries; the forms study landed at 183 to 214 days for a 100-day near leg.
- Recommendation: fix the right (calls only, bullish thesis only, or add a put mirror). Give one strike rule. Give one far-expiry rule with an accepted days ratio range. State whether a second candidate may be tried after a fail, and in what order.

#### 🟡 Majors

**M1. Lines 107, 113-114: the control flow after gate 1 is undefined.** Line 107 says one failed gate stops the entry. Row 1.1 fails by design today and then says every later row is "a research exercise". The text does not say whether the run continues past 1.1, whether it stops at the next failed gate or evaluates all rows, or what the final result is called. Recommendation: define two modes. Entry mode stops at the first fail. Research mode evaluates every row, records each result, and always ends "no entry".

**M2. Lines 107, 120, 122, 140, 141, 173-182: "write it down" and "the plan" have no destination or template.** No file path, record format or field list is given, although rows 2.1, 2.3, 4.3, 4.4 and all of gate 8 pass only by being written. The strategy file says plays live only in the server's plays table and that its example is not a play record. Recommendation: name one repository-relative path pattern for a run record and give a template with one field per row: value, pass/fail/record, data source, timestamp.

**M3. Lines 132, 138, 141, 147-149, 169: data sources and snapshot times are not named.**

- Chain IV (4.1): `packages/api/src/options/options-chain-greeks.ts` has no IV solver, so "from the chain" means a vendor IV. The strategy file used Yahoo, and gate 4.2 at 1.10 is sensitive to the source.
- Near-leg delta (3.4): chain or model is not stated, and `play` prints only net spread delta.
- Bid/ask for the half-spread (3.5): no venue or time.
- VIX and VIX3M (4.4): no source, and no choice between last close and live.
- Earnings, Fed and ex-dividend calendars (5.1 to 5.3): no source.
- NLV (7.2): the order code uses the IBKR account read and refuses when it is missing; the checklist names nothing.
- Recommendation: add a source and "as of" rule for each input, and state what happens when an input is missing (fail the gate).

**M4. Line 168 (row 7.1), used by 169: "plus costs" is undefined.** The existing max-loss gate uses the debit only: `limitPrice * quantity * 100` in `final-order-gate.ts`, and `comboPremiumReasons` likewise. The checklist adds costs without saying which. The backtest's B7 costs are USD 0.65 per contract per leg per side plus slippage, and the strategy file notes that exit slippage pushed some cycles past the debit. Also undefined: the debit of later tranches, which is unknown at plan time. Recommendation: give the formula, for example contracts × (debit × 100 + stated commissions, entry and exit), and state that later tranches are budgeted at today's debit.

**M5. Line 170 (row 7.3): the cap arithmetic does not match the rule it cites.** `comboPremiumReasons` applies two tests to a spread with a leg under 365 days: debit plus open short-dated premium within the short cap, and debit plus all open premium in the name within the 6% cap. Row 7.3 states one test and does not say which open premium counts.

- Example: a name with 5.5% NLV of LEAPS premium plus a 1% calendar passes the row's literal 2% reading on short-dated premium, but the code refuses it (6.5% total).
- "Premium already open" in code is the cost basis of held options plus resting BUY option orders (`openPremium`), not market value.
- Days are whole calendar days to expiry at entry.
- Recommendation: restate 7.3 as the two tests, with those definitions.

**M6. Line 141 (row 4.4): a "Record" row contains an undefined decision.** "Above 1.00, reduce the size or wait, and write which one" leaves the choice and the amount to the executor. "Wait" is in effect a failed gate. The 1.10 "severe" level has no consequence. Recommendation: make it a gate with fixed outcomes per band, or keep it a pure record and delete the action.

**M7. Line 149 (row 5.3), with line 182: the assignment rule is mistyped and is lost from the exit plan.**

- The row is typed Gate but holds a record (list the dates) and a conditional exit. Nothing in it can fail at entry.
- The exit is not in section 8. Row 8.6 omits the day before each ex-date from the review dates.
- "Time value below the payment" has no price basis (bid, mid or mark) and no check time.
- Recommendation: split the row into a 5.3 record of dates and a new 8.x exit rule with a formula and time. Add those dates to 8.6.

**M8. Lines 177, 180-182 (rows 8.1, 8.4, 8.5, 8.6): the exit triggers lack an evaluation time, a price basis and a cadence.**

- 8.1: `paper-deploy-path.md` F4 already defines the loss check as one check at the exit time (15:45 ET, 12:45 ET early close), 3 sessions before the expiry session, with "a loss after the closing cost". The row says only "on that day".
- 8.4: "crosses the strike" does not say intraday touch or close. "Worth 1.5 x the debit" does not say mid, mark or net of costs.
- 8.4 and 8.5 are continuous conditions, but 8.6 requires a review only every two weeks.
- 3.3 allows a strike at or below the current price. There, 8.4 is already true at entry or has no defined direction.
- Recommendation: copy the F4 definitions into 8.1. State the basis and check frequency for 8.4 and 8.5. Either forbid a strike at or below the price in 3.3 or define 8.4 for that case.

**M9. Line 171 (row 7.4): the tranche rule cannot be evaluated and conflicts with nearby text.**

- At first entry there is nothing to test, and "a lower price is not a reason by itself" has no pass rule.
- It says "gates 2 to 8", while C3 and C6 (lines 97, 100) say "every gate".
- The tranche plan has no required fields: count, size per tranche, earliest add date.
- Re-running 2.2 on a later day fails once the fixed target date is under 100 days away. The text does not say whether that is intended.
- Re-running 7.1 ("all planned tranches") together with 7.3 ("premium already open") counts the open tranches twice.
- Recommendation: define the tranche plan record, state the re-check set exactly, and state how 2.2, 7.1 and 7.3 are computed for an add.

#### 🟢 Nits

**N1. Lines 105-183 as a whole, with line 201: there is no worked example or expected result.** The three model cases at lines 55-59 are never run through the gates, so an executor cannot check a run. Line 201 already admits that rows 3.5, 4.2, 5.2, 5.3, 6.4, 7.4 and 8.4 have no pass rule of their own. Recommendation: add one worked run per model case with the expected result of each gate. For example, the strike-260 case fails 6.2 (theta -0.26) and 6.3 (-286).

**N2. Lines 121, 148:** "100 days" should say calendar days, to match configs B and C. "The next 5 trading days" should say whether today counts. The rows should state that the earnings test does not apply to ETF underlyings.

**N3. Lines 113-114:** row 1.1 cites a "PASS on real option-chain data" for which no pass rule exists yet (line 200). Row 1.2 does not name the check (`classifyVertical` rejects differing expiries; "Only single legs and two-leg verticals are allowed") or where an owner decision is recorded.

**N4. Lines 107, 132, 176-181:** the Type column is used loosely. Row 3.5 is a record plus a gate in one cell. Gate 8 rows are plan entries whose pass condition, "present in the written plan", is implied only by the heading.

#### Checked with no finding

- Gate numbering 1 to 8 matches the flow chart.
- The 2% max-loss rule matches the owner rule in the pick-list table and `FINAL_GATE_MAX_LOSS_PCT`.
- The 15:45 and 12:45 ET exit times match F4 of `paper-deploy-path.md`.
- The one-combo close rule in row 8.3 matches "no legging out" in `vertex-orders.md`.
- The 1.10 term-structure ratio and the 1.5 x target match rules 4 and 5 of the strategy file.
- The 2% half-spread limit matches the cost sensitivity in the strategy file.
- Gate order is a valid phasing; each gate leaves a defined stop state.

## Report of `egm-codebase-details`

### Stage 9 review: `calendar-spread-entry-checklist.md`, lines 105-183, plus citation check of lines 1-222

No Blocker found: no statement in the target contradicts a GoldfishContext file. There are 8 Major and 12 Nit findings. The section does not yet meet the Zero-Decision Rule of the implementation-readiness standard.

I could not run code under the contract. I recomputed the model values by hand from the formulas in `options-chain-greeks.ts` and `calendar-spread.ts`. They match the printed values to rounding. The lower break-even 199.74 was not recomputed separately; it is consistent with +8 at 200.

#### Findings

##### 🟡 Major

**M1. Lines 153 and 160 (row 6.4), 131 (row 3.4), 63-65 and 74: the "command above" does not print every value the checklist needs.**

- `describePlay` in `scripts/research/calendar-spread.ts` prints the model price, net delta, gamma, theta, vega, the peak, the maximum profit, the break-evens and the P&L at an unchanged price.
- It does not print the P&L at a target price (row 6.4), the near-leg delta (row 3.4 and the table column) or single-leg prices (line 74).
- Line 153 does not say what to pass for `--asof`, `--debit`, `--rate` (default 0.04) or `--dividend` (default 0) on a real underlying. Row 5.3 assumes dividends exist.
- Recommendation: state how 6.4 is decided (the target price lies between the two break-evens of the run with `--far-iv` 0.05 lower and the real debit). State where the near-leg delta comes from, and fix each flag for real use.

**M2. Line 170 (row 7.3), with line 98 (C4): the per-name cap is simpler than the code it cites.**

- `comboPremiumReasons` always applies the 6% cap to all open premium in the name plus the debit.
- When any leg is under `leapsMinDays`, it also applies the 2% cap, but only to short-dated open premium plus the debit.
- `openPremium` counts held cost basis and resting BUY option orders.
- The cap values come from the account snapshot (`caps.leapsMinDays`, `leapsPct`, `shortPct`), not from constants.
- Row 7.3 reads as "debit plus all open premium at most 2%". Two cases differ from the code:
  - 3% LEAPS premium open plus a 1% calendar: the row fails it, the code passes it.
  - 5% LEAPS premium open plus a 1.5% calendar: the code refuses it on the 6% total, which the row does not mention for the short-dated case.
- Recommendation: write both conditions, name which open premium counts for each, and include resting BUY orders.

**M3. Lines 129-131 (rows 3.2, 3.3, 3.4) and 128 (row 3.1): the strike, the far expiry and the option right are left to the operator.**

- Row 3.2 says "about twice the days" with no tolerance and no tie rule.
- Row 3.3 says "at or below" the target price. The basis it cites, rule 3 of `long-calendar-spread.md`, says "at the price you expect". The "or below" has no lower limit and no stated reason.
- Row 3.4 is a record only, so nothing fixes the strike except gates 6.2 to 6.4.
- Row 3.1 says "same right", but rows 3.3, 5.3 and 8.4 only work for calls on a bullish view. The restriction is never stated.
- Recommendation: state "calls only, bullish" as a gate. Give a far-expiry rule (for example the listed expiry nearest to 2 x the near days, with a band). Give a strike rule, or say that the choice inside the gates is the operator's and mark it A.

**M4. Line 113 (row 1.1): the pass condition does not exist.**

- `long-calendar-spread.md` fixes a pass rule only for the modeled test. It says a modeled PASS "would only allow a test on real option data; it would not allow paper trading".
- No pass rule for a real-chain test is defined in any context file, so row 1.1 cannot be evaluated.
- Recommendation: say that the real-chain pass rule is not yet defined, or name it (for example the same four conditions and the 3-of-4 rule).

**M5. Lines 177-178 (rows 8.1, 8.2): exit details in the cited sources are missing or differ.**

- `paper-deploy-path.md` (F4) defines the loser check as one check, 3 sessions before the expiry session, at the exit time, on "a loss after the closing cost". The expiry session is the last session on or before the expiry date. Row 8.1 gives no check time and no definition of "at a loss".
- The same source says a spread with both legs out of the money expires with no order. Row 8.2 closes always ("Never hold the short leg through expiry"). That is right for a calendar, because the far leg stays open, but it differs from the document cited as its basis and the row does not say so.
- Recommendation: add the check time, the loss definition and the expiry-session rule to 8.1. In 8.2, state the deviation and mark it A.

**M6. Lines 138, 141, 147-149, 168-170: data sources and terms are not named.**

- No source is given for the chain and the IVs (4.1), VIX and VIX3M (4.4), earnings and Fed dates (5.1, 5.2), ex-dividend dates (5.3), or NLV and open premium (7.2, 7.3). `vertex-orders.md` documents `GET /account` with `netLiquidation`.
- "Costs" in row 7.1 is not defined. The backtest uses USD 0.65 per contract plus slippage (B7). The final order gate computes the maximum loss as limit x quantity x 100, without costs.
- It is not stated whether the P&L in rows 6.3 to 6.5 is before or after costs.
- Recommendation: name one source per input and define the costs.

**M7. Lines 107, 140-141, 149, 171, 177-182: several rows have no pass condition at entry, and no record format is given.**

- Row 4.4 is typed Record but contains an action ("reduce the size or wait") with no amount.
- Row 5.3 is typed Gate but holds a list plus a rule that applies after entry.
- Rows 7.4 and 8.1 to 8.5 describe later behavior. Their pass condition at entry is presumably "written in the plan", but the section does not say so.
- Row 8.4 does not say which price is used (close or intraday, mid or last) or whether a partial close is allowed.
- "Write the value down" names no place or template.
- Recommendation: state the pass condition for plan rows, move the action out of 4.4 or make it a gate with a number, and define the record file and its fields.

**M8. Line 201, with rows 3.5, 4.2, 5.2, 5.3, 6.4, 7.4, 8.4: basis-A gates have no test or pass rule.**

- The file admits this, and the decision record repeats it. Under the standard's test-plan requirement it remains a gap.
- The 2% half-spread limit in row 3.5 was run only for TQQQ and SOXL, config C. SPY and QQQ were run at 1% only.
- The other thresholds are also Vertex choices without a test: 100 days (row 2.2), 5 trading days (5.2), 5 IV points (6.4), two weeks (8.6).
- Recommendation: keep the list, add 2.2 and 8.6 to it, and say that 3.5 is untested for index ETFs above 1%.

##### 🟢 Nit

**N1. Basis columns do not fully support their rows.**

- Line 120 (2.1): only "fundamental and technical" comes from V [28:30]. "Written before the chain is opened", the target price and the target date are Vertex additions (A).
- Line 121 (2.2): M is defined as the "Model checks" section, but the row cites the backtest in `long-calendar-spread.md`. The same applies to line 131. The 100 days are A.
- Line 128 (3.1): "one combo order" is not in the video.
- Line 129 (3.2): "first listed expiry on or after the target date" is not in V [20:00] or the reel.
- Line 148 (5.2): `skydweller:time_filter:3` covers FOMC, CPI, NFP and OPEX, not earnings. The earnings support is `spreadstrader:risk:2`, which the decision record cites and the row omits. The row also drops CPI, NFP and OPEX without a reason.
- Line 114 (1.2): an owner decision that does not exist yet is coded O, which is defined as a standing rule.

**N2. Lines 54 and 121.** At [48:00] the creator says calendars "can easily become gambling" "depending on which options you choose". He does not name short expiries. "The creator calls them gambling" is an inference.

**N3. Line 35.** "Calls only" is not said in the video. All his examples are calls, and he says he always enters with positive delta.

**N4. Line 89.** At [11:30] he voices the viewer's long-vega objection. He states "we're long Vega" himself at [33:30]. Cite [33:30].

**N5. Line 87.** "$107 each" is in block [30:00], not [30:30]. The title is "$37K"; the file prints "USD 37K" inside quotation marks.

**N6. Line 141 (4.4).** The master rule says "above 1.10 to 1.20 is severe stress". The row says "above 1.10".

**N7. Line 84.** The vega of 20.5 to 34 is the net vega for one point on both legs (see the code comment in `calendarGreeks`). The test next to it moves the far leg only.

**N8. Line 201.** "4.2 (tested on SPY config A only)" holds for the modeled backtest. The options forms study in `long-calendar-spread.md` also ran rule 4 at entry on SPY for configs B and C with a real term structure. The same line omits rows 1.1, 2.3 and 8.5, which also carry basis A.

**N9. Line 171 against lines 97 and 100.** Row 7.4 says "gates 2 to 8". C3 and C6 say "every gate".

**N10. Lines 3 and 107.** "Gate" means both one of the eight sections and a single pass/fail row.

**N11. Line 27.** The table is named "Owner rules". The heading in the source is "Fixed owner rules (apply to every position)".

**N12. Line 3 (flow chart).** The chart says every rule cites a video timestamp, a model check or an owner rule. Rows 2.3, 4.1, 4.3, 4.4, 5.3 and 8.5 cite only A or K.

#### Statements verified

- **Source (lines 13-17):** channel listing, title, URL, upload date 2026-11-28, 51 min 43 s, `en-orig`, 9,384 words, image not examined, sales pitch from [40:00], and the quote at [42:00]. All match `video-metadata.txt` and the transcript.
- **Video table (lines 34-46, 51-55):** every caption time and quote matches, apart from N2, N3 and N5.
  - Times checked: [02:30], [10:30], [11:00], [11:30], [13:30], [14:30], [18:30], [20:30] to [21:30], [25:00], [25:30], [26:00], [27:00], [28:30] to [29:30], [30:00], [31:00], [32:00], [32:30], [33:30] to [35:00], [36:00], [36:30] to [37:00], [39:00], [48:00].
  - Quotes drop caption stutter only.
- **Claims table (lines 80-89):** [05:00], [06:30], [20:00] to [22:00], [23:00], [28:00], [34:00], [36:00], [36:30], [37:30] and C7 [18:30] all match.
- **Model (lines 59-74, 80-85, 188-190, both SVGs):**
  - The date arithmetic gives 182 and 364 days.
  - Single-leg prices: 18.75, 27.46, 2.99, 8.84.
  - Near-leg deltas: 0.58, 0.30, 0.15.
  - Debits: 871, 551, 585.
  - Theta: +1.42, +1.05, -0.26.
  - Maximum profit: 1,004, 955, 1,853 (115%, 173%, 317%).
  - P&L at an unchanged price: +1,004, +8, -286.
  - Same with far IV 25%: +728, -169, -430.
  - Break-evens: 178.96, 236.06, 256.99, 214.75, 381.67.
  - Derived figures: vega 20.5 to 34; ratios 46% and 196%; 10.5% lower break-even; 7% rise; 276 of 1,004.
  - The `play` flags and the defaults (rate 0.04, dividend 0) match the script.
- **Code:**
  - `final-order-gate.ts`: the quote "no ratio or mixed-expiry shapes"; "Only single legs and two-leg verticals are allowed"; a two-expiry pair is rejected in `classifyVertical`.
  - `vertex-orders-rules.ts`: `comboPremiumReasons` exists, is written for debit verticals, and treats any leg under `leapsMinDays` as short-dated.
  - `options-chain-greeks.ts`: `blackScholes` exists.
- **Owner rules (lines 96-103, 169-170, 177-178):** the dates 2026-10-16, 2026-10-22, 2026-11-02, 2026-11-03 and 2026-11-04 and the rule texts match `pick-list-portfolio-construction.md`. The exit times 15:45 and 12:45 ET match `paper-deploy-path.md`. "No legging out" and "never exercised" match `vertex-orders.md`.
- **`long-calendar-spread.md`:**
  - Rules 3, 4 (1.10), 5 (1.5 x), 6 and 7 are as cited.
  - The verdict is FAIL (modeled).
  - Config A (30/60) fails on all four underlyings.
  - Config C passes on SPY and QQQ only.
  - The cost sensitivity (2% against 3%) is as cited.
  - The reel example loses about USD 102 at an unchanged price.
  - Reel DfcycUDCjgD (about 100 and 200 days) is the source.
- **Knowledge-base section (lines 207-222):**
  - The four answers, the 403 refusal for the creator's base and the 41 records match the decision record.
  - Records `options_structure:12` and `:15`, `regime:5`, `sizing:3`, `time_filter:3`, `exit:1` (CMNA9r7hKYo) and `risk:3` (DfNe90Rir_k) match.
  - The decisions and the list of basis-A gates match.
- **Links and charts:** all relative links resolve. The gate names in the flow chart and the values in the payoff chart match the file.

#### Statements not verified

- **Line 47:** the exact wording of the reel quote "Take profit once the stock price crosses your strike price." The baseline holds only a paraphrase in the decision record. The reel and `research/master-rules/rule-pack.json` are not in the snapshot.
- **Line 16:** that the Instagram account has exactly the same name. The transcript says "spreads trader on Tik Tok and Instagram". `long-calendar-spread.md` names "Harry, 'Spreads Trading'".
- **Lines 69-72:** the `research:calendar-spread` package script. `package.json` is not in the snapshot; the script header and `long-calendar-spread.md` use the same command.
- **Line 98:** the values 365, 2% and 6% as the live `caps`. The code takes them from the gateway snapshot; only code comments and the owner-rule table state them.
- **Lines 140-141, 148:** the contents of `inverted-iv.md` and the `skydweller` and `breadth-gamma-iv` records. Checked only through the decision record.
- **Line 13:** the channel facts beyond what `video-metadata.txt` records.

## Report of `egm-style`

### Style Goldfish report: `calendar-spread-entry-checklist.md`, lines 105-183 (`## The checklist`)

Mode: REVIEW. Stage 9, audited against the Implementation Readiness Standard (zero-decision rule). I found 1 Blocker, 9 Major and 7 Nit.

#### 🔴 Blocker

**B1. Gate rows whose pass condition is not measurable (lines 129, 140, 141, 168-169, 171, 177, 180).**
Line 107 says "Each row is a gate (pass or fail)", but these rows leave the threshold to the operator:

- **3.2 (line 129):** "about twice the days of the near expiry" has no tolerance.
- **4.3 (line 140):** "the cause is written" passes on any text, so it does not gate anything.
- **4.4 (line 141):** "reduce the size or wait" gives no amount and no wait-end condition.
- **7.1 (line 168):** "plus costs" is undefined, yet it feeds the 2% NLV hard gate in 7.2 (line 169). `long-calendar-spread.md` (B7, "Reading the table") shows exit slippage on two legs took single modeled cycles past the debit, to about -250% on SOXL.
- **7.4 (line 171):** "A lower price is not a reason by itself" names neither which price nor a reason for what.
- **8.1 (line 177):** "at a loss" omits the measure and the time. `paper-deploy-path.md` F4 defines both: a loss after the closing cost, checked at the exit time, 3 sessions before the expiry session.
- **8.4 (line 180):** "the price crosses the strike" and "the spread is worth" do not say close or intraday, mid or bid. `long-calendar-spread.md` B6 exits "at a close".

Rationale: a gate without a number or a named measure cannot return pass or fail, which breaks the section's own contract and the zero-decision rule.
Recommendation:

- 3.2: state a ratio band, for example far days / near days between 1.8 and 2.2.
- 4.3: name the causes that pass, and say what happens when none is found.
- 4.4: state the size factor, or make "wait" the only outcome.
- 7.1: list the cost items (commission per leg per side, entry and exit; a slippage figure).
- 7.4: write "a fall in the underlying price alone does not pass row 2.1".
- 8.1: copy the F4 definition.
- 8.4: state the price source and the time of the check.

#### 🟡 Major

**M1. Row 2.2 rationale outruns its evidence (line 121). CALIBRATE.**
"Shorter calendars failed the modeled test on all four underlyings (config A)" generalizes one config (30 / 60 days) to every tenor under 100 days; nothing between 30 and 100 days was tested. Config B (100 / 200 days, at the money) also failed on all four underlyings, so the evidence does not separate "under 100 days" from "at least 100 days".
"The creator calls them gambling" is also stronger than the source. The caption at [48:00] reads "calendar spreads can easily become gambling, right? Depending on which options you choose". He names no short expiry there; line 55 of this file quotes it correctly.
Recommendation: write "Config A (30 / 60 days) failed on all four underlyings. No tenor between 30 and 100 days was tested. The 100 days are a Vertex default (A)." Replace the creator clause with the quote, or with his stated horizon ("six months to two years").

**M2. Row 3.5 states a post-hoc, single-config result as the general result (line 132). CALIBRATE.**
"At 3% slippage per leg the modeled test failed on the leveraged ETFs; at 2% it passed." In `long-calendar-spread.md` the 2% run is "not part of the pre-set test, run after the verdict". Only config C passes there (t 2.13 and 2.16); configs A and B "stay negative at every level tested". The row also equates modeled slippage per side with a quoted half-spread without saying so.
Recommendation: "In a cost-sensitivity run made after the verdict, config C passed on TQQQ and SOXL at 2% slippage and failed at 3%. The 2% limit on the quoted half-spread is a Vertex default by analogy (A)."

**M3. "Gate" has two meanings, and the scope of a re-check contradicts the Conflicts table (lines 107, 171; compare lines 97 and 100).**
Line 107 and the Type column use "gate" for one row. Row 7.4 ("gates 2 to 8"), the first chart ("8 gates, each pass or fail") and the Conflicts table ("Gate 1", "Gate 7") use it for a numbered section, and those sections also hold Record rows. Row 7.4 then sends an add through "gates 2 to 8", while C3 (line 97) says "Each add is a new entry through every gate" and C6 (line 100) says the same of a new spread.
Recommendation: call the numbered groups "sections" or "steps" and keep "gate" for rows. Make 7.4 and C3 state the same range.

**M4. Line 107 and row 1.1 give opposite instructions (lines 107, 113).**
Line 107: "Use it in order... One failed gate stops the entry." Row 1.1: "this gate fails and every row below is a research exercise." A reader cannot tell whether to stop at 1.1 or continue.
Recommendation: move the status out of the gate cell into one sentence under line 107, for example "Section 1 fails today. Sections 2 to 8 may be filled in as research; the result authorizes nothing." Keep 1.1 as a bare condition.

**M5. The Type column mislabels several rows (lines 131, 132, 141, 149, 177-181).**

- **3.4 (line 131):** a Record whose text says only "Near-leg delta." followed by three sentences of rationale. No decision is attached, yet the Failure modes table (line 188) lists 3.4 as a guard.
- **3.5 (line 132):** a record and a gate share one row ("Gate: at most 2%" repeats the Type cell). Rows 4.1 and 4.2 split the same pattern.
- **4.4 (line 141):** typed Record but contains a required action.
- **5.3 (line 149):** typed Gate but holds a list and a management rule.
- **8.1 to 8.5 (lines 177-181):** typed Gate but written as management rules ("close it", "Never exercise"). The pass condition at entry, that the item is written in the plan, is only implied by the heading on line 173.

Recommendation: split 3.5. Give 3.4 a decision or drop it from line 188. Retype 4.4. Add one sentence under line 173: "Each row passes when the plan states it."

**M6. Row 5.3 mixes three things (line 149). RELOCATE and DROP.**
The row holds a record (dates listed), a holding-period exit rule ("close the spread as one combo on that day") and a provenance note ("The video and the knowledge bases do not cover assignment").
Recommendation: RELOCATE the exit rule to section 8, where the operator writes the exit plan. DROP the provenance sentence; basis A already says it, and lines 193 and 222 repeat it.

**M7. Line 153 claims more than the cited command does, and makes an unverified claim. CALIBRATE and DROP.**

- **"command above":** the reference points about 80 lines up, to lines 69-72 in another section. Name it: "`play` command in 'Model checks'".
- **Output coverage:** `describePlay` in `scripts/research/calendar-spread.ts` prints model price, Greeks, peak, maximum profit, break-evens and P&L at an unchanged price, all with far IV unchanged. It has no target-price output and no IV-shift output, so rows 6.4 and 6.5 need extra runs with `--far-iv` lowered (and, for 6.4, `--spot` set to the target) that the section does not describe. State those runs.
- **"the real quotes":** this does not say which price goes into `--debit` (mid, or the price paid).
- **"The broker chart holds IV constant.":** no baseline file supports this; line 15 says the video image, including its charts, was not examined. It names no operator decision, and the Vertex command also holds far IV unchanged by default. DROP it, or replace it with the decision: "Run the command again with far IV 5 points lower (rows 6.4 and 6.5)."

**M8. Row 7.3 states the cap differently from the code it relies on (line 170). CALIBRATE.**
C4 (line 98) cites `comboPremiumReasons`. That function applies two conditions to a combo with a leg under 365 days: debit plus open short-dated premium within the short-dated cap, and debit plus all open premium within the LEAPS cap. Row 7.3 states one condition and counts "the option premium already open in the name" against 2%, which is neither of the two. "This debit" has no clear antecedent (one tranche, or the total of 7.1), and "inside" should be "at most".
Recommendation: state both conditions and name the debit.

**M9. Basis cells credit the video, a reel or the model for values that are Vertex defaults (lines 120, 121, 129, 130, 148, 157, 182).**
Line 28 defines A as "The creator did not state it."

| Row (line) | Value not in the cited source |
| --- | --- |
| 2.1 (120) | "before the option chain is opened", target price, target date; [28:30] has only conviction plus fundamental and technical analysis |
| 2.2 (121) | 100 days |
| 3.2 (129) | "first listed expiry on or after the target date" |
| 3.3 (130) | "or below"; rule 3 of `long-calendar-spread.md` says "at" |
| 5.2 (148) | earnings; `skydweller:time_filter:3` covers CPI, FOMC, NFP and OPEX; the decision record cites `spreadstrader:risk:2` for earnings |
| 6.1 (157) | delta, theta, vega; line 43 lists what [36:30] names |
| 8.6 (182) | two weeks; the caption says "once every week, two weeks, maybe even a month" |

The list of untested A gates on line 201 is built from these labels, so it omits these rows. It also omits gates 1.1, 2.3 and 8.5, which are labeled A.
Recommendation: add "A (the ...)" to each cell, as rows 5.2 and 6.4 already do, and rebuild line 201 from the corrected labels.

#### 🟢 Nit

**N1. Row 4.3 and 4.4 caveats without a decision (lines 140, 141). CALIBRATE and DROP.**
"An inversion can widen before it ends" drops the source's condition ("under systemic stress", `inverted-iv.md` in the decision record) and attaches no action. "Above 1.10 the stress is severe" attaches no action different from 1.00, and the source record says "above 1.10 to 1.20". Attach a decision to each or drop it.

**N2. Option right is inconsistent (lines 128, 149, 180).**
Row 3.1 allows either right ("same right"). Row 5.3 ("short call") and row 8.4 ("above the strike, delta works against the position") assume calls. State "calls only" in 3.1, or write 5.3 and 8.4 for both rights.

**N3. Row 1.2 grammar and pronoun (line 114).**
"the owner decided that change" reads as a past event, and "Today it does not" could refer to the gate or the owner. Suggested: "The owner has approved a two-expiry structure and the final order gate accepts it. Today the gate refuses it (C1)."

**N4. Redundant sentences in rows 8.2 and 8.3 (lines 178, 179).**
"Never hold the short leg through expiry" follows from the 15:45 ET final exit plus 8.3. "The long leg is never kept alone and no new option is sold against it" restates "Both legs always close together". Keep one statement each, or mark the second as the C6 mapping.

**N5. Row 6.6 addresses the author, not the operator (line 162).**
"Do not use the creator's 300% target as a gate" is a design note. Suggested: "Maximum profit against the debit. Not a gate (claim 4)."

**N6. Unit and threshold wording in section 6 (lines 159-161).**
"5 points" lacks a unit; write "5 percentage points (for example 30% to 25%)". Row 6.3 uses "at least 0" and 6.4 "above 0"; align them or state that the difference is intended.

**N7. Small precision gaps (lines 138, 171, 178).**

- **4.1:** "from the chain" does not say which IV (mid, or the broker's model IV).
- **7.4:** "tranche or add" are two words for one thing, and "on its own day" should be "on the day of that entry".
- **8.2:** "near expiry day" should follow F4: "the last session on or before the expiry date".

#### Checked, no finding

- **Tone:** the range has no hyperbole, marketing language, buzzwords, filler or subjective quality judgments. Sentences are short and declarative.
- **Chart numbering:** the numbers 1 to 8 match the labels in `calendar-spread-entry-checklist-flow.svg`.
- **Rows that match their cited source:**
  - 4.2 matches rule 4 of `long-calendar-spread.md`.
  - 7.2 matches the owner rule of 2026-11-02 and `final-order-gate.ts` (`FINAL_GATE_MAX_LOSS_PCT = 2`).
  - 8.2 matches `paper-deploy-path.md` F4 (15:45 ET, 12:45 ET on an early-close day) and the owner rule "never exercise".
  - 8.3 matches "no legging out" in `vertex-orders.md`.
  - 1.2 matches the header comment of `final-order-gate.ts` ("no ratio or mixed-expiry shapes").
  - 3.2 ("2x more time") and 7.1 (net debit) match the captions at [20:00] and [21:30].
- **Rows with no other style finding:** 2.3, 3.1, 5.1, 6.2, 7.2 and 8.5.
