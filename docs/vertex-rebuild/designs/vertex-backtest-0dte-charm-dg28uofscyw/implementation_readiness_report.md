# Stage 9 (Part 1): Implementation Readiness Report (`egm-implementation-readiness`)

## Blockers

1. **Missing CI Suite Registration & Undecided Test Runner Wiring (Lines 184, 192):** Remove the proposed `.test.ts` Vitest wrapper; explicitly register `services/research/tests/test_chex_0dte_backtest.py` in `services/research/tests/ci-suites.txt` and mandate Python 3.12 stdlib-only (`math.erf`, `urllib.request`, `zoneinfo`/`tzdata`).
2. **Real Tailnet Hostname Fails `public-names` CI Gate (Lines 169, 195):** Replace real `*.ts.net` hostname in tracked `design.md` with placeholder `https://<host>.example-tailnet.ts.net/reports/vertex-0dte-charm-dg28uofscyw/`, and replace hardcoded sibling `.env` fallback with `--env-file` CLI flag + `QUANTDATA_API_KEY`.
3. **Underspecified Function Signatures, Data Schemas, and Formula Units (Lines 72–91, 159–166):** Pin exact `@dataclass(frozen=True)` schemas, literal unions (`"wing_opposing" | "vertex_dealer"`, `"oi" | "volume" | "combined"`, `"CALL" | "PUT"`), avoid double `/365` division in charm, define exact `gex`/`net_gex` formula, and define invalid-input handling.

## Major Findings

1. **Unresolved Strategy, Sizing, and Gate-Evaluation Edge Cases (Lines 104–153):** Pin single primary + sensitivity wing widths per symbol, Candidate 3 Iron Fly wing rule, Candidate 2B sticky-strike IV rolling + tie-break, strike rounding/missing-IV fallback, non-positive net credit skip rule, contract sizing (`floor(2000 / spread_max_loss)`), and exact boolean logic + bootstrap seed/iterations for Gate G1 and drawdown definition for Gate G5.
2. **Incomplete CLI, Module Path, and QuantData Fetch Contract (Lines 167–176):** Use `PYTHONPATH=services/research python -m strategies.chex_0dte_fetch`; specify CLI flags (`--symbols`, `--cache-dir`, `--env-file`, `--offline`, `--odte-quotes-dir`, `--out-report`), endpoint payloads, NYSE holiday/half-day calendar source, and cache path layout.
3. **Missing Phasing Checkpoints & Exact Tracked-File Boundary (Lines 155–197):** Split into 3 incremental phases with an explicit repo-relative Created/Modified file allowlist.

## Nits

1. **Test Plan Edge Cases (Lines 177–183):** Add explicit test cases for EDT/EST `17:00 ET` expiry conversion, `16:00 ET` rejection for QQQ, missing-strike/zero-credit handling, deterministic bootstrap seed, and offline fetcher rate-limiter/429/redaction tests.
