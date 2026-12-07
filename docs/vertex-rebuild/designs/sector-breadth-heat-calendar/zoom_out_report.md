# Stage 5: initial zoom out (egm-zoom-out, egm-inventive-catalyst)

Context is sufficient. The objective is clear: per-sector participation (the share of members above SMA20) shown next to the ETF-level rotation map, with honest unknowns. The design follows the project's rules: Postgres rather than JSON data paths (AGENTS.md rule 13), a research-only boundary, and docs kept in `sector-rotation.md`. It also cuts scope sensibly compared with the brief. It drops the leased run table, the separate unit/timer and the S5TW cross-check, and it hard-codes SMA20, 65 sessions and the S&P 500. The findings below are what remains against the Zoom-Out Standard, checked against the code where reuse was claimed.

## Findings

### Sector point populations are inconsistent, so "frozen, point-in-time" history is not frozen - Severity: Blocker

- **Reviewer Lens:** Skeptical Architect: Root Problem Focus and Minimalist Data Flow.
- **Affected Scope:** Data flow step e (line 104); Metric (lines 125–128); Target session and fetch range (line 141); Storage, the `backfill` rule (line 178); Open Questions, "History" row; Rollback sentence about point-in-time history.
- **Discrepancy Description:**
  - The two sides of the ratio come from different populations:
    - `members` is "active members of s *when the point is computed*" (line 125).
    - `eligible` and `above` count *every stored member-day row* for (s, d).
  - Points are recomputed "for every session that got new rows" (line 104). A new member, or one with a gap, gets a `6mo` fetch (line 141), which inserts rows for about 126 past sessions.
  - The first index change after launch therefore causes all of these:
    - (a) Every displayed past point is recomputed with today's active list. That reintroduces the survivorship drift the design says it removed.
    - (b) A removed member's old rows still count in `eligible` and `above`, while `members` no longer counts it. `eligible` can exceed `members`, and the 90% coverage gate is quietly inflated.
    - (c) The added member's past rows are flagged `backfill` (line 178), so post-launch sessions flip to "member list of <launch date> applied", which is wrong.
  - The S&P 500 changes about 20–25 times a year, so this happens within weeks of launch. Goal 2 ("a value with known coverage") is broken. Goal 4's hand check would not catch it, because it reproduces the same stored inconsistency.
- **Rationale & Recommendation:**
  - Fix this at the definition level. No new infrastructure is needed, because `first_seen_on` and `last_seen_on` already exist (line 171).
  - Define the population of (s, d) as members with `first_seen_on ≤ d ≤ last_seen_on` (or still active), and count only their rows in `eligible` and `above`.
  - Write member-day rows only for sessions on or after the member's `first_seen_on`. The exception is the one-time launch backfill.
  - The `backfill` flag then reduces to `session < launch date`. It can be derived, so the stored `backfill` columns and the "two newest sessions of that fetch" rule can be deleted.
  - Alternatively, state that points for sessions before T−1 are never recomputed. Either way, write the rule in the Metric section.

### Calendar columns come from stored data, not the NYSE calendar, so whole-session gaps vanish - Severity: Major

- **Reviewer Lens:** Skeptical Architect: Root Problem Focus and Leverage Existing.
- **Affected Scope:** Metric, the session definition (line 131); `calendar` output `sessions` (line 197); `missing` cell rule (line 209); `latestSessions(limit)` in the detailed plan.

- **Discrepancy Description:**
  - A column exists only if some sector stored a point for that date (line 131, `latestSessions`). A `missing` cell (line 209) is reachable only when another sector has a point for the same session.
  - If the scheduler or Yahoo is down for a whole session and that session is never filled, the column silently disappears. The grid shows 65 contiguous-looking sessions that span 66 or more trading days.
  - The root problem says missing data must be explicit. An absent column is a quieter form of the ambiguity the design forbids for 0%.
  - The brief (M4) recommended columns from `nyse-calendar.ts`.
- **Rationale & Recommendation:**
  - Generate the 65 columns from the NYSE calendar, ending at `asOf` or T, and mark data-less sessions `missing`.
  - Every piece needed already exists:
    - `isNyseTradingDay`, `previousNyseTradingDay` and `nyseCloseMinute` in `packages/api/src/nyse-calendar.ts`;
    - `nyseSessionsBehind` in `packages/api/src/price-freshness.ts`.
  - The planned `targetSession(now)` and `freshnessOf` (line 319) should be thin wrappers over these helpers, not new date logic.

### Technical Plan drops into code-level recipes - Severity: Nit

- **Reviewer Lens:** Skeptical Architect: Anti-Weeds (Altitude Control).
- **Affected Scope:** Membership (lines 155–161: full MediaWiki URL, the wikitext tokenizing recipe (`|-`, `||`, `{{NyseSymbol|X}}`), the symbol regex); Budget (line 147: `budgetMs − 15 000` arithmetic); The card (line 232: `color-mix(in oklab, …) at 45%`).
- **Discrepancy Description:** The architecture section mixes contract-level decisions with parser tokenization, regex literals and CSS mix percentages. Examples of contract-level decisions:
  - parse by header;
  - the gate list;
  - a budget with a stop-before-deadline margin;
  - theme-token fills.

  The tokenization, regex and CSS details belong with `parseSp500Wikitext`, `checkMembership` and the view-model in the Detailed Implementation Plan.
- **Rationale & Recommendation:** Keep the gate list and the budget contract in the Technical Plan. Move the tokenizer steps, the regex, the URL query string and the CSS percentages to items 3 and 14 of the Detailed Plan. That keeps the feature section reviewable at architecture altitude.

### A third GICS-to-ETF mapping alongside two existing ones - Severity: Nit

- **Reviewer Lens:** Skeptical Architect: Codebase Reuse.
- **Affected Scope:** Detailed Plan item 3, `GICS_TO_SECTOR_KEY` (line 315); Membership gates (line 160).
- **Discrepancy Description:** The same 11 sectors are already mapped in two places:
  - `SECTOR_ROTATION_SECTORS` (`packages/api/src/contracts/sector-rotation.ts:21`, ETF keys and display names);
  - `SECTOR_ALIASES` with `sectorEtfFor` (`packages/api/src/pick-lists/pick-list-screen.ts` lines 166–211, which already accepts the exact GICS names, for example "information technology" maps to XLK).

  A new standalone `GICS_TO_SECTOR_KEY` constant is a third copy that can drift.
- **Rationale & Recommendation:** Keep the exact-name gate (a closed list of 11 strings). Map accepted names through `sectorEtfFor`, which is safe once the exact-name gate has passed. Or add a `gics` field to `SECTOR_ROTATION_SECTORS` and derive both from it. Do not add another table.

### The "shared" Yahoo module ignores the second Yahoo chart fetcher - Severity: Nit

- **Reviewer Lens:** Skeptical Architect: Codebase Reuse and Pattern Consistency.
- **Affected Scope:** Shared Yahoo daily closes (line 224); Detailed Plan item 1.
- **Discrepancy Description:**
  - The design describes `yahoo-daily-closes.ts` as the shared path. The same `v8/finance/chart … interval=1d` fetch also exists in `packages/api/src/server/pick-lists.ts:298` (`fetchDailyOhlcv`).
  - That copy uses unadjusted OHLCV and has different live-bar handling: it fills an empty close from the quote after the session.
  - Both copies share the constants, the error mapping and the symbol normalization that the move extracts.
- **Rationale & Recommendation:** Do not merge `pick-lists` now; that would be YAGNI. Do name it in the design as a known sibling. Shape the extracted module's lower layer so `pick-lists` could adopt it later:
  - the URL builder;
  - the bounded fetch;
  - the status-carrying error.

  Do this instead of describing the extraction as "the" shared Yahoo path.

### Redundant outputs: the "Latest session" list and constant `rules` / `source` fields - Severity: Nit

- **Reviewer Lens:** Skeptical Architect: YAGNI.

- **Affected Scope:** The card, the "Latest session" list (line 235); `calendar` output `rules` and `source` (lines 203–204).
- **Discrepancy Description:**
  - Every cell already prints its number, and each cell's title carries the counts. The newest column is the text alternative the list duplicates, so the list is extra UI, view-model code (`latestRows`) and tests for information already on screen.
  - `rules` echoes compile-time constants, and `source` is the single literal `"yahoo"`. Neither varies, and the client already knows both.
- **Rationale & Recommendation:**
  - Drop the list. If accessibility is the concern, give cells an `aria-label`, which also covers touch users that native `title` misses.
  - Drop `rules` and `source` from the contract until a second value exists. The footer can state the rules from shared constants.

### The off switch has no defined home in the unit's environment - Severity: Nit

- **Reviewer Lens:** Skeptical Architect: Platform Standards and Operability Fit.
- **Affected Scope:** Off switch (line 151); Detailed Plan item 13.
- **Discrepancy Description:**
  - The unit reads only these files:
    - `/etc/vertex-autopilot/autopilot.env`, which is shared with Autopilot;
    - `agent-key.env`, through a drop-in;
    - `alert.env`, through a conditional drop-in.
  - `install.sh` manages those drop-ins conditionally, and `install.test.ts` asserts the `EnvironmentFile` directives.
  - `VERTEX_SECTOR_BREADTH=off` "in the scheduler's environment" leaves it unclear which file the operator edits. Editing the Autopilot env file to turn off a research card is the wrong placement.
- **Rationale & Recommendation:**
  - Name the file explicitly, for example a line in `/etc/vertex-sector-rotation/alert.env`, or a documented `systemctl edit` override.
  - Add it to the runbook section planned in item 18.
  - Add no new drop-in machinery.

### Manual override for quarterly rebalances creates recurring toil - Severity: Nit

- **Reviewer Lens:** Skeptical Architect: Simplicity.

- **Affected Scope:** Membership gates (line 162); override (line 165).
- **Discrepancy Description:** Each index swap counts as 2 against the "≤ 10 added plus removed" gate. Quarterly rebalances of 5 or more swaps will therefore regularly need a hand-issued `collect` call with `acceptMembershipChanges: true`. That adds an input flag, an access path and a runbook step to protect against vandalism that the row-count and exact-sector-name gates largely catch already.
- **Rationale & Recommendation:** Either:
  - count swaps rather than adds plus removes, with a threshold sized to a normal rebalance; or
  - accept a list after it has been the same Wikipedia revision on two consecutive daily fetches.

  Either removes the override parameter and the quarterly manual step.

### Point recompute rewrites history whenever membership grows - Severity: Major

- **Reviewer Lens:** Inventive Catalyst (false compromise: "rebuild points from rows" against "point-in-time history")
- **Affected Scope:** Data flow steps c and e (lines 102–104); Metric `members = active members of s when the point is computed` (line 125); Target session and fetch range, the `6mo` rule for new members (line 141); Storage, `sector_breadth_members` with `active`/`first_seen_on`/`last_seen_on` only (line 171); `backfill` rule (line 178).
- **Discrepancy Description:**
  - The design treats "points can be rebuilt from frozen rows" and "history is point-in-time from launch" as compatible. Its mechanics break the second goal:
    - A new index member triggers a `6mo` fetch. That fetch writes rows for about 126 past sessions.
    - Step e then recomputes every one of those sector points with the new member included.
    - All 65 visible cells of that sector change after the fact. This is the silent rewrite that the brief's M3 and Alternative D rejected.
  - Each such point also becomes `backfill = true`. The card footer would then label it "member list of <launch date> applied", which is false: a later list was applied.
  - The denominator `members` is read live. For a removed member, any later recompute of a past session counts its frozen row in `eligible` but excludes the member from `members`. The coverage gate and the counts become inconsistent, and `eligible ≤ members` is not constrained.
  - The brief recommended `valid_from`/`valid_to` snapshots. The design dropped them, so the denominator as of a date cannot be reconstructed.
- **Rationale & Recommendation:**
  - Resolve this with **Segmentation** into hot and sealed sessions plus a membership-as-of join:
    - Store membership intervals (`valid_from`, `valid_to` per symbol and sector).
    - Compute `members`, `eligible` and `above` for session d only over symbols that were members at d.
    - Rows a new member's `6mo` fetch writes for sessions before its `valid_from` stay stored (useful for SMA continuity) but do not count in those points.
    - Optionally seal a point once its session is older than the repair window (for example T−2), so later inserts can no longer change it.
  - Secondary liabilities:
    - a fifth table or interval columns, and a join in the point query;
    - a sealing rule that must be tested at session boundaries;
    - a sealed cell no longer picks up a late straggler row, so it can stay "low-coverage" permanently.

### Insert-once freezes the earliest, least-informed write - Severity: Major

- **Reviewer Lens:** Inventive Catalyst (false compromise: consistency by immutability against correctness of the first write)
- **Affected Scope:** Why rows are frozen (lines 133–135); Target session and fetch range (lines 139–141, "about 21 sessions, enough for SMA20 of the newest 2 sessions"); step d (line 103).

- **Discrepancy Description:**
  - First-writer-wins is accepted as the price of a consistent adjustment basis. The design does not separate two different reasons a value can be "imperfect":
    1. **Restatement:** Yahoo later rewrites adjusted closes. The design accepts this, and that is reasonable.
    2. **A data-poor first write:** the first fetch simply lacked the data. This cannot be repaired by design.
  - Case 2 occurs in two places:
    - **A short `1mo` fetch.** When a member lacks a row for T−1 but has one for T−2, the range is `1mo`. In a holiday-heavy month a calendar month can return about 20 bars, so `sma20` for T−1 is null. That null row is written insert-once and permanently removes the member from `eligible` for that session. A later `6mo` fetch cannot correct it (`ON CONFLICT DO NOTHING`).
    - **The 16:50 write of T.** T is accepted 30 minutes after the close. The vendor's daily bar may still be preliminary then. The 18:40 run cannot refine it, because the row already exists. Near the SMA threshold, this decides `above`.
- **Rationale & Recommendation:**
  - Keep immutability for adjustment consistency, but make a row's lifecycle explicit (**Beforehand Cushioning**):
    - Never persist a null `sma20` caused by the fetch window being too short; persist null only when the member's listed history is shorter than 20 sessions. Or allow a one-way upgrade from a null `sma20` to a value.
    - Mark rows for T `provisional` until the second evening run or the next session, then seal them. Recompute only the whole row from one fetch, never mixing fetches.
    - Alternatively, use `range=2mo` for gap repairs so the window always covers SMA20 for T−1 and T−2.
  - Secondary liabilities:
    - a conditional upsert instead of a pure `DO NOTHING`, with a test for each row state;
    - slightly larger payloads with `2mo`;
    - the hand check (Goal 4) must name the sealed row, not the first one.

### The Yahoo circuit breaker sees only its own 429s - Severity: Major

- **Reviewer Lens:** Inventive Catalyst (active vs passive failure handling on a shared resource)
- **Affected Scope:** Budget and throttling, circuit breaker (line 149); Future Improvements, process-wide budget (line 292); Non-Functional Requirements, Load (line 276).
- **Discrepancy Description:**
  - The brief's B3 risk was that a research card degrades alerting on the shared QuantVPS egress IP. The design resolves this only for breadth's own call.
  - Breadth stops after its own first 429. It does not observe throttling that price alerts, signal alerts, research quotes or the collect fallback have just hit in the same web process.
  - Those consumers in turn get no signal from breadth.
  - So the lowest-priority consumer can still send up to about 500 requests into an IP that is already throttled. The full fix (a process-wide budget) is deferred as if it required a token-bucket project.

- **Rationale & Recommendation:**
  - Use **Blessing in Disguise**: make any Yahoo 429 or 403 seen anywhere in the web process set a process-wide "Yahoo cool-down until" timestamp. This is one module-level variable in the new `yahoo-daily-closes.ts`, or in `fetchBoundedJson`.
  - Breadth checks it before every request and reports `throttled`. Higher-priority consumers keep their current behaviour.
  - This uses the shared-module move that the design already plans, and does not pull in the deferred token bucket.
  - Secondary liabilities:
    - Process-global state needs a test seam and a reset in tests.
    - One false-positive 403 (for example a consent wall) pauses breadth for the cool-down window.
    - It covers only one process; a scale-out would need a shared store.

### Run outcomes live only in the QuantVPS journal - Severity: Nit

- **Reviewer Lens:** Inventive Catalyst (rejected Alternative B: infrastructure cost against diagnosability)
- **Affected Scope:** Alternative B rejection (line 251); `calendar` output with `computedAt` only (line 196); `freshness` (line 208).
- **Discrepancy Description:**
  - Rejecting a separate unit and lease is well argued: insert-once makes reruns idempotent, and systemd's oneshot prevents overlap.
  - With it, though, the design also dropped the brief's M8 diagnosability. A `stale` or `pending` card cannot say whether the last run was throttled, partial, skipped for lack of time, or disabled by `VERTEX_SECTOR_BREADTH=off`.
  - The operator must SSH to read the journal.
- **Rationale & Recommendation:**
  - Use **Preliminary Action** at the cost of one row: add `last_collect_at`, `last_collect_status`, `not_reached` and `failed` to an existing singleton (for example beside `sector_breadth_membership`). Return them in `calendar` so the stale badge can show the reason.
  - No runs table, lease or unit is needed.
  - Secondary liabilities: a few columns and one extra write per call. A skipped or disabled tick never reaches the server, so "no call recorded" still has to be inferred from the timestamp's age.

### Breadth runs strictly after collect, so its window depends on IBKR pacing - Severity: Nit

- **Reviewer Lens:** Inventive Catalyst (coupling)
- **Affected Scope:** Budget and throttling, tick budget rule (line 150); Target file 12 (line 364).
- **Discrepancy Description:**

  - Breadth's time is `540 s − time already used`, so slow IBKR pacing in collect shrinks or skips breadth in both daily slots.
  - The two steps barely share a resource: collect is mostly IBKR, breadth is Yahoo.
  - In practice a skip needs collect to use more than about 480 s, and the next session's `1mo` pass repairs the gap. This is a minor coupling, not a structural flaw.
- **Rationale & Recommendation:**
  - Optional **Inversion**: start the breadth call concurrently with collect, with its own fixed 240 s client timeout. Keep chat delivery and the exit code bound to collect alone.
  - This keeps breadth within its fixed budget, so the combined run can no longer approach `TimeoutStartSec=600` the way back-to-back steps can.
  - Secondary liabilities:
    - interleaved log lines;
    - concurrent load on the web process;
    - collect's Yahoo fallback and breadth's requests overlap on the shared IP (which needs the cool-down above).
  - Keeping the serial order is defensible.

### The large-rebalance override has no automatic escape - Severity: Nit

- **Reviewer Lens:** Inventive Catalyst (false compromise: integrity gate against unattended operation)
- **Affected Scope:** Membership gates and override (lines 162–165).
- **Discrepancy Description:**
  - A real change of more than 10 symbols (a large rebalance, or a run of ticker renames, each of which counts as 2) is rejected every day until someone calls collect with `acceptMembershipChanges: true`. Meanwhile the denominators drift from the true index.
  - The design does not say whether the override bypasses only the delta gate or all gates. If it bypasses all of them, a vandalized table could be accepted.
- **Rationale & Recommendation:**
  - Use **Self-Service**:
    - Hold a gate-failing list that passes every structural gate in quarantine.
    - Promote it automatically when the same `sha256` is seen on N consecutive daily reads (for example 3).
    - Limit the manual override to the delta gate only.
  - Secondary liabilities: acceptance is delayed by N days, a quarantined list needs storage, and a slow-moving edit war could still pass.

### Areas checked with no false compromise found

- **Yahoo only (not IBKR):** this is a capacity limit, not a compromise. 6 requests per 120 s cannot serve 503 members.
- **Storing precomputed counts for the read path:** a sound use of Preliminary Action; the page reads at most 11 × 65 points.
- **The coverage threshold with explicit unknown cells:** "missing" and 0% are separated properly.
- **The off switch and the rollout order:** balanced.
