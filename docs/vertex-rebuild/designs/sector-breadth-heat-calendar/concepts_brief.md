# Sector breadth heat calendar: concept brief

- **Author:** Jeff Ward
- **Date:** 2026-11-29
- **Mode:** EGM BRAINSTORM. This is a concept brief. It changes no production code.

## Overview

The concept adds a card called "Breadth heat calendar" to `/sector-rotation`. These files are involved:

- the page `apps/web/src/app/(portal)/sector-rotation/`;
- the components `apps/web/src/components/portal/sector-rotation-*`;
- the docs file `docs/vertex-rebuild/sector-rotation.md`.

The card is a grid of 11 GICS sectors by trading sessions, with at least 60 sessions. Each cell holds one value: the share of the sector's S&P 500 members whose adjusted daily close is above their own 20-session simple moving average (SMA20).

How a cell looks:

- Colour: red or orange when low, grey in the middle, green when high.
- The number is printed in the cell.
- The card has a legend and shows the data date.
- When data is missing or stale, the cell shows an unknown state. It is never shown as 0%.

The data path as proposed:

1. The QuantVPS sector-rotation scheduler calls a new oRPC write procedure after its collect step. The scheduler runs on weekdays at 16:50 and 18:40 New York time.
2. The procedure reads S&P 500 membership and GICS sectors from the Wikipedia constituents table through the MediaWiki API (503 rows, 11 sectors).
3. It reads about 6 months of Yahoo daily closes for each member. Only Yahoo is used, because IBKR history allows just 6 requests per 120 s.
4. It stores members, closes and per-sector daily points in new Postgres tables, through Drizzle repositories.
5. A new read procedure feeds the card.

This is a research display only. It has no order, arming, risk or trading-engine path.

## Reviewer Status

| Reviewer | Role title | Status |
| --- | --- | --- |
| `egm-design` | Skeptical Design Critic Brainstormer | completed |
| `egm-codebase-details` | Observability & SRE Brainstormer | completed |
| `egm-zoom-out` | Skeptical Architect Brainstormer | completed |
| `egm-comprehension` | UX & Ergonomics Brainstormer | completed |
| `egm-implementation-readiness` | Migration & Rollout Brainstormer | completed |
| `egm-structural` | Maintainability Brainstormer | completed |
| `egm-inventive-catalyst` | Inventive Catalyst Brainstormer | completed |

How the lenses ran:

- **No subagents.** This harness does not allow them. The spawn attempt was refused at preflight with "spawns disabled for this agent".
- **One model call per lens.** Each lens ran as a separate call with no tools and no history (`completion`, tier `slow`). The system prompt was the lens's persona file from the EGM `agents/` directory, and the mode was `BRAINSTORM`. All seven calls returned a report, so none needed a retry.
- **Shared evidence.** The lenses had no tools, so the synthesizer first read the repository and checked the live Wikipedia table. Every lens got the same 14 verified facts, E1 to E14, listed in [Appendix A](#appendix-a-evidence-given-to-every-lens).
- **Checking.** The synthesizer checked the lens claims against the code and infrastructure. Seven claims were assumptions or were wrong. They are settled in [Synthesizer corrections](#synthesizer-corrections).
- **Raw reports.** The raw reports were kept outside the repository, and were temporary.

## Analysis

All seven lenses returned findings. After merging and removing duplicates, there are 3 Blockers, 10 Majors and 4 Nits.

| Severity | Count | Findings |
| --- | --- | --- |
| 🔴 Blocker | 3 | B1 to B3 |
| 🟡 Major | 10 | M1 to M10 |
| 🟢 Nit | 4 | N1 to N4 |

All seven lenses agree on one point. The card itself is sound and cheap: 660 cells, about 11 × 60. The data path as proposed is the problem, for three reasons:

- It shares a scheduler run that has no time to spare.
- It refetches every member twice a day, from an IP that trading-adjacent alerts also use.
- It does not define what a cell means when only some members have data.

The [recommended concept shape](#recommended-concept-shape) below resolves all three Blockers. It keeps the user-facing concept unchanged.

## Prioritized Findings (Blockers -> Major -> Nits)

### B1. The breadth fetch does not fit in the sector-rotation run - Severity: Blocker

- **Reviewer Lens:** all seven
- **Affected Scope:** Data path step "called by the existing QuantVPS sector-rotation scheduler after its collect step"; `infra/sector-rotation/quant-vps/vertex-sector-rotation.service`; `scripts/sector-rotation/tick.ts`
- **Discrepancy Description:**
  - The unit is a oneshot with `TimeoutStartSec=600`.
  - Collect can already spend its 400 s IBKR budget (`COLLECT_IBKR_BUDGET_MS`, `packages/api/src/server/sector-rotation.ts:349`). Then, if any IBKR read fails, it falls back to Yahoo for all 12 symbols.
  - 503 Yahoo fetches at concurrency 4 take about 40 to 130 s on a normal day. In the worst case, with 10 s timeouts, they take about 21 minutes.
  - If systemd kills the unit, the work in flight stops. That includes posting the undelivered alert lines and `recordChatDelivery`.
  - The tick exits 1 on any response that is not JSON or has the wrong shape. A breadth failure would therefore show up as "sector rotation failed", which points the operator at the wrong subsystem.
  - The reverse also happens: a collect failure would silently skip breadth.
- **Rationale & Recommendation:**
  - Separate breadth from collect, from alert delivery and from the tick's exit code.
  - Follow the research-screen run pattern (`packages/api/src/server/research-screen.ts`):
    - a run row with a lease;
    - a time budget for each call, well under the unit timeout (for example 240 s);
    - a deadline for each session;
    - the states `running`, `partial`, `completed`, `failed` and `interrupted`;
    - members not reached go first in the next call.
  - Preferred: give breadth its own systemd unit and timer, for example `vertex-sector-breadth.{service,timer}`, that ticks every 10 minutes from about 17:00 to 19:30 ET on weekdays. Each tick does what fits in its budget. The lease prevents overlap. Retries come from the next tick.
  - Acceptable fallback: a separate step in the same tick that runs strictly after alert delivery. It must have its own client timeout and its own log line, and its outcome must never change the exit code for collect.

### B2. "Share of members" has no denominator or coverage rule - Severity: Blocker

- **Reviewer Lens:** `egm-codebase-details` (Blocker); `egm-design`, `egm-comprehension`, `egm-structural`, `egm-implementation-readiness`, `egm-inventive-catalyst`, `egm-zoom-out` (Major)
- **Affected Scope:** Concept display contract: "share of the sector's S&P 500 members …", "unknown state when data is missing or stale (never shown as 0%)"
- **Discrepancy Description:**
  - The concept covers two extremes: everything missing, and stale data. It says nothing about partial data, which is the common failure. Partial data comes from:
    - Yahoo errors and timeouts for some symbols;
    - new members with fewer than 20 closes;
    - a run that hit its deadline.
  - Sectors are small. On 2026-11-29, Energy had 21 members, Communication Services 22 and Materials 24 (see [Appendix B](#appendix-b-membership-measured-2026-11-29)). In Energy, each member moves the cell by about 4.8 percentage points.
  - Two cells can then look the same and mean different things. "12 of 21 above" and "12 of 14 fetched above" both print as a confident number.
  - A stored percentage alone cannot tell "0 of 21 above", which is a real 0%, from "0 eligible". The "never 0%" rule then depends on UI convention alone.
  - The counting unit is undefined. Communication Services includes three dual-class pairs: GOOGL/GOOG, FOXA/FOX and NWSA/NWS. Counting tickers gives 22 members; counting companies gives 19.
- **Rationale & Recommendation:**
  - Store counts, not a ratio. Each sector-session point holds:
    - `members` (the members in the snapshot);
    - `eligible` (members with at least 20 valid closes ending on that session);
    - `above` (members whose close is strictly above the SMA20);
    - `state`, one of `ok`, `low-coverage` or `missing`.
  - Derive the percentage when the point is read.
  - Set a coverage threshold in the doc, for example `eligible ≥ 90 % of members`. Below it, the cell is unknown, with a reason.
  - The read contract returns `status` plus a reason code. It never returns a bare nullable number.
  - The tooltip shows the counts, for example "12 of 20 eligible (21 members)".
  - Pick the counting unit and state it in the UI and the docs. The lenses split: ticker (simplest, and matches `INDEX:S5TW`) or company (one vote per company, primary class). **Owner decision; see [Open decisions](#open-decisions-for-the-owner).**
  - A close equal to its SMA20 counts as not above. Write that rule down.

### B3. Two full refetches a day load a Yahoo IP that trading-adjacent alerts share - Severity: Blocker

- **Reviewer Lens:** `egm-design` (Blocker); `egm-codebase-details`, `egm-zoom-out`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`, `egm-comprehension` (Major)
- **Affected Scope:** Data path "about 6 months of Yahoo daily closes per member", both scheduler slots
- **Discrepancy Description:**
  - Two full 6-month passes are about 1,006 chart requests per weekday. Each returns about 126 bars, and only one of them is new.
  - The web app runs on QuantVPS (`infra/quant-vps/web/vertex-web.service`, see [C1](#synthesizer-corrections)). It makes these requests from the same egress IP as several existing consumers:
    - the sector-rotation Yahoo fallback;
    - price alerts and signal alerts;
    - research-screen quotes;
    - `options-chain-yahoo`;
    - market news.
  - The intake check was 30 parallel requests, all HTTP 200. That is one burst, not evidence that the sustained daily volume is safe.
  - If Yahoo throttles the IP with a 429 or a consent wall, a research-only card degrades alerting.
  - There is no shared Yahoo limiter today. Each consumer calls `fetchBoundedJson` directly.
- **Rationale & Recommendation:**
  - Backfill once with `range=6mo`.
  - After that, do one daily pass with a short range. `range=1mo` gives about 21 sessions, which is enough for that day's SMA20 from a single fetch. See [M1](#m1-adjusted-closes-are-restated-backwards-so-stored-closes-drift---severity-major) for why this also removes the adjustment drift.
  - Later ticks in the evening window refetch only the members still missing that session.
  - Add a circuit breaker for each run: on the first 429 or 403, or after a few 5xx or non-JSON replies in a row, stop and mark the run `partial`. Do not retry until the next tick.
  - Keep concurrency at 4 or lower, and halve it after a 429.
  - Add a server-side kill switch, for example `VERTEX_SECTOR_BREADTH_ENABLED`, that stops fetching without a redeploy.
  - Record request counts and a status histogram on the run row, so quota drift is visible.
  - A process-wide Yahoo token bucket with per-consumer priority is the long-term fix, but it is outside this card's scope. Record it as a follow-up.

### M1. Adjusted closes are restated backwards, so stored closes drift - Severity: Major

- **Reviewer Lens:** `egm-design`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`, `egm-zoom-out`
- **Affected Scope:** "stores members, closes and per-sector daily points in new Postgres tables"
- **Discrepancy Description:**
  - Yahoo rewrites `adjclose` for every earlier bar when a member pays a dividend or splits. Among about 500 members, that happens every week.
  - Suppose stored closes are merged with new fetches by upsert. Then an SMA20 window can mix adjustment bases. A split would flip one member for up to 20 sessions.
  - Collect's rule is "adjclose or close, never mixed" (`fetchDailyBars`, `sector-rotation.ts:173`). That rule holds within one fetch only, not across stored runs.
  - Storing the full close series also adds a fourth close store, after `market_bars`, `market_daily_points` and `research_screen_bars`, and only this card would read it.
- **Rationale & Recommendation:** The lenses offered three resolutions:
  - (a) Store no closes. Compute each member's above/below result from one fetch, and persist only sector points. This was the `egm-zoom-out` resolution.
  - (b) Store closes, and replace each member's whole window atomically when an overlap check finds a restatement. This was the `egm-inventive-catalyst` and `egm-implementation-readiness` resolution.
  - (c) The synthesis: store one row per member and session, computed from one fetch, and never a raw close series. The row holds `symbol`, `session`, `sector`, `close`, `sma20`, `above`, `basis`, `fetched_at` and `run_id`.

  Option (c) is recommended, because:
  - Each row is internally consistent, since it comes from one fetch.
  - The sector points can be rebuilt from these rows.
  - A later tick can repair one missing member without refetching the others.
  - Rows from earlier sessions are frozen, so later restatements never touch them.
  - The size is about 503 rows a day, or about 126k a year. Prune after one year if wanted.

  The cost of (c): a correction Yahoo makes after the evening window does not reach earlier sessions. For a 60-session research display, that is acceptable.

### M2. The Wikipedia membership parse needs acceptance gates and provenance - Severity: Major

- **Reviewer Lens:** all seven
- **Affected Scope:** "reads S&P 500 membership with GICS sectors from the Wikipedia constituents table"
- **Discrepancy Description:**
  - The table is community-edited. Vandalism, an edit in progress, or a change to the layout can reshape every sector without any error being raised.
  - The wikitext is irregular even today. In the EMCOR row, the `||` that separates cells comes right after the name on the same line. A simple line-based parse of revision 1384572480 found 502 rows, not 503 (see [C6](#synthesizer-corrections)).
  - No Wikipedia client exists in the repository.
  - `sectorEtfFor` (`packages/api/src/pick-lists/pick-list-screen.ts:200`) maps loosely ("tech", "finance", "consumer cyclical"). That is right for a screen, but too permissive to validate membership.
- **Rationale & Recommendation:**
  - Parse by header name, not by column position. Read the `Symbol` and `GICS Sector` columns from the header row.
  - Accept a new snapshot only if all of these hold:
    - 495 to 510 rows;
    - exactly the 11 exact GICS sector names, each of which maps through `sectorEtfFor`;
    - no duplicate tickers after normalization;
    - at most a few adds or removes against the stored snapshot (for example 5 or fewer). A larger quarterly rebalance needs a stated override.
  - If any gate fails, keep the last good snapshot and show "Membership as of `<date>`".
  - Record the MediaWiki `revid`, the fetch time and a sha256 of the parsed rows. This follows the `source_sha256` convention.
  - Log a diff of adds, removes and sector changes.
  - Fetch membership at most once a day.
  - Send the request through `fetchBoundedJson` with the descriptive User-Agent, as the MediaWiki API policy asks.
  - Normalize tickers with collect's rule (`.` and `/` become `-`), so `BRK.B` and `BF.B` become `BRK-B` and `BF-B`.
  - Keep the source behind a narrow membership adapter. The SPDR or iShares holdings files are possible later replacements; they have not been checked.

### M3. Today's membership applied to past sessions adds survivorship bias - Severity: Major

- **Reviewer Lens:** `egm-design`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-inventive-catalyst`, `egm-comprehension`, `egm-structural`
- **Affected Scope:** The at least 60 historical sessions
- **Discrepancy Description:**
  - Wikipedia lists only the current constituents. The backfilled sessions therefore count members that were added later, often strong stocks, and leave out members that were removed, often weak ones.
  - If the history is recomputed on every run, past cells also change silently whenever the membership changes.
- **Rationale & Recommendation:**
  - Store membership snapshots with `valid_from` and `valid_to`, starting at launch.
  - Freeze each member-session row (M1) and each sector point when it is computed.
  - The result: from launch onward, history is point-in-time at no extra fetch cost. About 60 sessions after launch, the whole window is point-in-time.
  - Mark the backfilled sessions "current-membership approximation" in the tooltip or legend and in the docs.

### M4. Data date, stale and pending states are not defined against the NYSE calendar - Severity: Major

- **Reviewer Lens:** `egm-codebase-details`, `egm-comprehension`, `egm-design`, `egm-implementation-readiness`, `egm-zoom-out`, `egm-structural`, `egm-inventive-catalyst`
- **Affected Scope:** "the data date, and an unknown state when data is missing or stale"
- **Discrepancy Description:** The concept leaves several questions open:
  - Between 16:00 and the first run, is today's missing column "stale" or "pending"?
  - Are holidays and weekends columns?
  - Does a session fetched for only part of the members count as the data date?
  - How does the card show that the scheduler has stopped?
- **Rationale & Recommendation:**
  - Columns are NYSE sessions only, from `packages/api/src/nyse-calendar.ts`.
  - The data date is the newest session whose sector points are all `ok` or final.
  - Stale is `nyseSessionsBehind(dataDate, expectedSession) ≥ 1` after the evening window closes. Use `packages/api/src/price-freshness.ts`. Its 06:00 SLA cutoff is too lenient for this card, so the card needs its own expected-session rule: today's session after 19:30 ET.
  - Before then, the card shows the prior session with "today pending".
  - The card header shows:
    - the data date;
    - the time of the last successful run;
    - the scheduler state (`running`, `late` or `silent`) from the age of the last tick, as research-screen does.
  - On a failed read refresh, keep the last good data and show the inline message, as `breadth-90-card.tsx` does.
  - With no rows at all, show "No breadth data yet". It is an explicit unknown, not an empty grid.
  - Card-level state (current, stale, partial) is separate from cell-level unknowns.

### M5. The colour scale, the unknown cell and the grey middle band collide - Severity: Major

- **Reviewer Lens:** `egm-comprehension`, `egm-inventive-catalyst`, `egm-structural`, `egm-design`, `egm-implementation-readiness`, `egm-zoom-out`
- **Affected Scope:** "colour cell (red/orange low, grey middle, green high) plus a numeric value", legend, unknown state
- **Discrepancy Description:**
  - A 50% cell and an unknown cell would both look grey. That brings back the ambiguity the concept forbids for 0%.
  - The bands have no stated breakpoints.
  - Hard-coded colours break the light and dark themes and the ten palettes.
  - The grid is 60 columns of numbers, so it needs horizontal scroll, a fixed sector column and cell text that keeps its contrast on saturated cells.
  - Red against green alone fails colour-blind readers. The printed number helps only if it stays legible.
- **Rationale & Recommendation:**
  - Build the scale from theme tokens with `color-mix`, as `apps/web/src/features/options-heatmap/view-model.ts:135` does:
    - `--color-destructive` for low;
    - `--color-warning` for low-middle (the token exists; see [C2](#synthesizer-corrections));
    - a neutral for the middle;
    - `--color-success` for high.
  - Put the band thresholds in one constant that both the cells and the legend read. Suggested bands: 0–20, 20–40, 40–60, 60–80 and 80–100.
  - Show unknown through a different visual channel: a hatched or outlined cell with "—" and an `aria-label` such as "unknown: 14 of 21 eligible".
  - Render the grid as a `<table>`. Sectors are row headers, in the existing workspace order. Sessions are column headers, newest at the right.
  - Put the colour and state logic in a pure view-model under `apps/web/src/features/`, with unit tests, like the other heatmaps.

### M6. The procedure names, access, contract and generated surfaces are unspecified - Severity: Major

- **Reviewer Lens:** `egm-comprehension`, `egm-implementation-readiness`, `egm-design`, `egm-structural`, `egm-codebase-details`, `egm-zoom-out`
- **Affected Scope:** "a new oRPC procedure", "a new read procedure"
- **Discrepancy Description:**
  - Access is listed procedure by procedure in `packages/api/src/server/handler.ts` and tested in `packages/api/src/agent-api-keys.test.ts`.
  - `packages/api/openapi.json` is generated.
  - If any of these is missed, a test fails, or a write procedure is reachable with the wrong key scope.
  - If a browser session could call the write procedure, it could trigger 503 outside fetches.
- **Rationale & Recommendation:**
  - Choose the namespace and record the choice. One option is `sectorRotation.collectBreadth` and `sectorRotation.breadth`; another is a sibling contract such as `sectorBreadth.tick` and `.get`.
  - The write procedure uses `requireOperator` and accepts the agent write key only. Sessions get `FORBIDDEN`. This mirrors `collect`.
  - The read procedure accepts a session or a read or write key, which mirrors `snapshot`.
  - The read response has these fields:
    - `dataDate` and `sessions[]`;
    - for each sector, cells of `{status, reason?, pct?, above, eligible, members}`;
    - `membershipAsOf` and `membershipRevid`;
    - `lastRun {at, state, fetched, failed}`;
    - `scheduler`;
    - `source`.
  - Update `handler.ts`, `agent-api-keys.test.ts` and `openapi.json` in the same change. The change is additive only, and no existing procedure's shape changes.

### M7. Duplicating the Yahoo close logic and growing the 830-line files - Severity: Major

- **Reviewer Lens:** `egm-zoom-out`, `egm-structural`, `egm-implementation-readiness`
- **Affected Scope:** New server, contract, repository and component code
- **Discrepancy Description:**
  - `fetchDailyBars` in `packages/api/src/server/sector-rotation.ts` already does the hard parts:
    - a bounded fetch;
    - the choice between adjclose and close;
    - dropping the live bar;
    - symbol encoding.
  - A second copy would drift from it.
  - The server file is 834 lines and the workspace is 831 lines.
  - The concept is display-only, but nothing stops a future strategy filter or alert from importing breadth.
- **Rationale & Recommendation:**
  - Move a shared "Yahoo daily closes for a symbol and range" function out of `sector-rotation.ts` and call it from both paths.
  - Add new modules:
    - pure math, `packages/api/src/sector-breadth.ts`, with tests;
    - the server module, `packages/api/src/server/sector-breadth.ts`;
    - the repository, `packages/db/src/server/sector-breadth.ts`;
    - the card, `sector-rotation-breadth-calendar.tsx` (proposed name; built as `apps/web/src/components/portal/sector-rotation/sector-breadth-calendar.tsx`), behind an error boundary so a breadth failure cannot break the rotation map;
    - a view-model under `apps/web/src/features/`.
  - Add a test that fails if the strategy DSL, the sector-quadrant series or the alerts import the breadth modules.
  - Hard-code SMA20 and 60 sessions. Add no configuration knobs until someone asks for one.

### M8. Breadth runs cannot be seen or diagnosed - Severity: Major

- **Reviewer Lens:** `egm-codebase-details`, `egm-design`, `egm-comprehension`
- **Affected Scope:** Run and operations (not specified in the concept)
- **Discrepancy Description:** At 3 AM the symptom would be "the calendar is a day behind". Nothing would show whether the run was slow, was killed, was throttled, used a rejected membership, or never started.
- **Rationale & Recommendation:**
  - Add a `sector_breadth_runs` row. It holds:
    - the state and the session;
    - start and end times;
    - requests sent and a status histogram;
    - the count of 429 responses, timeouts and bytes;
    - the symbols that failed, by name;
    - the membership `revid`, and whether it was accepted or rejected;
    - the sectors below the coverage threshold.
  - The tick prints one structured summary line and never prints the key.
  - The card shows specific reasons, for example "Prices for 471 of 503 members" or "Membership source failed on `<date>`; using list from `<date>`".
  - Optional: post one line through the existing chat route after two `failed` or `partial` sessions in a row.
  - The price-freshness monitor covers OpenBB tables only (`OPENBB_FRESHNESS_TABLES`). Registering breadth there would mean extending it, so leave that as a later choice.
  - Add a runbook section covering:
    - forcing a rerun;
    - the kill switch;
    - pinning a membership snapshot;
    - the rollback order.

### M9. Rollout and rollback order, and version skew - Severity: Major

- **Reviewer Lens:** `egm-implementation-readiness`, `egm-structural`, `egm-design`, `egm-codebase-details`
- **Affected Scope:** Migration, deploy, QuantVPS install
- **Discrepancy Description:**
  - A new tick bundle can call a procedure that the deployed web app does not have yet, and a rolled-back web app can meet a new tick.
  - The latest migration is `0106`, and parallel worktrees can collide on `0107`.
  - The existing grants are `SELECT, INSERT, UPDATE` only, so pruning or replacing rows needs `DELETE`.
  - The rollback in `sector-rotation.md` does not cover breadth.
- **Rationale & Recommendation:**
  - Use one additive migration whose number is assigned at merge time. It needs a `packages/db/rollback/NNNN_*.down.sql` that drops only the breadth tables.
  - Grant `vertex_research` the least privilege it needs. Include `DELETE` only if pruning is kept.
  - Deploy in this order: migration, then web, then the QuantVPS unit or bundle. Roll back in the reverse order.
  - The tick or unit treats a 404 or a reply with the wrong shape as a logged no-op for breadth.
  - Add the new unit to `install.sh` and `install.test.ts`, with `SOURCE_SHA` and `*.prev`.
  - State in the docs that all breadth data can be rebuilt: dropping it loses at most the point-in-time history that has built up.

### M10. Check for a published series first, and use S5TW as a cross-check - Severity: Major

- **Reviewer Lens:** `egm-zoom-out` (Major), `egm-inventive-catalyst`, `egm-structural`, `egm-design` (cross-check)
- **Affected Scope:** The whole data path
- **Discrepancy Description:**
  - The repository already reads TradingView's public websocket, for Breadth-90.
  - TradingView publishes `INDEX:S5TW`, the percentage of S&P 500 stocks above their 20-day average, for the whole index.
  - Whether a per-sector equivalent exists is unverified. If one does, the feature shrinks to a client plus a card.
- **Rationale & Recommendation:**
  - Before building, do a time-boxed intake check for per-sector "% above 20-day" symbols on the TradingView path.
  - If none exist, keep the planned pipeline. Also compute the whole-index share from the same member rows and compare it with `S5TW` for each session.
  - A gap larger than a loose tolerance marks the session `unverified` in the run row. The check is advisory, not gating.

### N1. The name clashes with Breadth-90, and "calendar" means sessions here - Severity: Nit

- **Reviewer Lens:** `egm-comprehension`
- **Affected Scope:** Card title
- **Discrepancy Description:**
  - "Breadth" already names the Breadth-90 NYSE up-volume card on `/markets`, which is a different metric from a different source.
  - "Calendar" suggests calendar days, but the columns are trading sessions.
- **Rationale & Recommendation:**
  - Put the metric in the title, for example "Sector breadth: % of members above 20-day average".
  - Name the window and the data date in the subtitle.
  - Use one term everywhere: either "20-session" or "20-day".

### N2. The source line and the footnote - Severity: Nit

- **Reviewer Lens:** `egm-comprehension`, `egm-design`
- **Affected Scope:** Card footer, docs
- **Discrepancy Description:** The concept does not say how the card names its sources or its membership basis.
- **Rationale & Recommendation:**
  - Show "Yahoo daily adjusted closes; membership: Wikipedia S&P 500 list, revision `<revid>` of `<date>`, current constituents applied to backfilled sessions".
  - Add "Research only" in the same style as the rest of the page.

### N3. Keep the docs in one place - Severity: Nit

- **Reviewer Lens:** `egm-zoom-out`, `egm-structural`, `egm-implementation-readiness`
- **Affected Scope:** `docs/vertex-rebuild/sector-rotation.md`
- **Discrepancy Description:** A new standalone doc would split the material on one page.
- **Rationale & Recommendation:** Add one "Sector breadth" section to the existing doc. It should cover:
  - the formula and the coverage rule;
  - the source and its gates;
  - the scheduler and budget;
  - the procedures and access, also added as rows in the access table;
  - the parts table rows;
  - the rollback.

### N4. Early-close days only affect runs before 16:00 - Severity: Nit

- **Reviewer Lens:** `egm-design` (raised as Major; downgraded, see [C3](#synthesizer-corrections))
- **Affected Scope:** Dropping the live bar
- **Discrepancy Description:**
  - Collect drops the newest bar while `quoted < opened + 6.5 h`.
  - On a 13:00 early close, the final bar is dropped until 16:00 New York time and kept after that.
  - The evening runs are not affected. A manual run between 13:00 and 16:00 shows the previous session as newest, which errs on the safe side.
- **Rationale & Recommendation:**
  - Reuse the rule as it is.
  - Add a test for an early-close day to the shared Yahoo function.

## Synthesizer corrections

- **C1. The web app's egress IP.**
  - The question: `egm-inventive-catalyst` asked whether the web app runs on QuantVPS, because the Yahoo intake check ran from there.
  - Verified: it does. `infra/quant-vps/web/vertex-web.service` runs the web app on QuantVPS, behind Caddy (`infra/quant-vps/web/Caddyfile`, `reverse_proxy 127.0.0.1:3450`).
  - So the intake test used the production egress IP, and the shared-IP risk in B3 is real.
- **C2. An orange token exists.**
  - The assumption: `egm-comprehension` assumed there was no orange theme token.
  - The correction: `--color-warning` exists. `flow-liquidity-heatmap-panel.tsx` and `flow-hedging-pressure-panel.tsx` use it. The concept's red, orange, grey and green scale can be built from theme tokens.
- **C3. Early-close days.**
  - The claim: `egm-design` said dropping the live bar "is wrong on half days".
  - The correction: the rule is `quoted < opened + 6.5 h`, so on an early close it keeps the final bar from 16:00 New York time. The 16:50 and 18:40 runs are not affected. This is downgraded to N4.
- **C4. Proxy timeouts.**
  - The assumption: several lenses assumed a proxy or request timeout could cut off a long HTTPS call.
  - What the files show:
    - The Caddyfile sets no `reverse_proxy` timeout.
    - Collect already holds one HTTPS call for about 3 minutes in normal operation (12 IBKR symbols at about 175 to 190 s).
  - The limit that binds is the unit's `TimeoutStartSec=600` (B1). The time budget per call in B1 still keeps each request short.
- **C5. Sector sizes.**
  - The assumption: the lenses estimated sector sizes, for example "Real Estate and Materials about 20–30".
  - Measured: Energy 21, Communication Services 22, Materials 24, Real Estate 30, Utilities 31, Consumer Staples 33, Consumer Discretionary 47, Health Care 60, Information Technology 76, Financials 76, Industrials 82. See [Appendix B](#appendix-b-membership-measured-2026-11-29).
- **C6. The row count.**
  - The intake found 503 rows. A simple line-split parse made during this brief found 502, because the EMCOR row puts its `||` cell separator inline.
  - This is evidence for the header-based, gated parse in M2, not a change to the count.
- **C7. The freshness monitor.**
  - The suggestion: `egm-codebase-details` suggested registering the breadth points with the existing price-freshness monitor.
  - The constraint: that monitor is typed to `OPENBB_FRESHNESS_TABLES`, so registering breadth would mean extending it. Its expected-session cutoff is 06:00 New York time, which is too lenient for an evening card.
  - The recommendation: reuse `nyseSessionsBehind` only (M4), and treat the monitor as optional (M8).

## Inventive contradictions and the Ideal Final Result

The concept involves real contradictions. These are the false compromises it accepts:

| Contradiction | Accepted compromise in the concept | Resolution pattern | Cost |
| --- | --- | --- | --- |
| Covering the whole universe vs a bounded scheduler run | All 503 fetched inside the 600 s collect unit | **Extraction** (own unit) + **Segmentation** (leased, time-budgeted, resumable run) | One more unit, a runs table, `partial` days |
| Freshness vs the shared Yahoo budget | Full 6-month refetch twice a day | **Preliminary Action** (one backfill, then `range=1mo` once a day, repairs only for missing members) + **Dynamics** (concurrency drops after a 429, circuit breaker) | Run length varies; a throttled day stays `partial` |
| Cheap storage vs retroactive adjustment | A stored close series that drifts on dividends and splits | **Cheap Dispensables** (frozen rows per member and session from one fetch; sector points rebuilt from them) | Corrections after the evening window do not reach past sessions |
| A full grid vs honest cells | Percentages with no coverage | **Beforehand Cushioning** (counts plus a coverage threshold; last good data kept on failure) | More unknown cells on bad days |
| A free source vs integrity | An unvalidated Wikipedia parse | **Beforehand Cushioning** (acceptance gates, last good snapshot) + **Intermediary** (membership adapter) | Large rebalances need an override |
| A simple history vs point-in-time history | Today's members applied backwards forever | **Preliminary Action** (snapshots from launch; frozen points) | The backfill window carries a label |
| Self-computed values vs no external check | Nothing checks the numbers | **Blessing in Disguise** (whole-index share compared with `INDEX:S5TW`) | A soft TradingView dependency; a loose tolerance |

No false compromise was found in the choice of "Yahoo only, not IBKR". At 6 requests per 120 s, reading 503 members from IBKR would take about 2.8 hours per pass.

**Ideal Final Result:**

- Breadth runs as its own short, leased job that has a time budget and is isolated from sector-rotation alerts.
- On a normal day it fetches each member once, with a small payload. It pauses itself under throttling.
- It writes frozen rows per member and session, and sector points that carry coverage counts.
- It accepts membership only through gates.
- It flags its own errors against `S5TW`.
- Every cell is either a value with known coverage or an explicit unknown.

## Recommended concept shape

These changes resolve B1 to B3 and do not change the user-facing concept.

1. **Scheduling.**
   - Breadth gets its own QuantVPS unit and timer, `vertex-sector-breadth`, that ticks every 10 minutes from about 17:00 to 19:30 ET on NYSE sessions.
   - Each tick calls the write procedure, and each call stops after a budget of about 240 s.
   - Collect, its alerts and its exit code do not change.
2. **Fetching.**
   - Backfill once with `range=6mo`. After that, fetch each member once per session with `range=1mo`. Later ticks fetch only the members still missing.
   - Use the shared Yahoo close function moved out of collect.
   - Keep concurrency at 4 or lower, with a circuit breaker and a kill switch.
3. **Membership.**
   - Fetch Wikipedia at most once a day, parse by header, and accept only through the gates.
   - Store snapshots with `revid`, sha256, `valid_from` and `valid_to`.
4. **Storage.** One additive migration with these tables:
   - `sector_breadth_members`, for membership snapshots;
   - `sector_breadth_member_days`, one frozen row per member and session;
   - `sector_breadth_points`, holding `sector`, `session`, `members`, `eligible`, `above`, `state` and `run_id`;
   - `sector_breadth_runs`.
5. **Reading.**
   - One read procedure, with access like `snapshot`, returns the 660 precomputed cells with status, counts and freshness.
   - The card is its own component and view-model, built from theme-token colours, with a distinct unknown style and a `<table>`.
6. **Docs.** One new section in `sector-rotation.md`, plus rows in the access and parts tables and the rollback.

## Open decisions for the owner

1. **Counting unit.** Choose one ticker, one vote (22 in Communication Services) or one company, one vote (19). The lenses split.
2. **Coverage threshold.** Is it `eligible ≥ 90 %` of members, or a different rule?
3. **Scheduling.** Choose the separate unit and timer (recommended) or a step after alert delivery in the existing tick.
4. **Point-in-time history.** Freeze past points and store membership snapshots (recommended), or recompute the whole window each run with current membership (simpler, but drifts).
5. **Intake check.** Should a time-boxed check for per-sector breadth series on TradingView come before the build (M10)?

## Appendix A: evidence given to every lens

- **E1.** Sector rotation's existing parts:
  - The contract is `packages/api/src/contracts/sector-rotation.ts`, with the procedures `map`, `collect`, `recordChatDelivery` and `snapshot`.
  - The math is in `packages/api/src/sector-rotation.ts` and the server in `packages/api/src/server/sector-rotation.ts` (834 lines).
  - The tables are `sector_rotation_points`, with key `timeframe,symbol,date`, and `sector_rotation_alerts`. Migration `0047` created them.
  - The page is `apps/web/src/app/(portal)/sector-rotation/page.tsx`. It renders `SectorRotationWorkspace` (831 lines) and uses the `sector-rotation-client.ts` gateway.
- **E2.** How collect reads prices:
  - It reads the Yahoo chart endpoint `v8/finance/chart/<SYM>?range=5y&interval=1d` through `fetchBoundedJson` (10 s, 4 MiB, no redirects, descriptive User-Agent), 4 at a time.
  - It uses adjclose, otherwise close, and never mixes them.
  - It drops the live bar.
  - It replaces `.` and `/` with `-` in symbols.
  - Scheduled runs try IBKR first, at 6 requests per 120 s with a 400 s budget, and use Yahoo for all symbols if any IBKR read fails.
- **E3.** The QuantVPS unit `vertex-sector-rotation.service` is a oneshot with `TimeoutStartSec=600`. Its timer runs Mon–Fri at 16:50 and 18:40 America/New_York.
  - The tick calls collect, posts the undelivered alert lines, then calls `recordChatDelivery`.
  - It exits 1 when a response is not JSON or has the wrong shape.
  - `install.sh` and `install.test.ts` handle installation, with `SOURCE_SHA` and `*.prev` for rollback.
- **E4.** Every sector-rotation procedure uses `requireOperator`.
  - `collect` accepts the write key only, `map` a session only, and `snapshot` a session or a key.
  - Access is listed in `handler.ts` and tested in `agent-api-keys.test.ts`, and `openapi.json` is generated.
- **E5.** No S&P 500 or GICS data is stored, and no Wikipedia client exists. `sectorEtfFor` (`packages/api/src/pick-lists/pick-list-screen.ts`) maps GICS names and aliases to the SPDR ETFs.
- **E6.** No closes of individual stocks are stored. These are the existing close stores, and the reason each does not fit:
  - `market_bar_series` and `market_bars` hold backtest OHLCV, with a sha256 and `bar_count ≥ 2`.
  - `market_daily_series` and `market_daily_points` allow `kind` etf, future, index or derived only, and require `source_sha256`.
  - `research_screen_bars` holds the catalog's IBKR bars only.
- **E7.** The research-screen pattern:
  - A 5-minute timer starts `researchScreen.tick`.
  - Each run is claimed with a lease, works within a budget per tick and has a 25-minute deadline.
  - The run states are `running`, `completed`, `partial`, `failed` and `interrupted`. Items not reached go first in the next run.
  - The page shows the scheduler as `running`, `late` or `silent`.
- **E8.** Breadth-90 reads the NYSE up-volume signal from the TradingView websocket, with WSJ as fallback.
  - Its card on `/markets` keeps the last good data and shows an inline message when a refresh fails.
  - TradingView publishes `INDEX:S5TW` for the whole index.
- **E9.** The options-heatmap view-model uses a diverging `color-mix` of theme tokens. Several heatmap panels follow it.
- **E10.** `nyse-calendar.ts` provides `isNyseTradingDay`, `nyseHolidays` and `nyseCloseMinute`. `price-freshness.ts` provides `nyseSessionsBehind`.
- **E11.** The latest migration is `0106`, and each migration has a `*.down.sql`. The grants are `SELECT, INSERT, UPDATE`. Parallel worktrees can collide on migration numbers.
- **E12.** Intake:
  - Wikipedia gave 503 rows in 11 sectors, including the dual classes GOOGL/GOOG, FOXA/FOX and NWSA/NWS.
  - Yahoo answered 30 parallel requests from QuantVPS, all with HTTP 200.
  - Other Yahoo consumers use the same IP.
- **E13.** The sizes:
  - 60 sessions need at least 79 sessions of closes, and 6 months is about 126.
  - A full fetch is about 63k closes.
  - The grid is 660 cells.
  - Two runs a day are about 1,006 requests.
  - A run takes about 40–130 s normally and about 21 minutes in the worst case.
- **E14.** `docs/vertex-rebuild/sector-rotation.md` (147 lines) has these sections: formula, parts, data path, access, alerts, strategy filter, scheduler, QuantVPS and rollback.

## Appendix B: membership measured 2026-11-29

MediaWiki API `action=parse`, page "List of S&P 500 companies", revision 1384572480. The table header is `Symbol | Security | GICS Sector | GICS Sub-Industry | Headquarters Location | Date added | CIK | Founded`.

| GICS sector | SPDR ETF | Tickers |
| --- | --- | --- |
| Energy | XLE | 21 |
| Communication Services | XLC | 22 (19 companies) |
| Materials | XLB | 24 |
| Real Estate | XLRE | 30 |
| Utilities | XLU | 31 |
| Consumer Staples | XLP | 33 |
| Consumer Discretionary | XLY | 47 |
| Health Care | XLV | 60 |
| Information Technology | XLK | 76 |
| Financials | XLF | 76 |
| Industrials | XLI | 82 (83 with the EMCOR row that the simple parse missed) |

- Tickers with a dot are `BRK.B` and `BF.B`. Collect's rule turns them into `BRK-B` and `BF-B`.
- The dual-class pairs are GOOGL/GOOG, FOXA/FOX and NWSA/NWS, all in Communication Services.
