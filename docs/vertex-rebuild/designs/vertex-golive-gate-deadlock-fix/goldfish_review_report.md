# Consolidated Goldfish Review & Resolution Report: Go-Live Gate Deadlock Fixes

- **Target document:** `docs/vertex-rebuild/designs/vertex-golive-gate-deadlock-fix/plan.md`
- **Card:** `vertex-golive-gate-deadlock-fix`
- **Review mode:** Consolidated full report (standing owner rule)
- **Resolution mode:** Auto accept (apply all `PROPOSE FIX` items; keep `CONTEST`/`DECLINE` recorded; `ESCALATE`: 0)
- **Reviewers run:** `egm-zoom-out`, `egm-comprehension`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`

## Resolution Summary

| Disposition | Count | Summary |
| --- | ---: | --- |
| `PROPOSE FIX` (applied) | 15 | All blockers, DB lifecycle, API-key allowlist, single-flight coalescing, UI renderer, full entry+selection re-check, `al.hold_options`, 75-DTE guard, shared wording helper, 45m timer cadence, STE/comprehension edits |
| `CONTEST` (retained with rationale) | 2 | Keep scheduled timer (required by task acceptance check) and allow eligible monthly refreshes as `signal_today` (required to unblock `LATE_ENTRY_NOT_TESTED` deadlock, hardened with full entry/filter/selection re-evaluation) |
| `DECLINE` | 0 | None |
| `ESCALATE` | 0 | None |

## Consolidated Findings & Dispositions

### 1. API key scope blocks `jevVerdict.refresh` (`handler.ts`) — Blocker

- **Sources:** `EgmDesign` #1, `EgmImplReadiness` #1, `EgmZoomOut` #1
- **Disposition:** `PROPOSE FIX` (applied)
- **Resolution:** Added `packages/api/src/server/handler.ts` (`AGENT_API_KEY_PROCEDURE_PATHS`) and `packages/api/src/agent-api-keys.test.ts` to the plan. Allowlist `"jevVerdict.refresh"` for operator **write** API keys only (not in `AGENT_API_KEY_READ_PROCEDURES`, leaving `jevVerdict.get` session-only), backed by server-side `JEV_MIN_INTERVAL_SECONDS` / `JEV_MAX_CALLS_PER_HOUR` throttles and `JEV_PUBLIC_FIELDS` privacy allowlist.

### 2. DB request-scope lifecycle on `queue`, `approve`, `reject`, `collect`, and `vertex-orders` — Blocker

- **Sources:** `EgmDesign` #3 & #7 & #8, `EgmImplReadiness` #2 & #5, `EgmCodebaseDetails` #2, `EgmZoomOut` #2
- **Disposition:** `PROPOSE FIX` (applied)
- **Resolution:**
  - Dropped JEV warming from `goLiveDrafts.collect` (avoids 30 s client timeout vs 60 s JEV timeout and avoids wasting 07:15 ET calls that expire before market open).
  - Never trigger JEV refresh on `goLiveDrafts.reject` or for read-only Agent Viewer / API-key callers (require `!forKey && context.callerCanWrite === true`).
  - In `goLiveDrafts.queue`, call `ensureFreshJevVerdicts` after `releaseDbBeforeExternal` with `logVerdict: undefined` (explicitly no DB access on closed scope; scheduled timer and `jevVerdict.refresh` persist `jev_verdict_log`).
  - In `goLiveDrafts.approve`, refresh only the single target draft's symbol if missing/stale (with `logVerdict` while DB scope is open, instant cache hit in the normal path).
  - In `packages/api/src/server/vertex-orders.ts` (`finalGateFor`), refresh the single order symbol for non-risk-reducing orders when `!context.agentApiKeyPresented && context.callerCanWrite === true && deps().jevVerdict === undefined` so live send/preview never deadlocks after restart or >60 min.

### 3. Missing UI renderer `golive-draft-queue.tsx` and incomplete wording tables — Blocker

- **Sources:** `EgmCodebaseDetails` #1, `EgmImplReadiness` #3, `EgmDesign` #9, `EgmZoomOut` #5
- **Disposition:** `PROPOSE FIX` (applied)
- **Resolution:** Added `apps/web/src/components/portal/golive-draft-queue.tsx` to `Bricks touched`. Extracted one shared `NET_DRIFT_READ_WORDS` + `netDriftReadText` helper used by both `FinalGatePanel` and `golive-draft-queue-model.ts`, covering all 6 enum values (`hold-A`, `break-risk`, `no-read`, `no-data`, `not-applicable`, `skipped`) plus `undefined` (older servers). Added `netDrift: string | null` to `GoLivePreCheckView` and rendered it in `golive-draft-queue.tsx` with `data-golive-precheck-net-drift=""`.

### 4. Python `generator.py` mechanics bugs (`exit_reason`, `al.hold_options`, `frame="monthly"` `NaN` facts, 75-DTE 07:15 AM abort, two-pass check, `build_book` skip) — Blocker

- **Sources:** `EgmDesign` #2 & #4 & #13, `EgmImplReadiness` #4 & #9, `EgmZoomOut` #3
- **Disposition:** `PROPOSE FIX` (applied)
- **Resolution:**
  - Two-pass check: pre-collect `(sleeve, symbol)` pairs with a native `signal_today` trade before evaluating monthly refreshes.
  - Skip rolling whenever `trade.exit_date == trading_day` for **any** `exit_reason` (`signal`, `ownerLoserCut`, `stale-iv`, `exitDte`).
  - Re-evaluate full `entry` + `filters` + `portfolio.select` rank on `last_day` (not filters alone): for `frame="monthly"` sleeves, append one synthetic next-month sentinel bar after `last_day` so `month_end_indices` evaluates `last_day` through the real DSL compiler and `_selection`.
  - Price refreshed trades with `al.hold_options(leg.definition["options"])` (preserving owner exit rule without re-enabling `profitTakePct`/`exitDte`).
  - Use a dedicated `_refreshed_signal_facts` builder (never calls `_entry_facts` on a mid-month `frame="monthly"` bar, avoiding `NaN` lines and guaranteeing `<= 14` lines `< FACTS_MAX = 20` and `<= 200` chars).
  - Handle `build_book` skips and 75-DTE pre-12:30 `NoChainError` boundary cleanly by falling back to `model_holds_account_does_not` (or omitting if `trading_day >= _loser_close_day`) instead of aborting the 07:15 AM batch.

### 5. Scheduled JEV timer vs on-demand only — Blocker (`EgmZoomOut` #1)

- **Sources:** `EgmZoomOut` #1
- **Disposition:** `CONTEST` (retained scheduled timer with cadence & scope fixes)
- **Rationale:** The task explicitly requires scheduled JEV refresh for active Go-Live symbols ("add scheduled/automatic JEV verdict refresh for active Go-Live draft symbols"; acceptance check: "active Go-Live symbols receive scheduled JEV verdict refresh"). Keeping a lightweight 45-minute weekday timer (10 explicit `OnCalendar=` lines, `08:45`–`15:30 America/New_York`, ~5.3 calls/hr for 4 active symbols, well below `JEV_MAX_CALLS_PER_HOUR = 12`) keeps verdicts fresh and logged to `jev_verdict_log` before the owner opens `/drafts` or `/portfolio`, while on-demand refresh covers post-restart cache misses.

### 6. Overloading `signal_today` for refreshed monthly drafts — Blocker (`EgmDesign` #2, `EgmZoomOut` #3)

- **Sources:** `EgmDesign` #2, `EgmZoomOut` #3
- **Disposition:** `CONTEST` (retained `signal_today` for gate-passing rolled drafts with full re-evaluation and explicit audit facts)
- **Rationale:** The database schema (`packages/db/src/schema/golive.ts`) restricts `entry_basis` via Postgres CHECK constraint to `('signal_today', 'model_holds_account_does_not')`. Keeping rolled monthly drafts as `model_holds_account_does_not` leaves `LATE_ENTRY_NOT_TESTED` active on every day except day 1, failing the explicit owner-authorized requirement ("monthly Go-Live drafts do not stay stuck on `LATE_ENTRY_NOT_TESTED`"). Re-evaluating the full entry rule, filters, and selection rank on `last_day`, rolling to fresh `>= dteMin` expiry and strikes via `al.hold_options`, recording explicit refresh provenance in `signalFacts`, and relying on `golive-send-gate.ts`'s live held-position cap checks plus owner manual approval resolves the deadlock safely without a schema migration.

### 7. Single-flight coalescing & timer cadence / failure cooldown — Major

- **Sources:** `EgmDesign` #5 & #6 & #10 & #11, `EgmImplReadiness` #5 & #6 & #7
- **Disposition:** `PROPOSE FIX` (applied)
- **Resolution:**
  - Added per-symbol single-flight promise coalescing in `packages/api/src/server/jev-verdict.ts` so concurrent `ensureFreshJevVerdicts` calls await the in-flight refresh instead of immediately reading `state: "none"`.
  - Validated symbols with `JevVerdictInputSchema.safeParse` and used `Promise.allSettled` in `ensureFreshJevVerdicts`.
  - Changed timer schedule to 10 explicit 45-minute `OnCalendar=` entries (`08:45` through `15:30 America/New_York`), prioritizing `proposed` drafts before `approved`, documented exact oRPC `?data=` URL, timeouts, exit codes (`0`/`1`/`2`), and rig user systemd layout (`64`/`127`).

### 8. Simplify non-index GEX sentinel, reuse `FLOW_INDEX_OPTION_TICKERS`, normalize `order.symbol` — Major

- **Sources:** `EgmDesign` #9, `EgmImplReadiness` #8, `EgmZoomOut` #4
- **Disposition:** `PROPOSE FIX` (applied)
- **Resolution:** Shrunk non-index sentinel to `{ kind: "not-applicable" }`, reused `FLOW_INDEX_OPTION_TICKERS` directly in `final-order-gate.ts` and `apps/web`, normalized `order.symbol.trim().toUpperCase()` before checking `COLLECTED_INDEX_TICKERS` (also rejecting empty symbols), and documented `IWM`/`NVDA` and off-hours asymmetry.

### 9. Comprehension, STE style, test inventory, `golive-draft-queue.md`, and `Create`/`Modify` labels — Major / Nit

- **Sources:** `EgmComprehension` #1–6, `EgmStyle` #1–7, `EgmCodebaseDetails` #3–5, `EgmImplReadiness` #10–12, `EgmZoomOut` #6
- **Disposition:** `PROPOSE FIX` (applied)
- **Resolution:** Defined `JEV`, `GEX`, `net drift`, `NLV`, `last_day` vs `trading_day`, and all 6 `netDriftRead` states inline; tagged all touched files with `Create`/`Modify`; renamed `package.json` script to `vertex:jev:tick`; enumerated existing test files to update and static guardrails (`golive-drafts-server.test.ts`, `lint:knip`); split long sentences into active STE prose.
