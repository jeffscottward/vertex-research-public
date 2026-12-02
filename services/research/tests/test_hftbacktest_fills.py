"""Optional-backend tests for hftbacktest 2.4.4 queue/latency fill simulation.

Runs offline with all network sockets blocked. Skips in the base environment unless
VERTEX_REQUIRE_HFTBACKTEST=1 is set (which scripts/ci/research-python.sh sets in the
pinned hftbacktest lock environment, so a missing package fails instead of skipping).
"""
from __future__ import annotations

import hashlib
import inspect
import json
import os
import socket
from dataclasses import replace
from datetime import UTC, date, datetime

import pytest

from backtesting import hftbacktest_backend
from backtesting.fill_models import (
    FeeSchedule,
    FillModel,
    FillOrderIntent,
    FillSimulationRequest,
    LatencyConfig,
    RETAIL_IBKR_CME_LATENCY,
    TopOfBookReferenceFillModel,
    ZERO_LATENCY,
)
from backtesting.futures_fills import (
    evaluate_amt_fills,
    evaluate_noise_band_fills,
    session_minute_to_utc_ns,
)
from backtesting.hftbacktest_backend import (
    HFTBACKTEST_VERSION,
    HftBacktestFillModel,
    HftBacktestSimulationEngine,
)
from backtesting.l2_feed import BookEvent, CME_FUTURES_SPECS, L2_FEED_FORMAT, L2DataGapError, L2Feed
from backtesting.lineage import (
    ASSUMPTION_KINDS,
    LEAKAGE_KINDS,
    AcceptanceCriterion,
    DataPin,
    ForwardCriteria,
    LineageInputs,
    ModelAssumption,
    Pin,
    PointInTimeEvidence,
    TimeWindow,
    TrialRegistry,
    WalkForwardFold,
)
from backtesting.planner import (
    BacktestPlanner,
    BacktestRequest,
    DatasetInput,
    EngineDescriptor,
    SimulationRequest,
)
from backtesting.ports import PortUnavailable, PublicBoundary, ResourceBudget
from strategies.noise_band import FuturesTrade
from strategies.order_flow_amt.rules import Trade as AmtTrade


def _installed() -> bool:
    if os.environ.get("VERTEX_REQUIRE_HFTBACKTEST") == "1":
        hftbacktest_backend.require()  # CI hftbacktest run fails here instead of skipping
        return True
    try:
        hftbacktest_backend.require()
        return True
    except hftbacktest_backend.HftBacktestUnavailable:
        return False


pytestmark = [
    pytest.mark.skipif(not _installed(), reason="optional hftbacktest 2.4.4 backend not installed"),
]


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def refuse(*_args, **_kwargs):
        raise AssertionError("hftbacktest tests must run strictly offline")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)
    monkeypatch.setattr(socket, "getaddrinfo", refuse)


def _queue_feed(t0: int = 1_700_000_000_000_000_000) -> L2Feed:
    """ES L2 feed: 10 lots ahead at bid 5000.00; 6 trade at +500ms, 5 more at +1500ms."""
    return L2Feed(
        source_id="synthetic-es-queue",
        symbol="ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 10.0),
            # 6 lots trade at 5000.00 (less than 10 ahead -> risk-adverse stays unfilled)
            BookEvent("trade", "sell", t0 + 500_000_000, t0 + 500_000_000, 5000.00, 6.0),
            BookEvent("depth_update", "buy", t0 + 500_000_000, t0 + 500_000_000, 5000.00, 4.0),
            # 5 more lots trade at 5000.00 (total 11 >= 10 + 1 -> risk-adverse fills here)
            BookEvent("trade", "sell", t0 + 1_500_000_000, t0 + 1_500_000_000, 5000.00, 5.0),
            BookEvent("depth_update", "buy", t0 + 1_500_000_000, t0 + 1_500_000_000, 5000.00, 0.0),
            BookEvent("depth_update", "buy", t0 + 2_000_000_000, t0 + 2_000_000_000, 4999.75, 10.0),
        ),
    )


def _latency_feed(t0: int = 1_700_000_000_000_000_000) -> L2Feed:
    """ES L2 feed: best ask 5000.25 x 2 vanishes at +5ms, leaving 5000.50 x 5."""
    return L2Feed(
        source_id="synthetic-es-latency",
        symbol="ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 2.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.50, 5.0),
            BookEvent("trade", "buy", t0 + 5_000_000, t0 + 5_000_000, 5000.25, 2.0),
            BookEvent("depth_update", "sell", t0 + 5_000_000, t0 + 5_000_000, 5000.25, 0.0),
            BookEvent("depth_update", "buy", t0 + 1_000_000_000, t0 + 1_000_000_000, 5000.00, 10.0),
        ),
    )


def test_hftbacktest_backend_never_references_live_connector():
    src = inspect.getsource(hftbacktest_backend)
    assert "LiveInstrument" not in src
    assert "LIVE_FEATURE" not in src


def test_queue_position_monotonicity_vs_zero_queue_reference():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    feed = _queue_feed(t0)

    # Cancel at +900ms (after 6/10 ahead traded, before the second 5-lot trade at +1500ms).
    # Zero-queue reference fills optimistically at +500ms; risk_adverse hftbacktest misses the fill and cancels!
    req = FillSimulationRequest(
        instrument=es,
        feed=feed,
        intents=(
            FillOrderIntent(
                1, "buy", "limit", "gtc", 1.0, 5000.00, t0 + 1_000_000, cancel_after_ns=900_000_000, tag="passive-bid"
            ),
        ),
        latency=LatencyConfig(10_000_000, 10_000_000),
        queue_model="risk_adverse",
        fees=FeeSchedule(0.50, 1.50),
    )
    hft = HftBacktestFillModel()
    assert isinstance(hft, FillModel)
    ref = TopOfBookReferenceFillModel()

    rep_hft = hft.simulate_fills(req)
    rep_ref = ref.simulate_fills(req)

    assert rep_ref.fills[0].status == "filled"
    assert rep_hft.fills[0].status == "canceled"
    assert rep_hft.fills[0].filled_qty == 0.0
    assert rep_hft.fill_rate <= rep_ref.fill_rate
    assert rep_hft.execution_authorized is False

    # Without early cancel: waits until +1500ms when cumulative 11 >= 10 + 1, then fills as maker!
    req_wait = FillSimulationRequest(
        instrument=es,
        feed=feed,
        intents=(FillOrderIntent(1, "buy", "limit", "gtc", 1.0, 5000.00, t0 + 1_000_000, tag="passive-hold"),),
        latency=LatencyConfig(10_000_000, 10_000_000),
        queue_model="risk_adverse",
        fees=FeeSchedule(0.50, 1.50),
    )
    rep_wait = hft.simulate_fills(req_wait)
    fill = rep_wait.fills[0]
    assert fill.status == "filled"
    assert fill.avg_fill_price == 5000.00
    assert fill.filled_qty == 1.0
    assert fill.exch_ts_ns == t0 + 1_500_000_000
    assert fill.maker is True
    assert fill.fee_usd == pytest.approx(0.50)
    # Passive bid fill vs 5000.25 ask at submit = -1.0 tick slippage (spread capture)
    assert fill.slippage_ticks == pytest.approx(-1.0)


def test_latency_adverse_selection_matches_between_zero_and_retail_latency():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    feed = _latency_feed(t0)
    hft = HftBacktestFillModel()

    intent = FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5000.50, t0 + 1_000_000, tag="entry")
    rep_zero = hft.simulate_fills(FillSimulationRequest(es, feed, (intent,), latency=ZERO_LATENCY))
    rep_15ms = hft.simulate_fills(FillSimulationRequest(es, feed, (intent,), latency=RETAIL_IBKR_CME_LATENCY))

    assert rep_zero.fills[0].avg_fill_price == 5000.25
    assert rep_zero.fills[0].slippage_ticks == pytest.approx(0.0)
    assert rep_15ms.fills[0].bbo_at_submit_ask == 5000.25
    assert rep_15ms.fills[0].avg_fill_price == 5000.50
    assert rep_15ms.fills[0].slippage_ticks == pytest.approx(1.0)
    assert rep_15ms.fills[0].exch_ts_ns == t0 + 16_000_000


def test_time_separated_partial_fills_and_multilevel_characterization():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    hft = HftBacktestFillModel()

    # 1. Time-separated passive partial fills: 5 ahead, 7 trade at +500ms (fills 2), 4 trade at +1000ms (fills 3)
    partial_feed = L2Feed(
        "synthetic-partial",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 5.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 10.0),
            BookEvent("trade", "sell", t0 + 500_000_000, t0 + 500_000_000, 5000.00, 7.0),
            BookEvent("depth_update", "buy", t0 + 500_000_000, t0 + 500_000_000, 5000.00, 3.0),
            BookEvent("trade", "sell", t0 + 1_000_000_000, t0 + 1_000_000_000, 5000.00, 4.0),
            BookEvent("depth_update", "buy", t0 + 1_000_000_000, t0 + 1_000_000_000, 5000.00, 0.0),
            BookEvent("depth_update", "buy", t0 + 1_500_000_000, t0 + 1_500_000_000, 4999.75, 10.0),
        ),
    )
    rep_part = hft.simulate_fills(
        FillSimulationRequest(
            es,
            partial_feed,
            (FillOrderIntent(1, "buy", "limit", "gtc", 5.0, 5000.00, t0 + 1_000_000),),
            latency=LatencyConfig(10_000_000, 10_000_000),
            fees=FeeSchedule(0.50, 1.50),
            partial_fills=True,
        )
    )
    assert rep_part.fills[0].status == "filled"
    assert rep_part.fills[0].filled_qty == pytest.approx(5.0)
    assert rep_part.fills[0].avg_fill_price == pytest.approx(5000.00)
    assert rep_part.fills[0].fee_usd == pytest.approx(2.50)

    # 2. Multi-level aggressive sweep under PartialFillExchange: exact total filled_qty=5.0, conservative price, flagged
    rep_sweep = hft.simulate_fills(
        FillSimulationRequest(
            es,
            _latency_feed(t0),
            (FillOrderIntent(1, "buy", "limit", "ioc", 5.0, 5000.50, t0 + 1_000_000),),
            latency=ZERO_LATENCY,
            fees=FeeSchedule(0.50, 1.50),
            partial_fills=True,
        )
    )
    assert rep_sweep.fills[0].status == "filled"
    assert rep_sweep.fills[0].filled_qty == pytest.approx(5.0)
    assert rep_sweep.fills[0].avg_fill_price == pytest.approx(5000.50)
    assert rep_sweep.fills[0].fee_usd == pytest.approx(7.50)
    assert rep_sweep.fills[0].multilevel_collapsed is True


@pytest.mark.parametrize("queue_model", ["risk_adverse", "power_prob_2", "power_prob_3", "log_prob", "log_prob_2"])
def test_all_supported_queue_models_execute(queue_model):
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    rep = HftBacktestFillModel().simulate_fills(
        FillSimulationRequest(
            es,
            _queue_feed(t0),
            (FillOrderIntent(1, "buy", "limit", "gtc", 1.0, 5000.00, t0 + 1_000_000),),
            queue_model=queue_model,
        )
    )
    assert rep.queue_model == queue_model
    assert rep.fills[0].status == "filled"


def test_noise_band_and_amt_studies_through_hftbacktest():
    nq = CME_FUTURES_SPECS["NQ"]
    entry_ns = session_minute_to_utc_ns(date(2026, 3, 16), 30)
    exit_ns = session_minute_to_utc_ns(date(2026, 3, 16), 60)

    feed = L2Feed(
        "synthetic-nq-study",
        "NQ",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 19999.75, 10.0),
            BookEvent("depth_snapshot", "sell", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 20000.00, 2.0),
            BookEvent("depth_snapshot", "sell", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 20000.50, 10.0),
            # 5ms after entry submit, the 20000.00 ask disappears -> 15ms latency order walks to 20000.50
            BookEvent("trade", "buy", entry_ns + 5_000_000, entry_ns + 5_000_000, 20000.00, 2.0),
            BookEvent("depth_update", "sell", entry_ns + 5_000_000, entry_ns + 5_000_000, 20000.00, 0.0),
            # At exit time: bid 20009.50, ask 20010.00
            BookEvent("depth_update", "buy", exit_ns - 1_000_000_000, exit_ns - 1_000_000_000, 20009.50, 10.0),
            BookEvent("depth_update", "sell", exit_ns - 1_000_000_000, exit_ns - 1_000_000_000, 20010.00, 10.0),
            BookEvent("trade", "sell", exit_ns + 1_000_000_000, exit_ns + 1_000_000_000, 20009.50, 5.0),
        ),
    )

    tr_nb = FuturesTrade(date(2026, 3, 16), 1, 30, 20000.0, 60, 20010.0, "stop", 10.0, 198.0)
    ev_nb = evaluate_noise_band_fills(
        [tr_nb], instrument=nq, feed=feed, fill_model=HftBacktestFillModel(), latency=RETAIL_IBKR_CME_LATENCY
    )
    assert ev_nb.status == "evaluated"
    assert ev_nb.engine_id == f"hftbacktest-{HFTBACKTEST_VERSION}"
    # Entered 20000.50 (after 15ms latency walk), exited 20009.50 -> 9.0 pts * $20 - $2 = $178.0
    assert ev_nb.l2_net_usd == pytest.approx(178.0)
    assert ev_nb.delta_usd == pytest.approx(-20.0)

    tr_amt = AmtTrade("NQ", "2026-03-16", "A", 1, 5, 6, 12, 20000.0, 20010.0, 19990.0, 20010.0, 10.0, 10.0, "target")
    ev_amt = evaluate_amt_fills(
        [tr_amt], instrument=nq, feed=feed, fill_model=HftBacktestFillModel(), latency=RETAIL_IBKR_CME_LATENCY
    )
    assert ev_amt.status == "evaluated"
    assert ev_amt.l2_net_usd == pytest.approx(178.0)


# --- BacktestPlanner / PublicBoundary replay boundary integration ---------------------------------

class _SyntheticCodec:
    def encode(self, value):
        return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()

    def digest(self, value):
        return hashlib.sha256(self.encode(value)).hexdigest()


class _SpacedCanonicalCodec:
    """Valid JSON canonical codec with distinct byte representation and SHA-256 digest."""

    def encode(self, value):
        return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(", ", ": ")).encode()

    def digest(self, value):
        return hashlib.sha256(self.encode(value)).hexdigest()


class _FixtureAuthority:
    def __init__(self, codec: _SyntheticCodec):
        self.codec = codec
        self.allowed: set[tuple[str, bytes]] = set()
        self.reviewed: set[bytes] = set()

    def allow(self, name: str, payload: dict):
        self.allowed.add((name, self.codec.encode(payload)))

    def allow_review(self, payload: dict):
        self.reviewed.add(self.codec.encode(payload))

    def validate(self, contract_name: str, payload: dict, schema_version: str = "1.0.0") -> bool:
        return schema_version == "1.0.0" and (contract_name, self.codec.encode(payload)) in self.allowed

    def review(self, artifact) -> None:
        if artifact.payload_bytes not in self.reviewed:
            raise ValueError("unreviewed")


def test_hftbacktest_simulation_engine_through_backtest_planner():
    codec = _SyntheticCodec()
    auth = _FixtureAuthority(codec)
    boundary = PublicBoundary(validator=auth, codec=codec)

    es = CME_FUTURES_SPECS["ES"]
    t0 = int(datetime(2026, 1, 12, 14, 30, tzinfo=UTC).timestamp() * 1_000_000_000)
    feed = _latency_feed(t0)
    content_bytes = feed.to_canonical_bytes()
    content_digest = hashlib.sha256(content_bytes).hexdigest()

    engine = HftBacktestSimulationEngine(
        instrument=es,
        intents=(FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5000.50, t0 + 1_000_000, tag="entry"),),
        boundary=boundary,
        latency=RETAIL_IBKR_CME_LATENCY,
    )
    descriptor = engine.describe()
    assert isinstance(descriptor, EngineDescriptor)
    assert engine.limits_enforced is False
    assert descriptor.simulation_only is True
    assert descriptor.supported_formats == (L2_FEED_FORMAT,)
    assert "latency" in descriptor.modeled_assumptions
    assert "partial-fill" in descriptor.modeled_assumptions

    code_pin = Pin("strategy-es-intraday", "1.0.0", "a" * 64)
    calendar_pin = Pin("cme-rth", "1.0.0", "c" * 64)
    source_digest = "d" * 64
    costs = {
        "commissionPerUnit": "1",
        "spreadBps": "1",
        "slippageBps": "2",
        "borrowAnnualBps": "0",
        "impactModel": "hftbacktest-l2-queue",
        "maximumParticipationBps": "100",
    }
    spec = {
        "schemaVersion": "1.0.0",
        "strategyId": "es-intraday-fill-check",
        "version": "1.0.0",
        "sleeve": "quant",
        "hypothesis": "Synthetic ES L2 fill-model replay test",
        "universe": ["ES"],
        "signalSchedule": {"calendar": "cme-rth", "timezone": "UTC", "interval": "tick"},
        "entryRules": [{"ruleId": "e1", "featureId": "f1", "operator": "gt", "threshold": "0", "lookbackBars": 1}],
        "exitRules": [{"ruleId": "x1", "featureId": "f1", "operator": "lte", "threshold": "0", "lookbackBars": 1}],
        "riskLimits": {"maximumLoss": "1", "maximumNotional": "10", "maximumPositions": 1},
        "requiredData": [{"kind": "l2-book-events", "maximumAgeMs": 86_400_000, "pointInTimeRequired": True, "entitlementPolicyId": "rights-a"}],
        "costModel": costs,
        "codeDigest": code_pin.digest,
    }
    dataset = {
        "schemaVersion": "1.0.0",
        "datasetId": "es-l2-synthetic",
        "provider": "synthetic",
        "entitlementPolicyId": "rights-a",
        "instrumentUniverse": ["ES"],
        "startAtInclusive": "2026-01-01T00:00:00Z",
        "endAtExclusive": "2026-01-20T00:00:00Z",
        "captureTime": "2026-01-21T00:00:00Z",
        "dataVintageId": "v1",
        "dataVintageStatus": "available",
        "asOfAt": "2026-01-20T00:00:00Z",
        "adjustmentMethod": "unadjusted",
        "calendar": calendar_pin.identity,
        "contentHash": content_digest,
        "storageRef": "synthetic-memory",
        "retentionPolicy": "synthetic",
        "sources": [{"provider": "synthetic", "sourceId": "src-l2", "snapshotId": "snap-1", "contentHash": source_digest}],
        "gammaProvenance": None,
    }
    evidence = {
        "schemaVersion": "1.0.0",
        "evidenceId": "ev-plan",
        "collectionId": "synthetic",
        "snapshotId": "snap-1",
        "sourceType": "derived-analysis",
        "sourceUri": "https://example.invalid/es-l2",
        "sourceIdentity": dataset["sources"][0],
        "sourceLocator": "synthetic",
        "attribution": "synthetic fixture",
        "publishedAt": "2026-01-01T00:00:00Z",
        "capturedAt": "2026-01-08T00:00:00Z",
        "contentHash": source_digest,
        "claim": "Synthetic L2 fixture",
        "method": "Fixture",
        "limitations": ["Synthetic test data only"],
        "acceptanceStatus": "accepted",
        "rightsPolicyId": "rights-a",
        "untrustedContent": True,
    }
    run = {
        "schemaVersion": "1.0.0",
        "runId": "run-es-l2-1",
        "strategyVersion": "es-intraday-v1",
        "datasetManifestIds": ["es-l2-synthetic"],
        "seed": 7,
        "engineVersion": HFTBACKTEST_VERSION,
        "trainingWindow": {"startAtInclusive": "2026-01-01T00:00:00Z", "endAtExclusive": "2026-01-10T00:00:00Z"},
        "testWindow": {"startAtInclusive": "2026-01-10T00:00:00Z", "endAtExclusive": "2026-01-20T00:00:00Z"},
        "benchmark": "ES",
        "transactionCosts": costs,
        "slippageModel": "hftbacktest-l2-queue",
        "validationMode": "historical",
        "leakageChecks": [{"kind": k, "status": "passed", "evidenceId": "ev-plan"} for k in sorted(LEAKAGE_KINDS)],
        "reviewStatus": "unreviewed",
        "resultsRef": None,
        "forwardSampleCount": 0,
        "gammaProvenance": None,
    }

    assumptions = []
    for kind in sorted(ASSUMPTION_KINDS):
        if kind in descriptor.modeled_assumptions:
            params = (
                {"commissionPerUnit": "1"}
                if kind == "commission"
                else {"spreadBps": "1"}
                if kind == "spread"
                else {"slippageBps": "2", "impactModel": "hftbacktest-l2-queue", "maximumParticipationBps": "100"}
                if kind == "slippage"
                else {"entryLatencyNs": RETAIL_IBKR_CME_LATENCY.entry_latency_ns}
                if kind == "latency"
                else {"partialFills": True}
            )
            assumptions.append(ModelAssumption(kind, "modeled", descriptor.pin, codec.encode(params), ("ev-plan",)))
        else:
            params = (
                {"borrowAnnualBps": "0", "reason": "futures have no equity borrow"}
                if kind == "borrow"
                else {"reason": f"{kind} not applicable to intraday CME futures fill check"}
            )
            assumptions.append(ModelAssumption(kind, "not-applicable", None, codec.encode(params), ("ev-plan",)))

    manifest_bytes = codec.encode(dataset)
    manifest_digest = codec.digest(dataset)
    lineage = LineageInputs(
        strategy_version_id="es-intraday-v1",
        code_pin=code_pin,
        engine_pin=descriptor.pin,
        data_pins=(DataPin("es-l2-synthetic", manifest_digest, content_digest, (source_digest,), calendar_pin, "v1", "ev-plan", ("l2-book-events",)),),
        point_in_time=(
            PointInTimeEvidence(
                "ev-plan", "es-l2-synthetic", "src-l2", source_digest,
                datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC),
                datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC), "v1",
            ),
        ),
        assumptions=tuple(assumptions),
        folds=(
            WalkForwardFold(
                "fold-1",
                TimeWindow(datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC)),
                TimeWindow(datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 20, tzinfo=UTC)),
                datetime(2026, 1, 10, tzinfo=UTC),
                datetime(2026, 1, 10, tzinfo=UTC),
                0,
                0,
                "e" * 64,
                ("ev-plan",),
            ),
        ),
        trials=TrialRegistry(("t1",), "t1", "f" * 64, datetime(2026, 1, 9, tzinfo=UTC), "ev-plan"),
        acceptance_criteria=(AcceptanceCriterion("fill_rate", "gte", "0.5", datetime(2026, 1, 9, tzinfo=UTC), ("ev-plan",)),),
        forward_criteria=ForwardCriteria(
            datetime(2026, 1, 9, tzinfo=UTC),
            datetime(2026, 1, 20, tzinfo=UTC),
            1,
            1,
            1,
            0,
            "1" * 64,
            ("ev-plan",),
        ),
        incidents=(),
        citations=("ev-plan",),
        strategy_frozen_at=datetime(2026, 1, 9, tzinfo=UTC),
    )

    for name, payload in (("StrategySpec", spec), ("DatasetManifest", dataset), ("ResearchEvidence", evidence), ("BacktestRun", run)):
        auth.allow(name, payload)
    auth.allow_review(evidence)

    budget = ResourceBudget(
        maximum_input_bytes=2_000_000,
        maximum_events=10_000,
        maximum_folds=4,
        maximum_trials=10,
        maximum_candidates=10,
        maximum_memory_bytes=256_000_000,
        maximum_cpu_ms=30_000,
        maximum_wall_ms=30_000,
    )
    planned_at = datetime(2026, 1, 22, tzinfo=UTC)
    planner = BacktestPlanner(boundary=boundary, engine=engine, citation_review=auth.review)

    # 1. Passing OHLCV bars to the L2 engine fails closed at plan time (format unsupported)
    bar_req = BacktestRequest(
        codec.encode(spec),
        codec.encode(run),
        (DatasetInput(manifest_bytes, content_bytes, "ohlcv-5m-csv", len(feed.events)),),
        (codec.encode(evidence),),
        lineage,
        budget,
        planned_at,
    )
    bar_plan = planner.plan(bar_req)
    assert bar_plan.status == "inconclusive"
    assert "dataset-format-unsupported" in bar_plan.reasons

    # 2. Passing missing content_bytes (data gap) fails closed at plan time
    gap_req = BacktestRequest(
        codec.encode(spec),
        codec.encode(run),
        (DatasetInput(manifest_bytes, None, L2_FEED_FORMAT, len(feed.events)),),
        (codec.encode(evidence),),
        lineage,
        budget,
        planned_at,
    )
    gap_plan = planner.plan(gap_req)
    assert gap_plan.status == "inconclusive"
    assert "dataset-content-unavailable" in gap_plan.reasons

    # 3. Passing canonical L2 feed plans cleanly and completes through BacktestPlanner.simulate()
    l2_req = BacktestRequest(
        codec.encode(spec),
        codec.encode(run),
        (DatasetInput(manifest_bytes, content_bytes, L2_FEED_FORMAT, len(feed.events)),),
        (codec.encode(evidence),),
        lineage,
        budget,
        planned_at,
    )
    ready_plan = planner.plan(l2_req)
    assert ready_plan.status == "ready", ready_plan.reasons

    # Authorize the dynamic simulation evidence + updated BacktestRun shapes for the fixture validator
    as_of = datetime(2026, 1, 22, 0, 1, tzinfo=UTC)
    orig_validate = auth.validate

    def allow_sim_outputs(contract_name: str, payload: dict, schema_version: str = "1.0.0") -> bool:
        if contract_name in ("ResearchEvidence", "BacktestRun") and schema_version == "1.0.0":
            return True
        return orig_validate(contract_name, payload, schema_version)

    auth.validate = allow_sim_outputs  # type: ignore[method-assign]

    # 3a. Default limits_enforced=False fails closed on sandbox attestation (in-process run)
    unattested = planner.simulate(ready_plan, as_of=as_of)
    assert unattested.status == "incomplete"
    assert unattested.realism_qualified is False
    assert "sandbox-enforcement-not-qualified" in unattested.reasons
    assert unattested.execution_authorized is False
    assert unattested.output is not None
    assert unattested.output.sandbox.limits_enforced is False
    econ = json.loads(unattested.output.economics_bytes.decode())
    assert econ["metricScope"] == "out-of-sample"
    assert econ["metrics"]["fill_rate"] == "1"
    assert econ["metrics"]["mean_slippage_ticks"] == "1"
    assert unattested.output.sandbox.peak_memory_bytes >= len(content_bytes)
    unattested_ev = json.loads(unattested.output.evidence_bytes[0].decode())
    assert any("sandbox" in lim.lower() for lim in unattested_ev["limitations"])

    # 3b. Explicit limits_enforced=True (attested by external sandbox host) qualifies realism
    attested_engine = HftBacktestSimulationEngine(
        instrument=es,
        intents=(FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5000.50, t0 + 1_000_000, tag="entry"),),
        boundary=boundary,
        latency=RETAIL_IBKR_CME_LATENCY,
        limits_enforced=True,
    )
    assert attested_engine.limits_enforced is True
    attested_planner = BacktestPlanner(boundary=boundary, engine=attested_engine, citation_review=auth.review)
    attested_plan = attested_planner.plan(l2_req)
    assert attested_plan.status == "ready", attested_plan.reasons
    completion = attested_planner.simulate(attested_plan, as_of=as_of)
    assert completion.status == "unreviewed", completion.reasons
    assert completion.realism_qualified is True
    assert completion.execution_authorized is False
    assert completion.output is not None
    assert completion.output.sandbox.limits_enforced is True
    assert completion.output.sandbox.peak_memory_bytes >= len(content_bytes)
    attested_ev = json.loads(completion.output.evidence_bytes[0].decode())
    assert not any("without external sandbox" in lim.lower() for lim in attested_ev["limitations"])

    # 4. Tiny memory budget fails closed even when limits_enforced=True because peak_memory_bytes is unclamped
    tiny_budget = ResourceBudget(
        maximum_input_bytes=2_000_000,
        maximum_events=10_000,
        maximum_folds=4,
        maximum_trials=10,
        maximum_candidates=10,
        maximum_memory_bytes=1,
        maximum_cpu_ms=30_000,
        maximum_wall_ms=30_000,
    )
    tiny_req = BacktestRequest(
        codec.encode(spec),
        codec.encode(run),
        (DatasetInput(manifest_bytes, content_bytes, L2_FEED_FORMAT, len(feed.events)),),
        (codec.encode(evidence),),
        lineage,
        tiny_budget,
        planned_at,
    )
    tiny_plan = attested_planner.plan(tiny_req)
    assert tiny_plan.status == "ready"
    tiny_completion = attested_planner.simulate(tiny_plan, as_of=as_of)
    assert tiny_completion.realism_qualified is False
    assert "sandbox-enforcement-not-qualified" in tiny_completion.reasons


def _build_ready_l2_plan(
    *,
    codec,
    limits_enforced: bool = True,
):
    auth = _FixtureAuthority(codec)
    boundary = PublicBoundary(validator=auth, codec=codec)
    es = CME_FUTURES_SPECS["ES"]
    t0 = int(datetime(2026, 1, 12, 14, 30, tzinfo=UTC).timestamp() * 1_000_000_000)
    feed = _latency_feed(t0)
    content_bytes = feed.to_canonical_bytes()
    content_digest = hashlib.sha256(content_bytes).hexdigest()
    engine = HftBacktestSimulationEngine(
        instrument=es,
        intents=(FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5000.50, t0 + 1_000_000, tag="entry"),),
        boundary=boundary,
        latency=RETAIL_IBKR_CME_LATENCY,
        limits_enforced=limits_enforced,
    )
    code_pin = Pin("strategy-es-intraday", "1.0.0", "a" * 64)
    calendar_pin = Pin("cme-rth", "1.0.0", "c" * 64)
    source_digest = "d" * 64
    costs = {
        "commissionPerUnit": "1",
        "spreadBps": "1",
        "slippageBps": "2",
        "borrowAnnualBps": "0",
        "impactModel": "hftbacktest-l2-queue",
        "maximumParticipationBps": "100",
    }
    spec = {
        "schemaVersion": "1.0.0",
        "strategyId": "es-intraday-fill-check",
        "version": "1.0.0",
        "sleeve": "quant",
        "hypothesis": "Synthetic ES L2 fill-model replay test",
        "universe": ["ES"],
        "signalSchedule": {"calendar": "cme-rth", "timezone": "UTC", "interval": "tick"},
        "entryRules": [{"ruleId": "e1", "featureId": "f1", "operator": "gt", "threshold": "0", "lookbackBars": 1}],
        "exitRules": [{"ruleId": "x1", "featureId": "f1", "operator": "lte", "threshold": "0", "lookbackBars": 1}],
        "riskLimits": {"maximumLoss": "1", "maximumNotional": "10", "maximumPositions": 1},
        "requiredData": [{"kind": "l2-book-events", "maximumAgeMs": 86_400_000, "pointInTimeRequired": True, "entitlementPolicyId": "rights-l2"}],
        "costModel": costs,
        "codeDigest": code_pin.digest,
    }
    dataset = {
        "schemaVersion": "1.0.0",
        "datasetId": "es-l2-matched",
        "provider": "synthetic",
        "entitlementPolicyId": "rights-l2",
        "instrumentUniverse": ["ES"],
        "startAtInclusive": "2026-01-01T00:00:00Z",
        "endAtExclusive": "2026-01-20T00:00:00Z",
        "captureTime": "2026-01-21T00:00:00Z",
        "dataVintageId": "v1",
        "dataVintageStatus": "available",
        "asOfAt": "2026-01-20T00:00:00Z",
        "adjustmentMethod": "unadjusted",
        "calendar": calendar_pin.identity,
        "contentHash": content_digest,
        "storageRef": "synthetic-memory",
        "retentionPolicy": "synthetic",
        "sources": [{"provider": "synthetic", "sourceId": "src-l2-matched", "snapshotId": "snap-l2-matched", "contentHash": source_digest}],
        "gammaProvenance": None,
    }
    evidence = {
        "schemaVersion": "1.0.0",
        "evidenceId": "ev-plan",
        "collectionId": "synthetic",
        "snapshotId": "snap-l2-matched",
        "sourceType": "derived-analysis",
        "sourceUri": "https://example.invalid/synthetic",
        "sourceIdentity": dataset["sources"][0],
        "sourceLocator": "synthetic",
        "attribution": "synthetic fixture",
        "publishedAt": "2026-01-01T00:00:00Z",
        "capturedAt": "2026-01-08T00:00:00Z",
        "contentHash": source_digest,
        "claim": "Synthetic plan fixture",
        "method": "Fixture",
        "limitations": ["Synthetic"],
        "acceptanceStatus": "accepted",
        "rightsPolicyId": "rights-l2",
        "untrustedContent": False,
    }
    run = {
        "schemaVersion": "1.0.0",
        "runId": "run-es-l2",
        "strategyVersion": "es-intraday-v1",
        "datasetManifestIds": ["es-l2-matched"],
        "seed": 7,
        "engineVersion": HFTBACKTEST_VERSION,
        "trainingWindow": {"startAtInclusive": "2026-01-01T00:00:00Z", "endAtExclusive": "2026-01-10T00:00:00Z"},
        "testWindow": {"startAtInclusive": "2026-01-10T00:00:00Z", "endAtExclusive": "2026-01-20T00:00:00Z"},
        "benchmark": "ES",
        "transactionCosts": costs,
        "slippageModel": "hftbacktest-l2-queue",
        "resultsRef": None,
        "leakageChecks": [{"kind": k, "status": "passed", "evidenceId": "ev-plan"} for k in sorted(LEAKAGE_KINDS)],
        "reviewStatus": "unreviewed",
        "validationMode": "historical",
        "forwardSampleCount": 0,
        "gammaProvenance": None,
    }
    descriptor = engine.describe()
    assumptions = []
    for kind in sorted(ASSUMPTION_KINDS):
        if kind in descriptor.modeled_assumptions:
            assumptions.append(ModelAssumption(kind, "modeled", descriptor.pin, codec.encode({**costs, "policy": kind}), ("ev-plan",)))
        else:
            params = (
                {"borrowAnnualBps": "0", "reason": "futures have no equity borrow"}
                if kind == "borrow"
                else {"reason": f"{kind} not applicable"}
            )
            assumptions.append(ModelAssumption(kind, "not-applicable", None, codec.encode(params), ("ev-plan",)))
    manifest_bytes = codec.encode(dataset)
    lineage = LineageInputs(
        strategy_version_id="es-intraday-v1",
        strategy_frozen_at=datetime(2026, 1, 9, tzinfo=UTC),
        code_pin=code_pin,
        engine_pin=descriptor.pin,
        data_pins=(DataPin("es-l2-matched", codec.digest(dataset), content_digest, (source_digest,), calendar_pin, "v1", "ev-plan", ("l2-book-events",)),),
        point_in_time=(PointInTimeEvidence("ev-plan", "es-l2-matched", "src-l2-matched", source_digest, datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC), "v1"),),
        assumptions=tuple(assumptions),
        folds=(WalkForwardFold("f1", TimeWindow(datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC)), TimeWindow(datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 20, tzinfo=UTC)), datetime(2026, 1, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC), 0, 0, "f" * 64, ("ev-plan",)),),
        trials=TrialRegistry(("t1",), "t1", "1" * 64, datetime(2026, 1, 9, tzinfo=UTC), "ev-plan"),
        forward_criteria=ForwardCriteria(datetime(2026, 1, 9, tzinfo=UTC), datetime(2026, 1, 20, tzinfo=UTC), 1, 1, 1, 0, "2" * 64, ("ev-plan",)),
        incidents=(),
        citations=("ev-plan",),
        acceptance_criteria=(AcceptanceCriterion("fill_rate", "gte", "0.5", datetime(2026, 1, 9, tzinfo=UTC), ("ev-plan",)),),
    )
    for name, payload in (("StrategySpec", spec), ("DatasetManifest", dataset), ("ResearchEvidence", evidence), ("BacktestRun", run)):
        auth.allow(name, payload)
    auth.allow_review(evidence)
    planner = BacktestPlanner(boundary=boundary, engine=engine, citation_review=auth.review)
    req = BacktestRequest(
        codec.encode(spec),
        codec.encode(run),
        (DatasetInput(manifest_bytes, content_bytes, L2_FEED_FORMAT, len(feed.events)),),
        (codec.encode(evidence),),
        lineage,
        ResourceBudget(maximum_input_bytes=2_000_000, maximum_events=10_000, maximum_folds=4, maximum_trials=10, maximum_candidates=10),
        datetime(2026, 1, 22, tzinfo=UTC),
    )
    plan = planner.plan(req)
    assert plan.status == "ready", plan.reasons
    return plan, planner, engine, boundary, auth, dataset, content_bytes, feed


def test_hftbacktest_simulation_engine_uses_injected_boundary_codec():
    spaced = _SpacedCanonicalCodec()
    plan, planner, engine, boundary, auth, _, _, _ = _build_ready_l2_plan(codec=spaced, limits_enforced=True)

    orig_validate = auth.validate
    auth.validate = lambda name, payload, schema_version="1.0.0": (  # type: ignore[method-assign]
        True if name in ("ResearchEvidence", "BacktestRun") and schema_version == "1.0.0" else orig_validate(name, payload, schema_version)
    )

    output = engine.simulate(SimulationRequest(plan))
    assumption_records = [a.record() for a in plan.request.lineage.assumptions]
    expected_spaced_digest = boundary.internal("internal.Assumptions.v1", assumption_records).digest
    compact_digest = hashlib.sha256(
        json.dumps(assumption_records, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    ).hexdigest()
    assert expected_spaced_digest != compact_digest
    assert output.assumption_digest == expected_spaced_digest

    completion = planner.simulate(plan, as_of=datetime(2026, 1, 22, 0, 1, tzinfo=UTC))
    assert completion.status == "unreviewed", completion.reasons
    assert completion.realism_qualified is True

    # PublicBoundary without codec fails closed with PortUnavailable
    no_codec_engine = HftBacktestSimulationEngine(
        instrument=CME_FUTURES_SPECS["ES"],
        intents=engine._intents,
        boundary=PublicBoundary(validator=None, codec=None),
        latency=RETAIL_IBKR_CME_LATENCY,
        limits_enforced=True,
    )
    with pytest.raises(PortUnavailable, match="vertex-canonical-codec"):
        no_codec_engine.simulate(SimulationRequest(plan))


def test_hftbacktest_simulation_engine_multi_dataset_matched_index():
    codec = _SyntheticCodec()
    plan, _, engine, boundary, auth, l2_dataset, l2_content_bytes, feed = _build_ready_l2_plan(
        codec=codec, limits_enforced=True
    )

    aux_content = b'{"regime":"rth-normal"}'
    aux_digest = hashlib.sha256(aux_content).hexdigest()
    aux_dataset = {
        **l2_dataset,
        "datasetId": "aux-context-0",
        "entitlementPolicyId": "rights-aux-0",
        "contentHash": aux_digest,
        "sources": [{"provider": "synthetic", "sourceId": "src-aux-0", "snapshotId": "snap-aux-0", "contentHash": "9" * 64}],
    }
    auth.allow("DatasetManifest", aux_dataset)
    aux_artifact = boundary.public("DatasetManifest", aux_dataset)
    aux_input = DatasetInput(codec.encode(aux_dataset), aux_content, "aux.context.v1", 1)
    l2_input = plan.request.datasets[0]
    l2_artifact = plan.datasets[0]

    # Put auxiliary dataset at index 0 and the matched L2 dataset at index 1
    multi_req = replace(plan.request, datasets=(aux_input, l2_input))
    multi_plan = replace(plan, request=multi_req, datasets=(aux_artifact, l2_artifact))

    output = engine.simulate(SimulationRequest(multi_plan))
    assert output.dataset_content_digests == (aux_digest, hashlib.sha256(l2_content_bytes).hexdigest())
    ev = json.loads(output.evidence_bytes[0].decode())
    assert ev["snapshotId"] == "snap-l2-matched"
    assert ev["sourceIdentity"]["sourceId"] == "src-l2-matched"
    assert ev["rightsPolicyId"] == "rights-l2"
    assert output.sandbox.input_bytes == len(aux_content) + len(l2_content_bytes)

    # Misaligned plan.datasets vs plan.request.datasets length fails closed
    misaligned_len = replace(plan, request=multi_req, datasets=(l2_artifact,))
    with pytest.raises(ValueError, match="aligned"):
        engine.simulate(SimulationRequest(misaligned_len))

    # Swapped plan.datasets order (manifest contentHash disagrees with matched L2 content_bytes) fails closed
    swapped_order = replace(plan, request=multi_req, datasets=(l2_artifact, aux_artifact))
    with pytest.raises(ValueError, match="contentHash"):
        engine.simulate(SimulationRequest(swapped_order))

    # Multiple L2 datasets fail closed with l2_multiple_feeds_unsupported
    dup_l2_req = replace(plan.request, datasets=(l2_input, l2_input))
    dup_l2_plan = replace(plan, request=dup_l2_req, datasets=(l2_artifact, l2_artifact))
    with pytest.raises(L2DataGapError) as exc_dup:
        engine.simulate(SimulationRequest(dup_l2_plan))
    assert exc_dup.value.reasons == ("l2_multiple_feeds_unsupported",)

    # Zero L2 datasets fail closed with l2_feed_missing
    no_l2_req = replace(plan.request, datasets=(aux_input,))
    no_l2_plan = replace(plan, request=no_l2_req, datasets=(aux_artifact,))
    with pytest.raises(L2DataGapError) as exc_none:
        engine.simulate(SimulationRequest(no_l2_plan))
    assert exc_none.value.reasons == ("l2_feed_missing",)

    # Non-L2 dataset with missing content_bytes fails closed instead of silently dropping digest
    missing_aux_input = DatasetInput(codec.encode(aux_dataset), None, "aux.context.v1", 1)
    missing_aux_plan = replace(
        plan,
        request=replace(plan.request, datasets=(missing_aux_input, l2_input)),
        datasets=(aux_artifact, l2_artifact),
    )
    with pytest.raises(ValueError, match="missing content_bytes"):
        engine.simulate(SimulationRequest(missing_aux_plan))

    # Auxiliary dataset contentHash mismatch fails closed too (every dataset index verified)
    bad_aux_dataset = {**aux_dataset, "contentHash": "0" * 64}
    auth.allow("DatasetManifest", bad_aux_dataset)
    bad_aux_artifact = boundary.public("DatasetManifest", bad_aux_dataset)
    bad_aux_plan = replace(plan, request=multi_req, datasets=(bad_aux_artifact, l2_artifact))
    with pytest.raises(ValueError, match="contentHash"):
        engine.simulate(SimulationRequest(bad_aux_plan))

    # Duplicate L2 datasets where one has content_bytes=None still fails closed as multiple feeds
    none_l2_input = DatasetInput(codec.encode(l2_dataset), None, L2_FEED_FORMAT, len(feed.events))
    mixed_dup_l2_plan = replace(
        plan,
        request=replace(plan.request, datasets=(none_l2_input, l2_input)),
        datasets=(l2_artifact, l2_artifact),
    )
    with pytest.raises(L2DataGapError) as exc_mixed_dup:
        engine.simulate(SimulationRequest(mixed_dup_l2_plan))
    assert exc_mixed_dup.value.reasons == ("l2_multiple_feeds_unsupported",)

    # Single L2 dataset with content_bytes=None fails closed with l2_feed_missing
    none_only_l2_plan = replace(
        plan,
        request=replace(plan.request, datasets=(none_l2_input,)),
        datasets=(l2_artifact,),
    )
    with pytest.raises(L2DataGapError) as exc_none_l2:
        engine.simulate(SimulationRequest(none_only_l2_plan))
    assert exc_none_l2.value.reasons == ("l2_feed_missing",)

    # Malformed matched manifest (empty sources, non-dict source, missing snapshotId/entitlementPolicyId) fails closed
    for bad_manifest, pattern in (
        ({**l2_dataset, "sources": []}, "source identity"),
        ({**l2_dataset, "sources": ["not-a-dict"]}, "source identity"),
        ({**l2_dataset, "sources": [{"provider": "synthetic", "sourceId": "src-l2"}]}, "snapshotId"),
        ({**l2_dataset, "entitlementPolicyId": ""}, "entitlementPolicyId"),
    ):
        auth.allow("DatasetManifest", bad_manifest)
        bad_artifact = boundary.public("DatasetManifest", bad_manifest)
        bad_plan = replace(plan, datasets=(bad_artifact,))
        with pytest.raises(ValueError, match=pattern):
            engine.simulate(SimulationRequest(bad_plan))


def test_depth_clear_sell_and_both_sides_parity_with_reference():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    feed_sell_clear = L2Feed(
        "clear-sell",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 10.0),
            BookEvent("depth_clear", "sell", t0 + 10_000_000, t0 + 10_000_000, 0.0, 0.0),
            BookEvent("depth_update", "sell", t0 + 15_000_000, t0 + 15_000_000, 5010.00, 5.0),
            BookEvent("trade", "buy", t0 + 50_000_000, t0 + 50_000_000, 5010.00, 1.0),
        ),
    )
    req = FillSimulationRequest(
        es,
        feed_sell_clear,
        (FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5010.00, t0 + 20_000_000),),
        latency=ZERO_LATENCY,
    )
    rep_hft = HftBacktestFillModel().simulate_fills(req)
    rep_ref = TopOfBookReferenceFillModel().simulate_fills(req)
    assert rep_hft.fills[0].avg_fill_price == pytest.approx(5010.00)
    assert rep_ref.fills[0].avg_fill_price == pytest.approx(5010.00)

    feed_both_clear = L2Feed(
        "clear-both",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 10.0),
            BookEvent("depth_clear", "none", t0 + 10_000_000, t0 + 10_000_000, 0.0, 0.0),
            BookEvent("depth_update", "buy", t0 + 15_000_000, t0 + 15_000_000, 4990.00, 5.0),
            BookEvent("depth_update", "sell", t0 + 15_000_000, t0 + 15_000_000, 5010.00, 5.0),
            BookEvent("trade", "sell", t0 + 50_000_000, t0 + 50_000_000, 4990.00, 1.0),
        ),
    )
    req_sell = FillSimulationRequest(
        es,
        feed_both_clear,
        (FillOrderIntent(1, "sell", "market", "ioc", 1.0, 4990.00, t0 + 20_000_000),),
        latency=ZERO_LATENCY,
    )
    assert HftBacktestFillModel().simulate_fills(req_sell).fills[0].avg_fill_price == pytest.approx(4990.00)
    assert TopOfBookReferenceFillModel().simulate_fills(req_sell).fills[0].avg_fill_price == pytest.approx(4990.00)


def test_hftbacktest_passive_entry_missed_produces_no_phantom_exit():
    es = CME_FUTURES_SPECS["ES"]
    entry_ns = session_minute_to_utc_ns(date(2026, 3, 16), 30)
    exit_ns = session_minute_to_utc_ns(date(2026, 3, 16), 60)
    feed = L2Feed(
        "es-passive-miss",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 5000.25, 10.0),
            # Only 4 of 10 ahead trade before exit_ns -> risk_adverse misses; 20 trade 5s AFTER exit_ns -> already canceled!
            BookEvent("trade", "sell", entry_ns + 500_000_000, entry_ns + 500_000_000, 5000.00, 4.0),
            BookEvent("trade", "sell", exit_ns + 5_000_000_000, exit_ns + 5_000_000_000, 5000.00, 20.0),
        ),
    )
    tr = FuturesTrade(date(2026, 3, 16), 1, 30, 5000.0, 60, 5010.0, "close", 10.0, 498.0)
    ev = evaluate_noise_band_fills(
        [tr],
        instrument=es,
        feed=feed,
        fill_model=HftBacktestFillModel(),
        execution_mode="passive_entry",
        latency=RETAIL_IBKR_CME_LATENCY,
    )
    assert ev.missed_entries == 1
    assert ev.paired_trades[0].exit_fill is None
    assert ev.fill_rate == 0.0
    assert ev.total_fees_usd == 0.0
    assert ev.mean_slippage_ticks is None
    assert ev.l2_net_usd == 0.0


@pytest.mark.parametrize("cancel_ms", [0, 10, 29])
def test_hftbacktest_deferred_cancel_within_round_trip_latency(cancel_ms: int):
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    feed = L2Feed(
        f"es-deferred-cancel-{cancel_ms}ms",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 10.0),
            # Trade well after round-trip latency (15ms + 15ms = 30ms) + cancel entry (15ms) = 45ms.
            BookEvent("trade", "sell", t0 + 500_000_000, t0 + 500_000_000, 5000.00, 20.0),
        ),
    )
    req = FillSimulationRequest(
        es,
        feed,
        (FillOrderIntent(1, "buy", "limit", "gtc", 1.0, 5000.00, t0 + 1_000_000, cancel_after_ns=cancel_ms * 1_000_000),),
        latency=RETAIL_IBKR_CME_LATENCY,
    )
    hft_fill = HftBacktestFillModel().simulate_fills(req).fills[0]
    ref_fill = TopOfBookReferenceFillModel().simulate_fills(req).fills[0]
    assert hft_fill.status == "canceled"
    assert hft_fill.filled_qty == 0.0
    assert ref_fill.status == "canceled"
    assert ref_fill.filled_qty == 0.0


def test_hftbacktest_same_bar_amt_passive_entry_cancels_cleanly():
    from backtesting.futures_fills import evaluate_amt_fills
    from strategies.order_flow_amt.rules import Trade as AmtTrade

    es = CME_FUTURES_SPECS["ES"]
    bar6_ns = session_minute_to_utc_ns(date(2026, 3, 16), 30)
    feed = L2Feed(
        "es-amt-same-bar",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", bar6_ns - 1_000_000_000, bar6_ns - 1_000_000_000, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", bar6_ns - 1_000_000_000, bar6_ns - 1_000_000_000, 5000.25, 10.0),
            BookEvent("trade", "sell", bar6_ns + 500_000_000, bar6_ns + 500_000_000, 5000.00, 20.0),
        ),
    )
    tr = AmtTrade(
        symbol="ES",
        day="2026-03-16",
        rule="failed_auction",
        side=1,
        signal_bar=5,
        entry_bar=6,
        exit_bar=6,
        entry_price=5000.0,
        exit_price=5005.0,
        stop=4995.0,
        target=5010.0,
        stop_distance=5.0,
        target_distance=10.0,
        exit_reason="stop",
    )
    ev = evaluate_amt_fills(
        [tr],
        instrument=es,
        feed=feed,
        fill_model=HftBacktestFillModel(),
        execution_mode="passive_entry",
        latency=RETAIL_IBKR_CME_LATENCY,
    )
    assert ev.missed_entries == 1
    assert ev.fill_rate == 0.0
    assert ev.total_fees_usd == 0.0
    assert ev.mean_slippage_ticks is None
    assert ev.l2_net_usd == 0.0


def test_hftbacktest_submit_at_exact_feed_end_preserves_causality():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    t_end = t0 + 10_000_000
    feed = L2Feed(
        "es-submit-at-end",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 5.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 5.0),
            BookEvent("trade", "buy", t_end, t_end, 5000.25, 1.0),
        ),
    )
    for lat in (ZERO_LATENCY, RETAIL_IBKR_CME_LATENCY):
        req = FillSimulationRequest(
            es,
            feed,
            (FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5000.25, t_end),),
            latency=lat,
        )
        hft_fill = HftBacktestFillModel().simulate_fills(req).fills[0]
        ref_fill = TopOfBookReferenceFillModel().simulate_fills(req).fills[0]
        assert hft_fill.status == "filled"
        assert hft_fill.exch_ts_ns is not None
        assert hft_fill.exch_ts_ns >= t_end + lat.entry_latency_ns
        assert hft_fill.exch_ts_ns == ref_fill.exch_ts_ns
        assert hft_fill.avg_fill_price == pytest.approx(ref_fill.avg_fill_price)


def test_hftbacktest_partial_depth_clear_and_partial_cancel_parity():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000

    # Partial buy clear removes 5000.00, leaves 4999.50 on both engines.
    feed_clear = L2Feed(
        "es-partial-clear-parity",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 5.0),
            BookEvent("depth_snapshot", "buy", t0, t0, 4999.50, 5.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 5.0),
            BookEvent("depth_clear", "buy", t0 + 10_000_000, t0 + 10_000_000, 5000.00, 0.0),
            BookEvent("trade", "sell", t0 + 50_000_000, t0 + 50_000_000, 4999.50, 1.0),
        ),
    )
    req_clear = FillSimulationRequest(
        es,
        feed_clear,
        (FillOrderIntent(1, "sell", "market", "ioc", 1.0, 4999.50, t0 + 20_000_000),),
        latency=ZERO_LATENCY,
    )
    assert HftBacktestFillModel().simulate_fills(req_clear).fills[0].avg_fill_price == pytest.approx(4999.50)
    assert TopOfBookReferenceFillModel().simulate_fills(req_clear).fills[0].avg_fill_price == pytest.approx(4999.50)

    # Passive buy limit GTC partially filled (2 of 5 after 10 ahead cleared by 12-lot trade) then canceled -> status="canceled".
    feed_passive_partial = L2Feed(
        "es-passive-partial-cancel",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 10.0),
            BookEvent("trade", "sell", t0 + 20_000_000, t0 + 20_000_000, 5000.00, 12.0),
            BookEvent("trade", "buy", t0 + 100_000_000, t0 + 100_000_000, 5000.25, 1.0),
        ),
    )
    req_passive_partial = FillSimulationRequest(
        es,
        feed_passive_partial,
        (FillOrderIntent(1, "buy", "limit", "gtc", 5.0, 5000.00, t0 + 1_000_000, cancel_after_ns=60_000_000),),
        latency=ZERO_LATENCY,
    )
    hft_p = HftBacktestFillModel().simulate_fills(req_passive_partial).fills[0]
    assert hft_p.status == "canceled"
    assert hft_p.filled_qty == pytest.approx(2.0)
    assert hft_p.avg_fill_price == pytest.approx(5000.00)

    # Marketable limit GTC partial sweep on thin ask (2 of 5) then cancel: TopOfBookReferenceFillModel matches status="canceled".
    feed_mkt_partial = L2Feed(
        "es-mkt-partial-cancel",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 2.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.50, 10.0),
            BookEvent("depth_update", "sell", t0 + 2_000_000, t0 + 2_000_000, 5000.25, 0.0),
            BookEvent("depth_update", "buy", t0 + 50_000_000, t0 + 50_000_000, 4999.75, 10.0),
            BookEvent("trade", "buy", t0 + 100_000_000, t0 + 100_000_000, 5001.00, 1.0),
        ),
    )
    req_mkt_partial = FillSimulationRequest(
        es,
        feed_mkt_partial,
        (FillOrderIntent(1, "buy", "limit", "gtc", 5.0, 5000.25, t0 + 1_000_000, cancel_after_ns=60_000_000),),
        latency=ZERO_LATENCY,
    )
    ref_p = TopOfBookReferenceFillModel().simulate_fills(req_mkt_partial).fills[0]
    assert ref_p.status == "canceled"
    assert ref_p.filled_qty == pytest.approx(2.0)
    assert ref_p.avg_fill_price == pytest.approx(5000.25)
