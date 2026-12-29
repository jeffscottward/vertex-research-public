# Options chain: listed strikes only, and a true name for quotes before the open

Cards `vertex-options-chain-unlisted-strikes` and `vertex-options-chain-preopen-live-rows`, 2026-12-28. Follow-up of
[Options chain: IBKR closing quotes](../vertex-options-chain-frozen-quotes/plan.md). Read-only market data for research
display: no order, arming, sizing or risk path. Baseline: commit `fa060a95d`.

![Before and after: strikes with an IBKR quote, and the page before the open](before-after.png)

`vertex-history` is the service on QuantVPS that reads IBKR. A wave is one group of at most 24 quote requests. "Frozen"
is IBKR's mark for the last quote recorded at the close; "live" is its mark for a current quote.

## Problem

1. **Unlisted strikes.** `/option-chain` takes the 60 strikes nearest the price from IBKR's chain definition, which has
   the strikes of all expiries together. SPY 2027-02-19 lists a strike every 5 dollars, so 48 of the 60 do not exist
   (IBKR code 200). The page fills the rest from stored quotes, mostly Yahoo's.
2. **Before the open.** Before 09:30 and in the first minutes after 16:00, IBKR marks every row "live". The page uses only
   "frozen" rows, so it says that the closing quotes did not arrive and shows old Yahoo quotes.

## Goals and non-goals

Goals:

- IBKR is asked only for strikes that exist for the expiry, within the limits of today: 24 market data lines, 40
  messages per second, 14 s per request.
- Before the open and after the close the page shows the quotes IBKR has, and never calls a quote a closing quote when
  IBKR does not mark it so.

Non-goals:

- Closing quotes before the open. IBKR does not send them at that time, and nothing stores them for every symbol.
- A new source, table, collector run, IBKR connection or cost.

## Measured on QuantVPS, 2026-12-28, market closed, separate read-only connection

| Expiry | Listed strikes | Of the 60 nearest, listed | Time of the strike list | Strikes quoted by the new code |
| --- | ---: | ---: | ---: | --- |
| SPY 2027-02-19 | 141 | 12 | 2.1 s | 50 first request, 60 second request |
| NVDA 2027-02-19 | 99 | 16 | 0.9 s (2027-03-19) | 50 first request |
| QQQ 2027-02-19 | 154 | 12 | 1.3 s (2027-03-19) | 50 first request |
| TSLA 2027-01-15 | 163 | 46 | 1.1 s (2027-03-19) | 48 first request |
| AAPL 2027-01-15 | 109 | 48 | 0.7 s (2027-03-19) | 48 first request |
| PLUG 2027-01-15 | 12 | 12 (all) | 0.1 s (2027-03-19) | 12 first request |

- The call list and the put list had the same strikes for all 8 expiries checked, so the calls alone are enough.
- Strike lists that follow each other come one per 5 s. Other requests, also on the same connection, are not slowed.
- These runs had no wait before the first wave: that wave asked 10 unlisted strikes for SPY, NVDA and QQQ.

Not measured: the live data type during a session, and the page before 09:30 (planned for 2026-12-29).

## Design

### 1. `vertex-history` 1.13.0

- `_listed_strikes` asks IBKR for the calls of one expiry (`reqContractDetails` without a strike) and keeps the strikes
  for 24 h per symbol, trading class and expiry. The request goes out just before the snapshot of the underlying.
- The first wave waits at most 2 s for the list, and never so long that it loses its own 3 s minimum. A wave of
  unlisted strikes costs more than that.
- The strikes are chosen again before each wave. When the list arrives late, the later waves use it and the unlisted
  rows leave the answer. When it arrives after the request, the next request finds it.
- Without a list (refused, lost, too late) the service does what it does today. It asks for the list again after 30 s.
- `complete` is false when the list is not known and an asked strike does not exist, so the API asks again after 60 s
  and not after 15 minutes.

### 2. API and page

- When IBKR sends no "frozen" row but "live" ones, the adapter returns these quotes with `offHoursAt`, the time of the
  read. With one "frozen" row or more, only the "frozen" rows count, as today.
- The merge tags them `sources.quote: "offHours"`. They take the place of closing quotes in the source order. They are
  only sent with `quoteFallback: "closing"`, so the snapshot collector never stores them. The spread, the expected move and
  lambda refuse them, as they refuse closing quotes. The order capture never sees them.
- The model price of these quotes is computed at the time of the read, with the forward price from put-call parity.
- The line above the table: "IBKR sends no closing quotes now: it has none before the open and in the first minutes after
  the close. n contracts show IBKR's bid and ask of `<date time>` New York time, outside the regular session. They are not
  closing quotes." The cells have a wavy underline, a screen-reader text and a legend entry.
- The API keeps such an answer for 60 s. The page does not ask again by itself; a reload gives newer quotes.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Strikes from the Quant Data or Nasdaq chain rows | Another source decides what IBKR is asked; a strike they miss stays missing. IBKR has the exact list |
| Learn from code 200 answers | Each unlisted contract costs a message; 48 strikes cost 96 of them on every new expiry |
| Ask for more strikes until 60 exist | SPY would need about 300 strikes: 600 messages at 40 per second do not fit in 14 s |
| Say only "IBKR has no closing quotes before the open" | True, but the owner then sees days-old Yahoo quotes while IBKR has quotes of today |
| Store the closing quotes in the evening | A new collector run for a fixed list of symbols; the owner opens any symbol |

## Risks

| Risk | Answer |
| --- | --- |
| The strike list slows the first request of an expiry | At most 2 s, and only the first request per expiry and day; the first request then quotes 48 to 60 strikes |
| IBKR refuses or delays the list | Same behavior as today for that request |
| A strike is added during the day | It is missing until the list is 24 h old; the chain definition has the same limit today |
| Quotes before the open are wide or thin | The page gives their time and says that they are from outside the session; no other calculation uses them |
| Installing the service restarts it | ES and NQ streams stop for some seconds. Install only outside 07:00-10:00 and 16:00-19:00 New York time, after the release of `vertex-history-dom-volume-totals` |

## Implementation plan

| File | Change |
| --- | --- |
| `infra/quant-vps/history/vertex_history.py`, `test_vertex_history.py` | `StrikeList`, `_listed_strikes`, wave loop, version 1.13.0, tests |
| `packages/api/src/contracts/options-chain.ts`, `openapi.json` | `offHours` source |
| `packages/api/src/server/options-chain-ibkr.ts`, `options-chain-source.ts`, `options-chain.ts`, `options-spread.ts` | `offHoursAt`, model time, text |
| `packages/api/src/options/options-chain-closing.ts`, `options-chain-merge.ts`, `options-chain-model.ts`, `options-chain-stored.ts` | tag, order, texts |
| `apps/web/src/features/stock-detail/options-chain-table.tsx`, `options-lambda-chart.tsx`, `stock-detail-workspace.tsx` | mark, legend, side panel |
| `docs/vertex-rebuild/quantvps-status-endpoint.md`, `docs/data-sources-and-platform-roles.md`, `CHANGELOG.md` | text |

## Acceptance check

1. Service tests, API and web tests and the full CI lane pass on the reviewed head.
2. Live service, SPY 2027-02-19, 60 strikes: no row with `no_security_definition`, at least 48 listed strikes on the first
   request and 60 on the second.
3. `/health` before and after: client id 77 connected, `subscribes` and errors of ES and NQ unchanged by the requests.
4. Live page before 09:30 New York time, AAPL: contracts show IBKR quotes. They are named closing quotes only when IBKR
   marks them "frozen"; otherwise the page gives the time of the read. Dark screenshots at 1440 px and 375 px.
5. Live session, SPY 2027-02-19: no `no_security_definition` row, and the number of strikes quoted is recorded.

## Rollout and rollback

1. Merge after CI. Install `vertex-history` 1.13.0 from the merge commit, then `vertex-web` through
   `restart-when-idle.sh --deploy`. Each works with the older version of the other.
2. Rollback: `vertex-web` to the previous release; `vertex-history` with its rollback folder. No database change.
