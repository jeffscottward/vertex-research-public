# Pre-Registration & Study Design: 3:05 PM ET 0DTE Charm Exposure (CHEX) Range Strategy

![Before vs After: MNQ Futures Path-Risk Failure vs Vertex Defined-Risk 0DTE Options Study](./before-after.svg)

![Historical Backtest Architecture and Calibration Flow](./study-architecture.svg)

- **Card:** `vertex-backtest-0dte-charm-dg28uofscyw`
- **Date:** 2026-12-12
- **Owner request:** 2026-12-12, owner Discord message (private) — evaluate Instagram reel `Dg28UOFsCYW` (`@hedgeorsink`) citing Jason D. DeLorenzo (2023), *"Impact of Option Dealer Flows on Equity Returns"* (Table 3), and test whether a defined-risk 0DTE options version has positive expected value after costs.
- **Scope:** Research, offline historical backtest code, deterministic unit tests, live-telemetry audit, and dark HTML report. Zero changes to live order paths, execution engines, risk gates, arming, or QuantVPS services.
- **Requirement classification:** Research capability study (offline pure analytical module and backtest runner; no Core or Capability manifest changes).

## 1. Problem Statement, Goals & Non-Goals

In DeLorenzo (2023), Table 3, marking the two 0DTE strikes at `15:05 ET` with the largest opposing Charm Exposure (CHEX) — one below spot and one above spot — produced an SPX close inside the band in **85 of 87 qualifying sessions (97.7%)**.

Creator `@hedgeorsink` tested a futures adaptation across 225 sessions by mapping QQQ 0DTE CHEX bounds onto MNQ with a 25-point stop and 50-point target:

- QQQ CHEX bounds contained MNQ closes in **89.3%** (201/225) of sessions.
- A naive same-width band centered on `15:05 ET` price contained MNQ closes in **91.1%** (205/225) of sessions — beating CHEX on raw containment.
- **159 of 258** futures entries stopped out on sessions that still closed inside the band. Intraday path noise defeated tight-stop futures entries even when the terminal range call was right.

### Goals

1. Test whether an **Unsigned-Count 0DTE CHEX Wall Concentration Filter** on native **SPX**, **QQQ**, and **XSP** chains beats matched centered, 0DTE IV expected-move, and GEX-only controls on terminal containment and net expected value (EV).
2. Test whether **defined-risk 0DTE option structures** (removing mid-window price stops while capping max loss at `<= 2.0%` NLV) produce statistically significant positive OOS net EV after realistic bid-ask spreads and exchange/broker fees under Vertex's standing **15:45 ET** exit rule.
3. Measure exact intraday path-breach rates (`15:05` to `15:45`/`16:00 ET`) using 1-minute bars to verify the path-risk mechanism observed in `@hedgeorsink`'s audit.
4. Audit Vertex's live charm telemetry (`gex-context.ts`, `greek-heatmap-engine.ts`, `options-analytics.ts`, `contracts/options-analytics.ts`, `options-heatmap/view-model.ts`) and map every gap onto `ZERO_DTE_GATES` (`Z01`–`Z08` in `services/research/strategies/zero_dte.py`).

### Non-Goals

- No live order placement, arming, risk-gate changes, QuantVPS deploys, or live trading unit restarts.
- No forward data collection wait (historical data only per the 2026-12-06 rule).
- No speculative ATM Iron Fly or uncalibrated intra-window rolled-IV entries in the GO/NO-GO decision.

## 2. Historical Data Gate, PIT Verification & Calibration

Embedded Vertex historical sources were verified before implementation:

| Embedded Source | Verified Coverage | Verified Capability | Role in Study |
| --- | --- | --- | --- |
| **QuantData API** (`/v1/options/tool/term-structure`, `snapshotTime`) | Verified `2025-01-15` to `2026-12-11` for **SPX**, **XSP**, **SPY**, **QQQ** | True point-in-time intraday snapshots at `15:05 ET` and `15:45 ET` returning `stockPrice` and per-strike 0DTE `CALL`/`PUT` IV and delta | Primary source for 0DTE IV, spot price, and Black-Scholes valuation at `15:05 ET` and `15:45 ET` |
| **QuantData API** (`/v1/options/tool/heat-map`, `snapshotTime`) | Verified `2025-01-15` to `2026-12-11` for **SPX**, **XSP**, **SPY**, **QQQ** | Per-strike 0DTE **unsigned** `callValue >= 0` and `putValue >= 0` for `NET_OPEN_INTEREST` and `NET_VOLUME` at `15:05 ET` | Primary source for per-strike 0DTE OI and intraday volume to compute CHEX and GEX walls |
| **QuantData API** (`/v1/equities/tool/stock-price-over-time`, `ONE_MINUTE`) | Verified for **SPX**, **QQQ**, **XSP** | 1-minute OHLC bars from `15:00 ET` to `16:00 ET` | Exact `16:00 ET` closing spot and intraday path-breach measurement (`15:06–16:00 ET`) |
| **IBKR Local 0DTE Quote Archive** (`~/.local/share/vertex/odte-quotes/`) | 16 complete trading days (`2026-11-19` to `2026-12-11`), **SPY** only | Real 1-minute OPRA `BID`/`ASK` bars (no OI) | Empirical Black-Scholes pricing validation and late-day spread calibration |
| **IBKR `vertex-history`, local `option-chain`, Postgres `flow_gex`** | IBKR drops expired options after expiry evening; `option-chain` has 0 days of 0DTE expiry; `flow_gex` has 14-day retention and no per-strike charm | Cannot supply 60+ historical 0DTE sessions | Audited and ruled out as primary historical store |

### Point-in-Time (PIT) Integrity & Sign Verification (Completed Live)

Live verification on three sessions spanning EDT and EST (`2026-06-15`, `2026-10-15`, `2026-12-11`) at `10:00`, `15:05`, and `15:45 ET` on SPX established two hard facts:

1. **Zero EOD lookahead in `NET_VOLUME` and `NET_OPEN_INTEREST`:** `NET_VOLUME` strictly increases intraday (`10:00` ~220k–255k contracts → `15:05` ~1.22M–1.61M → `15:45` ~1.31M–1.88M), while `NET_OPEN_INTEREST` stays stable intraday (changing only as additional strikes trade).
2. **Unsigned counts only (`negC = 0`, `negP = 0` on all snapshots):** QuantData `heat-map` returns unsigned per-strike contract counts, NOT Cboe LiveVol signed customer Open-Close flow. Therefore, this backtest evaluates an **Unsigned-Count CHEX Wall Concentration Proxy** (the same public-data proxy used by retail GEX/CHEX tools), and records signed Cboe Open-Close customer flow as an explicit missing-evidence item in the pathway to live.

### Multi-Ticker Black-Scholes Clock & Real-Quote Calibration (Completed Live)

- Across 6 sessions spanning EDT and EST (`2025-10-15` through `2026-12-11`) and all three target underlyings (**SPX**, **XSP**, **QQQ**), QuantData inverts 0DTE IV using a calendar expiry timestamp of **17:00 America/New_York** (`T_qd = 115 / 525,600` years at `15:05 ET`; `T_qd = 75 / 525,600` years at `15:45 ET`), matching QuantData's own delta to `MAE = 0.0014–0.0039` on SPX/QQQ and `0.0030–0.0075` on XSP.
- Pricing OTM SPY 0DTE options with QuantData IV and `T_qd` matched live IBKR OPRA mid quotes on `2026-12-11` to **`MAE = $0.0045` at `15:05 ET`** (`n = 10`) and **`MAE = $0.0047` at `15:45 ET`** (`n = 8`).
- Across all 16 complete IBKR SPY 0DTE days (`n = 564` at `15:05 ET`, `n = 565` at `15:45 ET`), median quoted spreads were `$0.01` (`15:05 ET`, median half-spread `0.68%` of mid for `mid >= $0.05`) and `$0.02` (`15:45 ET`, median half-spread `0.74%` of mid; 75th percentile `$0.04`).
- **Missing protective wing IV policy:** Never fall back to ATM IV when a selected short or long strike is absent from QuantData's IV table or has invalid IV (`<= 0` or `> 5.0`). Instead, mark that trade as unpriceable (`missing_iv`), exclude it symmetrically from paired controls on that session, and report the exact drop rate in the report.

## 3. Trading Knowledge Base Decision Record

Five trading knowledge bases on the local knowledge workspace (`127.0.0.1:8787`), `~/Github/knowledge-bases/trading/_master-rules/rules.jsonl`, and active Vertex market notes (`vertex-market-note list`: 13 active notes as of 2026-12-12, none modifying historical backtest methodology) were consulted with one neutral design question.

| Knowledge Source | Key Evidence / Reasoning | Method Decision Adopted |
| --- | --- | --- |
| `_master-rules` (`andrea-cimitan:indicator:3`) & `kb-breadth-gamma-iv` (`dealer-gamma.md`, citing Barbon & Buraschi 2020) | Prior-day OI misses ~50%+ of same-day 0DTE SPX flow; positive dealer gamma aligns with mean reversion while negative gamma aligns with momentum; inverted front IV signals stress. | Compute CHEX on **three exposure bases**: (1) `oi`, (2) `volume`, and (3) `combined` (`oi + volume`, primary). Report regime splits by net GEX sign and ATM IV quartile. |
| `kb-trading-verrillo-aleks` (`S2: o89Z7LyLkkE`, 2026-08-10; `_master-rules` `regime:18-19,24`) | Afternoon charm supports or suppresses moves; 0DTE gamma snaps near close; SPX Cboe microstructure differs from multi-listed ETFs like QQQ. | Keep **SPX**, **QQQ**, and **XSP** as strictly separate arms (never pooled); treat QQQ as a lower-confidence ETF arm. |
| `kb-kwaant` (`concepts/position-sizing-and-prop-firms.md`; `raw/ig-DgTLzSNSVEk.md`, 2026-11-28) | High win rate with thin credit fails after 4-leg costs; exits decide expectancy; test monotonic range shrinkage by signal strength on unseen OOS data. | Evaluate both **4-leg Iron Condor** (primary) and **2-leg Defended-Wall Credit Spread** (matched against 2-leg controls); test monotonic containment across concentration quartiles; enforce chronological IS/OOS split. |
| `kb-bridgingcycles-instagram` & `_master-rules` (`define-your-risk-instagram:options_structure:3`, `risk:5`) | Benchmark short strikes against implied expected move; exit short strikes before expiry to prevent pin/assignment risk turning defined risk into undefined risk. | Include **Control B (0DTE IV Expected-Move IC)**; enforce **15:45 ET exit** as primary and `<= 2.0%` NLV max-loss sizing. |
| `kb-andrea-cimitan` | Require positive OOS expectancy after realistic bid-ask fills (never mid-price only) beating null/placebo controls across exposure models. | Include **Control A (Same-Width Centered)**, **Control B (0DTE IV Band)**, and **Control C (GEX-Only Walls)**; enforce `0x / 1x / 2x` cost grid. |

## 4. Exact Signal & Mathematical Definitions

### 4.1 Black-Scholes Greeks, Expected Move & Unit Conventions

With zero risk-free rate and dividend yield (matching `packages/api/src/server/gex-context.ts`), for spot $S > 0$, strike $K > 0$, decimal implied volatility $\sigma \in (0, 5.0]$, and time to expiry $T > 0$ (years):

$$d_1 = \frac{\ln(S/K) + \frac{1}{2}\sigma^2 T}{\sigma\sqrt{T}}, \quad d_2 = d_1 - \sigma\sqrt{T}$$

$$\text{gamma}(S, K, \sigma, T) = \frac{\phi(d_1)}{S\,\sigma\sqrt{T}}, \quad \text{charm\_per\_day}(S, K, \sigma, T) = \frac{\phi(d_1)\,d_2}{2\,T \cdot 365}$$

- **Single `/365` convention:** `bs_charm_per_day` returns delta change **per calendar day** (already divided by `365`). Exposure aggregation multiplies by `100 * S` only — never divides by `365` a second time.
- **55-Minute Expected Move (`EM_55m`):** Defined explicitly once here and used everywhere:
  $$\text{EM}_{55\text{m}} = S_{15:05} \cdot \text{IV}_{\text{ATM},15:05} \cdot \sqrt{\frac{55}{525{,}600}}$$
- **Two clocks:** Signal ranking uses primary $T_{\text{signal}} = 55 / 525{,}600$ (true 55 minutes from `15:05 ET` to `16:00 ET`), with sensitivity $T_{\text{qd}} = 115 / 525{,}600$. Option **pricing** always uses $T_{\text{qd}}$ (`115 / 525,600` at `15:05 ET`, `75 / 525,600` at `15:45 ET`).

### 4.2 Reconciled CHEX & GEX Exposure Formulas

Given per-strike non-negative contract counts $(C_K, P_K)$ under exposure base $b \in \{\text{"oi"}, \text{"volume"}, \text{"combined"}\}$ (where `"combined"` uses $C_K = C^{\text{oi}}_K + C^{\text{vol}}_K$, $P_K = P^{\text{oi}}_K + P^{\text{vol}}_K$):

1. **Primary — Wing-Opposing CHEX Proxy (`sign_mode = "wing_opposing"`):** Models dealers as net short 0DTE wings (`-C_K`, `-P_K`), producing opposing re-hedging pressure above vs below spot:
   $$\text{CHEX}_{\text{wing}}(K) = -(C_K \cdot \text{charm\_per\_day}_C + P_K \cdot \text{charm\_per\_day}_P) \cdot 100 \cdot S$$
   - Above spot ($K > S$ with $d_2 < 0$): $\text{CHEX}_{\text{wing}}(K) > 0$ (upper ceiling wall).
   - Below spot ($K < S$ with $d_2 > 0$): $\text{CHEX}_{\text{wing}}(K) < 0$ (lower floor wall).
   - **Near-spot $d_2$ guard:** Select $K_{\text{up}}$ strictly from strikes with $K > S$ **and** $\text{CHEX}_{\text{wing}}(K) > 0$ within `(S, S + 2.5 * EM_55m]`; select $K_{\text{dn}}$ strictly from strikes with $K < S$ **and** $\text{CHEX}_{\text{wing}}(K) < 0$ within `[S - 2.5 * EM_55m, S)`.
2. **Audit Reference — Vertex Dealer-Sign CHEX (`sign_mode = "vertex_dealer"`):** Matches `packages/api/src/server/gex-context.ts` (`+C_K, -P_K`):
   $$\text{CHEX}_{\text{vertex}}(K) = (C_K \cdot \text{charm\_per\_day}_C - P_K \cdot \text{charm\_per\_day}_P) \cdot 100 \cdot S$$
   Tested in unit tests and documented in the live-telemetry audit to prove why `+C_K, -P_K` produces same-sign (negative) charm on both OTM wings and therefore cannot identify opposing walls.
3. **0DTE GEX Formula (for Control C and Regime Splits):** Explicitly uses Vertex's `gex-context.ts` convention (dealers long calls, short puts):
   $$\text{GEX}_{\text{call}}(K) = C_K \cdot \gamma_C \cdot 100 \cdot S^2 \cdot 0.01, \quad \text{GEX}_{\text{put}}(K) = -P_K \cdot \gamma_P \cdot 100 \cdot S^2 \cdot 0.01, \quad \text{GEX}_{\text{net}}(K) = \text{GEX}_{\text{call}}(K) + \text{GEX}_{\text{put}}(K)$$
   Control C selects the upper call wall as $\arg\max_{K > S} \text{GEX}_{\text{call}}(K)$ and lower put wall as $\arg\min_{K < S} \text{GEX}_{\text{put}}(K)$ within `±2.5 * EM_55m`. Regime split uses $\text{net\_gex} = \sum_K \text{GEX}_{\text{net}}(K) \ge 0$ vs $< 0$. Note explicitly that this dealer-sign assumption differs from the short-wing CHEX assumption and is reported strictly as a diagnostic regime split and gamma benchmark, not a combined physical claim.

### 4.3 Unsigned-Count CHEX Wall Concentration Filter

Because QuantData counts are unsigned, opposing signs hold mechanically on every session with OTM calls and puts. To test whether **concentrated** opposing charm walls outperform diffuse chains without raw dollar drift across rising spot/volume regimes, we define a dimensionless **Wall Concentration Score**:

$$\text{conc\_score} = \frac{|\text{CHEX}(K_{\text{dn}})| + |\text{CHEX}(K_{\text{up}})|}{\sum_{K \in \text{window}} |\text{CHEX}(K)|}$$

A session qualifies under the **Top-50% Concentration Filter** (and secondary Top-33% sensitivity) if and only if:

1. Both $K_{\text{dn}} < S_{15:05} < K_{\text{up}}$ exist with valid IV and positive counts.
2. Minimum separation: $K_{\text{up}} - K_{\text{dn}} \ge 2 \times \text{strike\_step}$ (`>= 10 pts` SPX, `>= $2` QQQ/XSP).
3. Side dominance: $|\text{CHEX}(K_{\text{dn}})| / \sum_{K<S}|\text{CHEX}(K)| \ge 0.10$ and $|\text{CHEX}(K_{\text{up}})| / \sum_{K>S}|\text{CHEX}(K)| \ge 0.10$.
4. $\text{conc\_score} \ge \tau_{\text{IS}}$, where $\tau_{\text{IS}}$ is the in-sample median (or 67th percentile for Top-33%) computed strictly on IS sessions and frozen for OOS.

## 5. Candidate Structures, Matched Controls & Cost Model

**Vertex Trading Rules Compliance (Hard Constraints):** Options ONLY; zero shares, zero futures, zero naked short options; defined protective wings ALWAYS; max loss per trade `<= 2.0%` of fixed `$100,000` reference NLV (`<= $2,000`).

- **Pinned Wing Widths $W$ (No Open Implementer Choices):**
  - **SPX:** Primary `W = 10` points (`$1,000` gross width per 1-lot, always fits `<= $2,000` NLV cap); sensitivity `W = 20` points (`$2,000` gross width; any session where `(W - net_credit) * 100 + entry_fees > $2,000` is skipped and symmetrically excluded from paired controls, with drop count reported).
  - **QQQ:** Primary `W = $2`; sensitivity `W = $3`.
  - **XSP:** Primary `W = $2`; sensitivity `W = $3`.
- **Position Sizing Rule:** `contracts = floor(2000 / max_loss_per_contract)` where `max_loss_per_contract = (W - net_credit_per_share) * 100 + entry_commission_per_spread`. If `contracts < 1` or `net_credit_after_entry_cost <= 0`, the trade is skipped (`non_positive_credit` or `exceeds_risk_cap`) and logged explicitly. We report both per-spread metrics (`$ per spread`, `RoMR %`) and portfolio-sized metrics (`$ per $2,000 risk budget`).

### Structures & Strictly Matched Controls

| Candidate | Legs | Entry (`15:05 ET`) | Strictly Matched Controls (Same Leg Count & Wing Width $W$) |
| --- | --- | --- | --- |
| **Candidate 1 (PRIMARY): CHEX Iron Condor** | 4 | Short put $K_{\text{dn}}$ / long $K_{\text{dn}} - W$; short call $K_{\text{up}}$ / long $K_{\text{up}} + W$. No intraday stop. | **Ctrl A (Centered IC):** same band width $D = K_{\text{up}} - K_{\text{dn}}$ centered on $S_{15:05}$ (nearest grid strike rounding away from spot on ties). **Ctrl B (IV-Band IC):** nearest grid strikes to $S_{15:05} \pm 1.0 \cdot \text{EM}_{55\text{m}}$. **Ctrl C (GEX-Only IC):** largest 0DTE call-GEX & put-GEX walls. |
| **Candidate 2A (SECONDARY): Defended-Wall Credit Spread** | 2 | Sell ONLY the stronger CHEX side (`put` if `abs(CHEX(K_dn)) >= abs(CHEX(K_up))`, else `call`) with wing $W$. | **Ctrl A2 (Centered 1-Side), Ctrl B2 (IV-Band 1-Side), Ctrl C2 (GEX-Only 1-Side):** exact same side (put or call) as Candidate 2A on each session, 2 legs only — zero 4-leg vs 2-leg fee bias. |

*(Deferred from GO/NO-GO per EGM Zoom Out & Design Critic: Candidate 3 Iron Fly and rolled-IV Candidate 2B intraday entries. 1-minute OHLC bars from `15:06–16:00 ET` are still fetched to compute exact intraday path-breach and false-stop-out statistics alongside containment.)*

### Exit Rules & Tick-Accurate Transaction Cost Model

- **Primary Exit (`15:45 ET`, Vertex standing options exit rule):** Close short legs at `15:45 ET` BS mid + exit half-spread + commissions. For protective long wings whose `15:45 ET` mid `<= $0.05` (SPX) or `<= $0.01` (QQQ/XSP), leave unclosed to expire worthless (`$0` exit slippage/commission; sensitivity also reports forced-close-all). Floor all exit option prices at `$0.00`.
- **Secondary Exit (`16:00 ET` cash settlement, SPX & XSP only; explicitly rejected for QQQ):** Settle to `max(0, S_1600 - K)` / `max(0, K - S_1600)` using `16:00 ET` 1-min bar close as an approximate PM settlement proxy, plus a `±2 pt` SPX (`±$0.20` XSP) pin-risk sensitivity.
- **Cost & Slippage Stress Grid (per leg):**
  - `0x (Mid)`: `$0` slippage, `$0` commissions (upper-bound diagnostic).
  - `1x (Base Realistic)`:
    - **SPX:** Half-spread = `max(tick_half, 0.01 * mid)` where `tick_half = $0.05` for `mid < $3.00` and `$0.10` for `mid >= $3.00` (enforcing real Cboe SPX `$0.05`/`$0.10` tick increments); multiplied by `1.5x` on breached/near-ATM legs (`|S - K| <= 0.15% * S`) at `15:45 ET`; commissions + Cboe index/OCC fees = `$1.60/contract`.
    - **XSP:** Half-spread = `max($0.02, 0.015 * mid)` (`1.5x` on breached legs at `15:45 ET`) + `$0.85/contract` fees.
    - **QQQ:** Half-spread = `max($0.01, 0.0075 * mid)` at `15:05 ET` and `max($0.02, 0.010 * mid)` at `15:45 ET` (empirically calibrated from IBKR SPY 0DTE archive; `1.5x` on breached legs) + `$0.65/contract` fees.
  - `2x (Stress)`: `2x` base half-spread per leg + full commissions/fees.

## 6. Sample Plan, Pre-Registered Primary Spec & GO / NO-GO Gates

### Sample Plan (Chronological 50/50 IS/OOS Split)

- **SPX (Primary Arm):** **300 continuous full-session trading days** ending `2026-12-11` (~14.5 months, `2025-10` through `2026-12-11`; **150 IS / 150 OOS**, yielding ~75 OOS qualifying trades under Top-50%).
- **QQQ (Secondary ETF Arm):** **150 continuous full-session trading days** ending `2026-12-11` (**75 IS / 75 OOS**; separate arm, never pooled).
- **XSP (Secondary Mini-Index Arm):** **100 continuous full-session trading days** ending `2026-12-11` (**50 IS / 50 OOS**; separate arm).
- **Calendar & DST handling:** Reuse `services/research/strategies/imom/data.py` (`is_closed`, `is_early_close`) plus dynamic full-session verification (requiring both `15:05 ET` and `15:45 ET` valid snapshots/bars, automatically excluding NYSE holidays and half-days without hardcoding guessed dates). All timestamps convert via `zoneinfo.ZoneInfo("America/New_York")` so EDT/EST transitions (including `2026-11-01`) remain exact.

### Single Pre-Registered Primary Specification for GO / NO-GO

To eliminate multiple-testing bias across exploratory cells, **exactly ONE specification governs the formal GO / NO-GO verdict**:
> **Primary Spec:** `SPX` · `exposure_base = "combined"` (OI + Intraday Volume) · `sign_mode = "wing_opposing"` · `filter = "top50_concentration"` · **Candidate 1 (`10-pt` CHEX Iron Condor)** · `exit = 15:45 ET` · `cost = 1x Base Realistic`.

All other cells (OI-only, Volume-only, All Sessions, Top-33%, `20-pt` wings, Candidate 2A vs 2-leg controls, QQQ, XSP, `16:00 ET` cash settlement) are reported transparently as **secondary diagnostics**.

### Explicit Pass/Fail Gates (ALL of G1–G5 Must Pass on OOS for GO)

| Gate | Exact Predicate (Primary Spec on OOS) |
| --- | --- |
| **G1. Statistically Significant +EV** | `OOS mean net P&L > $0` **AND** fixed-seed bootstrap 95% CI lower bound `> $0` (`B = 5000`, `seed = 20261212`, stationary/i.i.d. daily resampling). Report t-stat and annualized Sharpe (`mean / std * sqrt(252 * qual_rate)`) as diagnostics only. |
| **G2. Alpha Over All 3 Controls** | `OOS Net EV(CHEX) - OOS Net EV(Ctrl) > $0` against **all three** controls (Ctrl A Centered, Ctrl B IV-Band, Ctrl C GEX-Only) AND paired bootstrap 95% CI lower bound `> $0` vs Ctrl A; report McNemar exact p-value on terminal containment vs Ctrl A. |
| **G3. Cost Survival** | `OOS Net EV > $0` at `2x` stress slippage (no escape clause). |
| **G4. Exposure Robustness** | `OOS Net EV > $0` on at least **2 of 3** exposure bases (`oi`, `volume`, `combined`) including `combined`, AND IS and OOS mean net EV share positive sign on `combined`. |
| **G5. Tail-Loss & Drawdown Cap** | Worst single-trade loss `<= $2,000` (`2.0%` of fixed `$100,000` reference NLV) AND OOS simple max drawdown `< $10,000` (`10.0%` of fixed `$100,000` NLV). |
| **G6. Live Telemetry Audit** | All verified gaps in Vertex live charm modules mapped to `ZERO_DTE_GATES` (`Z01`–`Z08`) and included in the report's Pathway to Live. |

**Verdict Rule:** If **any** of G1–G5 fails on the Primary Spec OOS, the verdict is **NO-GO**.

## 7. Alternatives Considered

1. **Paid historical OPRA tick/quote archive (e.g., Databento/ThetaData) vs QuantData BS-reconstructed mids:** Rejected for this study because Vertex has no existing Databento/ThetaData entitlement, whereas QuantData is already embedded and calibrated to `$0.0045` MAE against real IBKR SPY 0DTE quotes. Paid OPRA tick replay is recorded as a required pre-live gate if the verdict is GO.
2. **Earlier entry windows (`13:00–14:30 ET`) vs `15:05 ET`:** Deferred to stay faithful to DeLorenzo (2023) Table 3 and the owner's reel request without data-mining entry times.
3. **Long-gamma breakout / futures mean-reversion vs Defined-risk short-vol options:** Futures are disallowed by Vertex's options-only rule (2026-12-10) and failed `@hedgeorsink`'s path-risk test (`159/258` stop-outs); defined-risk options test the exact thesis cleanly.
4. **Postgres storage vs local gitignored SQLite cache:** Local SQLite cache (`~/.local/share/vertex/chex-backtest-cache/cache.sqlite`) avoids adding schema migrations for an exploratory research study while honoring `AGENTS.md` Rule 13 (zero JSON data files in repo/runtime).

## 8. Risks & Mitigations

| Risk | Severity | Mitigation |
| --- | --- | --- |
| **QuantData shared account quota contention (`240 req/min`)** with QuantVPS `market-watch-bot` and `vertex-web` | High | Run backfill strictly off-hours (Saturday/outside RTH), pace at `>= 1.25 s` (`<= 48 req/min`), respect HTTP `429 Retry-After`, and implement the falling-counter `X-RateLimit-Remaining < 60` yield from `quantdata-client.ts`. |
| **Unsigned OI/Volume proxy vs true signed dealer inventory** | High | Explicitly label proxy limitation; test all 3 exposure bases; require Cboe signed Open-Close validation before any live promotion. |
| **QuantData BS mid pricing error on wide/breached SPX legs** | Medium | Enforce real Cboe tick increments, `1.5x` exit spread widening on breached legs, `2x` stress test, and exclude missing-IV wings (no ATM fallback). |
| **Unverified QuantData historical retention/redistribution rights** | Medium | Store raw captures strictly in local gitignored `~/.local/share/vertex/chex-backtest-cache/` (`0600`), never commit raw vendor data to the public repo (`vertex-research-public`). |
| **Public-repo leakage (`public-names` CI gate)** | High | Keep real `*.ts.net` hostnames, Discord server IDs, and API keys completely out of all tracked files and commit messages. |

---

## Detailed Implementation Plan

### Repository File Allowlist (Created / Modified)

| Action | Repo-Relative Path | Purpose |
| --- | --- | --- |
| **Create** | `docs/vertex-rebuild/designs/vertex-backtest-0dte-charm-dg28uofscyw/{design.md,before-after.svg,study-architecture.svg,*_report.md}` | Pre-registration design doc, dark SVG infographics, and EGM review/resolution artifacts |
| **Create** | `services/research/strategies/chex_0dte_backtest.py` | Pure Python 3.12 stdlib analytical & backtest engine (zero network/disk I/O; reuses `strategies.qc_ports.options`, `strategies.noise_band_futures_run`) |
| **Create** | `services/research/tests/test_chex_0dte_backtest.py` | Deterministic offline unit tests (stdlib + pytest) covering math, walls, controls, sizing, cost monotonicity, DST clock, gates, and fetcher cache/redaction helpers |
| **Modify** | `services/research/tests/ci-suites.txt` | Register `services/research/tests/test_chex_0dte_backtest.py` so `scripts/ci/research-python.sh` runs it in CI |
| **Create** | `research/backtests/chex-0dte/fetch_and_run.py` | Thin off-hours QuantData fetcher + SQLite cache (`~/.local/share/vertex/chex-backtest-cache/cache.sqlite`) + study runner (uses `strategies.imom.data` calendar and `QUANTDATA_API_KEY` from env or explicit `--env-file`) |
| **Create** | `research/backtests/chex-0dte/build_report.py` | Pure stdlib dark SVG chart and mobile Markdown report generator for `report-page` |
| **Create** | `research/backtests/chex-0dte/README.md` | Reproducible run instructions, methodology summary, live-telemetry audit mapped to `ZERO_DTE_GATES`, and final GO/NO-GO findings |

*(External untracked outputs outside the repo: SQLite cache at `~/.local/share/vertex/chex-backtest-cache/cache.sqlite` and dark mobile HTML report at `~/Documents/reports/web/vertex-0dte-charm-dg28uofscyw/` served at `https://<host>.example-tailnet.ts.net/reports/vertex-0dte-charm-dg28uofscyw/`.)*

### Exact Data Contracts (`services/research/strategies/chex_0dte_backtest.py`)

```python
Right = Literal["CALL", "PUT"]
ExposureBase = Literal["oi", "volume", "combined"]
SignMode = Literal["wing_opposing", "vertex_dealer"]
ExitMode = Literal["1545_et", "1600_et"]
CostLevel = Literal["0x", "1x", "2x"]

@dataclass(frozen=True)
class StrikeQuote:
    strike: float
    call_iv: float | None  # decimal in (0, 5.0]
    put_iv: float | None
    call_oi: int
    put_oi: int
    call_vol: int
    put_vol: int

@dataclass(frozen=True)
class SessionSnapshot:
    symbol: Literal["SPX", "QQQ", "XSP"]
    day: str  # YYYY-MM-DD (America/New_York)
    spot_1505: float
    spot_1545: float
    spot_1600: float | None
    atm_iv_1505: float
    chain_1505: tuple[StrikeQuote, ...]
    chain_1545: tuple[StrikeQuote, ...]
    high_1506_1545: float | None
    low_1506_1545: float | None
    high_1506_1600: float | None
    low_1506_1600: float | None

@dataclass(frozen=True)
class StudyConfig:
    symbol: Literal["SPX", "QQQ", "XSP"]
    wing_width: float
    strike_step: float
    exposure_base: ExposureBase = "combined"
    sign_mode: SignMode = "wing_opposing"
    exit_mode: ExitMode = "1545_et"
    cost_level: CostLevel = "1x"
    signal_minutes_to_close: float = 55.0
    reference_nlv: float = 100_000.0
    max_loss_pct_nlv: float = 0.02
    bootstrap_iters: int = 5000
    bootstrap_seed: int = 20261212
```

- **Invalid inputs:** `bs_price`, `bs_gamma`, and `bs_charm_per_day` raise `ValueError` on `spot <= 0`, `strike <= 0`, `iv <= 0`, or `years <= 0`. `evaluate_session_structures` rejects `exit_mode == "1600_et"` for `symbol == "QQQ"` (`ValueError`).
- **Module invocation:** Always run from `services/research` or with `PYTHONPATH=services/research python research/backtests/chex-0dte/fetch_and_run.py ...` (matching `services/research/pyproject.toml`).

### Phased Execution Plan

- **Phase 1 — Pure Engine & Unit Tests (Buildable/Testable Checkpoint):**
  1. Implement `services/research/strategies/chex_0dte_backtest.py` (reusing `norm_cdf`/`bs_price` from `strategies.qc_ports.options`, `bootstrap_ci`/`max_drawdown_usd` from `strategies.noise_band_futures_run`, and adding `bs_gamma`, `bs_charm_per_day`, wall selection, 4-leg and 2-leg structure/control pricers, tick-accurate cost model, and IS/OOS gate evaluator).
  2. Implement `services/research/tests/test_chex_0dte_backtest.py` covering BS parity/signs, EDT/EST `17:00 ET` clock conversion, wing-opposing vs vertex-dealer sign proof, dimensionless concentration zero-lookahead IS→OOS split, `16:00 ET` QQQ guard, missing-IV & non-positive-credit exclusion, cost monotonicity (`0x >= 1x >= 2x`), `<= 2% NLV` sizing, paired 2-leg controls, deterministic bootstrap seed, and GO/NO-GO gate verdicts.
  3. Register `services/research/tests/test_chex_0dte_backtest.py` in `services/research/tests/ci-suites.txt` and verify with `VERTEX_RESEARCH_PYTHON="$(uv python find 3.12)" bash scripts/ci/research-python.sh`.
- **Phase 2 — Fetcher, SQLite Cache & Historical Run:**
  1. Implement `research/backtests/chex-0dte/fetch_and_run.py` with flags `--symbols SPX QQQ XSP`, `--spx-days 300`, `--qqq-days 150`, `--xsp-days 100`, `--cache-db ~/.local/share/vertex/chex-backtest-cache/cache.sqlite`, `--env-file`, `--offline`, `--out-file /tmp/chex-0dte-results.out`, plus `research/backtests/chex-0dte/build_report.py` (`--results`, `--out-dir`).
  2. Enforce `1.25 s` spacing, `429 Retry-After`, falling-counter `X-RateLimit-Remaining < 60` yield, zero key logging, and `outside_repository` cache path guard.
  3. Run the off-hours historical fetch and full IS/OOS backtest across 300 SPX, 150 QQQ, and 100 XSP sessions (with `fm beat` heartbeats every 10–15 min).
- **Phase 3 — Live-Telemetry Audit, Report, Review & PR:**
  1. Document exact live-telemetry gaps mapped to `ZERO_DTE_GATES` (`Z01`–`Z08`) across `gex-context.ts` (`gammaModel` skips 0DTE, scalar `netCharm`), `greek-heatmap-engine.ts` (`0.5`-day 0DTE floor, OI-only charm, `MAX_HEATMAP_STRIKES = 25`, `+C/-P` sign), `options-analytics.ts` (`CHAIN_TTL_MS = 300_000`), `contracts/options-analytics.ts`, and `view-model.ts` (already has `"0dte"` scope, lacks `K > spot` / `K < spot` wall constraint).
  2. Build dark mobile-friendly HTML report via `report-page` at `~/Documents/reports/web/vertex-0dte-charm-dg28uofscyw/` with dark charts and verify visually via headless Chrome.
  3. Run `bun run verify:prepush`, `VERTEX_RESEARCH_PYTHON="$(uv python find 3.12)" bash scripts/ci/research-python.sh`, fresh-context code-diff review on HEAD, open PR with `pr-visual` dark graphic at top and `Card: vertex-backtest-0dte-charm-dg28uofscyw` + `Agent review: <40-char SHA>`, verify CI green, merge with `scripts/merge-pr`, and file `fm receipt`.
