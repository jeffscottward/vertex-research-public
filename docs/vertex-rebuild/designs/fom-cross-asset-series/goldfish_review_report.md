# Goldfish review resolution (egm-resolve, auto accept)

Target: `plan.md`. Resolution gate: "Auto accept" (owner rule 2026-11-13): every PROPOSE FIX was
applied to `plan.md`; CONTEST and DECLINE findings are recorded below. No finding needed an owner
fact (no ESCALATE).

Counts: 79 raw findings from 8 reviewers -> 31 consolidated items: 27 PROPOSE FIX (applied),
2 CONTEST, 2 DECLINE.

## Applied (PROPOSE FIX)

| Item | Raw findings | Change in plan.md |
| --- | --- | --- |
| R1 Alternatives section | Structural S1, DesignCritic F1 | added "Alternatives considered" (A to E) |
| R2 Source order (IBKR first) | ZoomOut ZO-1, Catalyst F1 | alternative B states the Yahoo-only reasons; Phase 4 adds the exception row to the data-sources doc |
| R3 Series ownership by job | ZO-3, Catalyst F5, DesignCritic F4, Readiness M1, CodebaseDetails F1 | `openbbSeriesJob`; `jobWritesSeries` compares it with the job; refusal tests listed |
| R4 Week rule and BTC weekend | Comprehension F3, Catalyst F2, ZO-5, DesignCritic F2, Readiness M4, CodebaseDetails F9, Style S1 | week counts only before the week of `asOf` and with a row on the last expected day (Sunday BTC, Friday others); collector runs `daily` |
| R5 Response schema | Readiness B1, CodebaseDetails F3, Comprehension F1/F2, Catalyst F4 | field tables, `grade`, `inputs`, `stale`, `researchOnlyNote`, reason texts |
| R6 Grades in the API | Catalyst F4, Structural S5, Style S16/S17 | `CROSS_ASSET_GRADES`, one grade per readout, exact UI strings |
| R7 Staleness | Catalyst F3, DesignCritic F5/F6 | `stale` flag (input older than 5 calendar days); job metadata 30 h |
| R8 Read range | ZO-4, Catalyst F6, DesignCritic F8, CodebaseDetails F11, Readiness N4 | `CROSS_ASSET_READ_FROM = 2011-12-26` |
| R9 Reuse helpers | ZO-2, CodebaseDetails F8 | `pearson`, `isoWeekStart`, `toWeekly`, `newYorkDate` |
| R10 Contract maps | ZO-9, Readiness M2, CodebaseDetails F2 | metadata and tables entries stated |
| R11 Phase order | Readiness M3, Readiness N4 | Phase 0 contract first |
| R12 Missing files | Readiness M5, CodebaseDetails F4/F5/F7/F12/F15 | fixtures, `record.py`, `invalid-rows.json`, `index.ts`, route-files test, viewer list, docs |
| R13 Splits | DesignCritic F3 | Sunday full refresh from 2000 |
| R14 Bad prints | DesignCritic F7 | close > 0 and range check; risk row |
| R15 Dividends and #13 | DesignCritic F9, Style S7 | price-only DBC argued as CRB-like; numeric claim narrowed |
| R16 Definitions | DesignCritic F13, Readiness M6, CodebaseDetails F10, Structural S4 | each formula, window and tie rule stated; "Unavailable when" column |
| R17 #10 peak | DesignCritic F12 | 5 calendar years, earliest date on a tie, minimum 1,000 rows |
| R18 DXY open | DesignCritic F14 | `dxyDown` uses the previous close |
| R19 Stage | ZO-8, DesignCritic F17, CodebaseDetails F18 | stage 2 |
| R20 Verification | Style S6, Readiness M9, CodebaseDetails F13 | exact commands, run since 2011-12-01 |
| R21 Hedged steps | Style S3/S4, ZO-7, Readiness N2, CodebaseDetails F6 | hedges removed |
| R22 Clock seam | Readiness M7, CodebaseDetails F14 | `setCrossAssetOptionsForTesting`; `newYorkDate` |
| R23 UI rows | Readiness M8 | UI table, refresh constant, denied state |
| R24 Structure | Structural S3/S7/S8/S11/S12/S13/S14 | architecture section, one row per series, field list, short names, acceptance criteria |
| R25 Risks table | Structural S2, DesignCritic F16/F18 | risk table with detection and mitigation; sizing |
| R26 Wording | Style S8-S22, Comprehension Nits | applied |
| R27 Existing ids | Comprehension F4, Readiness N3 | none stored today; `listSeries` check before backfill |

## CONTEST

- **DesignCritic F11 (tick isolation per series).** The fetcher checks every row against the row
  schema before printing, so a refused chunk is a contract mismatch, not a bad series. Changing the
  tick's stop-after-failure rule for one job adds risk to every job. Stated in "Ingest and series
  ownership".
- **DesignCritic F15 (six runs a night).** Skipping up-to-date series needs a state read like
  `dailyPricesState`. 19 small Yahoo requests per hour in a 5.5 h window are cheap; accepted.

## DECLINE

- **ZoomOut ZO-6 (drop #7).** The card asks for the #7 readout. The grade "not supported" is shown
  next to it.
- **CodebaseDetails F20 / Catalyst F4 (agent read key).** Declined in the other direction: no read
  key is added (AGENTS.md rule 12), so no key list changes.

## Stage 8 (intermediate zoom out)

6 findings, all PROPOSE FIX, applied: see [intermediate_zoom_out_report.md](intermediate_zoom_out_report.md).
The Sunday full refresh (R13) was replaced by a split-triggered read of one series from
2011-12-01, and the backfill starts at 2011-12-01.
