# QQQ 25–30Δ Monthly Defined-Risk Bull Put Credit Spread

- **Slug:** `qqq-25-30d-monthly-put-spread`
- **Catalog ID:** `strategy-seed-qqq-25-30d-monthly-put-spread`
- **Status:** `idea` (research only; never armed, never live-order enabled)
- **Origin:** Owner request (2026-12-05, owner Discord message (private)) evaluating the thinkorswim founders podcast claim that selling 25–30Δ monthly puts on QQQ is the best return in options over the past 20 years.

## Verdict: IDEA ONLY (Podcast Claim Refuted on Return; Defined-Risk Income Candidate)

- **Podcast claim:** **Disagree.** Over 251 monthly cycles (2006-01-20 to 2026-12-04, MODELED BSM + VXN-anchored put skew), raw unhedged 25–30Δ monthly QQQ cash-secured puts returned **5.2% CAGR** (Sharpe **0.28**, MaxDD **-30.9%**, 85% win rate), trailing both QQQ Buy-and-Hold (**15.1% CAGR**, Sharpe **0.63**, MaxDD **-53.4%**) and owner-compliant QQQ Long LEAPS Calls (70Δ, 6% NLV cap: **6.6% CAGR**, Sharpe **0.85**, DSR **94%**, MaxDD **-11.8%**).
- **Compliant defined-risk structure:** Naked short puts are banned under standing owner rules (options only, defined risk always, hard 2% max-loss gate). The compliant form is a **27.5Δ short / 10Δ long monthly QQQ bull put credit spread**, sized so `(width * 100 - credit) <= 2% NLV`, with the standing owner exit rule (winners run to expiry and close at 15:45 ET on expiry day; losers close 3 trading days before expiry).
- **Modeled performance:** **2.9% CAGR**, **2.3% vol**, **0.19 Sharpe**, **7% DSR** (N=8 variants), **-6.7% MaxDD** (2008 GFC **-5.3%**, 2020 COVID **-1.9%**, 2022 Bear **-1.9%**), **77% win rate**, IS/OOS Sharpe **-0.30 / +0.76**. Adding a regime filter (`QQQ > 200-SMA` and `VXN < 35`) cuts MaxDD to **-2.9%** (2008 **-2.5%**) at **2.7% CAGR**.

## Rules & Constraints

1. **Instrument:** QQQ monthly options (3rd Friday expiration, ~30 DTE at entry).
2. **Structure:** Defined-risk bull put credit spread — sell 25–30Δ put (27.5Δ midpoint), buy 10Δ protective put in the same expiration. No naked short puts.
3. **Sizing:** Hard 2% max-loss gate: `contracts * (width * 100 - credit) <= 0.02 * NLV`.
4. **Exits (Owner Standing Rule):**
   - Profitable spreads may run to expiration and close at **15:45 ET** on expiry day (never exercise).
   - Losing spreads close **3 trading days before expiration**.
5. **Horizon-Driver Alignment:** Short-to-medium horizon (20–30 DTE) volatility risk premium (VRP) harvesting; sensitive to equity trend and implied-vs-realized volatility spread.

## Pathway to Proof (Required Before Promotion)

1. Replay on measured historical OPRA QQQ option chains (real bid/ask mid and skew).
2. Test VRP-gated entry (`IV30 > RV20`) and 45-DTE cycle variants.
3. Pass Deflated Sharpe Ratio >= 0.95 and OOS Sharpe >= 0.50 net of combo slippage.
4. Complete 30+ days of paper-forward validation on QuantVPS before any owner arming decision.
