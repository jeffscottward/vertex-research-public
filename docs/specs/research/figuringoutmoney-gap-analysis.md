# @figuringoutmoney signals vs Vertex: gap analysis

Card `vertex-figuringoutmoney-gap-analysis`, 2026-12-14, base `origin/vertex/rebuild-darkfactory-20260921`
at `b76608684`. Source: knowledge base `trading/figuringoutmoney`, `concepts/signals.md` (36 signals of
Michael Silva, Instagram @figuringoutmoney). His claims are untrusted research input until our own data
checks them ([historical checks](../../../research/backtests/fom-signals/README.md)).

Status words: **present** = Vertex computes the same signal and shows or uses it; **partial** = related
code exists but a piece is missing; **missing** = nothing comparable. Source column: "yes" = a free or
already-paid source is already wired in Vertex.

## Result

- Present: 4 (#1, #3, #4, #6).
- Partial: 22.
- Missing: 10 (#7, #9, #10, #13, #17, #21, #22, #23, #26, #30).
- Added by this card: the Staples vs S&P 500 12-month readout on `/sector-rotation` (#8) and historical
  checks of 11 claims behind 10 signals (#3, #5, #6, #7, #8, #9, #23 twice, #24, #25, #28).

## Signal table

| # | Signal | Vertex status | Evidence | Data needed | Source wired |
| --- | --- | --- | --- | --- | --- |
| 1 | SPX gamma flip line | present (SPY/QQQ, no SPX chain) | `packages/api/src/market-regime-rules.ts:303-325`, `services/openbb/vertex_openbb/options_math.py:203-237`; `/markets`, `/charts` | chain OI, IV, gamma | yes (Cboe via OpenBB, QuantData) |
| 2 | 0DTE gamma levels | partial: no ranked strike-notional list, no SPX | `apps/web/src/components/portal/market-feeds-workspace.tsx:165-222`; `/markets`, `/charts` | 0DTE chain per strike | yes (QuantData) |
| 3 | Daily and weekly expected move | present (stocks/ETFs, no SPX index) | `packages/api/src/options/options-expected-move.ts:229-267`; `/charts`, `/stock/[symbol]` | ATM straddle | yes |
| 4 | Market net flow (calls vs puts premium) | present (OTM-clean filter; dip-buy veto not coded) | `packages/api/src/contracts/flow.ts:731-770`, `packages/api/src/flow/flow-control-rules.ts:94-97`; `/flow` | options tape | yes (QuantData) |
| 5 | QQQ IV/HV below 0.65 | partial: inputs only, no ratio | `packages/api/src/strategy-dsl.ts:221-229` (`$iv`), `packages/api/src/strategy-dsl-compile/indicators.ts:196-216` | VXN, QQQ closes | yes |
| 6 | VIX3M/VIX inversion | present | `packages/api/src/market-regime-rules.ts:641-647`; `/markets` | VIX, VIX3M | yes |
| 7 | BTC:gold weekly ROC(4) cross | missing | BTC only through ad-hoc Yahoo bars (`packages/api/src/server/merged-bars.ts:319-322`) | weekly BTC, gold | partial (gold yes, BTC not stored) |
| 8 | XLP/SPY 12-month change ("Toothpaste") | **added** (was partial: RRG ratio only) | `packages/api/src/server/sector-rotation.ts`, `/sector-rotation` | XLP, SPY closes | yes |
| 9 | SPX vs HGX 10-week correlation | missing | none; `^` indices blocked by `packages/api/src/contracts/watchlist.ts:7` | weekly SPX, HGX | no (HGX not wired; Yahoo free) |
| 10 | HGX vs SPX peak divergence | missing | none | daily HGX, SPX | no |
| 11 | USO 20-day inverse correlation scan | partial: data and a correlation engine, no scan | `services/research/analytics/ml4t_backend.py:223-237`, `scripts/market-series/import.ts:38` | USO, sector ETFs | yes |
| 12 | KWEB vs DXY reversal | partial: DXY only | `packages/api/src/server/market-health.ts:183-190`; `/markets` | KWEB, DXY | yes (Yahoo) |
| 13 | SPX:CRB ratio trendline | missing | none | CRB or DBC | no |
| 14 | Late-cycle oil + sector rotation | partial: data, no flag | `packages/api/src/contracts/sector-rotation.ts:31-37`, `market-health.ts:170-181` | CL, XLE/XLU/XLP | yes |
| 15 | REITs + Fed hikes + Buffett indicator | partial: no Buffett indicator | `services/openbb/vertex_openbb/jobs/macro.py:12` | Wilshire 5000, GDP | partial (FRED free) |
| 16 | Yield-curve inversion + consumer stress | partial: curve only | `apps/web/src/features/quant-lab/yield-curve.ts:71-79`; `/quant-lab` | UMich, credit, deposits | partial (FRED free) |
| 17 | NYSE $TICK bands | missing | none; breadth-90 asks only USI:UVOL/DVOL/ADV/DECL (`scripts/breadth-90/tradingview.ts:11`) | live $TICK | no |
| 18 | OEX advance/decline | partial: NYSE-wide breadth | `packages/api/src/contracts/breadth-90.ts:4-8`; `/markets` | OEX members intraday | partial |
| 19 | CTA positioning trough | partial: raw CFTC COT | `services/openbb/vertex_openbb/jobs/cftc.py:12-31`; `/markets` | CTA model (Tier1Alpha, paid) | partial (COT free) |
| 20 | FOM sentiment index 0-100 | partial: categorical regime, formula not disclosed | `packages/api/src/market-regime-rules.ts:854-947` | proprietary | no |
| 21 | NAAIM exposure bands | missing | none | weekly NAAIM | no (naaim.org free) |
| 22 | Google Trends attention | missing | none (nearest: `services/research/providers/adanos.py`) | Google Trends | no |
| 23 | Santa Claus rally | missing in product; checked in research | `research/backtests/fom-signals/README.md` | SPX daily | yes |
| 24 | Post-midterm window | partial: 12-month cycle study, no 9-month window or page | `services/research/strategies/regime_flags/seasonal.py:32-71` | SPX daily | yes |
| 25 | Three 10% NDX corrections | partial: zigzag detector, no per-year count in product | `services/research/strategies/regime_flags/analog.py:33-50` | NDX daily | yes |
| 26 | Benner cycle | missing (Silva: a lens, not a signal) | none | static table | n/a |
| 27 | 5-day MA slope + gamma flip | partial: flip yes, 5-day slope no | `packages/api/src/market-regime-rules.ts:303-325` | SPY daily, flip | yes |
| 28 | 30-week MA + HH/HL | partial: Weinstein stage, no HH/HL rule | `packages/api/src/research-report-technicals.ts:608-704`; `/research/reports/[reportId]` | weekly OHLC | yes |
| 29 | Buy Stop Pop | partial (weak): heatmap for 4 symbols, no buy-stop entry | `apps/web/src/features/flow/liquidity-heatmap-view-model.ts` | 1-minute, depth | partial |
| 30 | 1-minute impulse/pullback/breakout | missing | 1-minute bars chart only (`packages/api/src/contracts/market-data.ts:39`) | 1-minute OHLCV | yes (chart only) |
| 31 | Holy Grail (ADX>30 + 20-EMA) | partial: DSL has ADX and EMA, no preset, no buy-stop entry | `packages/api/src/strategy-dsl.ts:51-62`, `services/research/indicators/core.py:449` | daily OHLC | yes |
| 32 | High short float + YTD AVWAP | partial (weak): FINRA short interest only | `packages/api/src/contracts/openbb.ts:623-630` | float, anchored VWAP | partial |
| 33 | Tight base + volume dry-up | partial (weak): NR7 only | `services/research/strategies/published_rules.py:173-191` | daily OHLCV | yes |
| 34 | Classical chart patterns | partial (weak): pivots and drawing tools | `packages/api/src/research-report-technicals.ts:482-532`, `apps/web/src/features/charts/workstation.ts` | daily OHLC | yes |
| 35 | Finviz screener + matrix | partial: matrix yes, 52-week screen no | `scripts/research-lenses/rotation-matrix.ts`; `/rotation-matrix` | universe OHLCV | yes |
| 36 | Unusual options / block tape | partial: 6 tickers | `packages/api/src/server/smart-money.ts:187-256`; `/smart-money`, `/flow` | full tape | yes (QuantData, 6 tickers) |

## Master rules cross-check (partial and missing signals)

Source: `~/Github/knowledge-bases/trading/_master-rules/rules.jsonl` (3,003 rules, figuringoutmoney excluded).

| # | Statement found | Kind |
| --- | --- | --- |
| 2 | `andrea-cimitan:indicator:3` prefers Cboe market-maker flow over open-interest GEX for 0DTE | constraint |
| 3 | `define-your-risk-instagram:indicator:2` uses IV / 16 as the implied one-day move | conflict (our data: VIX / 16 contains 81.3% of days, so it is wide) |
| 5 | `define-your-risk-instagram:entry:1` do not sell options when IV is at or below realized vol | support |
| 8 | `lars-schmeldtenkopf:regime:2`, `jay-medrow:regime:9` staples as a regime-dependent defensive sector | support |
| 9, 10 | `lars-schmeldtenkopf:indicator:9` housing leads (HOPE sequence) | support |
| 13 | `damien-wursten:indicator:7` do not rely on technicals for commodity direction | conflict |
| 15 | `lifegoalinvestments:indicator:6`, `shaantheinvestor-instagram:regime:5` Buffett indicator bands | support |
| 16 | `lifegoalinvestments:regime:4` the un-inversion, not the inversion, precedes recessions | conflict (timing) |
| 18 | `retired-macro-kb:regime:2` RSP/SPY breadth heartbeat | support |
| 19, 20, 21 | `lars-schmeldtenkopf:indicator:1` COT and sentiment gauges are extreme alerts, not orders | support with limit |
| 23, 24 | `lars-schmeldtenkopf:indicator:6` seasonality only as an extra input; `lifegoalinvestments:time_filter:1`, `junnyyang:regime:24` post-midterm strength | support with limit |
| 25 | `quantstackai:wisdom:3` correct for multiple tests | constraint |
| 27 | `retired-macro-kb:regime:8`, `trading-verrillo-aleks:entry:11` gamma-flip regime | support |
| 31 | `quantstackai:indicator:16` ADX crossing 25 did not beat random on NQ; `deltatrendtrading:regime:1` test the ADX filter per strategy | conflict |
| 32 | `kobeissi-letter:regime:6`, `shaantheinvestor-instagram:entry:3`, `stock-talk-weekly:indicator:3` short interest and anchored VWAP | support |
| 34 | `imre-gams:entry:1` chart patterns as the edge | support |
| 7, 11, 12, 14, 17, 22, 26, 28, 29, 30, 33, 35, 36 | no direct statement | no statement |

No statement conflicts with the standing rules: every item here is research or display only.
