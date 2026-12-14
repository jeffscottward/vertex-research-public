# Consolidated review report (EGM, all review rubrics)

Target: `plan.md` first draft. Mode: "Consolidated report with all review rubrics" (standing owner
choice 2026-11-15/2026-11-18). Stage reports: [zoom_out_report.md](zoom_out_report.md) (stage 5),
[comprehension_report.md](comprehension_report.md) (stage 6), [critic_report.md](critic_report.md)
(stage 7), [implementation_readiness_report.md](implementation_readiness_report.md) (stage 9).
Stage 8 (intermediate zoom out) ran on the resolved plan: [intermediate_zoom_out_report.md](intermediate_zoom_out_report.md).
Resolutions: [goldfish_review_report.md](goldfish_review_report.md).

## Action items by priority

### 🔴 Blocker

1. No alternatives section (Structural S1, DesignCritic F1) -> R1.
2. Week rule closes weeks before their data exists (DesignCritic F2) -> R4.
3. Response schema not defined (Readiness B1, CodebaseDetails F3) -> R5.
4. Ownership rule `jobWritesSeries` not updated (CodebaseDetails F1) -> R3.
5. Contract maps `OPENBB_JOB_METADATA` / `OPENBB_JOB_TABLES` missing (CodebaseDetails F2) -> R10.

### 🟡 Major

1. Source order IBKR first (ZO-1, Catalyst F1) -> R2.
2. Reuse `pearson`, `isoWeekStart`, `toWeekly` (ZO-2, CodebaseDetails F8) -> R9.
3. Read range 2000 vs 2011 (ZO-4, Catalyst F6, DesignCritic F8, CodebaseDetails F11) -> R8.
4. Stale inputs look current (Catalyst F3, DesignCritic F5/F6) -> R7.
5. Grades not in the API (Catalyst F4, Comprehension F1, Structural S5) -> R6.
6. Splits (DesignCritic F3) -> R13. Bad prints (F7) -> R14. Dividends for #13 (F9) -> R15.
7. Grades vs definitions (DesignCritic F10) -> Problem section states which definitions match.
8. Tick isolation (DesignCritic F11) -> CONTEST.
9. #10 peak definition (DesignCritic F12) -> R17.
10. Phase order and missing files (Readiness M3/M5, CodebaseDetails F4/F5/F7/F12/F15) -> R11, R12.
11. Ambiguous formulas (Readiness M6, CodebaseDetails F10, Structural S4) -> R16.
12. Clock seam and UI rows (Readiness M7/M8) -> R22, R23.
13. Verification commands (Style S6, Readiness M9, CodebaseDetails F13) -> R20.
14. Structure: architecture container, risks table, provenance (Structural S2/S3/S6) -> R24, R25.
15. Drop #7 (ZO-6) -> DECLINE.

### 🟢 Nit

 1. Hedged steps, wording, table symmetry, stage choice, sizing, DXY open, request spacing, agent key
    (Style S8-S22, Structural S7-S14, ZO-7/8, DesignCritic F13-F18, CodebaseDetails F16-F21,
    Readiness N1-N4) -> R18, R19, R21, R26, R27; agent key DECLINE; six runs a night CONTEST.

## Traceability matrix

| Reviewer | Findings | Mapped to |
| --- | --- | --- |
| ZoomOut | ZO-1..ZO-9 | R2, R9, R3, R8, R4, DECLINE, R21, R19, R10 |
| Catalyst | F1..F6 | R2, R4, R7, R6, R3, R8 |
| Comprehension | F1..F5 + nits | R6, R5, R4, R27, R26 |
| DesignCritic | F1..F18 | R1, R4, R13, R3, R7, R7, R14, R8, R15, Problem, CONTEST, R17, R16, R18, CONTEST, R25, R19, R25 |
| Structural | S1..S14 | R1, R25, R24, R16, R6, R24, R24, R24, R24, R24, R24, R24, R24, R24 |
| Style | S1..S22 | R4, R5, R21, R21, R5, R20, R15, R26 (S8-S22) |
| Readiness | B1, M1..M9, N1..N4 | R5, R3, R10, R11, R4, R12, R16, R22, R23, R20, R26, R21, R27, R8 |
| CodebaseDetails | F1..F21 | R3, R10, R5, R12, R12, R21, R12, R9, R4, R16, R8, R12, R20, R22, R12, R26, R26, R19, R26, DECLINE, R26 |
