# Complete traded volume on the Live DOM cards (card `vertex-history-dom-volume-totals`)

- **Date:** 2026-12-28 (reviewed the same day, see [goldfish_review_report.md](goldfish_review_report.md))
- **Author:** Vertex agent, for the owner
- **Owner approval:** "Release: start it" (owner Discord message, private, 2026-12-28)
- **Baseline:** commit `6d51d7acf`, `vertex-history` 1.11.1
- **Scope:** Read-only research display. Nothing here places, changes or cancels an order, arms trading, or changes a size, a cap or a risk setting.

![Figure 1. Before: the price cut drops trades and the card shows no net value. After: the service counts every trade and the card shows the total and the start of the trade feed (MOCK)](before-after-mock.svg)

![Figure 2. A window is complete when the trade feed started at or before the start of the window](coverage.svg)

## Terms

| Term | Meaning |
| --- | --- |
| History service | `vertex-history` on the QuantVPS server. It holds the IBKR trade stream in memory and answers `GET /dom` |
| Live DOM, frame | The price ladder panel on `/flow` for the ES and NQ futures. Its server reads `/dom` and sends one picture (frame) to the page at most every 0.5 s |
| Volume window | The last 5, 15, 30 or 60 minutes, or the time since the owner pressed "Reset vol" if that is later |
| Side | "Bought" when the trade was at the ask, "sold" when it was at the bid. Otherwise the last price change decides. "Unsigned" when neither rule gives an answer |
| Net volume, CVD | Bought contracts minus sold contracts in the volume window |
| POC | Point of control: the price with the most traded volume |
| Covered span | A period in which the service received the trade stream without a known break. `/health` already shows its start as `coveredSince` |
| Volume limit | The field `volumeLimit` of a frame: why the traded volume can miss trades |
| Recorded book | The last stored book, shown when the live book is off. Its volume comes from the live trades, or else from stored large trades |

## The problem

The "Window volume" card and the "CVD" card of the Live DOM panel have three faults:

1. **More than 200 traded prices.** `/dom` cuts the list of prices to 200 before it sends it. The web app adds up that list. From 200 prices on it knows that trades can be missing, so the CVD card says "Incomplete" and the volume card says "No net value". On 2026-12-28 at 16:21 New York time, NQ was at this limit in the 30-minute and in the 60-minute window.
2. **More than 50,000 trades.** `/dom` reads at most the newest 50,000 trades. In regular hours of the last 30 days, the 60-minute window had more trades than that for 34% of the time for NQ and 49% for ES (30 minutes: 11% and 12%).
3. **The trade feed started inside the window.** `/dom` does not send the start time. The web app guesses it from a counter. The guess misses a reconnect and a contract change: the card then shows a net volume that misses trades.

## Goals

1. Show the complete bought, sold and unsigned volume of the window, for any number of prices and trades.
2. Show from which time the trade feed is complete. When that time is inside the window, say so and show no net volume.
3. Release the web app first and the service second, without a moment in which the live ladder is lost.

## Non-goals

- No change to the limit of 200 prices in the ladder rows. The busiest price (POC) is always one of them.
- No change to `/tape`, `/health`, the collector, the database, the IBKR subscriptions, or the rules that open and close a covered span.
- No order, alert or strategy uses these numbers. No new endpoint, secret or permission.

## Design

### The service sends one new object (`vertex-history` 1.12.0)

```json
{
  "volumeTotals": {
    "buy": 24310,
    "sell": 23898,
    "unsigned": 0,
    "trades": 38571,
    "windowStart": 1798491600,
    "coveredSince": 1798484038
  }
}
```

The numbers are examples.

| Field | Meaning |
| --- | --- |
| `buy`, `sell`, `unsigned`, `trades` | Contracts per side and the number of trades from `windowStart` until now, at all prices |
| `windowStart` | First second of the window (epoch seconds): the later of "now minus window length" and the reset time |
| `coveredSince` | First second of the open covered span (epoch seconds), or `null` |

**Counting.** The service gives each trade its side when the trade arrives and adds it to the count of its second and price. It keeps these counts for the longest window (60 minutes). One request adds them up and gets the totals, the volume per price and the POC from the same numbers. The old way, which signs up to 50,000 stored trades again for each new trade, goes away, and with it that limit.

| 60-minute window | Trades | Time per request |
| --- | --- | --- |
| 1.11.1, live on 2026-12-28 | 36,518 | 83 ms |
| 1.12.0, generated NQ trades on the rig | 178,000 (the largest count of the last 30 days) | 14 ms |

**Start time.** The existing rules decide it. A new subscription, a contract change, a broken data farm, a lost connection, more than 60 s without a trade, and a late or out-of-order trade each end the span. `coveredSince` is `null` when no span is open. It is also `null` when the last trade is more than 60 s old: `/health` still shows the old start then, but the next trade will end that span.

**Is this rule too strict?** Stored seconds of the last 30 days, NQ: a span covered the full window for 98.2% (15 minutes), 96.5% (30) and 93.5% (60) of regular hours. ES is the same. From 18:00 to 20:00 the 60-minute window was covered for 12% only: the futures open again at 18:00, and the IBKR connection breaks each evening at about 18:45. The second break loses trades, so "Incomplete" is correct. After the 18:00 start no trade is missing, but the card says "Incomplete" for one window length. This is accepted.

The schema name stays `vertex-history-dom-v1`. The Live DOM server is the only reader of `/dom` in this repository.

### The web app accepts the object as optional

`VertexDomUpstreamSchema` is strict: an unknown field makes the whole answer invalid.

| Web app | Service | Result |
| --- | --- | --- |
| Old | 1.11.1 | Today |
| New | 1.11.1 | The rules and texts of today |
| New | 1.12.0 | Complete totals and start time |
| Old | 1.12.0 | Live ladder lost, the page shows the recorded book. The release and undo order prevents this |

With `volumeTotals` the only volume limit is `feed_start`: `coveredSince` is `null` or later than `windowStart`. Otherwise the limit is `none`.

Without `volumeTotals` the limits of today apply: `prices`, `prints`, `feed_start` from the counter. They go away when `volumeTotals` becomes required (follow-up card, after 1.12.0 has run for a week).

- A recorded book with live trades uses the same totals. A reset before `windowStart` is dropped there, because the recorded book can be older than the live trades. Stored large trades have no totals and no start time.
- `flow-live-dom.v1` gets one required field, `tapeCoveredSince` (time or `null`). The server and the page ship in one release.
- The stream also sends a new frame when the volume limit or the start time changes without a new trade.

### Texts

With a live book and a live trade feed:

| Case | "Window volume" card, detail | "CVD" card |
| --- | --- | --- |
| `none`, start known | Net +412 · POC 21512.25 · Trade feed complete since 13:53:58 ET | Number, as today |
| `feed_start`, start known | No net value · POC 21512.25 · Trade feed complete only since 16:05:10 ET, inside this window | "Incomplete" with the same reason |
| `none`, no trade in the window | 0 prints in active window · Trade feed complete since 13:53:58 ET | 0, as today |
| Every other case | As today | As today |

When the start is on another New York day than the frame, the date comes first: "complete since 2026-12-27 18:00:01 ET".

## Risks

| Risk | Handling |
| --- | --- |
| The service sends the object before the web app accepts it | The service release starts only when the live web app shows the new release SHA |
| A service restart ends the covered span | Expected: the cards say "Incomplete" for one window length and name the start time. From the second after the first trade, "Reset vol" starts a complete window |
| A break that IBKR does not report and that is shorter than 60 s | Not visible to the service. Known limit in `flow-pipeline.md` |
| A trade with a size or price that is not valid | The service drops it, as today, and counts it in `/health` (`invalid`, `unsetSizes`). It is not in the totals |
| An out-of-order trade can get another side than today | Sides now follow the order of arrival. Such a trade also ends the covered span. `/health` counted none on 2026-12-28 |

**Undo.** First the service (`rollback-history.sh <ts>` on QuantVPS), then the web app. The service alone can also be rolled back: the web app then uses the rules of today.

## Alternatives considered

| Alternative | Why it was rejected |
| --- | --- |
| Count the totals in the loop that signs the stored trades | Keeps the limit of 50,000 trades. Without the limit, a request at the busiest time would need about 0.4 s, and a page asks every 0.5 s |
| Send all traded prices | The web schema allows 200, the ladder shows 80 rows, and every answer would be larger |
| A separate completeness clock that ignores the 18:00 start | A second definition of the same thing, for one case per day |
| Show the partial total with its start time as a normal number | The label names the full window. "Incomplete" is an existing rule of the [readings design](../vertex-orderflow-readings/design.md) |

## Detailed Implementation Plan

Two pull requests. Each has its tests, review, green CI and its own release.

### Pull request 1: web app

| File | Change |
| --- | --- |
| `packages/api/src/server/market-data.ts`, `packages/api/src/market-data.test.ts` | Optional strict object `volumeTotals` in `VertexDomUpstreamSchema`. A partly filled object is invalid |
| `packages/api/src/contracts/flow.ts`, `packages/api/openapi.json`, `packages/api/src/flow/flow-live-dom.contract.test.ts` | `tapeCoveredSince: timestamp.nullable()`; `bun run openapi:generate` |
| `packages/api/src/flow/flow-live-dom-rules.ts`, `packages/api/src/flow/flow-live-dom-rules.test.ts` | Input `volumeTotals: LiveDomVolumeTotals \| null`; totals, limit and start time come from it |
| `packages/api/src/server/flow/flow-live-dom.ts`, `packages/api/src/server/flow/flow-live-dom.test.ts` | Passes `volumeTotals` on for the live and the recorded book; `liveDomFrameKey` gets the limit and the start time |
| `apps/web/src/features/flow/live-dom-view-model.ts`, `apps/web/src/features/flow/order-flow-readings-view-model.ts` and their tests | `noNetVolumeText(reason, frame)` gives the reason for both cards |
| `apps/web/src/lab/fixtures/flow.ts` | The lab frame has totals and a start time |
| `docs/vertex-rebuild/flow-pipeline.md`, `CHANGELOG.md` | The new field and rules |

Expected results of the edge cases:

| Input | Result |
| --- | --- |
| Start 1 s before the window, or equal | `none` |
| Start 1 s after the window start, or `null` | `feed_start` |
| 60,000 trades and a start before the window | `none` |
| 200 prices, totals larger than their sum | `none`, the frame has the totals |
| Recorded book of the day before, live trades | Totals, limit and start of the live trades |
| Break without a new trade | New frame key |

### Pull request 2: history service

| File | Change |
| --- | --- |
| `infra/quant-vps/history/vertex_history.py` | `_dom_side(price, bid, ask, previous, different)`; `TapeFeed` keeps `(second, {price: [price, buy, sell, unsigned, prints]})` for 3,660 s; `_nearest_levels` cuts to 200 prices; a contract change clears the counts, the last trade and the prices of the tick rule; `volumeTotals` in `live_volume` and `dom`; `coveredSince` is not cached; `_sign_dom_prints` and `DOM_MAX_PRINTS` go away; version 1.12.0 |
| `infra/quant-vps/history/test_vertex_history.py` | See below; three version assertions |
| `infra/quant-vps/history/install-history.sh` | Smoke check after `health-connected`: the ES `/dom` answer has all six keys. `coveredSince` can be `null` |
| `docs/vertex-rebuild/flow-pipeline.md`, `docs/vertex-rebuild/quantvps-status-endpoint.md`, `CHANGELOG.md` | Version, object, known limits |

Tests: the totals equal a direct count with more than 200 prices, with more than 50,000 trades and with all three sides; a reset time; trades that leave the window without a new trade; an out-of-order trade; the start time after the first trade, a break, 60 s and 60.5 s of silence, a new subscription and a contract change.

### Release and live check

1. After 19:00 New York time: stage and release the web app ([README](../../../../infra/quant-vps/web/README.md)). With service 1.11.1 the ladder is live and no card says "Trade feed complete since".
2. Only when the live web app shows the new SHA: install the history service with `install-history.sh`. It saves the old files first and must print `protected containers: start times unchanged`.
3. Direct count: save one `/dom` answer, wait 4 s, read all trades of the same seconds from `/tape`, sign them with a separate script and compare. Trades of the last second can differ, because `/dom` can answer inside a second.
4. Take dark screenshots of the live page at 1440 px and 375 px with headless Chrome on the rig, for a complete NQ window with more than 200 traded prices. If the evening has no such window, do this step in the next regular session; the release stays in place.

### Acceptance

1. The live `/dom` answer has `volumeTotals`, equal to the direct count of step 3. The tests compare it with a direct count above both limits.
2. The live NQ card shows a net volume with more than 200 traded prices and names the start of the trade feed.
3. `bun run verify:prepush` and `ci-gate` pass for both pull requests.
