# Comprehension Test Report

**Target:** `docs/specs/strategies/calendar-spread-entry-checklist.md` (draft snapshot of 2026-11-29, 222 lines; line numbers below refer to that draft, not to the merged file)

Stage 6 of the Goldfish review (consolidated flow). Each reviewer started with no conversation history and read only its persona, the snapshot and the reading list. The text below is each reviewer's full report; only Markdown spacing and heading levels were changed for the linter.

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-comprehension` | completed |

## Report of `egm-comprehension`

### What this proposes

The document adds an eight-part entry checklist for a long call calendar spread: sell a nearer-dated call and buy a later-dated call at the same strike, for a net debit. It takes the practice from one YouTube video by @spreadstrader, which it treats as an untrusted source. It checks the creator's claims against a Black-Scholes model and reconciles his practice with stricter Vertex rules (the order gate, size caps, fixed exit dates). Each checklist row is either a pass/fail gate or a value to record, and each carries a basis code: video, reel, knowledge base, model, owner rule, or untested Vertex default. The checklist is research only: part 1 fails today, so no trade is authorized, and the document lists four things missing before real use.

### How the existing system works, per this document

Vertex already has a strategy definition, `long-calendar-spread.md`, with numbered rules, a modeled backtest and a verdict of "FAIL (modeled)"; this document does not change that verdict. A code-level "final order gate" accepts only single legs and two-leg verticals, so Vertex cannot open a two-expiry position today, and changing that is an owner decision. Owner standing rules limit the maximum loss of a new position to 2% of NLV and the premium per name to 2% (6% for LEAPS). They also close losers 3 trading days before expiry and winners at 15:45 ET on expiry day, never exercise, and close spreads as one combo. A Black-Scholes research script produces the model values. Several "Vertex trading knowledge bases" can be asked through a chat service, and their answers are research input only.

### Findings

No 🔴 Blocker: every section can be paraphrased.

1. 🟡 Major — lines 143, 149, 221 (basis K; "Knowledge-base consult", lines 205-223). The checklist cites a knowledge base that the consult section never lists, and the rule IDs do not connect to the consult results.
   - Rows 4.4 and 5.2 cite `skydweller:sizing:3` and `skydweller:time_filter:3`. The consult names only four bases, and `skydweller` is not one of them.
   - Row 4.4 cites `breadth-gamma-iv:regime:5` for the VIX/VIX3M thresholds, but the consult result for that base is only `inverted-iv.md`, with no VIX content.
   - The ID format `base:category:number` and "the master rule list" (line 221) are not defined.
   - What a "Vertex trading knowledge base" is (whose archive, how built) is not said.
   - Rationale: the reader cannot trace K-based gates to a described source. Line 23 sends the reader to this section for exactly that.

2. 🟡 Major — lines 9, 72, 112, 119, 128, 129, 189, 194 (the modeled backtest). Backtest facts carry several gates, but the backtest is never summarized.
   - "Config A" is used at line 119 and only defined at line 189 (30 / 60 days). "Config C" appears only as a table label at line 72.
   - The "four underlyings" are never named; only SPY, QQQ and "the leveraged ETFs" appear.
   - Lines 128-129 say the test "passed" at 0.30 delta on SPY and QQQ, and at 2% slippage on the leveraged ETFs. The overall verdict is "FAIL (modeled)". The document does not say why it is FAIL, nor whether "(modeled)" means "failed in the model" or "fails because it is only modeled".
   - Basis code M is defined as "see Model checks" (line 24), but that section holds three Black-Scholes scenarios and no backtest result. Rows 2.2 and 3.4 cite M for backtest facts.
   - Rationale: the link at line 9 exists, so two or three sentences on configs, underlyings and the reason for the verdict would close the gap.

3. 🟡 Major — lines 136-138 and 147-150 (rows 4.3 and 5.2), with lines 187-188 and 215. The event logic does not connect.
   - Row 4.3 allows entry when near-leg IV is above far-leg IV, and names "a scheduled event before the near expiry" as the usual cause.
   - Row 5.2 forbids entry in the 5 trading days before an event, because "IV … falls after them, and the spread is long vega".
   - The document does not say which leg's IV falls after an event. The short near leg would gain from a fall; line 187 implies the far leg falls.
   - Row 2.2 forces a near expiry of at least 100 days, and the document does not explain why a 5-day wait matters at that distance.
   - The consulted source at line 215 describes the opposite use: a bet for when short-dated IV is high.
   - Rationale: I cannot restate why 5.2 protects the position. One sentence on the mechanism would resolve it.

4. 🟡 Major — lines 76-81 and 152-154 (the command; "6. Risk graph"). Section 6 says to compute the values with "command above", but that command is introduced as the one that reproduces a table row.
   - The document does not say what the command prints. Rows 6.1 and 6.2 need delta, theta and vega.
   - Row 6.4 needs the P&L at the target price. The shown flags have `--spot` (the current price) and no evaluation price.
   - `--debit 5.85` is per share, while the table says "USD per spread" (585); the factor of 100 is not stated. The same applies to the single-leg prices at line 83.
   - Rationale: a reader cannot run gate 6.4 from the document alone.

5. 🟡 Major — lines 3, 94-101, 107, 163, 223 (the word "gate"). "Gate" has three meanings.
   - It means a numbered part 1 to 8 ("the eight gates", "Gate 7", "gates 2 to 8", "gate 4 (term structure)").
   - It means a row type, Gate against Record (line 107).
   - It means the code-level "final order gate".
   - Scope also differs: lines 97 and 100 say a new entry goes through "every gate", but row 7.4 says "gates 2 to 8".
   - Rationale: "One failed gate stops the entry" is the main rule of the checklist, and its unit is ambiguous.

6. 🟢 Nit — lines 27, 194 ("What is still missing", item 2; basis A). The list of "gates that carry basis A" omits rows 1.1, 2.3 and 8.5, which also carry A.
   - Line 194 says 4.2 was "tested on SPY config A only". Row 4.2 (line 137) does not say so, although line 27 says an A row has no test "unless the row says so".
   - Row 3.5 states test results (2% against 3% slippage) and is still listed as untested.

7. 🟢 Nit — lines 150, 143, 167-176 (row types). Some rows do not fit their type.
   - Row 5.3 is a Gate, but most of it is a holding-period instruction (close before an ex-dividend date), not an entry condition.
   - Row 4.4 is a Record, but it holds an action ("reduce the size or wait").
   - Rows 8.1 to 8.5 are Gates written as rules. That a row passes when "the written plan contains this rule" is implied only by the heading at line 165.

8. 🟢 Nit — line 86 (claim 5). "Vega is +20.5 to +34 USD per IV point" has no source in the model table, which has no vega column.

9. 🟢 Nit — line 137 (row 4.2). The 1.10 limit on far-leg IV against near-leg IV has no reason here, only "rule 4" of the linked file.
   - Line 119 (row 2.2): the 100-day threshold has no stated reason either. The reader must infer it from config C (100 / 200 days).

10. 🟢 Nit — lines 21-27, 96 and throughout. Three items are undefined: "Vertex" (the acting system), the role "owner", and "NLV". IV is expanded at line 46, so the treatment is uneven.
    - The dates after "O" (for example "O 2026-11-02") are not explained in the basis table.

11. 🟢 Nit — lines 97, 101, 107, 113 (the plan and the records). Rows say "write the value down", "is written" and "put both dates in the plan".
    - The document does not say who uses the checklist (a person or an agent), nor where the plan and the records are kept.

12. 🟢 Nit — lines 3, 152, 207, 219. Four phrases are unexplained:
    - "Before, after" in the first image's alt text.
    - "The broker chart" (which broker tool).
    - "the path to a proof".
    - "not approved for cloud inference there".
