# Goldfish Resolution Report (`egm-resolve`)

- **Target Document:** `docs/vertex-rebuild/designs/vertex-backtest-0dte-charm-dg28uofscyw/design.md`
- **Resolution Mode:** Auto accept (standing owner rule, 2026-11-13)
- **Summary Counts:** **12 PROPOSE FIX applied**, **0 CONTEST**, **0 DECLINE**, **0 ESCALATE**.

| Finding ID | Verdict | Action Taken in `design.md` |
| --- | --- | --- |
| C1 | `PROPOSE FIX` (Applied) | Replaced real `*.ts.net` hostname with `https://<host>.example-tailnet.ts.net/...`; replaced sibling `.env` fallback with `QUANTDATA_API_KEY` env var + optional `--env-file`. |
| C2 | `PROPOSE FIX` (Applied) | Removed `python-chex-0dte.test.ts`; added `services/research/tests/ci-suites.txt` modification; kept `services/research/strategies/chex_0dte_backtest.py` pure stdlib Python 3.12; moved CLI fetcher to `research/backtests/chex-0dte/fetch_and_run.py` invoked via `PYTHONPATH=services/research`. |
| C3 | `PROPOSE FIX` (Applied) | Recorded live unsigned-count verification (`negC=0, negP=0`); renamed Section 4.3 to **Unsigned-Count CHEX Wall Concentration Filter**; reconciled dealer-sign assumptions; added near-spot $d_2$ sign guard. |
| C4 | `PROPOSE FIX` (Applied) | Designated ONE primary GO/NO-GO spec (SPX Combined OI+Vol, Top-50% dimensionless concentration filter, Candidate 1 `10-pt` IC, `15:45 ET`, `1x` cost); locked Gate G1 to `Net EV > $0` AND fixed-seed bootstrap 95% CI lower bound `> 0`; removed G3 escape clause; enforced NO-GO on any G1–G5 failure. |
| C5 | `PROPOSE FIX` (Applied) | Documented live 3-date PIT integrity check (`10:00`/`15:05`/`15:45 ET`) and 6-date SPX/XSP/QQQ `17:00 NY` clock verification (`MAE_delta = 0.0014–0.0075`); mandated missing-wing-IV exclusion (no ATM IV fallback). |
| C6 | `PROPOSE FIX` (Applied) | Deferred Candidate 2B rolled-IV entries and Candidate 3 Iron Fly from GO/NO-GO; retained 1m OHLC strictly for path-breach / false-stop-out diagnostic; added matched 2-leg single-side controls (A2, B2, C2) for Candidate 2A. |
| C7 | `PROPOSE FIX` (Applied) | Added **Goals & Non-Goals**, **Alternatives Considered**, and **Risks & Mitigations** (including QuantData 240 req/min quota contention and unverified storage rights). |
| C8 | `PROPOSE FIX` (Applied) | Added frozen dataclass schemas, literal unions, single `/365` charm unit convention, explicit GEX formula, pinned wing widths, 3 incremental phases, and exact repo-relative Created/Modified file table. |
| C9 | `PROPOSE FIX` (Applied) | Specified stdlib SQLite cache (`~/.local/share/vertex/chex-backtest-cache/cache.sqlite`) outside git to avoid `test:json-data` violations. |
| C10 | `PROPOSE FIX` (Applied) | Named direct reuse of `strategies.imom.data`, `strategies.noise_band_0dte.FileQuoteBook`, `strategies.qc_ports.options`, and mapped Gate G6 telemetry audit to `ZERO_DTE_GATES` (`Z01`–`Z08`). |
| C11 | `PROPOSE FIX` (Applied) | Corrected `view-model.ts` audit (already has `"0dte"` scope) and listed all verified gaps across `gex-context.ts`, `greek-heatmap-engine.ts`, `options-analytics.ts`, `contracts/options-analytics.ts`, and `view-model.ts`. |
| C12 | `PROPOSE FIX` (Applied) | Expanded sample to 300 SPX (150/150), 150 QQQ (75/75), 100 XSP (50/50); fixed SPX tick minimums (`$0.05`/`$0.10`), `$1.60` fee, breached-leg spread widening, unclosed `<= $0.05` long wings; unified `EM_55m`; replaced raw dollar threshold with dimensionless concentration ratio; corrected 2026 calendar & `S_1600` settlement proxy note. |
