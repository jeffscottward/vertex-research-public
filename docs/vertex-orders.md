# Owner order screen (Portfolio > Orders)

Owner decision 2026-10-22: a submit/cancel screen for option orders, with a confirm step for
every order and every cancel. It grew out of the order screen of Gamma Forge, the earlier version of Vertex.

## Safety model

- **Off by default.** Live orders need BOTH `VERTEX_ORDERS_ENABLED=true` and the repo-wide
  submission gate `VERTEX_ORDER_SUBMISSION=enabled` (default `disabled`), plus
  `VERTEX_ORDER_BRIDGE_URL` and `VERTEX_ORDER_BRIDGE_TOKEN`. Otherwise the server selects the
  in-memory mock gateway for every call. Nothing reaches IBKR. The screen shows "Orders
  disabled". Turning the flags on in production is the owner's decision (owner chose the live
  path on 2026-11-04; the flip itself needs one more FIRSTMATE ask).
- **Server-side rules** (`packages/api/src/server/vertex-orders-rules.ts`), applied on preview
  and again on submit from a fresh account snapshot:
  - options only for NEW positions — no shares ever, long or short, on any engine or book unless
    an explicit owner exception is set (owner decision 2026-12-10, owner Discord message (private));
    held shares (STK, which includes ETFs) can always be closed or reduced (owner 2026-11-04: every
    held position has a working Close); closing and reducing is
    never blocked by `OPTIONS_ONLY`, unknown NLV, the max-loss gate or the kill switch, only by a
    resting order on the same contract or shares (for example a stop or a conditional exit: cancel
    it first) or a working combo on the name;
  - limit orders only;
  - calls and puts (the Vertex order tail places both);
  - no legging out: on a name with two or more option legs and at least one short leg (a
    spread), a single-leg closing order is refused; the spread closes as one combo;
  - premium per name, including held option premium and resting BUY option orders (share
    positions are not counted): the LEAPS cap for LEAPS and the short-dated cap for shorter
    expiries; a short-dated buy must also keep the name's total option premium within the LEAPS
    cap. The caps are not set in Vertex. Each account snapshot carries `caps`
    (`leapsMinDays`, `leapsPct`, `shortPct`): the bridge reports the live gateway's effective
    values (`market_watch/premium_caps.py`), so the screen never promises more than the gateway
    accepts. Before market-watch-bot b218d58 is live the gateway uses 2% for LEAPS too. The mock
    reports 365 days / 6% / 2%;
  - max loss (owner hard gate 2026-11-02): an opening BUY whose premium is above 2% NLV is
    refused, even inside the per-name cap; closing orders are exempt;
  - SELL only closes held contracts (no naked short): sell-to-open is only allowed as a leg of a
    defined-width spread, which a single order never is;
  - the kill switch blocks opening and increasing orders only; every close (single, share or
    combo) stays available (owner 2026-11-04: "close button no matter what"); `OPTIONS_ONLY`
    must be reported on for new positions;
  - unknown net liquidation, an expired date or a duplicate open order for the contract block
    the order.
- **Confirm step.** `vertexOrders.preview` returns the review and a signed confirm token (HMAC,
  2 minutes, one use, bound to the user and the exact order). `vertexOrders.submit` refuses a
  missing, changed, expired or reused token. Cancel uses the same two steps
  (`cancelPreview`, `cancel`). There is no bulk send.
  A review belongs to the values on the screen: a change of a value drops it and abandons an open
  preview request, so the send button only sends what the ticket shows
  (`apps/web/src/components/portal/order-review.ts`).
- **Access.** Owner only: operator allow-list (`VERTEX_OPERATOR_EMAILS`) AND the admin role.
  Non-admin operators and read-only agent viewers (`VERTEX_AGENT_VIEWER_EMAILS`) see the read-only
  Portfolio monitor without order buttons, the Vertex orders tab or `vertexOrders.status` calls,
  and the server still refuses every `vertexOrders.*` call for non-owners with 403. Agent API keys
  and MCP tools cannot reach `vertexOrders.*`. The oRPC handler origin check blocks cross-site
  POSTs (CSRF).
- **Rate limit.** Per user and per minute: 20 previews, 5 submits or cancels, 30 market checks.
- **One placement at a time.** While a `submit` or `comboSubmit` is placing, a second one is
  refused with `RATE_LIMITED` and keeps its confirm token. Each placement reads the account after
  the previous order is placed, so parallel submits cannot pass a per-name cap or the 2% max-loss
  gate together on one stale snapshot. The guard is a lease that ends after two bridge timeouts
  (account read and place) plus 30 s, so a cancelled request cannot block placements for longer.
  After the lease ends, a live order intent whose outcome is still unknown refuses new orders
  (see "Unknown outcome"). Cancels are not gated.
- **Replay.** The used-nonce list is per process (per Worker isolate). The nonce is also the
  IBKR `orderRef` (`vertex-<nonce>`). A replay on another isolate is blocked ONLY if the
  bridge refuses an `orderRef` that was already used, as `mode_place_option` does today. This is a
  hard requirement for the bridge.
- **Audit.** Previews and results are emitted as `vertex.orders.*` semantic events (user id,
  contract, side, quantity, limit, mode, result; never account numbers). Submit and cancel first
  write a `submitIntent`/`cancelIntent` record; if that write fails (no event port, sink error,
  sink reports failed) the request is refused with `AUDIT_UNAVAILABLE` and nothing reaches the
  gateway. The record goes to the structured log sink (evlog), not to Postgres.
- **Unknown outcome** (state-machine audit 2026-11-03). Submit writes an order intent to Postgres
  (`audit_records`, entity type `vertex_order`, `packages/db/src/server/order-intents.ts`) before the
  gateway call, then a result row: `placed`, or `unknown` when the call fails or times out (the
  order may still reach IBKR). Live mode refuses preview and submit with `AUDIT_UNAVAILABLE` when the
  intent store is missing or the intent row fails. Every preview and submit first reconciles unknown
  intents from the last 7 days against the fresh account: the `orderRef` in open orders resolves as
  `open` at once. After 10 minutes a changed position in the contract resolves as `position-changed`,
  an unchanged one as `not-found`. Submits are placed one at a time (see "One placement at a time"). While an intent is still unknown, every new order is refused with a reason that
  names it.
- **Go-live once only, across processes.** An order sent for a go-live draft (`goLiveDraftId`)
  has a fixed `orderRef` and writes its intent row with `recordIntentOnce`: one transaction claims
  `(order_ref, attempt)` in `vertex_order_send_claims` and writes the intent, so of two web
  processes sending the same draft exactly one reaches the gateway; the other is refused as
  `GO-LIVE DRAFT_ALREADY_SENT`. A bridge refusal (`refused`) frees the draft for the next attempt
  (docs/vertex-rebuild/golive-draft-queue.md, "Once only, also across web processes").
- Only option orders can be cancelled here. Share stop orders protect positions and are shown
  as "Not cancellable here".

## Market checks (advice in the ticket)

Owner decision 2026-12-25 (start approval; owner Discord message (private)). The order form, the vertical ticket and the
position and spread dialogs show a "Market check" panel (`apps/web/src/components/portal/order-market-check.tsx`). It
reads `vertexOrders.marketCheck`, which asks the read-only `vertex-history` service (`GET /order-market`), never the order
bridge. It works in simulated mode too, because it reads market data only.

- **Halt.** A red warning when IBKR reports that the stock is halted. "Not halted" is shown only from live data that is
  at most 30 s old; anything else is "Halt status unknown" with the reason and the age.
- **Price step.** For a single order, a note when the limit in the field does not fit the price step of the contract
  (IBKR market rule, for example $0.01 below $3.00 and $0.05 from $3.00), with the two nearest prices that fit. For an
  option it is the largest step that any of its exchanges reports, because IBKR's `SMART` rule can say $0.01 for a class
  with $0.05 or $0.10 steps (from the release of `vertex-history` 1.14.0). A combo gets no note: IBKR reports no step for
  it, and exchanges take finer net prices.
- **Suggested limits.** Wait, middle and fill sooner, from a live bid and ask of every leg, rounded to the price step
  (for a combo, the largest step of its legs). None during a halt, outside the regular session, without a price step,
  or from a missing, old, one-sided or crossed quote. No middle in a wide market.
- **Advice only.** No order rule, cap, gate, confirm token or button depends on it. It never changes a price: a press on
  a price does what typing does, and an existing review is cleared.
- **Reads.** When the contract is complete, on "Check again", and when a review opens on data older than 10 s. No polling,
  because a read uses market data lines that the live engine shares.

Design: [vertex-order-ticket-market-checks](vertex-rebuild/designs/vertex-order-ticket-market-checks/design.md).

## Position buttons (Portfolio > Positions and Options)

Owner decision 2026-11-04: each position row has an Actions column with Close, Buy and Sell
(`apps/web/src/components/portal/position-actions.tsx`). The buttons use the same
`vertexOrders.preview` and `vertexOrders.submit` calls, the same rules and the same confirm token.

- **Defaults.** Close = the full held quantity on the closing side (SELL for a long, BUY for a
  short). Buy and Sell = 1 contract. Limit = the IBKR mark from the monitor feed (it has no
  bid/ask, so the mark is the mid estimate). Close starts with "Marketable limit" on: mark - 5% for
  a sell, mark + 5% for a buy. Quantity and limit can be edited. Options are never exercised.
- **Confirm.** A click opens a dialog with symbol, side, quantity, order type, limit and the
  estimated cost or proceeds. "Review order" runs the server rules. Only an accepted review shows
  the send button. Cancel (focused first) or Escape closes the dialog and sends nothing.
- **Gates.** The kill switch (from `vertexOrders.status`) and unknown gates disable Buy and Sell.
  Close always stays enabled. Share rows (STK) have Close only (full holding, mark − 1% for a sale). Rows of
  other security types (for example futures) show "Not supported here". Spread legs: see below.
- **Closing orders** (rules change, same date): a SELL against a long or a BUY that covers a short
  is a closing order. It has no premium cap and may trade on expiry day. Opening orders still need
  an expiry after today and keep every cap.

## Spread close: one combo order (owner 2026-11-04)

A Close click on any leg of a spread opens one combo dialog for all legs of that name. Buy and
Sell are disabled on spread legs. The dialog closes the whole spread: each leg reverses its held
size (quantity = the greatest common divisor of the leg sizes, ratio = leg size / quantity). Only
the net limit per combo can be edited (+ debit / − credit; default the net of the marks, with
"Marketable" 5% toward a fill). `vertexOrders.comboPreview` and `vertexOrders.comboSubmit` follow
the same confirm, intent and unknown-outcome rules as single orders. `evaluateCombo` refuses any
leg that does not close its held size exactly, duplicate legs, past expiries, a resting order on
a leg or a working combo on the name; the kill switch does not block it. Options are never exercised.

## Live bridge (used only when the flags are on)

The bridge is `market_watch/vertexbridge.py` in market-watch-bot (`python -m market_watch.vertexbridge`,
127.0.0.1:3470 on QuantVPS, unit `vertex-order-bridge.service`). It runs
`ops/vertex_order_tail.py` (appended to `ops/ibkr_reentry_gateway.py` after the 2% max-loss gate
source) in the IBKR container as its own client id 211 (never 194/196/197/198). Every request
needs header `X-Vertex-Bridge-Token` equal to its 0600 token file; no token file refuses all. Both
bridge clients (`createBridgeOrderGateway` and `createBridgeQuotesReader`) send `redirect: "manual"`
and refuse any `3xx` response without following it. The
kill switch is the execution engine stop file (`/opt/vertex-exec-node/data/KILL_SWITCH`); it
blocks opening and increasing orders only. Closes and cancels stay allowed. Before a close, any live order of any client on the
same contract (for example a client-196 conditional LEAPS exit) must be cancelled first; the tail
refuses otherwise, so a resting exit cannot later open a short.

|Request|Body|Reply|
|---|---|---|
|`GET /account`|none|`{netLiquidation, positions[...], openOrders[...], gates{killSwitch, optionsOnly, orderPolicy}, caps{...}}` (`orderPolicy`: the engine order policy the bridge runs on every opening combo, `options_only_defined_risk_v3`, else `null`)|
|`POST /orders`|single order fields plus `orderRef` (`vertex-<nonce>`)|`{state, permId, message}`|
|`POST /combos`|combo fields (`symbol`, `quantity`, `limitPrice`, `legs[]`) plus `orderRef`|`{state, permId, message}`|
|`POST /cancel`|`{permId}` (Vertex orders of client 211 only)|`{state, permId, message}`|

`state` `unconfirmed` (sent, IBKR has not acknowledged) is stored as an unknown outcome. `state` `engine_refused`: the bridge refused an opening combo before IBKR (engine policy v3 or the node ARM record, market-watch-bot `market_watch/vertex_v3.py`; the gate reads the signed arm record and void marks under `/opt/vertex-exec-node/arm/` and `arm-state/`); it is stored as outcome `refused`, and a go-live draft refused this way may be sent again. `state` `unknown`: the bridge cannot tell whether IBKR took it; it is stored as an unknown outcome, reconciled and never resent. Any other `state` (for example `aborted` or `error`) is stored as outcome `not-taken`, and the order is never sent again.
