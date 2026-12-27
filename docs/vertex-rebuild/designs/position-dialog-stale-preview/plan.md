# Plan: an order preview belongs to the values that asked for it

![Before: a late answer for 1.90 lets Confirm send 1.90 while the field shows 1.50. After: the late answer is dropped, and Confirm sends 1.50 after a new review.](./before-after.png)

Card: `position-dialog-stale-preview`. Kind: bug fix. Baseline commit: `823257038`.

## Problem

An order ticket works in two steps. "Review order" asks the server for a **preview**: the server checks the order rules and returns the checked order. If the order passes, the answer also holds a **confirm token**, which is signed for that exact order and is valid for two minutes. "Confirm" then sends the order of the preview with its token. This plan uses these two button names for all tickets; some tickets use other labels, for example "Send order to IBKR".

The input fields stay editable while a preview request is open. The ticket accepts the answer without a comparison with the fields. If the owner changes the limit or the quantity during the wait, the late answer still opens Confirm, and Confirm sends the older order.

Measured with the mock gateway of the unit tests on the baseline commit:

|Ticket|Field on the screen|Sent by Confirm|
|---|---|---|
|Position dialog, limit|1.50|1.90|
|Position dialog, quantity|1|3|
|Spread close dialog, net limit|-1.50|-1.90|

The server cannot detect this error, because the token matches the older order that the ticket sends.

## Affected tickets

The new tests fail on the baseline for each of these tickets.

|File in `apps/web/src/components/portal/`|Fields and Confirm|What happens now|
|---|---|---|
|`position-actions.tsx`|on the screen together|A late answer opens Confirm for the older limit or quantity.|
|`position-combo-dialog.tsx`|on the screen together|A late answer opens Confirm for the older net limit.|
|`vertex-orders.tsx`, `vertical-ticket.tsx`|the review replaces the form|A late answer replaces the changed form with a review of the older order. The review names the older values.|
|`paper-orders.tsx` (simulated ledger, no broker)|the review opens below the form|A late answer opens a review of the older order. A change after the answer also keeps the older review, and Confirm sends the older order.|

In `vertex-orders.tsx` and `vertical-ticket.tsx`, the screen and the sent order agree, and the baseline does this on purpose. The change is still correct there: the review hides the newer input of the owner behind an older order, and one press sends it.

`golive-draft-queue.tsx` needs no change. It sends one stored order, which has no input fields.

## Fix

The rule for every ticket: **a preview exists only for the values on the screen.** The values are the fields that the ticket sends to the preview.

- A change of such a value drops the preview and abandons an open request. A late answer or a late failure of an abandoned request changes nothing.
- After a change, "Review order" is available at once. The owner does not wait for the abandoned request.
- A change back to the first values does not bring the old answer back. The owner reviews again.
- A second review of the same values keeps the reasons of the first answer on the screen until the new answer arrives, as now.
- A running **send** is different. It keeps the ticket busy until it ends, so a second order cannot start.
- In the two position dialogs, the fields are locked during a send and after it. The result text does not name the price, so the fields must keep the values that were sent. A failed send unlocks them. Locked number fields are read-only and not disabled, so the values stay readable. The paper form stays editable: its tables show the order after a send, and no broker is involved.

One shared React hook holds the preview rule. The hook compares the values of the preview with the values of the ticket in every render, so the rule does not depend on the time at which React runs an effect. The input handlers need no code for it.

The paper checkbox "Fill immediately at limit" is not a value of the preview. Confirm reads its current state, so a change of it keeps the preview.

## Alternatives considered

|Alternative|Reason against it|
|---|---|
|Lock the fields while a preview is open|One preview can wait up to 160 s for the broker bridge. The owner could not correct a price or close the position during that time. It also leaves the paper error after the answer.|
|A "newest request wins" counter in each ticket (as in `order-market-check.tsx`)|The same code five times. Alone it does not drop an answer after a change without a new request.|
|Compare the values only when Confirm is pressed|The ticket would still show "Passes all order rules" for an order that is not on the screen.|
|Cancel the request with an `AbortSignal`|It does not replace the comparison, because an answer can arrive before the cancel. The server counts the request in both cases.|
|Send the fields on the screen with the token, so that the server refuses a difference|The hook already makes the two equal. It would change what five order paths send.|

## Not changed

The server order rules, the confirm token, the size limits, the caps, the kill switch, the API contracts and the format of the requests. Confirm still sends the order inside the preview.

Not in this change: the two-minute life of the token, and the Confirm button that stays after a failed send. Some refusals keep the token valid ("one placement at a time"), so a second press can be correct.

## Risks

|Risk|Control|
|---|---|
|The ticket is freed during a send, and a second order starts.|The hook knows only about previews. The send has its own busy state. New tests change a value during a send, for both dialogs (where the locked fields already prevent it) and for paper.|
|An abandoned request leaves the ticket busy.|The hook reports "loading" only for the values on the screen. New tests change a value and review at once.|
|One error in the hook affects five tickets.|A test with random steps compares the hook with a small model after each step, and checks in every render that the preview is for the shown order. Deliberate errors in the hook and in the busy states must each fail a test.|
|More preview requests reach the server.|A request starts only on a press. The server limits stay: 20 previews per minute for owner orders, shared with cancel previews, and 30 for paper. An abandoned request still counts. At the limit the ticket shows the refusal of the server.|

Revert: revert the pull request. There is no data, migration or configuration.

## Detailed Implementation Plan

### 1. Files

All paths are in `apps/web/src/components/portal/` unless a path is given.

|Action|File|
|---|---|
|Create|`order-review.ts`, `order-review.test.tsx`|
|Modify|`position-actions.tsx`, `position-combo-dialog.tsx`, `vertex-orders.tsx`, `vertical-ticket.tsx`, `paper-orders.tsx`|
|Modify|`position-actions.test.tsx` (covers both dialogs), `vertex-orders.test.tsx`, `vertical-ticket.test.tsx`, `paper-orders.test.tsx`|
|Modify|`docs/vertex-orders.md`|

### 2. The hook

```ts
export const useOrderReview: <Order, Preview>(
  order: Order, // the order that the ticket shows in this render
  request: (order: Order) => Promise<Preview>,
  onError: (failure: unknown) => void // only for the shown order
) => Readonly<{
  ask: () => Promise<void>; // the press on "Review order"
  clear: () => void; // Back, or the order was sent; abandons an open request
  loading: boolean; // the preview for the shown values is open
  review: Preview | null; // the preview for the shown values
}>;
```

- The key of an order is `JSON.stringify(order)`. The order objects are plain data from one builder per ticket. Different valid orders have different keys. An invalid number (`NaN`) becomes `null`; "Review order" is disabled or the form refuses the submit for such a value.
- The state is `null` or a record with the key, `loading` and the preview. `ask` for the same values keeps the preview of the record until the new answer arrives. A failure also keeps it. A record with another key counts as `null` in the same render.
- The cleanup of a layout effect on the key removes the record and abandons the open request. It also runs when the ticket closes, so a late answer sets no state after that. The key pattern comes from `useOrderMarketCheck` in `order-market-check.tsx`.
- `request(order)` runs inside `try`, so a throw and a rejection both reach `onError`.

### 3. The tickets

|File|Order given to the hook|Request|
|---|---|---|
|`position-actions.tsx`|`toPositionOrderInput(draft, qty, price)`|`gateway.preview`|
|`position-combo-dialog.tsx`|`toComboInput(draft, net)`|`gateway.comboPreview`|
|`vertex-orders.tsx`|`toOrderInput(form)`|`gateway.preview`|
|`vertical-ticket.tsx`|`toVerticalInput(form)`|`gateway.comboPreview`|
|`paper-orders.tsx`|`{ mode, order }`, with `mode` `single` or `vertical`|`gateway.preview` or `gateway.comboPreview`, chosen by `mode`; the answer is `{ mode, preview }`|

- `onError` sets the existing `message` state, with `orderErrorMessage`, or `paperOrderErrorMessage` for paper. An error text stays until the next press, as now.
- Remove the `review` state (paper: `singlePreview` and `comboPreview`) and every call that clears it because a value changed. This includes the "Marketable limit" checkbox, the paper mode buttons, the paper `initialDraft` effect and the paper "Close" button of a position. If the values stay equal, the preview stays valid.
- Keep `clear()` for Back, "Edit order", "Edit spread", Cancel review, the paper reset and a successful send.
- `sending` (paper: `acting`) replaces the `busy` state. `busy = sending || loading` keeps all current uses: the buttons, the Escape guard `busyRef` and the market check panel. `busy` disables no input field.
- The two dialogs lock their fields while `sending || sent` is true: `readOnly` for the number fields, `disabled` for the checkbox.
- The market check panel reads the values of the ticket. Remove the `review?.review.order` fallback in the four tickets that have the panel.

### 4. Tests

- `position-actions.test.tsx`, for limit, quantity and net limit: a late answer; two answers in the wrong order; two answers in the right order; a change and a change back; a late failure; the locked fields, Escape and a change during a send; no review after a send.
- `vertex-orders.test.tsx`, `vertical-ticket.test.tsx`, `paper-orders.test.tsx`: a late answer after a change. The two form tickets also: no second send while a send runs. Paper also: a change after the answer, a change of the mode, a change during a send, a send and a reset close the review.
- `order-review.test.tsx`: fixed cases for the basic flow, a throw in the request, `clear()` during a request, a second review of the same values, a request in the same commit as a change, and a closed ticket. Also random changes, presses, answers, failures and `clear()` calls from five fixed seeds (`createSeededRandom` in `apps/web/src/lab/fixtures/core.ts`). After each step, `review`, `loading` and the reported failures must equal a small model: an answer counts only for the latest press, and only if no change or `clear()` followed it. In every render, the preview must be for the order of that render.
- In `paper-orders.test.tsx`, the test for actions that end after unmount used previews. It is now two tests, one for previews and one for a fill.
- Two existing tests assert the old behavior. Change and rename them to expect that the late answer is dropped: "checks the reviewed price when the field changed while the review loaded" in `position-actions.test.tsx`, and "checks the reviewed order, not a form that changed while the review loaded" in `vertex-orders.test.tsx`. The order rule tests in `packages/api` stay unchanged.
- The pull request shows the failing run on the baseline and the runs with the deliberate errors.

### 5. Document and checks

- `docs/vertex-orders.md`, "Confirm step": "A review belongs to the values on the screen: a change of a value drops it and abandons an open preview request, so the send button only sends what the ticket shows."
- Run `bun run check`, the five test files with coverage (100 % for each touched source file) and `bun run verify:prepush`.
- Commits: the hook with the four order tickets, then the paper ticket.

## Acceptance check

- For single and combo tickets, the tests for a late answer and for answers in the wrong order fail on the baseline and pass on the merged head: Confirm sends the values on the screen.
- The order rule tests pass without a change.
- `ci-gate` is green on the exact head that is merged.
