# 3:05 PM 0DTE Charm Exposure (CHEX) Historical Backtest

- **Card:** `vertex-backtest-0dte-charm-dg28uofscyw`
- **Date:** 2026-12-12
- **Pre-Registration & EGM Review:** [design.md](../../../docs/vertex-rebuild/designs/vertex-backtest-0dte-charm-dg28uofscyw/design.md)
- **Final Verdict:** **NO-GO** across all three arms (**SPX**, **QQQ**, **XSP**).

## Summary Verdict

Replacing tight-stop futures with defined-risk 0DTE option structures eliminates the intraday path-risk stop-outs seen in Instagram reel `Dg28UOFsCYW` (`@hedgeorsink`), but **does not produce positive net expected value or alpha over naive controls** under Vertex's standing options rules (`15:45 ET` exit, defined risk `<= 2.0%` NLV, realistic spreads and fees):

| Arm | Window (Full Sessions) | OOS Trades (Top-50%) | Containment (CHEX vs Centered) | CHEX IC OOS EV [95% CI] | Centered IC OOS EV | Defended 2-Leg OOS EV | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **SPX (Primary)** | `2025-09-30` to `2026-12-11` (`300d`, 0 skipped) | `85` | `77.6%` vs `77.6%` (`p = 1.000`) | **-$19.17** `[-$75.41, +$29.67]` | `-$20.90` | `-$31.08` | **NO-GO** |
| **QQQ (ETF Arm)** | `2026-05-08` to `2026-12-11` (`150d`, 0 skipped) | `37` | `73.0%` vs `81.1%` (`p = 0.250`) | **-$138.16** `[-$220.07, -$63.05]` | `-$104.89` | `-$32.93` | **NO-GO** |
| **XSP (Mini-Index)** | `2026-07-22` to `2026-12-11` (`100d`, 0 skipped) | `8` | `87.5%` vs `87.5%` (`p = 1.000`) | **-$158.02** `[-$286.76, -$80.82]` | `-$158.02` | `-$103.40` | **NO-GO** |

## Key Empirical Findings

1. **Zero CHEX alpha over a naive same-width centered band:** Across all sessions at `15:45 ET`, the naive centered band beat CHEX on every underlying (**SPX** `71.7%` vs `70.0%`; **QQQ** `76.7%` vs `74.0%`; **XSP** `76.0%` vs `75.0%`). On OOS Top-50% qualifying SPX sessions (`n = 85`), CHEX IC and Centered Control A matched on `77.6%` containment with zero discordant sessions (`McNemar p = 1.000`) and a noise-level paired EV difference of `+$1.74` (`95% CI [-$6.26, +$10.51]`).
2. **Late-day transaction costs wipe out the theoretical mid-price credit:** On SPX OOS, theoretical zero-cost (`0x` mid) Iron Condor EV is `+$103.22/trade`, but realistic Cboe tick half-spreads + `$1.60/contract` fees (`1x`) drop EV by `$122.39/trade` to `-$19.17` (`2x` stress: `-$110.84`). Even 2-leg Defended-Wall credit spreads remain negative on all three underlyings.
3. **Path-risk diagnosis confirmed:** Across 299 SPX sessions (`15:06–16:00 ET`), `243` breached a `15:05 ET` CHEX wall intraday and `113` (`46.5%`) still closed back inside at `16:00 ET` (**QQQ:** `54/116 = 46.6%`; **XSP:** `34/78 = 43.6%`).
4. **16:00 ET cash-settlement sensitivity (SPX European index only):** Eliminating `15:45 ET` exit slippage lifts SPX OOS CHEX IC EV from `-$19.17` to `+$35.23`, but the `95% CI` spans `[-$96.5, +$163.0]`, Centered Control A still beats it (`+$35.38`), and a `-2 pt` settlement pin shift flips it to `-$8.14`.
5. **Regime & exposure checks:** All three exposure bases (`oi`, `volume`, `combined`) are negative OOS at `1x` cost on SPX (`-$37.57`, `-$17.84`, `-$19.17`). Positive 0DTE net GEX sessions (`n = 50`, `+$14.71`, `70.0%` win rate) outperformed negative net GEX (`n = 35`, `-$67.55`, `51.4%` win rate), matching `kb-breadth-gamma-iv` (Barbon & Buraschi 2020), but did not clear statistical or control-alpha gates.

## Pre-Registered Gate Results (SPX Primary Spec)

| Gate | Status | OOS Evidence |
| --- | --- | --- |
| **G1. OOS +EV & 95% CI > 0** | `FAIL` | Mean `-$19.17`, bootstrap 95% CI `[-$75.41, +$29.67]` (IS `-$103.79`) |
| **G2. Alpha Over All 3 Controls** | `FAIL` | Paired diff vs Centered `+$1.74` (`CI low -$6.26`, `McNemar p = 1.000`); vs IV-Band `+$4.38`; vs GEX-Only `+$32.11` |
| **G3. 2x Stress Slippage Survival** | `FAIL` | `2x` OOS mean `-$110.84` (`CI [-$167.4, -$61.8]`) |
| **G4. Exposure Robustness** | `FAIL` | `0/3` exposure bases positive OOS; IS and OOS both negative |
| **G5. Tail Loss <= 2% & DD < 10%** | `PASS` | Worst single loss `<= $2,000` cap; OOS max drawdown `$2,618` (`< $10,000` cap) |
| **G6. Live Telemetry Audit** | `GAPS FOUND` | Mapped onto `ZERO_DTE_GATES` (`Z01`–`Z08`) below |

## Live Vertex Charm Telemetry Audit (`ZERO_DTE_GATES`)

| File & Line | Verified Current Behavior | Gap for Live 0DTE CHEX | Gate |
| --- | --- | --- | --- |
| `packages/api/src/server/options-analytics-engine.ts:378,394` | `gammaModel` picks `daysUntil >= 1`, skipping 0DTE whenever a `>= 1 DTE` expiry exists, and floors `years` at `0.5 / 365` | Cannot price 0DTE front Greeks at `15:05 ET` | `Z01`, `Z07` |
| `packages/api/src/server/greek-heatmap-engine.ts:35,140,168,592` | Floors 0DTE `years` at `0.5 / 365` (`720 min` vs `55 min`); uses `+C - P` sign (both OTM wings negative); computes `charm` from OI only despite fetching `NET_VOLUME`; caps grid at `MAX_HEATMAP_STRIKES = 25` | `>13x` time distortion; no opposing walls under `+C - P`; ignores intraday 0DTE volume | `Z03`, `Z07` |
| `packages/api/src/server/gex-context.ts:130` | Outputs scalar aggregate `netCharm` across expiries using `+C - P` | No per-strike 0DTE opposing walls | `Z03`, `Z05` |
| `packages/api/src/server/options-analytics.ts:57` | `CHAIN_TTL_MS = 300_000` (5-minute cache) | Up to 5-minute stale chain on a 55-minute 0DTE window | `Z03`, `Z08` |
| `apps/web/src/features/options-heatmap/view-model.ts:340-425` | Already implements `"0dte"` expiry scope (`filterGreekHeatmapByScope`) | `recomputeScopedMarks` does not constrain `callWall > spot` and `putWall < spot` | `Z01`, `Z03` |

## Reproducing Offline & Live

Run deterministic unit tests (registered in `services/research/tests/ci-suites.txt`):

```bash
PYTHONPATH=services/research uv run --python 3.12 --with pytest --with pydantic --with tzdata \
  pytest -q services/research/tests/test_chex_0dte_backtest.py
```

Re-run full analysis from local SQLite cache (zero network calls):

```bash
PYTHONPATH=services/research uv run --python 3.12 --with pydantic --with tzdata \
  python research/backtests/chex-0dte/fetch_and_run.py \
  --symbols SPX QQQ XSP --spx-days 300 --qqq-days 150 --xsp-days 100 \
  --offline --out-file /tmp/chex-0dte-full-results.out
```

Generate dark SVG charts and Markdown report:

```bash
python3 research/backtests/chex-0dte/build_report.py \
  --results /tmp/chex-0dte-full-results.out \
  --out-dir /tmp/chex-report-build
report-page /tmp/chex-report-build/report.md vertex-0dte-charm-dg28uofscyw
```
