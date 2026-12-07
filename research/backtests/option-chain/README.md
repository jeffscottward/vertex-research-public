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
| `snapshot.py` | One snapshot run: up to three standard monthly expiries per symbol (next two monthlies >= 21 DTE covering 30-75 DTE calibration, plus nearest LEAPS >= 365 DTE) for Core 7 by default, or `--symbols` presets (`forms-etfs`, `leaders`, `forms-all`) or a comma-separated ticker list. Supports `--symbol-delay` inter-symbol pacing, collision-safe `<HHMMSS>Z` run folders, IBKR live quote overlay from `optionsChain.chain` onto Yahoo gaps (skippable via `--yahoo-only`), Postgres ingest (`optionsChain.ingestSnapshot`), local Yahoo CSVs + `summary.json` for `calibrate.py`, and `--backfill`. |
| `calibrate.py` | Reads all stored days. Reports the median half-spread and the median call and put wing slope per symbol (Core 7 by default, or `--symbols` presets `forms-etfs`, `leaders`, `forms-all`, `observed`, or a comma-separated ticker list) next to the model constants, says if the proposal is ready (20 trading days), and supports `--check-ready` (exit 0 when ready, 3 when not ready — distinct from argparse exit 2) for gate timers. |
| `infra/option-chain/` (repository root) | Rig systemd user timers and wrapper: `vertex-option-chain.{service,timer}` (Core 7 at 12:30 and 15:30 ET), plus isolated extended-universe timers `vertex-option-chain-forms-etfs.{service,timer}` (24 ETFs at 12:00 and 15:00 ET) and `vertex-option-chain-leaders.{service,timer}` (98 S&P 100 stocks at 11:15 and 14:00 ET, `--yahoo-only` to protect IBKR pacing). |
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

- Yahoo sends no data for SPY (three attempts): nothing is written.
- Strict mode (`--min-measured-ratio 1.0`, the default used by Core 7): any fetch or ingest failure or any
  expiry without usable quotes writes the rest with `"complete": false` and exits 1.
- Extended-universe mode (`--min-measured-ratio <ratio>`, e.g. `0.90` for `leaders`, `0.75` for
  `forms-etfs`): thin-quote expiries (including one-sided Yahoo chains with contracts on only calls
  or only puts, while keeping two-sided empty chains and the SPY probe strict) stay in `errors` with
  `"complete": false`, still store CSVs and Postgres quotes for all captured expiries, and exit 0
  only when zero hard errors occurred (no fetch, spot, empty-chain, expiry, or Postgres ingest
  errors) and at least `<ratio>` of target symbols measured at least one DTE-range expiry.

## Store (Postgres + local CSV mirror)

- **Postgres (`option_chain_snapshots` + `option_chain_snapshot_quotes`, migration `0093`):** the
  platform store. When `VERTEX_ORIGIN` (or `VERTEX_API_URL`) and `VERTEX_AGENT_API_KEY` are set,
  `snapshot.py` overlays IBKR live quotes from `optionsChain.chain` onto Yahoo gaps and posts every
  captured `(snapshotAt, underlying, expiry)` batch to `optionsChain.ingestSnapshot` (write key).
  Research agents read stored snapshots through `optionsChain.snapshot` (agent read key).
- **Local CSV mirror (`~/.local/share/vertex/option-chain/<New York day>/<HHMMSS>Z/`):** kept
  through phase-2 calibration (`calibrate.py`) and go-live candidate generation. `summary.json`
  measures only `DTE_RANGE` (30–75 DTE) monthlies in `symbols` (while listing all captured expiries
  in `storedExpiries`), so `calibrate.py` and `--remeasure` report the exact same day count and
  calibration constants.

`summary.json` keeps the keys that `research/backtests/allocation/sensitivity.py --chain` reads (`fetchedAt`,
`source` and, per expiry, `halfSpreadPct`, `callSlope` and `putSlope`).

## Run

```bash
# One Core 7 snapshot (while the US market is open), with the same pinned packages as the timer:
OPTION_CHAIN_RUNNER_DIR="$PWD" infra/option-chain/vertex-option-chain-run

# Extended universes for the options-forms measured rerun (presets: core7, forms-etfs, leaders, forms-all, or CSV):
OPTION_CHAIN_RUNNER_DIR="$PWD" infra/option-chain/vertex-option-chain-run --symbols forms-etfs --symbol-delay 0.5 --min-measured-ratio 0.75
OPTION_CHAIN_RUNNER_DIR="$PWD" infra/option-chain/vertex-option-chain-run --symbols leaders --yahoo-only --symbol-delay 0.5 --min-measured-ratio 0.90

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

The proposal is ready when every ETF has 20 trading days (4 weeks; the first day is 2026-11-11). Until then
`options.py` stays unchanged. The replacement is a separate change with its own review because it moves the
results of every options backtest:

- `HALF_SPREAD_PCT`: the proposed half-spread per ETF (median over the days of the mean over the four legs).
  The report also gives the 75th percentile; quoted spreads widen in stress.
- `SKEW`: the model has one slope per ETF for both wings. The chains show two (SPY on day 1: calls -0.18,
  puts -0.29), so the replacement needs a call slope and a put slope per ETF in `smile_iv`.
