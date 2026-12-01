# Consolidated review report: sector breadth heat calendar

- **Target:** [design.md](design.md), first draft of 2026-11-29 (403 lines; FeatureRange 1–296, DetailedRange 297–403)
- **Mode:** EGM review, consolidated report with all review rubrics (standing owner rule 2026-11-15)
- **Resolution:** Auto accept (standing owner rule 2026-11-13); see [goldfish_review_report.md](goldfish_review_report.md)

## Reviewer status

| Stage | Reviewers | Status | Report |
| --- | --- | --- | --- |
| 5 Initial zoom out | `egm-zoom-out`, `egm-inventive-catalyst` | completed | [zoom_out_report.md](zoom_out_report.md) |
| 6 Comprehension test | `egm-comprehension` | completed | [comprehension_report.md](comprehension_report.md) |
| 7 Critic review | `egm-design`, `egm-structural`, `egm-style` | completed | [critic_report.md](critic_report.md) |
| 8 Intermediate zoom out | `egm-zoom-out` | completed | [intermediate_zoom_out_report.md](intermediate_zoom_out_report.md) |
| 9 Implementation readiness | `egm-implementation-readiness`, `egm-codebase-details`, `egm-style` | completed | [implementation_readiness_report.md](implementation_readiness_report.md) |

Each reviewer ran as its own fresh-context subagent (direct dispatch). Each stage report holds its reviewers' raw reports in full.

## Severity breakdown (Stages 5, 6, 7 and 9)

| Severity | Count |
| --- | --- |
| 🔴 Blocker | 7 |
| 🟡 Major | 58 |
| 🟢 Nit | 58 |

Stage 8 did not add new defects. It sorted the proposed mitigations into "needed" and "over-build" and named the smallest set of edits that clears the Blockers. The resolution follows that triage.

## Blockers and their resolution

| Blocker | Reviewers | Resolution theme |
| --- | --- | --- |
| Point-in-time history is rewritten after a membership change (`members` from today's list, `eligible` from all rows) | zoom-out, comprehension, (design, catalyst, codebase as Majors) | R1 population rule; R4 counts at read time |
| Insert-once rows freeze a provisional or data-poor first write | design, (catalyst, comprehension, readiness, codebase as Majors) | R2 write rules (no quote fill, no null SMA, one `6mo` range, runbook repair) |
| Early-close sessions lose their final bar all evening | codebase, (design as Major) | R3 shared-module fix with `nyseCloseMinute` |
| Status-language guard fails on "—", "unknown" and the moved `"-"` literal | readiness | R11 card copy; R7 and R12 allowlist entries |
| Read keys get `FORBIDDEN` without `operator-access.ts` | codebase, (readiness as Major) | R12 |
| Exact-list tests and the typed lab gateway break | codebase | R12 |

## Action items by priority

1. 🔴 R1, R2, R3, R4, R12 and the status-language part of R11 (clear the Blockers).
2. 🟡 R5 (calendar columns and freshness), R6 (breaker), R7 (two-commit Yahoo move), R8 (tick bound and control flow), R9 (membership gates), R11 (card access and copy), R13 (spec structure: Risks, Decisions, Alternatives A and F), R14 (implementation plan completeness).
3. 🟢 R10 (persisted last-run status), R15 (`gics` field), R16 (off switch location), wording Nits.

## Declined

- Process-wide Yahoo cool-down (catalyst): kept in Future Improvements; global state in a generic helper (Stage 8).
- Provisional/final row state machine, repair API and `DELETE` grant (design, catalyst): replaced by the three write rules and a runbook SQL step (Stage 8).
- Membership quarantine with automatic promotion (catalyst): one mechanism only, the pinned override (Stage 8).
- Running breadth concurrently with collect (catalyst Nit): serial order kept.
- Per-palette contrast test suite and per-cell reason enum: replaced by a narrowed claim, a manual check and coverage counts.

## Traceability

The full matrix (123 findings → theme → suggestion) is the table in [goldfish_review_report.md](goldfish_review_report.md#prioritized-findings--ai-suggestions).
