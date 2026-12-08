# Daily Sweep Backtest (IG Reel `Dac4OHfjg1g`)

Historical causal backtest of the three-timeframe **Daily Sweep** strategy across Vertex's Core 7 ETF twins (`SPY, QQQ, DIA, IWM, GLD, SLV, USO`) on IBKR 5-minute RTH `TRADES` bars and measured IBKR `BID_ASK` spreads (2004–2026).

Research only: this study places no orders, writes nothing to PostgreSQL, and grants no trading authority.

## Strategy and Ablation Variants

- **Daily (`D`) bias:** Strict 5-bar fractal pivots (`k_d = 2`) confirmed only on or before the prior session close (`d - 1`). Higher High + Higher Low = bullish (`+1`); Lower High + Lower Low = bearish (`-1`); mixed = neutral (`0`).
- **1-Hour (`H1`) NY-open sweep:** RTH-anchored completed `H1` fractal swing low (for longs) or high (for shorts) confirmed strictly before 09:30 ET within the last 25 completed `H1` bars. Counter-trend sweep inside 09:30–12:00 ET (full-session 09:30–14:30 ET tested in sensitivity).
- **Variant `A_near` (primary):** Post-sweep 3-candle `M5` Fair Value Gap (FVG) + near-edge pullback limit order active strictly on bars after the FVG closes, requiring a 1-tick (`$0.01`) trade-through fill.
- **Variant `A_mid`:** Same as `A_near` with a 50% FVG midpoint pullback limit order.
- **Variant `A_touch`:** Same as `A_near` with optimistic touch-only limit fills (used to measure limit-fill bias).
- **Variant `B_reclaim` (no-FVG ablation):** Enters at the next `M5` bar open after the first `M5` bar closes back across the swept `H1` level.
- **Variant `C_nofilter` (no daily-trend filter):** Takes the first `H1` sweep in either direction + `M5` FVG near-edge pullback regardless of daily structure.
- **Variant `D_delay` (look-ahead leak check):** `B_reclaim` delayed by one additional `M5` bar.
- **Risk and exits:** Stop loss at sweep invalidation plus `$0.01` buffer; take profit at Previous Day's High/Low (`PDH`/`PDL`), with fixed `2R` and `3R` sensitivities; open trades flatten at 15:45 ET (12:45 ET on NYSE early closes). Conservative intrabar ordering always evaluates stop loss before take profit and never credits take profit on the entry bar.

## Data (Local Only, Not Committed)

- IBKR 5-minute bars and `BID_ASK` samples: `~/Documents/reports/vertex-reel-dffkn31-data/ibkr5m/` (default via `services/research/strategies/imom/data.py`).
- Volatility indices (`VIX, VXN, VXD, RVX, GVZ, VXSLV, OVX`) and `IRX` for the house Black-Scholes options model: `~/Documents/reports/vertex-qc-ports/data/`.

## Commands

Run the unit tests (offline, synthetic bars only):

```sh
services/research/.venv/bin/python -m unittest -v research/backtests/daily-sweep/test_backtest.py
```

Run the full Core 7 historical backtest (writes JSON outside the repository):

```sh
services/research/.venv/bin/python research/backtests/daily-sweep/backtest.py \
  --out ~/Documents/reports/web/vertex-backtest-daily-sweep-dac4ohfjg1g/results.json
```

## Summary Verdict (2026-12-07)

**REJECT.** Across 2,485 trades on `A_near` (2004–2026), net expectancy is `-0.80 bps` (`-0.059 R`), profit factor `0.96`, Sharpe `-0.14` (OOS `-0.78 bps`, Sharpe `-0.15`, DSR `0.001`). Both `A_mid` (`-2.00 bps`) and the no-FVG ablation `B_reclaim` (`-0.78 bps` full, `-1.43 bps` OOS) lose money after IBKR costs. Defined-risk options twins fail sharply (`PF 0.41`, Sharpe `-3.10` weekly; `PF 0.84`, Sharpe `-0.36` 0DTE) because option bid-ask and commission drag (`6.0 bps` median weekly, `1.4 bps` 0DTE) exceeds the underlying gross signal (`+1.39 bps`).
