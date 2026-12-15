# Intermediate Zoom Out Report (Stage 8)

**Target:** `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/plan.md` (full file, lines 1-160)
**Reviewer:** `egm-zoom-out` (evaluating Stages 5–7 findings and proposed mitigations)

## Findings

1. **Major** — Critic `egm-design` #2; Stage 5 `egm-inventive-catalyst` #1 & `egm-zoom-out` #2: Adding an `onUnstubbed` callback and an env-gated audit/strict mode violates YAGNI and adds untested/unused configuration surface under the 100% coverage gate. Keep the guard simple (immediate `Promise.reject(...)`), narrow Goal 2 accurately, and fix the `afterEach` rationale in Alternatives.
2. **Major** — Stage 5 `egm-inventive-catalyst` #3: Extracting a shared guarded-async React hook for `PaperOrders` and `SignalAlertsSection` is premature abstraction for two diverging lifecycles. Keep local `mounted` refs and `runAction`/`run` inside the two components.
3. **Major** — Stage 5 `egm-zoom-out` #3; Comprehension Nit #1: Create one minimal shared helper `apps/web/src/test/settle-after-teardown.ts` for `paper-orders.test.tsx` and `signal-alerts-section.test.tsx`, but do not refactor unrelated pre-existing test files (`charts-workspace.test.tsx`, `papers-workspace.test.tsx`, `use-futures-oi.test.tsx`).
4. **Major** — `plan.md:50-93`; Critic `egm-design` #4: Lift `Design §1–§3` to architectural contracts and invariants (moving code-level mechanics into `## Implementation Plan`). Adopt per-effect `let active = true` cancellation for `SignalAlertsSection.load`, and keep `run(request, apply)` single-stage rather than splitting `check` into a multi-stage pipeline.
5. **Nit** — Critic `egm-design` #3: Scope the three lab test stubs to their exact leaked URLs inline (3 lines per file, delegating all other URLs to the saved guard); do not create a reusable URL-matching fetch-mock utility or edit runtime lab modules.
6. **Nit** — Critic `egm-design` #1, #5, #6, #7; Structural #1–#5; Style #1–#3: Accepted without scope creep (`scripts/ci/ci-changes.sh` `touches_debate` updated alongside `test-timeout-setup.ts`; delete redundant `Security and trading scope` bullet per Style #1).
