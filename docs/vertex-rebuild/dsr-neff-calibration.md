# G5 Deflated Sharpe Ratio Calibration Using Effective Independent Trials

![G5 Deflated Sharpe Ratio calibration: raw N versus effective independent trials](dsr-neff-calibration.svg)

## Problem and Scope

The G5 Deflated Sharpe Ratio (DSR) validation gate (`probability >= 0.95`, defined in `packages/api/src/autopilot-gate.ts` and `services/research/strategies/qc_ports/allocation.py`) uses the raw trial count `N` to compute the expected maximum Sharpe ratio under the null hypothesis (`E[max SR]`). When a strategy study or genetic search evaluates many correlated parameter variants, raw `N` counts near-duplicate return streams as independent trials. In the daily and intraday options-forms studies (`N = 111` daily, `N = 115` intraday) and Autopilot genetic evolution campaigns (`N = 2,000` on `SPY/1d`, `N = 2,918` on `ES=F/1d`), raw `N` inflates `E[max SR]` and rejects candidates that pass out-of-sample Sharpe, Monte Carlo bootstrap, false discovery rate, and 2x cost checks.

As noted in Bailey & Lopez de Prado (2014) and `@kwaant` research commentary (near-copy parameter sets such as 20-day and 21-day moving averages trade almost identically and do not represent independent statistical draws), multiple-testing deflation should reflect the effective number of independent trials (`N_eff`) derived from return-stream correlations. This design implements `N_eff` calibration for G5 DSR across TypeScript Autopilot and Python research studies, per the owner request of 2026-12-15 (owner Discord message (private)).

### Requirement Classification

- **Core (research analytics):** Shared `N_eff` computation and continuous expected-maximum Sharpe helper in TypeScript (`packages/api/src/quant-lab/quant-multiple-testing.ts`) and Python (`services/research/backtesting/optimizer.py`).
- **Implementation:** Monotone clipped-trace positive-dependence spectral estimator (`sum_k min(1, max(0, lambda_k))`) with linear subsample scaling when only a sample of return streams is available.
- **Convention:** Preserve backward compatibility with stored Postgres `autopilot_candidates.gate` JSONB payloads (integer `trials` retained), keep existing integer `expected_max_sharpe(int)` validation intact in `optimizer.py`, reach 100% test coverage on touched TypeScript files, and store zero runtime application data in JSON files (`AGENTS.md` rule 13; `openapi.json` is a generated contract artifact and study reports live outside the repository).

### Out of Scope

- Live order submission, trading arming, position sizing, the 2% max-loss gate, premium caps, option exit rules, options-selling exclusions, and live trading units.
- Opening or adding share positions (no shares ever, owner decision 2026-12-10, owner Discord message (private)).
- Forward-collection wait cards (historical data only).
- Database schema migrations (`autopilot_candidates.definition` and JSONB `gate` already store candidate definitions and gate payloads).

## Method: Effective Independent Trials (`N_eff`)

Given `M` trial return streams `r_1, ..., r_M`:

1. **Degenerate inputs:** If `M <= 0`, return `effectiveTrials = 0` when no `totalTrials` is provided, or `totalTrials` when `totalTrials >= 1` is provided. If `M = 1` and `totalTrials` is omitted or `<= 1`, return `effectiveTrials = 1`. If `M = 1` and `totalTrials > 1`, return `totalTrials` (conservative fallback: never discount multiple trials without at least two return streams to compare).
2. **Positive-dependence correlation matrix (`R+`):** Set `R+[i][i] = 1`. For each pair `i < j`, compute the Pearson correlation `rho_ij` over overlapping finite observations (aligned by index for equal-grid in-sample bar arrays in TypeScript, or by date key for date-keyed daily return maps in Python). Require at least `minOverlap` overlapping observations (default `20`, configurable down to a hard floor of `3` for short synthetic series). If fewer than `minOverlap` overlapping observations exist, or either overlapping slice has zero variance, set `rho_ij = 0` (conservative: never discount trials without measured positive correlation). Clamp `rho_ij` to `[-1, 1]` and set `R+[i][j] = R+[j][i] = max(0, rho_ij)`.
   - **Why `max(0, rho_ij)`:** Under the null hypothesis, an exact opposite pair (`+r` and `-r`, `rho = -1`) produces `E[max(Z, -Z)] = sqrt(2 / pi) ≈ 0.798`, which exceeds two independent trials (`1 / sqrt(pi) ≈ 0.564`). Using raw `rho` or `|rho|` would collapse opposite strategies to `N_eff = 1` and inflate false-positive pass rates. Clipping negative correlations to `0` keeps opposite pairs at `N_eff = 2`.
3. **Monotone clipped-trace PSD spectral estimator:** Compute the eigenvalues `lambda_1, ..., lambda_M` of symmetric matrix `R+` using deterministic upper-triangular cyclic Jacobi rotations (pure TypeScript and pure Python, zero external numeric dependencies). Because pairwise missing-data overlaps and elementwise `max(0, rho_ij)` clipping can produce negative eigenvalues, project onto the positive semi-definite cone via `lambda_k+ = max(0, lambda_k)` and compute:
   - `N_eff(M) = clamp(sum_{k=1..M} min(1, lambda_k+), 1, M)`.
   - **Analytical invariants:**
     - **Strict monotonicity (Cauchy Interlacing Theorem):** Adding any trial (clone or novel) to a PSD correlation matrix cannot decrease `sum_k min(1, lambda_k)`. Genetic convergence toward clones can never reduce `N_eff` or weaken G5 DSR.
     - **Exact on unequal orthogonal clusters:** `K` orthogonal clusters of any sizes `c_1, ..., c_K >= 1` have eigenvalues `c_1, ..., c_K` plus zeros, giving `N_eff = K` exactly (for example, 50 orthogonal explorers plus 150 clones of one winner yields `51.00`, matching exact `E[max] = 2.284`).
     - **Exact on boundaries:** `M = 1 -> 1.0`; `M` identical clones -> `1.0`; `M` orthogonal streams -> `M`; opposite pair `(+r, -r) -> 2.0`.
     - **Conservative on equicorrelated trials:** For uniform positive correlation `rho in [0, 1]`, eigenvalues are `1 + (M - 1) * rho` and `(M - 1)` copies of `1 - rho`, yielding `N_eff = 1 + (M - 1) * (1 - rho)`. This matches the Bailey & Lopez de Prado equicorrelated linear formula while staying strictly above exact `sqrt(1 - rho) * E[max]` so null-hypothesis noise is never under-penalized.
4. **Subsample extrapolation when `2 <= m < N_total`:** When a ledger records `N_total` trials and only `m` return streams (`2 <= m < N_total`) are evaluated, compute the sample novelty ratio `r = (N_eff(m) - 1) / (m - 1)` in `[0, 1]` and scale linearly:
   - `N_eff(N_total) = clamp(1 + r * (N_total - 1), N_eff(m), N_total)`.
   - When `m = N_total`, this equals `N_eff(m)` exactly. When all sampled streams are identical (`r = 0`), it returns `1`. When all sampled streams are orthogonal (`r = 1`), it returns `N_total`. On equicorrelated trials it matches full-matrix clipped trace exactly for every `rho` and `N_total`. On imbalanced genetic populations (`50` explorers + `1,950` clones, `N_total = 2,000`, `m = 64`), expected scaled `N_eff` is `51.8` versus true `51.0`. On bounded equal clusters (`K = 10`, `N_total = 2,000`), it stays conservative (never under-counting unseen trials).
5. **Continuous expected maximum Sharpe for `N_eff >= 1`:**
   - Bailey & Lopez de Prado (2014) defines `E_max(N, V) = sqrt(V) * ((1 - gamma) * Phi^-1(1 - 1 / N) + gamma * Phi^-1(1 - 1 / (N * e)))` where `gamma ≈ 0.5772156649` is the Euler-Mascheroni constant.
   - For `N_eff <= 1`: return `0` (Probabilistic Sharpe Ratio against zero).
   - For `1 < N_eff < 2`: linearly interpolate `(N_eff - 1) * E_max(2, V)`, because the asymptotic formula crosses below zero near `N ≈ 1.28`.
   - For `N_eff >= 2`: evaluate `E_max(N_eff, V)` directly at continuous `N_eff`.

## Architecture & Integration

- **TypeScript (`packages/api`, `packages/db`):**
  - `packages/api/src/quant-lab/quant-multiple-testing.ts` owns the canonical TypeScript `N_eff` helpers (`effectiveTrialsFromSeries`, `scaleEffectiveTrials`, `symmetricEigenvalues`) and extends `TrialLedger`, `deflatedSharpe`, and `multipleTesting` with optional `effectiveTrials`.
  - `packages/api/src/backtest-analytics.ts` (`strategy` and `task` ledger scopes) passes scalar DB summaries without return streams; when `ledger.effectiveTrials` is omitted, `multipleTesting` falls back to raw `ledger.total`, preserving existing behavior without touching `contracts/agent-ops.ts`.
  - `packages/api/src/autopilot-gate.ts` exports `inSampleReturns` so `packages/api/src/server/autopilot-runner.ts` can compute return arrays for sampled peers without adding array bloat to stored `inSample` JSONB rows.
  - `packages/db/src/server/autopilot.ts` keeps `ledger()` untouched (preserving the `(series, created_at DESC)` index, `packages/api/src/server/autopilot.ts:195` count queries, and existing integration tests) and adds a separate optional `ledgerDefinitions({ series, excludeId, limit })` method that fetches up to 64 candidate definitions ordered by `md5(id)` (a deterministic uniform pseudorandom sample across the series).
  - `packages/api/src/server/autopilot-runner.ts` calls `ledgerDefinitions` once per generation, evaluates each peer on `context.bars` inside `try/catch` (skipping peers from other campaigns whose filters require unloaded series or sector quadrants), caches `{ sampleEffective, sampleSize }` on `context.ledger.value`, and rescales via `scaleEffectiveTrials` whenever `refine()` adds neighbours and increments `ledger.total`.
  - `packages/api/src/contracts/autopilot.ts` adds optional `effectiveTrials: z.number().optional()` to `AutopilotGateSchema.deflatedSharpe`, keeping integer `trials: z.number().int()` intact for backward compatibility with stored JSONB rows.
  - `packages/api/src/options-engine/metrics.ts` has no TypeScript caller computing correlation-based `N_eff` and stays unchanged.
- **Python (`services/research`, `research/backtests`):**
  - `services/research/backtesting/optimizer.py` owns `EffectiveTrials`, `effective_trials`, `scale_effective_trials`, and optional `effective_trials: float | None = None` on `deflated_sharpe_ratio` (and `DeflatedSharpe`), keeping `expected_max_sharpe(int)` strictly integer-validated for existing tests.
  - `services/research/strategies/qc_ports/metrics.py` accepts optional `effective_trials: float | None = None` on `_deflated` and `summarize`, forwarding it to `deflated_sharpe_ratio` and recording `"effectiveTrials"` in the returned stats dict.
  - `run_stats` in `research/backtests/allocation/run.py` forwards optional `effective_trials` to `summarize` and includes `"effectiveTrials"` in its returned allowlist.
  - `research/backtests/options-forms/run.py` collects daily return maps using `base.returns_by_day` (passing an optional `return_maps` out-parameter to `prior_trials` so its existing `dict[str, float]` return type and tests remain intact), computes `effective_trials`, records `effectiveTrials`, `averageCorrelation`, and `averagePositiveCorrelation` in `trials`, and writes a compact gzipped sidecar `<out>.returns.json.gz` next to `--out`.
  - `research/backtests/options-forms/run_intraday.py` aggregates intraday bars to daily returns via existing `it.daily_result` + `base.returns_by_day`, reads optional `--prior-returns` (auto-detecting `<prior>.returns.json.gz` when present) to compute exact joint `N_eff` across all daily and intraday trials, and falls back to the conservative additive bound `prior["effectiveTrials"] + N_eff(intraday)` (or raw `n_trials`) for legacy `--prior` files without a sidecar.

## Alternatives Considered

1. **Spectral entropy `exp(H)`:** Rejected. Weighting eigenvalues by `lambda_k / M` violates monotonicity when cluster sizes are unequal: adding 150 clones of one strategy to 50 orthogonal strategies collapses `N_eff` from `51` to `4.67`, creating a genetic-search G5 bypass.
2. **Naive average-correlation linear formula `1 + (1 - avg_rho)(M - 1)`:** Rejected. Produces `N_eff = 51` on two orthogonal clusters of 50 clones (true `K = 2`).
3. **Participation ratio `M^2 / sum(R_ij^2)`:** Rejected. Under-penalizes equicorrelated noise (`M = 100, rho = 0.50` gives `N_eff = 3.9`, `E[max] = 1.03` vs exact `1.79`), inflating false-positive pass rates.
4. **Direct Monte Carlo `E[max(Z)]` from `V Lambda_+^(1/2) eps`:** Deferred. Handles negative correlations exactly but introduces seeded PRNG cross-language synchronization and Monte Carlo sampling noise; clipped trace achieves deterministic closed-form parity with zero randomness.
5. **Persisting return sketches in Postgres JSONB (schema migration or `inSample` bloat):** Deferred to avoid schema migrations and row growth; `ledgerDefinitions` re-evaluating up to 64 peers once per generation stays within tick budgets on daily/hourly bars and isolates incompatible cross-campaign filters via `try/catch`.

## Risks & Mitigations

- **Cross-campaign filter incompatibility or bar-window drift in Autopilot:** Peers from earlier campaigns on the same `series` may reference unloaded `sectorQuadrants` or `dailySeries`. Mitigation: wrap each peer evaluation in `try/catch`, skip failed peers, and fall back to raw `ledger.total` if fewer than 2 peers evaluate cleanly.
- **Jacobi `O(M^3)` compute bound:** Large trial matrices (`M > 500`) could stall Python or TypeScript event loops. Mitigation: cap matrix input size at `MAX_EFFECTIVE_TRIALS_MATRIX = 500` (Autopilot caps at `AUTOPILOT_CORRELATION_SAMPLE = 64`), enforce `maxSweeps = 100` and `tolerance = 1e-10`.
- **Unweighted `V[SR]` in converged genetic campaigns:** Clones can shrink unweighted sample `V[SR]` in `ledger.others`. Mitigation: keep `V[SR]` scope unchanged in this PR (preventing unintended FDR/BH drift) and document `V[SR]` sensitivity in the re-scoring report.
- **Read-only QuantVPS snapshot limit for historical Autopilot re-scoring:** The live read-only API exposes only the 50 newest gated candidates (converged late generations, `avg_rho >= 0.99`). Mitigation: report both the measured correlation of exposed gated candidates and a sensitivity table across `N_eff in {10, 20, 50, 100}` plus each candidate's exact critical threshold `N_eff*`.

## Detailed Implementation Plan

### Target Scope and File Boundary

| Action | Repository-Relative Path | Purpose |
| --- | --- | --- |
| Modify | `packages/api/src/quant-lab/quant-multiple-testing.ts` | Add `symmetricEigenvalues`, `effectiveTrialsFromSeries`, `scaleEffectiveTrials`; continuous `expectedMaxSharpe`; optional `effectiveTrials` on `TrialLedger` and `DeflatedSharpe` |
| Modify | `packages/api/src/quant-lab/quant-multiple-testing.test.ts` | Unit tests for `N_eff`, edge cases, monotonicity, scaling, and `multipleTesting` integration (100% coverage) |
| Modify | `packages/api/src/contracts/autopilot.ts` | Add `effectiveTrials: z.number().optional()` to `AutopilotGateSchema.deflatedSharpe` |
| Modify | `packages/api/openapi.json` | Regenerated via `bun run openapi:generate` |
| Modify | `packages/db/src/server/autopilot.ts` | Add `AutopilotLedgerDefinition` type and `ledgerDefinitions` method (`ORDER BY md5(id) LIMIT bound(limit, 64)`) |
| Modify | `packages/db/src/server/autopilot.test.ts` | Unit test for `ledgerDefinitions` |
| Modify | `packages/api/src/autopilot-gate.ts` | Export `inSampleReturns`; add optional `effectiveTrials` to `AutopilotLedger` and `GateReport.deflatedSharpe`; update check detail text |
| Modify | `packages/api/src/autopilot-gate.test.ts` | Unit tests for correlated vs independent `effectiveTrials` and `inSampleReturns` (100% coverage) |
| Modify | `packages/api/src/server/autopilot-runner.ts` | Add `AUTOPILOT_CORRELATION_SAMPLE = 64`; evaluate sampled peer definitions with error isolation; cache `{ sampleEffective, sampleSize }` and rescale after `refine()` |
| Modify | `packages/api/src/autopilot.test.ts` | Unit tests for runner correlation sampling, incompatible peer skipping, fallback when `< 2` peers succeed, and `refine()` rescaling |
| Modify | `services/research/backtesting/optimizer.py` | Add `EffectiveTrials`, `effective_trials`, `scale_effective_trials`, continuous internal `_expected_max_sharpe_continuous`, and optional `effective_trials` on `deflated_sharpe_ratio` / `DeflatedSharpe` |
| Modify | `services/research/tests/test_optimizer.py` | Unit tests mirroring TypeScript edge cases and cross-language numeric parity vectors |
| Modify | `services/research/strategies/qc_ports/metrics.py` | Add optional `effective_trials` (float or None, default None) to `_deflated` and `summarize`, outputting `"effectiveTrials"` |
| Modify | `services/research/tests/test_qc_ports_metrics.py` | Unit tests for `effective_trials` calibration and invalid-input errors |
| Modify | `research/backtests/allocation/run.py` | Forward optional `effective_trials` in `run_stats` and include `"effectiveTrials"` in returned dict |
| Modify | `research/backtests/options-forms/run.py` | Collect daily return maps via optional `return_maps` out-param on `prior_trials`, compute `effective_trials`, write `<out>.returns.json.gz` sidecar |
| Modify | `research/backtests/options-forms/run_intraday.py` | Add `--prior-returns` (auto-detecting `<prior>.returns.json.gz`), compute joint `effective_trials` with conservative fallback for legacy `--prior` files |
| Modify | `services/research/tests/test_options_forms_run.py` | Unit tests for `effectiveTrials` output, gzip sidecar, and intraday joint/fallback calibration |

### Exact Algorithm and API Contracts

- **Jacobi solver constants (identical in TS and Python):**
  - `MAX_EFFECTIVE_TRIALS_MATRIX = 500`, `JACOBI_TOLERANCE = 1e-10`, `JACOBI_MAX_SWEEPS = 100`.
  - Sweep order: for each sweep `0..maxSweeps-1`, iterate `p = 0..n-2`, `q = p+1..n-1`; stop early when maximum off-diagonal `|A[p][q]| <= JACOBI_TOLERANCE`. Return eigenvalues sorted descending.
- **TypeScript (`packages/api/src/quant-lab/quant-multiple-testing.ts`):**
  - `EffectiveTrialsResult = Readonly<{ effectiveTrials: number; rawTrials: number; sampled: number; averageCorrelation: number; averagePositiveCorrelation: number }>`.
  - `effectiveTrialsFromSeries(series: readonly (readonly number[])[], options?: Readonly<{ totalTrials?: number; minOverlap?: number }>): EffectiveTrialsResult`:
    - `minOverlap` defaults to `20` (clamped to `>= 3`). Rejects `series.length > 500`.
    - Pairwise Pearson correlation compares overlapping finite pairs `(a[t], b[t])` up to `Math.min(a.length, b.length)`. Pairs with fewer than `minOverlap` finite points or zero variance get `rho = 0`.
    - `averageCorrelation` and `averagePositiveCorrelation` average over all `M * (M - 1) / 2` upper-triangle pairs (`0` when `M <= 1`).
    - When `totalTrials` is provided (`> series.length`), scales via `scaleEffectiveTrials(nEffSample, series.length, totalTrials)`.
  - `scaleEffectiveTrials(sampleEffective: number, sampleSize: number, totalTrials: number): number`:
    - If `!(Number.isFinite(totalTrials) && totalTrials >= 1)` return `0`.
    - If `sampleSize < 2 || !Number.isFinite(sampleEffective)` return `totalTrials`.
    - If `totalTrials <= sampleSize` return `Math.min(Math.max(sampleEffective, 1), totalTrials)`.
    - Otherwise return `clamp(1 + ((clamp(sampleEffective, 1, sampleSize) - 1) / (sampleSize - 1)) * (totalTrials - 1), sampleEffective, totalTrials)`.
  - `deflatedSharpe(input)`: add optional `effectiveTrials?: number`. Evaluate `expectedMaxSharpe(input.effectiveTrials ?? input.trials, input.sharpeVariance)` and return `trials: input.trials` (preserving integer `trials`) plus `...(input.effectiveTrials === undefined ? {} : { effectiveTrials: input.effectiveTrials })`.
  - `multipleTesting(ledger, current)`: if `ledger.effectiveTrials` is finite and in `[1, ledger.total]`, pass `effectiveTrials: ledger.effectiveTrials` to `deflatedSharpe`; otherwise omit `effectiveTrials` and deflate with `ledger.total`.
- **Autopilot check detail template (`packages/api/src/autopilot-gate.ts`):**
  - When `dsr.effectiveTrials !== undefined && Math.abs(dsr.effectiveTrials - ledger.total) >= 0.05`:
    `In-sample Sharpe deflated for ${dsr.effectiveTrials.toFixed(1)} effective independent trials (from ${ledger.total} raw trials) on this series (expected maximum ${format(dsr.expectedMaxSharpe, 4)} per bar).`
  - Otherwise keep existing detail text verbatim:
    `In-sample Sharpe deflated for ${ledger.total} trials on this series (expected maximum ${format(dsr.expectedMaxSharpe, 4)} per bar).`
- **Python (`services/research/backtesting/optimizer.py` and `qc_ports/metrics.py`):**
  - `@dataclass(frozen=True) class EffectiveTrials: effective_trials: float; raw_trials: int; sampled: int; average_correlation: float; average_positive_correlation: float`.
  - `effective_trials(return_streams: Sequence[Sequence[float] | Mapping[str, float]], *, total_trials: int | None = None, min_overlap: int = 20) -> EffectiveTrials`: accepts either sequences (index-aligned) or mappings (key-aligned via sorted common keys, reusing the exact same overlap/variance logic as `allocation.correlation`). Raises `ValueError` if `len(return_streams) > 500` or `min_overlap < 3`.
  - `deflated_sharpe_ratio(..., *, effective_trials: float | None = None) -> DeflatedSharpe`: when `effective_trials` is `None`, keeps existing `expected_max_sharpe(n_trials, sharpe_variance)` (strict integer `>= 2`). When provided, validates finite `>= 1.0` (not `bool`), computes benchmark with `_expected_max_sharpe_continuous(effective_trials, sharpe_variance)`, and stores `effective_trials` on `DeflatedSharpe`.
  - `qc_ports/metrics.py`: `_deflated(..., effective_trials: float | None = None)` and `summarize(..., effective_trials: float | None = None)` validate `effective_trials` (if not `None`: not `bool`, finite, `>= 1.0`), include `"effectiveTrials": effective_trials` in stats dict, and use continuous benchmark whenever `effective_trials is not None` (even when `1.0 <= effective_trials < 2.0`).

### Incremental Execution Phases

1. **Phase 1 — TypeScript core math, contract, and unit tests:** Implement `quant-multiple-testing.ts` and `contracts/autopilot.ts`, regenerate `openapi.json`, run `pnpm exec vitest run packages/api/src/quant-lab/quant-multiple-testing.test.ts` and verify 100% coverage.
2. **Phase 2 — TypeScript Autopilot DB, gate, and runner:** Implement `packages/db/src/server/autopilot.ts`, `packages/api/src/autopilot-gate.ts`, `packages/api/src/server/autopilot-runner.ts`, and their unit tests; run `pnpm exec vitest run packages/api/src/autopilot-gate.test.ts packages/api/src/autopilot.test.ts packages/db/src/server/autopilot.test.ts` and verify 100% coverage.
3. **Phase 3 — Python core math, metrics, and options-forms runners:** Implement `optimizer.py`, `qc_ports/metrics.py`, `allocation/run.py`, `options-forms/run.py`, `options-forms/run_intraday.py`, and Python tests including shared parity vectors matching TypeScript to `1e-10`; run `VERTEX_RESEARCH_PYTHON="$(uv python find 3.12)" bash scripts/ci/research-python.sh` (using `uv`-managed Python 3.12).
4. **Phase 4 — Historical re-scoring and dark summary report:** Re-score the 41 daily measured options forms (111 trials), 5 intraday measured options forms including `qj/W07` (115/118 trials), and QuantVPS Autopilot candidates (`SPY/1d`, `ES=F/1d`, with sensitivity table across `N_eff in {10, 20, 50, 100}` and critical `N_eff*`). Publish the dark summary report and before-vs-after SVG to `/reports/vertex-dsr-neff/` and verify HTTP 200.
5. **Phase 5 — Repository verification:** Run `bun run verify:prepush`, check coverage on all touched TS files, and complete the PR, fresh-context review, CI, and merge workflow.
