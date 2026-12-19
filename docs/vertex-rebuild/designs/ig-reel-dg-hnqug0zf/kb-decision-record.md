# KB Decision Record: Calls vs Call Spreads Selector and 5-Factor Conviction Gate

- **Card:** `vertex-ig-reel-dg-hnqug0zf`
- **Date:** 2026-12-18
- **Host:** `omarchy-rig` (`127.0.0.1:8787`)
- **Scope:** Research-only strategy selection and conviction filtering for bullish options trades (Python Gamma selector + strategy spec; TypeScript API evaluator deferred per EGM `egm-zoom-out` review until an oRPC/UI consumer exists). No live orders, no paper orders, no arming, no broker changes, and no risk-setting changes.
- **Rule:** Method questions of trading research jobs go to the trading knowledge bases, not to the owner (owner decision 2026-11-14, owner Discord message (private)). A knowledge-base answer is research input. It never authorizes a trade.

## Neutral Research Question Sent

Sent unchanged on 2026-12-18 to four trading knowledge-base agents on `kb-chat` (`127.0.0.1:8787`, channel `trading`), plus queried directly against `~/Github/knowledge-bases/trading/_master-rules/rules.jsonl`:

```text
Neutral research methodology question (no orders, no account data, no risk-setting changes).
We are designing a deterministic options structure selector and conviction gate for bullish directional trades choosing among: (1) single long call, (2) vertical call debit spread, and (3) deep ITM call stock replacement (under an options-only, defined-risk, hard 2% max-loss, no-shares-ever framework that also excludes selling any short option leg on 3x leveraged ETFs or during earnings week).

Using only your own knowledge base, what concrete thresholds, decision rules, or caveats does your archive support for:
1. Deciding long call vs call debit spread based on: (a) IV Rank (IVR), (b) realized volatility vs implied volatility (RV vs IV), (c) expected move speed (fast short move vs slow gradual move), (d) overhead resistance strike capping, and (e) call skew (rich OTM call IV vs fair ATM IV).
2. Debit-to-width ceiling on a vertical call debit spread (specifically: should debit >= 50% of strike width be rejected or capped at 50% vs 55%?).
3. Deep ITM call stock replacement delta target and DTE floor (e.g. 0.80 vs 0.85 vs 0.90-0.95+ delta).
4. Stronger-conviction pre-trade filter combining: IV rank, expected move (breakeven distance relative to 1-sigma expected move), delta (and breakeven-delta POP proxy), theta drag (daily theta vs debit/premium), and breakeven analysis.

Please cite specific sources/rules from your KB, and say explicitly where your KB does not cover a parameter.
```

## Live `kb-chat` Consultation Log (2026-12-18)

| Agent | Thread ID | Elapsed | Key Sourced Takeaways | Explicit Gaps Noted by Agent |
| --- | --- | --- | --- | --- |
| `define-your-risk-instagram` | `c7001d2b-7c54-42aa-a6c5-dfd573a5cce5` | 55.5 s | View -> dollar max loss -> structure (`De4151GNHfD`); compare IV vs RV before choosing (`corpus.md`, `DeKRMU6tHCl`); debit call spread on IV spike (`Dd9HpkJxYXT`); deep ITM stock replacement at **95 delta** and ~1 year DTE (`Dga2yLStOTd`, `DgIh8Alt6Bt`), sized by option leverage/lambda (`DU6VUHKCTgU`); expected move is a price, check EV & asymmetry, not POP alone (`DfunC1utXeW`, `DehXGlcxEOT`); call spread POP approximated by breakeven delta (`define-your-risk-instagram:indicator:4`). | No numeric IVR cutoff, debit-to-width cap, breakeven/sigma ratio, or daily theta/debit ratio. Notes our short-leg exclusion rule disables spreads on 3x ETFs and earnings week. |
| `inthemoneyadam` | `23132388-7945-482d-b62a-78c3d47ffcda` | 52.7 s | Clear **IV Rank split at 50** (`LmqbVg9zqjQ`, `1BbvTxhJYL4`: IVR < 50 buy debit, >= 50 high IV); short leg offsets vega crush (`v846B7hs9xg`); OTM long calls need a fast move because theta + high breakeven hurt (`9l0O0UwR-es`); theta accelerates inside **30-45 DTE** (`LmqbVg9zqjQ`); deep ITM delta **0.70-0.95** (0.80 frequent, 0.95 LEAPS example `95suqaJcFtU`), DTE >= 3 months to ~1 year; pin risk caveat near expiry (`l2fRmlCOSqo`). | No numeric RV/IV ratio, call skew threshold, debit-to-width ceiling, POP cutoff, or theta/debit ratio. |
| `breadth-gamma-iv` | `ca7c13df-e0b2-4c4c-819e-53ed6e5e3b8f` | 35.6 s | When `VIX/VIX3M > 1.0` (backwardation), single-leg front calls pay peak IV and suffer IV crush; use a debit spread to cut net vega and lower breakeven (`inverted-iv.md`); in positive gamma, RV compresses and prices pin, favoring debit spreads aimed at nearby strikes (`dealer-gamma.md`); avoid catching falling knives during unconfirmed washouts (`breadth-washouts.md`). | Regime KB; no numeric IVR, RV/IV, debit-to-width, stock-replacement delta, or theta ratios. |
| `nicholas-crown` | `ce440daa-a7d9-4d24-977d-c47d9302a4ae` | 76.3 s | Live bullish spreads cluster around **33-36% of strike width** (`2026-08-17`, `2026-08-31`, `2026-06-29` letters — well below 50%); GLD breakeven at **0.68 sigma** ("very reachable", `2026-06-01` email); IV >> RV warns against buying naked options (`2026-05-18` TLT email), while cheap IV vs RV supports long optionality (`2026-08-17` QQQ letter); place short call strikes at structural resistance (`2026-06-08`, `2026-06-01`); rich OTM call skew is a caution flag against naked OTM calls (`2026-05-18`, `2026-08-31`); avoid entering into earnings/CPI (`2026-05-11`, `2026-07-20`). | No fixed numeric IVR, debit-to-width rule, deep ITM delta, or daily theta/debit ratio. |

## Additional Master-Rule Citations (`_master-rules/rules.jsonl`)

- `josholdmixon-instagram:entry:3`: If realized volatility exceeds implied volatility, options price too little movement (favors buying long calls).
- `define-your-risk-instagram:entry:1`: Do not sell options (net-short-vol structures such as credit spreads or strangles) when implied vol is at or below realized vol; for bullish debit structures, explicit conflict precedence keeps `RV > IV` overriding `move_pace == "slow"` while vol-rich/resistance/skew overrides log `warning_spread_sold_vol_below_rv`.
- `nicholas-crown:options_structure:2`: Place short call-spread strikes at resistance points and require a fair price.
- `worldclassedge-creators:options_structure:1` (Imre Gams): In a trend with a clear target, use a vertical call spread since capping upside at the target costs little.
- `define-your-risk-instagram:options_structure:6`: Replace core stock holdings with ~95-delta calls (also cited in owner no-shares-ever decision, 2026-12-10).
- `bridgingcycles-instagram:options_structure:7`: Prefer longer-dated high-delta calls for stock replacement so early daily theta decay stays low.

## Method and Parameter Decisions

Basis codes: `O` = Owner hard rule, `R` = Reel `Dg-hNqug0ZF` / Comment `@iamarjunk26`, `K` = Trading KB / master rule, `A` = Vertex research default frozen before historical backtesting.

| # | Parameter / Rule | Frozen Decision | Basis | Why |
| --- | --- | --- | --- | --- |
| 1 | IV Rank spread threshold | `IVR >= 50` (0.50) routes bullish entries to `call_debit_spread` when `selection_context` / `CallVsSpreadConfig` is active (was `0.60`); `IVR < 35` marks strong low-IV zone. | `K` (`inthemoneyadam`), `A` (`docs/specs/research/5etf-core-options-funnel.md`) | Aligns selector with `inthemoneyadam`'s 50 IVR split and Vertex's 5-ETF funnel zones while keeping legacy `0.35` / `0.74` selector tests unchanged. |
| 2 | RV vs IV signal | `RV > IV` (`rv / iv > 1.0`, volatility underpriced) supports `long_call` and overrides `move_pace == "slow"`; `IV / RV >= 1.25` warns against single long calls and favors `call_debit_spread`. | `R` (Reel), `K` (`josholdmixon-instagram:entry:3`, `define-your-risk-instagram`, `nicholas-crown`), `A` (`1.25` ratio default) | Captures the reel's "realized vol above implied" rule and Crown's TLT warning against paying inflated IV over RV. |
| 3 | Move pace & resistance capping | `move_pace == "slow"` or overhead resistance within `(long_strike, spot + 2 * expected_move]` (fallback `(long_strike, 1.25 * spot]`) routes to `call_debit_spread` and anchors the short call strike closest to resistance (ties break lower). `move_pace == "fast"` with low IVR routes to `long_call`. | `R` (Reel), `K` (`nicholas-crown:options_structure:2`, `worldclassedge-creators:options_structure:1`), `A` (`2.0x EM` / `1.25x` bounds) | Implements both "slow gradual move" and "sell the resistance level" deterministically using existing `MarketStructureSnapshot.resistance_levels`. |
| 4 | Call skew ("fair ATM, rich OTM") | `skew_label == "call_skew"` OR top candidate spread has `short_leg.iv - long_leg.iv >= 0.03` (3 vol points richer OTM) routes to `call_debit_spread`. | `R` (Reel), `K` (`nicholas-crown` 2026-05-18/08-31), `A` (`0.03` IV spread default) | Uses already-present `VolatilitySnapshot.skew_label` and per-leg `implied_volatility` without fabricating data. |
| 5 | Debit-to-width ceiling | Reject any debit vertical with `debit / width >= 0.50` (strict `< 0.50`, guaranteeing `> 1.0:1` max reward-to-risk before costs). | `R` (Reel: "50% of width -> rethink it"), `K` (`nicholas-crown` 33-36% live spreads), `A` | Closes the gap where `_build_debit_spread` previously accepted up to 99.9% of strike width. |
| 6 | Deep ITM stock replacement | Dedicated `stock_replacement` mode selects a single long call targeting **0.95 delta** within `[0.85, 0.99]`, `DTE >= 90` (LEAPS `>= 365` supported), enforcing no-shares-ever and 2% max-loss / 6% LEAPS (2% short-dated) premium caps. | `O` (2026-12-10 no-shares-ever, ~95Δ ref), `R` (Reel 0.97Δ card), `K` (`define-your-risk-instagram` 95Δ, `inthemoneyadam` 0.80-0.95Δ, `bridgingcycles`) | Replaces stock exposure cleanly without shares while keeping single-entry max loss `<= 2% NLV`. |
| 7 | Options-selling exclusions | Block ANY structure containing a short option leg (including `call_debit_spread`) when ticker is a 3x leveraged ETF (`SOXL`, `TQQQ`, `SQQQ`, etc.), within earnings week (`<= 7` calendar days or `"earnings"` in `event_risk`), or flagged `hold_through_30pct_drawdown = False`. Fall back to `long_call` if eligible, else reject cleanly. | `O` (2026-12-12 options selling exclusions) | Strictly honors "never sell options (credit spreads, CSPs, wheel, or any short-option leg)" on excluded tickers/windows. |
| 8 | 5-factor stronger-conviction gate (`@iamarjunk26`) | Evaluates and records all 5 factors: (1) **IVR & RV/IV alignment**, (2) **Expected Move** (`breakeven_sigma = (breakeven - spot) / expected_move <= 1.00`, strong `<= 0.75` per Crown's `0.68σ`), (3) **Delta & BE POP proxy** (`long_call Δ >= 0.40`, `spread long Δ >= 0.40` & `net Δ > 0`, `deep_itm_call Δ 0.85-0.99`, `BE POP proxy >= 0.30`), (4) **Theta drag** (`daily abs(theta) / debit <= 2.5%`, `<= 3.0%` fast single call, strong `<= 1.5%`, plus non-blocking warning when `DTE < 30` per `inthemoneyadam`), and (5) **Breakeven analysis** (`breakeven`, `% move needed`, spread-vs-call breakeven improvement). | `R` (`@iamarjunk26`), `K` (`nicholas-crown` 0.68σ, `define-your-risk-instagram:indicator:4`, `inthemoneyadam` 30-45 DTE theta), `A` | Deterministic, inspectable conviction scorecard; optional fail-closed gating without breaking legacy selector callers. |

## Pathway to Proving the Strategy (Historical-Data-Only Checks)

- **Checks completed in this job:** Deterministic Python unit tests (`pytest` + `ci-suites.txt` completeness), `verify:prepush`, fresh-context agent review, and hosted GitHub CI green.
- **Historical-data-only validation still required before any paper/live use:**
  1. Run a historical option-chain backtest comparing (a) baseline `IVR >= 60%` selector vs (b) reel + 5-factor conviction selector across liquid non-3x names (outside earnings weeks) under Vertex's `allocation.py` promotion gates (`G3`: >= 30 trades; `G4`: full & 40% OOS Sharpe >= 0.50; `G5`: DSR >= 0.95 over full permanent trial count — every threshold tuning increments `N`; `G6`: MC P(profit) >= 0.80 & p5 DD >= -35%; `G7`: MaxDD >= -25% & Sharpe > always-on baseline; `G8`: `2x` transaction-cost stress).
  2. Never park multi-month forward-collection wait cards (owner 2026-12-06 rule: historical-data-only checks).
  3. Live/paper order routing, arming, and risk limits remain untouched and require explicit owner approval.
