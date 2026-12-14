# Goldfish review resolution (egm-resolve)

Card `vertex-fom-netflow-veto-backtest`, 2026-12-14. Resolution gate: **Auto accept** (owner standing rule
2026-11-13): every PROPOSE FIX is applied to `design.md`; CONTEST and DECLINE findings are recorded here. No finding
needed an ESCALATE (no fact only the owner has).

Reports: [zoom out](zoom_out_report.md), [comprehension](comprehension_report.md), [critic](critic_report.md),
[implementation readiness](implementation_readiness_report.md), [intermediate zoom out and stage 9 style](intermediate_zoom_out_report.md),
[consolidated](consolidated_review_report.md).

## Counts

| Class | Count |
| --- | --- |
| PROPOSE FIX (applied) | 27 groups in round 1 (63 raw findings), 9 groups in round 2 (20 raw findings) |
| CONTEST | 2 |
| DECLINE | 4 |
| ESCALATE | 0 |

## PROPOSE FIX (applied)

| # | Findings | Change in `design.md` |
| --- | --- | --- |
| 1 | Design F1 (Blocker), Inventive F1, ZO-5 | The primary cell is the single confirmatory test (raw p < 0.05); Holm covers the 15 other cells and is reported only. |
| 2 | Design F1, Inventive F1 | Verdict words: "not supported" needs a full-sample lift of 0 or below; a positive lift that fails a gate is "inconclusive". |
| 3 | ZO-6, Inventive F4 | G2 gates the to-close horizon only (each half); next-close is reported without a gate. |
| 4 | ZO-1, Inventive F2, Design F2, Codebase F8, Readiness IR-5 | Design hash over the text above `## 8. Results` (`DESIGN_SHA256`); runner refuses a changed design, a dirty tree and an existing `results.json`; records commit, design hash and data hash. |
| 5 | Structural S-03, Style S1, ZO-7, Codebase F9, Readiness IR-12, Design F8 | Loader bullet rewritten: `total` part first, else the sum of `zero_dte` and `longer` on shared minutes; the five rejection reasons. |
| 6 | Style S2, Comprehension F8, Codebase F10, Design F11 | Counts: 469 candidate days, 3 early closes, 466 full sessions, 463 with both SPY and SPX. |
| 7 | Readiness IR-1, Codebase F2/F3, Comprehension F6 | Full data contract: `veto(..., threshold)` (a float or `None`), `Event` fields, `summary`, `cell`, `verdict`, `study` keys. |
| 8 | Readiness IR-2, Codebase F5 | Permutation algorithm fixed (seed per cell, `rng.sample` of the vetoed group, 1e-15 tie tolerance). |
| 9 | Readiness IR-3, Comprehension F3 | Holm `m` = the number of cells with a p-value. |
| 10 | Readiness IR-4, Codebase F1/F4, Comprehension F4 | `run.py` algorithm; next session = next NYSE trading day by calendar; early close or failed load gives no next-close return. |
| 11 | Readiness IR-6 | Dry run prints counts and the data hash; 463 expected, any other count stops. |
| 12 | Readiness IR-7, Codebase F6 | Coverage checked with `coverage` in a throwaway venv; no lock change. |
| 13 | Readiness IR-8, Codebase F7 | `scripts/ci/research-python.sh` must pass before push. |
| 14 | Readiness IR-9 | Named test cases (window edges, entry minute, trailing threshold, odd halves, SPX at the SPY minute, Holm vector, verdict words, design hash). |
| 15 | Structural S-01 | Section 3 Architecture. |
| 16 | Structural S-02, Design F8, F15 | Risks table with mitigations, including data quality and vendor terms. |
| 17 | ZO-2 | The final order gate is named as related code that this study does not test. |
| 18 | ZO-10, Comprehension F2, Design F7a | Non-goal: the expected-move target is not tested; listed as an alternative for a follow-up. |
| 19 | Design F4 | Reason for `P > 0`; calls-only ablation row. |
| 20 | Design F6 | Mean dip minute and medians per group; dips at 10:00 counted. |
| 21 | Design F9 | Entry at `price(m + 1)`. |
| 22 | Design F10 | An empty SPX lift fails G4. |
| 23 | Design F12, Style S7 | Next-close wording; the horizons are not independent. |
| 24 | Design F5 | Table of knowledge base advice not adopted, with reasons. |
| 25 | Design F14 | Prior `no-edge` study on the same data named. |
| 26 | Design F3 | Vetoed mean, median and share of positive returns reported (no gate). |
| 27 | Comprehension F1/F10/F11/F12, Structural S-04..S-08, Style S3..S13, Readiness IR-10/11/13, Codebase F11/F12, ZO-8/9 | Terms list, links, infographic heading and alt text, section order (Results before the plan), "other" for non-vetoed, file list without directory globs, `outside_repository` named, "section 5 and 6 govern". |

## CONTEST

| Finding | Reason |
| --- | --- |
| ZO-4, Inventive F3 (import `permutation_test`) | Importing pulls the `order_flow_amt` chain (pydantic through `qc_ports`) and ties a frozen study to a module that can change. The algorithm is copied and named in section 6. |
| Codebase F4 (`next_day` from the next element of `candidate_days`) | A day with no file would then be skipped silently and the return would span two sessions. The calendar rule gives no next-close return instead. |

## DECLINE (recorded, not applied)

| Finding | Reason |
| --- | --- |
| Design F1 (minimum effect size with power from non-outcome data) | The verdict words now separate "no direction" from "not significant"; the lift interval is reported. A pre-registered minimum effect adds a parameter with no knowledge base source. |
| Design F6 (permutation within dip-minute strata) | Strata of 69 vetoed dips are too small; the dip-minute means are reported instead. |
| Design F7b (regression on dip minute and depth) | Same reason as above; listed under alternatives. |
| ZO-2 optional descriptive cell for the live gate rule | Out of the card's scope (Silva's rule); a follow-up can add it. |

## Round 2 (stage 8 re-audit and stage 9 style)

All applied (PROPOSE FIX), none contested:

| Findings | Change |
| --- | --- |
| ZO2-1 (Major) | New gate G5: the primary lift must stay positive without events with more than 10 missing flow minutes and on time-scaled to-close returns. Risk rows now name G5. |
| ZO2-2 (Major) | Deviation rule in section 6 (above the hashed line). |
| ZO2-3 | The runner refuses any uncommitted tracked file, not a path list. |
| ZO2-4 | Import reason shortened to the import chain. |
| ZO2-5, Style S8 | Architecture names every reused helper; "standard library plus `DriftMinute`". |
| ZO2-6 | Reason the simple rule is primary (strict rule: 45 vetoed dips, about 22 per half). |
| ZO2-7, Style S13 | The linked reports exist; data hash inputs named. |
| Style S1..S7, S9..S12 | `events` is a count, gaps means in `summary`, `calls_only` function, both modes check 463 sessions, coverage must be 100% branch, `design_sha256` default path, qualified imports, enumerations, step verbs. |

The review stops here: the EGM cap is one re-audit per stage, and round 2 raised no Blocker.
