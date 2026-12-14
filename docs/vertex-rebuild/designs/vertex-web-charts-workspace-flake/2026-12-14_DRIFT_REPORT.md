# Drift report 2026-12-14

Checked `plan.md` against `charts-workspace.tsx`, `charts-workspace.test.tsx`, `use-futures-oi.ts` and `use-futures-oi.test.tsx` on branch `ws/charts-workspace-test-tsx`.

## plan.md

- Fixed in code before this report: the test comment in `settleAfterTeardown` said React reads `window` "in every state update"; the plan says an update made outside a React event. The comment now matches the plan.
- Fixed in code before this report: the component comment and the StrictMode test comment said StrictMode "unmounts and mounts again"; the plan defines it as setup, cleanup and setup again with refs kept. Both comments now match.
- Fixed in code before this report: the test "sends the requests of the default gateways to the file's fetch stub" was inside the describe block `ChartsWorkspace order-flow marks`; it is now in `ChartsWorkspace loads that settle after the page is gone`, with the other tests of this plan.
- No other drift detected.
