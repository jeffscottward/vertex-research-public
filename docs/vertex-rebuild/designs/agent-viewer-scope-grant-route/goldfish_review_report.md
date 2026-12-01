# EGM Goldfish Review Report: Agent Viewer Scope Grant Route

- **Target:** `docs/vertex-rebuild/designs/agent-viewer-scope-grant-route/design.md`
- **Review mode:** Consolidated report with all review rubrics (standing owner decision 2026-11-15 / 2026-11-18; auto-selected, no ask menu)
- **Reviewers (4 parallel fresh-context Goldfish agents):**
  - `egm-zoom-out` (`goldfish-zoom-out`): 9 findings (7 Major, 2 Minor)
  - `egm-design` (`goldfish-design-critic`): 10 findings (4 Critical, 4 Major, 2 Minor)
  - `egm-codebase-details` (`goldfish-codebase-details`): 4 findings (1 Critical, 1 Major, 2 Minor)
  - `egm-implementation-readiness` (`goldfish-impl-readiness`): 10 findings (3 Critical, 6 Major, 1 Minor)
- **Resolution summary (auto-accept PROPOSE FIX per owner decision 2026-11-13):**
  - **PROPOSE FIX (applied):** 16 consolidated fixes covering 32 raw findings
  - **CONTEST:** 1 finding (with exact codebase evidence)
  - **DECLINE:** 0 findings
  - **ESCALATE:** 0 findings

## Contested findings

1. **`goldfish-codebase-details` #1 (Critical): Claimed `vertex.experience.portfolio` calls `readContinuity(actor, scope, portfolio.snapshot.streamId)`.**
   - **Verdict:** CONTEST.
   - **Evidence:** In `packages/api/src/server/vertex-experience-reads.ts:543-548`, `portfolio` calls only `requireVertexScope` (`account-scope`) and `readPortfolio` (`portfolio`). `readContinuity` at lines 640-642 belongs to `vertex.experience.inbox` (line 604), not `portfolio`. In `apps/web/src/features/experience/portfolio.tsx:574-618`, `ScopedPortfolio` calls only `services.reads.portfolio`. Granting `account-scope` and `portfolio` is exact and complete for `/portfolio?tab=projection` without widening scope to arbitrary stream IDs.

## Auto-accepted fixes applied to `design.md`

1. Replaced `context.vertexViewerGrantAuthorization` with a closed request-scoped service (`context.vertexViewerGrants`) wired only in `apps/web/src/app/api/orpc/[...rest]/route.ts` and passed through `packages/api/src/server/context.ts`, matching `vertexLocalSetup` (`zoom-out #1`, `design-critic #2`, `impl-readiness #1`, `codebase-details #4`).
2. Updated `authorize(request)` specification to match the exact nested `VertexGrantPrivilegeRequest` shape (`action`, `binding`, `principal`, `version`, `expectedVersion`, `validFrom`, `expiresAt`, `now`), live session/request provenance/non-API-key/TTL/self-grant invariants, and idempotency across `revokeGrant`'s pre-lock and in-lock invocations (`codebase-details #2`, `design-critic #2, #3`, `impl-readiness #1`).
3. Added offboarded/orphaned viewer support: `list` queries `(grantee_actor_id IN configured OR grant_id LIKE 'av-grant:%')` with `LEFT JOIN "user"`, flags `orphaned: true`, and `revoke` accepts `granteeActorId` (or `granteeEmail`) for any managed `av-grant:%` binding even if the user is no longer in `VERTEX_AGENT_VIEWER_EMAILS` (`design-critic #1`, `impl-readiness #5`).
4. Added full `binding_hash`, `record_hash`, `vertex_grant_actions` (`["read"]`), and `VersionSchema` verification to grant reads (`packages/db/src/server/vertex-viewer-grants.ts`, exported via `packages/db/src/server/vertex.ts`), capped at `LIMIT 512`, and dropped the speculative legacy non-`av-grant:` sweep (`zoom-out #3`, `design-critic #3, #10`, `impl-readiness #5, #6`).
5. Locked upfront version snapshot of both resources plus a single shared `clock.now()` timestamp before step 1 of `grant`/`revoke` so concurrent `grant` + `revoke` races fail closed with `409 CONFLICT` (`design-critic #4`, `impl-readiness #7`).
6. Specified `partial` and `expired` revoke behavior: filter upfront to only resources currently in `status === "granted"` in `account-scope` -> `portfolio` order, skip missing or already-revoked resources, return `404` if never granted and `409` if already revoked, and allow `output.grants` cardinality `1..2` (`zoom-out #9`, `design-critic #5`, `impl-readiness #5`).
7. Updated `listKnownProjectionScopes` to union `vertex_account_aliases` and `vertex_projection_heads` for `environment IN ('paper', 'live')` so unconfigured (`not-configured`) accounts are listed alongside active streams (`zoom-out #4`).
8. Replaced `context.observability` with `context.semanticEvents?.emit(...)`, dropped the unindexed `listRecentAuditRecords`/`recentAudit`/UI audit table (YAGNI), separated `audit_records`+`"user"` lookups (`packages/db/src/server/viewer-grant-audit.ts`) from `vertex_*` persistence (`packages/db/src/server/vertex-viewer-grants.ts`), specified `entityId` and redacted `metadata` for all 8 audit actions, and made post-commit `*.result` audit writes best-effort with degraded `semanticEvents` (`zoom-out #2, #5, #7`, `design-critic #6`, `impl-readiness #2, #4, #7`).
9. Documented local `refuseApiKeys` + `requireOwner` in `packages/api/src/server/vertex-viewer-grants.ts` with explicit `AuthAuthorizationError` 401/403 mapping and exact `grant` step ordering (`zoom-out #6`, `codebase-details #3`, `design-critic #7`, `impl-readiness #3, #9`).
10. Added a single normative error-mapping table and aligned password lockout to `403 FORBIDDEN` to match `nautilus-arm.ts` and `academy.ts`, removing `TOO_MANY_REQUESTS` (`zoom-out #8`, `impl-readiness #3`).
11. Added case-variant `"user"` email collision detection (`ambiguous-email` / `409 CONFLICT`) and `IdentifierSchema` validation on `user.id` (`design-critic #8`).
12. Defined exact `list` output Zod schemas, grouped `state` truth table, aggregate timestamp rules, and deterministic sort orders (`design-critic #10`, `impl-readiness #4`).
13. Added `Cache-Control: private, no-store, max-age=0`, `CDN-Cache-Control: no-store`, `Pragma: no-cache`, and `Vary: Cookie, Authorization` for `viewerGrants` HTTP responses (`design-critic #9`).
14. Gated `<AgentViewerGrantsPageClient />` in `/settings/administration/page.tsx` on `session?.isOperator === true`, reused `admin-users-client.ts` helpers, and specified the two-step revoke flow (click Revoke -> required reason `5..280` chars -> confirm) plus password clearing and empty states (`zoom-out #7`, `design-critic #9`, `impl-readiness #8`).
15. Added a complete file-change manifest and tightened Section 3 with a 3-procedure auth test matrix, injected-clock tests, DOM/a11y assertions, and direct `writeStatus` pass-through (`codebase-details #4`, `impl-readiness #9, #10`).
16. Trimmed inline code/SQL snippets in Section 4 to clear architectural invariants (`zoom-out #9`).
