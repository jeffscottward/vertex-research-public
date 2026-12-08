# Gann Bar-Extremes Reversal Backtest — Core 7 Canonical Markets (IG Reel De9W58xtMNw)

- **Run Date:** 2026-12-08 (daily series frozen through last completed UTC day)
- **Card:** `vertex-backtest-gann-bar-extremes-de9w58xtmnw`
- **Source Idea:** Instagram reel `De9W58xtMNw` (`@tailwindtrades`: "lowest tick of the highest bar" short reversal + symmetric "highest tick of the lowest bar" long reversal), requested by owner (owner Discord message (private)).
- **Universe:** Vertex Research Canonical Core 7 Futures (`ES=F, NQ=F, YM=F, RTY=F, GC=F, SI=F, CL=F`) and Core 7 ETF Twins (`SPY, QQQ, DIA, IWM, GLD, SLV, USO`) defined in `packages/shared/src/universes/index.ts`.
- **Scope:** Research only — historical OHLCV data only; never arms trading, never places orders, never changes risk settings.

## Executive Verdict: REJECT

**Reject for live or paper deployment and options-twin expression on Vertex Core 7.** Every promotion gate fails on real 26-year historical data:

- **Headline Short Setup Fails on 7/7 Markets:** Core 7 daily futures Short (`fixed_3r`) averages **-0.25 Sharpe** (ETF twins **-0.32 Sharpe**, negative on all 7 futures and all 7 ETFs); 60m intraday Short averages **-0.93 Sharpe**.
- **Combined Strategy Has No Edge:** Core 7 daily futures Combined (`fixed_3r`) averages **+0.01 Sharpe** (ETF twins **-0.10 Sharpe**; 60m intraday **-0.84 Sharpe**).
- **Long-Only Residual Is Weak Secular Beta, Not Timing Alpha:** Daily futures Long (`fixed_3r`) averages **+0.32 Sharpe** (vs passive ETF Buy-and-Hold **+0.40 Sharpe**), drops to **+0.16 Sharpe** on ETF twins, and turns **negative (-0.07 Sharpe)** on 60m intraday bars where multi-decade upward drift disappears.
- **Multiple-Testing Failure:** Computed strictly within same-frequency families, the highest Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio (DSR) is **51.1%** across 84 daily trials (and **18.4%** across 21 60m intraday trials; Vertex promotion gate: **>= 95%**).
- **Defined-Risk Options-Twin Fails Completely:** On Core 7 ETFs under standing owner rules (`<= 2% NLV` max loss, 3-trading-day loser exit, options-only), Long-only 50Δ/25Δ debit spreads average **-0.44 Sharpe** (16.1% average round-trip friction on entry debit), Long-only 60Δ ITM options average **-0.18 Sharpe**, and Combined debit spreads average **-0.75 Sharpe**.

## Method Decision Record (Master Rules & Kwaant Validation Ladder)

Because this cloud worker runs outside the local `omarchy-rig` host where the `127.0.0.1:8787` kb-chat server lives, all method decisions below were grounded in the repository's synchronized `_master-rules` pack (`research/master-rules/rule-pack.json`, 756 rules + 12 debates), Vertex's Kwaant validation guides (`docs/guides/kwaant/`), and standing owner rules (`AGENTS.md`):

| Method Question | Decision | Authority / Source |
| --- | --- | --- |
| Objective swing extreme & trend filter | Trailing `N=10` bar rolling `H_max` / `L_min` strictly prior to bar `t` (`[t-N, t-1]`), `SMA(20)` trend filter on the extreme bar, first-break strict close beyond extreme's opposite tick (`close[t] < low[h_idx]` for short, `close[t] > high[l_idx]` for long). Plateau tested on `N in {5, 10, 20}` and `SMA in {0, 20, 50}`. | Kwaant Guide 01 (exact rules before testing) + Guide 02 (parameter stability plateaus) + Master Rule `C013` (wait for close confirmation) |
| Causal execution & intra-bar ambiguity | Next-bar open fill (`open[t+1]`); stop above `high[h_idx]` / below `low[l_idx]` + 5 bps buffer; open gaps fill at gap open; same-bar stop+TP touch conservatively resolves to **STOP first**. | Kwaant Guide 04 (next-bar-open discipline, conservative tie-break) + Master Rule `C007` |
| Take-profit & time-stop variants | Compare both reel targets: `fixed_3r` (`RR 1:3` graphic) and causal `prior_swing` (`min/max` of 20 bars strictly before extreme bar), with `max_hold_bars=20` base + sensitivity `{10, 20, 40, None}`. | Reel `De9W58xtMNw` spec + Master Rule `C448` |
| Timeframes | Full Yahoo Finance historical daily (`1d`, 2000–2026) for all 7 futures + 7 ETF twins AND 60-minute intraday (`60m`, 730d) for all 7 futures to separate signal alpha from long-term drift. | Master Rule `C342` (daily + hourly swing charts) |
| Friction & robustness battery | Futures `2.0 bps/side` (4 bps RT), ETFs `4.0 bps/side` (8 bps RT); stress at `0x, 1x, 1.5x, 2x, 3x` + 1-bar entry delay; 60/40 chronological IS/OOS + anchored 4-fold walk-forward with causal warmup + same-frequency DSR (`>= 0.95`) + BH-FDR (`q <= 0.05`) + Top-5 PnL share. | Master Rules `C071`, `C1011`, `C1327` + Kwaant Guides 02 & 04 + `packages/api/src/quant-lab/quant-multiple-testing.ts` |
| Defined-risk options-twin translation | Core 7 ETFs (`SPY, QQQ, DIA, IWM, GLD, SLV, USO`) with MODELED Black-Scholes + causal prior-bar vol index (`^VIX/^VXN/^GVZ/^OVX` or 20d RV x 1.15) + `^IRX` + put skew + `$0.03–$0.06/sh` leg half-spread + `$0.65`/contract IBKR fee. Structures: 50Δ/25Δ debit spread & 60Δ long option (25 trading days DTE). Hard `<= 2% NLV` max-loss gate + standing 3-trading-day loser exit rule + daily MTM equity tracking. | Standing owner rules (`AGENTS.md`: options-only, defined risk, 2% max-loss, 3-DTE loser exit) + Master Rules `X03`, `C093`, `C176`, `C619` |

## Historical Data Coverage (Yahoo Finance OHLCV)

| Symbol | TF | First Bar | Last Bar | Valid Bars | Dropped |
| --- | --- | --- | --- | ---: | ---: |
| `ES=F` | `1d` | 2000-09-18 | 2026-12-08 | 6,621 | 43 |
| `SPY` | `1d` | 1993-01-29 | 2026-12-07 | 8,522 | 0 |
| `ES=F` | `60m` | 2024-07-17 04:00 | 2026-12-08 03:19 | 13,753 | 3654 |
| `NQ=F` | `1d` | 2000-09-18 | 2026-12-08 | 6,621 | 43 |
| `QQQ` | `1d` | 1999-03-10 | 2026-12-07 | 6,980 | 0 |
| `NQ=F` | `60m` | 2024-07-17 04:00 | 2026-12-08 03:19 | 13,751 | 3656 |
| `YM=F` | `1d` | 2002-04-05 | 2026-12-08 | 6,212 | 48 |
| `DIA` | `1d` | 1998-01-20 | 2026-12-07 | 7,266 | 0 |
| `YM=F` | `60m` | 2024-07-17 04:00 | 2026-12-08 03:19 | 13,745 | 3662 |
| `RTY=F` | `1d` | 2017-07-10 | 2026-12-08 | 2,371 | 2 |
| `IWM` | `1d` | 2000-05-26 | 2026-12-07 | 6,672 | 0 |
| `RTY=F` | `60m` | 2024-07-17 04:00 | 2026-12-08 03:19 | 13,772 | 3635 |
| `GC=F` | `1d` | 2000-08-30 | 2026-12-08 | 6,593 | 84 |
| `GLD` | `1d` | 2004-11-18 | 2026-12-07 | 5,547 | 0 |
| `GC=F` | `60m` | 2024-07-17 04:00 | 2026-12-08 03:19 | 13,782 | 3625 |
| `SI=F` | `1d` | 2000-08-30 | 2026-12-08 | 6,595 | 82 |
| `SLV` | `1d` | 2006-04-28 | 2026-12-07 | 5,185 | 0 |
| `SI=F` | `60m` | 2024-07-17 04:00 | 2026-12-08 03:19 | 13,778 | 3629 |
| `CL=F` | `1d` | 2000-08-23 | 2026-12-08 | 6,600 | 82 |
| `USO` | `1d` | 2006-04-10 | 2026-12-07 | 5,198 | 0 |
| `CL=F` | `60m` | 2024-07-17 04:00 | 2026-12-08 03:19 | 13,577 | 3830 |

## Core 7 Futures Daily — Fixed 1:3 RR (`fixed_3r`)

### Direction: `short` (`fixed_3r`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ES=F` | 350 | 26.3% | 0.78 | -0.160 | -26.4 | -2.20% | -0.37 | -0.56 | -52.9% | -0.38 | -0.35 | 0.0% | 0.380 | 0% |
| `NQ=F` | 332 | 26.2% | 0.70 | -0.223 | -54.5 | -2.90% | -0.52 | -0.76 | -62.1% | -0.48 | -0.59 | 0.0% | 0.062 | 0% |
| `YM=F` | 321 | 27.7% | 0.86 | -0.087 | -20.6 | -1.26% | -0.21 | -0.31 | -36.9% | -0.42 | +0.13 | 0.0% | 0.778 | 0% |
| `RTY=F` | 121 | 30.6% | 0.95 | -0.022 | -21.7 | -0.42% | -0.05 | -0.07 | -15.6% | +0.24 | -0.53 | 1.6% | 0.964 | 0% |
| `GC=F` | 328 | 33.5% | 0.86 | -0.154 | -22.2 | -1.25% | -0.19 | -0.27 | -38.3% | -0.00 | -0.51 | 0.0% | 0.660 | 0% |
| `SI=F` | 335 | 34.6% | 0.94 | +0.003 | -9.2 | -0.65% | -0.06 | -0.09 | -30.7% | +0.02 | -0.20 | 0.0% | 0.987 | 0% |
| `CL=F` | 316 | 29.1% | 0.76 | -0.137 | -60.5 | -1.76% | -0.34 | -0.48 | -45.4% | -0.50 | -0.08 | 0.0% | 0.399 | 0% |
| **Mean / Sum** | **2103** | **29.7%** | **0.84** | **-0.111** | **-30.7** | **-1.49%** | **-0.25** | **-0.36** | **-40.2%** | **-0.22** | **-0.31** | **1.6%** | — | — |

### Direction: `long` (`fixed_3r`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ES=F` | 265 | 44.9% | 1.19 | +0.095 | +20.6 | +0.88% | +0.24 | +0.33 | -19.8% | +0.04 | +0.61 | 1.8% | 0.660 | 65% |
| `NQ=F` | 276 | 41.3% | 1.22 | +0.119 | -7.8 | +1.16% | +0.30 | +0.42 | -23.5% | +0.11 | +0.59 | 3.5% | 0.545 | 55% |
| `YM=F` | 252 | 47.2% | 1.28 | +0.137 | +39.5 | +1.33% | +0.36 | +0.49 | -13.5% | +0.03 | +0.90 | 7.2% | 0.399 | 47% |
| `RTY=F` | 96 | 44.8% | 1.06 | +0.043 | +41.3 | +0.35% | +0.10 | +0.15 | -13.0% | +0.14 | +0.06 | 4.6% | 0.895 | 460% |
| `GC=F` | 289 | 46.7% | 1.54 | +0.401 | +70.8 | +3.77% | +0.66 | +1.09 | -14.8% | +0.74 | +0.50 | 51.1% | 0.043 | 27% |
| `SI=F` | 315 | 38.7% | 1.13 | +0.130 | +54.9 | +1.26% | +0.22 | +0.31 | -42.2% | +0.12 | +0.38 | 1.4% | 0.660 | 75% |
| `CL=F` | 286 | 41.3% | 1.21 | +0.143 | +102.2 | +1.45% | +0.34 | +0.50 | -16.7% | +0.43 | +0.20 | 5.4% | 0.399 | 49% |
| **Mean / Sum** | **1779** | **43.6%** | **1.23** | **+0.153** | **+45.9** | **+1.46%** | **+0.32** | **+0.47** | **-20.5%** | **+0.23** | **+0.46** | **51.1%** | — | — |

### Direction: `combined` (`fixed_3r`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ES=F` | 407 | 34.2% | 0.92 | -0.037 | -6.8 | -0.68% | -0.09 | -0.14 | -31.1% | -0.21 | +0.07 | 0.0% | 0.893 | 0% |
| `NQ=F` | 411 | 32.6% | 0.84 | -0.081 | -53.8 | -1.42% | -0.23 | -0.34 | -46.0% | -0.39 | -0.01 | 0.0% | 0.672 | 0% |
| `YM=F` | 383 | 34.5% | 0.93 | -0.036 | -6.4 | -0.65% | -0.09 | -0.13 | -40.3% | -0.55 | +0.72 | 0.0% | 0.893 | 0% |
| `RTY=F` | 136 | 41.2% | 1.15 | +0.101 | +38.1 | +1.33% | +0.26 | +0.39 | -15.7% | +0.88 | -0.68 | 11.6% | 0.789 | 143% |
| `GC=F` | 393 | 39.4% | 1.12 | +0.158 | +17.1 | +1.40% | +0.25 | +0.37 | -25.8% | +0.50 | -0.22 | 1.9% | 0.399 | 62% |
| `SI=F` | 436 | 36.9% | 1.02 | +0.042 | +18.2 | +0.27% | +0.07 | +0.11 | -41.8% | -0.12 | +0.40 | 0.2% | 0.893 | 429% |
| `CL=F` | 381 | 34.6% | 0.94 | -0.029 | +1.7 | -0.56% | -0.08 | -0.11 | -22.3% | -0.15 | +0.04 | 0.0% | 0.895 | 0% |
| **Mean / Sum** | **2547** | **36.2%** | **0.99** | **+0.017** | **+1.2** | **-0.04%** | **+0.01** | **+0.02** | **-31.9%** | **-0.00** | **+0.05** | **11.6%** | — | — |

## Core 7 Futures Daily — Prior Swing TP (`prior_swing`)

### Direction: `short` (`prior_swing`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ES=F` | 346 | 28.3% | 0.71 | -0.220 | -33.3 | -2.94% | -0.48 | -0.72 | -61.6% | -0.41 | -0.58 | 0.0% | 0.062 | 0% |
| `NQ=F` | 337 | 27.9% | 0.65 | -0.246 | -55.6 | -3.24% | -0.58 | -0.85 | -64.4% | -0.63 | -0.53 | 0.0% | 0.043 | 0% |
| `YM=F` | 314 | 29.6% | 0.91 | -0.036 | -21.3 | -0.85% | -0.11 | -0.17 | -33.0% | -0.21 | +0.03 | 0.0% | 0.895 | 0% |
| `RTY=F` | 118 | 33.9% | 0.85 | -0.093 | -28.2 | -1.26% | -0.20 | -0.30 | -16.5% | -0.06 | -0.48 | 0.4% | 0.798 | 0% |
| `GC=F` | 325 | 33.5% | 0.73 | -0.183 | -26.3 | -2.28% | -0.30 | -0.43 | -49.7% | -0.23 | -0.45 | 0.0% | 0.787 | 0% |
| `SI=F` | 334 | 32.0% | 0.91 | +0.178 | -10.7 | -1.00% | -0.06 | -0.10 | -37.8% | +0.00 | -0.20 | 0.0% | 0.838 | 0% |
| `CL=F` | 319 | 32.3% | 0.75 | -0.134 | -83.4 | -1.74% | -0.34 | -0.49 | -44.3% | -0.60 | +0.04 | 0.0% | 0.399 | 0% |
| **Mean / Sum** | **2093** | **31.1%** | **0.79** | **-0.105** | **-37.0** | **-1.90%** | **-0.30** | **-0.44** | **-43.9%** | **-0.30** | **-0.31** | **0.4%** | — | — |

### Direction: `long` (`prior_swing`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ES=F` | 262 | 48.5% | 1.04 | +0.025 | -1.5 | +0.18% | +0.07 | +0.10 | -17.8% | -0.07 | +0.31 | 0.1% | 0.895 | 319% |
| `NQ=F` | 272 | 45.2% | 1.00 | +0.010 | -44.6 | +0.02% | +0.03 | +0.04 | -26.2% | -0.11 | +0.24 | 0.1% | 0.980 | 2428% |
| `YM=F` | 248 | 51.2% | 1.13 | +0.064 | +24.4 | +0.58% | +0.18 | +0.25 | -12.4% | -0.05 | +0.59 | 1.0% | 0.787 | 101% |
| `RTY=F` | 95 | 46.3% | 0.92 | -0.035 | +18.7 | -0.42% | -0.09 | -0.12 | -13.1% | +0.11 | -0.34 | 1.1% | 0.899 | 0% |
| `GC=F` | 276 | 44.6% | 1.31 | +0.292 | +32.1 | +2.26% | +0.37 | +0.57 | -19.8% | +0.48 | +0.12 | 6.7% | 0.399 | 88% |
| `SI=F` | 302 | 40.1% | 1.33 | +0.548 | +48.5 | +3.43% | +0.44 | +0.70 | -41.2% | +0.51 | +0.32 | 13.5% | 0.399 | 103% |
| `CL=F` | 284 | 44.4% | 1.11 | +0.071 | +62.1 | +0.68% | +0.18 | +0.26 | -18.6% | +0.30 | -0.02 | 0.7% | 0.787 | 122% |
| **Mean / Sum** | **1739** | **45.7%** | **1.12** | **+0.139** | **+20.0** | **+0.96%** | **+0.17** | **+0.25** | **-21.3%** | **+0.17** | **+0.17** | **13.5%** | — | — |

### Direction: `combined` (`prior_swing`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ES=F` | 444 | 35.8% | 0.84 | -0.100 | -18.1 | -1.78% | -0.27 | -0.40 | -41.6% | -0.17 | -0.42 | 0.0% | 0.451 | 0% |
| `NQ=F` | 423 | 34.3% | 0.81 | -0.107 | -56.6 | -1.88% | -0.30 | -0.44 | -40.9% | -0.31 | -0.29 | 0.0% | 0.451 | 0% |
| `YM=F` | 409 | 37.4% | 1.05 | +0.054 | +0.4 | +0.50% | +0.11 | +0.16 | -30.2% | +0.06 | +0.20 | 0.3% | 0.847 | 269% |
| `RTY=F` | 144 | 41.7% | 1.00 | +0.007 | +1.5 | -0.02% | +0.02 | +0.04 | -12.4% | +0.35 | -0.50 | 2.7% | 0.987 | 0% |
| `GC=F` | 406 | 38.2% | 1.01 | -0.020 | +2.6 | +0.11% | +0.05 | +0.08 | -23.2% | +0.15 | -0.17 | 0.1% | 0.947 | 1487% |
| `SI=F` | 432 | 35.9% | 1.00 | +0.050 | +6.1 | +0.00% | +0.05 | +0.07 | -43.1% | +0.12 | -0.11 | 0.1% | 0.895 | 277597% |
| `CL=F` | 414 | 37.2% | 0.98 | +0.002 | -7.7 | -0.13% | +0.00 | +0.01 | -26.4% | -0.26 | +0.39 | 0.0% | 0.987 | 0% |
| **Mean / Sum** | **2672** | **37.2%** | **0.95** | **-0.016** | **-10.3** | **-0.46%** | **-0.05** | **-0.07** | **-31.1%** | **-0.01** | **-0.13** | **2.7%** | — | — |

## Core 7 ETF Twins Daily — Fixed 1:3 RR (`fixed_3r`)

### Direction: `short` (`fixed_3r`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `SPY` | 494 | 26.7% | 0.70 | -0.220 | -39.8 | -3.13% | -0.54 | -0.78 | -67.7% | -0.48 | -0.63 | 0.0% | 0.043 | 0% |
| `QQQ` | 387 | 28.4% | 0.76 | -0.163 | -33.0 | -2.55% | -0.44 | -0.63 | -59.4% | -0.29 | -0.65 | 0.0% | 0.311 | 0% |
| `DIA` | 418 | 28.9% | 0.79 | -0.154 | -26.3 | -2.22% | -0.38 | -0.55 | -50.3% | -0.35 | -0.43 | 0.0% | 0.383 | 0% |
| `IWM` | 365 | 31.2% | 0.86 | -0.070 | -25.8 | -1.19% | -0.18 | -0.26 | -44.0% | -0.47 | +0.22 | 0.0% | 0.789 | 0% |
| `GLD` | 310 | 30.6% | 0.82 | -0.157 | -14.8 | -1.77% | -0.30 | -0.44 | -40.8% | -0.05 | -0.63 | 0.0% | 0.399 | 0% |
| `SLV` | 265 | 32.8% | 0.88 | -0.077 | -6.3 | -1.03% | -0.15 | -0.22 | -23.7% | -0.10 | -0.23 | 0.0% | 0.798 | 0% |
| `USO` | 267 | 30.0% | 0.83 | -0.120 | -18.7 | -1.52% | -0.25 | -0.36 | -29.1% | -0.15 | -0.39 | 0.0% | 0.656 | 0% |
| **Mean / Sum** | **2506** | **29.8%** | **0.81** | **-0.137** | **-23.5** | **-1.92%** | **-0.32** | **-0.46** | **-45.0%** | **-0.27** | **-0.39** | **0.0%** | — | — |

### Direction: `long` (`fixed_3r`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `SPY` | 365 | 42.5% | 1.03 | +0.018 | +13.4 | +0.17% | +0.06 | +0.08 | -29.6% | +0.06 | +0.07 | 0.0% | 0.913 | 287% |
| `QQQ` | 310 | 38.7% | 0.97 | -0.005 | -25.9 | -0.17% | -0.02 | -0.02 | -30.8% | -0.20 | +0.25 | 0.0% | 0.987 | 0% |
| `DIA` | 316 | 43.7% | 1.14 | +0.083 | +23.0 | +0.77% | +0.20 | +0.28 | -15.2% | +0.07 | +0.43 | 0.8% | 0.719 | 68% |
| `IWM` | 299 | 40.5% | 1.08 | +0.062 | +11.4 | +0.56% | +0.14 | +0.20 | -12.1% | +0.19 | +0.07 | 0.4% | 0.798 | 116% |
| `GLD` | 259 | 40.2% | 1.11 | +0.065 | +45.3 | +0.89% | +0.20 | +0.28 | -14.6% | +0.37 | -0.03 | 1.7% | 0.847 | 92% |
| `SLV` | 238 | 38.2% | 1.10 | +0.086 | +48.6 | +0.89% | +0.19 | +0.27 | -22.6% | +0.42 | -0.13 | 1.8% | 0.798 | 101% |
| `USO` | 241 | 38.2% | 1.22 | +0.129 | +73.3 | +1.58% | +0.33 | +0.47 | -10.8% | +0.33 | +0.31 | 7.1% | 0.656 | 52% |
| **Mean / Sum** | **2028** | **40.3%** | **1.10** | **+0.063** | **+27.0** | **+0.67%** | **+0.16** | **+0.22** | **-19.4%** | **+0.18** | **+0.14** | **7.1%** | — | — |

### Direction: `combined` (`fixed_3r`)

| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `SPY` | 580 | 31.2% | 0.74 | -0.174 | -28.7 | -2.95% | -0.50 | -0.70 | -64.8% | -0.51 | -0.48 | 0.0% | 0.062 | 0% |
| `QQQ` | 458 | 32.3% | 0.81 | -0.117 | -54.5 | -2.06% | -0.34 | -0.48 | -48.0% | -0.25 | -0.46 | 0.0% | 0.399 | 0% |
| `DIA` | 479 | 33.0% | 0.80 | -0.120 | -22.8 | -2.19% | -0.37 | -0.52 | -50.4% | -0.46 | -0.18 | 0.0% | 0.399 | 0% |
| `IWM` | 431 | 37.1% | 1.08 | +0.058 | +2.1 | +0.72% | +0.15 | +0.22 | -32.0% | -0.10 | +0.51 | 0.5% | 0.798 | 101% |
| `GLD` | 368 | 38.3% | 1.05 | +0.023 | +24.4 | +0.55% | +0.12 | +0.18 | -19.9% | +0.34 | -0.21 | 0.6% | 0.906 | 169% |
| `SLV` | 327 | 38.5% | 1.10 | +0.079 | +43.0 | +1.15% | +0.21 | +0.31 | -21.7% | +0.53 | -0.22 | 2.2% | 0.787 | 92% |
| `USO` | 324 | 34.9% | 0.99 | -0.007 | +1.0 | -0.13% | +0.01 | +0.01 | -20.7% | +0.10 | -0.17 | 0.2% | 0.987 | 0% |
| **Mean / Sum** | **2967** | **35.1%** | **0.94** | **-0.037** | **-5.1** | **-0.70%** | **-0.10** | **-0.14** | **-36.8%** | **-0.05** | **-0.17** | **2.2%** | — | — |

## Core 7 Futures 60-Minute Intraday (730 Days, `fixed_3r`)

| Ticker | Short Trades | Short Exp (R) | Short Sharpe | Long Trades | Long Exp (R) | Long Sharpe | Comb Trades | Comb Exp (R) | Comb Sharpe |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ES=F` | 540 | -0.101 | -1.23 | 495 | -0.014 | +0.12 | 688 | -0.069 | -0.72 |
| `NQ=F` | 544 | -0.163 | -1.33 | 513 | -0.015 | -0.10 | 697 | -0.102 | -1.05 |
| `YM=F` | 514 | -0.204 | -2.00 | 506 | -0.045 | -0.26 | 697 | -0.123 | -1.31 |
| `RTY=F` | 506 | +0.010 | +0.03 | 490 | +0.005 | +0.08 | 675 | +0.047 | +0.45 |
| `GC=F` | 505 | -0.038 | -0.45 | 482 | -0.073 | -0.95 | 689 | -0.135 | -1.75 |
| `SI=F` | 544 | -0.082 | -0.83 | 506 | +0.068 | +0.80 | 699 | -0.041 | -0.44 |
| `CL=F` | 543 | -0.062 | -0.67 | 530 | -0.021 | -0.15 | 712 | -0.086 | -1.05 |
| **Mean / Sum** | **3696** | **-0.091** | **-0.93** | **3522** | **-0.014** | **-0.07** | **4857** | **-0.073** | **-0.84** |

## Anchored 4-Fold Walk-Forward Out-of-Sample (27-Point Parameter Grid, Causal Warmup)

| Ticker | Combined OOS Trades | Combined WF Sharpe | Combined WF CAGR% | Combined WF MaxDD% | Long OOS Trades | Long WF Sharpe | Long WF CAGR% | Long WF MaxDD% | Trials |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ES=F` | 267 | -0.12 | -0.84% | -33.3% | 150 | +0.30 | +1.09% | -13.5% | 108 |
| `NQ=F` | 328 | +0.25 | +1.28% | -21.7% | 147 | +0.39 | +1.46% | -14.1% | 108 |
| `YM=F` | 322 | +0.00 | -0.12% | -19.1% | 154 | +0.12 | +0.36% | -14.4% | 108 |
| `RTY=F` | 114 | +0.17 | +0.81% | -13.4% | 61 | +0.06 | +0.16% | -8.8% | 108 |
| `GC=F` | 440 | +0.28 | +1.62% | -24.6% | 178 | +0.50 | +2.30% | -16.5% | 108 |
| `SI=F` | 454 | +0.14 | +0.80% | -31.7% | 286 | +0.16 | +0.83% | -37.2% | 108 |
| `CL=F` | 319 | +0.12 | +0.49% | -17.6% | 220 | +0.17 | +0.63% | -19.8% | 108 |
| **Mean / Sum** | **2244** | **+0.12** | **+0.58%** | **-23.1%** | **1196** | **+0.24** | **+0.98%** | **-17.7%** | **108** |

## Time-Stop & Cost / Delay Stress Sensitivity

### Time-Stop Sensitivity (Core 7 Futures Daily, `fixed_3r`)

| Max Hold | Short Avg Sharpe | Long Avg Sharpe | Combined Avg Sharpe | Long Avg Exp (R) |
| --- | ---: | ---: | ---: | ---: |
| 10 bars | -0.30 | +0.21 | -0.06 | +0.093 |
| 20 bars | -0.25 | +0.32 | +0.01 | +0.153 |
| 40 bars | -0.30 | +0.31 | -0.09 | +0.184 |
| No time-stop | -0.31 | +0.39 | -0.07 | +0.318 |

### Cost Stress (`0x..3x`) and +1-Bar Entry Delay

| Scenario | Futures Long Sharpe | Futures Combined Sharpe | ETF Long Sharpe |
| --- | ---: | ---: | ---: |
| 0x (Gross) | +0.36 | +0.07 | +0.24 |
| 1.0x Base | +0.32 | +0.01 | +0.16 |
| 1.5x Stress | +0.30 | -0.01 | +0.12 |
| 2.0x Stress | +0.28 | -0.04 | +0.08 |
| 3.0x Probe | +0.24 | -0.09 | -0.00 |
| 1x +1b Delay | +0.33 | +0.03 | +0.27 |

## Defined-Risk Options-Twin Translation (Core 7 ETFs — MODELED Black-Scholes)

Enforces standing Vertex owner rules: options-only, defined max loss `<= 2% NLV` ($2,000 on $100k start), no naked short options, losers closed 3 trading days before contractual expiry, winners allowed to run to signal exit or expiry close, with daily mark-to-market equity tracking. Pricing is **MODELED** (Black-Scholes with causal prior-bar vol index / trailing RV + put skew + per-leg half-spread + `$0.65`/contract IBKR commission), not measured OPRA chains. Because the base strategy caps holding at `max_hold_bars = 20` while options enter at `25` trading days DTE, mid-series trades exit before the 3-DTE check (`0` early 3-DTE loser exits under `max_hold_bars = 20`; enforced whenever `max_hold_bars > 22` or removed).

### Long-Only Fixed 3R Signals Translated to Defined-Risk Options vs ETF Spot & Buy-and-Hold

| ETF | B&H Sharpe | ETF Spot Sharpe | 50Δ/25Δ Spread Exec (Skip 2%) | Spread CAGR% | Spread Sharpe | Spread MaxDD% | Spread Fric% | 60Δ Long Opt Exec (Skip 2%) | Long Opt CAGR% | Long Opt Sharpe | Long Opt MaxDD% | 3-DTE Loser Exits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `SPY` | +0.54 | +0.06 | 365 (0) | -0.37% | -0.08 | -33.0% | 8.2% | 322 (43) | -0.74% | -0.19 | -33.3% | 0 |
| `QQQ` | +0.47 | -0.02 | 308 (2) | -1.11% | -0.27 | -47.4% | 11.5% | 261 (49) | -0.68% | -0.15 | -39.7% | 0 |
| `DIA` | +0.44 | +0.20 | 316 (0) | -0.78% | -0.20 | -34.3% | 10.6% | 297 (19) | -1.10% | -0.29 | -31.8% | 0 |
| `IWM` | +0.40 | +0.14 | 299 (0) | -0.88% | -0.15 | -28.1% | 11.7% | 299 (0) | +0.24% | +0.07 | -17.8% | 0 |
| `GLD` | +0.60 | +0.20 | 258 (1) | -2.15% | -0.57 | -40.1% | 15.4% | 257 (2) | -0.32% | -0.05 | -24.8% | 0 |
| `SLV` | +0.33 | +0.19 | 235 (3) | -6.46% | -1.83 | -75.8% | 46.9% | 236 (2) | -2.58% | -0.53 | -48.3% | 0 |
| `USO` | +0.01 | +0.33 | 231 (10) | -0.03% | +0.01 | -20.0% | 8.5% | 194 (47) | -0.52% | -0.11 | -17.3% | 0 |
| **Mean / Sum** | **+0.40** | **+0.16** | **2012 (16)** | **-1.68%** | **-0.44** | **-39.8%** | **16.1%** | **1866 (162)** | **-0.81%** | **-0.18** | **-30.4%** | **0** |

## Pathway to Proof (What Would Be Required to Revisit)

Under Vertex promotion gates, this setup is **REJECTED** as specified. Re-opening it would require a genuinely new hypothesis (not parameter curve-fitting) that clears all five gates:

1. **Positive OOS Timing Alpha Over Passive Beta:** OOS Sharpe `>= 0.50` net of 2x costs on ETF twins AND positive edge on intraday/detrended returns (not merely riding secular equity/gold upward drift).
2. **Multiple-Testing Survival:** Bailey & Lopez de Prado DSR `>= 0.95` and BH-FDR `q <= 0.05` across all tested variants, plus stable performance across anchored walk-forward folds.
3. **Structural Regime Filter:** For example, restricting long reversals to higher-timeframe uptrends with realized-vol contraction or negative-skew flush capitulation, and dropping the structurally negative short leg entirely.
4. **Measured OPRA Options Replay:** Replace modeled Black-Scholes pricing with measured historical OPRA bid/ask quotes to verify positive expectancy after real combo spreads and theta decay under the `<= 2% NLV` max-loss cap and 3-DTE loser exit rule.
5. **Paper-Forward Gate:** 30+ trading days of paper-forward verification before any owner arming discussion.
