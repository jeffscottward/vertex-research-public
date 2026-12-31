# Option-chain snapshots: calibration data for the option model

Research only. The option model of the qc-ports runner (`services/research/strategies/qc_ports/options.py`)
assumes two things that the public price data cannot show: the bid/ask half-spread per leg
(`HALF_SPREAD_PCT`) and the volatility skew (`SKEW`). The first stored day (2026-11-11) does not agree
with the assumptions: SPY and QQQ quote a half-spread of about 0.4% of the mid (model 1% and 1.5%), DIA
and USO are wider than the model (3.7% and 4.5%, model 3% and 4%), and the SPY call wing is flatter than
the model (slope -0.18, model -0.30) while the put wing is close to it (-0.29). One day is not a history,
so this directory collects the chain every trading day and turns the days into proposed constants (card
`vertex-option-model-calibration`).

It creates no order and reads no account. The data is free public Yahoo data, 15 minutes delayed.

## Files

| File | What it is |
| --- | --- |
| `snapshot.py` | One snapshot run: up to three standard monthly expiries per symbol (next two monthlies >= 21 DTE covering 30-75 DTE calibration, plus nearest LEAPS >= 365 DTE) for Core 7 by default, or `--symbols` presets (`forms-etfs`, `leaders`, `forms-all`) or a comma-separated ticker list. Supports `--symbol-delay` inter-symbol pacing, collision-safe `<HHMMSS>Z` run folders, IBKR quotes and Quant Data values from `optionsChain.chain` first with Yahoo for the gaps (`--ibkr-expiries` limits it to the nearest expiries, `--yahoo-only` skips it), whole chains from Vertex when Yahoo refuses, Postgres ingest (`optionsChain.ingestSnapshot`), local Yahoo CSVs + `summary.json` for `calibrate.py`, and `--backfill`. |
| `calibrate.py` | Reads all stored days. Reports the median half-spread and the median call and put wing slope per symbol (Core 7 by default, or `--symbols` presets `forms-etfs`, `leaders`, `forms-all`, `observed`, or a comma-separated ticker list) next to the model constants, says if the proposal is ready (20 trading days), and supports `--check-ready` (exit 0 when ready, 3 when not ready — distinct from argparse exit 2) for gate timers. Symbols with measured half-spreads but missing one or both wing slopes stay at `days: 0` in `symbols`/`proposed` (keeping `--check-ready` strict) and also emit per-metric medians under `partial` for downstream studies. |
| `liquidity.py` | Applies the liquidity gate v2 to the stored Core 7 chains, at the monthly expiry that the option twin trades. It prints the entries for `services/research/strategies/option_liquidity.py`. Design: `docs/vertex-rebuild/designs/option-twin-liquidity/design.md`. |
| `infra/option-chain/` (repository root) | Rig systemd user timers and wrapper: `vertex-option-chain.{service,timer}` (Core 7 at 10:20, 12:30 and 15:30 ET), plus isolated extended-universe timers `vertex-option-chain-forms-etfs.{service,timer}` (24 ETFs at 12:00 and 15:00 ET) and `vertex-option-chain-leaders.{service,timer}` (98 S&P 100 stocks at 11:15 and 14:00 ET, `--ibkr-expiries 1`, so the run does not hold the IBKR quote service for an hour). |
| `services/research/tests/test_option_chain.py` | Tests of both scripts with fake chains (no network). |

## What one run measures

For each ETF and expiry, from the quotes with a bid above zero and an ask above the bid:

- **Half-spread** in percent of the mid for four reference legs: the at-the-money call, the call one
  standard deviation out of the money, the put at about 25 delta and the put half a standard deviation
  further out.
- **Implied volatility** of each quote, computed from its mid: Black-76 on the forward that put-call
  parity gives near the money (median over the five nearest strikes with both quotes, within a strike-step-aware
  window of 6%–12% of spot: 6% floor for dense ETF grids, scaling to 1.6 listed strike steps capped at 12% for
  coarse equity grids such as $1 strikes on a $12 stock or $10 strikes on a $205 stock),
  with a fixed 4% rate for the discount factor. The implied-volatility column of Yahoo is not used. Its calls and puts disagree at the
  same strike (SPY at the money on day 1: 15.5% and 13.1%), and that shifts the wing slopes (SPY on day 1:
  the call slope by +0.05, the put slope by +0.06).
- **Skew slope** of each wing: the least-squares slope of IV / ATM IV against the standardized moneyness
  `x = ln(K/S) / (ATM IV * sqrt(T))`, through the point (0, 1), for calls with x from 0 to 1.5 and for puts
  with x from -1.5 to 0. This is the quantity `smile_iv` uses.

An expiry is not measured when fewer than three strikes near the money have a call and a put quote, or
when the nearest quoted strike is farther from spot than the strike-step-aware ATM tolerance (2% floor for
dense ETF grids, scaling to 0.6 listed strike steps capped at 5% for coarse equity grids).

A run measures only while the option market trades: a weekday between 09:45 and 16:00 New York time, and
SPY with an option trade in the last 45 minutes (this covers holidays and half days). Otherwise the bid
and ask are stale; the run then writes nothing and exits 0.

Failures exit 1, so the systemd unit shows them:

- Yahoo sends no data for SPY (three attempts) and Vertex shows no live IBKR quote of SPY: nothing is written.
- Yahoo refuses a symbol but Vertex has its chains: they are stored in Postgres, the symbol is `not measured`
  in `errors`, and the run exits 1. After three refused symbols in a row the run stops asking Yahoo.
- Strict mode (`--min-measured-ratio 1.0`, the default used by Core 7): any fetch or ingest failure or any
  expiry without usable quotes writes the rest with `"complete": false` and exits 1.
- Extended-universe mode (`--min-measured-ratio <ratio>`, e.g. `0.90` for `leaders`, `0.75` for
  `forms-etfs`): thin-quote expiries (including one-sided Yahoo chains with contracts on only calls
  or only puts, while keeping two-sided empty chains and the SPY probe strict) stay in `errors` with
  `"complete": false`, still store CSVs and Postgres quotes for all captured expiries, and exit 0
  only when zero hard errors occurred (no fetch, spot, empty-chain, or Postgres ingest errors;
  a chain that stores no `DTE_RANGE` monthly stays a soft `no DTE-range monthly chain stored` error,
  so it lowers the measured ratio instead of failing the run) and at least `<ratio>` of target
  symbols measured at least one calibration expiry
  (`DTE_RANGE`, 21–29 DTE OpEx-gap fallback, or stored `NEAR_DTE_RANGE` 21–150 DTE quote fallback).

## Store (Postgres + local CSV mirror)

- **Postgres (`option_chain_snapshots` + `option_chain_snapshot_quotes`, migration `0093`):** the
  platform store. When `VERTEX_ORIGIN` (or `VERTEX_API_URL`) and `VERTEX_AGENT_API_KEY` are set,
  `snapshot.py` takes IBKR quotes, Quant Data IV and Quant Data or Nasdaq open interest from
  `optionsChain.chain`, lets Yahoo fill the gaps, tags who gave bid and ask (`quoteSource`,
  migration `0129`) and posts every
  captured `(snapshotAt, underlying, expiry)` batch to `optionsChain.ingestSnapshot` (write key).
  Research agents read stored snapshots through `optionsChain.snapshot` (agent read key).
  When Yahoo refuses, the expiries, chains and spot come from Vertex, and live IBKR quotes of SPY prove
  that the market is open. These chains have no CSV and are not measured (the IBKR strikes near the money do not reach the wing legs);
  `summary.json` names the reason in `yahooError`.
- **Local CSV mirror (`~/.local/share/vertex/option-chain/<New York day>/<HHMMSS>Z/`):** kept
  through phase-2 calibration (`calibrate.py`) and go-live candidate generation. `summary.json`
  measures `DTE_RANGE` (30–75 DTE) monthlies in `symbols`—falling back to the single nearest
  21–29 DTE monthly when a quarterly-cycle symbol lists no `DTE_RANGE` monthly during OpEx week,
  and to the closest measurable stored `NEAR_DTE_RANGE` (21–150 DTE) monthly when every primary
  calibration expiry lacks usable quotes (recording the primary quote gap in `errors` and never
  falling back to LEAPS `> 150` DTE, while listing all captured expiries in `storedExpiries`)—so
  `calibrate.py` receives fallback days for thin-expiry symbols and `--remeasure` matches
  `collect()` identically.

`summary.json` keeps the keys that `research/backtests/allocation/sensitivity.py --chain` reads (`fetchedAt`,
`source` and, per expiry, `halfSpreadPct`, `callSlope` and `putSlope`).

## Run

```bash
# One Core 7 snapshot (while the US market is open), with the same pinned packages as the timer:
OPTION_CHAIN_RUNNER_DIR="$PWD" infra/option-chain/vertex-option-chain-run

# Extended universes for the options-forms measured rerun (presets: core7, forms-etfs, leaders, forms-all, or CSV):
OPTION_CHAIN_RUNNER_DIR="$PWD" infra/option-chain/vertex-option-chain-run --symbols forms-etfs --symbol-delay 0.5 --min-measured-ratio 0.75
OPTION_CHAIN_RUNNER_DIR="$PWD" infra/option-chain/vertex-option-chain-run --symbols leaders --ibkr-expiries 1 --symbol-delay 0.5 --min-measured-ratio 0.90

# Backfill historical stored day folders into Postgres (add --dry-run to preview):
OPTION_CHAIN_RUNNER_DIR="$PWD" infra/option-chain/vertex-option-chain-run --backfill

# The calibration report (Core 7 default; or --symbols forms-etfs|leaders|forms-all|observed):
python3 research/backtests/option-chain/calibrate.py --store ~/.local/share/vertex/option-chain
python3 research/backtests/option-chain/calibrate.py --store ~/.local/share/vertex/option-chain \
  --symbols forms-all --out /tmp/option-chain-calibration-all.json

# Gate readiness check (exit 0 when all 129 symbols reach 20 trading days, exit 3 otherwise):
python3 research/backtests/option-chain/calibrate.py --store ~/.local/share/vertex/option-chain \
  --symbols forms-all --min-days 20 --check-ready

# Install extended timers on the rig (leaves Core 7 vertex-option-chain.timer untouched):
cp infra/option-chain/vertex-option-chain-forms-etfs.{service,timer} \
   infra/option-chain/vertex-option-chain-leaders.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now vertex-option-chain-forms-etfs.timer vertex-option-chain-leaders.timer

# Tests:
cd services/research && python -m pytest tests/test_option_chain.py
```

## From the report to the model

Core 7 calibration completed on 2026-12-09 with 20 trading days per ETF (2026-11-11 to 2026-12-09,
zero skipped runs). Phase 2 replaced the assumed Core 7 `HALF_SPREAD_PCT` and `SKEW` constants in
`services/research/strategies/qc_ports/options.py` and its TypeScript port
`packages/api/src/options-engine/pricing.ts` with the 20-day measured medians below:

| ETF | Old half-spread % | Calibrated median % (p25 to p75) | Old skew slope | Calibrated call slope (x > 0) | Calibrated put slope (x <= 0) |
| --- | ---: | ---: | ---: | ---: | ---: |
| SPY | 1.00 | 0.45 (0.40 to 0.51) | -0.30 | -0.236 | -0.293 |
| QQQ | 1.50 | 0.48 (0.37 to 0.55) | -0.25 | -0.178 | -0.235 |
| IWM | 2.00 | 0.81 (0.70 to 0.94) | -0.22 | -0.152 | -0.232 |
| DIA | 3.00 | 5.12 (4.24 to 6.61) | -0.30 | -0.168 | -0.227 |
| GLD | 2.50 | 1.86 (1.67 to 2.06) | +0.05 | -0.001 | -0.103 |
| SLV | 4.00 | 2.08 (1.69 to 2.41) | +0.05 | +0.024 | -0.122 |
| USO | 4.00 | 5.52 (4.54 to 5.92) | -0.10 | +0.070 | -0.044 |

- `HALF_SPREAD_PCT`: uses the 20-day median (`proposed.halfSpread`) rather than p75. The measurements
  are full quoted bid/ask half-spreads without midpoint improvement, the 20-day IQR is narrow
  (p75 is 1.07x to 1.29x median), and median vs p75 changes zero gate outcomes in the allocation study.
- `SKEW`: stores per-ETF `WingSlope(put, call)` entries so `smile_iv` applies the call slope for
  strikes above spot (`x > 0`) and the put slope at or below spot (`x <= 0`).
- Collector status: `vertex-option-chain.timer` stays enabled because it now feeds the platform
  Postgres snapshot store (`option_chain_snapshots`, monthlies + LEAPS + IBKR overlay) alongside the
  extended-universe timers (`forms-etfs` and `leaders`).
