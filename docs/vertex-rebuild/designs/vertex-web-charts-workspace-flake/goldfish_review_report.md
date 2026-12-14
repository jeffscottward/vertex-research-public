# Goldfish Annotated Review Report

**Target:** `docs/vertex-rebuild/designs/vertex-web-charts-workspace-flake/plan.md` (lines 1-60 of the reviewed version; FeatureRange 1-48, DetailedRange 49-60)

Resolution gate: Auto accept (standing owner rule 2026-11-13). Every PROPOSE FIX is applied to `plan.md`; CONTEST and DECLINE findings are recorded here. No ESCALATE findings. Findings raised by more than one reviewer are merged; the reviewer list names each source.

## Prioritized Findings & AI Suggestions

### [Issue 1] [`Structural7`] - Severity: Blocker

- **Affected Scope:** Lines 56-60 (Alternatives)
- **Discrepancy Description:** The Alternatives section sat after the Implementation Plan, outside the FeatureRange.
- **Rationale:** The feature-spec standard requires an evaluation of alternatives in the feature range.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Section order is a document defect.
- ***Proposed Edit:*** Move `## Alternatives` before `## Risks and mitigations`; shorten Fix step 2 so the rejected option is described once.

### [Issue 2] [`Design7`, `StyleFeature7`, `ZoomOut5`, `Codebase9`, `ZoomOut8`] - Severity: Major

- **Affected Scope:** Lines 15, 26 (Overview, Non-goals)
- **Discrepancy Description:** "Three loads" undercounted: the order-flow marks load is inside `ChartsWorkspace`. Futures open interest, expected move and gamma levels are hooks, not child panels, and `use-futures-oi.ts` does not drop a late result after unmount. `PaperOrders` sets state after `await` with no guard.
- **Rationale:** The goal "no load sets state after unmount" was checked against a wrong list.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Verified in `use-futures-oi.ts` (cleanup does not bump `generation`; a late ready result with a series reached `setSettled`). Fixed in code (commits `d19f5d5f2` failing test, `4b3c8e8ef` fix). `PaperOrders` is an order path (AGENTS.md: own PR), so it moves to card `vertex-web-unit-fetch-guard`.
- ***Proposed Edit:*** Overview names four loads and the futures OI gap; Fix step 3 adds the hook; non-goals list the remaining hooks and move `PaperOrders` to the follow-up card.

### [Issue 3] [`ZoomOut5`, `Catalyst5`, `Design7`, `ZoomOut8`] - Severity: Major

- **Affected Scope:** Lines 23-24, 30 (Non-goals), Alternatives
- **Discrepancy Description:** The shared cause (default gateways send real `fetch` in jsdom tests) is fixed one file at a time; a `setupFiles` stub is not evaluated and no follow-up is named.
- **Rationale:** Each new test file can bring the same failure back.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid as a document gap. The shared stub changes every web test file, so it is a separate card, filed as `vertex-web-unit-fetch-guard`.
- ***Proposed Edit:*** Add the rejected-here alternative and the card name.

### [Issue 4] [`Comprehension6`] - Severity: Major

- **Affected Scope:** Lines 42, 50
- **Discrepancy Description:** The fetch stub never settles, but the helper "settles the requests": the plan did not say the late-load tests use injected gateway promises.
- **Rationale:** A fresh reader sees a contradiction.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Comprehension gap.
- ***Proposed Edit:*** Implementation step 1 lists the five test gateways and says no late load uses `fetch`.

### [Issue 5] [`Comprehension6`, `StyleFeature7`, `ZoomOut8`] - Severity: Major

- **Affected Scope:** Line 13, Terms
- **Discrepancy Description:** "Web unit lane", `verify:prepush` and "gate" were undefined; the plan did not say why one unhandled rejection fails a run where all tests pass.
- **Rationale:** This is the premise of the document.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Comprehension gap.
- ***Proposed Edit:*** Terms define the web unit lane and state that Vitest fails a run on an unhandled error.

### [Issue 6] [`Comprehension6`, `Design7`, `StyleFeature7`, `Structural7`] - Severity: Major

- **Affected Scope:** Line 47 (Coverage risk)
- **Discrepancy Description:** Numbers without the rule; baseline (merged suite) compared with one-file numbers.
- **Rationale:** The reader cannot tell whether the risk is resolved.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** State the baseline rule, say the one-file numbers are a lower bound, and say the baseline is not raised.

### [Issue 7] [`Comprehension6`] - Severity: Major

- **Affected Scope:** Lines 18, 35, 42
- **Discrepancy Description:** "Gateway", "browser client" and "oRPC link" were not defined.
- **Rationale:** Fix step 3 depends on when the link reads `fetch`.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Comprehension gap.
- ***Proposed Edit:*** Terms define gateway, default gateway and oRPC.

### [Issue 8] [`StyleFeature7`] - Severity: Major

- **Affected Scope:** Line 33 (StrictMode term), line 40
- **Discrepancy Description:** "Mounts again" implies a remount that resets refs; the fix depends on refs surviving.
- **Rationale:** The argument against the PR #212 form needs the exact behavior.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** StrictMode runs setup, cleanup, setup again, keeping state and refs; "first/second effect run".

### [Issue 9] [`StyleFeature7`] - Severity: Major

- **Affected Scope:** Line 28
- **Discrepancy Description:** "This page is research-only" is false: the page has a paper-order ticket.
- **Rationale:** The safety claim must be exact.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid (`PaperOrders` in `charts-workspace.tsx`).
- ***Proposed Edit:*** "The paper ticket and any order, arming or risk path: this change does not touch them."

### [Issue 10] [`Catalyst5`, `ZoomOut5`, `Design7`] - Severity: Major

- **Affected Scope:** Lines 25, 59
- **Discrepancy Description:** The two-request cost of the separate-effect option exists only in development; the goal looked like a new optimisation; the memoized-promise option was not considered.
- **Rationale:** Rejections need concrete trade-offs.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** Goal says it keeps the current `started` behavior and names the `PACED` cost; Alternatives add the memoized-promise option with its reason.

### [Issue 11] [`Catalyst5`] - Severity: Major

- **Affected Scope:** Lines 37, 53 (fetch stub)
- **Discrepancy Description:** Passing fake gateways in the two deep-link tests would do; the CME test asserted an oRPC wire path.
- **Rationale:** Couples a deep-link test to API routes.
- ***AI Suggestion:*** PROPOSE FIX (partly CONTEST)
- ***Justification:*** The wire-path assertion is moved to its own test that clears the stub first (commit `84eeb254a`; this also answers `Codebase9` nit 5). Passing fakes in two tests is contested: most other tests in the file also leave gateways out (open interest, paper orders, options chain, flow snapshot, order flow; see the `ChartsWorkspace` props), so the file would still send real requests.
- ***Proposed Edit:*** Alternatives record the rejected option; Implementation step 3 names the dedicated test.

### [Issue 12] [`Design7`] - Severity: Major

- **Affected Scope:** Lines 37-42
- **Discrepancy Description:** React `Activity` breaks the assumption that a cleanup is followed by a setup or a permanent unmount.
- **Rationale:** A hidden tree would drop the result and `started` blocks a new load.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid as a tripwire; `apps/web` has no `Activity` and no `cacheComponents` today (checked with grep), so no code.
- ***Proposed Edit:*** Risk entry with the condition that requires rework.

### [Issue 13] [`Design7`] - Severity: Major

- **Affected Scope:** Lines 9-21
- **Discrepancy Description:** No success metric for a flake.
- **Rationale:** Fail-first tests show the mechanism, not lane stability.
- ***AI Suggestion:*** CONTEST
- ***Justification:*** `ZoomOut8` is right: the new tests force the exact late-settle timing, so they reproduce the failure the same way on every run (verified: they fail on the old component at base `b76608684`, 2 unhandled rejections each). The acceptance check in the card's task file requires `verify:prepush` with 0 unhandled errors and PR CI green on the exact head. A repeat run was made anyway (20 runs of both test files, recorded in the PR).
- ***Proposed Edit:*** none.

### [Issue 14] [`Readiness9`, `StyleDetailed9`, `Codebase9`] - Severity: Major

- **Affected Scope:** Lines 51-53 (helper)
- **Discrepancy Description:** How the helper catches rejections and restores `window` was not stated; step 3 changed an undescribed restore.
- **Rationale:** Leaves a choice to the implementer.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** Step 1 gives the full mechanism, including why not `vi.unstubAllGlobals()`.

### [Issue 15] [`Readiness9`] - Severity: Major

- **Affected Scope:** Line 51
- **Discrepancy Description:** The describe block did not say which gateways it supplies.
- **Rationale:** Default gateways would add real requests.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** Step 1 lists the five gateways and their fixtures.

### [Issue 16] [`Readiness9`] - Severity: Major

- **Affected Scope:** Line 51 (commit order)
- **Discrepancy Description:** The test-first commit leaves the code red.
- **Rationale:** Each phase should stay buildable and testable; bisect hits a red commit.
- ***AI Suggestion:*** CONTEST
- ***Justification:*** The card asks for "a regression test that fails first", and the same order was accepted in PR #212 (commits `6e1f507c` test, `0e7e3d87` fix). The repository merges PRs with a merge commit (`scripts/merge-pr`), so `git bisect --first-parent` does not stop on the test commit; `verify:prepush` and CI check the head.
- ***Proposed Edit:*** Step 1 states this.

### [Issue 17] [`Codebase9`, `StyleDetailed9`, `Readiness9`] - Severity: Major

- **Affected Scope:** Line 52 (guard placement)
- **Discrepancy Description:** The step did not say the check goes after the `await`, in both branches, and that the synchronous `loading` updates stay unguarded.
- **Rationale:** A literal reading could check before the request settles.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** Fix step 1 and Implementation step 2 state the placement.

### [Issue 18] [`Codebase9`, `Readiness9`] - Severity: Major

- **Affected Scope:** Lines 49-55 (file list)
- **Discrepancy Description:** No Create/Modify marks; docs files missing.
- **Rationale:** A write allowlist taken from the plan would block them.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** A "Files" line under Implementation Plan.

### [Issue 19] [`StyleDetailed9`, `Readiness9`, `Codebase9`] - Severity: Major

- **Affected Scope:** Line 54 (Verify)
- **Discrepancy Description:** No pass criteria; no Biome command; mixed working folders; bare `tsc`.
- **Rationale:** Verification must be exact.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** Step 5 gives each command, its folder and its expected result.

### [Issue 20] [`StyleDetailed9`, `Codebase9`] - Severity: Major

- **Affected Scope:** Line 60
- **Discrepancy Description:** "Three gateway contracts" is three methods of two interfaces.
- **Rationale:** Miscount.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** Name the three methods and two interfaces; add the production cost of not aborting (`Catalyst5` nit 5).

### [Issue 21] [`Structural7`] - Severity: Major

- **Affected Scope:** Lines 43-48 (Risks)
- **Discrepancy Description:** No security or scalability entry.
- **Rationale:** The standard asks for them.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid; one combined line.
- ***Proposed Edit:*** "Security and scalability: no change ...".

### [Issue 22] [`ZoomOut8`] - Severity: Major

- **Affected Scope:** Lines 26, 50-55
- **Discrepancy Description:** The branch has the futures OI fix, which the plan did not describe.
- **Rationale:** Plan and branch must match.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid.
- ***Proposed Edit:*** Fix step 3 and Implementation step 4.

### [Issue 23] [`Structural7`, `Comprehension6`, `StyleFeature7`, `Design7`] - Severity: Nit

- **Affected Scope:** Line 13
- **Discrepancy Description:** `charts-workspace.tsx:943` is a pre-fix line.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Pin to base commit `b76608684`.
- ***Proposed Edit:*** "at base commit `b76608684`".

### [Issue 24] [`Comprehension6`, `StyleFeature7`, `Design7`] - Severity: Nit

- **Affected Scope:** Line 16
- **Discrepancy Description:** "React reads `window.event` in every state update" is too broad and has no source.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** `resolveUpdatePriority` reads it for an update outside a React event.
- ***Proposed Edit:*** Reworded with the function name.

### [Issue 25] [`Structural7`, `Comprehension6`, `StyleFeature7`, `StyleDetailed9`, `ZoomOut5`, `ZoomOut8`] - Severity: Nit

- **Affected Scope:** Various (Terms order, term consistency, generation counter, "stays false", test count, `offline`, CME test name, PR #212 link, heading casing, "harmless", "waits one timer turn", helper name, verdict form in Alternatives, Risk 1 placement, existing mounted-ref pattern)
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Each is a one-clause wording fix.
- ***Proposed Edit:*** Applied throughout; Terms moved first; PR #212 linked; mounted-ref precedents cited.

### [Issue 26] [`ZoomOut5`, `ZoomOut8`] - Severity: Nit

- **Affected Scope:** Lines 50-54 (test detail)
- **Discrepancy Description:** Exact assertions in the plan will drift from the code.
- ***AI Suggestion:*** PROPOSE FIX (partly DECLINE)
- ***Justification:*** Exact counts are removed (steps say what each test proves). The mechanism details stay, because Stage 9 reviewers needed them to implement without choices.
- ***Proposed Edit:*** Steps 1 and 3 rewritten.

### [Issue 27] [`ZoomOut5`] - Severity: Nit

- **Affected Scope:** Line 52 (helper copied from `papers-workspace.test.tsx`)
- ***AI Suggestion:*** DECLINE
- ***Justification:*** Extraction to `apps/web/src/test/` is listed as optional work in card `vertex-web-unit-fetch-guard`, where the shared stub would replace both per-file stubs.

### [Issue 28] [`Catalyst5`] - Severity: Nit

- **Affected Scope:** Lines 17, 35 (`void` promises without a final handler)
- ***AI Suggestion:*** DECLINE
- ***Justification:*** Each load already has `try`/`catch`; the `catch` branches call pure functions over the error (`describeAgentOpsFailure`, `isOperatorAccessDenied`, `describeMarketDataFailure`). A `fireAndForget` helper is speculative.

### [Issue 29] [`Design7`] - Severity: Nit

- **Affected Scope:** Lines 40, 44 (never-settling stub vs rejecting stub)
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** One sentence: never-settling keeps panels in the loading state the tests expect; a rejecting stub would change rendered states.
- ***Proposed Edit:*** Fix step 4.

### [Issue 30] [`Comprehension6`, `StyleFeature7`] - Severity: Nit

- **Affected Scope:** Lines 3-4 ("card", "job agent", "EGM consolidated report")
- ***AI Suggestion:*** DECLINE
- ***Justification:*** Process metadata used by every plan in `docs/vertex-rebuild/designs/`; it is not part of the design.
