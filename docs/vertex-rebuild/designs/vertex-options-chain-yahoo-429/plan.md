# Options chain without Yahoo quotes

Card `vertex-options-chain-yahoo-429`, 2026-12-24. Research display only: no order, arming or risk path.

## Problem

Yahoo answers HTTP 429 to `GET /v1/test/getcrumb` from the web server, the rig and a third machine (a cloud
sandbox, one request on 2026-12-24, no `Retry-After` header). Without that token there is no Yahoo chain. IBKR
quotes 12 strikes, and only from 09:30 to 16:00 New York time. So outside the session `/stock/AAPL` has no bid,
ask, Model or Gap, and the message ("Yahoo did not issue a session token") does not say why.

## Choice

| Option | Result | Decision |
| --- | --- | --- |
| Change the user agent until Yahoo answers | Full chain for now. It is a way around the provider's refusal, and it can stop at any time | No |
| Ask IBKR for more strikes | Does not help outside the session, which is the reported case; needs a vertex-history change and uses its market-data lines | No |
| Show the stored chain snapshots with their age | Real quotes that the platform already has, for the stored symbols and expiries | Yes |

The adapter keeps its user agent. After HTTP 429 it sends nothing for `Retry-After` seconds, or 10 minutes (at
most 1 hour), and the source line says that Yahoo refuses the server.

## Behaviour

- `optionsChain.chain` gets the optional input `quoteFallback: "stored"`. Only the stock page sends it.
- The store is read only when Yahoo has no contract with an ask above zero for the expiry. This includes the
  0 and 0 that Yahoo can send outside market hours.
- A stored quote only fills a contract that a current source lists. An old strike without IV could otherwise become
  the at-the-money strike and hide the ATM IV and the expected move.
- Order per contract: IBKR live, Yahoo with an ask above zero, stored. A stored pair needs ask > 0 and
  ask >= bid >= 0, and its snapshot is at most 5 days old (a long weekend with a holiday).
- `storedQuotes` in the answer holds the snapshot time, the source, the number of quotes and one sentence. The page
  shows the sentence above the table and the stored values in italics.
- When the newest snapshot of the expiry has no usable quote, up to three older ones within the 5 days are tried.
- When there are none, the sentence gives the reason: other expiries are stored (it lists them), no chain of the
  symbol, too old, no usable quote, no store on the server, or a failed read.
- Model and Gap of stored quotes use the spot and time of the snapshot. A later move of the stock is not a gap.

## Where a stored quote is never used

- **Snapshot collector** (`research/backtests/option-chain/snapshot.py`): it reads `optionsChain.chain` and stores
  contracts that Yahoo does not have. It would store an old quote again with a new time. It does not send the
  input, so it gets the same answer as before.
- **Spread price and expected move:** a past price does not fit the current spot.
- **Lambda:** it divides today's delta and spot by the option price.

## Limits

- The collector stores three expiries per symbol (two monthlies from 21 days, and the nearest LEAPS) for the Core
  7, 24 ETFs and 98 S&P 100 stocks. The page opens on the nearest expiry, which is often a weekly: it then names
  the stored expiries.
- When Quant Data, IBKR and Yahoo all give no chain, the page still shows an error: Yahoo's, else IBKR's.
- A newest snapshot with only a few usable quotes is used as it is; an older, fuller one is not merged into it.
- The collector reads Yahoo too (`yfinance`). If Yahoo refuses it as well, the stored chains get older, and after
  5 days the page says so.

## Acceptance

Outside market hours `/stock/AAPL` shows bid and ask with their source and age, or says why not. Covered by
`options-chain-stored.test.ts`, `options-chain.test.ts` ("stored quotes", HTTP 429), the stock-detail page tests
and a browser check of the lab page with the dummy symbol `STORED`.
