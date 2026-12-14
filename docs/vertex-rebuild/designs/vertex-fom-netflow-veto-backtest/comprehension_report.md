# Stage 6: Comprehension Test

EGM review of `design.md` (first version, 181 lines), card `vertex-fom-netflow-veto-backtest`, 2026-12-14. Goldfish reviewers ran as fresh-context subagents (direct dispatch).

## Result: 0 🔴 Blockers, 6 🟡 Major, 6 🟢 Nit. Fix F1 first: the data section calls the input "net drift", and nothing ties that to the `netCallPremium` and `netPutPremium` fields the definitions use

I read the whole document. As instructed, I did not open the GoldfishContext files or the two SVGs.

### What this proposes

The study tests one rule from Michael Silva (@figuringoutmoney): when the SPY price dips during the day, don't buy if cumulative net call premium is below zero and cumulative net put premium is rising sharply. The study uses minute-level options-flow files already on the "rig". For each session it finds the first SPY dip of a given size between 10:00 and 15:00 and labels the dip "vetoed" or not. Two rules set the label: a simple rule (rise over the last 30 minutes > 0) and a strict rule (rise ≥ the 80th percentile of the previous 20 sessions). It then compares the mean returns of non-vetoed and vetoed dips over two windows: dip to 15:55, and 15:55 to the next session's 15:55. The test grid has 16 SPY cells, uses a permutation test, and applies the Holm correction across all 16. The verdict is supported, not supported or inconclusive, and it is set on one primary cell (SPY flow, 0.50% dip, simple rule) through four gates: event count, direction in both halves, significance, and SPX confirmation. The implementation is a new pure-function `study.py` with tests, plus a `run.py` that writes the results outside the repo.

#### How the existing system works, per this document

An earlier "flow control" study downloaded one-minute "net drift" from QuantData for SPY, SPX, QQQ and NDX, in two parts per ticker (`zero_dte` and `longer`). The files live on the rig outside the repo, covering 2024-12-23 to 2026-11-13. A loader, `flow_control/data.py` `read_ticker`, adds the parts together, keeps session minutes 0–389, and builds a 386-minute SPY price series from `stockPrice`. It fills price gaps of up to 5 minutes. The `/flow` page already shows the net-flow chart, but no veto is coded anywhere. A Postgres table, `flow_net_drift`, also exists but holds only recent days.

#### Findings

#### F1 · 🟡 Major · lines 20–21, 43–47, 153–155

- **Discrepancy:** Section 1 defines the inputs as QuantData's `netCallPremium` and `netPutPremium`. Section 2 calls the data source "net drift", and the contract uses an undefined type, `DriftMinute`. The document never says that a net-drift file contains those two fields, what one `DriftMinute` holds (a minute index? the two premiums? `stockPrice`?), or how "sums the parts" works for premiums.
- **Rationale:** A new reader cannot confirm that the stored data matches the definitions. An implementer cannot write `cumulative(minutes, ...)` without knowing the record shape. Line 75, "a minute without a bucket adds 0", implies the records are sparse and indexed by minute, but the document never says so.
- **Fix:** Add one sentence to section 2: "Each net-drift record (`DriftMinute`) has `minute`, `netCallPremium`, `netPutPremium`, `stockPrice`; `read_ticker` adds the two premiums across `zero_dte` and `longer` per minute." List the fields in the `Session` line of the contract too.

#### F2 · 🟡 Major · lines 14, 62 vs. lines 84–87

- **Discrepancy:** Silva's claim is that the fall continues "toward the daily expected move", and the figuringoutmoney row repeats this. Neither horizon uses the expected move, and the document never explains why it was dropped or how to-close return stands in for it.
- **Rationale:** A reader cannot tell whether the study tests the claim as stated or a weaker version of it.
- **Fix:** Add a sentence to section 4 or section 6, for example: "The expected-move target is not tested; to-close return measures the same-day direction only, because [reason]." Alternatively, add an expected-move-touch outcome as an ungated report item.

#### F3 · 🟡 Major · lines 97, 108, 163–165

- **Discrepancy:** `permutation` returns `None` when a group is empty, and "`None` stays `None`" in Holm. The document doesn't say whether Holm's count of tests is still 16 or only the non-`None` p-values.
- **Rationale:** Strict cells and 1.00% cells can have empty or tiny groups (line 122). The count changes the adjusted p-value of the primary cell, and so the G3 result.
- **Fix:** State it in section 5 and in the `holm` contract: "Holm m = number of non-None p-values" (or "m = 16 always; None counts as p = 1").

#### F4 · 🟡 Major · lines 85–87, 51

- **Discrepancy:** "Next candidate NYSE session" is ambiguous. Candidates exclude early closes, so when the next trading day is an early close, it is unclear whether "next" means that day (giving no event) or the following full session, which would make the return span two closes.
- **Rationale:** The two readings give different return windows and different event counts. The document also says "did not load" without saying whether that means SPY only or both SPY and SPX.
- **Fix:** Pick one reading and state it: "the next NYSE trading day; if it is not a candidate or did not load (SPY and SPX), `next_close` is None."

#### F5 · 🟡 Major · lines 67–68, 65, 115–116

- **Discrepancy:** Section 3 says "the dip size and the surge size are a small pre-registered grid". The surge side has no grid, only {simple > 0, strict ≥ Q80}. vince-quant asked to "check neighbouring thresholds", but the report shows neighbouring dip sizes only, not neighbouring surge percentiles.
- **Rationale:** The paraphrase of the decisions does not match the definitions, so a reader will look for a surge grid that does not exist.
- **Fix:** Either reword to "the dip size is a 4-level grid; the surge is two rules (simple, strict Q80)", or add Q70 and Q90 as ungated report rows.

#### F6 · 🟡 Major · lines 159–162

- **Discrepancy:** Two contract gaps:
  - One `veto(C, P, m, threshold)` signature is meant to use `>` for simple and `>=` for strict, but nothing in it tells the function which rule applies.
  - `events(sessions, next_day)` says "one `Event` per session, dip size, rule and flow". The document doesn't say whether sessions with no dip, or strict sessions with fewer than 20 earlier sessions, produce an event. `next_day`'s type is undefined, as is how `half` is assigned.
- **Rationale:** An implementer has to guess, and the tests in step 1 depend on those guesses.
- **Fix:** Changes to the contract:
  - Add a `rule` or `strict: bool` argument to `veto`.
  - Say "only sessions with a dip and, for strict, ≥ 20 prior sessions yield an `Event`."
  - Type `next_day` (for example, `dict[str, Session | None]`).
  - Say "`half` = 1 if the session index < floor(n/2), else 2."

#### F7 · 🟢 Nit · lines 48–50, 155

- **Discrepancy:** The loader keeps minutes 0–389, but price and cumulative stop at 385. "Carrying a missing price for at most 5 minutes" doesn't say what happens to a longer gap: does the load fail, or is the value None?
- **Rationale:** This sets which sessions "succeed" (line 51) and why the cut is at 15:55.
- **Fix:** Add: "A gap > 5 minutes makes `read_ticker` fail the session. Price stops at 15:55 because [reason]; flow after 385 is ignored."

#### F8 · 🟢 Nit · lines 51–52, 47

- **Discrepancy:** The feasibility count gives SPY loads (463) but not loads for both SPY and SPX, which is the study's actual session set. The document also doesn't say why the loader starts at 2025-01-02, or whether the 2024-12 files count toward the strict rule's 20-session history.
- **Fix:** Add the SPY∩SPX count and one clause on the start date and the warm-up.

#### F9 · 🟢 Nit · line 122 vs. lines 102, 111

- **Discrepancy:** "1.00% … will be inconclusive on its own" applies a verdict word to a non-primary cell, but verdicts are defined for the primary cell only.
- **Fix:** Say "has too few events for G1-level counts" instead.

#### F10 · 🟢 Nit · lines 3, 12, 35–37, 43, 57, 149, 177

- **Discrepancy:** Several project-specific terms are never defined or linked:
  - "Card"
  - "rig"
  - "Vertex"
  - `/flow`
  - "arming"
  - "2% max-loss gate"
  - "Owner rule"
  - "kb-chat agents"
  - "EGM review reports"
  - "push hook" / `bun run verify:prepush` (a Python module run through bun)
- **Rationale:** Each one is inferable, but a new reader has to guess. "Rig" carries weight, because it names where the data lives.
- **Fix:** Add a 5-line glossary or link each term on first use.

#### F11 · 🟢 Nit · lines 15–16

- **Discrepancy:** The knowledge base `trading/figuringoutmoney` and the gap analysis on another branch are cited without a path or link that a reader can open.
- **Fix:** Give repo-relative paths or URLs.

#### F12 · 🟢 Nit · lines 5, 7, 163

- **Discrepancy:** The alt text "Before and after" doesn't fit a study that changes no behaviour (it is unclear what is "before" and "after"). The contract also says `kept`, while the text says "non-vetoed".
- **Fix:** Use descriptive alt text, and rename `kept` to `non_vetoed` or define it.

The quickest start is F1: one sentence added to section 2, about 2 minutes.
