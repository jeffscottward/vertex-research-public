# Order flow readings on the live order book (card `vertex-reel-dhecgqzhesb-orderflow`)

- **Date:** 2026-12-27 (reviewed the same day, see [goldfish_review_report.md](goldfish_review_report.md))
- **Author:** Vertex agent, for the owner
- **Owner request:** "Add this into Vertex wherever it's relevant" (owner Discord message, private, 2026-12-27), about the Instagram reel `DheCgqZhEsB` by modelingsignals. The reel explains five order flow indicators. It makes no performance claim.
- **Scope:** Read-only research display. Nothing here places, changes or cancels an order, arms trading, or changes a size, a cap or a risk setting.

![Figure 1. Before and after on the Live DOM panel. The five readings appear above the price ladder (MOCK)](before-after-mock.svg)

![Figure 2. Which market data each reading uses, and why cancel-to-fill has no data](data-flow.svg)

![Figure 3. Distance weighting: the same book gives a different answer when near prices count more](distance-weight.svg)

## Terms

| Term | Meaning |
| --- | --- |
| Book, depth | The resting buy orders (bids) and sell orders (asks), as one total size per price |
| Best bid, best ask, mid | The highest bid price, the lowest ask price, and the point halfway between them |
| Tick | The smallest price step: 0.25 points for ES and NQ |
| Tape, print | The stream of trades; one trade |
| Live DOM | "Depth of market": the price ladder panel on `/flow` for ES and NQ |
| Frame | One picture of the book and the traded volume, sent to the browser at most every 0.5, 1 or 2 seconds (the owner selects this cadence) |
| Lease, heartbeat | The browser stream ends and starts again every 20 s (lease). When nothing changes, the server sends a "still here" message every 5 s (heartbeat) |
| Iceberg tracker | Existing browser code that compares frames to find hidden orders. It already calculates OFI |
| History service | `vertex-history` on the QuantVPS server. It holds the IBKR depth and trade streams and answers `/dom` |
| Recorded book | The last stored book, shown when the live feed is off |

More detail: [flow-pipeline.md](../../flow-pipeline.md), section "Live DOM ladder".

## The problem

The reel shows five numbers that describe the order book and the trades. Vertex already calculates three of them, but the owner cannot read them together:

| Reading | Before this change |
| --- | --- |
| Cumulative volume delta (CVD) | On the chart's order flow panel, on the `/flow` overview (session chart), and as "Net" in the Live DOM "Window volume" card |
| Volume adjusted mid price (VAMP) | Calculated by `microprice()` for one Quant Lab API call. No screen shows it |
| Order flow imbalance (OFI) | Calculated by the iceberg tracker. The screen shows it only next to a detected iceberg |
| Cancel-to-fill ratio | Not in Vertex |
| Pressure gradient | Only versions without distance weights: "Book imbalance" (Live DOM) and "Book pressure" (`/flow` signals and day trading) |

## Overview

The Live DOM panel gets one strip with all five readings for ES or NQ. The chart's order book view, which also covers stocks, gets VAMP and pressure gradient, because one book snapshot is enough for these two. Each reading shows a number, or a named state with its cause, such as "Old book" or "No order data".

## Goals

1. Show the five readings together on the screen that already shows the live book.
2. Show VAMP and pressure gradient on the only screen that has stock order books.
3. Use one calculation per number. Reuse `microprice()`, the iceberg tracker's OFI and the frame's net traded volume.
4. Show a named state with its cause, not a number, when data is missing, one-sided, crossed, stale or known to be incomplete. Never show zero in these cases.
5. Say on screen that the readings describe the market and are not tested as a trading signal.

## Non-goals

- No order, alert, score, threshold or strategy uses these readings.
- No new market data subscription, database table or stored history of the readings.
- No estimate of cancelled orders from book sizes.
- No forecast test. The readings have no proven edge.
- No change to the history service. The task allows a web release only.

## What the live data contains

Measured on 2026-12-27 at 23:12 New York time, 100 production frames for each symbol, read with the read-only viewer account. This is one quiet Sunday evening session. Rates in regular hours were not measured.

| Fact | ES | NQ |
| --- | --- | --- |
| Price levels per side | 10 | 10 |
| Distance from the best price to the last level (the best price counts as 1) | 10 ticks | 10 to 15 ticks, different on each side |
| Book updates per second | about 6 | about 75 |
| Age of the newest book update (95% of frames) | 1 s or less | 1 s or less |
| Frames with a one-sided, locked, crossed or empty book | 0 of 100 | 0 of 100 |

Consequences:

- IBKR's depth messages say "level 3 now has 40 contracts". They hold no order IDs, no order counts and no cancel or fill events.
- In this measurement one NQ frame covers about 37 book updates at the 0.5 s cadence. OFI is a sampled value. A price that moves away and back between two frames is not seen.
- The history service returns at most 200 traded prices (the busiest price and the 199 nearest) and at most the newest 50,000 trades. NQ passes 200 prices when it moves 50 points inside the window. Today the "Net" number is then incomplete and the screen does not say so. This change labels it.
- The history service keeps trades in memory. After a restart the volume window can start before the first trade it has. `/dom` does not report the start time.

## Definitions and differences from the reel

| Reading | Reel | Vertex | Difference |
| --- | --- | --- | --- |
| CVD | Σ(V_buy − V_sell) | `frame.totals.tradedDelta` over the selected volume window | Same formula. The start is the window (or the moment the owner pressed "Reset vol"), not the session open. The side comes from the quote, then from the last price change. Trades with no known side are left out |
| VAMP | (P_bid·Q_ask + P_ask·Q_bid) / (Q_bid + Q_ask) | `microprice()` at the best prices | Same formula. Papers call it the "weighted mid". Stoikov's "micro-price" is a different, fitted quantity, so the label is VAMP |
| OFI | Σ(ΔQ_bid − ΔQ_ask) | `ofi10s` from the iceberg tracker: Cont, Kukanov and Stoikov (2014) | The reel's short form is correct only while the best prices stay the same. The paper has separate cases for a best price that moves up or down. Vertex uses the paper's cases, summed over about 10 seconds of sampled frames |
| Cancel-to-fill | N_cancel / N_fill | No order data | Khomyn and Putniņš (2021) study the order-to-trade ratio, a related measure. Both ratios need order events |
| Pressure gradient | Σ(net_d / d) / Σ(size_d / d) | The same formula, with d = 1 at each side's own best price and + 1 per tick away, and both sides cut at the same distance | The reel draws net_d as resting bid size minus resting ask size. Xu, Gould and Howison (2019) study something else: order *flow* per level, with fitted weights. The 1/d weight is the reel's choice, not a result of that paper |

**Why both sides are cut at the same distance.** NQ can show 15 ticks of bids and 10 ticks of asks at the same moment. Without the cut, the bid prices past 10 ticks would add buy pressure only because the feed sent a wider bid side. `reachTicks` = the smaller of the two sides' last distances. Levels past it are left out.

**Range.** Pressure gradient is between −1 (only asks) and +1 (only bids). With all weights equal to 1 and the same reach on both sides, it equals 2 × bid share − 1, where bid share is the existing "Book imbalance".

## Technical plan

```text
history service /dom (IBKR depth + trades, unchanged)
        │  flow.liveDomStream (oRPC, same path)
        ▼
FlowLiveDom frame ──► iceberg tracker ──► ofi10s + ofiWindow (new)
        │                                     │
        └────────► buildLiveDomReadings() ◄───┘   packages/api, pure
                          │  five readings: known | no_value | no_data
                          ▼
                buildLiveDomReadingCards()        apps/web, text only
                          ▼
                 "Order flow readings" strip in FlowLiveDomPanel

chart order book snapshot ──► readBookIndicators() ──► line in OrderBookView
```

### 1. Contract: say when the traded volume is incomplete

`flow-live-dom.v1` gets one field, `volumeLimit`. The server derives it from what `/dom` already sends. The first matching row wins.

| Value | Condition (streamed tape, or a live frame with no trades yet) | Meaning |
| --- | --- | --- |
| `prices` | 200 or more traded prices arrived | Far prices can be missing |
| `prints` | The trades in the window add up to 50,000 or more | The oldest trades can be missing |
| `feed_start` | Every trade the service received since it started is inside the window (`trades >= tapeSeq`) | The window can start before the feed did |
| `none` | Otherwise | No known gap. A contract roll is not detected: the service clears its trades but not its counter |

Exactly 200 prices can be a complete result; the field means "can be incomplete". When the field is not `none`, the "Window volume" card shows "No net value" and adds " · " and the text of the reason (section 5) to its detail. For a frame with live trades both cards use one function, `netVolumeUnknownReason()`: trade feed not live, a volume limit, or no trade with a known side. With no trades the card keeps "0 prints in active window". A held frame of a broken stream keeps its card numbers, and the status banner says that it is old; the readings then say "Not live". The server and the web app ship in one release, and no agent key can call `flow.liveDom` or `flow.liveDomStream`, so the version stays `v1`.

### 2. Pure calculations (`packages/api/src/flow/flow-microstructure-rules.ts`)

```text
readBookIndicators({ asks, bids, minTick, step })
  asks, bids: [price, size][]      minTick: number | null      step: "min_tick" | "shown_prices"
  -> { state: "known", vamp, vampOffsetTicks, pressureGradient, reachTicks, stepSize }
   | { state: "no_value", reason: "book_empty" | "book_one_sided" | "book_crossed" | "tick_missing" }

buildLiveDomReadings({ asOfMs, frame, ofi, streamLive })
  ofi: { ofi10s, ofiWindow } from the iceberg tracker snapshot
  -> cvd:              { state: "known", value, bought, sold, unsigned }
     vamp:             { state: "known", value, offsetTicks }
     ofi:              { state: "known", value }
     pressureGradient: { state: "known", value, reachTicks }
     cancelToFill:     { state: "no_data", reason: "no_order_events" }
  the first four can also be { state: "no_value", reason }; "ofi_collecting" adds coveredSeconds

buildLiveDomReadingCards(readings, frame, cadenceMs)          -> { id, label, value, detail, sign, state }[]
bookIndicatorsLine({ asks, bids, decimals, minTick, stale, step })  -> string
withSilenceLimit(open, limitMs, signal)                       -> AsyncGenerator of stream events
```

`readBookIndicators` reuses `aggregateSide` and `classifyBookState` from `flow-live-dom-rules.ts` (exported for this). They add sizes at the same price, because SMART stock depth can hold several venues at one price, and drop levels with a size or price that is not a positive number. A missing tick size is checked before the book state. A locked book (best bid = best ask) is known. For the Live DOM the levels come from `frame.rows`.

For each reading, the first row that names it wins:

| Check | Readings | Reason |
| --- | --- | --- |
| `streamLive` is false | CVD, VAMP, OFI, pressure gradient | `stream_not_live` |
| Frame source is not `live_stream` | CVD, VAMP, OFI, pressure gradient | `recorded_book` |
| Depth feed state is not `live` | VAMP, OFI, pressure gradient | `depth_not_live` |
| Last depth update is unknown, or more than 10 s before `asOfMs` | VAMP, OFI, pressure gradient | `book_stale` |
| Book is empty, one-sided or crossed | VAMP, OFI, pressure gradient | that book state |
| Tape feed state is not `live`, or volume comes from recorded large trades | CVD, OFI | `tape_not_live` |
| `volumeLimit` is not `none` | CVD | `volume_` and the limit |
| Tape is live and the window has no trades | CVD is known: 0. OFI is unknown | `no_trades` |
| No trade in the window has a known side | CVD | `trades_unsigned` |
| Book is locked now | OFI | `book_locked` |
| The OFI window has a step with a locked, one-sided or old book | OFI | `ofi_window_gap` |
| The OFI window covers less than 10 s | OFI | `ofi_collecting`, with the seconds covered |

Cancel-to-fill is always `no_data`.

The 10 s limit is provisional. It equals the OFI window and is about 60 ES updates in the measured quiet session.

OFI needs trades because the shared tracker starts again when the tape stops, when the owner presses "Reset vol" or changes the volume window, when the book is crossed or empty, when the depth feed is not live, when the contract or the source changes, and after a gap of more than 10 s between frames. OFI then collects for 10 s again. A lease renewal does not restart it. A second OFI total without these restarts would break goal 3, and moving the samples out of the tracker would change the iceberg scores.

### 3. OFI window coverage (`flow-iceberg-rules.ts`)

`computeCksOfiDelta` returns 0 when a book is not normal, and the tracker returns `ofi10s: 0` before it has two frames. Both zeros mean "not measured". The snapshot gets:

- `ofiWindow.coveredSeconds` = the smaller of 10 and (frame time − start time of the oldest kept step), in seconds.
- `ofiWindow.unknownSteps` = the number of kept steps where the book before or after was not normal, had no best-price row, or was more than 10 s old. Without the age rule, the first update after a stalled depth feed would show the change of the whole stall as a 10 s change.

A step is kept while its end is inside the last 10 s, so the oldest step can start a little earlier. Example with 0.5 s frames: at 10.0 s the oldest kept step is 0.0 to 0.5 s, so 10 s are covered. The first frame and the empty snapshot have `{ coveredSeconds: 0, unknownSteps: 0 }`. After a short interruption one step can be up to 10 s long; it compares only its first and last book. The tracker's `ofi10s` and every iceberg result stay the same. The iceberg strip shows the same OFI reading as the card, or "OFI not measured" when the card has no number.

A heartbeat means that the book did not change. `readLiveDomOfiAt()` then lets old steps leave the window, so the card shows an old change for at most about 15 s (10 s, and up to 5 s until the next heartbeat).

### 4. Freshness in the panel

`asOfMs` is the newest server time the browser received: the frame's `capturedAt`, or a later heartbeat's `at`. An unchanged book therefore becomes stale on screen without a new frame. The history service and the web server run on the same QuantVPS machine and share its clock. The phone's clock is not used. Frame times are cut to whole seconds, so the 10 s limit is exact to about 1 s.

| Stream phase | `streamLive` |
| --- | --- |
| `streaming`, `reconnecting` (lease renewal, or a new cadence, window or reset) | true |
| `connecting`, `hidden`, `interrupted`, `error`, `auth_error` | false |
| `paused` | The value from the moment before the pause |

While paused, no events arrive, so `asOfMs` also stays. The readings stay with the frozen ladder. If the stream was already broken, the cards keep "Not live".

**Silent connection.** Today a connection that stops without an error keeps the "Live stream" badge. The panel now waits at most 10 s for the answer to its request, and then at most 10 s for each stream event. The limit is the same constant as the age limit of the book. After that it uses the existing transport error path: phase `error`, badge "Retrying", then a new connection. Each connection gets its own abort signal, linked to the panel's signal, so closing one connection does not stop the retry loop. The limit covers the request and each event, not the wait before a retry. The strip needs no timer of its own. A connection that goes silent keeps its last readings for at most 10 s more, so a book that already had no update can be up to about 20 s old before the numbers disappear.

**"Reset vol"** sends a start time to the service. It now sends `asOfMs` in place of the phone's clock. With a fast phone clock the service corrected the start time every second, and each correction restarted the tracker. The button is enabled only while the phase is `streaming` or `reconnecting` and the frame is live, because `asOfMs` is old in every other case. "Full window" stays enabled.

### 5. Screen

Live DOM panel: a strip "Order flow readings" between the summary cards and the iceberg strip, hidden before the first frame. Two columns on a phone (cancel-to-fill uses the full last row) and five on a wide screen. The header shows the time of the last book update (`depthFeed.lastAt`) in New York time, or "No live book". The footer says "Describes the book and trades. Not tested as a trading signal."

| Card | Value | Detail |
| --- | --- | --- |
| CVD | `+157`, `-51`, `0` | "15m window: 998 bought, 841 sold", and ", 40 without a side" when there are such trades; after a reset "Since reset: ..." while the reset is inside the volume window. The older "Since-reset volume" and "No trades since reset" texts follow the same rule |
| VAMP | `6012.392` (one decimal more than the price) | "0.07 ticks above mid", "below mid" or "at mid" |
| OFI (10 s) | `-34`, `0` | "Net size change at the best prices, sampled every 500 ms" (the cadence of the shown frames) |
| Pressure gradient | `+0.13` | "More bids near the price", "More asks near the price", or "Balanced" when the value rounds to 0.00; then "5 ticks each side" |
| Cancel-to-fill | `No order data` | "Needs order-by-order data. This feed sends only totals per price." |

Without a number the card names the state and its cause. The repository's status language guard does not allow "Unknown" or "Unavailable" as a displayed status, so no card uses these words. In this document "unknown" and "unavailable" name the internal states `no_value` and `no_data`.

| Reason | Value | Detail |
| --- | --- | --- |
| `stream_not_live` | Not live | The live stream is not connected |
| `recorded_book` | No live book | The ladder shows no live book |
| `depth_not_live` | No live depth | Depth feed is not live |
| `book_stale` | Old book | No book update for more than 10 s |
| `book_empty` | Empty book | No resting orders arrived |
| `book_one_sided` | One-sided book | Only bids or only asks arrived |
| `book_crossed` | Crossed book | Best bid is above best ask |
| `book_locked` | Locked book | Best bid equals best ask |
| `tick_missing` | No tick size | The feed sent no tick size |
| `tape_not_live` | No live trades | Trade feed is not live |
| `no_trades` | Waiting for a trade | No trade in the window yet |
| `trades_unsigned` | No trade sides | No trade has a known side |
| `volume_prices` | Incomplete | Limit of 200 traded prices reached: total can be incomplete |
| `volume_prints` | Incomplete | Limit of 50,000 trades reached: total can be incomplete |
| `volume_feed_start` | Incomplete | Trade feed may have started inside this window |
| `ofi_window_gap` | Gap in the book | Book was locked, one-sided or old in the last 10 s |
| `ofi_collecting` | Collecting | 4 of 10 s measured |

Chart order book view: one line below the book summary, "At this snapshot: VAMP 581.442 (0.002 above mid) · pressure gradient +0.17 (more bids near the price, 10 × 0.01 each side)". With one price on a side it says "best prices only". For stocks the distance is counted in steps of the shown prices: the largest step that fits every distance from the best price. One price between two cents therefore makes the step smaller; the line shows the step it used. IBKR's `minTick` of a stock is the smallest increment on any exchange or price (for example 0.0001 for a stock quoted in cents), and with it only the best price would have weight. Futures use their real tick. The snapshot's fetch time is on the line above it. A stale cached snapshot or a book that cannot be read gives a line such as "No VAMP or pressure gradient: one-sided book (only bids or only asks arrived)"; the stale cache is checked first. A snapshot without price levels keeps the existing "IBKR returned an empty book" message and has no line. OFI needs change over time, so it is not shown there.

Sign and words carry the meaning; colour is an addition.

## Risks and mitigations

| Risk | Handling |
| --- | --- |
| The owner reads the strip as advice | Fixed footer text; no thresholds, badges or alerts |
| OFI looks exact but comes from samples | The card says "sampled" and names the cadence |
| CVD misses trades after a short feed interruption or a contract roll inside the service | `/dom` does not report it. Known limit in `flow-pipeline.md`; a follow-up card asks for complete totals and a coverage time from the history service |
| Resting orders can be fake (spoofing) | Known limit of every book reading; this change adds it to `flow-pipeline.md` |
| CVD is often unknown for NQ in a fast market because of the 200-price limit | The card names the limit; a shorter window or "Reset vol" gives a complete total; same follow-up card |
| A flickering strip in a fast market | Each card reserves the height of its longest text at 375 px; equal-width digits; no animation |
| Access | No new endpoint, secret or permission. Both procedures stay session-only and read-only |
| Browser load | No new request. A few passes over at most 80 rows per frame, at most 2 frames per second |

**Undo:** revert the pull request. No data migration and no service change is part of it.

## Alternatives considered

| Alternative | Why it was rejected |
| --- | --- |
| Estimate cancels from size that disappears without trades | One price total can hide a cancel behind a new order, and one drop can be one cancel or fifty. The result would look like a count and would not be one |
| Buy order-by-order data now (Databento CME `mbo`; `mbp-10` has cancel events only for the top 10 levels) | A new paid cost is an owner decision. The price was not checked |
| Add complete totals and a coverage time to the history service in this change | The task allows a web release only. The web app must also accept the new fields before the service sends them. Follow-up card |
| Calculate the readings on the server and add them to the contract | OFI needs the frame history that the browser already keeps. Two places would then calculate it |
| Give OFI its own accumulator without volume resets | The iceberg scores use the same sum and would change. That needs its own review |
| A footer note in place of the cancel-to-fill card | The owner asked for the five indicators; the card answers "where is the fourth one?" at the place where he looks |
| A new page or a time chart of the readings | No stored history of the readings and no proof that a history helps |
| Add the readings to the day trading page | It reads the stored 5-minute data, not the live book. VAMP is out of date after seconds |
| Use the level number (1 to 10) as the distance | It hides empty prices. NQ level 10 can be 15 ticks away |

## Detailed Implementation Plan

Four phases. In each phase, write the failing tests first and finish with the named test files green. "M" = modify, "C" = create.

### Phase 1. Contract and volume limit

| File | | Change |
| --- | --- | --- |
| `packages/api/src/contracts/flow.ts` | M | `FLOW_LIVE_DOM_VOLUME_LIMITS`, `volumeLimit` in `FlowLiveDomSchema`, the constants `FLOW_LIVE_DOM_MAX_VOLUME_PRICES` (200) and `FLOW_LIVE_DOM_MAX_VOLUME_PRINTS` (50,000) |
| `packages/api/openapi.json` | M | `bun run openapi:generate` |
| `packages/api/src/flow/flow-live-dom.contract.test.ts` | M | The field is required and accepts only the four values |
| `packages/api/src/flow/flow-live-dom-rules.ts`, `flow-live-dom-rules.test.ts` | M | `buildFlowLiveDom` sets `volumeLimit`; export `aggregateSide` and `classifyBookState`. `server/flow/flow-live-dom.ts` needs no change |
| `apps/web/src/features/flow/live-dom-view-model.ts`, `live-dom-view-model.test.ts` | M | The "Window volume" card names the limit |

### Phase 2. Calculations

| File | | Change |
| --- | --- | --- |
| `packages/api/src/flow/flow-iceberg-rules.ts`, `flow-iceberg-rules.test.ts` | M | `ofiWindow` in the snapshot; steps keep their start time and a known flag; export the empty snapshot |
| `apps/web/src/components/portal/flow/flow-live-dom-panel.tsx`, `apps/web/src/features/flow/live-dom-view-model.test.ts` | M | Use the exported empty snapshot; add `ofiWindow` to the test snapshot |
| `packages/api/src/flow/flow-microstructure-rules.ts`, `flow-microstructure-rules.test.ts` | C | `readBookIndicators`, `buildLiveDomReadings`, `FLOW_MICROSTRUCTURE_STALE_SECONDS` (10) |
| `packages/api/src/index.ts` | M | Export the new module |

### Phase 3. Live DOM strip

| File | | Change |
| --- | --- | --- |
| `apps/web/src/features/flow/order-flow-readings-view-model.ts`, `order-flow-readings-view-model.test.ts` | C | `buildLiveDomReadingCards`, `bookIndicatorsLine`; reuse `formatSignedContracts`, `formatDomPrice`, `domPriceDecimals` |
| `apps/web/src/components/portal/flow/order-flow-readings-strip.tsx` | C | The strip. The panel test covers it |
| `apps/web/src/features/flow/stream-silence.ts`, `stream-silence.test.ts` | C | Wait at most N ms for the next stream event |
| `apps/web/src/components/portal/flow/flow-live-dom-panel.tsx`, `flow-live-dom-panel.test.tsx` | M | `asOfMs`, liveness at pause, silent connection, reset time, the strip |
| `apps/web/src/lab/fixtures/flow.ts`, `fixtures.test.ts` | M | The lab stream sends three frames at once with data times −10 s, −5 s and 0 s, then a heartbeat every 5 s with the last data time, until abort |

### Phase 4. Order book line and documents

| File | | Change |
| --- | --- | --- |
| `apps/web/src/components/portal/order-flow-views.tsx`, `order-flow-panel.test.tsx` | M | The line in `OrderBookView` |
| `docs/vertex-rebuild/flow-pipeline.md`, `CHANGELOG.md` | M | The strip, its limits and the new field |

### Test list

An independent agent wrote `flow-microstructure-edge-cases.test.ts` and `order-flow-readings-edge-cases.test.ts` from the acceptance check and the signatures only.

- `readBookIndicators`: normal, locked, crossed, one-sided (each side), empty, zero and invalid sizes, duplicate prices, unequal reach, missing tick size, mirror property (swap the sides: the gradient changes sign), range property (−1 to +1), hand-calculated values.
- `buildLiveDomReadings`: every row of the rule table, two causes at the same time (stale book and volume limit), the 10 s edge on both sides, a true zero stays 0 and known.
- `volumeLimit`: 199 and 200 prices, 49,999 and 50,000 trades, trades equal to and below `tapeSeq`, no trade since the feed started, fallback volume; one "Window volume" text per value.
- Tracker: coverage grows to 10 s; a one-sided frame or an old book marks the window; old steps leave the window; the existing iceberg tests stay unchanged.
- Panel: known values; unknown on interruption, in a hidden tab, after a sign-out, on an old heartbeat and on a silent connection; values stay while paused; error and then pause stays unknown; "Reset vol" uses server time and is disabled while paused, interrupted, recorded or before the first frame.
- Order book view: known, one-sided, empty and stale snapshot, and a missing tick size.

### Acceptance

1. All five cards are visible on `/lab/flow` at 375 px and 1440 px in dark mode (image labelled MOCK).
2. With normal live frames for 10 s, VAMP, OFI and pressure gradient show numbers. CVD shows a number unless a volume limit applies. Cancel-to-fill shows "No order data". Checked before the merge with recorded production frames, and on the live page after the web release.
3. The panel tests prove that no number stays when the feed stops.
4. `bun run verify:prepush` and `ci-gate` pass.

## Sources

- R. Cont, A. Kukanov, S. Stoikov, "The Price Impact of Order Book Events", *Journal of Financial Econometrics* 12(1), 2014.
- K. Xu, M. Gould, S. Howison, "Multi-Level Order-Flow Imbalance in a Limit Order Book", 2019, arXiv:1907.06230.
- M. Khomyn, T. Putniņš, "Algos gone wild: What drives the extreme order cancellation rates in modern markets?", *Journal of Banking & Finance*, 2021.
- S. Stoikov, "The micro-price: a high-frequency estimator of future prices", *Quantitative Finance*, 2018.
- Databento schema pages `mbo` and `mbp-10`, read 2026-12-27.
