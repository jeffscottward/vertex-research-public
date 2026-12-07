# Agent Viewer Read-Only Scope Grant Route (`paper` / `live`)

![Before and after comparison of agent viewer account-scope grants](./before-after.svg)

![Fail-closed authorization and grant/revoke ordering pipeline](./grant-flow.svg)

- **Card:** `vertex-agent-viewer-scope-grant-route`
- **Owner request:** owner Discord message (private), 2026-11-16 (follow-up of PR #318 / `vertex-portfolio-source-state-split`)
- **Review record:** [goldfish_review_report.md](./goldfish_review_report.md) (4 fresh-context reviewers; 16 fixes applied, 1 contested, 0 declined, 0 escalated)
- **Classification:** Capability (Vertex owner-managed read-only viewer access); security/access change requiring owner decision before merge and deploy.

## 1. Problem

Production has no supported route to issue, inspect, or revoke `paper` or `live` read-only account-scope grants in `vertex_grant_*`.

- Every read on `/portfolio?tab=projection` checks SHA-256 hash-verified records in `vertex_grant_bindings`, `vertex_grant_versions`, `vertex_grant_actions`, and `vertex_grant_current` (`packages/db/src/server/vertex-authorization.ts`).
- `vertex.experience.scopes` (`packages/api/src/server/vertex-experience-reads.ts`) calls `listAuthorizedScopes(actor)`, which requires an active `read` grant on `resourceId: "account-scope"` (`collectionId: null`).
- `vertex.experience.portfolio` (`packages/api/src/server/vertex-experience-reads.ts:543-548`) calls `requireVertexScope` (`resourceId: "account-scope"`, `action: "read"`) and `readPortfolio` (`resourceId: "portfolio"`, `action: "read"`), and `store.getPortfolioRead` (`packages/db/src/server/vertex-projection-store.ts:473-493`) verifies `resourceId: "portfolio"`, `action: "read"` inside the database transaction. It does not call `readContinuity`.
- The only existing grant issuer is `packages/api/src/server/vertex-local-setup.ts`, which is locked to `APP_ENV === "development"`, loopback HTTPS origins, `accountAlias: "vertex-research-local"`, `environment: "research"`, and `resourceId: "account-scope"`, with no expiry management, audit trail, or revoke path.
- As a result, the read-only agent viewer (`VERTEX_AGENT_VIEWER_EMAILS`) sees "No account scopes yet" on `/portfolio?tab=projection`, blocking live verification of the three portfolio source states from PR #318.

## 2. Goals and non-goals

### Goals

1. Add a reviewed, owner-only oRPC namespace (`vertex.viewerGrants`: `list`, `grant`, `revoke`) that issues, inspects, and revokes time-bounded, **read-only** `paper` and `live` portfolio-projection grants (`account-scope` and `portfolio`, `collectionId: null`, `actions: ["read"]`) exclusively for configured read-only agent viewer accounts (`VERTEX_AGENT_VIEWER_EMAILS`), while still listing and allowing revocation of previously issued managed grants if a viewer is later offboarded.
2. Enforce fail-closed caller and grantee checks, password step-up with lockout on `grant`, bounded expiry (`1` to `720` hours, default `24` hours), private `no-store` response headers, and durable intent/result audit rows in `audit_records`.
3. Add an Administration UI section ("Agent viewer scopes") under `/settings/administration` (gated to admin operators) so the workspace owner can inspect, grant, and revoke viewer scopes without SQL or manual edits.
4. Preserve every existing security boundary: no API key access, no viewer self-granting, no write/trade/arm/manage-rights actions, no modification to `vertex-local-setup.ts`, and no database migration (reuses existing `vertex_grant_*`, `vertex_account_aliases`, `vertex_projection_heads`, `"user"`, and `audit_records` tables).

### Non-goals

- Granting write, `publish`, `review`, `admit-paper-simulation`, `project`, `manage-rights`, `dispatch-outbox`, or `cleanup-chat-copies` actions.
- Granting `research` scopes or arbitrary resource IDs (such as gateways, continuity stream IDs, or artifacts).
- Granting scopes to non-viewer users, operators, admins, or unverified/inactive accounts.
- Managing or sweeping external non-`av-grant:` bindings.
- Replacing or weakening `agentViewerReadOnlyInterceptor`.
- Deploying to QuantVPS or issuing live production grants before owner approval.

## 3. Observable acceptance checks (written before implementation)

1. **Contract and OpenAPI:** `appContract.vertex.viewerGrants` defines `list` (`GET /vertex/viewer-grants`), `grant` (`POST /vertex/viewer-grants`), and `revoke` (`POST /vertex/viewer-grants/revoke`) with strict Zod schemas; `bun run openapi:check`, `bun run boundaries:check`, and `bun run verify:core` pass.
2. **Caller authorization matrix (tested across all 3 procedures — `list`, `grant`, `revoke`):**
   - Anonymous request -> `401 UNAUTHORIZED`.
   - `x-api-key` request (even for an admin operator; tested both via handler interceptor and directly through `refuseApiKeys`) -> `403 FORBIDDEN`.
   - Read-only agent viewer browser session (`VERTEX_AGENT_VIEWER_EMAILS`) -> `403 FORBIDDEN`.
   - Active operator without `admin` role -> `403 FORBIDDEN`.
   - Active `admin` not on `VERTEX_OPERATOR_EMAILS` -> `403 FORBIDDEN`.
   - Suspended or unverified admin operator -> `403 FORBIDDEN`.
   - Active, email-verified `admin` on `VERTEX_OPERATOR_EMAILS` browser session -> permitted.
3. **Grantee and scope enforcement (fail closed):**
   - `grant` refuses emails not in `VERTEX_AGENT_VIEWER_EMAILS`, emails also in `VERTEX_OPERATOR_EMAILS`, nonexistent users, inactive/unverified users, `admin` users, `user.id` failing `IdentifierSchema`, self-grants (`granteeActorId === callerActorId`), and ambiguous case-variant `"user"` rows matching `lower(email)`.
   - `grant` accepts only `environment: "paper" | "live"`, valid `accountAlias` (`IdentifierSchema`, permitted even when absent from `vertex_account_aliases` and `vertex_projection_heads`), integer `ttlHours` `1..720`, and trimmed `reason` `5..280` chars.
   - Issued `vertex_grant_*` records always have `collectionId: null`, `actions: ["read"]`, `resourceId` in `["account-scope", "portfolio"]`, valid SHA-256 hashes verified by `vertex-authorization.ts`, and `expiresAt = validFrom + ttlHours * 3600s` computed from an injected server `clock`.
4. **Password step-up and lockout on `grant` (tested with injected clock):**
   - Wrong password increments failure count and returns `403 FORBIDDEN`; 5 failed attempts within 15 minutes return `403 FORBIDDEN` (matching `nautilus-arm.ts` and `academy.ts`) and refuse even a correct password until the 15-minute window advances past the injected clock.
   - Password never appears in `audit_records`, `semanticEvents`, or responses.
5. **Audit trail and headers (fail closed):**
   - `grant` writes `vertex.viewer-grant.issue.intent` to `audit_records` BEFORE calling `issueGrant`; if the intent write fails, no grant is issued and `503 SERVICE_UNAVAILABLE` is returned. Post-commit `vertex.viewer-grant.issue.result` writes best-effort (a write failure never misreports an already-committed grant as `503` and emits a degraded `semanticEvents` event).
   - `revoke` writes `vertex.viewer-grant.revoke.intent` BEFORE calling `revokeGrant` (fail closed), and best-effort `vertex.viewer-grant.revoke.result` after.
   - HTTP responses for `vertex/viewerGrants/*` and `vertex/viewer-grants*` carry `Cache-Control: private, no-store, max-age=0`, `CDN-Cache-Control: no-store`, `Pragma: no-cache`, and `Vary: Cookie, Authorization`.
6. **Fail-closed ordering, race safety, offboarded revocation, and end-to-end readability:**
   - `grant` snapshots current verified versions of both resources and one shared `validFrom`/`expiresAt` before writing `"portfolio"` first and `"account-scope"` second; after both succeed, `listAuthorizedScopes(viewer)` includes the scope and `authorize(viewer, scope, null, "portfolio", "read", now)` returns `true`.
   - `revoke` filters upfront to currently `status === "granted"` deterministic resources, revoking `"account-scope"` first and `"portfolio"` second; after revocation, both `listAuthorizedScopes` and `authorize(..., "portfolio", "read")` deny access immediately.
   - Concurrent `grant` + `revoke` fails closed with `409 CONFLICT` on step 2 rather than resurrecting `account-scope`.
   - Re-granting advances major semver (`1.0.0` -> `2.0.0` -> `3.0.0`) on the same deterministic `grantId` without accumulating duplicate rows.
   - Removing a viewer from `VERTEX_AGENT_VIEWER_EMAILS` keeps its existing `av-grant:*` grants visible in `list` (`orphaned: true`) and revocable via `revoke` (by `granteeActorId`).
   - Partial states (e.g., `portfolio` granted without `account-scope`, or `account-scope` revoked while `portfolio` remains granted) revoke cleanly without `403` or spurious `revoked -> revoked` versions.
7. **Administration UI:**
   - `/settings/administration` renders `<AgentViewerGrantsPageClient />` only when `session?.isOwner === true` (admins not on `VERTEX_OPERATOR_EMAILS`, or misconfigured onto `VERTEX_AGENT_VIEWER_EMAILS`, see Users plus an informational notice instead of a 403 error banner).
   - Component tests assert semantic labels, `min-h-11` (44px) interactive controls, viewer/scope selection + manual alias entry, password clearing on submit/error, two-step revoke confirmation requiring a 5..280-char reason, and error feedback for `400`/`401`/`403`/`404`/`409`/`503`.
8. **Quality gates:**
   - 100% statement/branch/function/line coverage on every new source file (`bun run coverage:ratchet` and `bun run verify:prepush` pass with no baseline weakening).
   - `egm-drift-report` reports zero unaddressed drift at final HEAD.
   - Fresh-context code review passes with zero open findings.

## 4. Architecture and file map

### 4.1 Deterministic grant identity, version chain, and concurrency

- **Deterministic ID per managed tuple:** Each `(granteeActorId, accountAlias, environment, resourceId)` (with `environment` in `["paper", "live"]` and `resourceId` in `["account-scope", "portfolio"]`) maps to one immutable `grantId` prefixed with `av-grant:` followed by the first 48 hex characters of the canonical SHA-256 artifact hash of `["agent-viewer-grant", granteeActorId, accountAlias, environment, resourceId]` (57 chars, valid `IdentifierSchema`).
- **Linear semver chain:** First issuance uses `expectedVersion = null`, `version = "1.0.0"`. Every subsequent issuance or revocation reads the verified `currentVersion` (`M.m.p`, validated against `VersionSchema`) and advances to `(M + 1).0.0` with `expectedVersion = currentVersion`.
- **Upfront snapshot + shared clock:** Before step 1 of `grant` or `revoke`, the service captures one `clock.now()` timestamp and reads the current verified state of both `"portfolio"` and `"account-scope"`. Both writes use that shared timestamp and snapshotted `expectedVersion`s. If a concurrent `grant` or `revoke` commits between step 1 and step 2, `vertex-authorization.ts` rejects step 2 with `conflict` (`409 CONFLICT`) rather than overwriting the concurrent decision.
- **Fail-closed write order:**
  - `grant`: write `"portfolio"` first, then `"account-scope"`. If step 2 fails, the scope stays hidden from `listAuthorizedScopes` and blocked by `requireVertexScope`; retrying converges cleanly.
  - `revoke`: filter snapshotted resources to those with `status === "granted"` (whether active or expired), ordered `"account-scope"` first and `"portfolio"` second. Absent or already-`revoked` resources are skipped. If neither resource exists, return `404 NOT_FOUND`; if existing resources are all already `revoked`, return `409 CONFLICT`.

### 4.2 Database layer (`packages/db`)

No schema migration is needed. Persistence stays cleanly split across the existing DB boundary:

1. **`packages/db/src/server/viewer-grant-audit.ts`** (exported from `packages/db/src/server/index.ts`, wired on `Repositories` in `packages/db/src/server/repositories.ts`):
   - `VIEWER_GRANT_AUDIT_ENTITY_TYPE = "vertex_viewer_grant"`
   - `VIEWER_GRANT_AUDIT_ACTIONS`:
     - `"vertex.viewer-grant.password-attempt"`, `"vertex.viewer-grant.password-verified"`, `"vertex.viewer-grant.password-error"`, `"vertex.viewer-grant.password-failed"` (all use `entityId: "none"`)
     - `"vertex.viewer-grant.issue.intent"`, `"vertex.viewer-grant.issue.result"`, `"vertex.viewer-grant.revoke.intent"`, `"vertex.viewer-grant.revoke.result"` (all use `entityId: mutationId`, a fresh UUID per call)
   - `record(input)` and `countSince(input)` on `ViewerGrantAuditRepository`: inserts/counts rows in `audit_records`, enforcing non-empty `requestId`, non-empty `entityId`, known action, and `hasForbiddenKey(metadata)` (from `academy-audit.ts`).
   - `findUsersByNormalizedEmails(emails)` and `findUsersByIds(ids)`: Drizzle queries against the `users` table (`"user"`) returning `{ id, email, status, emailVerified, role }` (never password hashes/tokens). Returns all matching rows so the API detects case-variant `lower(email)` collisions and fails closed.
2. **`packages/db/src/server/vertex-viewer-grants.ts`** (exported from `packages/db/src/server/vertex.ts`, isolated with Vertex persistence):
   - `listKnownViewerCandidateScopes(db)`: returns distinct `(accountAlias, environment)` from `vertex_account_aliases` UNION `vertex_projection_heads` where `environment IN ('paper', 'live')`, ordered by `environment, account_alias`, capped at `LIMIT 100`.
   - `listManagedViewerGrants(db)`: queries `vertex_grant_bindings` joined with `vertex_grant_current`, `vertex_grant_versions`, and `vertex_grant_actions` where `b.grant_id LIKE 'av-grant:%'`, `b.environment IN ('paper', 'live')`, `b.collection_key = ''`, `b.resource_id IN ('account-scope', 'portfolio')`, `LIMIT 512`. Verifies every row's `binding_hash`, `record_hash`, exact `actions === ["read"]`, and `VersionSchema` using the same integrity checks as `vertex-authorization.ts#verify()`. Throws `VertexStoreError("integrity")` on tampered/corrupted rows.
   - `getVerifiedManagedGrant(db, scope, grantId)`: reads and hash-verifies one deterministic `av-grant:*` row (binding, current version, `status`, `validFrom`, `expiresAt`, `actions`, `granteeActorId`, `resourceId`), returning `null` when absent or throwing `VertexStoreError("integrity")` on corruption.

### 4.3 Contract layer (`packages/api/src/contracts/vertex-viewer-grants.ts`)

Wired into `appContract.vertex.viewerGrants` (`packages/api/src/contract.ts`) and re-exported from `packages/api/src/index.ts`:

- **Constants:**
  - `VIEWER_GRANT_ENVIRONMENTS = ["paper", "live"] as const`
  - `VIEWER_GRANT_RESOURCES = ["account-scope", "portfolio"] as const`
  - `VIEWER_GRANT_MIN_TTL_HOURS = 1`, `VIEWER_GRANT_MAX_TTL_HOURS = 720`, `VIEWER_GRANT_DEFAULT_TTL_HOURS = 24`
  - `VIEWER_GRANT_REASON_MIN_LENGTH = 5`, `VIEWER_GRANT_REASON_MAX_LENGTH = 280`
- **Errors (`VERTEX_VIEWER_GRANTS_ERRORS`):**
  - `BAD_REQUEST` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `SERVICE_UNAVAILABLE` (503).
- **Procedures:**
  1. `vertex.viewerGrants.list` — `GET /vertex/viewer-grants`
     - Input: `z.object({}).strict()`
     - Output:
       - `viewers`: sorted by `email` ascending — `{ email: string, userId: string | null, eligible: boolean, reason: "ok" | "not-found" | "inactive" | "unverified" | "admin-role" | "operator-overlap" | "ambiguous-email" | "invalid-actor-id" }`
       - `knownScopes`: sorted by `environment`, then `accountAlias` — `{ accountAlias: string, environment: "paper" | "live" }[]`
       - `grants`: sorted by `environment`, `accountAlias`, `granteeEmail ?? granteeActorId` — grouped per `(granteeActorId, accountAlias, environment)`:
         - `granteeActorId: string`, `granteeEmail: string | null`, `orphaned: boolean`
         - `accountAlias: string`, `environment: "paper" | "live"`
         - `state: "active" | "partial" | "expired" | "revoked"`
         - `validFrom: TimestampSchema`, `expiresAt: TimestampSchema`, `recordedAt: TimestampSchema`, `recordedByActorId: string`
         - `resources`: sorted `account-scope` then `portfolio` — `{ resourceId: "account-scope" | "portfolio", grantId: string, status: "granted" | "revoked", active: boolean, version: VersionSchema, revision: string, validFrom: TimestampSchema, expiresAt: TimestampSchema, recordedAt: TimestampSchema, recordedByActorId: string }[]`
     - **State & aggregate timestamp rules:**
       - A resource row is `active` iff `status === "granted"` and `validFrom <= now < expiresAt` (nanosecond comparison).
       - `state`: both `account-scope` and `portfolio` active -> `"active"`; exactly one active -> `"partial"`; neither active and at least one `status === "granted"` -> `"expired"`; else -> `"revoked"`.
       - Aggregate `validFrom`: earliest `validFrom` among active resources (or among all resources if none active); `expiresAt`: earliest `expiresAt` among active resources (effective access end), else latest `expiresAt` among all resources; `recordedAt` / `recordedByActorId`: from the resource with the newest `recordedAt`.
  2. `vertex.viewerGrants.grant` — `POST /vertex/viewer-grants`
     - Input (strict): `granteeEmail` (`z.string().trim().toLowerCase().email().max(320)`), `accountAlias` (`IdentifierSchema`), `environment` (`z.enum(["paper", "live"])`), `ttlHours` (`z.number().int().min(1).max(720)`), `reason` (`z.string().trim().min(5).max(280)`), `password` (`z.string().min(1).max(256)`).
     - Output (strict): `{ status: "granted", granteeEmail, granteeActorId, accountAlias, environment, validFrom, expiresAt, grants: [{ resourceId, grantId, version, writeStatus }] }` (`writeStatus` passed through verbatim from `issueGrant`: `"recorded" | "duplicate"`).
  3. `vertex.viewerGrants.revoke` — `POST /vertex/viewer-grants/revoke`
     - Input (strict): `granteeActorId` (`IdentifierSchema`), `accountAlias` (`IdentifierSchema`), `environment` (`z.enum(["paper", "live"])`), `reason` (`z.string().trim().min(5).max(280)`).
     - Output (strict): `{ status: "revoked", granteeActorId, granteeEmail: string | null, accountAlias, environment, revokedAt, grants: [{ resourceId, grantId, version, writeStatus }] }` (1..2 entries).

### 4.4 Server service, privileged containment, and error mapping

1. **Closed request-bound service (`packages/api/src/server/vertex-viewer-grants-service.ts`, wired on `ApiContext.vertexViewerGrants` ONLY in `apps/web/src/app/api/orpc/[...rest]/route.ts`, passed through `packages/api/src/server/context.ts`):**
   - Never exposes `createVertexAuthorization` or a generic `privilegedAuthorization` factory on `ApiContext`.
   - Encapsulates `db`, `request`, `appOrigin`, `operatorEmails`, `agentViewerEmails`, `requireSession`, `clock` (injectable for tests), and internally constructs `createVertexAuthorization(db, { clock, privilegedAuthorization })` per single resource mutation.
   - Inside `privilegedAuthorization.authorize(req)` (idempotent across `revokeGrant`'s pre-lock and in-lock invocations):
     - Re-checks HTTP provenance: `!request.signal.aborted`, `request.method === "POST"`, `url.origin === appOrigin`, exact pathname (`/api/orpc/vertex/viewerGrants/grant` or `/api/openapi/vertex/viewer-grants` for issuance; `/api/orpc/vertex/viewerGrants/revoke` or `/api/openapi/vertex/viewer-grants/revoke` for revocation), `url.search === ""`, `origin === appOrigin`, `sec-fetch-site` absent or `"same-origin"`, `!request.headers.has("x-api-key")`.
     - Re-verifies live session via `requireSession()`: active principal/user, verified email, `role === "admin"`, email on `operatorEmails` and NOT on `agentViewerEmails`, `session.principal.userId === callerActorId`, `session.user.id === callerActorId`, `session.session.userId === callerActorId`, and `session.session.expiresAt.getTime() > nowMs`.
     - Checks `req.principal.actorId === callerActorId`, `req.binding.granteeActorId !== callerActorId`, `req.binding.collectionId === null`, `req.binding.actions` is `["read"]`, `req.binding.scope.environment` in `["paper", "live"]`, `req.binding.resourceId` in `["account-scope", "portfolio"]`, `req.now <= actualAt`, and on `issue-grant` verifies `validFrom <= req.now < expiresAt` and `1h <= expiresAt - validFrom <= 720h`.
     - Compares `canonicalArtifactJson(req)` against the exact expected nested `VertexGrantPrivilegeRequest` (`{ principal, action, binding, version, expectedVersion, validFrom, expiresAt, now: req.now }`). On `revoke-grant`, `validFrom` and `expiresAt` match the snapshotted existing grant version.
2. **Router middleware & execution order (`packages/api/src/server/vertex-viewer-grants.ts`, mounted on `appRouter.vertex.viewerGrants` in `packages/api/src/server/router.ts`):**
   - Local `refuseApiKeys` + `requireOperator` + local `requireOwner` (checks `callerCanWrite === true`, calls `context.requireRole("admin")`, catches `AuthAuthorizationError` mapping 401 -> `UNAUTHORIZED`, other -> `FORBIDDEN`).
   - Exact `grant` sequence: `refuseApiKeys` -> `requireOperator` -> `requireOwner` -> verify service & `verifyPassword` present -> resolve & validate grantee/scope -> `passwordStepUp(..., clockNowMs)` -> write `issue.intent` audit (fail closed) -> capture shared `validFrom`/`expiresAt` + snapshot versions -> `issueGrant("portfolio")` -> `issueGrant("account-scope")` -> best-effort `issue.result` audit on both success and failure (`.catch(() => undefined)` + degraded `semanticEvents` on post-commit audit failure) -> `context.semanticEvents?.emit(...)`.
   - Exact `revoke` sequence: `refuseApiKeys` -> `requireOperator` -> `requireOwner` -> verify service present -> snapshot both deterministic grants + filter to `status === "granted"` (else `404`/`409`) -> write `revoke.intent` audit (fail closed) -> capture shared `revokedAt` -> revoke in `account-scope` -> `portfolio` order -> best-effort `revoke.result` audit on both success and failure -> `context.semanticEvents?.emit(...)`.
3. **Private no-store headers (`packages/api/src/server/handler.ts` and `apps/web/src/app/api/orpc/[...rest]/route.ts`):**
   - Extend both response header helpers so `/api/orpc/vertex/viewerGrants/*` (including early 403/405/413 rejections) and `/api/openapi/vertex/viewer-grants*` always set `Cache-Control: private, no-store, max-age=0`, `CDN-Cache-Control: no-store`, `Cloudflare-CDN-Cache-Control: no-store`, `Pragma: no-cache`, `Expires: 0`, `Referrer-Policy: no-referrer`, and `Vary: Cookie, Authorization`, while deleting `ETag` and `Last-Modified`.
4. **Normative error mapping table:**

| Condition | Error code |
| --- | --- |
| Unauthenticated / expired session | `401 UNAUTHORIZED` |
| `x-api-key` presented, agent viewer, non-operator, non-admin, self-grant | `403 FORBIDDEN` |
| Grantee email not in `VERTEX_AGENT_VIEWER_EMAILS` or overlaps `VERTEX_OPERATOR_EMAILS`, or grantee has `admin` role | `403 FORBIDDEN` |
| Grantee user missing, inactive, unverified, or `user.id` fails `IdentifierSchema` | `400 BAD_REQUEST` |
| Case-variant `"user"` email collision | `409 CONFLICT` |
| Wrong password or 5-failure step-up lockout (matching `nautilus-arm.ts` / `academy.ts`) | `403 FORBIDDEN` |
| `revoke` when neither deterministic grant exists | `404 NOT_FOUND` |
| `revoke` when existing deterministic grants are already `revoked` | `409 CONFLICT` |
| `VertexStoreError`: `conflict` | `409 CONFLICT` |
| `VertexStoreError`: `denied` | `403 FORBIDDEN` |
| `VertexStoreError`: `invalid` | `400 BAD_REQUEST` |
| `VertexStoreError`: `stale`, `integrity`, `unavailable` | `503 SERVICE_UNAVAILABLE` |
| Missing `vertexViewerGrants` service, missing `verifyPassword`, audit `intent` failure, or step-up storage error | `503 SERVICE_UNAVAILABLE` |

#### Audit metadata (all keys checked by `hasForbiddenKey`; never includes password)

- `password-*`: `entityId: "none"`, `metadata: { stage }`
- `issue.intent`: `entityId: mutationId`, `metadata: { accountAlias, environment, granteeActorId, ttlHours, reason }`
- `issue.result`: `entityId: mutationId`, `metadata: { accountAlias, environment, granteeActorId, outcome, validFrom, expiresAt, grantIds, reason }`
- `revoke.intent`: `entityId: mutationId`, `metadata: { accountAlias, environment, granteeActorId, targetGrantIds, reason }`
- `revoke.result`: `entityId: mutationId`, `metadata: { accountAlias, environment, granteeActorId, outcome, revokedAt, grantIds, reason }`

### 4.5 Administration UI (`apps/web`)

- `apps/web/src/app/(portal)/settings/administration/page.tsx`: reads `getRequestPortalSession(...)`; renders `<AgentViewerGrantsPageClient />` under `<SectionHeader title="Agent viewer scopes" />` only when `session?.isOwner === true` (non-operator admins and agent-viewer-overlapped admins continue to see Users plus an informational notice without a 403 error banner).
- `apps/web/src/components/admin/viewer-grants-client.ts`: oRPC gateway wrapper and safe error feedback; `viewer-grants-page-client.tsx` imports `createAdminRequestGuard` and `adminFailureKind` from `apps/web/src/components/admin/admin-users-client.ts` (`viewer-grants-panel.tsx` imports only `type AdminFailureKind`).
- `apps/web/src/components/admin/viewer-grants-panel.tsx`: presentational component (viewer eligibility status list, active/partial/expired/revoked grants `<ul>`/`<li>` list with orphaned badge and two-step inline revoke confirmation requiring a 5..280-char reason, grant issuance form with viewer selector, known-scope suggestion chips + manual alias input, `paper`/`live` selector, TTL presets `1h`/`24h`/`7d`/`30d` + custom hours, reason input, password input cleared on submit/error).
- `apps/web/src/components/admin/viewer-grants-page-client.tsx`: state orchestration + injectable gateway for unit testing.

### 4.6 Complete file-change manifest

- **Design:** `docs/vertex-rebuild/designs/agent-viewer-scope-grant-route/{design.md,goldfish_review_report.md,2026-12-01_DRIFT_REPORT.md,before-after.svg,grant-flow.svg}`
- **DB (`packages/db`):**
  - New: `src/server/viewer-grant-audit.ts`, `src/server/viewer-grant-audit.test.ts`
  - New: `src/server/vertex-viewer-grants.ts`, `src/server/vertex-viewer-grants.test.ts`
  - Modified: `src/server/repositories.ts`, `src/server/index.ts`, `src/server/vertex.ts`
- **API (`packages/api`):**
  - New: `src/contracts/vertex-viewer-grants.ts`, `src/contracts/vertex-viewer-grants.contract.test.ts`
  - New: `src/server/vertex-viewer-grants-service.ts`, `src/server/vertex-viewer-grants-service.test.ts`
  - New: `src/server/vertex-viewer-grants.ts`, `src/server/vertex-viewer-grants.test.ts`
  - Modified: `src/contract.ts`, `src/index.ts`, `src/server/context.ts`, `src/server/router.ts`, `src/server/handler.ts`, `src/server/index.ts`, `src/vertex-read.contract.test.ts`, `openapi.json` (generated)
- **Web (`apps/web`):**
  - New: `src/components/admin/viewer-grants-client.ts`, `src/components/admin/viewer-grants-panel.tsx`, `src/components/admin/viewer-grants-page-client.tsx`, `src/components/admin/viewer-grants-page-client.test.tsx`, `src/components/admin/viewer-grants-client.test.ts`, `src/app/(portal)/settings/administration/page.test.tsx`
  - Modified: `src/app/api/orpc/[...rest]/route.ts`, `src/app/(portal)/settings/administration/page.tsx`

## 5. Risks, edge cases, and rollback

| Risk / Edge Case | Mitigation |
| --- | --- |
| Privilege escalation via grant API | Actions hardcoded to `["read"]`, `collectionId` to `null`, `resourceId` to `["account-scope", "portfolio"]`, `environment` to `["paper", "live"]`; closed request-bound service on `ApiContext`; full `canonicalArtifactJson` match inside `privilegedAuthorization.authorize`. |
| Offboarded viewer retains live read access | `list` queries all `av-grant:%` bindings, resolves user emails via `"user"` lookup, and marks non-eligible/offboarded grantees `orphaned: true`; `revoke` targets `granteeActorId` directly without requiring current viewer eligibility. |
| Concurrent `grant` + `revoke` race | Upfront snapshot of both resources' verified versions and one shared clock timestamp forces step 2 to fail closed with `409 CONFLICT`. |
| Partial-failure recovery | Grant writes `portfolio` then `account-scope`; revoke filters to `status === "granted"` and writes `account-scope` then `portfolio`. |
| Password leakage in audit or logs | Password passed only to `verifyPassword`; `hasForbiddenKey` blocks credential keys in `audit_records`; UI clears password on submit/error; `no-store` headers on HTTP responses. |
| Owner approval gate | Security/access change. PR waits for explicit owner decision before merge, QuantVPS web deploy, issuing live grants, and rerunning `vertex-portfolio-states.mjs`. |

### Rollback

- No database migration is added.
- Reverting the PR commit(s) removes `vertex.viewerGrants.*` and the Administration UI section cleanly.
- Any previously issued grants expire automatically at `expiresAt` or can be revoked via the route before rollback.

## 6. Live verification plan (after owner approval and deploy)

1. Owner approves merge and QuantVPS web deploy (`infra/quant-vps/web/README.md`, outside 07:00-16:00 ET).
2. Owner (or authorized step) issues bounded read-only `paper` and `live` grants for the configured agent viewer via `/settings/administration`.
3. Run `node ~/Github/tools/vertex-shot/vertex-portfolio-states.mjs /tmp/vertex-portfolio-states-live` on `omarchy-rig` (headless Chrome, dark mode, 1440px and 375px, projection panel only) and verify paper/live scopes appear and render their actual portfolio source states.
