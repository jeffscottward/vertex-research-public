# Goldfish Annotated Review Report

**Target:** `docs/vertex-rebuild/designs/sector-breadth-heat-calendar/design.md` (full file, first draft of 2026-11-29)

Sources: [zoom_out_report.md](zoom_out_report.md) (Stage 5), [comprehension_report.md](comprehension_report.md) (Stage 6), [critic_report.md](critic_report.md) (Stage 7), [intermediate_zoom_out_report.md](intermediate_zoom_out_report.md) (Stage 8), [implementation_readiness_report.md](implementation_readiness_report.md) (Stage 9).

Resolution mode: Auto accept (standing owner rule 2026-11-13). Every PROPOSE FIX is applied to design.md; DECLINE items are recorded only. No CONTEST, no ESCALATE.

## Resolution themes

- **R1.** Population rule: `population(s, d)` = members of s with `first_seen_on ≤ d` (members of the first accepted list: no lower bound) and (`active` or `last_seen_on ≥ d`). `members`, `eligible` and `above` count only this population. Backfill is derived: `d < launch session` (the first accepted list's date). `eligible ≤ members` holds by construction and is asserted in tests.
- **R2.** Write rules: a member-day row is written only when the bar has a chart close (no quote fill) and SMA20 is defined; `sma20` and `above` are NOT NULL. One fixed range (`6mo`) for every fetch; `fetchRangeFor` is deleted. Rows are insert-once; the frozen-row limitation is restated, and a manual repair is a runbook SQL delete under the database owner role, after which the next run refills the rows.
- **R3.** Early-close bug fix in the shared Yahoo module: the newest bar is final once the quote time reaches that day's NYSE close (`nyseCloseMinute`), not open + 6.5 h. This also fixes sectorRotation.collect and map on early-close days (own commit, changelog line).
- **R4.** The `sector_breadth_points` table is removed. `calendar` computes the counts with one grouped query over `sector_breadth_member_days` and `sector_breadth_members` (population rule). No cache, no recompute step, no race, no advisory lock.
- **R5.** Columns come from the NYSE calendar: the 65 trading days ending at T. `asOf` = newest session where all 11 cells are `ok`. Freshness: `current` when asOf ≥ T; `pending` when T is today in New York and the time is before 19:30 (the window of the 16:50 and 18:40 runs); otherwise `stale`. Thin wrappers over `nyse-calendar.ts`.
- **R6.** `ResearchLensError` gains `status`. The shared closes function returns a typed failure kind (`throttle` for 429, 403, 3xx and non-JSON; `timeout`; `unavailable` for 5xx; `not-found`; `bad-document`). The breaker reads only that kind and trips on one `throttle` or 3 consecutive `timeout`/`unavailable`. Process-wide cool-down stays in Future Improvements.
- **R7.** Two commits: (1) pure move of `fetchDailyBars` to `server/yahoo-daily-closes.ts` with the same name, plus the status-language allowlist entry move; (2) behaviour commit: `basis` in the result, `fillFromQuote` option (default true for sector rotation, false for breadth), caller `userAgent` option, typed failure kind, early-close rule. `displayName` stays in sector-rotation.ts. `pick-lists.ts` `fetchDailyOhlcv` is named as a known sibling and not merged.
- **R8.** Tick: `now()` in the IO type (entry file passes `Date.now`); collect step computes its exit code first; breadth always runs unless `--dry-run` or `VERTEX_SECTOR_BREADTH=off`; budget `min(240 000, 540 000 − elapsed)` (540 s = TimeoutStartSec 600 − 60 s margin), skip below 60 000; `AbortSignal.timeout(budgetMs + 30 000)`; `callApi(namespace, procedure)`; Zod schema of the parsed fields; one summary line with counters (requested, fetched, failed, throttled, timeouts, notReached).
- **R9.** Membership: the daily rule reads `last_attempt_at`; `accepted` or `rejected` → next attempt on the next New York date; `failed` → retried by the next run. The change budget counts added + removed + sector moves (≤ 10). `acceptMembershipChanges: { revisionId }` bypasses only the change budget and only for that exact revision. The rejection reason holds the diff counts and up to 20 symbols. Gate claims calibrated: a small well-formed bad edit is accepted.
- **R10.** The singleton row `sector_breadth_status` holds membership fields and `last_collect_at`, `last_collect_status`, `last_collect_summary` (short text); `calendar` returns them and the stale badge shows them.
- **R11.** Card: no dash or 'unknown' text (status-language rule): a cell without a value is empty with a hatched outline and a screen-reader text ('Not enough prices: 17 of 21 members, needs 19'). Every cell has an aria-label. A 'Selected session' list with one native session picker (default newest) shows the 11 sectors' counts for that session. `rules` and `source` are dropped from the contract. Bands are half-open `[0,20)…[80,100]` with exact tokens and mix percentages; rounding `Math.round`. One footer string. Not-yet-collected state: 'No breadth data stored yet' (status role, not alert). Display names from `SECTOR_ROTATION_SECTORS`.
- **R12.** Access and exact-list files: `operator-access.ts` (`AGENT_API_KEY_READ_PROCEDURES` gains `sectorBreadth.calendar`), `handler.ts`, `agent-api-keys.test.ts`, `agent-viewer.test.ts` (`REVIEWED_READS`), `repositories.test.ts`, lab gateway and fixture, `tests/e2e/sector-rotation.spec.ts`, both status-language allowlists.
- **R13.** Spec structure and wording: Decisions section with rationale (Open Questions: None); Alternative A rewritten (rig job posting over oRPC) and Alternative F (TradingView series) added; rejections labelled 'Rejected by author' with the decision record noted as private; Risks & Mitigations table; glossary; 'signed-in operator' for web logins; one session count (65); The Problem gains the solution line and the corrected research-screen statement; resources as H2; runbook linked; ts-fenced schemas; numbers explained; calibrated claims (security, 40–130 s, gates, rollback).
- **R14.** Detailed plan completeness: phases with gate commands; full signatures and types; column tables with types, nullability and named checks, no foreign keys; guarded rollback following 0047; exact boundary-test paths in both directions; conditionals resolved; full test paths; exact commands (`pnpm db:generate --name sector_breadth`, `bun run openapi:generate`); named helpers (`researchUserAgent`, `newYorkClock`, `previousNyseTradingDay`, `isNotYetCollected`, `TableScroll`); error codes; calibrated coverage claim; hand check and browser pass conditions.
- **R15.** GICS names: `SECTOR_ROTATION_SECTORS` gains a `gics` field (exact GICS name); no third mapping constant.
- **R16.** Off switch: an operator-local `systemctl edit vertex-sector-rotation.service` override with `Environment=VERTEX_SECTOR_BREADTH=off` (not in the repository, so install.test.ts is unchanged); documented in the runbook.

## Prioritized Findings & AI Suggestions

| # | Reviewer | Severity | Finding | AI Suggestion | Resolution |
| --- | --- | --- | --- | --- | --- |
| 1 | `S5ZoomOut` | Blocker | Sector point populations are inconsistent, so "frozen, point-in-time" history is not frozen | PROPOSE FIX | Theme R1 |
| 15 | `S6Comprehension` | Blocker | Point-in-time history contradicts how points are recomputed after membership changes | PROPOSE FIX | Theme R1 |
| 28 | `S7Design` | Blocker | Insert-once rows freeze provisional or incomplete first writes, and nothing can repair them | PROPOSE FIX | PROPOSE FIX via R2 (no quote fills, no null-SMA rows, one 6mo range, runbook SQL repair); the provisional/final state machine and repair API are DECLINED (Stage 8 triage). |
| 75 | `S9Readiness` | Blocker | Status-language guard fails on the planned UI copy and on the structure-only move | PROPOSE FIX | Theme R12 |
| 91 | `S9Codebase` | Blocker | Yahoo shared closes drop the target bar on every NYSE early-close day | PROPOSE FIX | Theme R3 |
| 92 | `S9Codebase` | Blocker | Read-key access to `sectorBreadth.calendar` needs `operator-access.ts`, which is outside the file list | PROPOSE FIX | Theme R12 |
| 93 | `S9Codebase` | Blocker | Exact-list tests and a typed lab gateway break unless more files change | PROPOSE FIX | Theme R12 |
| 2 | `S5ZoomOut` | Major | Calendar columns come from stored data, not the NYSE calendar, so whole-session gaps vanish | PROPOSE FIX | Theme R5 |
| 9 | `S5Catalyst` | Major | Point recompute rewrites history whenever membership grows | PROPOSE FIX | Theme R1 |
| 10 | `S5Catalyst` | Major | Insert-once freezes the earliest, least-informed write | PROPOSE FIX | Theme R2 |
| 11 | `S5Catalyst` | Major | The Yahoo circuit breaker sees only its own 429s | PROPOSE FIX | PROPOSE FIX (widened breaker, typed failure kind); the process-wide cool-down part is DECLINED and kept in Future Improvements (Stage 8 triage: global state in a generic helper). |
| 16 | `S6Comprehension` | Major | Membership daily gate references a column that does not exist | PROPOSE FIX | Theme R9 |
| 17 | `S6Comprehension` | Major | "Structure-only move" also renames the function and changes its result type | PROPOSE FIX | Theme R7 |
| 18 | `S6Comprehension` | Major | Unclear which error carries the Yahoo HTTP status for the circuit breaker | PROPOSE FIX | Theme R6 |
| 19 | `S6Comprehension` | Major | Frozen rows with a null SMA20 can leave a cell unknown permanently | PROPOSE FIX | Theme R2 |
| 20 | `S6Comprehension` | Major | "Recomputed by hand from stored rows" holds only partly | PROPOSE FIX | Theme R13 |
| 21 | `S6Comprehension` | Major | `current` freshness does not mean the session is covered | PROPOSE FIX | Theme R5 |
| 29 | `S7Design` | Major | Early-close sessions are never written on the day: the "same rule as fetchDailyBars" drops their final bar | PROPOSE FIX | Theme R3 |
| 30 | `S7Design` | Major | Points are recomputed only for "sessions that got new rows", so an interrupted call leaves them stale for good | PROPOSE FIX | PROPOSE FIX via R4: the points table is removed; counts are computed at read time, so no stale cache or race exists. |
| 31 | `S7Design` | Major | A new member's 6-month backfill rewrites past cells and labels post-launch sessions with the wrong provenance | PROPOSE FIX | Theme R1 |
| 32 | `S7Design` | Major | The `current` freshness state and the session columns let missing data look complete | PROPOSE FIX | Theme R5 |
| 33 | `S7Design` | Major | The circuit breaker cannot see HTTP 429/403 through `fetchBoundedJson` and ignores the common throttle signatures | PROPOSE FIX | Theme R6 |
| 34 | `S7Design` | Major | Tick coupling and the client-side time limit are unspecified | PROPOSE FIX | Theme R8 |
| 35 | `S7Design` | Major | Membership gates ignore sector reassignment, and the override is unpinned | PROPOSE FIX | Theme R9 |
| 36 | `S7Design` | Major | Alternative A is rejected on a narrower premise than the real alternative, and the TradingView path is not evaluated | PROPOSE FIX | Theme R13 |
| 37 | `S7Design` | Major | The spec has no Risks & Mitigations section | PROPOSE FIX | Theme R13 |
| 38 | `S7Design` | Major | Per-cell counts are only in `title`, so they are unreachable on touch and keyboard (CUJ 4) | PROPOSE FIX | PROPOSE FIX via R11: aria-label on every cell plus a Selected session list with one session picker; popovers and a per-cell reason enum are DECLINED. |
| 44 | `S7Structural` | Major | Missing consolidated Risks & Mitigations section | PROPOSE FIX | Theme R13 |
| 45 | `S7Structural` | Major | Alternatives Considered omits the published-series path and the rejected decision options | PROPOSE FIX | Theme R13 |
| 46 | `S7Structural` | Major | Decisions and rules attributed to the owner without links; Alternative B mislabelled "by author" | PROPOSE FIX | Theme R13 |
| 54 | `S7Style` | Major | "Number in every cell" contradicts the unknown state | PROPOSE FIX | Theme R11 |
| 55 | `S7Style` | Major | Security claim "No secret is read" is false | PROPOSE FIX | Theme R13 |
| 56 | `S7Style` | Major | Unverified colour-contrast claim | PROPOSE FIX | PROPOSE FIX via R11: the claim is narrowed to the mechanism (mix at most 45%) plus one recorded manual check in light and dark; a per-palette contrast test suite is DECLINED (Stage 8). |
| 57 | `S7Style` | Major | "The gates and the last-good list cover its risks" overstates protection | PROPOSE FIX | Theme R9 |
| 58 | `S7Style` | Major | "Session" means two different things | PROPOSE FIX | Theme R13 |
| 59 | `S7Style` | Major | CUJ 5 footer text does not match the footer spec | PROPOSE FIX | Theme R11 |
| 60 | `S7Style` | Major | "Normally takes about 40 s" is an unsourced estimate used to reject Alternative B | PROPOSE FIX | Theme R13 |
| 76 | `S9Readiness` | Major | Read-key access needs `operator-access.ts`, which is not in the file list | PROPOSE FIX | Theme R12 |
| 77 | `S9Readiness` | Major | The moved Yahoo fetch cannot supply the `basis` column | PROPOSE FIX | Theme R7 |
| 78 | `S9Readiness` | Major | A `1mo` fetch can freeze null-SMA rows permanently | PROPOSE FIX | Theme R2 |
| 79 | `S9Readiness` | Major | Pure-function signatures and types are underspecified | PROPOSE FIX | Theme R14 |
| 80 | `S9Readiness` | Major | Storage schema leaves column types, foreign keys and a column name to the implementer | PROPOSE FIX | Theme R14 |
| 81 | `S9Readiness` | Major | Rollback file contradicts the repository's guarded-rollback convention | PROPOSE FIX | Theme R14 |
| 82 | `S9Readiness` | Major | Tick budget and timeout have no clock seam, no client timeout and a missing entrypoint file | PROPOSE FIX | Theme R8 |
| 83 | `S9Readiness` | Major | Off-switch location is unspecified, and unit tests forbid `Environment=` | PROPOSE FIX | Theme R16 |
| 84 | `S9Readiness` | Major | No phase partition or checkpoints | PROPOSE FIX | Theme R14 |
| 85 | `S9Readiness` | Major | Boundary test targets are ambiguous and the direction is incomplete | PROPOSE FIX | Theme R14 |
| 86 | `S9Readiness` | Major | Colour-band boundaries and fill percentages are undefined | PROPOSE FIX | Theme R11 |
| 94 | `S9Codebase` | Major | E2E sector-rotation spec fails once the card calls a 404 procedure | PROPOSE FIX | Theme R12 |
| 95 | `S9Codebase` | Major | `basis` column cannot be filled from the planned shared function | PROPOSE FIX | Theme R7 |
| 96 | `S9Codebase` | Major | Insert-once rows with null SMA20 are frozen permanently, and `1mo` can be too short | PROPOSE FIX | Theme R2 |
| 97 | `S9Codebase` | Major | Recomputing old sessions with today's membership contradicts the point-in-time claim | PROPOSE FIX | Theme R1 |
| 98 | `S9Codebase` | Major | Membership singleton has no `fetched_at`, so the once-per-day rule is ambiguous | PROPOSE FIX | Theme R9 |
| 99 | `S9Codebase` | Major | The ≤10-change gate ignores GICS sector reclassifications | PROPOSE FIX | Theme R9 |
| 100 | `S9Codebase` | Major | Schema column types, nullability and keys are not specified | PROPOSE FIX | Theme R14 |
| 101 | `S9Codebase` | Major | Tick client changes leave the clock, timeout and routing to the implementer | PROPOSE FIX | Theme R8 |
| 102 | `S9Codebase` | Major | Colour band edges, fill strengths and view-model tests are undefined | PROPOSE FIX | Theme R11 |
| 103 | `S9Codebase` | Major | The boundary test's scope and method are ambiguous | PROPOSE FIX | Theme R14 |
| 104 | `S9Codebase` | Major | No phases or checkpoints | PROPOSE FIX | Theme R14 |
| 105 | `S9Codebase` | Major | Conditional file markers and missing test paths | PROPOSE FIX | Theme R14 |
| 106 | `S9Codebase` | Major | The descriptive Wikipedia User-Agent has an existing helper, and its environment variable is not named | PROPOSE FIX | Theme R14 |
| 112 | `S9Style` | Major | Conditional file entries the repository already resolves | PROPOSE FIX | Theme R14 |
| 113 | `S9Style` | Major | "Budget rule" and "chat step" do not name defined parts | PROPOSE FIX | Theme R8 |
| 114 | `S9Style` | Major | Parameter and type names with no meaning given | PROPOSE FIX | Theme R14 |
| 119 | `S9Style` | Major | Real-data check has no pass condition | PROPOSE FIX | Theme R14 |
| 3 | `S5ZoomOut` | Nit | Technical Plan drops into code-level recipes | PROPOSE FIX | PROPOSE FIX via R13: tokenizer steps, regex and CSS percentages move to the Detailed Implementation Plan. |
| 4 | `S5ZoomOut` | Nit | A third GICS-to-ETF mapping alongside two existing ones | PROPOSE FIX | Theme R15 |
| 5 | `S5ZoomOut` | Nit | The "shared" Yahoo module ignores the second Yahoo chart fetcher | PROPOSE FIX | Theme R7 |
| 6 | `S5ZoomOut` | Nit | Redundant outputs: the "Latest session" list and constant `rules` / `source` fields | PROPOSE FIX | Theme R11 |
| 7 | `S5ZoomOut` | Nit | The off switch has no defined home in the unit's environment | PROPOSE FIX | Theme R16 |
| 8 | `S5ZoomOut` | Nit | Manual override for quarterly rebalances creates recurring toil | PROPOSE FIX | PROPOSE FIX via R9: sector moves counted, override pinned to a revision; swap counting and auto-promotion not adopted. |
| 12 | `S5Catalyst` | Nit | Run outcomes live only in the QuantVPS journal | PROPOSE FIX | Theme R10 |
| 13 | `S5Catalyst` | Nit | Breadth runs strictly after collect, so its window depends on IBKR pacing | DECLINE | DECLINE (Nit): serial order kept; Stage 8 agrees concurrency adds overlapping Yahoo load and interleaved logs. |
| 14 | `S5Catalyst` | Nit | The large-rebalance override has no automatic escape | PROPOSE FIX | PROPOSE FIX via R9 (pinned, delta-only override); quarantine with automatic promotion is DECLINED (Stage 8: build one mechanism, not both). |
| 22 | `S6Comprehension` | Nit | Unexplained times and numbers in CUJs and the budget | PROPOSE FIX | Theme R5 |
| 23 | `S6Comprehension` | Nit | Overloaded word "session" | PROPOSE FIX | Theme R13 |
| 24 | `S6Comprehension` | Nit | Project-specific terms used without definition or link | PROPOSE FIX | Theme R13 |
| 25 | `S6Comprehension` | Nit | Naming and wording drift | PROPOSE FIX | Theme R13 |
| 26 | `S6Comprehension` | Nit | Test cases and constants named without explanation | PROPOSE FIX | Theme R13 |
| 27 | `S6Comprehension` | Nit | "At least 60" against a fixed 65 sessions | PROPOSE FIX | Theme R13 |
| 39 | `S7Design` | Nit | Membership fetch tracking names a `fetched_at` column the schema does not have | PROPOSE FIX | Theme R9 |
| 40 | `S7Design` | Nit | The size estimate contradicts the row-writing rule | PROPOSE FIX | Theme R2 |
| 41 | `S7Design` | Nit | Colour band boundaries overlap, and the contrast claim is unbacked | PROPOSE FIX | Theme R11 |
| 42 | `S7Design` | Nit | Off-switch location and the no-data state are unspecified | PROPOSE FIX | Theme R11 |
| 43 | `S7Design` | Nit | The Problem statement slightly misstates existing stores | PROPOSE FIX | Theme R13 |
| 47 | `S7Structural` | Nit | "Open Questions" holds answered questions | PROPOSE FIX | Theme R13 |
| 48 | `S7Structural` | Nit | CUJ coverage gaps and text mismatches with the card specification | PROPOSE FIX | Theme R11 |
| 49 | `S7Structural` | Nit | Wording of the session count in Goal 1 | PROPOSE FIX | Theme R13 |
| 50 | `S7Structural` | Nit | "The Problem" omits the proposed-solution summary | PROPOSE FIX | Theme R13 |
| 51 | `S7Structural` | Nit | "Additional Resources" and "Future Improvements" sit under "Non-Functional Requirements" | PROPOSE FIX | Theme R13 |
| 52 | `S7Structural` | Nit | Unlinked "runbook" reference | PROPOSE FIX | Theme R13 |
| 53 | `S7Structural` | Nit | Pseudo-schema blocks mix types and prose without delimiters | PROPOSE FIX | Theme R13 |
| 61 | `S7Style` | Nit | Eligibility described as "members have prices" | PROPOSE FIX | Theme R11 |
| 62 | `S7Style` | Nit | Backfill label stated two ways | PROPOSE FIX | Theme R11 |
| 63 | `S7Style` | Nit | Freshness state names and UI text are not aligned | PROPOSE FIX | Theme R5 |
| 64 | `S7Style` | Nit | Sector display name "Technology" vs. GICS "Information Technology" | PROPOSE FIX | Theme R11 |
| 65 | `S7Style` | Nit | "Count row" / "sector point" / "point" drift | PROPOSE FIX | Theme R11 |
| 66 | `S7Style` | Nit | "Reads once per session" is imprecise | PROPOSE FIX | Theme R13 |
| 67 | `S7Style` | Nit | "Small" request is undefined | PROPOSE FIX | Theme R13 |
| 68 | `S7Style` | Nit | Two session counts in the same requirement | PROPOSE FIX | Theme R13 |
| 69 | `S7Style` | Nit | "Enough for SMA20 of the newest 2 sessions" assumes 21 bars | PROPOSE FIX | Theme R2 |
| 70 | `S7Style` | Nit | Absolute "never" claims | PROPOSE FIX | Theme R13 |
| 71 | `S7Style` | Nit | Unexplained "owner rule 13" | PROPOSE FIX | Theme R13 |
| 72 | `S7Style` | Nit | Subjective or loose phrasing in Alternatives | PROPOSE FIX | Theme R13 |
| 73 | `S7Style` | Nit | Rollback claim "rebuilt by the next run" | PROPOSE FIX | Theme R13 |
| 74 | `S7Style` | Nit | Jargon in the infographic alt text and the Problem section | PROPOSE FIX | Theme R13 |
| 87 | `S9Readiness` | Nit | Concurrent collect calls can leave stale points | PROPOSE FIX | Theme R4 |
| 88 | `S9Readiness` | Nit | Conditional "Modify if …" items and unnamed paths | PROPOSE FIX | Theme R14 |
| 89 | `S9Readiness` | Nit | Small helper and API choices left open | PROPOSE FIX | Theme R14 |
| 90 | `S9Readiness` | Nit | Early-close days show `stale` before the 16:50 run | PROPOSE FIX | Theme R3 |
| 107 | `S9Codebase` | Nit | Generator commands lack exact names | PROPOSE FIX | Theme R14 |
| 108 | `S9Codebase` | Nit | Smaller reuse opportunities | PROPOSE FIX | Theme R14 |
| 109 | `S9Codebase` | Nit | Yahoo consent redirects never trip the circuit breaker | PROPOSE FIX | Theme R6 |
| 110 | `S9Codebase` | Nit | Shared Yahoo User-Agent is labelled for sector rotation | PROPOSE FIX | Theme R7 |
| 111 | `S9Codebase` | Nit | Undefined parameters and missing operational counters | PROPOSE FIX | Theme R8 |
| 115 | `S9Style` | Nit | Test cases named with labels defined only outside the design | PROPOSE FIX | Theme R14 |
| 116 | `S9Style` | Nit | "Error map" and "the card described in the Technical Plan" are vague cross-references | PROPOSE FIX | Theme R14 |
| 117 | `S9Style` | Nit | "Additive" OpenAPI change is stated as fact | PROPOSE FIX | Theme R14 |
| 118 | `S9Style` | Nit | Coverage target includes files it cannot apply to | PROPOSE FIX | Theme R14 |
| 120 | `S9Style` | Nit | Browser check uses an unexplained host name and has no pass criteria | PROPOSE FIX | Theme R14 |
| 121 | `S9Style` | Nit | Inconsistent entry template | PROPOSE FIX | Theme R14 |
| 122 | `S9Style` | Nit | Wording that slows reading | PROPOSE FIX | Theme R14 |
| 123 | `S9Style` | Nit | Wording to keep | DECLINE | DECLINE: the finding lists wording to keep; no change needed. |

Counts: 121 PROPOSE FIX, 2 DECLINE, 0 CONTEST, 0 ESCALATE (of 123 findings).
