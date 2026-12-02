# hftbacktest Queue and Latency Fill Model (ES/NQ Intraday Research)

Card `vertex-tool-hftbacktest-fills` (from `docs/vertex-rebuild/data-sources/best-of-algorithmic-trading.md`, rank 6).

Research only. Nothing in this module creates, routes, or authorizes a live order, changes risk settings, or imports a live venue connector. Every simulation output carries `execution_authorized = False`.

## Data Gap First (Why Bar Data Cannot Prove Queue Fills)

Vertex currently stores 1-minute / 5-minute OHLCV bars and minute-aggregated `FlowMinute` delta summaries for ES/NQ/SPY/QQQ studies, not tick-level L2 order-book depth and trade prints.

Because queue position and latency adverse selection depend on resting depth ahead of your order and sub-second book sweeps, fabricating synthetic L2 depth from 5-minute OHLCV bars would produce misleading fills. Vertex therefore enforces a fail-closed L2/tick data boundary first:

- **Canonical format**: `vertex.l2-book-events.v1` (`services/research/backtesting/l2_feed.py`).
- **Required fields**: `kind` (`depth_snapshot`, `depth_update`, `depth_clear`, `trade`), `side` (`buy`, `sell`, `none` for `depth_clear`), `exch_ts_ns`, `local_ts_ns`, `price`, `qty` (optional `order_id`).
- **Causality & alignment**: monotonically non-decreasing `exch_ts_ns` and `local_ts_ns`, causal `local_ts_ns >= exch_ts_ns`, finite positive prices aligned to `InstrumentSpec.tick_size` (`0.25` for ES/MES/NQ/MNQ).
- **Fail-closed loaders**: `load_l2_csv` and `load_l2_jsonl` read local captures stored outside the repository (for example normalized Databento `GLBX.MDP3` MBP-10 or IBKR L2/tick recorder dumps) and reject OHLCV bar CSVs (`l2_ohlcv_bars_rejected`) and `FlowMinute` CSVs (`l2_flow_minute_rejected`) with `L2DataGapError`.
- **Qualification gate**: `qualify_l2_feed` checks symbol match, two-sided depth presence, trade prints (required to advance queue position), tick alignment, and window coverage over all order intent timestamps. Study bridges return `status = "data_gap"` whenever no qualified L2 feed is available.

## Architecture (Ports and Optional Adapter)

|Part|Path|Role|
|---|---|---|
|L2 schema, loaders & data-gap gate|`services/research/backtesting/l2_feed.py`|Pure-Python contract, CME futures presets (`ES`, `MES`, `NQ`, `MNQ`), `vertex.l2-book-events.v1` canonical digest, `qualify_l2_feed`|
|Hot-swappable fill-model port|`services/research/backtesting/fill_models.py`|`FillModel` protocol, `LatencyConfig`, `FeeSchedule`, `FillOrderIntent`, `FillSimulationReport`, and zero-dependency `TopOfBookReferenceFillModel`|
|Optional `hftbacktest` 2.4.4 adapter|`services/research/backtesting/hftbacktest_backend.py`|Offline `HftBacktestFillModel` (`HashMapMarketDepthBacktest`) and `BacktestPlanner` `HftBacktestSimulationEngine`|
|Intraday study bridges|`services/research/backtesting/futures_fills.py`|Bridges `noise_band.FuturesTrade` and `order_flow_amt.rules.Trade` to `FillModel` with bar-vs-L2 PnL deltas|
|Study hooks|`services/research/strategies/noise_band_futures_run.py`, `services/research/strategies/order_flow_amt/study.py`|Optional `--l2-feed` / `l2_feeds` fill-check hooks; default runs stay unchanged|
|Pinned lock & extra|`services/research/requirements-hftbacktest-linux-py312.lock`, `services/research/pyproject.toml`|Optional extra `hftbacktest = ["hftbacktest==2.4.4"]`, optional backend `hftbacktest-fills` (`runtime-qualified = false`)|
|CI suites|`services/research/tests/test_l2_fill_models.py`, `services/research/tests/test_hftbacktest_fills.py`, `services/research/tests/ci-suites-hftbacktest.txt`|Base run tests pure-Python port + error paths; ninth `scripts/ci/research-python.sh` run tests `hftbacktest` offline with `VERTEX_REQUIRE_HFTBACKTEST=1`|

## Replay Boundary (`BacktestPlanner`)

`HftBacktestSimulationEngine` implements `backtesting.planner.SimulationEngine` and declares:

- `supported_formats = ("vertex.l2-book-events.v1",)`
- `modeled_assumptions = ("commission", "spread", "slippage", "latency", "partial-fill")`
- `simulation_only = True`

Consequently, passing OHLCV bars (`dataset-format-unsupported`) or an empty capture (`dataset-content-unavailable`) fails closed at `BacktestPlanner.plan()` before `simulate()` can ever run. Completed simulations emit canonical exact-decimal metrics and `unreviewed` evidence records with `executionAuthorized = False`.

Hardening invariants on `HftBacktestSimulationEngine`:

- **Required `PublicBoundary`**: `boundary: PublicBoundary` is a required keyword-only argument and seals `internal.Assumptions.v1` strictly through the injected canonical codec with no native `json.dumps` fallback.
- **Fail-closed sandbox attestation**: `limits_enforced` defaults to `False` (strict `bool`). In-process Python execution does not self-attest OS/container resource or network enforcement, so `BacktestPlanner.simulate()` returns `realism_qualified = False` (`sandbox-enforcement-not-qualified`) until an external sandbox host explicitly attests `limits_enforced=True` and stays within `ResourceBudget` ceilings.
- **Matched multi-dataset index**: `simulate()` resolves the single `vertex.l2-book-events.v1` dataset by its index in `plan.request.datasets`, verifies every dataset's alignment, non-empty `content_bytes`, and `contentHash` against `plan.datasets`, validates the matched manifest's source identity up front, and attributes `isolation_evidence` (`snapshotId`, `sourceIdentity`, `rightsPolicyId`) to `plan.datasets[l2_index]` rather than `plan.datasets[0]`.

## Upstream `hftbacktest` 2.4.4 Characterization

Observed offline against CPython 3.12 (`hftbacktest==2.4.4`, MIT):

1. **No live connector use**: `hftbacktest_backend.py` imports only offline backtest primitives (`BacktestAsset`, `HashMapMarketDepthBacktest`, `hftbacktest.order`, `hftbacktest.types`) and never references `LiveInstrument` or `LIVE_FEATURE`.
2. **Queue models supported**: `risk_adverse` (default, most conservative), `power_prob_2`, `power_prob_3`, `log_prob`, and `log_prob_2`.
3. **Partial-fill accounting**: in upstream `hftbacktest` 2.4.4 `PartialFillExchange`, `order.exec_qty` stores only the latest fill chunk and `state_values` omits intermediate `PARTIALLY_FILLED` chunks. `HftBacktestFillModel` steps through `wait_next_feed(include_order_resp=True)` and tracks cumulative `order.qty - order.leaves_qty` and Rust `order.arr["maker"][0]` directly, so time-separated passive partial fills report exact cumulative quantity, average fill price, and maker/taker fees.
4. **Multi-level single-timestamp sweep**: when a single aggressive order sweeps multiple price levels within one timestamp under `partial_fills=True`, upstream `PartialFillExchange` collapses the order response to the marginal swept level's `exec_price`. `HftBacktestFillModel` records the exact total filled quantity (`qty - leaves_qty`), applies the conservative marginal price, and flags `multilevel_collapsed = True` on `SimulatedFill`.
5. **Full-side depth clears**: `BookEvent("depth_clear", "sell", ..., price=0.0, qty=0.0)` maps to `clear_upto_price = +inf` (and `"buy"` to `-inf`, `"none"` to both sides) so stale levels are cleared consistently across `HftBacktestFillModel` and `TopOfBookReferenceFillModel`.
6. **Two-pass causal study pairing & price scaling**: study bridges simulate entries first (with passive entries capped strictly before exit submission), submit exits only for filled entries sized to actual filled contracts, gate unscaled ETF-to-futures comparisons unless explicit `price_scales` are provided, and mark study totals `None` whenever any opened trade remains unclosed.

## Usage

Install the isolated optional lock (never combined with `numeric`, `nautilus`, or `gsquant`, because `hftbacktest` pins `numpy==2.2.6`):

```bash
python3.12 -m venv /tmp/vertex-hft
/tmp/vertex-hft/bin/python -m pip install --no-deps --require-hashes --only-binary=:all: \
  -r services/research/requirements-hftbacktest-linux-py312.lock
```

Run the offline optional-backend test suite:

```bash
cd services/research
PYTHONPATH=. VERTEX_REQUIRE_HFTBACKTEST=1 /tmp/vertex-hft/bin/python -m pytest -v \
  tests/test_l2_fill_models.py tests/test_hftbacktest_fills.py
```

Run a noise-band futures study with a local L2 capture (stored outside the repository):

```bash
PYTHONPATH=services/research /tmp/vertex-hft/bin/python -m strategies.noise_band_futures_run \
  --qqq /path/to/qqq.csv --ndx /path/to/ndx.json --qqq-daily /path/to/qqq-daily.json \
  --l2-feed /path/to/mnq-l2.jsonl --fill-backend hftbacktest --fill-mode passive_entry \
  --out /tmp/noise-band-l2.json
```
