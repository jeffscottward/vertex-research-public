# Stage 7: critic review (egm-design, egm-structural, egm-style)

## Design Critic Goldfish: Stage 7 critic review of design.md lines 1–296

**Mode:** REVIEW. **Standard:** `resources/document_standards/feature-spec-standard.md`. **Inputs:** `concepts_brief.md`, `sector-rotation.md`, and the repository code.

**Verdict:** Not ready. I found 1 Blocker, 10 Majors and 5 Nits.

- The Blocker is the insert-once storage. A defective or provisional first write becomes permanent, and the design has no way to repair it.
- One Major is a missing section the standard requires (Risks & Mitigations).
- One Major is an alternative that was rejected on a narrower premise than the real one (Alternative A).
- Several Majors are places where the design inherits a wrong assumption from the brief.

## Claims I checked in the repo and found accurate

- `TimeoutStartSec=600` in the unit file.
- `COLLECT_IBKR_BUDGET_MS = 400_000`.
- `fetchDailyBars` sits in `packages/api/src/server/sector-rotation.ts` (lines 137–203, a closure over `options.fetch`).
- `isNyseTradingDay` and `nyseCloseMinute` exist in `nyse-calendar.ts`.
- `fetchBoundedJson` is exported from `research-lenses.ts`.
- Rule 13 is in `AGENTS.md`.
- The route paths follow `/sector-rotation/...`.
- `SECTOR_ROTATION_SECTORS` names "Technology" for XLK.
- The latest migration is `0106`.
- The `"Rotation map"` panel is in `sector-rotation-workspace.tsx:754`.
- The options-heatmap `color-mix` is at `view-model.ts:146`.

---

### Insert-once rows freeze provisional or incomplete first writes, and nothing can repair them - Severity: Blocker

- **Reviewer Lens:** Design Critic (assumptions and failure modes)
- **Affected Scope:** "Why rows are frozen" (L107–109); "Target session and fetch range" (L111–117); Storage (L159–160, L164); `packages/api/src/server/sector-rotation.ts` lines 184–193
- **Discrepancy Description:**
  - **The 16:50 run can freeze a provisional close.** `fetchDailyBars` fills an empty newest close with `meta.regularMarketPrice` ("Yahoo leaves its close empty for some hours after the session", L184–193). A 16:50 run can therefore store a quote, not the final adjusted close, and the row is insert-once.
  - **The 18:40 run can no longer correct bars.** Per `sector-rotation.md` and the timer comment, the 18:40 run exists "to pick up late or corrected bars". Under this design the 18:40 run can only fill missing members.
  - **The design understates the exposure.** It says only corrections "after the evening runs" are lost (L109). In fact any correction after the *first* write of a row is lost.
  - **Contradiction:** the Metric section says closes are "never mixed" (L94). Filling the newest bar with a raw quote next to an `adjclose` history does mix them on that row, and the design does not mention it.
  - **"`1mo` (about 21 sessions, enough for SMA20 of the newest 2 sessions)" is unbacked.** Example: on 2026-03-02, one month back is 2026-02-02, which gives 20 sessions because of Presidents' Day. When a member is missing T−1 but has T−2, the `1mo` fetch writes a T−1 row with `sma20 = null`. Insert-once then excludes that member from `eligible` for that session forever, and the sector cell can drop below the coverage rule for good.
  - **There is no repair path.**
    - The migration grants no `DELETE` (L167).
    - `collect` has no "refetch session X" option.
    - Rollback is "drop all four tables", which destroys the point-in-time history the design exists to build.
- **Rationale & Recommendation:**
  - Define a row as *provisional* until the last evening slot. One way: store `final = false` when the close came from `regularMarketPrice` or the run is before 18:40, and allow exactly one overwrite from a later same-session fetch.
  - Never insert a null-SMA row when the null comes from a fetch range that was too short. Only a member's genuinely short history should produce null. Also widen the steady-state range (for example `2mo`) so T−1 always has 20 prior closes.
  - Add an operator repair path: a write-key `collect` option that refetches named symbols for named sessions. Grant the narrow write it needs, or document a SQL runbook step.
  - Restate the frozen-data limitation accurately in the design.

### Early-close sessions are never written on the day: the "same rule as fetchDailyBars" drops their final bar - Severity: Major

- **Reviewer Lens:** Design Critic (faulty assumption inherited from brief C3/N4)
- **Affected Scope:** L113, L116; Freshness (L210); `packages/api/src/server/sector-rotation.ts` lines 188–192
- **Discrepancy Description:**
  - The drop rule is `quoted < opened + 6.5 h`. Here `quoted` is `meta.regularMarketTime`: the time of the last *regular* trade, not the wall clock.
  - The repo fixture `yahoo-AAPL.json` confirms this: `regularMarketTime` is 2026-10-13 16:00:01 ET for a bar that opened at 09:30.

  - On a 13:00 early close, `quoted` stays near 13:00, which is below 09:30 + 6.5 h (16:00) in every run that day. The final bar is therefore dropped at 16:50 *and* at 18:40.
  - Brief C3 ("keeps the final bar from 16:00") is wrong, and the design repeats it. Meanwhile the design's own `T` uses `nyseCloseMinute` (13:30 threshold), so every member is due and none can be filled.
  - **Effect:**
    - Black Friday and Christmas Eve sessions are missing all evening.
    - `freshness` turns `stale` at 16:30, because the pending window is "3 hours after T's close threshold" = 13:30 + 3 h.
    - For the Friday after Thanksgiving, the card stays stale all weekend until Monday's `1mo` fetch backfills the row.
- **Rationale & Recommendation:**
  - In the shared `yahoo-daily-closes.ts`, make the drop rule use the session's actual close (`nyseCloseMinute`), not a fixed 6.5 h.
  - Add an early-close fixture test.
  - Anchor `pending` to the scheduler slots (for example "until 19:30 ET") instead of to close + 3 h.

### Points are recomputed only for "sessions that got new rows", so an interrupted call leaves them stale for good - Severity: Major

- **Reviewer Lens:** Design Critic (durability, consistency)
- **Affected Scope:** Data flow steps d–e (L72–73); Storage `sector_breadth_points` (L161); Alternative B rejection (L253–255)
- **Discrepancy Description:**
  - Rows (step d) and points (step e) are written separately. If the call dies between them (a web deploy or restart mid-request, a DB error, or a client abort), the rows exist but the points do not.
  - On the next run the member is no longer due (it has a row for T), so no new rows arrive and the points are never rebuilt. The cell stays `missing` or `low-coverage` indefinitely.
  - **Race:** two overlapping `collect` calls can upsert points from different snapshots of the rows, and the older count can win. Overlap can come from a manual `acceptMembershipChanges` call or a `Persistent=true` catch-up next to a timer slot. There is no lease (Non-Goal L37) and no transaction boundary is stated.
  - Alternative B was rejected because "insert-once rows give the same recovery". That holds for rows, not for points.
- **Rationale & Recommendation:**
  - Write the rows and their points in one transaction.
  - Or, better, recompute all 11 × 65 window points on every call (about 715 grouped counts, trivially cheap), and recompute idempotently from rows only.
  - Use an advisory lock (`pg_try_advisory_xact_lock`) to serialize `collect`. This adds no table or unit.

### A new member's 6-month backfill rewrites past cells and labels post-launch sessions with the wrong provenance - Severity: Major

- **Reviewer Lens:** Design Critic (logical consistency with Goals and Alternative D)
- **Affected Scope:** Fetch range (L114); `backfill` semantics (L166); Metric `members` (L98); Footer (L232); Alternative D (L266–271)
- **Discrepancy Description:**
  - Take a symbol added to the index after launch. It has no recent rows, so it gets a `6mo` fetch. That fetch inserts rows for ~100 sessions *before it joined the index*, and step e then recomputes those historical points.
  - This silently changes past cells after a membership change, which is exactly the defect used to reject Alternative D. It also breaks the "point-in-time history" promise (Decision table L52).
  - **Mislabelled sessions:** those rows (and any gap refill older than the fetch's two newest sessions) get `backfill = true`. The card then says "member list of <launch date> applied" for sessions after launch, which is false.
  - **Denominator mismatch:**
    - `members` is "active members when the point is computed", while `eligible` counts *all* rows for (s, d), including rows of since-removed members.
    - So `eligible > members` is possible, and the listed check constraints (L165) do not forbid it.
  - **Goal 4 cannot be met for past sessions:**
    - The hand check from stored rows needs a session's `members`.
    - The `sector_breadth_members` table keeps only `first_seen_on`/`last_seen_on`, not dated snapshots.
    - Brief M3 recommended `valid_from`/`valid_to`.
- **Rationale & Recommendation:**
  - Write member-day rows only for sessions on or after the member's `first_seen_on`, except during the launch backfill.
  - Define `members` and `eligible` over the same population: the membership valid on session d, from dated membership rows.
  - Add `eligible ≤ members` as a check constraint.
  - Store `backfill` as a launch-only fact (session < launch session), not as "older than this fetch's newest two".

### The `current` freshness state and the session columns let missing data look complete - Severity: Major

- **Reviewer Lens:** Design Critic (core requirement: "missing data must never look like 0%" or like a confident result)
- **Affected Scope:** Problem bullet 4 (L24); Goal 3 (L30); `calendar` contract (L183–197, L210–211); CUJ 1 and CUJ 3
- **Discrepancy Description:**
  - **`current` is too easy to reach.** `asOf` = "newest session with *any* point", and `current` = `asOf ≥ T`. A single low-coverage point in one sector marks the whole card "current, data through D", even if 10 sectors are missing. Brief M4 asked that the data date be the newest session where *all* sectors are `ok`/final, and the design dropped that.
  - **The column source is undefined.** `sessions: date[]` does not say where it comes from. If it is derived from stored points (the only data the procedure reads), a session with no points at all disappears from the grid instead of showing a column of unknown cells. The timeline compresses silently. CUJ 3 only avoids this because D is the newest session.

- **Rationale & Recommendation:**
  - Generate the 65 columns from the NYSE calendar (`isNyseTradingDay`) ending at `T`, so a day without points renders as `missing`.
  - Define `asOf` as the newest session where every sector is `ok`, or report a separate partial state, for example `current (partial: 3 sectors unknown)`.
  - Add a CUJ for "a hole in the middle of the window".

### The circuit breaker cannot see HTTP 429/403 through `fetchBoundedJson` and ignores the common throttle signatures - Severity: Major

- **Reviewer Lens:** Design Critic (assumption about an existing component; shared-IP risk from brief B3)
- **Affected Scope:** Budget and throttling (L122); Shared Yahoo daily closes (L214–216); `research-lenses.ts:97–149`
- **Discrepancy Description:**
  - `fetchBoundedJson` maps every non-200 status other than 404/502/503/504 to `UPSTREAM_ERROR` with a string message.
  - `fetchDailyBars` passes on only `reason: lens.message`. The status code is therefore not available to the breaker except by parsing strings.
  - Yahoo's throttle and consent behaviours (302 to a consent page with `redirect: "manual"`, 200 with HTML, timeouts) arrive as "unexpected content type", HTTP 302, or "request timed out". None of these trip a 429/403-only breaker.
  - A sustained bad run then spends the whole 240 s budget hammering the IP that price alerts, signal alerts, research-screen quotes and options chains share (brief B3/C1).
  - The design also says the move of `fetchDailyBars` is "structure-only". Exposing the status, and the `basis` (adjclose vs close) that the storage table needs, both change its return type.
- **Rationale & Recommendation:**
  - Return a typed failure `{ status?, kind: "throttle" | "timeout" | "not-json" | ... }` from the shared function. State that this is a behaviour change, not structure-only.
  - Trip the breaker on 429/403, 3xx, non-JSON, or N consecutive timeouts or 5xx. Brief B3 recommended exactly this; the design narrowed it without saying why.

### Tick coupling and the client-side time limit are unspecified - Severity: Major

- **Reviewer Lens:** Design Critic (failure modes; Goal 5 "never changes … exit code")
- **Affected Scope:** Data flow steps 1–2 (L69–70); Budget (L123); `scripts/sector-rotation/tick.ts` lines 233–252
- **Discrepancy Description:**
  - **When collect fails:** `runSectorRotationTick` throws on any collect or chat failure and returns 1. The design does not say whether breadth still runs when step 1 fails (a collect outage, or a chat post failure). Brief B1 flagged "a collect failure would silently skip breadth".
  - **No client timeout:** the server budget does not bound the HTTP call. It excludes the membership fetch (up to 10 s), in-flight requests, row inserts, point recompute and Caddy/Node queuing, and the tick's `callApi` has no timeout today.
  - **Result:** a hung DB or server lets systemd kill the unit at 600 s. The *unit* then fails, which is what operators and monitoring see, violating "never changes the result or exit code of the sector-rotation collect" in substance.

- **Rationale & Recommendation:**
  - State that breadth runs whenever time remains, regardless of step 1's outcome.
  - Give the breadth call an `AbortSignal.timeout(budget + margin)` that fits inside 600 s.
  - Catch and log every breadth error, including abort, as a no-op line.
  - Add a test that a hanging breadth endpoint leaves the exit code and duration within limits.

### Membership gates ignore sector reassignment, and the override is unpinned - Severity: Major

- **Reviewer Lens:** Design Critic (security and integrity of an untrusted community-edited source)
- **Affected Scope:** Membership gates and override (L140–148)
- **Discrepancy Description:**
  - **Sector changes are ungated.** The change gate counts only "added plus removed symbols". An edit that moves 100 existing symbols between sectors passes every gate: 503 rows, 11 names, unique symbols, 0 adds or removes. It would silently reshape every cell from then on.
  - **The override is unpinned.**
    - `acceptMembershipChanges: true` does not say which gates it bypasses.
    - It does not pin the revision the operator reviewed, so a vandal edit between review and call is accepted.
    - No diff of adds, removes and sector moves is stored or logged for the operator to review, although brief M2 asked for one.
- **Rationale & Recommendation:**
  - Count sector reassignments in the change budget (or give them their own small cap).
  - Store and log the diff with the rejection.
  - Make the override take `expectedRevisionId` (or the sha256) and bypass only the change-count gate.

### Alternative A is rejected on a narrower premise than the real alternative, and the TradingView path is not evaluated - Severity: Major

- **Reviewer Lens:** Standard compliance (Alternatives Rule)
- **Affected Scope:** Alternatives Considered (L238–245); Non-Goals (L41); Open Questions (L53)
- **Discrepancy Description:**
  - **Alternative A:**

    - Rule 13 (AGENTS.md:45) forbids JSON data *files*. It explicitly allows "collectors … write through an endpoint".
    - The viable alternative is therefore: the rig rotation-matrix job, which already reads Yahoo daily closes for about 2,898 names each evening (`research-lenses.md:36,55`), posts per-member above/below rows through a write procedure.
    - "Nasdaq sectors" is irrelevant if membership still comes from Wikipedia.
    - This option moves the 503 daily requests off the QuantVPS egress IP that alerting shares (brief B3), which is the main unmitigated risk.
    - It is rejected without weighing that trade-off.
  - **TradingView:**
    - A published per-sector series would shrink the feature to a client plus a card (brief M10). It is deferred by an owner decision that is not linked: "decision records in the job channel", "owner Discord message (private)".
    - The standard forbids attributing a rejection to a maintainer without a link. Alternative B is labelled "Rejected by author", although the brief lists scheduling as an owner decision.
- **Rationale & Recommendation:**
  - Rewrite Alternative A as "rig job posts rows via oRPC" and compare egress IP, coupling and freshness concretely.
  - Add a "TradingView per-sector series" alternative with a concrete reason for deferral.
  - Link the decision records, or restate the rejections on technical grounds alone.

### The spec has no Risks & Mitigations section - Severity: Major

- **Reviewer Lens:** Standard compliance (Risks & Limits)
- **Affected Scope:** Whole feature range; Non-Functional Requirements (L281–287)
- **Discrepancy Description:**
  - The standard requires failure modes, security implications, scalability limits and their mitigations to be called out explicitly. The design spreads partial mitigations across sections and omits several risks:
    - shared-IP throttling that degrades price and signal alerts (only "future improvement" L295);
    - Wikipedia vandalism that passes the gates;
    - permanent frozen errors;
    - Yahoo data holes inside an SMA window (the SMA silently spans 21+ sessions);
    - stale-membership drift when the override is not run after a rebalance;
    - long-request exposure to web deploys.
  - Observability: rejecting the runs table (Alternative B) leaves the reason for a stale or partial day only in QuantVPS journal logs. The card cannot distinguish "throttled", "skipped (no time left)" and "never ran" (brief M8). "Normally takes about 40 s" (L253) also understates the brief's 40–130 s measurement.

- **Rationale & Recommendation:**
  - Add a Risks & Mitigations table: risk → likelihood and impact → mitigation → residual risk.
  - Persist the last `collect` outcome (status, throttled, notReached, skipped reason) in the existing singleton row, so the card can state why it is stale without a fifth table.

### Per-cell counts are only in `title`, so they are unreachable on touch and keyboard (CUJ 4) - Severity: Major

- **Reviewer Lens:** Design Critic (Goal 2: "explicit unknown with its reason and counts")
- **Affected Scope:** The card: Cell, Latest-session list (L224–231); CUJ 1, CUJ 2, CUJ 4
- **Discrepancy Description:**
  - **Touch:** native `title` never shows on touch screens. CUJ 4 is a phone, and CUJ 1 and CUJ 2 rely on hover text.
  - **Keyboard and screen readers:** cells are not focusable. `title` is not reliably announced (brief M5 asked for an `aria-label`).
  - **Older sessions:** the text alternative covers only `asOf`, so on mobile the counts and the unknown reason for every older cell are not available.
  - **No reason field:** the cell contract has only `status`. A cell cannot say *why* it is unknown (Yahoo failure vs a new member under 20 closes vs a skipped run).
- **Rationale & Recommendation:**
  - Use an `aria-label` on each cell.
  - Make cells focusable or tappable with a popover (or tap to select, with the details row shown below the grid).
  - Add a reason code to `missing`/`low-coverage` cells.

### Membership fetch tracking names a `fetched_at` column the schema does not have - Severity: Nit

- **Reviewer Lens:** Internal consistency
- **Affected Scope:** L136 vs the Storage table (L159)
- **Discrepancy Description:** "When the stored `fetched_at` is on an earlier New York date". The singleton has `accepted_at` and `last_attempt_at` but no `fetched_at`. It is unclear whether a failed 16:50 fetch is retried at 18:40.
- **Rationale & Recommendation:** Name the exact column, and state the retry rule after a failed or rejected attempt.

### The size estimate contradicts the row-writing rule - Severity: Nit

- **Reviewer Lens:** Internal consistency

- **Affected Scope:** L168 vs L72, L160
- **Discrepancy Description:** Rows are written "for every session of that one fetch", including those with null `sma20`. 503 × ~126 sessions ≈ 63k rows, not 54k; 54k matches only SMA-valid sessions.
- **Rationale & Recommendation:** State whether null-SMA rows are stored, and fix the figure.

### Colour band boundaries overlap, and the contrast claim is unbacked - Severity: Nit

- **Reviewer Lens:** Design Critic
- **Affected Scope:** Colour bands (L226)
- **Discrepancy Description:**
  - "0–20, 20–40, …" does not say which band 20, 40, 60 or 80 belongs to.
  - "45% or less so the foreground text keeps its contrast … every palette" is asserted without a measurement.
  - `round()` semantics (half-up vs banker's) also matter for the hand check in Goal 4.
- **Rationale & Recommendation:** Use half-open intervals `[0,20)…[80,100]`, specify the rounding, and add a contrast test across the palettes.

### Off-switch location and the no-data state are unspecified - Severity: Nit

- **Reviewer Lens:** Operability
- **Affected Scope:** L125; L210
- **Discrepancy Description:**
  - **Off switch:** `VERTEX_SECTOR_BREADTH=off` "in the scheduler's environment". The only environment files are `autopilot.env` (shared with Autopilot), `agent-key.env` and `alert.env`, and `install.sh` manages the drop-ins. The switch also does not stop a manual or agent call to `collect`.
  - **No data yet:** `NOT_FOUND` before the first run has no specified card rendering. Brief M4 asked for an explicit "No breadth data yet" rather than a generic error with retry.
- **Rationale & Recommendation:** Name the file or drop-in, consider a server-side switch, and add the empty state to the card spec.

### The Problem statement slightly misstates existing stores - Severity: Nit

- **Reviewer Lens:** Accuracy
- **Affected Scope:** L22
- **Discrepancy Description:**

  - "The research screen holds catalog reports only" is wrong: `research_screen_bars` (schema/research-screen.ts:217) stores IBKR bars.
  - The rig rotation-matrix job already pulls Yahoo closes for the S&P 500 names nightly. That is relevant to Alternative A.
- **Rationale & Recommendation:** Correct the bullet and cross-reference the rig job.

## Structural Goldfish: Stage 7 critic review of `design.md`, lines 1–296, against `feature-spec-standard.md`

The document follows the EGM `design_doc.md` template closely. All template sections appear in the template's order with the correct H1/H2 levels, every CUJ uses Given/When/Then, and every alternative has Pros, Cons and Reason for Rejection. I found no broken tables, unclosed code blocks or broken relative links. The two relative links (`../../sector-rotation.md`, `concepts_brief.md`), the infographic and every code path cited in the range exist.

The gaps are against the Feature Spec Standard's Risks & Limits section, its Alternatives Rule, and its rule against attributing decisions to a maintainer without a link.

### Missing consolidated Risks & Mitigations section - Severity: Major

- **Reviewer Lens:** Structural (Feature Spec Standard → "Risks & Limits", "Requirements: Risks & Mitigations")
- **Affected Scope:** The whole of lines 1–296. Risk content is spread across "Why rows are frozen" (133–135), "Budget and throttling" (145–151), "Membership" (153–165) and "Non-Functional Requirements" (273–279).
- **Discrepancy Description:**
  - The standard requires the spec to state its failure modes, security implications and scalability limits, together with how each is mitigated. The document has no section a reader can audit for that.
  - The mitigations are there (circuit breaker, gates, last-good list, budget, off switch), but the risks they answer are never named. The main example is the shared QuantVPS Yahoo egress IP: if breadth gets that IP throttled, price and signal alerts suffer. That is concept brief Blocker B3. Lines 145–151 describe the breaker without stating this risk.
  - Several failure modes have no stated mitigation or acceptance:
    - The membership churn gate (line 163) counts only added and removed symbols. A vandalized edit that moves existing symbols to other sectors passes every gate.
    - `members` means "active members of s when the point is computed" (line 125), and points are recomputed for touched sessions (line 107). A later run can therefore change the denominator of a past point, which undercuts "frozen" history.
    - A run's `partial` or `throttled` outcome is not persisted. Only the log line and the collect output carry it (line 251), so the card cannot say why a session is behind. This is the brief's M8.
    - The design depends on Yahoo's unofficial chart endpoint, and its availability and terms of use are not discussed.
- **Rationale & Recommendation:** Add an H2 "Risks & Mitigations" after "Alternatives Considered" or inside "Non-Functional Requirements". Use a table with columns Risk | Failure mode | Mitigation | Residual or accepted. Move the scattered risk statements into it, and add the four items above.

### Alternatives Considered omits the published-series path and the rejected decision options - Severity: Major

- **Reviewer Lens:** Structural (Feature Spec Standard → "The Alternatives Rule")
- **Affected Scope:** "Alternatives Considered" (239–269), the "Open Questions" decision table (45–55) and "Non-Goals" (42).
- **Discrepancy Description:**
  - **Published series.** The predecessor brief's M10 and its owner decision 5 name a viable cheaper design: read a published per-sector "% above 20-day" series over the existing TradingView path, which could shrink the feature to "a client plus a card". The design dismisses it only as a Non-Goal (line 42) and a Future Improvement (line 291). There are no pros, cons or concrete rejection rationale, and it is not stated whether the intake check was done.
  - **Decision table.** The table at lines 47–55 records five decisions but gives no rationale and no rejected counterpart for most of them:

    - The counting unit: one company, one vote (19 in Communication Services) versus one ticker (22).
    - The coverage threshold: 90% versus another rule.
    - The rejected scheduling option appears as Alternative B, but the other decisions have no alternative entry.
  - The standard fails a spec that proposes a path "without proving that other viable designs were considered and rejected for specific, documented reasons."
- **Rationale & Recommendation:**
  - Add "Alternative F: Read a published per-sector breadth series (TradingView)" with Pros, Cons and a concrete rejection reason. Include the intake-check result if one exists, or say plainly that it was not checked.
  - Add a "Rationale" column to the decision table, or add short alternatives for the counting unit and the coverage threshold that name the trade-off.

### Decisions and rules attributed to the owner without links; Alternative B mislabelled "by author" - Severity: Major

- **Reviewer Lens:** Structural (Feature Spec Standard → Alternatives Rule: "must not attribute a rejection to a maintainer without linking their issue, discussion, or PR"; Link Compliance)
- **Affected Scope:**
  - Line 21: "owner Discord message (private)".
  - Line 47: "posted as decision records in the job channel".
  - Line 244: "owner rule 13".
  - Line 251: Alternative B, "Rejected by author".
- **Discrepancy Description:**
  - The decision table attributes five decisions to the owner, and the scheduling decision is what rejects the brief's recommended separate unit and timer. None of these decisions links to its record.
  - Alternative B is labelled "Rejected by author", but line 52 shows the scheduling choice was an owner-type decision. The attribution is inconsistent either way.
  - "Owner rule 13" is AGENTS.md rule 13, "No JSON data files" (AGENTS.md line 45). It is not linked, so a fresh reader cannot verify it.
- **Rationale & Recommendation:**
  - Link the decision records, or a non-private copy of them, from the "Open Questions" table.
  - Label Alternative B consistently with the decision table and link the record behind it.
  - Change "owner rule 13" to `[AGENTS.md rule 13](../../../../AGENTS.md)` or quote the rule.
  - If the Discord source must stay private, say so once and point to the public decision record instead.

### "Open Questions" holds answered questions - Severity: Nit

- **Reviewer Lens:** Structural (template conformance)
- **Affected Scope:** Lines 45–55.
- **Discrepancy Description:** The section opens with "None." and then shows a five-row table of resolved decisions. The template says to remove answered questions, so the heading contradicts its content.
- **Rationale & Recommendation:** Keep "Open Questions: None." Move the table to a "Decisions" H2 or H3, for example under "The Problem" or before "Technical Plan", ideally carrying the rationale column requested above.

### CUJ coverage gaps and text mismatches with the card specification - Severity: Nit

- **Reviewer Lens:** Structural (internal consistency between CUJs, Goals and Technical Plan)
- **Affected Scope:** CUJs 1–5 (57–87), Goal 3 (31), "The card" (226–237).
- **Discrepancy Description:**
  - Goal 3 names three freshness states. The CUJs show `current` (CUJ 1) and `stale` (CUJ 3) but never `pending`.
  - No CUJ covers the backfill label or the operator's quarterly-rebalance override (`acceptMembershipChanges`, line 165).
  - CUJ 5 expects the footer "Membership as of <date>". The card specification (line 236) gives the footer as "Members: Wikipedia S&P 500 list, revision <id> (<date>)…".
  - Goal 3 and the API use `pending`, but the badge at line 234 reads `today pending`.
- **Rationale & Recommendation:**
  - Add a short CUJ for `pending` (a page opened between the close threshold and the evening runs).
  - Add one CUJ for the rebalance override, or for the backfill label.
  - Align the CUJ 5 footer text and the state labels with the card specification.

### Wording of the session count in Goal 1 - Severity: Nit

- **Reviewer Lens:** Structural (measurable goals)
- **Affected Scope:** Line 15 ("at least 60 sessions"), line 28 ("newest 65 NYSE sessions (at least 60)"), line 38 (65 is a constant).
- **Discrepancy Description:** Two numbers are given for one constant. A reader cannot tell whether the acceptance criterion is 65, or whether 60 is a fallback, for example before the backfill completes.
- **Rationale & Recommendation:** State one number. If 60 is a minimum for a partially filled window, say when fewer than 65 columns can appear.

### "The Problem" omits the proposed-solution summary - Severity: Nit

- **Reviewer Lens:** Structural (template conformance)
- **Affected Scope:** Lines 19–24.
- **Discrepancy Description:** The template asks this section to "Summarize the problem and the proposed solution". The section lists problems only, and the solution appears only in "Overview".
- **Rationale & Recommendation:** Add one closing bullet that summarizes the solution, or a sentence that points back to "Overview".

### "Additional Resources" and "Future Improvements" sit under "Non-Functional Requirements" - Severity: Nit

- **Reviewer Lens:** Structural (heading hierarchy)
- **Affected Scope:** Lines 273–293.
- **Discrepancy Description:** Both are H3 headings after the `## Non-Functional Requirements` H2. In a generated outline or table of contents they become children of NFR, though neither is a non-functional requirement. The template causes this.
- **Rationale & Recommendation:** Optional: raise both to H2 for a correct outline. If template fidelity takes priority, leave them as they are.

### Unlinked "runbook" reference - Severity: Nit

- **Reviewer Lens:** Structural (Link Compliance)
- **Affected Scope:** Line 165, "documented in the runbook".
- **Discrepancy Description:** Neither the FeatureRange nor "Additional Resources" says which runbook. The Detailed Plan (item 18) shows it is the new "Sector breadth" section of `sector-rotation.md`.
- **Rationale & Recommendation:** Write "documented in the 'Sector breadth' section of [sector-rotation.md](../../sector-rotation.md)".

### Pseudo-schema blocks mix types and prose without delimiters - Severity: Nit

- **Reviewer Lens:** Structural (code-block formatting)
- **Affected Scope:** The `calendar` output block (191–206) and the `collect` output block (213–218).
- **Discrepancy Description:** The blocks are fenced as `text`. Field types, enum lists and explanations such as "newest session with any point", "(≤ 65, oldest first)" and "(11, workspace order)" share lines with no comment marker, so it is unclear where the type ends and the note begins.
- **Rationale & Recommendation:** Use a `ts` fence with `//` comments, or move the annotations into a field table under each block.

## Style Goldfish review: `design.md`, FeatureRange (lines 1–296)

I found 7 Major and 14 Nit findings and no Blockers. Most of them are claims that go beyond what the document backs up, or UI strings and terms that say the same thing in different ways. The calibration findings matter most, because they cover security, accessibility and how far the membership gates protect the data.

### "Number in every cell" contradicts the unknown state - Severity: Major

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 15 (Overview: "a colour and a number in every cell"); line 28 (Goal 1: "a colour band and a printed number per cell")
- **Discrepancy Description**: Goal 2 (line 29), CUJ 2 (line 69) and the card spec (line 231) say unknown cells show "—" with no fill. So not every cell has a colour or a number.
- **Rationale & Recommendation**: CALIBRATE. Change both lines to "a colour band and a number in every covered cell, and an explicit unknown marker otherwise". As written, Goal 1 is an acceptance criterion that the design is meant to fail.

### Security claim "No secret is read" is false - Severity: Major

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 275 (Non-Functional Requirements, Security and privacy)
- **Discrepancy Description**: The tick has to read the agent write key to call `sectorBreadth.collect`. The document says the call is "write key only (the scheduler)" at line 186, and the same sentence says "the tick never prints the key". "No secret is read" contradicts both.
- **Rationale & Recommendation**: CALIBRATE to "The tick reads only the existing agent write key from its environment and never logs or prints it; the server stores no secret."

### Unverified colour-contrast claim - Severity: Major

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 232 (Colour bands: "so the foreground text keeps its contrast in light, dark and every palette")
- **Discrepancy Description**: The 45% mix cap is stated as if it guarantees contrast in every theme. No contrast ratio, measurement or test is cited.
- **Rationale & Recommendation**: CALIBRATE. Name the target (for example WCAG AA 4.5:1 for the cell number) and how it is checked (a test or a manual check per palette). Otherwise reduce the claim to "fills are capped at 45% to limit contrast loss".

### "The gates and the last-good list cover its risks" overstates protection - Severity: Major

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 269 (Alternative E, reason for rejection)

- **Discrepancy Description**: The gates at lines 158–162 check row count, the set of sector names, symbol format and uniqueness, and a limit of 10 changes. They do not catch an edit that moves one existing symbol to another valid sector, or vandalism of up to 10 symbols. Each would pass every gate and change counts without notice.
- **Rationale & Recommendation**: CALIBRATE to "the gates reject structural breakage and large changes; a small, well-formed bad edit is accepted until the next revision". If that remaining risk is worth acting on, move it to the operator decision in the runbook (RELOCATE).

### "Session" means two different things - Severity: Major

- **Reviewer Lens**: Style / Terminology Consistency
- **Affected Scope**: Line 131 defines session as an NYSE trading date. Lines 185–186 (Procedures table column "Session operator") and line 275 ("sessions get `FORBIDDEN`") use it for a signed-in web user.
- **Discrepancy Description**: The document uses "session" well over a hundred times to mean a trading date. A reader of line 275 cannot tell whether "sessions" are trading dates or browser logins.
- **Rationale & Recommendation**: Rename the authentication meaning to "signed-in operator (web login)" in the table header and in line 275. Keep "session" only for trading dates.

### CUJ 5 footer text does not match the footer spec - Severity: Major

- **Reviewer Lens**: Style / Internal Consistency
- **Affected Scope**: Line 87 (CUJ 5: footer shows "Membership as of <date>"); line 236 (Footer: "Members: Wikipedia S&P 500 list, revision <id> (<date>)…")
- **Discrepancy Description**: The CUJ gives one footer string and the card spec gives a different one. The CUJ also leaves out how the rejected attempt is shown, even though `membership.lastAttempt` (line 207) is in the output.
- **Rationale & Recommendation**: Use one exact string in both places. Say whether the rejected attempt and its reason appear on the card or only in the run log. Acceptance tests will match these strings.

### "Normally takes about 40 s" is an unsourced estimate used to reject Alternative B - Severity: Major

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 250 (Alternative B, Cons); line 251 ("give the same recovery")
- **Discrepancy Description**: The run is not built yet, so nothing has measured it. The 40 s figure is used as the reason that a separate unit is not worth it. "The same recovery" also overstates the case: line 249 credits B with resumable runs and a runs table for diagnosis, and the chosen design has neither.
- **Rationale & Recommendation**: CALIBRATE. State the basis, for example "estimated: about 503 requests at concurrency 4 and about 0.3 s each". Replace "the same recovery" with "the same gap-filling, without run-level resume or a runs table".

### Eligibility described as "members have prices" - Severity: Nit

- **Reviewer Lens**: Style / Terminology Consistency
- **Affected Scope**: Line 69 (CUJ 2 title "17 of 21 members have prices"); line 233 (Legend "not enough members with prices")
- **Discrepancy Description**: Eligibility means `sma20` is not null (line 122), which needs 20 closes in one fetch. A member can have a price and still not be eligible.

- **Rationale & Recommendation**: Use "eligible", or "have 20-session data", in the title and legend text so they match the hand check in Goal 4.

### Backfill label stated two ways - Severity: Nit

- **Reviewer Lens**: Style / Terminology Consistency
- **Affected Scope**: Line 178 ("member list of <launch date> applied"); line 236 ("Sessions before <first live session> use the member list of that date")
- **Discrepancy Description**: "Launch date" and "first live session" refer to the same anchor but have different names, and two label strings are given.
- **Rationale & Recommendation**: Pick one term and one string.

### Freshness state names and UI text are not aligned - Severity: Nit

- **Reviewer Lens**: Style / Internal Consistency
- **Affected Scope**: Line 30 (`current`, `pending`, `stale`); line 75 (CUJ 3: `stale` with text "Expected D"); line 235 (badge `today pending` / `stale (expected <T>)`)
- **Discrepancy Description**: The state is `pending` but the badge says "today pending". The stale wording differs between CUJ 3 and the card spec.
- **Rationale & Recommendation**: Give a table that maps each state to its exact badge text, and reference it from the CUJs.

### Sector display name "Technology" vs. GICS "Information Technology" - Severity: Nit

- **Reviewer Lens**: Style / Terminology Consistency
- **Affected Scope**: Line 63 (CUJ 1 hover text); line 198 (`name: "Technology"`); line 160 (GICS names)
- **Discrepancy Description**: The Overview defines rows as GICS sectors, but the display names follow the sector-rotation workspace labels. No mapping is given.
- **Rationale & Recommendation**: State once that display names reuse the `SECTOR_ROTATION_SECTORS` labels (for example "XLK = Information Technology, shown as Technology").

### "Count row" / "sector point" / "point" drift - Severity: Nit

- **Reviewer Lens**: Style / Terminology Consistency
- **Affected Scope**: Line 17 ("count row"); line 104 ("sector points (counts)"); lines 122–126 and 174 ("point")
- **Discrepancy Description**: One concept has three names, and "point" is used before it is defined.
- **Rationale & Recommendation**: Define "sector point" once in the Overview or Metric section and use only that term.

### "Reads once per session" is imprecise - Severity: Nit

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 17
- **Discrepancy Description**: Membership is read at most once per New York day (line 156). Yahoo is called on two scheduled runs per session (16:50 and 18:40), and the second run retries members that are still due.
- **Rationale & Recommendation**: CALIBRATE to "on the scheduler's two evening runs; membership at most once a day".

### "Small" request is undefined - Severity: Nit

- **Reviewer Lens**: Style / Vague Wording
- **Affected Scope**: Line 32 (Goal 5); line 276 ("close to zero on the second")
- **Discrepancy Description**: "Small" and "close to zero" are not measurable as acceptance terms.
- **Rationale & Recommendation**: Write "one `1mo` chart request per member per session (`6mo` for new or gapped members)". Replace "close to zero" with "only members still due after the first run".

### Two session counts in the same requirement - Severity: Nit

- **Reviewer Lens**: Style / Scope Precision
- **Affected Scope**: Line 15 ("at least 60 sessions"); line 28 ("newest 65 NYSE sessions (at least 60)"); line 39 (65 is a constant)
- **Discrepancy Description**: The reader cannot tell whether acceptance is 60 or 65 columns.
- **Rationale & Recommendation**: State 65 as the requirement. If 60 is the minimum from the concepts brief, say so once with its source, for example "65 columns, satisfying the brief's ≥60".

### "Enough for SMA20 of the newest 2 sessions" assumes 21 bars - Severity: Nit

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 141
- **Discrepancy Description**: A `1mo` range can return 20 bars in a month with a holiday. That gives SMA20 for only the newest session.
- **Rationale & Recommendation**: CALIBRATE to "about 21 sessions, usually enough for…", or describe how the design behaves when fewer bars come back.

### Absolute "never" claims - Severity: Nit

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 228 ("a breadth failure never blocks the rotation map"); line 230 ("(no layout shift)")
- **Discrepancy Description**: These are design intentions, stated as guaranteed outcomes.
- **Rationale & Recommendation**: CALIBRATE to the mechanism, for example "breadth loads in its own query, so a breadth error does not affect the rotation map query", and leave out the parenthetical absolute.

### Unexplained "owner rule 13" - Severity: Nit

- **Reviewer Lens**: Style / Reader Context
- **Affected Scope**: Line 244 (Alternative A, Cons)
- **Discrepancy Description**: A new reader cannot find the rule.
- **Rationale & Recommendation**: Link or quote the rule.

### Subjective or loose phrasing in Alternatives - Severity: Nit

- **Reviewer Lens**: Style / Subjective Judgment
- **Affected Scope**: Line 257 ("consistent by construction"); line 261 ("Simplest code."); line 269 ("one small module")
- **Discrepancy Description**: These are value judgments with no measurable basis.
- **Rationale & Recommendation**:
  - Line 257: write "every SMA20 window uses one adjustment basis".
  - Line 261: write "no member-day storage; one query per run".
  - Line 269: write "isolated in `<module path>`".

### Rollback claim "rebuilt by the next run" - Severity: Nit

- **Reviewer Lens**: Style / Claim Calibration
- **Affected Scope**: Line 279
- **Discrepancy Description**: After a rollback, all 503 members are due again. The rebuild also brings back only the sessions covered by a `6mo` fetch, and those rows are labelled as backfill.

- **Rationale & Recommendation**: CALIBRATE to "rebuilt by the following runs for about the last 6 months, labelled as backfill; point-in-time history since launch is lost".

### Jargon in the infographic alt text and the Problem section - Severity: Nit

- **Reviewer Lens**: Style / Jargon
- **Affected Scope**: Line 9 ("a stored, gated data path"); line 24 ("must not look like a confident number")
- **Discrepancy Description**: "Gated" and "confident" are not defined at the point where they appear.
- **Rationale & Recommendation**:
  - Line 9: write "stored data that passes membership checks".
  - Line 24: write "must not show a number when coverage is below 90%". This links the sentence to the coverage rule at line 52.
