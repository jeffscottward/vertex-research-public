# Stage 6: Comprehension Test Report (`egm-comprehension`)

## What this proposes

This document proposes an offline, historical backtest study to test whether a defined-risk 0DTE options strategy based on 15:05 ET Charm Exposure (CHEX) walls on SPX, XSP, and QQQ generates positive net expected value after realistic bid-ask spreads and commissions. It replaces tight-stop futures entries (which suffered intraday stop-outs in a prior creator's test) with four defined-risk option structures—an Iron Condor, a Defended-Wall Credit Spread, a Boundary-Touch Rejection Credit Spread, and a CHEX-Midpoint Iron Fly—and benchmarks them against three mandatory controls (a same-width centered Iron Condor, an IV expected-move Iron Condor, and a GEX-only wall Iron Condor) under a primary 15:45 ET exit and a secondary 16:00 ET cash-settlement exit. The implementation plan adds a deterministic Python backtest engine, a rate-limited QuantData historical fetcher with local disk caching, unit tests, a dark HTML report, and a read-only audit of live telemetry gaps, evaluated against six pre-registered out-of-sample GO/NO-GO gates.

## How the existing system works, per this document

Vertex currently has access to historical 0DTE option chains, heat-map OI/volume, and 1-minute equity bars through the QuantData API, plus a 16-day local IBKR SPY 0DTE quote archive (`~/.local/share/vertex/odte-quotes/`) used for Black-Scholes pricing and spread calibration. Other existing stores (`vertex-history`, local `option-chain`, and Postgres `flow_gex`) cannot supply 60+ historical 0DTE sessions due to expired-option drops, missing 0DTE expiries, or short retention. In the live codebase, charm and GEX calculations in `packages/api/src/server/gex-context.ts`, `packages/api/src/server/greek-heatmap-engine.ts`, `packages/api/src/contracts/options-analytics.ts`, and `apps/web/src/features/options-heatmap/view-model.ts` use a `+calls - puts` dealer-sign convention, aggregate across expiries rather than isolating 0DTE at 15:05 ET, and floor 0DTE time-to-expiry at 0.5 days (720 minutes).

---

### Findings

1. **Major — Section 4.2, lines 77–78 (`EM_1505`):** `EM_1505` is used to bound the wall search window without being defined, while Section 5 defines `EM_55m`. Clarify and unify on `EM_55m`.
2. **Major — Section 5, Candidate 2B, line 101:** "Priced via `15:05 ET` IV smile rolled to remaining minutes" does not specify fixed-strike IV vs moneyness interpolation or whether `T` rolls against 16:00 ET or 17:00 ET.
3. **Major — Section 6, Gate G1, line 138:** Ambiguous whether `t-stat >= 1.5`, `bootstrap 95% CI lower bound > 0`, and `Sharpe >= 0.5` are OR or AND, and how Sharpe is annualized on filtered sessions.
4. **Major — Detailed Implementation Plan, Section 1 item 4, line 188:** Leaves Vitest/pytest test-runner integration unresolved ("or wire into existing Python Vitest runner if applicable").
5. **Nit — Section 5, Candidate 3, line 103:** `round_half_width` referenced without definition.
6. **Nit — Header & Sections 2–3, lines 9–10, 26, 31, 42:** Internal rules/stores cited without brief inline context.
7. **Nit — Detailed Implementation Plan, Sections 1 & 3, lines 175, 189, 196–197:** Internal CLI/workflow tools referenced without brief inline descriptions.
