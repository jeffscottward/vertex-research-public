# Options chain: ask only for listed strikes, and name IBKR quotes from outside the session

Cards `vertex-options-chain-unlisted-strikes` and `vertex-options-chain-preopen-live-rows`, 2026-12-28. Follow-up of
[Options chain: IBKR closing quotes](../vertex-options-chain-frozen-quotes/plan.md), which defines the terms not
explained here. Read-only market data for research display: no order, arming, sizing or risk path. Baseline: commit
`fa060a95d`. Review: [goldfish_review_report.md](goldfish_review_report.md).

![Before and after: strikes with an IBKR quote, and the page during one night](before-after.png)

`vertex-history` is the service on QuantVPS that reads IBKR. A wave is one group of at most 24 quote requests (12
strikes, a call and a put each). "Frozen" is IBKR's mark for the last quote recorded at the close; "live" is its mark for a
current quote.

## Problem

1. **Unlisted strikes.** `/option-chain` takes the 60 strikes nearest the price from IBKR's chain definition, which has
   the strikes of all expiries together. SPY 2027-02-19 lists a strike every 5 dollars, so 48 of the 60 do not exist
   (IBKR code 200). The page fills the rest from stored quotes, mostly Yahoo's.
2. **Outside the session.** For some minutes after 16:00, and from an unknown hour of the night until 09:30, IBKR marks the
   rows "live". The page uses only "frozen" rows, so it says that the closing quotes did not arrive and shows old Yahoo
   quotes.

## Goals and non-goals

Goals:

- Once the strike list of an expiry is known, IBKR is asked only for strikes on it. The limits stay: 24 market data
  lines, 40 quote messages per second, 14 s per request.
- Outside the session the page shows the quotes IBKR has, and never calls a quote a closing quote when IBKR does not mark
  it so.

Non-goals:

- Closing quotes before the open for every symbol. IBKR does not send them then, and nothing stores them for all symbols.
- A new source, table, collector run, IBKR connection or cost.

## Measured

On QuantVPS, 2026-12-28, market closed, over a separate read-only connection, frozen type, 60 strikes asked:

| Expiry | Listed strikes | Of the 60 nearest, listed |
| --- | ---: | ---: |
| SPY 2027-02-19 | 141 | 12 |
| QQQ 2027-02-19 | 154 | 12 |
| NVDA 2027-02-19 | 99 | 16 |
| TSLA 2027-01-15 | 163 | 46 |
| AAPL 2027-01-15 | 109 | 48 |

- IBKR answers one strike list in 0.1 to 2.1 s. Lists that follow each other come one per 5 s; this limit is IBKR's.
- The call list and the put list had the same strikes for all 8 expiries checked, so the calls alone are enough.
- First request of 32 expiries that nobody had asked for (8 symbols), 16 with a wait of up to 2 s for the list and 16 without:

| | Strikes quoted, mean | Lowest | Complete answers | Requests for contracts that do not exist |
| --- | ---: | ---: | ---: | ---: |
| With the wait | 55.8 | 48 | 12 of 16 | 0 |
| Without | 55.9 | 48 | 10 of 16 | 12 to 20 in 11 of 16 runs |

- The marks of AAPL on 2026-12-28 (New York time): live at 09:00 with other prices than at the last close, live at 16:03,
  frozen at 16:21. The hour of the change at night is not known.

Not measured: the live type during a session, how many contracts have a usable quote before the open, and the new page
before 09:30 (planned for 2026-12-29).

## Design

### 1. `vertex-history` 1.13.0 (released as part of 1.14.0)

- The service asks IBKR for the calls of one expiry (`reqContractDetails` without a strike) and keeps the strikes for the
  New York day, per symbol, trading class, expiry and IBKR connection. The request goes out just before the snapshot of the
  underlying.
- The first wave waits at most 2 s more for the list, and less when under 5.25 s of the request time is left: a wave needs
  3 s. The wait does not give more strikes (table above). It is there because a request for 12 strikes or fewer has no
  later wave in which a late list could count, and because it saves the messages for contracts that do not exist.
- The strikes are chosen again before each wave. When the list arrives late, the later waves use it and the unlisted
  rows leave the answer. When it arrives after the request, the next request finds it. This happens when a user opens
  expiries faster than one per 5 s.
- Without a list (refused, lost, too late) the service works as before this change. It asks for the list again after 30 s.
- `complete` tells the API whether it may keep a frozen answer for 15 minutes (true) or 60 s (false). It is false when a
  strike had no wave because the 14 s ended, as before, and now also when the list is not known and an asked strike does not
  exist. The API does not ask by itself: the next view after 60 s does.

### 2. API and page

- The API asks for closing quotes only while no US session runs, as before. When more rows with a price are "live" than
  "frozen", the IBKR adapter returns the live ones with `offHoursAt`, the time of the read. IBKR gives no time of the quote
  itself. A live row without a bid is not used, because there a missing bid proves nothing.
- When the read ended after 09:30, the answer counts as "busy" and the page asks again, which gives the normal live chain.
- The API keeps the closing quotes it read during a night until the next session starts (at most 200 expiries, in memory).
  Later answers of the same night add strikes to them. When IBKR later sends live rows, nothing or an error, the page
  still shows them.
- Without kept closing quotes the contracts are tagged `sources.quote: "offHours"`. They take the place of closing quotes
  in the source order, before the stored IBKR quotes of the last session: they are newer, and their time is shown. They are
  only sent when the page asks with `quoteFallback: "closing"`, so the snapshot collector never stores them. The spread, the
  expected move and lambda refuse them, as they refuse closing quotes. The order ticket never uses them.
- The model price and its gap use the time of the read as valuation time (closing quotes use the close) and the forward
  price from put-call parity.
- The line above the table says: "The US regular session is over. IBKR sends no closing quotes now: it has none before the
  open and in the first minutes after the close. n contracts show the bid and ask that IBKR gave at `<date time>` New York
  time, outside the regular stock session. They are not closing quotes." The cells have a wavy underline, a screen-reader text
  and a legend entry. The side panel says "Includes off-hours asks, not live."
- The API keeps such an answer for 60 s. The page does not ask again by itself; a reload gives newer quotes.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Strikes from the Quant Data or Nasdaq chain rows | Another source decides what IBKR is asked; a strike they miss stays missing. IBKR has the exact list |
| Learn from code 200 answers | Each unlisted contract costs a message; 48 strikes cost 96 of them on every new expiry |
| Ask for more strikes until 60 exist | About 300 strikes on a 1-dollar grid: 600 requests and up to 120 cancels, about 18 s at 40 per second. The limit is 14 s |
| One blocking lookup with a time limit | Simpler, but it throws away a list that comes late. With one list per 5 s that is the normal case for a user who opens one expiry after another |
| Keep the `closing` tag and add a time | The tag would be false |
| Say only "IBKR has no closing quotes before the open" | True, but the owner then sees days-old Yahoo quotes while IBKR has quotes of this morning |
| Store the closing quotes in the evening | A new collector run for a fixed list of symbols; the owner opens any symbol |

## Risks

| Risk | Answer |
| --- | --- |
| The strike list slows a request | At most 2 s, and only until the list of that expiry is known. When no other option request runs, the first request quoted 48 to 60 strikes. The order ticket's market check shares the lock and can answer "busy" up to 2 s longer |
| IBKR refuses or delays the list | The service works as before this change for that request |
| A strike is added during the day | It is missing until the next New York day. Before, it was there when another expiry already had it |
| 100 to 330 contract records on the connection of the ES and NQ streams delay their prints | One list per expiry and day. The live check compares `lagSeconds`, `late` and `dropped` of the tape; a delay above 5 s means rollback |
| Quotes before the open are wide or thin | The page gives the time and says that they are from outside the session. Only the model price and its gap use them |
| Installing the service restarts it | ES and NQ streams stop for some seconds. Install only outside the [deploy blackout](../../../../infra/quant-vps/web/README.md#deploy-blackout) |

## Implementation plan

| File | Change | Tests |
| --- | --- | --- |
| Modify `infra/quant-vps/history/vertex_history.py` | `StrikeList`, `_listed_strikes`, wave loop, version 1.13.0 | `test_vertex_history.py`, `StrikeListTest`: late, refused and lost list, day change, other class or expiry, budget that runs down |
| Modify `packages/api/src/contracts/options-chain.ts`; generate `packages/api/openapi.json` | `offHours` source | `options-chain.test.ts` |
| Modify `packages/api/src/server/options-chain-ibkr.ts`, `options-chain-source.ts` | `offHoursAt`, larger group of rows, read after the open | `options-chain-ibkr.test.ts` |
| Modify `packages/api/src/server/options-chain.ts`, `options-spread.ts` | kept closing quotes, model time, text | `options-chain.test.ts`: 16:03, 09:00, evening then morning |
| Modify `packages/api/src/options/options-chain-closing.ts`, `options-chain-merge.ts`, `options-chain-model.ts`, `options-chain-stored.ts` | tag, order, texts | `options-chain-stored.test.ts`, `options-chain-merge.test.ts` |
| Modify `apps/web/src/features/stock-detail/options-chain-table.tsx`, `options-lambda-chart.tsx`, `stock-detail-workspace.tsx` | mark, legend, side panel | `options-chain-table.test.tsx`, `stock-detail-workspace.test.tsx` |
| Modify `docs/vertex-rebuild/quantvps-status-endpoint.md`, `docs/data-sources-and-platform-roles.md`, `CHANGELOG.md` | text | docs gate |

## Acceptance check

1. Service tests, API and web tests and the full CI lane pass on the reviewed head.
2. Deployed service, market closed: `/option-chain?symbol=SPY&expiry=20270219&strikes=60&dataType=frozen` has no row with
   `no_security_definition` and at least 48 strikes. The same request after more than 30 s, with `cache.hit` false, has 60.
3. `/health` before and after the requests of check 2 and 5, all after the install: `connected` is true; `subscribes`,
   `state` and `error` of `tape.feeds` and `state` and `error` of `depth.feeds` are unchanged; `lagSeconds` stays below 5.
4. Live page between 09:00 and 09:25 New York time, two symbols or expiries that nobody opened in the evening: contracts show
   IBKR quotes tagged `offHours`, with the time of the read. When IBKR sends "frozen" rows, this check stays open. AAPL,
   opened in the evening: closing quotes. Dark screenshots at 1440 px and 375 px.
5. Live session, `dataType=live`, SPY 2027-02-19: no `no_security_definition` row and at least 48 strikes.

## Rollout and rollback

1. The live `vertex-web` must have the `/dom` field `volumeTotals` (PR #727), because the service sends it since 1.12.0.
   After this release `vertex-web` must not go back below that one.
2. Outside the deploy blackout, from the merge commit: install `vertex-history` as described in
   [quantvps-status-endpoint.md](../../quantvps-status-endpoint.md), then `vertex-web` with `stage-release.sh` and
   `restart-when-idle.sh --deploy <sha>`. For `/option-chain` each works with the older version of the other. Finish before
   07:00 on the day of check 4.
3. Rollback: `/opt/vertex-history/rollback-history.sh <timestamp>` (this also restarts the ES and NQ streams), and
   `vertex-web` to the previous release as its [README](../../../../infra/quant-vps/web/README.md) says. No database change.
