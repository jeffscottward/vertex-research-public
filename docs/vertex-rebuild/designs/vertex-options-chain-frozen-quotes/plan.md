# Options chain: IBKR closing quotes while the market is closed

Card `vertex-options-chain-frozen-quotes`, 2026-12-25. Follow-up of
[Options chain: Yahoo last](../vertex-options-chain-yahoo-last/plan.md). Read-only market data for research display: no
order, arming, sizing or risk path. Baseline: commit `0adb4f5382226cddd876158389623d5dfafe2b16`.

![Before and after: bid and ask on the options chain while the market is closed](before-after.png)

`frozen` is the name of IBKR and of the service `vertex-history` for the last quote recorded at the close. `closing` is
the name in the API and on the page.

## Problem

While the US option market is closed, `/stock/<symbol>` shows no closing bid and ask. The page asks IBKR only during the
session. After the close it shows a stored chain snapshot (AAPL on 2026-12-24: from 11:15 New York time, before the
close), then Yahoo Finance, which refuses this server (HTTP 429). A symbol without a stored snapshot shows no bid and ask.

IBKR has the closing quotes. It sends them only after the client asks for market data type 2. `vertex-history` never does.

## Goals and non-goals

Goals:

- With the market closed, the page shows IBKR's closing bid and ask, marked as closing quotes with the session date.
- The ES and NQ tape and depth streams, and the live option quotes, work as before.
- The first table appears as fast as before this change.

Non-goals:

- No collector run after the close and no new table.
- No spread and no expected move from closing quotes.
- No new contracts in the table: a closing quote fills a contract that Quant Data or Yahoo lists. When neither has a
  chain for the symbol, the page still has no chain.

## Measured

On QuantVPS, 2026-12-25, market closed, over a separate read-only connection:

| Request | Contracts listed at IBKR | Bid and ask | Ask only | Neither in time | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| AAPL 2027-01-15, 60 strikes | 94 | 82 | 10 | 2 | 12.7 s |
| SPY 2027-01-15, 60 strikes | 120 | 120 | 0 | 0 | 12.0 s |
| PLUG 2027-01-15, all 12 strikes | 24 | 14 | 10 | 0 | 3.0 s |
| AAPL 2026-12-28, 60 strikes | 104 | 58 | 46 | 0 | 10.5 s |

- 2027-01-15, 16 contracts of AAPL, SPY and PLUG: the default type gives a bid and ask for 0 of them, the frozen type
  for 16.
- Six SPY contracts had the same bid and ask at 00:47 and 07:05 New York time.
- 296 contracts tick by tick until `tickSnapshotEnd` (11 to 12 s; AAPL, SPY, PLUG, NVDA): IBKR first sends type 1 with
  "no bid, no ask" (not for all contracts), then type 2 and the closing prices in one burst. 256 contracts got a bid and
  an ask, the bid first each time. 40 got an ask and never a bid: 39 of them were at least 2 % out of the money, 1 was in
  the money (NVDA 2026-12-31 144 put).
- The underlying price in the frozen answer is the last trade after hours, not the price at the option close.

Not measured: a trading day before 09:30, a weekend, and 16:00 to 16:15. IBKR sends no time with a frozen quote, so the
session date on the page is inferred from the NYSE calendar.

## Design

### 1. `vertex-history` 1.10.0: `/option-chain?dataType=frozen`

- `dataType` is `live` (default) or `frozen`. A live request keeps its cache key, its echo and its answer.
- **Second connection, own client id 79.** The previous plan forbade `reqMarketDataType` on the shared connection until a
  live test shows what it does. That stays forbidden: the call sets the type for a whole connection, and the ES and NQ
  streams and the live quotes run on client id 77. A frozen request uses a second `IbGateway` object
  (`ClosingGateway`) with its own IBKR connection. It opens with the first frozen request, stays open, and opens again
  after a loss. `reqMarketDataType(2)` is sent after every handshake; without it the connection is closed.
- **Shared limits.** One option request at a time for both types (lock and 5 s spacing), at most 24 market data lines,
  one-shot snapshots, 14 s per request, 30 s service cache.
- **Not shared.** The 15-minute memo "not subscribed" is kept per type, so a refused frozen request does not stop live
  ones. The restart rule (three failed connects) counts only client id 77, because a restart stops the tape and the
  depth. TCP connection, connect and handshake of client id 79 have 4 s each, because they hold the shared lock.
- A frozen row is done when its ask arrived. A bid that comes later in the same wave still counts. A contract without a
  bid at the close has `bid: null`.
- A frozen answer has `complete`: true when every strike was asked and IBKR marked every listed row `frozen`. "Frozen" without a
  price is an answer: nobody quoted the contract (the two AAPL rows "neither in time" above, strike 367.5).
- `/health` gains `closing: {client_id, connected}`. `connected: false` is normal before the first frozen request.

### 2. API: `optionsChain.chain`

- `quoteFallback: "stored"` works as before and never waits for IBKR. While closing quotes can be asked, its answer says
  so (`closingQuotes.pending: true`).
- `quoteFallback: "closing"` waits for the closing quotes and merges them. Without `quoteFallback` no past quote is sent,
  so the snapshot collector, `optionsChain.spread` and `optionsChain.expectedMove` never see one.
- A row counts when IBKR marks it `frozen`, it has an ask above 0, and a bid between 0 and the ask. An out-of-the-money
  contract also counts without a bid: "no bid at the close" is an answer, so the page shows "no bid", never an older bid
  of another source. An in-the-money contract has a value: its missing bid is unknown, and the row is not used. "At the
  money" is the strike where the closing call and put are worth the most alike, not the price after hours.
- Order of bid and ask: `quote` = closing, IBKR live, Yahoo, stored; `quoteClosed` (stored IBKR quotes of the last
  session exist) = closing, IBKR live, stored, Yahoo. Closing quotes exist only after the session, so they never hide a
  live quote; a live one can still be in the 60 s cache. Tag: `sources.quote: "closing"`.
- Model price and gap of a closing quote come from the closing quotes alone, at the NYSE close, with the forward price
  from put-call parity (no spot, see "Measured"). Options that trade until 16:15 get a model time that is 15 minutes too
  early. Lambda is not computed from a past price.
- The API keeps a complete answer for 15 minutes and a partial one for 60 s, per symbol, expiry and session, at most 200.
  Simultaneous requests share one read. Failures and empty answers are not kept.

`closingQuotes: {message (max 600), pending, quoteCount, sessionDate}` by case:

| Case | Field | `pending` | `quoteCount` | Message |
| --- | --- | --- | ---: | --- |
| No `quoteFallback`, session running, service not configured, or not a plain US stock ticker | absent | | | |
| `"stored"` | present | true | 0 | Closing quotes of the session `<date>` are loading. |
| `"closing"`, shown for n contracts | present | false | n | n contracts show IBKR's closing bid and ask of the session. Not live. IBKR sends no quote time. |
| `"closing"`, no usable row | present | false | 0 | IBKR sent no closing quotes for this expiry. |
| `"closing"`, only for strikes that no other source lists | present | false | 0 | The closing quotes are for other strikes than those in the table. |
| `"closing"`, service busy (HTTP 429) | present | true | 0 | Closing quotes are loading. |
| `"closing"`, other failure or switched off | present | false | 0 | The closing quotes did not arrive, with the reason. |

When closing quotes are shown and no contract shows a stored one, `storedQuotes` is left out: its text would explain
quotes that nobody sees.

### 3. Page `/stock/<symbol>`, options tab

- The page asks for `"stored"` first and shows the table. When the answer says `pending`, it asks for `"closing"` and
  replaces the table when the answer has the same expiry. While the answer says `pending`, it asks again after 5 s, at
  most 5 times.
- When the closing request fails or stays pending, the first table stays and the line above it says that the closing
  quotes did not arrive. A change of symbol or expiry cancels the wait. The page asks only on the tabs that show the
  chain (Chart, Options chain).
- Closing quotes give no expected move. When any past quote is shown, stored or closing, the page takes the expected move
  from the server, which computes it without past quotes; until that answer the move of the first table stays.
- A closing bid, ask, model price or gap has a dashed underline, a screen-reader text and a legend entry with the date.
  The side panel says "Includes closing asks of <date>, not live."

## Alternatives considered

| Option | Benefit | Why not |
| --- | --- | --- |
| Switch client id 77 to type 2 and back | One connection | The type holds for the whole connection: a live request or a stream restart in between would get the wrong type |
| Collector run after the close into the existing snapshot table | Page answers from the database | Covers only the collected symbols and expiries; the owner opens any symbol |
| One page request that waits | Simpler page | The table would appear after up to 15 s instead of under 1.5 s |
| Tag the closing quotes as `stored` | No new tag | The page must name them as closing quotes; a stored quote can be from 11:15 |

## Risks

| Risk | Answer |
| --- | --- |
| The frozen type changes the ES and NQ streams | Separate connection; a test fails when the call appears anywhere else. `/health` before and after. CME futures are closed on 2026-12-25, so prints and depth updates are compared on Sunday evening 2026-12-27, when futures trade and options do not |
| More load on the shared gateway | The same lock and the same limit of 24 lines cover both types |
| Client id 79 is in use, or the gateway accepts and stays silent | No handshake: the frozen request fails after 4 s with a message; live quotes and streams go on. Ids in use on 2026-12-25: 1, 31, 42, 52, 61, 62, 77, 78, 97, 98, 187, 195 |
| IBKR returns a quote of an older session, or changes it before the open | Compared on Monday 2026-12-28 before 09:30 with the values of 2026-12-25. Different values: correct the text or stop asking at that time |
| An ETF option trades until 16:15 | Expected, not measured: IBKR marks it `live`. Only `frozen` rows count; without one the answer is "pending" |
| The web app is newer than the service | A service before 1.10.0 answers 400 to `dataType`; the page says that closing quotes are not available and shows what it shows today. No second try with 12 strikes |
| Access | Market data calls only (allow-list test), the same bearer token and tailnet route |

## Acceptance check

1. Market closed, live site: `/stock/AAPL`, options tab, shows bid and ask marked as IBKR closing quotes with the date of
   the last NYSE session, and says that they are not live. Screenshots at 1440 px and 375 px.
2. `/health` before and after three frozen requests: client id 77 stays connected; state, subscription counts and errors
   of the ES and NQ tape and depth feeds are unchanged.
3. A live request (`dataType` absent) returns the same fields as before; the tests of the live path pass unchanged.
4. Sunday 2026-12-27 after 18:00 New York time (futures trade, options do not): during three frozen requests the ES and NQ
   prints and depth updates go on and `subscribes` does not rise. If not: put `vertex-web` back to the previous release,
   which stops the frozen requests without a restart of the streams.
5. Monday 2026-12-28 before 09:30: the frozen quotes of 20 contracts equal those of 2026-12-25. If not: correct the text
   or stop asking at that time.
6. Tests cover: a missing bid, a failed second connection, busy, an old service, a partial answer, an early close, an open
   session, a changed expiry while pending.
7. `python3 test_vertex_history.py`, the API and web tests and the full CI lane pass on the merged head.

## Implementation plan

### Phase 1: service

| File | Change | Tests |
| --- | --- | --- |
| Modify `infra/quant-vps/history/vertex_history.py` | `validate_option_chain` takes `dataType`; `IbGateway` gets class values `client_id`, `handshake_seconds`, `option_complete` and the hook `_session_opened`; new `ClosingGateway`; `HistoryService(closing_gateway=...)`; memo per type; `complete`; health; `main` builds and closes it | Modify `infra/quant-vps/history/test_vertex_history.py`: `ClosingQuotesTest`, `data_type_problems` |
| Modify `infra/quant-vps/history/install-history.sh`, `vertex-history.service` | the installer checks for `reqMarketDataType`; client id 79 in the texts | installer run |

### Phase 2: contract and API

| File | Change | Tests |
| --- | --- | --- |
| Modify `packages/api/src/contracts/options-chain.ts` | `quoteFallback` enum, `sources.quote` value, `OptionsClosingQuotesSchema`, `isPastQuote` | `options-chain-stored.test.ts` |
| Modify `packages/api/src/server/options-chain-source.ts` | `OptionsClosingSnapshot`, `OptionsClosingQuoteSource`, `OptionsChainSourceBusy` | |
| Modify `packages/api/src/server/options-chain-ibkr.ts` | `createIbkrClosingQuoteSource`; `lastUsSession` also returns the day and the close | `options-chain-ibkr.test.ts` |
| Create `packages/api/src/options/options-chain-closing.ts` | the messages of the table above | `options-chain-stored.test.ts` |
| Modify `packages/api/src/options/options-chain-merge.ts`, `options-chain-model.ts`, `options-chain-stored.ts` | orders, note names, IBKR source line, model price per source, stored text | their tests |
| Modify `packages/api/src/server/options-chain.ts` | closing read, cache, answer fields | `options-chain.test.ts` |
| Modify `packages/api/src/options/options-expected-move.ts`, `packages/api/src/server/options-spread.ts` | refuse a closing quote like a stored one | `options-chain-stored.test.ts` |
| Generate `packages/api/openapi.json` | `bun run` generator | gate |

### Phase 3: page and texts

| File | Change | Tests |
| --- | --- | --- |
| Modify `apps/web/src/features/stock-detail/stock-detail-workspace.tsx` | second request, line, side panel | `stock-detail-workspace.test.tsx` |
| Modify `apps/web/src/features/stock-detail/options-chain-table.tsx`, `options-lambda-chart.tsx` | mark, "no bid", legend, lambda text | their tests |
| Modify `apps/web/src/features/stock-detail/fake-gateways.ts` | closed-market fixture | |
| Modify `docs/data-sources-and-platform-roles.md`, `docs/vertex-rebuild/quantvps-status-endpoint.md`, `CHANGELOG.md` | text | docs gate |

### Rollout and rollback

1. Merge after CI. Deploy `vertex-history` 1.10.0 from the merge commit (the installer keeps a rollback folder), then
   `vertex-web` through `restart-when-idle.sh --deploy`. Allowed all day on 2026-12-25 (NYSE holiday); on other days see
   the [deploy blackout](../../../../infra/quant-vps/web/README.md#deploy-blackout).
2. Rollback: `vertex-web` to the previous release; `vertex-history` with its rollback folder. No database change.
