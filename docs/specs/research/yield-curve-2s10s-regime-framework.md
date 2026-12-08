# 2Y–10Y yield curve four-regime framework (research reference)

Status: research only. No live or paper orders. No broker changes. No engine is armed by this file. Nothing here is deployed to QuantVPS. A regime classification does not authorize a trade.

## Source

- Creator: Instagram `@marileegrace` (Marilee, Trading Foundations Coach).
- Reel: <https://www.instagram.com/reel/DeKc6kYpfBo/>, published 2026-10-06, 1:14.
- Caption summary: compares bear flattener (equity headwind) and bull steepener (equity tailwind when the 2Y drops).
- Transcript and on-screen four-quadrant matrix: extracted via local `faster-whisper` (`small`, CPU `int8`) and key-frame inspection on 2026-12-08. Treat all creator claims as research inputs, not verified rules.
- Owner request: 2026-12-08, owner Discord message (private) ("grab the insights from this and added to Vertex research somewhere").

## Two diagnostic questions

Evaluate the US Treasury 2-year (`DGS2`) and 10-year (`DGS10`) yields with two questions:

1. **Direction (Bull vs. Bear):** Are bond yields falling (bond prices rising = **Bull**) or rising (bond prices falling = **Bear**)?
2. **Slope change (Steepener vs. Flattener):** Is the `DGS10 - DGS2` spread widening (**Steepener**) or narrowing (**Flattener**)?

## Four yield-curve regimes

|Regime|Yield move|Spread (`10Y - 2Y`)|Macro driver (source)|Equity & sector implication (source)|Vertex KB audit|
|---|---|---|---|---|---|
|**Bull steepener**|Yields falling; **2Y falls faster**|Widens|Early Fed easing or recession response; market prices rate cuts.|Most bullish equity setup **only if growth and the labor market stay intact**.|**Partially supported — growth filter required.** `jay-medrow/concepts/rates-yield-curve.md` and `lifegoalinvestments:regime:4` warn that a sharp 2Y drop or post-inversion un-inversion often precedes recession rather than a clean rally.|
|**Bull flattener**|Yields falling; **10Y falls faster**|Narrows|Growth fears and flight to safety; investors buy long-duration bonds ahead of a slowdown.|Defensive / risk-off tone for equities.|Supported. Matches `jay-medrow/concepts/rates-yield-curve.md` (long-bond strength prices higher recession and deflation odds).|
|**Bear steepener**|Yields rising; **10Y rises faster**|Widens|Reflation, inflation, or fiscal/term-premium and Treasury supply concerns.|Pressures long-duration equities most.|Supported. Matches `jay-medrow/concepts/rates-yield-curve.md` (avoid long-duration bonds such as `TLT`, utilities, staples, and real estate; stocks and bonds can fall together).|
|**Bear flattener**|Yields rising; **2Y rises faster**|Narrows|Active Fed tightening; pushed far enough, it inverts the curve (late-cycle warning).|Squeezes equities; small caps and financials feel it first.|Supported. Matches `jay-medrow/concepts/rates-yield-curve.md` (2Y rising faster than 10Y toward inversion is a cycle-peak warning; 2Y up while Russell 2000 lags S&P 500 signals building pressure).|

## Mapping to Vertex Research

Vertex already tracks both legs of this framework using keyless FRED series `DGS2` and `DGS10` in [5etf-core-options-funnel.md](5etf-core-options-funnel.md) (Gate 2 macro regime, rows `M3` and `M4`):

- **Bear steepener / rate shock (`M3`):** `Δ20(DGS10) > +0.25` percentage points sets `rate_shock_up = true` (Reflation / Sticky Inflation state).
- **Bull steepener / recession shift (`M4`):** `Δ20(DGS2) <= -0.25` percentage points, or post-inversion curve un-inversion (`DGS10 - DGS2` crossing above `0` after `>= 10` sessions below `-0.10` pp), sets `recession_shift = true`.
- **Practical distinction for research:** Do not treat every bull steepener as an automatic equity tailwind. Separate a **benign bull steepener** (orderly 2Y drift lower with intact growth, credit spreads, and labor data) from a **recessionary bull steepener** (sharp 2Y drop or post-inversion un-inversion with widening credit spreads or `VIX/VIX3M` stress).

## Vertex risk and scope boundaries

- **Research only:** This document is a macro-regime reference for research and backtesting. It does not change any live or paper engine, risk gate, or allocation rule.
- **Options-only and defined risk:** Any future strategy test that uses this regime filter must express directional views through defined-risk option structures only (no new share positions, no naked short options) and enforce Vertex's hard `<= 2%` NLV max-loss gate per position.
- **No promotional content:** The reel's closing call to action ("Short End simulator") is promotional and is excluded from this spec.
