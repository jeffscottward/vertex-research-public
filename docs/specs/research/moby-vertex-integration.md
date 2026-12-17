# Moby Research Integration into Vertex

![Before vs After: Moby Research Integration](./moby-vertex-integration-before-after.svg)

![Architecture and Data Flow](./moby-vertex-integration-data-flow.svg)

Card: `vertex-moby-integration`  
Date: 2026-12-17 (EGM consolidated review and auto-accept resolution applied)  
Owner decision: 2026-12-17, owner Discord message (private) ("Can we integrate Moby into Vertex please.")  
Scope: Generic pick-list adapter CLI enhancements, idempotent bucket refresh (`TMOBY`), read-only viewer visibility for `/pick-lists`, and private host sync automation for pick lists and macro Market Notes. Order placement, arming, risk-setting edits, share positions, and trading-engine restarts are out of scope.

## 1. Standing Trading and Architecture Constraints

- **Research and proposals only**: Every imported pick list, `TMOBY` bucket, screen gate, Buy Proposal row, and Market Note is research context only. None authorizes, sizes, or submits an order.
- **No shares ever** (owner decision, 2026-12-10, owner Discord message (private)): Vertex never opens or adds to a share position, long or short. The `/pick-lists` Buy Proposal panel suggests only defined-risk call debit spreads capped at 2% of account value (hard max-loss gate, owner decision, 2026-11-02, owner Discord message (private)).
- **Personal subscription privacy**: Paid subscription content, private vendor endpoints, internal vendor payload schemas, credentials, tokens, local host paths, and HAR files never enter `vertex-research-public` or any public page. Private sync code and credentials stay on the operator host with mode `0600`.
- **Vendor-neutral core code**: `packages/api`, `packages/db`, `apps/web`, and `scripts/pick-lists/import.ts` contain zero vendor names. Source slugs (`moby`) are runtime data supplied by the private host adapter.
- **PostgreSQL and oRPC only**: All server-side persistence uses existing Drizzle repositories (`pick_lists`, `pick_list_snapshots`, `pick_list_members`, `baskets`, `market_notes`) through typed oRPC procedures. No JSON data files are stored in the repository (`bun run test:json-data`).
- **100% test coverage on new and edited code**: Every new or modified TypeScript source line satisfies the coverage ratchet in `scripts/ci/coverage-baseline.json`.

## 2. Brainstorm and Alternatives Weighed

### Problem Statement

On 2026-12-17, a private historical audit of 57 Moby stock picks from August through December 2026 (`moby-picks-regime-audit`) measured three outcomes:

1. Across all 57 picks, average return trailed SPY by -0.51% (-5.09% vs. -4.58%). Isolating the 32 September–December Value and Quality-Value picks produced +1.64% alpha versus SPY and +0.42% versus IWD, with -9.8% average max drawdown compared to -24.6% for the 19 growth and thematic picks.
2. Moby macro commentary flagged rate pressure and AI multiple compression on October 28–29 ahead of the November pullback, while Moby portfolios stayed 100% long-only with no cash or hedge allocation.
3. Vertex already provides `/pick-lists`, `pickLists.*` oRPC procedures, `scripts/pick-lists/import.ts`, and `vertex-market-note`, but five gaps block automated research sync:
   - `jsonFileSource` in `packages/api/src/pick-lists/pick-list-sources.ts` hardcodes `method: "manual"`, preventing adapter provenance (`method: "adapter"`).
   - `scripts/pick-lists/import.ts` lacks `--method` and `--sync-bucket` options and does not disable HTTP redirects when sending API keys.
   - `pickLists.syncBucket` is omitted from `AGENT_API_KEY_PROCEDURE_PATHS` in `packages/api/src/server/handler.ts`, and unconditionally calls `baskets.update`, which clears a basket's `baseDate` even when membership and name did not change.
   - `pickLists.list` and `pickLists.screen` do not mirror `pickLists.proposal`'s read-only agent-viewer path, so the read-only verification viewer cannot inspect operator pick lists or run read-only screens on `/pick-lists`.
   - No scheduled host runner syncs Moby pick lists, `TMOBY`, and major macro Market Notes without triggering unattended LLM calls or crowding out manual Market Notes.

### Alternatives Weighed

| Option | Approach | Pros | Cons | Decision |
| --- | --- | --- | --- | --- |
| A | Put a Moby HTTP adapter inside `packages/api` | Single repository | Violates vendor-neutral core rule, exposes private vendor details in a public repository, couples web deploys to upstream changes | Rejected |
| B | Keep manual CSV copy-paste only | Zero code changes | Does not fulfill the owner's 2026-12-17 integration request; leaves `/pick-lists`, `TMOBY`, and macro Market Notes stale | Rejected |
| C | Private host runner posting directly to `pickLists.import` only (keeping `syncBucket` session-only) | Zero API/web deploy | Cannot automate `TMOBY` bucket refreshes after each pick-list update; requires manual browser clicks | Rejected |
| D | Generic pick-list CLI/API updates in `vertex-research-public` + private host sync runner using existing oRPC contracts | Vendor-free public repository, idempotent `TMOBY` refresh that preserves `baseDate`, zero new DB migrations, fail-closed | Requires targeted generic updates in `packages/api` and `scripts/pick-lists/import.ts`, plus an off-hours `vertex-web` deploy | **Selected** |

## 3. Technical Design

### 3.1 Generic Pick-List Importer and Source Port (`vertex-research-public`)

Requirement classification: **Implementation** (extends existing `PickListSource` port and CLI without adding new tables or vendor code).

1. **`packages/api/src/pick-lists/pick-list-sources.ts`**:
   - Import `PickListImportMethod` from `../contracts/pick-lists.ts`.
   - Add optional `method?: PickListImportMethod` (default `"manual"`) to `JsonFileSourceOptions` only. Leave `WishlistTomlSourceOptions` unchanged because wish lists are always manual.
   - Apply `options.method ?? "manual"` to every snapshot loaded by `jsonFileSource`, overriding any `method` property inside the input JSON.
2. **`scripts/pick-lists/import.ts`**:
   - Reuse `BASKET_SYMBOL_PATTERN`, `PICK_LIST_IMPORT_METHODS`, `PICK_LIST_SLUG_PATTERN`, and `type PickListImportMethod` exported by `@darkfactory/api`.
   - Add optional `--method manual|adapter` (default `"manual"`). Reject invalid values or `--adapter wishlist --method adapter` with exit code `2`.
   - Add repeatable optional `--sync-bucket <slug>=<SYMBOL>`:
     - Split each value into exactly two non-empty parts on `=`. Validate `<slug>` against `PICK_LIST_SLUG_PATTERN`, trim and uppercase `<SYMBOL>`, and validate `<SYMBOL>` against `BASKET_SYMBOL_PATTERN`.
     - Reject malformed mappings, duplicate slugs, or duplicate bucket symbols with exit code `2` before reading files or sending requests.
     - After loading snapshots, if any `--sync-bucket` mapping is set: reject duplicate `list.slug` entries across the loaded snapshots and reject any mapped `<slug>` absent from the loaded snapshots before sending any HTTP write (exit code `1`).
   - Add `id: z.string().min(1)` to `ImportedSchema` and return the stored `{ id, source, slug }` alongside the status line. Add `SyncBucketSchema` validating `{ memberCount: z.number().int().positive(), omitted: z.array(z.string()) }`.
   - Set `redirect: "error"` on every `post()` call so `x-api-key` is never forwarded across HTTP redirects.
   - Preserve `--dry-run`: validate all snapshots and `--sync-bucket` mappings, print the `snapshots` JSON array to stdout, and send zero HTTP requests without requiring credentials.
   - Execution order on live run: execute all `pickLists.import` requests first, then execute each requested `pickLists.syncBucket` request (`POST ${origin}/api/orpc/pickLists/syncBucket` with `{ json: { id, bucketSymbol } }`). Print `synced bucket <SYMBOL> from <source>/<slug>: <memberCount> members (<omitted.length> omitted)`. Cross-list imports are not a single database transaction; re-running converges cleanly because `(list, asOf)` snapshots replace in place.

### 3.2 Operator Write-Key Access, Idempotent Bucket Sync, and Read-Only Viewer Access (`packages/api`)

Requirement classification: **Core security and correctness boundary** (research pick-list procedures only; zero order, arming, or risk-setting access).

1. **Idempotent `pickLists.syncBucket` (`packages/api/src/server/pick-lists.ts`)**:
   - Before calling `baskets.update` on an existing owned basket (`existing.basket.id === found.list.bucketBasketId`), compare `existing.basket.name === name` and the normalized `(symbol, weight)` member list against the new equal-weight members.
   - When the name and member weights are identical, skip `baskets.update` so `basket-repository.ts` preserves `baseDate` and `benchmarkBasePrice` instead of resetting `/baskets` return history on every daily sync. Still ensure `pickLists.setBucket` is recorded when needed and return `{ basketId, list, memberCount, omitted }`.
2. **Write-key access for `pickLists.syncBucket` (`packages/api/src/server/handler.ts`)**:
   - Add `"pickLists.syncBucket"` to `AGENT_API_KEY_PROCEDURE_PATHS` (owner decision 2026-12-17, owner Discord message (private)) and update the inline comment explaining the boundary.
   - Keep `"pickLists.syncBucket"` **out** of `AGENT_API_KEY_READ_PROCEDURES` (`packages/api/src/server/operator-access.ts`), so read-only keys receive HTTP `403`.
   - Keep strict ownership enforcement: `syncBucket` updates only the basket recorded as `bucket_basket_id` on that pick list and returns HTTP `409 CONFLICT` if another basket holds the requested symbol.
3. **Read-only agent-viewer visibility (`packages/api/src/server/pick-lists.ts`, `packages/api/src/server/agent-viewer.ts`, `packages/db/src/server/pick-list-repository.ts`)**:
   - Reuse `context.callerIsAgentViewer` already populated by `requireOperator` (`packages/api/src/server/operator-access.ts`), avoiding duplicate session lookups.
   - `pickLists.list` (a `GET` procedure): when `context.callerIsAgentViewer` is true, read operator lists via `repository.listByUserEmails(context.operatorEmails)`, map to `{ items: items.map(toPickListOutput) }`, and redact each member's `thesis` to `null` so private notes and paid summaries are never exposed to viewer sessions.
   - `pickLists.screen` (a `POST` read-only market-bar procedure): add `"pickLists.screen"` to `READ_POST_PROCEDURES` in `agent-viewer.ts` (updating both allowlist assertions in `packages/api/src/agent-viewer.test.ts`), and add a targeted `getByUserEmails(id, emails)` method to `PickListRepository` so `pickLists.screen` fetches one list by `id` directly without scanning 200 lists.
   - `pickLists.import` and `pickLists.syncBucket` remain strictly forbidden (HTTP `403`) for read-only agent viewers.

### 3.3 Private Host Sync Runner and Schedule (Private Operator Host)

Requirement classification: **Host automation** (installed outside `vertex-research-public`; zero private endpoints, credentials, or vendor payload schemas are stored in this repository).

1. **Private runner contract**:
   - A private Bun TypeScript runner installed on the operator host reads the owner's personal subscription through the local client, enforces a minimum request interval of **3 seconds** (`>= 3000 ms`) with **25-hour** local caching (preventing weekday jitter misses) and exponential backoff on HTTP 429 (`30 s`, `60 s`, `120 s`, stop after 3 retries), and guards concurrent runs with `flock`.
   - Environment and secret checks mirror `vertex-market-note`: verify owner UID and non-group/world-writable mode on the env file, verify `0600` owner-only permissions on credential and write-key files, refuse mismatched `VERTEX_API_URL` and `VERTEX_ORIGIN`, require `https://` for remote origins, and never print any credential or key.
   - Supports `--dry-run`, `--skip-picks`, `--skip-notes`, and `--as-of YYYY-MM-DD` (default: current `America/New_York` date). On `--dry-run`, prints planned actions and performs zero writes to Vertex or local state.
2. **Three Pick Lists (`source: "moby"`, `sourceLabel: "Moby"`, `method: "adapter"`)**:
   - **`stock-picks` ("Moby Stock Picks")**: Latest up to 50 unique valid tickers (paginating up to a hard cap of 5 pages), ordered newest first (rank `1..N`), with GICS sector, positive `targetPrice` (omitted if missing or non-positive), `America/New_York` `addedOn` date, concise `rating`, and a brief private paraphrased thesis (<= 280 chars; never verbatim paid article dumps).
   - **`value-picks` ("Moby Value & Quality-Value Picks")**: Rule-based filter over `stock-picks` using only fields guaranteed present on each pick's structured metadata:
     - **Core Value sectors (included unless denylisted)**: `Financials`, `Consumer Staples`, `Healthcare`, `Health Care`, `Utilities`, `Energy`, `Real Estate`, `Materials`, `Industrials`.
     - **Selective sectors (`Information Technology`, `Consumer Discretionary`, `Communication Services`)**: included only when the pick's structured market-cap label is `Mega Cap` or `Large Cap` and no topic or headline matches the speculative denylist. Picks with missing sector are excluded from `value-picks` (they stay in `stock-picks`).
     - **Speculative denylist (case-insensitive topic/headline exclusion)**: `space`, `quantum`, `crypto`, `bitcoin`, `meme`, `pre-revenue`, `ai hardware`, `hyperscaler`, `speculative`, or upside percentage `>= 60` (percentage points, when present) outside the Core Value sectors.
     - Re-ranked `1..N` newest first and synced to bucket **`TMOBY`** via `--sync-bucket value-picks=TMOBY`.
   - **`flagship-portfolio` ("Moby Flagship Portfolio")**: Latest Flagship portfolio holdings parsed from its holdings table, filtering out non-equity rows (`CASH`, `TOTAL`, `OTHER`) and symbols failing `BASKET_MEMBER_SYMBOL_PATTERN`, converting percentage weights to `0..1` fractions, sorted by weight descending then symbol ascending (rank `1..N`).
   - **Fail-closed staging**: All three lists are fetched, parsed, and verified non-empty before writing a single temporary JSON file inside a `0700` `mkdtemp` directory under `$XDG_RUNTIME_DIR` (cleaned up in `finally`), then imported via `bun run vertex:pick-lists -- import --adapter json --method adapter --sync-bucket value-picks=TMOBY --file <staged>` from the host's `VERTEX_RUNNER_DIR` checkout.
3. **Macro and Regime Callouts -> Vertex Market Notes (Zero Cron LLM, Zero Context Eviction)**:
   - Ingest only major macro/regime intelligence reports published in the last 14 days (up to 2 per run) and at most 1 daily digest macro callout when its headline matches explicit macro/regime keywords (`fed`, `fomc`, `rate`, `inflation`, `cpi`, `pce`, `yield`, `treasury`, `recession`, `gdp`, `payroll`, `tariff`, `volatility`, `vix`, `credit`, `macro`), excluding single-company items.
   - Pass explicit deterministic `--theme`, `--claim`, `--stance`, `--confidence`, `--sector`, `--ticker`, and short `--review-by` (`+14` days for reports, `+7` days for digest macro callouts) to `vertex-market-note add --kind owner-text --author "Moby" --as-of <YYYY-MM-DD>`. Passing `--theme` and `--claim` skips headless LLM extraction completely. Omit `--owner-message` on automated runs.
   - **Two-layer deduplication**:
     1. Local `0600` state file keyed by canonical item slug (updated only after `vertex-market-note add` exits `0`).
     2. Remote check via `vertex-market-note list --scope all --format json` matching canonical `[moby:<slug>]` embedded in `--theme` (and byte-deterministic `rawText` for server-side `sha256` dedup). If local state is missing and `list` reports `truncated: true`, fail closed rather than risking duplicates.
4. **Daily Schedule**:
   - User systemd oneshot unit (`vertex-moby-sync.service`) with explicit `Environment=PATH=...`, `Nice=10`, and `TimeoutStartSec=600` (giving headroom for cold-cache Mondays and bounded 429 backoff).
   - User systemd timer (`vertex-moby-sync.timer`) running `Mon..Fri *-*-* 16:45:00 America/New_York` with `Persistent=true` and `RandomizedDelaySec=120`.

## 4. Documentation Updates (`vertex-research-public`)

1. **`docs/vertex-rebuild/data-sources/moby.md`**: Record the owner's 2026-12-17 integration decision (`2026-12-17, owner Discord message (private)`), document the three lists (`stock-picks`, `value-picks` -> `TMOBY`, `flagship-portfolio`), `method: "adapter"`, the private host adapter boundary, the `>= 3 s` rate limit and 25-hour cache policy, and failure modes. Keep the endpoint inventory empty in the public repository.
2. **`docs/pick-list-import.md`**: Document `--method manual|adapter` and `--sync-bucket <slug>=<SYMBOL>` alongside the manual browser paste workflow.
3. **`docs/vertex-rebuild/pick-lists.md`**: Update Access and Sources sections for write-key `pickLists.syncBucket` (with unchanged-basket no-op), read-only agent-viewer `pickLists.list` (thesis redacted) and `pickLists.screen`, and the generic CLI flags.

## 5. Failure Modes and Mitigations

| Failure | Behavior | Recovery |
| --- | --- | --- |
| Subscription token expired | Local client refreshes automatically before failing closed. | If refresh fails, runner exits non-zero before writing anything; operator re-authenticates privately. |
| Upstream schema drift or empty list | Parser throws before staging or calling Vertex; zero snapshots written. | Update private runner parser; existing Vertex snapshots remain intact. |
| `pickLists.syncBucket` HTTP 409 CONFLICT | Another basket owns `TMOBY`; CLI exits `1` without overwriting it. | Resolve basket ownership explicitly. |
| Unchanged daily membership | `syncBucket` detects equal name and member weights and skips `baskets.update`. | `TMOBY` preserves its `baseDate` and return history. |
| Overlapping timer and manual runs | `flock` serializes `vertex-moby-sync` runs on the operator host. | Second run waits or exits cleanly without racing. |
| `vertex-market-note add` fails | Slug is not recorded in local state; next run retries cleanly. | Re-run runner after fixing API/network cause. |
| Public-repo hygiene checks | `bun scripts/public-names.ts` checks tailnet labels and Discord server IDs; `bun run test:json-data` blocks JSON data files; a dedicated unit check verifies zero vendor names in pick-list core modules. | CI fails on any violation. |

## 6. Verification and Acceptance Plan

1. **Unit and contract checks**: Run `pnpm --filter @darkfactory/api test:unit`, `pnpm exec vitest run --config vitest.config.ts --project operations scripts/pick-lists/import.test.ts`, `bun run test:json-data`, `bun scripts/public-names.ts`, and `bun run verify:prepush`.
2. **PR review, CI, merge, and off-hours deploy**: Complete a fresh-context diff review at exact HEAD, open a PR with a dark before-vs-after visual plus `Agent review:` and `Owner decision:` lines, wait for green CI, and merge through `scripts/merge-pr`. Then dispatch exact-SHA full CI, deploy the merged SHA to QuantVPS `vertex-web` off-hours (after 16:00 ET) via `infra/quant-vps/web/README.md`, and fast-forward the host runner checkout to the merged SHA.
3. **Host runner and timer verification**: Test `vertex-moby-sync --dry-run`, start `vertex-moby-sync.service`, run it a second time to confirm zero duplicate Market Notes and preserved `TMOBY` baseline, and verify `vertex-moby-sync.timer` is enabled and scheduled.
4. **Live `/pick-lists` and Market Notes verification**: Open live `/pick-lists` in headless dark-mode Chrome on the operator host as `agent-viewer` (never JEV), scrolled to the top, and capture desktop and 375 px mobile screenshots proving all 3 Moby lists, `TMOBY` bucket, screen gates, and read-only Buy Proposal call debit spreads (no order controls, no shares). Confirm `vertex-market-note list` shows the synced macro note(s) and Postgres/autopilot health stays clean.

## 7. EGM Consolidated Review and Auto-Accept Resolution Log

Reviewed by 5 fresh-context Goldfish personas (`egm-zoom-out`, `egm-design`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-style`). Per standing EGM auto-accept policy, every actionable Blocker, Major, and Nit finding was resolved directly in this document and its diagrams:

- **Privacy scrub (Blocker)**: Removed all private vendor API URLs, internal document type names, payload field paths, and local host paths from this spec and `moby-vertex-integration-data-flow.svg`.
- **Idempotent `syncBucket` baseline preservation (Blocker)**: Specified no-op check in `pickLists.syncBucket` so daily syncs never reset `TMOBY` `baseDate` when members and name are unchanged; added `flock` serialization on the host runner.
- **Zero-LLM deterministic Market Notes and context-window protection (Blocker)**: Switched `vertex-market-note add` to explicit `--theme`/`--claim`/`--stance`/`--confidence`/`--review-by` flags (zero headless Claude calls), embedded `[moby:<slug>]` in `--theme` for reliable remote dedup, omitted `--owner-message`, and capped automated notes to major macro reports and macro-filtered digest items with short review windows.
- **Agent-viewer thesis redaction and targeted DB lookup (Major)**: Reused `context.callerIsAgentViewer`, redacted `thesis` to `null` in viewer `pickLists.list`, and added `getByUserEmails(id, emails)` for `pickLists.screen`.
- **Rate-limit alignment, CLI safety, and exact test commands (Major/Nit)**: Standardized on `>= 3 s` request pacing, `0700` `$XDG_RUNTIME_DIR` staging, `redirect: "error"` on `import.ts` `post()`, import-before-sync ordering, `ImportedSchema.id` + `SyncBucketSchema`, dropped unused `WishlistTomlSourceOptions.method`, fixed `pnpm --filter @darkfactory/api test:unit`, `--project operations`, and `bun scripts/public-names.ts`, and aligned the `-0.51%` audit metric with the before-vs-after SVG.
