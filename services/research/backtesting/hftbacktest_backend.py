"""Optional hftbacktest 2.4.4 (MIT) adapter for the FillModel and SimulationEngine ports.

Research only, strictly offline. Uses ``HashMapMarketDepthBacktest`` over validated
in-memory L2/tick ``event_dtype`` arrays. Never imports live connectors, never contacts
the network, and never authorizes an order.

Importing this module does NOT import ``hftbacktest`` or ``numpy``. Callers in the base
environment get ``HftBacktestUnavailable`` with the pinned lock install command when
invoking ``require()`` or ``simulate_fills()``.
"""
from __future__ import annotations

import hashlib
import importlib.metadata
import math
import time
import tracemalloc
from dataclasses import dataclass
from typing import Any

from .fill_models import (
    FeeSchedule,
    FillOrderIntent,
    FillSimulationReport,
    FillSimulationRequest,
    FillStatus,
    LatencyConfig,
    QueueModelKind,
    SimulatedFill,
    ZERO_LATENCY,
    compute_slippage_ticks,
    summarize_fills,
)
from .l2_feed import (
    InstrumentSpec,
    L2_FEED_FORMAT,
    L2DataGapError,
    L2Feed,
    qualify_l2_feed,
)
from .lineage import Pin, timestamp
from .planner import EngineDescriptor, SandboxReceipt, SimulationOutput, SimulationRequest
from .ports import PublicBoundary, capture_json, require_hash

HFTBACKTEST_VERSION = "2.4.4"
ENGINE_ID = f"hftbacktest-{HFTBACKTEST_VERSION}"
INSTALL_HINT = (
    "install the pinned lock: python -m pip install --no-deps --require-hashes --only-binary=:all: "
    "-r services/research/requirements-hftbacktest-linux-py312.lock"
)
MODELED_ASSUMPTIONS: tuple[str, ...] = ("commission", "spread", "slippage", "latency", "partial-fill")
SUPPORTED_FORMATS: tuple[str, ...] = (L2_FEED_FORMAT,)
ENGINE_CODE_DIGEST = hashlib.sha256(f"vertex-hftbacktest-fills:{HFTBACKTEST_VERSION}".encode()).hexdigest()
SANDBOX_POLICY_DIGEST = hashlib.sha256(b"vertex-research-offline-hftbacktest-sandbox-v1").hexdigest()
_QTY_EPS = 1e-9


class HftBacktestUnavailable(RuntimeError):
    """hftbacktest is missing or not the pinned version."""


def require() -> None:
    """Raise HftBacktestUnavailable unless the pinned hftbacktest version is installed."""
    try:
        version = importlib.metadata.version("hftbacktest")
    except importlib.metadata.PackageNotFoundError as exc:
        raise HftBacktestUnavailable(f"hftbacktest is not installed; {INSTALL_HINT}") from exc
    if version != HFTBACKTEST_VERSION:
        raise HftBacktestUnavailable(
            f"hftbacktest {version} found, {HFTBACKTEST_VERSION} is pinned; {INSTALL_HINT}"
        )


def _modules() -> dict[str, Any]:
    require()
    import hftbacktest as hbt
    import hftbacktest.order as hbt_order
    import hftbacktest.types as hbt_types
    import numpy as np

    return {
        "hbt": hbt,
        "order": hbt_order,
        "types": hbt_types,
        "np": np,
    }


def _to_event_array(feed: L2Feed, m: dict[str, Any], *, sentinel_ts_ns: int | None = None) -> Any:
    """Convert normalized L2 ``BookEvent`` records into an hftbacktest ``event_dtype`` array.

    When ``sentinel_ts_ns`` is provided strictly past ``feed.end_ts_ns`` and all scheduled
    actions, a no-op ``LOCAL_EVENT`` sentinel is appended so ``wait_next_feed`` advances
    ``current_timestamp`` cleanly through ``feed.end_ts_ns`` instead of stopping early
    with ``EndOfData`` at the penultimate event timestamp.
    """
    hbt = m["hbt"]
    np = m["np"]

    kind_flags = {
        "depth_snapshot": hbt.DEPTH_SNAPSHOT_EVENT,
        "depth_update": hbt.DEPTH_EVENT,
        "depth_clear": hbt.DEPTH_CLEAR_EVENT,
        "trade": hbt.TRADE_EVENT,
    }
    side_flags = {
        "buy": hbt.BUY_EVENT,
        "sell": hbt.SELL_EVENT,
        "none": 0,
    }
    base_flags = hbt.EXCH_EVENT | hbt.LOCAL_EVENT

    rows: list[tuple[int, int, int, float, float, int, int, float]] = []
    for ev in feed.events:
        if ev.kind == "depth_clear":
            if ev.side == "none":
                # Clear both sides cleanly (buy clears >= -inf; sell clears <= +inf).
                rows.append((base_flags | hbt.DEPTH_CLEAR_EVENT | hbt.BUY_EVENT, ev.exch_ts_ns, ev.local_ts_ns, -math.inf, 0.0, ev.order_id, 0, 0.0))
                rows.append((base_flags | hbt.DEPTH_CLEAR_EVENT | hbt.SELL_EVENT, ev.exch_ts_ns, ev.local_ts_ns, math.inf, 0.0, ev.order_id, 0, 0.0))
            elif ev.side == "sell":
                clear_px = math.inf if ev.price == 0.0 else ev.price
                rows.append((base_flags | hbt.DEPTH_CLEAR_EVENT | hbt.SELL_EVENT, ev.exch_ts_ns, ev.local_ts_ns, clear_px, 0.0, ev.order_id, 0, 0.0))
            else:
                clear_px = -math.inf if ev.price == 0.0 else ev.price
                rows.append((base_flags | hbt.DEPTH_CLEAR_EVENT | hbt.BUY_EVENT, ev.exch_ts_ns, ev.local_ts_ns, clear_px, 0.0, ev.order_id, 0, 0.0))
            continue
        flags = base_flags | kind_flags[ev.kind] | side_flags[ev.side]
        rows.append((flags, ev.exch_ts_ns, ev.local_ts_ns, ev.price, ev.qty, ev.order_id, 0, 0.0))

    if sentinel_ts_ns is not None and sentinel_ts_ns > feed.end_ts_ns:
        rows.append((hbt.LOCAL_EVENT, sentinel_ts_ns, sentinel_ts_ns, 0.0, 0.0, 0, 0, 0.0))

    ev_arr = np.zeros(len(rows), dtype=m["types"].event_dtype)
    for i, row in enumerate(rows):
        ev_arr[i] = row
    return ev_arr


def _configure_queue_model(asset: Any, queue_model: QueueModelKind) -> Any:
    if queue_model == "risk_adverse":
        return asset.risk_adverse_queue_model()
    if queue_model == "power_prob_2":
        return asset.power_prob_queue_model(2.0)
    if queue_model == "power_prob_3":
        return asset.power_prob_queue_model(3.0)
    if queue_model == "log_prob":
        return asset.log_prob_queue_model()
    if queue_model == "log_prob_2":
        return asset.log_prob_queue_model2()
    raise ValueError(f"unsupported queue_model: {queue_model!r}")


def _bbo(depth: Any) -> tuple[float | None, float | None]:
    bid = float(depth.best_bid)
    ask = float(depth.best_ask)
    return (
        bid if math.isfinite(bid) and bid > 0 else None,
        ask if math.isfinite(ask) and ask > 0 else None,
    )


@dataclass
class _OrderTracker:
    intent: FillOrderIntent
    bbo_bid: float | None = None
    bbo_ask: float | None = None
    submitted: bool = False
    pending_cancel: bool = False
    cancel_sent: bool = False
    cum_filled: float = 0.0
    cum_notional: float = 0.0
    cum_fee: float = 0.0
    last_exch_ts: int | None = None
    maker: bool = False
    multilevel_collapsed: bool = False


class HftBacktestFillModel:
    """Offline queue/latency ``FillModel`` backed by ``hftbacktest`` 2.4.4 (MIT)."""

    engine_id: str = ENGINE_ID

    def simulate_fills(self, request: FillSimulationRequest) -> FillSimulationReport:
        m = _modules()
        qualification = qualify_l2_feed(
            request.feed,
            instrument=request.instrument,
            intent_ts_ns=[i.submit_ts_ns for i in request.intents],
            require_trades=True,
        )
        if not qualification.qualified:
            raise L2DataGapError(
                f"L2 feed failed qualification for {request.instrument.symbol}: {', '.join(qualification.reasons)}",
                reasons=qualification.reasons,
            )

        hbt_mod = m["hbt"]
        ord_mod = m["order"]

        # Build chronological action schedule: (timestamp_ns, priority, action, order_id)
        # Priority 0 = submit before 1 = cancel when timestamps coincide.
        schedule: list[tuple[int, int, str, int]] = []
        for intent in request.intents:
            schedule.append((intent.submit_ts_ns, 0, "submit", intent.order_id))
            if intent.cancel_after_ns is not None:
                schedule.append((intent.submit_ts_ns + intent.cancel_after_ns, 1, "cancel", intent.order_id))
        schedule.sort(key=lambda item: (item[0], item[1], item[3]))

        # Append a local no-op sentinel past feed end, all actions, and deferred cancel round-trips
        # so wait_next_feed advances current_timestamp cleanly when submit_ts_ns == feed.end_ts_ns.
        round_trip_ns = request.latency.entry_latency_ns + request.latency.response_latency_ns
        drain_until = max(request.feed.end_ts_ns, schedule[-1][0]) + 2 * round_trip_ns + 1_000_000_000
        ev_arr = _to_event_array(request.feed, m, sentinel_ts_ns=drain_until + 1_000_000_000)

        asset = (
            hbt_mod.BacktestAsset()
            .data(ev_arr)
            .linear_asset(request.instrument.contract_multiplier)
            .tick_size(request.instrument.tick_size)
            .lot_size(request.instrument.lot_size)
            .constant_order_latency(
                request.latency.entry_latency_ns,
                request.latency.response_latency_ns,
            )
            .trading_qty_fee_model(
                request.fees.maker_per_contract_usd,
                request.fees.taker_per_contract_usd,
            )
        )
        asset = _configure_queue_model(asset, request.queue_model)
        asset = asset.partial_fill_exchange() if request.partial_fills else asset.no_partial_fill_exchange()

        tif_map = {
            "gtc": hbt_mod.GTC,
            "gtx": hbt_mod.GTX,
            "ioc": ord_mod.IOC,
            "fok": ord_mod.FOK,
        }
        type_map = {
            "limit": hbt_mod.LIMIT,
            "market": hbt_mod.MARKET,
        }
        status_map: dict[int, FillStatus] = {
            ord_mod.FILLED: "filled",
            ord_mod.PARTIALLY_FILLED: "partially_filled",
            ord_mod.CANCELED: "canceled",
            ord_mod.EXPIRED: "expired",
            ord_mod.NEW: "open",
            ord_mod.REJECTED: "rejected",
        }

        trackers: dict[int, _OrderTracker] = {
            intent.order_id: _OrderTracker(intent=intent) for intent in request.intents
        }
        terminal_statuses = (ord_mod.FILLED, ord_mod.CANCELED, ord_mod.EXPIRED, ord_mod.REJECTED)

        def poll_orders(engine: Any) -> None:
            orders_view = engine.orders(0)
            for oid, tr in trackers.items():
                if not tr.submitted:
                    continue
                o = orders_view.get(oid)
                if o is None:
                    continue
                cum_now = round(float(o.qty) - float(o.leaves_qty), 9)
                if cum_now > tr.cum_filled + _QTY_EPS:
                    delta = cum_now - tr.cum_filled
                    chunk_qty = float(o.exec_qty)
                    chunk_px = float(o.exec_price)
                    if chunk_qty > 0 and abs(delta - chunk_qty) > _QTY_EPS:
                        # Upstream PartialFillExchange collapses multi-level sweeps within a
                        # single timestamp into the marginal level's exec_price/exec_qty.
                        # Using chunk_px over delta is conservative (worst swept price) while
                        # preserving exact total filled quantity (qty - leaves_qty).
                        tr.multilevel_collapsed = True
                    tr.cum_notional += delta * chunk_px
                    tr.cum_filled = cum_now
                    is_maker = bool(o.arr["maker"][0])
                    if is_maker:
                        tr.maker = True
                    fee_rate = (
                        request.fees.maker_per_contract_usd
                        if is_maker
                        else request.fees.taker_per_contract_usd
                    )
                    tr.cum_fee += delta * fee_rate
                    exch_ts = int(o.exch_timestamp)
                    if exch_ts > 0:
                        tr.last_exch_ts = exch_ts
                if tr.pending_cancel and not tr.cancel_sent:
                    status_now = int(o.status)
                    if status_now in terminal_statuses:
                        tr.pending_cancel = False
                    elif status_now in (ord_mod.NEW, ord_mod.PARTIALLY_FILLED) and bool(o.cancellable):
                        engine.cancel(0, oid, False)
                        tr.cancel_sent = True
                        tr.pending_cancel = False

        def advance_to(engine: Any, target_ts_ns: int) -> None:
            # Step with wait_next_feed(include_order_resp=True) so intermediate partial fills are observed.
            while engine.current_timestamp < target_ts_ns:
                remaining = target_ts_ns - engine.current_timestamp
                rc = engine.wait_next_feed(True, remaining)
                poll_orders(engine)
                if rc in (0, 1):
                    break

        engine = hbt_mod.HashMapMarketDepthBacktest([asset])
        try:
            engine.elapse(0)
            for action_ts, _prio, action, oid in schedule:
                advance_to(engine, action_ts)
                tr = trackers[oid]
                intent = tr.intent
                if action == "submit":
                    bid, ask = _bbo(engine.depth(0))
                    tr.bbo_bid = bid
                    tr.bbo_ask = ask
                    px = intent.limit_price
                    if intent.order_type == "market" and px <= 0:
                        px = (ask if intent.side == "buy" else bid) or request.instrument.tick_size
                    if intent.side == "buy":
                        engine.submit_buy_order(
                            0, oid, px, intent.qty, tif_map[intent.time_in_force], type_map[intent.order_type], False
                        )
                    else:
                        engine.submit_sell_order(
                            0, oid, px, intent.qty, tif_map[intent.time_in_force], type_map[intent.order_type], False
                        )
                    tr.submitted = True
                    poll_orders(engine)
                elif action == "cancel":
                    if tr.submitted and not tr.cancel_sent:
                        tr.pending_cancel = True
                        poll_orders(engine)

            # Drain remaining events, deferred cancels, and in-flight responses through feed end.
            advance_to(engine, drain_until)
            poll_orders(engine)

            orders_view = engine.orders(0)
            fills: list[SimulatedFill] = []
            for intent in request.intents:
                tr = trackers[intent.order_id]
                o = orders_view.get(intent.order_id)
                raw_status = int(o.status) if o is not None else ord_mod.NONE
                status: FillStatus = status_map.get(raw_status, "open")
                if tr.cum_filled >= intent.qty - _QTY_EPS:
                    status = "filled"
                elif tr.cum_filled > _QTY_EPS and status == "open":
                    status = "partially_filled"
                avg_px = round(tr.cum_notional / tr.cum_filled, 6) if tr.cum_filled > _QTY_EPS else None
                slip = compute_slippage_ticks(
                    side=intent.side,
                    fill_price=avg_px,
                    bbo_bid=tr.bbo_bid,
                    bbo_ask=tr.bbo_ask,
                    tick_size=request.instrument.tick_size,
                )
                fills.append(
                    SimulatedFill(
                        order_id=intent.order_id,
                        tag=intent.tag,
                        side=intent.side,
                        order_type=intent.order_type,
                        time_in_force=intent.time_in_force,
                        status=status,
                        requested_qty=intent.qty,
                        filled_qty=round(tr.cum_filled, 6),
                        avg_fill_price=avg_px,
                        submit_ts_ns=intent.submit_ts_ns,
                        exch_ts_ns=tr.last_exch_ts,
                        bbo_at_submit_bid=tr.bbo_bid,
                        bbo_at_submit_ask=tr.bbo_ask,
                        slippage_ticks=slip,
                        fee_usd=round(tr.cum_fee, 6),
                        maker=tr.maker,
                        multilevel_collapsed=tr.multilevel_collapsed,
                    )
                )
        finally:
            engine.close()

        return summarize_fills(
            engine_id=self.engine_id,
            request=request,
            qualification=qualification,
            fills=tuple(fills),
        )


class HftBacktestSimulationEngine:
    """``backtesting.planner.SimulationEngine`` adapter around ``HftBacktestFillModel``.

    Enforces the replay boundary: ``describe()`` advertises ``vertex.l2-book-events.v1``
    as its sole supported format, so ``BacktestPlanner`` automatically blocks OHLCV bar
    datasets or missing content (data gaps) before ``simulate()`` can ever run.

    Requires an explicit ``PublicBoundary`` for canonical assumption sealing (no native
    JSON fallback) and defaults to ``limits_enforced=False`` because in-process Python
    execution cannot self-attest OS/container resource or network isolation; an external
    sandbox host must explicitly attest enforcement with ``limits_enforced=True``.
    """

    def __init__(
        self,
        *,
        instrument: InstrumentSpec,
        intents: tuple[FillOrderIntent, ...],
        boundary: PublicBoundary,
        latency: LatencyConfig = ZERO_LATENCY,
        queue_model: QueueModelKind = "risk_adverse",
        fees: FeeSchedule = FeeSchedule(),
        partial_fills: bool = True,
        sandbox_policy_digest: str = SANDBOX_POLICY_DIGEST,
        limits_enforced: bool = False,
    ) -> None:
        if not isinstance(boundary, PublicBoundary):
            raise TypeError("HftBacktestSimulationEngine requires a PublicBoundary instance")
        if type(limits_enforced) is not bool:
            raise TypeError("limits_enforced must be a bool")
        require_hash(sandbox_policy_digest)
        self._instrument = instrument
        self._intents = tuple(intents)
        self._boundary = boundary
        self._latency = latency
        self._queue_model = queue_model
        self._fees = fees
        self._partial_fills = partial_fills
        self._sandbox_policy_digest = sandbox_policy_digest
        self._limits_enforced = limits_enforced
        self._fill_model = HftBacktestFillModel()

    @property
    def limits_enforced(self) -> bool:
        return self._limits_enforced

    def describe(self) -> EngineDescriptor:
        return EngineDescriptor(
            pin=Pin("hftbacktest-fills", HFTBACKTEST_VERSION, ENGINE_CODE_DIGEST),
            modeled_assumptions=MODELED_ASSUMPTIONS,
            supported_formats=SUPPORTED_FORMATS,
            sandbox_policy_digest=self._sandbox_policy_digest,
            simulation_only=True,
        )

    def simulate(self, request: SimulationRequest) -> SimulationOutput:
        require()
        plan = request.plan
        if plan.status != "ready" or plan.lineage is None or plan.strategy is None or plan.run is None:
            raise ValueError("HftBacktestSimulationEngine requires a ready BacktestPlan")

        if len(plan.datasets) != len(plan.request.datasets):
            raise ValueError("HftBacktestSimulationEngine requires aligned plan datasets and request datasets")

        l2_matches = [
            (idx, ds)
            for idx, ds in enumerate(plan.request.datasets)
            if ds.content_format == L2_FEED_FORMAT
        ]
        if not l2_matches:
            raise L2DataGapError(
                f"expected exactly one {L2_FEED_FORMAT} dataset with content_bytes",
                reasons=("l2_feed_missing",),
            )
        if len(l2_matches) > 1:
            raise L2DataGapError(
                f"expected exactly one {L2_FEED_FORMAT} dataset with content_bytes, found {len(l2_matches)}",
                reasons=("l2_multiple_feeds_unsupported",),
            )
        l2_index, ds = l2_matches[0]
        if ds.content_bytes is None:
            raise L2DataGapError(
                f"expected exactly one {L2_FEED_FORMAT} dataset with content_bytes",
                reasons=("l2_feed_missing",),
            )

        digests_list: list[str] = []
        total_input_bytes = 0
        decoded_manifests: list[dict[str, Any]] = []
        for idx, (item, artifact) in enumerate(zip(plan.request.datasets, plan.datasets, strict=True)):
            if item.content_bytes is None:
                raise ValueError(f"dataset at index {idx} is missing content_bytes")
            manifest = artifact.decode()
            if not isinstance(manifest, dict):
                raise ValueError(f"dataset manifest at index {idx} must be a JSON object")
            digest = hashlib.sha256(item.content_bytes).hexdigest()
            if manifest.get("contentHash") != digest:
                raise ValueError(f"dataset manifest contentHash at index {idx} does not match content_bytes")
            digests_list.append(digest)
            total_input_bytes += len(item.content_bytes)
            decoded_manifests.append(manifest)

        matched_manifest = decoded_manifests[l2_index]
        matched_sources = matched_manifest.get("sources")
        if not isinstance(matched_sources, list) or not matched_sources or not isinstance(matched_sources[0], dict):
            raise ValueError("matched L2 dataset manifest has no valid source identity")
        matched_source = matched_sources[0]
        snapshot_id = matched_source.get("snapshotId")
        if not isinstance(snapshot_id, str) or not snapshot_id:
            raise ValueError("matched L2 dataset source identity is missing snapshotId")
        rights_policy_id = matched_manifest.get("entitlementPolicyId")
        if not isinstance(rights_policy_id, str) or not rights_policy_id:
            raise ValueError("matched L2 dataset manifest is missing entitlementPolicyId")

        feed = L2Feed.from_canonical_bytes(ds.content_bytes)
        content_digests = tuple(digests_list)

        t_wall_0 = time.monotonic()
        t_cpu_0 = time.process_time()
        was_tracing = tracemalloc.is_tracing()
        if not was_tracing:
            tracemalloc.start()
        else:
            tracemalloc.reset_peak()
        try:
            report = self._fill_model.simulate_fills(
                FillSimulationRequest(
                    instrument=self._instrument,
                    feed=feed,
                    intents=self._intents,
                    latency=self._latency,
                    queue_model=self._queue_model,
                    fees=self._fees,
                    partial_fills=self._partial_fills,
                )
            )
            _, peak_traced = tracemalloc.get_traced_memory()
        finally:
            if not was_tracing:
                tracemalloc.stop()
        wall_ms = max(0, int((time.monotonic() - t_wall_0) * 1000))
        cpu_ms = max(0, int((time.process_time() - t_cpu_0) * 1000))
        measured_peak_bytes = max(int(peak_traced), total_input_bytes)
        # Canonical exact-decimal strings matching BacktestPlanner AcceptanceCriterion._decimal.
        def _canonical_decimal(value: float) -> str:
            text = f"{value:.6f}".rstrip("0").rstrip(".")
            return "0" if text in ("", "-0") else text

        metrics: dict[str, str] = {
            "fill_rate": _canonical_decimal(report.fill_rate),
            "total_fees_usd": _canonical_decimal(report.total_fees_usd),
            "filled_order_count": str(sum(1 for f in report.fills if f.filled_qty > 0)),
        }
        if report.mean_slippage_ticks is not None:
            metrics["mean_slippage_ticks"] = _canonical_decimal(report.mean_slippage_ticks)
        economics_payload = {
            "metricScope": "out-of-sample",
            "metrics": metrics,
            "engineId": report.engine_id,
            "instrument": report.instrument.symbol,
            "queueModel": report.queue_model,
            "partialFills": report.partial_fills,
            "latencyNs": {
                "entry": report.latency.entry_latency_ns,
                "response": report.latency.response_latency_ns,
            },
            "feedDigest": report.qualification.feed_digest,
            "isSynthetic": report.qualification.is_synthetic,
            "label": report.label,
            "executionAuthorized": False,
        }
        economics_bytes = capture_json(
            economics_payload, maximum_bytes=plan.request.budget.maximum_input_bytes
        )

        isolation_evidence_id = f"hftbacktest-sandbox-{plan.lineage.digest[:12]}"
        limitations = [
            "Research simulation evidence only; no execution authority",
            "Synthetic fixture data" if feed.is_synthetic else "Historical L2 replay",
        ]
        if not self._limits_enforced:
            limitations.append(
                "In-process simulation without external sandbox limit enforcement attestation"
            )
        isolation_evidence = {
            "schemaVersion": "1.0.0",
            "evidenceId": isolation_evidence_id,
            "collectionId": "hftbacktest-fill-simulation",
            "snapshotId": snapshot_id,
            "sourceType": "derived-analysis",
            "sourceUri": f"vertex://research/hftbacktest/{plan.lineage.digest}",
            "sourceIdentity": matched_source,
            "sourceLocator": f"hftbacktest:{HFTBACKTEST_VERSION}",
            "attribution": f"Offline {ENGINE_ID} queue/latency fill simulation",
            "publishedAt": timestamp(plan.request.planned_at),
            "capturedAt": timestamp(plan.request.planned_at),
            "contentHash": hashlib.sha256(economics_bytes).hexdigest(),
            "claim": f"Simulated {len(report.fills)} replay intents against L2 feed {feed.source_id}",
            "method": f"{ENGINE_ID} ({report.queue_model})",
            "limitations": limitations,
            "acceptanceStatus": "unreviewed",
            "rightsPolicyId": rights_policy_id,
            "untrustedContent": False,
        }
        evidence_bytes = capture_json(
            isolation_evidence, maximum_bytes=plan.request.budget.maximum_input_bytes
        )

        assumption_records = [a.record() for a in plan.request.lineage.assumptions]
        assumption_digest = self._boundary.internal("internal.Assumptions.v1", assumption_records).digest

        sandbox = SandboxReceipt(
            policy_digest=self._sandbox_policy_digest,
            budget=plan.request.budget,
            limits_enforced=self._limits_enforced,
            network_used=False,
            execution_authority_used=False,
            input_bytes=total_input_bytes,
            events_processed=len(feed.events),
            peak_memory_bytes=measured_peak_bytes,
            cpu_ms=cpu_ms,
            wall_ms=wall_ms,
            isolation_evidence_id=isolation_evidence_id,
        )

        return SimulationOutput(
            lineage_digest=plan.lineage.digest,
            strategy_digest=plan.strategy.digest,
            engine_pin=self.describe().pin,
            dataset_content_digests=content_digests,
            assumption_digest=assumption_digest,
            economics_bytes=economics_bytes,
            evidence_bytes=(evidence_bytes,),
            modeled_assumptions=MODELED_ASSUMPTIONS,
            sandbox=sandbox,
            data_complete=True,
            point_in_time_enforced=True,
            economics_simulated=True,
            status="completed",
        )


__all__ = [
    "ENGINE_CODE_DIGEST",
    "ENGINE_ID",
    "HFTBACKTEST_VERSION",
    "HftBacktestFillModel",
    "HftBacktestSimulationEngine",
    "HftBacktestUnavailable",
    "INSTALL_HINT",
    "MODELED_ASSUMPTIONS",
    "SANDBOX_POLICY_DIGEST",
    "SUPPORTED_FORMATS",
    "require",
]
