# KB Decision Record: 5-ETF Core Universe and 4-Step Options Selection Funnel

- **Card:** `vertex-5etf-core-funnel-spec`
- **Date:** 2026-12-01
- **Scope:** Research specification only ([5etf-core-options-funnel.md](../../../specs/research/5etf-core-options-funnel.md)). No live orders, no paper orders, no arming, no broker changes, and no risk-setting changes.
- **Rule:** Method questions of trading research jobs go to the trading knowledge bases, not to the owner (owner decision 2026-11-14, owner Discord message (private)). A knowledge-base answer is research input. It never authorizes a trade.

## Neutral Method Question

Sent unchanged to seven trading knowledge-base agents of the local `kb-chat` service on the research host (`127.0.0.1:8787`, channel `Vertex Research`):

```text
Neutral research question. We are designing a defined-risk options selection funnel on a 5-ETF universe (SPY, QQQ, TLT, GLD, SMH) with four sequential gates: (1) option liquidity gate, (2) macro regime filter, (3) volatility-structure selector choosing between long calendars/diagonals vs directional debit spreads, and (4) risk and portfolio-heat cap (per-position max loss <= 2% NLV, 6% LEAPS / 2% shorter per-name premium cap). Using only your own knowledge base, what concrete thresholds or rules does your archive cover for: (a) option liquidity (bid-ask spread %, open interest, volume), (b) macro regime classification across equities, semiconductors, Treasuries, and gold, (c) IV rank/percentile and IV term structure to pick calendars/diagonals vs directional debit spreads plus DTE and strike/delta windows for each, (d) correlation clustering (SPY/QQQ/SMH) and portfolio heat caps, and (e) backtest/paper validation gates? For each item your knowledge base does not cover, write "not covered". Do not argue a side. Answer in at most 260 words with exact source citations (file or post id).
```

## Live `kb-chat` Consultation Log (2026-12-01)

All seven agents were queried via `POST /api/channels/<channel>/threads` and `POST /agui` on 2026-12-01.

| Agent handle | Domain | Thread ID | Result | Detail |
| --- | --- | --- | --- | --- |
| `define-your-risk-instagram` | Options | `3efbd052-4666-41df-953c-54ec1a6ee737` | `RUN_ERROR` (`MODEL_USAGE_LIMIT`) | Anthropic subscription quota exhausted across configured accounts as of 2026-12-01; no fallback attempted by `kb-chat`. |
| `inthemoneyadam` | Options | `c5150b16-843f-4a2e-841c-fb9f404ba1ce` | `RUN_ERROR` (`MODEL_USAGE_LIMIT`) | Same quota exhaustion state on `kb-chat` backend. |
| `breadth-gamma-iv` | Options / Vol | `170b779a-391f-4485-aeb1-f28ccfa207c4` | `RUN_ERROR` (`MODEL_USAGE_LIMIT`) | Same quota exhaustion state on `kb-chat` backend. |
| `quantfinancetogo` | Quant | `7574c217-391f-4729-aeb1-c5cfaa80d3cf` | `RUN_ERROR` (`MODEL_USAGE_LIMIT`) | Same quota exhaustion state on `kb-chat` backend. |
| `deepedgeintelligence` | Macro | `28914dc6-ab35-44f4-b16a-520913863a27` | `RUN_ERROR` (`MODEL_USAGE_LIMIT`) | Same quota exhaustion state on `kb-chat` backend. |
| `kwaant` | Quant validation | `cb7ad432-6d95-44b1-93b5-cab4c69eb220` | HTTP 403 | Cloud inference blocked (`excluded or unapproved knowledge origin`). |
| `jay-medrow` | Macro / Rates | `fcb1e447-caee-493c-aaa2-e46314fa6fd5` | HTTP 403 | Cloud inference blocked (`excluded or unapproved knowledge origin`). |

Because `kb-chat` inference could not complete while the subscription quota was at 100%, the exact underlying local trading knowledge-base archives and the master rule list (`trading/_master-rules/rules.jsonl`, 2,933 records, read 2026-12-01) were inspected directly on the research host. Every parameter below cites the exact primary-source file, post ID, or master-rule record ID.

## Direct Archive and Master-Rule Findings

### Options and Volatility Archives

| Source | Coverage | Key Rules and Citations |
| --- | --- | --- |
| `breadth-gamma-iv` | Volatility term structure, washouts, options form | `inverted-iv.md` and `breadth-gamma-iv:regime:5`: `VIX/VIX3M > 1.00` marks inverted (stressed) term structure; `> 1.10-1.20` marks severe stress. `breadth-gamma-iv:options_structure:4`: avoid buying front-month single-leg calls or puts when `VIX/VIX3M > 1.0`. `breadth-gamma-iv:options_structure:2`: after confirmed washout/stabilization, prefer call debit spreads or 60-90 DTE structures over single long calls. `breadth-gamma-iv:regime:8`: breadth thrust + zero-gamma reclaim + `VIX/VIX3M < 1.0` signals recovery. Liquidity and heat caps: not covered. |
| `inthemoneyadam` | IV rank/percentile, LEAPS, PMCC diagonals, limit orders | `concepts/valuation.md` (`LmqbVg9zqjQ` 14:08, `6sAgqRWTQyQ` 18:43) and `inthemoneyadam:entry:3`: buy options when IV rank/percentile `< 50`; sell options when `> 50`. `inthemoneyadam:options_structure:7`: diagonal/PMCC uses long call near `0.70` delta at least 3 months out and short call near `0.30` delta at 30-45 DTE. `concepts/entries-exits.md` (`wILuP8g44pc` 02:42:58, `6fCXMuwFVCo` 20:09, `zeiCLr5cH7o` 13:11): prefer deep ITM LEAPS (`~0.85` delta, `1.5` years out), roll at ~3 months before expiry, never pay the ask (use limit orders near mid). `concepts/market-view.md` (`HKgJn3I26_g` 02:50): lower rates favor semiconductors (`SOXX`/`SMH`); no rate cuts is a headwind. Liquidity thresholds and correlation caps: not covered. |
| `define-your-risk-instagram` | Defined risk, debit spreads, calendars/diagonals, opposing view | `notes.md` (`Da5k4GCupsY`, `DbtCAxXOya4`): put max loss first; options reshape a prior view rather than creating edge by themselves; compare IV vs RV. `define-your-risk-instagram:options_structure:2`: if bullish while IV is high, use a call debit spread or sell a put spread. `define-your-risk-instagram:options_structure:7`: for PMCC diagonals buy `95+` delta LEAPS, not `70` delta, to avoid a short-gamma / negative-delta trap. `define-your-risk-instagram:options_structure:12,14`: use IV term structure to select expirations for calendars/diagonals (`DbY5IZqNwNh`). `define-your-risk-instagram:options_structure:15` (opposing view): favor trades winning in 4 of 5 scenarios; avoid calendars, condors, and butterflies that win in 3 of 5. `define-your-risk-instagram:entry:5`: work call spread limit orders near mid. `define-your-risk-instagram:risk:3`: never treat a stop-loss as max downside; plan for 100% loss of debit on gaps. |
| `spreadstrader` (via `_master-rules`) | Calendar DTE ratios and event crush | `spreadstrader:options_structure:2`: set long leg DTE at about `2x` short leg DTE. `spreadstrader:risk:2`: an earnings calendar's max profit shrinks after the event when IV falls on both legs. Note: Vertex's modeled backtest ([long-calendar-spread.md](../../../specs/strategies/long-calendar-spread.md)) returned `FAIL` across its 4-ETF test set (`SPY`, `QQQ`, `TQQQ`, `SOXL`); only Config C (100/200 DTE, 0.30 delta) passed on `SPY` and `QQQ`. |
| `trading-fraternity`, `ericnomics`, `skydweller` | Fill discipline and event IV | `trading-fraternity:entry:3`: place limit orders near mark/mid. `skydweller:time_filter:3`: IV builds before CPI/FOMC/NFP/OPEX and crushes after. `trading-verrillo-aleks:sizing:7` and `skydweller:sizing:3`: reduce size when volatility is high or VIX term structure is inverted. |

### Quant and Portfolio Validation Archives

| Source | Coverage | Key Rules and Citations |
| --- | --- | --- |
| `quantfinancetogo` | Volatility-parity weighting | `quantfinancetogo:sizing:5`: weight asset classes so each contributes an equal share of total risk (simplest form: inverse-volatility weights), rather than letting equities dominate ~90% of portfolio risk. |
| `vince-quant` | Covariance shrinkage, fat tails, volatility targeting | `concepts/fat-tails-and-volatility.md` (`DVg-Q12DMvH`): equity returns are fat-tailed (Student-t `nu ~ 3-5`); Gaussian risk models understate tail VaR. `concepts/risk-kelly-sizing.md` (`DdFmUN2IbWE`, `DV4clzMDF8d`): fractional Kelly and volatility targeting (doubling forecast vol halves position size). `vince-quant:risk:6`: shrink and eigenvalue-clip covariance matrices before portfolio construction because raw sample correlations are noisy. |
| `kwaant` | Backtest validation | `concepts/` (`DfTpfgYP6Ew` and validation notes): require walk-forward / out-of-sample tests, deflated or probabilistic Sharpe, Monte Carlo drawdown checks, and realistic spreads/commissions before trusting any backtest. |

### Macro and Cross-Asset Archives

| Source | Coverage | Key Rules and Citations |
| --- | --- | --- |
| `jay-medrow` | Growth/inflation regimes, yield curve, TLT and GLD | `concepts/market-regime-macro.md` (`CXbZJFjsOjQ`, `DWUfeQ3AncP`, `DWNBsEMAvf3`, `DY0xkGXjP_r`, `DYf538DC4lY`): growth holding + falling inflation (Goldilocks) favors equities over bonds; falling growth + sticky inflation (stagflation / energy supply shock) hurts both stocks and bonds (`TLT` fails as an equity hedge) and favors gold (`GLD`). `concepts/rates-yield-curve.md` (`CyQAXeKoOap`, `C6U7oDIsyAS`, `DZQnul8igw8`): avoid long-duration bonds (`TLT`) in a bear steepener; a sharp drop in 2Y yields signals emergency cuts and recession. |
| `lifegoalinvestments` | Yield-curve recession timing | `lifegoalinvestments:regime:4`: un-inversion of the yield curve (not inversion alone) directly precedes recessions. |
| `nicholas-crown` | Gold drivers, SOX macro, relative strength, beta sizing | `nicholas-crown:indicator:2`: watch USD and 10Y yields when trading `GLD`. `nicholas-crown:indicator:3`: weight price leadership / 3M relative strength vs `SPY`. `nicholas-crown:sizing:4`: size higher-beta assets smaller than lower-beta assets. Repo port [nicholascrown-sox-macro-checklist.md](../../../specs/strategies/nicholascrown-sox-macro-checklist.md): `HYG/IEF` 20-session drop `> 2%` and 20-session 10Y yield jump `> 0.25` percentage points signal semiconductor macro headwinds. |
| `jan-smolen` | Gold policy exit | `jan-smolen:exit:1`: exit gold longs when the Fed begins talking about rate hikes. |
| `deepedgeintelligence` | Bond yields lead equities | `topic-map.md` (`ig-DctLNUosLe_`, `ig-DcoMHCSIYPX`): bond yields and money-market conditions lead equity positioning. |

## Method Decisions

Basis codes used in the spec: `O` = owner hard rule, `K` = trading KB / master rule, `R` = existing repository constant or study, `A` = Vertex research default fixed before the first backtest run.

| # | Question | Decision | Why | Sources |
| --- | --- | --- | --- | --- |
| 1 | What option liquidity thresholds gate Gate 1? | Hard reject if any leg has bid-ask spread `> 10%` of mid, `OI < 500`, daily contract volume `< 100`, `bid <= 0`, or quote age `> 60 s` (RTH). Track a tighter quality tier (`<= 5%` for `SPY`/`QQQ`, `<= 8%` for `TLT`/`GLD`/`SMH`). Limit `BAG` combo orders only. | No KB gives a single universal numeric liquidity cutoff. Reuses Vertex's documented pick-list limit (`10%` spread, `500` OI) and adds an explicit volume floor (`100`) and quote-age fail-closed check before the first run. | `docs/vertex-rebuild/pick-list-portfolio-construction.md`, `define-your-risk-instagram:entry:5`, `trading-fraternity:entry:3`, `arm_gate.py` |
| 2 | How does Gate 2 classify macro regimes for the 5 ETFs? | Deterministic 4-state daily classifier (`Goldilocks`, `Reflation / Sticky Inflation`, `Deflationary Slowdown`, `Systemic Stress`) using `VIX/VIX3M`, 20-day `HYG/IEF` return, 20-day `DGS10` & `DGS2` changes, `DGS10 - DGS2` slope, USD (`UUP`) + 10Y real yield (`DFII10`), and per-ETF `SMA50`/`SMA200`. | Captures `jay-medrow`'s warning that `TLT` loses its equity-hedge role in sticky inflation / bear steepeners, `breadth-gamma-iv`'s `1.00`/`1.10` term-structure stress thresholds, `nicholas-crown`'s credit/rate/USD checks, and avoids subjective narrative scores. | `jay-medrow/concepts/market-regime-macro.md`, `jay-medrow/concepts/rates-yield-curve.md`, `breadth-gamma-iv:regime:5`, `nicholascrown-sox-macro-checklist.md`, `nicholas-crown:indicator:2`, `lifegoalinvestments:regime:4` |
| 3 | What IVR and term-structure thresholds separate calendars/diagonals from directional debit spreads in Gate 3? | Three disjoint zones: (1) `IVR < 35` and `IV_far/IV_near <= 1.10` and `VIX/VIX3M < 1.00` allows calendars (neutral) or diagonals/debit verticals (directional); (2) `35 <= IVR <= 50` and `VIX/VIX3M < 1.00` uses directional debit verticals only; (3) `IVR > 50` or `VIX/VIX3M >= 1.00` uses capped debit verticals only (blocking bullish equity entries when `VIX/VIX3M >= 1.10`). | Honors `inthemoneyadam:entry:3` (`IVR 50` split), `define-your-risk-instagram:options_structure:2` (debit spreads in higher IV), `breadth-gamma-iv:options_structure:4` (no front-month single legs when inverted), and `long-calendar-spread.md` rule 4 (`IV_far/IV_near <= 1.10`). Stage A (verticals) works under `arm_gate.py` v3; Stage B (calendars/diagonals) stays research-only until real-chain validation and an owner policy v4 decision. | `inthemoneyadam:entry:3`, `define-your-risk-instagram:options_structure:2,12,15`, `breadth-gamma-iv:options_structure:2,4`, `long-calendar-spread.md`, `arm_gate.py:2381` |
| 4 | What DTE and strike/delta windows apply to each structure? | Debit verticals: `45-90 DTE` (target `60`), long `0.55` delta (`0.50-0.65`), short `0.30` delta (`0.25-0.35`), net debit `<= 55%` of width. Calendars (Stage B): Config A `30-45 / 60-90 DTE` ATM (`0.50` delta) and Config C parity `90-105 / 180-210 DTE` (`0.30` delta). Diagonals (Stage B): far leg `120-180 DTE` (or `>= 365 DTE` LEAPS) at `0.75-0.85` delta, near leg `30-45 DTE` at `0.25-0.35` delta, plus hard intrinsic-width `>= net_debit` rule (zero upside risk). | Reconciles the documented KB disagreement between `inthemoneyadam:options_structure:7` (`0.70` delta) and `define-your-risk-instagram:options_structure:7` (`95+` delta to prevent short-gamma/negative-delta trap) by enforcing zero upside risk and pre-registering both `0.75` and `0.85` delta in backtests. | `breadth-gamma-iv:options_structure:2`, `inthemoneyadam:options_structure:7`, `define-your-risk-instagram:options_structure:7`, `spreadstrader:options_structure:2`, `long-calendar-spread.md` |
| 5 | How does Gate 4 control correlation across `SPY`/`QQQ`/`SMH` and total portfolio heat? | Per-position max loss `<= 2.0% NLV` (hard owner rule), inverse-volatility scaled (`RV20_SPY / RV20_i`, floor `0.5%`), per-name premium cap `2.0%` shorter / `6.0%` LEAPS. Equity/Tech cluster (`{SPY, QQQ, SMH}` same direction) capped at `4.0% NLV`. Dynamic sign-adjusted 60-session rolling Pearson correlation (`sign_i * sign_j * corr_60d >= +0.50`, unmerge `< +0.40`) merges correlated or opposite-direction negatively correlated positions into a shared `4.0%` cluster cap (chosen over Ledoit-Wolf for a 5-ETF matrix after EGM review to preserve exact Python/TS parity). Total funnel heat `<= 8.0% NLV` (`<= 4.0% NLV` when `VIX/VIX3M >= 1.00`). | Prevents triple-counting equity/tech beta across `SPY`, `QQQ`, and `SMH` (`vince-quant:risk:6`, `quantfinancetogo:sizing:5`, `nicholas-crown:sizing:4`), adapts when stock-bond correlation flips positive in high inflation (`jay-medrow`), and halves heat in vol stress (`trading-verrillo-aleks:sizing:7`). | `vince-quant:risk:6`, `quantfinancetogo:sizing:5`, `nicholas-crown:sizing:4`, `trading-verrillo-aleks:sizing:7`, `jay-medrow/concepts/market-regime-macro.md`, owner rules 2026-10-22 & 2026-11-02 |
| 6 | How are the opposing views on calendars recorded? | Explicitly retained in the spec's Risks, Alternatives, and Stage A / Stage B split. | `define-your-risk-instagram:options_structure:15` warns calendars win in 3 of 5 scenarios, and Vertex's own modeled test ([long-calendar-spread.md](../../../specs/strategies/long-calendar-spread.md)) returned `FAIL`. Keeping Stage A (verticals) independent ensures Stage B calendars never block or dilute Stage A validation. | `define-your-risk-instagram:options_structure:15`, `docs/specs/strategies/long-calendar-spread.md` |

## Pathway to Proving the Strategy

### Existing Gate Checks in `vertex-research-public`

The repository already defines the quantitative promotion gate in `services/research/strategies/qc_ports/allocation.py` (`GATE`, `gate_checks`):

- `G3`: at least `30` closed trades.
- `G4`: full-window Sharpe `>= 0.50` AND out-of-sample Sharpe (last `40%` of bars) `>= 0.50`.
- `G5`: Deflated Sharpe Ratio (DSR) `>= 0.95` across the full trial count (every tested config/sensitivity counted permanently).
- `G6`: bootstrap Monte Carlo `P(profit) >= 0.80` and 5th-percentile drawdown `>= -35%`.
- `G7`: max drawdown `>= -25%` and Sharpe above the always-on baseline under the same owner exit rule.
- Stress checks (matching active market note `b947ef4a`): explicit regime stress performance across 2008, 2020, and 2022 inflation/rate-shock windows, with realistic bid-ask spread and commission costs and zero look-ahead.

### Evidence Still Missing Before Any Paper or Live Use

1. **Universe, macro, and IV data additions:** `TLT`, `SMH`, `VXTLT`, `HYG`, `IEF`, `UUP`, `DGS10`, `DGS2`, and `DFII10` are not yet in `services/research/strategies/qc_ports/data.py`, and `TLT`/`SMH` constants are not yet in `options.py`. Multi-tenor IV term data currently exists only for `SPY` (`VIX`, `VIX3M`, `VIX6M`).
2. **Real historical option-chain vendor (owner cost decision):** Validating Gate 1 liquidity, actual bid-ask half-spreads, ex-dividend early-assignment risk, and Stage B calendar/diagonal term skew requires point-in-time historical option chain data rather than Black-Scholes proxies alone.
3. **Stage A (verticals) backtest and paper forward proof:** Implement the 4-step funnel for directional debit verticals, pass all `allocation.py` `GATE` checks + stress windows, and pass a paper forward rehearsal (`deploy_rehearsal.py`) with fill-slippage tracking.
4. **Stage B (calendars/diagonals) engine and policy gate (owner decision):** `infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py:2381` currently refuses multi-expiry combos (`ORDER_POLICY = "options_only_defined_risk_v3"`). Stage B cannot leave research without (a) passing real-chain backtests against `GATE` and (b) explicit owner approval for an order-policy v4 extension.
5. **Owner arming decision:** No backtest, spec, or paper run authorizes live trading; arming remains an explicit owner action.
