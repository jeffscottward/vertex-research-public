# Order flow / AMT auction study (failed auction, acceptance)

Tests two Auction Market Theory rules on the prior session's value area with 5-minute SPY and QQQ bars from 2008 to
2026-11-06: rule A (failed auction back to the prior POC) and rule C (acceptance outside value, continuation). The
option form is a same-day-expiry debit vertical (modelled prices). True order flow (delta) is not in the historical
test; it is reported at each signal after 2026-11-06 as a description, and tested as a confirmation filter once 60
qualifying streamed ES/NQ regular sessions exist from 2026-11-20.

Research only: the study places no order, writes nothing to Postgres and its verdict gives no trading authority.
NautilusTrader stays disarmed. Specs:

- Parent study: [order-flow-amt-auction.md](../../../docs/specs/strategies/order-flow-amt-auction.md).
- Delta-filter follow-up: [order-flow-amt-delta-filter.md](../../../docs/specs/strategies/order-flow-amt-delta-filter.md).

## Code

| File | Role |
| --- | --- |
| `services/research/strategies/order_flow_amt/profile.py` | Prior-session volume profile and value area (port of the live AMT job) |
| `services/research/strategies/order_flow_amt/rules.py` | Frozen rules A and C, fill model, spec hash, NautilusTrader arrays |
| `services/research/strategies/order_flow_amt/data.py` | Bar loaders, ex-dividend dates, `flow_minutes` export reader |
| `services/research/strategies/order_flow_amt/options.py` | 0DTE and weekly debit verticals on the house option model |
| `services/research/strategies/order_flow_amt/study.py` | Ledger, split, statistics, verdicts, NautilusTrader replay, forward check |
| `services/research/strategies/order_flow_amt/delta_filter.py` | Pre-registered true-delta filter, 60-session readiness gate, permutation test |
| `run.py` | Parent study runner |
| `run_delta_filter.py` | Delta-filter readiness check and runner (exits 3 below 60 streamed sessions) |

## Data (on the research machine; never copied into the repository)

- SPY 1-minute bars 2008-2021: `~/Documents/reports/vertex-noiseband/data/spy_1min_2008_2021_cleaned.csv`.
- IBKR 5-minute bars: `~/Documents/reports/vertex-noiseband-retest/data/ib/<SYMBOL>/*.csv` (fetched by
  `services/research/strategies/noise_band_ib_fetch.py` on QuantVPS).
- Forward window: Yahoo 5-minute bars, `~/.local/share/vertex-research-data/order-flow-amt/yahoo-5m/<SYMBOL>/`.
- Ex-dividend dates (Yahoo): `~/.local/share/vertex-research-data/order-flow-amt/dividends/<SYMBOL>.csv`.
- `flow_minutes` export: `~/.local/share/vertex-research-data/order-flow-amt/flow-minutes-<date>.csv` (optional on `run.py` for the forward description; required on `run_delta_filter.py`).
- Option model rows (SPY, QQQ, VIX, VXN, IRX): `~/Documents/reports/vertex-qc-ports/data` (`--market-data`).
- Vendor data are for personal use and are not redistributed. The scripts refuse an output folder inside the
  repository.

## Commands

```sh
# 1. flow_minutes export (read-only; trading server, vertex-postgres container; 730-day retention since PR #328).
ssh quantvps "docker exec vertex-postgres psql -U postgres -d vertex_research_development -c \"\\copy (select symbol, \
  (extract(epoch from minute)*1000)::bigint as minute_ms, delta, buy_volume, sell_volume, volume, covered_seconds, \
  trades, close from flow_minutes where symbol in ('SPY','ES','NQ') order by symbol, minute) to stdout csv header\"" \
  > ~/.local/share/vertex-research-data/order-flow-amt/flow-minutes-<date>.csv

# 2. Dry run: data, sessions and the data hash.
~/.cache/vertex-academy-nautilus-venv/bin/python research/backtests/order-flow-amt/run.py --dry-run \
  --market-data ~/Documents/reports/vertex-qc-ports/data

# 3. Parent study (needs nautilus-trader 1.227.0; the rig venv above has it).
~/.cache/vertex-academy-nautilus-venv/bin/python research/backtests/order-flow-amt/run.py \
  --market-data ~/Documents/reports/vertex-qc-ports/data --out ~/Documents/reports/web/vertex-orderflow-amt/run \
  --flow-minutes ~/.local/share/vertex-research-data/order-flow-amt/flow-minutes-<date>.csv

# 4. Delta-filter readiness check (zero peeking; exits 3 below 60 qualifying streamed ES+NQ sessions from 2026-11-20).
python3 research/backtests/order-flow-amt/run_delta_filter.py --check \
  --flow-minutes ~/.local/share/vertex-research-data/order-flow-amt/flow-minutes-<date>.csv

# 5. Delta-filter run (once >= 60 qualifying streamed sessions exist; refresh SPY/QQQ 5-minute bars and dividends/{SPY,QQQ}.csv first).
python3 research/backtests/order-flow-amt/run_delta_filter.py \
  --flow-minutes ~/.local/share/vertex-research-data/order-flow-amt/flow-minutes-<date>.csv \
  --out ~/Documents/reports/web/vertex-orderflow-amt/delta-filter-run
```

The parent runner refuses to run when `order-flow-amt-auction.md` above "## Results" differs from `rules.SPEC_SHA256`,
when the study files have uncommitted changes (`--allow-dirty` skips this check; such results never feed the library
row), when the IBKR bars do not end on 2026-11-06 or when an ex-dividend file is missing. The delta-filter runner
likewise verifies both `delta_filter.SPEC_SHA256` and `rules.SPEC_SHA256`, refuses lowered floor flags (`--min-sessions`
below 60 or `--min-covered` below 370), exits `3` below 60 qualifying streamed sessions without computing trades or
P&L, and aborts when any qualifying session lacks full 78-bar SPY/QQQ bars, its non-early-close prior day, or the
15-session ATR14 warm-up. Output: `results.json` and `summary.md`.
