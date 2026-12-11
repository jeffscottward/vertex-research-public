# Vertex Attached Exit Orders, Trade Journal & Interactive Payoff Graph

![Before vs After & Data Flow](attached-orders-journal-flow.svg)

## Source Requirements

From Instagram post `https://instagram.com/p/DgyVh15gOgZ/` ("Video by otso3043" / "Daily Insider") and owner request (2026-12-11, owner Discord message (private)):

1. **Three numbers set before entry**: every opening trade defines an exact entry price, a profit target, and a maximum loss / stop exit before clicking buy.
2. **Two-sided attached exit enforcement**: every Vertex opening order must have an exit order prepared for both sides (profit target + stop/loss protection, like IBKR attached/bracket orders).
3. **Standing Vertex rules preserved**: options only (no shares ever), defined risk always, 2% max-loss gate (enforced by `final-order-gate.ts`), and `GOLIVE_EXIT_RULE` (`owner_standing_rule_v1`).
4. **Complete trade journaling**: log every trade (winners and losers) with its entry thesis, both prepared/attached exit sides, and execution details.
5. **Dashboard visibility + clickable payoff graph**: show prepared and submitted attached orders clearly in the Vertex dashboard, and make each order clickable to open an interactive profit-range / payoff graph (supporting light, dark, and system themes via semantic tokens) showing entry, profit target, stop/max-loss, breakeven, and profit range.

## Architecture & Scope (Post-EGM Resolution)

### 1. Attached Exit Plan Contract & Validation (`packages/api`)

- **(Create) `packages/api/src/contracts/attached-exit-plan.ts`**:
  - `AttachedExitPlanSchema`: strict Zod schema with `profitTargetPrice` (finite number >= 0), `stopLossPrice` (finite number >= 0), and `entryThesis` (trimmed string, 1..500 chars).
  - Pure `validateAttachedExitPlan(input)` function focused strictly on two-sided exit price-ordering math and risk/reward computation (does not duplicate `final-order-gate.ts` options-only or 2% NLV checks):
    - For debit / long-option entries (`entryPrice > 0`): requires `profitTargetPrice > entryPrice` and `0 <= stopLossPrice < entryPrice`.
    - For credit vertical entries (`entryPrice < 0`, `credit = Math.abs(entryPrice)`, `spreadWidth` derived from `Math.abs(legs[0].strike - legs[1].strike)`): requires `0 <= profitTargetPrice < credit` and `credit < stopLossPrice <= spreadWidth`.
    - Computes `maxProfitUsd`, `maxLossUsd`, and `riskRewardRatio`.
- **(Modify) `packages/api/src/contracts/vertex-orders.ts`**:
  - Add optional `attachedExitPlan: AttachedExitPlanSchema.optional()` to `VertexOrderInputSchema`, `VertexComboInputSchema`, and `VertexOpenOrderSchema`.
- **(Modify) `packages/api/src/index.ts`**:
  - Re-export `./contracts/attached-exit-plan.ts`.
- **(Modify) `packages/api/openapi.json`**:
  - Regenerate OpenAPI spec after contract update.
- **(Modify) `packages/api/src/server/vertex-orders-rules.ts`**:
  - Add `attachedExitPlan?: AttachedExitPlan | undefined` to `GatewayOpenOrder`.
  - Integrate `validateAttachedExitPlan` into `evaluateOrder` (when `opening` is true) and `evaluateOpeningCombo` (not `evaluateCombo`, which is close-only), with an optional 4th parameter `options?: Readonly<{ requireAttachedExits?: boolean }>` so existing 3-arg callers remain backward-compatible while opening-order enforcement rejects missing or invalid two-sided exit plans.

### 2. Trade Journal Plan Integration (`apps/web/src/components/portal/`)

- **(Modify) `apps/web/src/components/portal/trade-journal-model.ts`**:
  - Add `JournalAttachedTradePlan` type and `mergeJournalPlansWithFills(plans, executions)` pure helper joining by `orderRef` / `permId` / `symbol` so every planned/submitted trade records its entry thesis, both attached exit sides (profit target + stop/loss), and execution outcome (winners & losers).
- **(Modify) `apps/web/src/components/portal/trade-journal.tsx`**:
  - Accept optional `plans?: readonly JournalAttachedTradePlan[]` prop on `TradeJournal` / `JournalReport`.
  - Render the "Planned & Attached Exit Journal" section even when `executions.length === 0` if `plans.length > 0`.

### 3. Dashboard Display & Clickable Payoff Graph (`apps/web/src/components/portal/`)

- **(Create) `apps/web/src/components/portal/order-payoff-model.ts`**:
  - Pure payoff-curve model computing breakeven, profit range, loss zone, max profit, max loss, and risk/reward ratio for single-leg options and vertical spreads (debit or credit).
- **(Create) `apps/web/src/components/portal/order-payoff-chart.tsx`**:
  - Semantic-token SVG payoff chart (works cleanly in both light and dark modes, responsive down to 375px mobile) displaying shaded profit/loss zones and vertical markers for Entry, Breakeven, Profit Target, and Stop / Max-Loss.
- **(Create) `apps/web/src/components/portal/order-payoff-dialog.tsx`**:
  - Built on `@darkfactory/ui/client/dialog` (`Dialog`, `DialogContent`, `DialogBody` — preserving Radix focus trap, `Escape` handling, ARIA wiring, and `size-11` close button).
  - Shows contract label, entry thesis, both attached exit sides (TP + SL), KPI strip, and `OrderPayoffChart`.
- **(Modify) `apps/web/src/components/portal/drafts-and-orders-model.ts`** & **(Modify) `apps/web/src/components/portal/drafts-and-orders.tsx`**:
  - Extend `DraftRow` and `OrderRow` with nullable `attachedExitPlan: AttachedExitPlan | null` and `payoffInput: OrderPayoffInput | null`.
  - Display clear TP / SL badges on each prepared draft and working order.
  - Keep `<Link href={draft.href}>` for draft navigation and add a sibling `min-h-11` "Payoff" `<button type="button">` on drafts and working orders to open `OrderPayoffDialog`.

## EGM Review Summary

- Reviewed by `egm-codebase-details` and `egm-zoom-out` (Consolidated report, Auto accept).
- All 13 PROPOSE FIX findings resolved in this revision (0 CONTEST, 0 DECLINE, 0 ESCALATE).

## Acceptance & Verification

1. Independent unit & edge-case tests: `packages/api/src/attached-exit-plan.test.ts`, `apps/web/src/components/portal/order-payoff-model.test.ts`, `apps/web/src/components/portal/drafts-and-orders.test.tsx`, `apps/web/src/components/portal/trade-journal.test.tsx`.
2. Regenerate `packages/api/openapi.json` and run `bun run verify:prepush`.
3. Verify in headless Chrome (dark + light mode, 375px mobile screenshot).
4. Fresh-context code-diff review (`Agent review: <40-char SHA>` and `Owner decision:` line in PR body).
