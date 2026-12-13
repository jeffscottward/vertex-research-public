# Stage 5: Initial Zoom Out Report (`egm-zoom-out`)

**Verdict:** FAIL before remediation (2 Blockers, 4 Majors, 2 Nits).

## Blockers

1. **Public-Repo Leak & Hardcoded External `.env` Coupling (`design.md:195, 168`):** Replace real `*.ts.net` hostname with placeholder; read `QUANTDATA_API_KEY` strictly from `os.environ` (or explicit `--env-file`, never hardcoded sibling repo path).
2. **Broken CI Test Registration & Impure Layer Placement (`design.md:167-175, 182, 192`):** Remove `python-chex-0dte.test.ts`; register `services/research/tests/test_chex_0dte_backtest.py` in `services/research/tests/ci-suites.txt`; keep `services/research/strategies/chex_0dte_backtest.py` pure stdlib Python and place the thin CLI fetcher in `research/backtests/chex-0dte/` (matching `flow-control-continuation/fetch_net_drift.py`).

## Majors

1. **QuantData Quota & Reuse (`design.md:167-175`):** Reuse `flow_control/download.py`'s resumable cache, `outside_repository` guard, injected `post`, and falling-`X-RateLimit-Remaining` yield.
2. **Reuse Existing Calendar, Quote-Book, BS, and Stats Utilities (`design.md:134, 160-165, 174`):** Reuse `strategies/imom/data.py` (`is_closed`, `is_early_close`), `strategies/noise_band_0dte.py` (`FileQuoteBook`), `strategies/qc_ports/options.py` (`norm_cdf`, `bs_price`, `bs_delta`), and `strategies/noise_band_futures_run.py` (`bootstrap_ci`, `max_drawdown_usd`).
3. **YAGNI / Combinatorial Grid Bloat (`design.md:65-76, 105-108, 164-173`):** Focus primary backtest on Candidate 1 (CHEX IC) and Candidate 2A (Defended-Wall 2-Leg Credit Spread) vs Controls A, B, C; defer Candidate 3 (Iron Fly) and keep `CHEX_vertex` as an audit/unit-test proof only (and either defer Candidate 2B or isolate it cleanly from the primary GO/NO-GO decision).
4. **Inaccurate Live-Telemetry Audit Claim Against `view-model.ts` (`design.md:185-188`):** `view-model.ts` already implements `"0dte"` scoping (`filterGreekHeatmapByScope`); the actual gaps are OI-only charm in `greek-heatmap-engine.ts:592`, unconstrained `callWall`/`putWall` vs spot in `recomputeScopedMarks`, `MAX_HEATMAP_STRIKES = 25` truncation, `0.5`-day floor, `+calls - puts` sign, `gammaModel` skipping 0DTE, and 5-minute `CHAIN_TTL_MS`.

## Nits

1. **Altitude Drop & Ambiguous Gate G1 Predicate (`design.md:141, 161-165`):** Use dataclass contracts and lock Gate G1 to one unambiguous predicate (`Net EV > $0` AND `bootstrap 95% CI lower bound > 0`).
2. **Map Gate G6 onto `ZERO_DTE_GATES` (`Z01`–`Z08` in `services/research/strategies/zero_dte.py`).**
