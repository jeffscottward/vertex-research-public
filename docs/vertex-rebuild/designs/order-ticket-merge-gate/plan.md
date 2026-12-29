# Plan: require the owner line for every order ticket file

![Before, the merge gate asks for the owner line only for the position dialog. After, it asks for all five order tickets.](before-after.png)

Card: `merge-conditions-order-ticket-paths`. Kind: bug fix. Baseline commit: `d553a7e3e`.

## Terms

- **Merge gate:** the `Merge conditions` job of `ci.yml`. It runs `scripts/ci/merge-conditions.ts` on every ready pull request (PR).
- **`classifyPath`:** the function in that script that gives each changed file the result `owner-decision` or `none`. It uses path prefixes and words in the path.
- **Review line:** `Agent review: <40-character head SHA>` in the PR body. The gate requires it on every ready PR.
- **Owner line:** `Owner decision: <link>` or `Owner decision: not needed (<reason of 20+ characters>)` in the PR body. The gate requires it when a changed file is `owner-decision`.
- **Merge review:** the full-diff review by a fresh agent that `AGENTS.md` requires before each merge.
- **Order ticket:** a screen that uses the shared review hook `order-review.ts` to preview and send an order. There are five: the position dialog (`position-actions`), the combo dialog (`position-combo-dialog`), the order form (`vertex-orders`), the vertical form (`vertical-ticket`) and the paper ticket (`paper-orders`). A sixth sender, the go-live draft queue, does not use the hook. The gate already covers it through the word `golive`.

## Problem and cause

`AGENTS.md` says that the owner decides changes to live orders and to the limits on them. The only ticket name in the word list is `position-actions`. Thus a PR can change the four other tickets, the send rules or the last server check before a send without the owner line. The review of PR #722 found this.

## Fix

Add a second pattern, `ORDER_TICKET_WORD`, next to `OWNER_DECISION_WORD` in `scripts/ci/merge-conditions.ts`. `classifyPath` tests both. `position-actions` stays where it is.

|Name in the path|What it covers|
|---|---|
|`vertex-orders`, `paper-orders`|order form, paper ticket, their contracts, confirm token, rules, broker gateway, tables|
|`vertical-ticket`, `position-combo-dialog`|the vertical form and the combo dialog|
|`order-review`, `order-step-up`, `order-market`|the shared review hook, the second factor of a send, the halt and price check|
|`order-quote-capture`|the wrapper that runs around each live send|
|`final-gate`, `final-order-gate`, `gex-wall-drift-rules`|the last server check before a send, its panel and its drift rule|
|`attached-exit-plan`|the exit plan that an opening order must have|
|`order-intents`, `order-confirm-nonces`, `order-send-claims`, `order-placement-leases`, `vertex-order-claims`|the records that stop a double send|

Two path prefixes in `packages/api/src` cover the verdict that the last check reads: `contracts/jev-verdict` and `server/jev-verdict`. The word alone would also match its panel, timer and log.

A name matches as whole words anywhere in the path, as the existing words do. The separators are `/`, `_`, `.` and `-`, and a camelCase name splits into words first. For example, `order-step-up` matches `use-order-step-up.ts`, and `order-send-claims` matches `0071_vertex_order_send_claims.sql`. `order-review` does not match `border-review.ts`.

The paper ticket sends no live order. It is in the list because it shares the review hook, the order rules, the confirm token code and the structure checks of the final gate with the live tickets, and PR #722 had to repair all five together.

Rejected: the single word `order`. It also matches order costs and order flow, which only show data.

At the baseline, 169 of 7,280 tracked files ask for the owner line. After the change, 236 do: 67 are added and none is removed.

## Limits

- Every path that matches now still matches. The format of the owner line does not change.
- These files stay outside unless their path contains a listed name: order costs, the payoff chart, the quote book, fill records, the "Drafts and orders" list and order flow.
- The new names do not apply to documents (`docs/`, `*.md`), academy lessons or vendored code, as now.
- Shared files stay outside, because a match would stop many unrelated PRs. The merge review must check order changes in them: `packages/config/src/server.ts`; `apps/web/src/app/api/orpc/[...rest]/route.ts`; `contract.ts`, `server/router.ts`, `server/context.ts`, `server/service-config.ts` and `server/operator-access.ts` in `packages/api/src`; `types.ts` and `passkey-factor.ts` in `packages/auth/src`; `schema/index.ts` and `server/repositories.ts` in `packages/db/src`.
- A migration matches only when its file name contains a listed name or an existing word. `0110_dapper_betty_brant.sql`, which creates the confirm records, does not.
- This change does not touch orders, arming or risk settings. It needs no deploy or restart. CI runs the script from the base commit of the PR, so the rule applies to a run when that base contains this change.

## Risks

|Risk|Answer|
|---|---|
|A PR that does not change what an order can do also needs the line|The author writes `Owner decision: not needed (<reason of 20+ characters>)`. The author does not ask the owner.|
|A future ticket has a name that is not in the list|A send needs the server's confirm token. A test reads `apps/web/src/components` and fails when a file with `confirmToken` is `none`. The test does not find a sender outside that folder; the merge review must find it.|
|A name matches an unrelated file|The list of 67 added files was checked: each file is part of order entry, checks, sending or records, or tests one of these. Tests keep the display files outside.|

## Detailed Implementation Plan

1. In `scripts/ci/merge-conditions.test.ts`, add `ORDER_TICKET_FILES` with at least one real file for each name and prefix above, and `DISPLAY_FILES` with real files that must stay outside. For each file, check that it exists and call `evaluateMergeConditions` with a valid review line and no owner line. An order ticket file gives the `Owner decision:` problem; a display file gives no problem.
2. In the same file, add the folder test: read the non-test `.ts` and `.tsx` files under `apps/web/src/components`, subfolders included, and keep the files that contain the word `confirmToken`. The result must contain the six known senders, and each file must be `owner-decision`.
3. Run `pnpm exec vitest run scripts/ci/merge-conditions.test.ts`. 24 of the 33 new cases fail. The position dialog and the eight display files already have the correct result.
4. In `scripts/ci/merge-conditions.ts`, add the pattern and the two prefixes. Keep the imports to `node:` builtins, because CI copies only this file and `scripts/merge-conditions.ts`.
5. Run the test file again. Run `classifyPath` of the baseline and of the branch over `git ls-tree -r --name-only d553a7e3e`: expect 169 before, 236 after, 67 added, 0 removed. Then run `bun run verify:prepush`.

## Revert

Revert the merge commit. The gate goes back to the old word list.
