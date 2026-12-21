# Research Bucket: Gaetano Research (`GAETANO`) Tracking Snapshot

- **Date:** 2026-12-20 (portfolio closing-price snapshot as of **2026-12-18**)
- **Status:** Active standalone tracking bucket (research only; no orders, no shares, no arming, no broker link)
- **Trigger:** Owner request (2026-12-20, owner Discord message (private)) supplying the December 18, 2026 Gaetano Research portfolio snapshot
- **Vertex Market Note ID:** `79b89859-a708-45b2-8d41-bb7ed870e835` (all 5 of 5 claims verified `supported` against the owner-supplied closing-price screenshot)
- **Tracking Bucket Preset:** `GAETANO` — *Gaetano Research* (`scripts/baskets/gaetano-research.ts`, 29 US-listed equities across 4 sleeves, normalized invested custom weights summing to `1.00000000`, separate from the AI Buildout ETF)
- **Boundary:** Research and tracking only. Vertex never opens or adds to share positions (owner decision 2026-12-10, owner Discord message (private)). Any future trade expression must use defined-risk options only, obey the hard 2% max-loss gate per position, obey the 6% NLV LEAPS and 2% NLV shorter-option caps, and receive explicit owner approval.

---

## 1. Portfolio Snapshot Summary (2026-12-18 Closing Prices)

| Allocation Component | Whole Portfolio % | Invested Book % | Holdings Count |
| --- | ---: | ---: | ---: |
| **Cash** | **42.35%** | — | — |
| **Hyperscalers** | 20.46% | 35.49% | 5 |
| **Other** | 14.66% | 25.43% | 7 |
| **Physical AI** | 12.65% | 21.95% | 10 |
| **Networking** | 9.88% | 17.14% | 7 |
| **Total Invested** | **57.65%** | **100.00%** | **29** |

**Rounding note:** The source table prints every holding and sleeve total rounded to two decimal places. The sum of printed sleeve totals equals **57.65%** whole portfolio (`9.88 + 12.65 + 20.46 + 14.66`) and **100.01%** invested (`17.14 + 21.95 + 35.49 + 25.43`). Across the 29 individual holdings, rounded whole-portfolio weights sum to **57.63%** (Networking `9.87%` vs `9.88%` printed; Other `14.65%` vs `14.66%` printed), while the 29 individual invested percentages sum to **100.00% exactly** (`17.15 + 21.94 + 35.49 + 25.42`), so `buildGaetanoBasketSeed()` maps each holding directly to its exact 4-decimal custom weight summing to `1.0000` (`scripts/baskets/gaetano-research.ts`).

---

## 2. Separation from the AI Buildout ETF

The **Gaetano Research (`GAETANO`)** bucket is stored and tracked strictly separately from the 17-slot **AI Buildout ETF** (`ai-buildout-map-etf`):

- Only **1 of 29** Gaetano Research holdings (**`AMZN`**) overlaps with the 17 active slots of the AI Buildout ETF.
- Gaetano Research holds **42.35% cash**, a 10-name small/mid-cap **Physical AI** sleeve (`OUST`, `AMBA`, `INDI`, `VPG`, `QCOM`, `CAT`, `BKSY`, `CGNX`, `MBLY`, `INOD`), and a 7-name **Other** sleeve spanning insurtech, diagnostics, digital health, power modules, biotech, and edge cloud (`LMND`, `CAI`, `TEM`, `OMDA`, `VICR`, `NKTR`, `AKAM`) that do not belong in the AI Buildout ETF.
- Keeping `GAETANO` as its own standalone preset ensures zero unintended changes to the AI Buildout ETF or any other existing Vertex basket.

---

## 3. Options-Only / Defined-Risk Screen (2026-12-18 Closes)

Every holding was screened on 2026-12-20 against 2026-12-18 market closes and live Yahoo Finance options chains (`yfinance`). Grading rules:

- **Grade A (Liquid LEAPS & Options):** at least 15 expiries, at least 3 LEAPS expiries (`>= 365 DTE`), at least 50,000 LEAPS open interest, close at least `$10`.
- **Grade B (Tradable LEAPS / Spreads):** at least 10 expiries, at least 2 LEAPS expiries, at least 15,000 LEAPS open interest, close at least `$10`.
- **Grade C (Thin / Sub-$5 / Wide Spread — Watchlist-Only):** LEAPS exist, but open interest is below 15,000, total expiries are below 10, or share price is below `$5` (excessive bid-ask drag).
- **Grade D (No LEAPS — Strictly Watchlist-Only):** zero expiries with `>= 365 DTE`.

| Grade | Tier | Count | Whole % | Invested % | Tickers |
| --- | --- | ---: | ---: | ---: | --- |
| **A** | Liquid LEAPS & Options | 8 | 23.43% | 40.64% | `META`, `GOOG`, `MSFT`, `AMZN`, `ORCL`, `QCOM`, `AKAM`, `AAOI` |
| **B** | Tradable LEAPS / Spreads | 9 | 19.40% | 33.67% | `COHR`, `CRDO`, `GFS`, `SMTC`, `LITE`, `OUST`, `CAT`, `LMND`, `TEM` |
| **C** | Thin / Watchlist-Only | 8 | 7.70% | 13.34% | `AMBA`, `INDI`, `BKSY`, `CGNX`, `MBLY`, `INOD`, `VICR`, `NKTR` |
| **D** | No LEAPS / Watchlist-Only | 4 | 7.10% | 12.35% | `ALMU`, `VPG`, `CAI`, `OMDA` |

### Key Risk and Sizing Takeaways (Vertex Hard Rules)

1. **17 of 29 holdings (74.31% of the invested book)** have tradable options/LEAPS chains (Grades A and B). **12 of 29 holdings (25.69% of the invested book)** fail Vertex liquidity or LEAPS-availability gates and remain strictly **watchlist-only**.
2. **High-dollar single-lot LEAPS sizing trap:** Under Vertex's hard **2% NLV max-loss gate**, one deep-ITM ~0.95-delta LEAPS contract on high-price tickers requires large account equity (`LITE` ~$2.48M NLV, `META` ~$1.69M, `CAT` ~$1.35M, `COHR` ~$1.03M, `MSFT` ~$934k, `GOOG` ~$562k, `AMZN` ~$543k). Accounts below those thresholds must use **defined-width call debit spreads** capped at `<= 2%` NLV max loss, never shares.
3. **Extreme volatility caution (`AAOI`):** Although `AAOI` passes Grade A chain depth (`85,101` LEAPS OI), its trailing 1Y annualized volatility is **147.9%** with an **-85.8%** drawdown. Defined-width call debit spreads are materially safer than single-leg deep-ITM LEAPS.
4. **No short-option selling on event-risk or drawdown-ineligible names:** Per the 2026-12-12 options-selling exclusion rule, do not sell short-option legs during earnings week or on high-gap small/mid-cap names you would not hold through a 30% drawdown.

---

## 4. Complete 29-Holding Table

| # | Ticker | Sleeve | Whole % | Inv. % | Close (12/18) | 1Y Vol | Exps (LEAPS) | LEAPS OI | Grade | Vertex Tier |
| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :--- |
| 1 | `COHR` | Networking | 3.39% | 5.89% | $293.34 | 95.4% | 18 (4) | 47,391 | B | Tradable Options |
| 2 | `CRDO` | Networking | 2.09% | 3.63% | $102.41 | 103.4% | 18 (2) | 41,084 | B | Tradable Options |
| 3 | `GFS` | Networking | 1.21% | 2.10% | $40.12 | 65.7% | 10 (3) | 22,182 | B | Tradable Options |
| 4 | `SMTC` | Networking | 1.14% | 1.97% | $125.22 | 90.7% | 13 (3) | 41,632 | B | Tradable Options |
| 5 | `AAOI` | Networking | 1.13% | 1.96% | $35.40 | 147.9% | 15 (3) | 85,101 | A | Liquid LEAPS (High-Vol Spread) |
| 6 | `LITE` | Networking | 0.75% | 1.31% | $691.19 | 101.3% | 18 (5) | 45,901 | B | Tradable Options |
| 7 | `ALMU` | Networking | 0.16% | 0.29% | $5.20 | 121.9% | 4 (0) | 0 | D | Watchlist-Only (No LEAPS) |
| 8 | `OUST` | Physical AI | 3.41% | 5.92% | $30.15 | 108.4% | 11 (2) | 20,706 | B | Tradable Options |
| 9 | `AMBA` | Physical AI | 2.11% | 3.65% | $34.71 | 79.6% | 12 (3) | 14,638 | C | Watchlist-Only (Thin) |
| 10 | `INDI` | Physical AI | 1.97% | 3.43% | $1.74 | 96.7% | 6 (2) | 34,613 | C | Watchlist-Only (Sub-$5) |
| 11 | `VPG` | Physical AI | 1.94% | 3.37% | $54.18 | 90.0% | 7 (0) | 0 | D | Watchlist-Only (No LEAPS) |
| 12 | `QCOM` | Physical AI | 1.34% | 2.32% | $168.85 | 58.8% | 17 (4) | 131,358 | A | Liquid LEAPS |
| 13 | `CAT` | Physical AI | 0.52% | 0.90% | $571.11 | 43.5% | 16 (3) | 48,818 | B | Tradable Options |
| 14 | `BKSY` | Physical AI | 0.41% | 0.71% | $18.51 | 102.3% | 6 (2) | 11,540 | C | Watchlist-Only (Thin) |
| 15 | `CGNX` | Physical AI | 0.37% | 0.64% | $49.33 | 60.6% | 5 (2) | 606 | C | Watchlist-Only (Thin) |
| 16 | `MBLY` | Physical AI | 0.35% | 0.60% | $4.80 | 61.9% | 11 (2) | 59,810 | C | Watchlist-Only (Sub-$5) |
| 17 | `INOD` | Physical AI | 0.23% | 0.40% | $33.18 | 123.4% | 11 (2) | 8,384 | C | Watchlist-Only (Thin) |
| 18 | `META` | Hyperscalers | 4.99% | 8.66% | $712.46 | 43.6% | 22 (5) | 462,102 | A | Liquid LEAPS |
| 19 | `GOOG` | Hyperscalers | 4.94% | 8.57% | $278.61 | 34.1% | 15 (3) | 246,303 | A | Liquid LEAPS |
| 20 | `MSFT` | Hyperscalers | 4.30% | 7.46% | $452.15 | 35.3% | 25 (5) | 538,386 | A | Liquid LEAPS |
| 21 | `AMZN` | Hyperscalers | 4.12% | 7.14% | $264.38 | 35.0% | 23 (5) | 796,984 | A | Liquid LEAPS |
| 22 | `ORCL` | Hyperscalers | 2.11% | 3.66% | $120.46 | 62.0% | 17 (4) | 681,240 | A | Liquid LEAPS |
| 23 | `LMND` | Other | 3.93% | 6.82% | $43.38 | 71.8% | 12 (2) | 36,209 | B | Tradable Options |
| 24 | `CAI` | Other | 3.19% | 5.54% | $16.33 | 71.7% | 6 (0) | 0 | D | Watchlist-Only (No LEAPS) |
| 25 | `TEM` | Other | 2.96% | 5.13% | $67.71 | 79.5% | 18 (4) | 41,746 | B | Tradable Options |
| 26 | `OMDA` | Other | 1.81% | 3.15% | $11.80 | 64.2% | 6 (0) | 0 | D | Watchlist-Only (No LEAPS) |
| 27 | `VICR` | Other | 1.67% | 2.89% | $145.01 | 102.9% | 6 (2) | 4,501 | C | Watchlist-Only (Thin) |
| 28 | `NKTR` | Other | 0.59% | 1.02% | $28.65 | 81.3% | 7 (2) | 9,974 | C | Watchlist-Only (Thin) |
| 29 | `AKAM` | Other | 0.50% | 0.87% | $119.17 | 64.8% | 17 (3) | 87,309 | A | Liquid LEAPS |

---

## 5. Overlap Audit Against Existing Vertex Lists, Baskets, and Positions

Checked on 2026-12-20 against live Vertex `/pick-lists`, documented repo baskets/theses, and live `portfolioMonitor.snapshot`:

| Existing Vertex Surface | Overlap Count | Overlapping Tickers | Notes |
| --- | ---: | :--- | --- |
| **Vertex Wish List (`WISH`)** | 1 | `META` | Live `/pick-lists` snapshot |
| **Moby Flagship Portfolio** | 1 | `AKAM` | Live `/pick-lists` snapshot |
| **Moby Stock Picks** | 2 | `CRDO`, `CGNX` | Live `/pick-lists` snapshot |
| **Moby Value & Quality-Value (`TMOBY`)** | 1 | `CGNX` | Live `/pick-lists` bucket |
| **`AROBO` Robotics Basket** | 3 (+1 bench) | `AMZN`, `GOOG`, `CGNX` (+ `OUST` bench) | `research/theses/aschenbrenner-robotics-2026-11.md` |
| **AI Buildout ETF (17 Active Slots)** | 1 | `AMZN` | Kept strictly separate and untouched |
| **AI Buildout Broad Audit (Non-Slot)** | 8 | `COHR`, `CRDO`, `GFS`, `GOOG`, `LITE`, `META`, `MSFT`, `ORCL` | Mentioned in research map; not active ETF slots |
| **`TITY`, `NONAI`, `Core 7 ETF Twins`** | 0 | — | Zero overlap |
| **Live IBKR Positions (`agent-viewer`)** | 0 visible | — | Gateway connected (`2026-12-21T01:55Z`); 0 open positions visible under read-only viewer isolation |

- **17 of 29 tickers are net-new** across all inspected Vertex lists and baskets (`AAOI`, `ALMU`, `AMBA`, `BKSY`, `CAI`, `CAT`, `INDI`, `INOD`, `LMND`, `MBLY`, `NKTR`, `OMDA`, `QCOM`, `SMTC`, `TEM`, `VICR`, `VPG`).

---

## 6. Seeding Into Vertex Postgres

Validate the built-in `gaetano-research` preset without writing to Postgres:

```sh
bun run vertex:baskets:seed -- --preset gaetano-research --dry-run
```

Seed `GAETANO` idempotently into the operator's Vertex Postgres instance (existing baskets are never modified on rerun):

```sh
DATABASE_URL=... VERTEX_BASKET_OWNER_EMAIL=... bun run vertex:baskets:seed -- --preset gaetano-research
```
