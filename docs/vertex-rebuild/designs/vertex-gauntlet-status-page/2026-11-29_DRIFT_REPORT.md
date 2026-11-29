# Drift report, 2026-11-29

Design document against code, read by a fresh agent at the last code commit of the pull request (after review round 2). The check found 4 contradictions and 11 omissions. The 4 contradictions and 5 of the omissions are corrected in the plan. The list below holds the 6 differences that remain; each is an omission of detail that the code holds and the plan does not repeat.

## plan.md

- Omission: the plan has no table of the printed name, the group and the link of each record type. They are constants in `packages/api/src/system-status.ts` (five groups: operations, strategies, research, alerts, portfolio). The page leaves an empty group out (`apps/web/src/components/portal/system-status-model.ts`).
- Omission: the plan names four metrics ("Snapshot time", "Newest record", "Last failure", open alert keys). The other metric labels of the service rows (for example "Answered reads", "Failed reads", "On schedule", "Overdue", "Running", "Snapshot age", "Reported restarts", "Records read", "Gateway", "Account mode") are only in `packages/api/src/system-status.ts`.
- Omission: the plan speaks of "the probe id" and "the fixed text of the probe" and lists neither. The 15 pairs are in `packages/api/src/server/system-status.ts`. The probe event also holds the fields `action`, `entityType`, `source` and the procedure name of the request.
- Omission: a record card with a time prints "Updated" and the time; the summary panel prints the check time with the count of services and record types (`apps/web/src/components/portal/system-status-workspace.tsx`). The plan gives the text of a card without a time only.
- Omission: `tests/e2e/fixtures.ts` also has a new key order in one option object of `signInAs` (no change of behaviour). The file table names the exported constant only.
- Omission (figure): the figure `docs/vertex-rebuild/system-status-before-after.svg` is a mock. Its filter button "Issues" and its card "Needs review" have other labels on the page ("Needs attention", "Records needing review").

Not checked by the drift agent: the commit ids in the plan (it had no git access), the total of about 70 SQL statements for each request (its parts match the code), and the check commands (not run by it; every file and script that they name exists).
