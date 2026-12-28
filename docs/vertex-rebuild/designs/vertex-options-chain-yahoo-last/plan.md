# Options chain: Yahoo last

Card `vertex-options-chain-yahoo-last`, 2026-12-25. Owner request of 2026-12-24 (owner Discord message (private)):
the options chain must not depend on Yahoo; Yahoo is only a fallback to IBKR and Quant Data. Research display and
storage only: no order, arming, sizing or risk path.

![Before and after: the order of the sources per field](before-after.png)

## Sources per field

| Field | Before | After | Why Yahoo is still there |
| --- | --- | --- | --- |
| Bid and ask, session | IBKR 12 strikes, Yahoo the rest | IBKR up to 60 strikes, Yahoo the rest | One IBKR request has 14 s and 24 lines at one time |
| Bid and ask, market closed | Yahoo, stored only without Yahoo | Stored IBKR quotes of the last session, Yahoo, other stored quotes | Strikes and expiries the collector did not store from IBKR |
| Open interest | Yahoo, Nasdaq, Quant Data | Quant Data, Nasdaq, Yahoo | Contracts without a print that Nasdaq does not list |
| IV | Quant Data, Yahoo | the same | Contracts without a Quant Data IV |
| Delta, flow, spot, expiry list | Quant Data first | the same | Spot and expiry list only when the others fail |
| Last, change, volume, time of the last trade | Yahoo | the same | The IBKR snapshot has a last price without its time, change or volume |
| Dividend yield | Yahoo | the same | IBKR sends it only on a streaming subscription (generic tick 456), which the service forbids. No Quant Data endpoint used here has it. Without Yahoo it is 0 and the page says so |

## Consumers

| Consumer | Before | After |
| --- | --- | --- |
| `/stock/<symbol>` (`optionsChain.chain` with `quoteFallback`) | table above | table above |
| `optionsChain.spread`, `optionsChain.expectedMove`, MCP readers of `chain` | the same merge | the same merge, never a stored quote |
| Collector, Core 7 and 24 ETFs (`research/backtests/option-chain/snapshot.py`) | Yahoo first; stops when Yahoo refuses | IBKR and Quant Data first; whole chains from Vertex when Yahoo refuses |
| Collector, 98 leaders | Yahoo only | nearest monthly IBKR first (`--ibkr-expiries 1`), the rest Yahoo |
| Calibration (`calibrate.py`, CSVs) | Yahoo | not changed: Yahoo only. One smile needs quotes of one time over all strikes. The IBKR strikes near the money do not reach the wing legs, so a run without Yahoo stores chains but measures nothing and exits 1 |
| `cboe-option-iv` job (`services/openbb/vertex_openbb/jobs/cboe.py`) | Cboe, Yahoo only when Cboe fails | not changed: Yahoo is already the fallback |

## Decisions

- **Waves, not more lines.** vertex-history 1.9.0 sends the strikes in waves of 12, nearest the money first. The live
  engine shares the gateway, so the number of lines open at one time stays 24 and the message limit stays 40 per
  second. The adapter asks for 60; a service before 1.9.0 answers 400 before any IBKR call and is asked for 12.
- **No frozen quotes in this change.** `reqMarketDataType(2)` stays forbidden on the shared connection. Card
  `vertex-options-chain-frozen-quotes` later added IBKR's closing quotes on a second connection. While the market is
  closed they now come before the stored IBKR quotes.
- **Stored IBKR quotes only of the last session.** An older one says less about the last close than Yahoo's quote.
- **Provider of bid and ask stored on its own.** `source` covers all fields of a row, so nearly every IBKR row is
  `mixed`. Migration `0129` adds the nullable `quote_source`. Old rows stay null and are not taken as IBKR's.
- **Open interest.** 3 of 42 positive Quant Data print values were lower than Yahoo and Nasdaq
  (`docs/data-sources-and-platform-roles.md`). The owner's order goes first; the tag shows the source.

- **Cost of the collector runs.** The IBKR quote service answers one request at a time, up to 14 s with 60 strikes.
  During the collector runs (11:15, 12:00, 12:30, 14:00, 15:00, 15:30 New York) a page request can get no IBKR quote
  and then shows Yahoo's for up to 60 s. The leaders run asks for one expiry per stock for this reason.
- **Stored quotes and other values.** A past price gives no lambda and no expected move. The page takes the expected
  move from `optionsChain.expectedMove`, which uses the current quotes.

## Rollout order

1. vertex-web with migration `0129`. It works with the old history service and the old collector.
2. vertex-history 1.9.0, outside the [deploy blackout](../../../../infra/quant-vps/web/README.md#deploy-blackout).
3. The collector checkout and the leaders unit on the rig. It also works before step 1: it drops `quoteSource`
   when the server refuses it.

## Measured before the rollout

Production API on 2026-12-25 at 00:04 New York time (market closed), expiry 2027-01-15. Yahoo refused the server at
that time, so no live value came from Yahoo. The stored bid and ask below do not count as live.

| Symbol | Contracts | Bid and ask | IV and delta | Open interest |
| --- | ---: | --- | --- | --- |
| AAPL | 108 | stored from Yahoo 90, none 18 | Quant Data 108 | Nasdaq 106, none 2 |
| SPY | 293 | stored from IBKR and Yahoo 265, none 28 | Quant Data 293 | Nasdaq 291, none 2 |
| PLUG | 10 | none 10 (no stored chain) | Quant Data 10 | Nasdaq 10 |

The bid and ask are for the page (`quoteFallback: "stored"`). Without that option all three symbols had none.

## Measured after the rollout

Monday 2026-12-28, New York time. No fault below is fixed here; each has its own card or is a known limit.

### Page in the session

Expiry 2027-02-19, with `quoteFallback: "stored"`. Yahoo refused the server (HTTP 429) at all three times.

| Time | Symbol | Contracts | IBKR live | Stored | None |
| --- | --- | ---: | ---: | ---: | ---: |
| 10:00 | AAPL | 90 | 78 | 12 | 0 |
| 10:00 | SPY | 108 | 24 | 81 | 3 |
| 10:00 | PLUG | 7 | 7 | 0 | 0 |
| 12:45 | AAPL | 72 | 0 | 72 | 0 |
| 12:45 | SPY | 139 | 0 | 136 | 3 |
| 12:45 | PLUG | 3 | 0 | 0 | 3 |
| 15:45 | AAPL | 96 | 78 | 18 | 0 |
| 15:45 | SPY | 146 | 0 | 143 | 3 |
| 15:45 | PLUG | 4 | 0 | 0 | 4 |

| Field, all 665 contracts | From Yahoo now | Other sources |
| --- | ---: | --- |
| Bid and ask | 0 % | IBKR 187 (28 %), stored 462 (69 %), none 16 |
| IV and delta | 0 % | Quant Data 604, none 61 |
| Open interest | 0 % | Nasdaq 632, Quant Data 7, none 26 |

- The 0 % is not only the new order: Yahoo gave this server nothing. Last price, change, volume and dividend yield have
  no other source, so they were missing.
- Stored quotes are often Yahoo quotes from the collector. For SPY at 15:45 at least 119 of the 143 were: its 15:30
  snapshot has 24 IBKR quotes.
- **12:45, no IBKR quote for any symbol.** The IB gateway lost its IBKR session at 12:39 with the dialog "Existing
  session detected". It was restarted at 13:52 and logged in at 13:53. No IBKR option request between these times
  got an answer.
- **15:45, no IBKR quote for SPY and PLUG.** The IBKR quote service answers one request at a time. It was busy with
  another request and refused these two.

### Collector rows with a bid or an ask

| Runs | Chains | Rows | IBKR | Yahoo | No quote source |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2026-12-24, 11:15, 12:00 and 12:30 (before) | 384 | 40,335 | at most 3.4 % | at least 96.6 % | not stored then |
| 2026-12-28, 11:15, 12:00 and 12:30 (after) | 383 | 36,680 | 24.1 % | 75.9 % | 0 |
| 2026-12-28, all six runs | 766 | 73,242 | 23.5 % | 76.5 % | 0 |

- Only the collector has a "before" for the session. The page was not measured in the session before the rollout.
- In the 372 chains with IBKR quotes, IBKR gave 49 % of the rows. The other 394 chains are Yahoo only: 388 are
  later expiries of the leaders runs, which ask IBKR for one expiry per stock, and 6 are BRK-B.
- Same expiry (2027-02-19), Yahoo share before and after: AAPL 100 % and 57 %, SPY at least 97 % and 90 %.
- Every row with a bid or an ask names its source. The 102 rows without both have none on purpose.

### Strikes from IBKR in 14 s

389 live requests that returned a chain, 10:00 to 15:46, from the log of the history service. Failed requests are not
in it.

- 60 strikes fit: 265 of the 296 requests for 60 strikes sent all 60 in time, 23 sent 48 and 8 sent 36. About 1 % of
  the contracts got no answer in time.
- Many of these strikes do not exist. The service takes the 60 nearest strikes of all expiries together. IBKR answered
  "no such contract" for about half of the contracts. SPY 2027-02-19 lists a strike every 5 dollars near the price, so
  only 12 of the 60 had quotes. Card `vertex-options-chain-unlisted-strikes`.

IBKR gives frozen bid and ask to this account: 16 of 16 contracts, measured on
2026-12-25 at 00:46 (closing quotes of 2026-12-24).

The share per field, read-only, with `VERTEX_ORIGIN` and an agent read key in the environment (from the repository
root; run it before and after the rollout):

```bash
PYTHONPATH=research/backtests/option-chain python3 - <<'PY'
from collections import Counter
from datetime import date
from snapshot import VertexOptionChainClient, target_expiries
api = VertexOptionChainClient.from_env()
for symbol in ("AAPL", "SPY", "PLUG"):
    expiry = target_expiries(api.expiries(symbol), date.today())[0]
    rows = api.chain(symbol, expiry)["rows"]
    contracts = [row[side] for row in rows for side in ("call", "put") if row[side]]
    for field in ("quote", "iv", "openInterest", "delta"):
        print(symbol, expiry, field, dict(Counter(c["sources"][field] for c in contracts)))
PY
```

## Acceptance

- Covered by tests: the order per field, 60 strikes and the fallback to 12, waves and their budget, stored IBKR
  quotes before Yahoo only while the market is closed, a full collector run while Yahoo refuses, and the migration.
- Done after the rollout: the measured tables above. The live AAPL page was checked at 1440 and 375 px on 2026-12-28
  after the close: 57 IBKR closing quotes and 19 stored quotes for 76 contracts.
