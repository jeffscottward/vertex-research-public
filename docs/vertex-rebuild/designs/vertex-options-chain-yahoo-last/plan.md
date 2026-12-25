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
- **No frozen quotes yet.** Outside the session IBKR gives the closing quotes only after `reqMarketDataType(2)`. A
  safety test forbids that call on the shared gateway. It stays forbidden until a live test shows what it does.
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

## Not measured yet

This change was built in a sandbox without access to QuantVPS, IBKR, Quant Data or the production API. No number
below is assumed; each needs one live run.

- The share of values from Yahoo per field for AAPL, SPY and one small-cap, in the session, and outside it
  after the rollout.
- How many waves fit in 14 s, so how many strikes IBKR really gives.
- Whether IBKR gives frozen bid and ask to this account.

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
- Open until the rollout: the measured table, and the live page with dark screenshots (desktop and 375 px).
