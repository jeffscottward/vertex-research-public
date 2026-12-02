# ML4T stats stack in Vertex (`empyrical-reloaded` and `alphalens-reloaded`)

Shortlist item #1 from [best-of-algorithmic-trading](data-sources/best-of-algorithmic-trading.md) (card `vertex-tool-ml4t-stats`, owner decision 2026-12-01, owner Discord message (private)).

Research only. Nothing on this page creates, routes or simulates a live order, changes a risk limit or arms trading. No network data fetcher (Yahoo, FRED, Fama-French) is called; all tests block network sockets.

## What is pinned

|Package|Version|License|Role in Vertex|
|---|---|---|---|
|`empyrical-reloaded`|`0.7.3`|Apache-2.0|Offline rolling volatility, rolling beta, drawdown series and scalar risk/return metrics behind `SeriesAnalytics` and `Ml4tSeriesAnalytics.performance_summary`|
|`alphalens-reloaded`|`0.5.1`|Apache-2.0|Offline cross-sectional factor/signal rank IC, quantile mean returns, factor-weighted returns, quantile turnover and rank autocorrelation behind `SignalEvaluation`|

Both libraries are installed as an optional dependency closure only (never copied, vendored or modified).

## Architecture and port boundary

|Artifact|Path|
|---|---|
|Ports (`SeriesAnalytics`, `SignalEvaluation`)|`services/research/analytics/ports.py`|
|Adapter (`Ml4tSeriesAnalytics`, `Ml4tSignalEvaluation`)|`services/research/analytics/ml4t_backend.py`|
|Core 7 report CLI (`--backend ml4t`)|`services/research/analytics/__main__.py`|
|Optional extra & metadata|`services/research/pyproject.toml` (`extra = "ml4t"`, `[tool.vertex.optional-backends.ml4t-stats]`)|
|Hash-checked wheel lock (49 wheels, CPython 3.12 Linux x86_64)|`services/research/requirements-ml4t-linux-py312.lock`|
|CI run (`VERTEX_REQUIRE_ML4T=1`)|`scripts/ci/research-python.sh` (eighth run) and `services/research/tests/ci-suites-ml4t.txt`|
|Tests|`services/research/tests/test_ml4t.py` and `services/research/tests/test_analytics.py`|

Import boundary: `test_only_the_adapter_imports_ml4t` walks the AST of every non-test Python file under `services/research` and fails if any module other than `analytics/ml4t_backend.py` imports `empyrical` or `alphalens`. Both are lazy imports; when either is missing or a different version, `ml4t_backend.require()` raises `Ml4tUnavailable` with the exact lock install command, and `python -m analytics report --backend ml4t` exits with code 2 without writing an output file.

## Lockfile note on `peewee`

`empyrical-reloaded==0.7.3` declares `peewee<3.17.4` in its package metadata (a legacy constraint from before `yfinance` moved to an optional extra). `peewee<=3.17.3` ships source distributions only on PyPI (no binary wheels), and `empyrical-reloaded` never imports `peewee` anywhere in its code. Because Vertex locks enforce `--no-deps --require-hashes --only-binary=:all:`, `requirements-ml4t-linux-py312.lock` omits `peewee` and locks the complete 49-wheel runtime closure needed to import and execute `empyrical`, `alphalens`, `pandas`, `numpy`, `scipy`, `statsmodels`, `matplotlib`, `seaborn` and `IPython`. Base pins and SHA-256 hashes match `services/research/requirements-linux-py312.lock`.

## Parity and conventions

Verified in `services/research/tests/test_ml4t.py` (offline, sockets blocked, `VERTEX_REQUIRE_ML4T=1`):

- **`SeriesAnalytics` parity with Vertex kernels and `gs-quant` 2.2.4**:
  - `realized_volatility` (`empyrical.roll_annual_volatility`, ddof 1, 252 trading periods per year, in percent) and `zscore` (rolling sample deviation, flat windows masked to `None`) match both `indicators.realized_volatility` / `indicators.zscore` and the `gs-quant-reference.json` fixture within `1e-9`.
  - `exponential_volatility` (pandas EWMA std of `empyrical.simple_returns`, `alpha = 1 - beta, adjust=False`, annualized by `100 * sqrt(252)`) matches the gs-quant daily convention within `1e-12`.
  - `beta` (`empyrical.roll_beta`) and `correlation` match brute-force sample covariance/variance on common dates (including missing benchmark days) within `1e-9` and return `None` on flat benchmark/return windows.
  - `max_drawdown(window=None)` computes expanding worst drawdown via `empyrical.drawdown_series`; its final value equals `empyrical.max_drawdown` and brute-force peak-to-trough drawdown within `1e-12`.
  - `max_drawdown(window=w)` follows the `SeriesAnalytics` port contract (gs-quant windowed drawdown convention: lowest `close / running_peak(w) - 1` over the trailing `w` bars) so `Ml4tSeriesAnalytics` is a drop-in substitute for `GsQuantAnalytics`. By contrast, `empyrical.roll_max_drawdown(returns, w)` measures the drawdown strictly inside each `w`-return slice; `test_ml4t.py` verifies `empyrical.roll_max_drawdown` against its own brute-force formula within `1e-12`.
- **Scalar performance statistics (`Ml4tSeriesAnalytics.performance_summary`)**:
  - `total_return`, `cagr`, `annual_volatility`, `sharpe` and `max_drawdown` agree with `quantlab.engine.metrics` (within rounding precision).
  - `sharpe` and `sortino` agree with `nautilus_backtest.engine._ratio_stats` (same `ddof=1` Sharpe and root-mean-square downside deviation Sortino) within `1e-12`.
  - `calmar` equals `cagr / abs(max_drawdown)` within `1e-12`, and optional benchmark `alpha`/`beta` match `empyrical.alpha_beta`.
- **Factor/signal IC (`Ml4tSignalEvaluation.evaluate_signal`)**:
  - Wraps `alphalens.utils.get_clean_factor_and_forward_returns` (with alphalens stdout print output suppressed) and `alphalens.performance` (`factor_information_coefficient`, `mean_return_by_quantile`, `factor_returns`, `quantile_turnover`, `factor_rank_autocorrelation`).
  - Daily Spearman rank IC values equal Vertex's pure-Python `strategies.rvol_intraday.spearman` on every observed date within `1e-12`, including calendars with holiday gaps.
  - Output is a plain JSON-serializable `SignalEvaluationReport` dict marked `"research_only": true`.

## Local usage

Install the pinned lock into a dedicated Python 3.12 virtual environment (never mix with the `numeric` or `gsquant` optional locks because `numpy`/`pandas` versions differ):

```bash
python3.12 -m venv /tmp/vertex-ml4t
/tmp/vertex-ml4t/bin/python -m pip install --no-deps --require-hashes --only-binary=:all: \
  -r services/research/requirements-ml4t-linux-py312.lock
```

Run the Core 7 risk table through `SeriesAnalytics` with the ML4T backend:

```bash
cd services/research
/tmp/vertex-ml4t/bin/python -m analytics report --backend ml4t --data /path/to/core7/daily \
  --out /tmp/core7-ml4t.html
```

## Limits

- The lock holds CPython 3.12 Linux x86_64 wheels only and is not part of any deployed runtime (`runtime-qualified = false`).
- `alphalens-reloaded==0.5.1` emits pandas 4 deprecation warnings (`DatetimeIndex.dayofweek` and `set_index(inplace=...)`) under `pandas==3.1.2`; results are unaffected.
- `alphalens.plotting` and `alphalens.tears` are intentionally unused; report rendering stays pure HTML/SVG inside Vertex.
