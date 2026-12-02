"""Base-environment tests for L2/tick feed qualification, FillModel port, and ES/NQ study bridges.

Runs without hftbacktest or numpy installed (base requirements-linux-py312.lock).
Verifies the data-gap boundary, causal validation, pure-Python reference fill model,
study bridges, and HftBacktestUnavailable error paths.
"""
from __future__ import annotations

import csv
import importlib.metadata
import json
import os
import subprocess
import sys
from datetime import date
from pathlib import Path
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
    intents_from_amt_trades,
    intents_from_noise_band_trades,
    session_minute_to_utc_ns,
)
from backtesting.l2_feed import (
    BookEvent,
    CME_FUTURES_SPECS,
    InstrumentSpec,
    L2_CSV_COLUMNS,
    L2_FEED_FORMAT,
    L2DataGapError,
    L2Feed,
    describe_l2_data_gap,
    load_l2_csv,
    load_l2_jsonl,
    qualify_l2_feed,
)
from backtesting.ports import PublicBoundary
from strategies.noise_band import FuturesTrade
from strategies.order_flow_amt.rules import Trade as AmtTrade


def _sample_es_feed(base_ns: int = 1_700_000_000_000_000_000) -> L2Feed:
    """Small synthetic ES L2/tick feed with 2 ask levels, a touch sweep at +5ms, and passive trade prints."""
    return L2Feed(
        source_id="synthetic-es-l2",
        symbol="ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", base_ns, base_ns, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", base_ns, base_ns, 5000.25, 2.0),
            BookEvent("depth_snapshot", "sell", base_ns, base_ns, 5000.50, 5.0),
            # At +5ms, the 5000.25 ask is swept off the book
            BookEvent("trade", "buy", base_ns + 5_000_000, base_ns + 5_000_000, 5000.25, 2.0),
            BookEvent("depth_update", "sell", base_ns + 5_000_000, base_ns + 5_000_000, 5000.25, 0.0),
            # At +100ms, 6 contracts sell into the 5000.00 bid
            BookEvent("trade", "sell", base_ns + 100_000_000, base_ns + 100_000_000, 5000.00, 6.0),
            BookEvent("depth_update", "buy", base_ns + 100_000_000, base_ns + 100_000_000, 5000.00, 4.0),
            # At +500ms, 6 more contracts sell into 5000.00 bid (clears the 10-lot queue)
            BookEvent("trade", "sell", base_ns + 500_000_000, base_ns + 500_000_000, 5000.00, 6.0),
            BookEvent("depth_update", "buy", base_ns + 500_000_000, base_ns + 500_000_000, 5000.00, 0.0),
            BookEvent("depth_update", "buy", base_ns + 500_000_000, base_ns + 500_000_000, 4999.75, 10.0),
            # Heartbeat at +2s
            BookEvent("depth_update", "sell", base_ns + 2_000_000_000, base_ns + 2_000_000_000, 5000.50, 5.0),
        ),
    )


def test_importing_backtesting_does_not_import_hftbacktest():
    # Verify in a fresh subprocess that importing backtesting & hftbacktest_backend
    # never eagerly pulls in hftbacktest or numpy (even when installed in the venv).
    research_root = str(Path(__file__).resolve().parents[1])
    env = {**os.environ, "PYTHONPATH": research_root}
    out = subprocess.check_output(
        [
            sys.executable,
            "-c",
            (
                "import sys, backtesting, backtesting.hftbacktest_backend as hb; "
                "assert 'hftbacktest' not in sys.modules; "
                "assert 'numpy' not in sys.modules; "
                "print(hb.HFTBACKTEST_VERSION)"
            ),
        ],
        env=env,
        text=True,
    ).strip()
    assert out == "2.4.4"

def test_cme_futures_specs_match_contract_geometry():
    assert CME_FUTURES_SPECS["ES"] == InstrumentSpec("ES", 0.25, 1.0, 50.0)
    assert CME_FUTURES_SPECS["MES"] == InstrumentSpec("MES", 0.25, 1.0, 5.0)
    assert CME_FUTURES_SPECS["NQ"] == InstrumentSpec("NQ", 0.25, 1.0, 20.0)
    assert CME_FUTURES_SPECS["MNQ"] == InstrumentSpec("MNQ", 0.25, 1.0, 2.0)


def test_book_event_rejects_non_causal_and_invalid_fields():
    with pytest.raises(ValueError, match="local_ts_ns must be >= exch_ts_ns"):
        BookEvent("trade", "buy", 200, 199, 5000.0, 1.0)
    with pytest.raises(ValueError, match="requires side"):
        BookEvent("trade", "none", 100, 100, 5000.0, 1.0)
    with pytest.raises(ValueError, match="positive finite"):
        BookEvent("trade", "buy", 100, 100, 5000.0, 0.0)
    with pytest.raises(ValueError, match="positive finite"):
        BookEvent("depth_update", "buy", 100, 100, float("nan"), 1.0)
    # depth_clear may use side='none' and price/qty 0
    clear = BookEvent("depth_clear", "none", 100, 100, 0.0, 0.0)
    assert clear.kind == "depth_clear"


def test_l2_feed_monotonic_and_canonical_round_trip():
    t0 = 1_700_000_000_000_000_000
    with pytest.raises(ValueError, match="exch_ts_ns must be monotonically"):
        L2Feed(
            "src",
            "ES",
            (
                BookEvent("depth_snapshot", "buy", t0 + 10, t0 + 10, 5000.0, 5.0),
                BookEvent("depth_snapshot", "sell", t0 + 5, t0 + 10, 5000.25, 5.0),
            ),
        )
    feed = _sample_es_feed(t0)
    raw = feed.to_canonical_bytes()
    restored = L2Feed.from_canonical_bytes(raw)
    assert restored == feed
    assert restored.content_digest() == feed.content_digest()

    with pytest.raises(L2DataGapError) as exc:
        L2Feed.from_canonical_bytes(json.dumps({"format": "ohlcv-5m-csv", "events": []}).encode())
    assert "l2_format_unsupported" in exc.value.reasons


def test_qualify_l2_feed_detects_every_data_gap_condition():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000

    # Missing feed
    q_none = qualify_l2_feed(None, instrument=es)
    assert q_none.status == "data_gap"
    assert q_none.reasons == ("l2_feed_missing",)

    # Depth-only feed (no trades -> cannot advance queue)
    depth_only = L2Feed(
        "depth-only",
        "ES",
        (
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 5.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 5.0),
        ),
        is_synthetic=True,
    )
    q_notrades = qualify_l2_feed(depth_only, instrument=es, require_trades=True)
    assert q_notrades.status == "data_gap"
    assert "l2_trades_missing" in q_notrades.reasons

    # Symbol mismatch + tick misalignment + out-of-window intent
    bad_tick = L2Feed(
        "bad",
        "NQ",
        (
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.10, 5.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.35, 5.0),
            BookEvent("trade", "buy", t0 + 10, t0 + 10, 5000.35, 1.0),
        ),
        is_synthetic=True,
    )
    q_bad = qualify_l2_feed(bad_tick, instrument=es, intent_ts_ns=[t0 + 999_999])
    assert q_bad.status == "data_gap"
    assert set(q_bad.reasons) == {"l2_symbol_mismatch", "l2_tick_misaligned", "l2_window_incomplete"}

    # Qualified feed
    good = _sample_es_feed(t0)
    q_ok = qualify_l2_feed(good, instrument=es, intent_ts_ns=[t0 + 1_000_000])
    assert q_ok.qualified is True
    assert q_ok.feed_digest == good.content_digest()


def test_l2_loaders_reject_ohlcv_and_flow_minute_files_and_load_valid_l2(tmp_path: Path):
    # 1. OHLCV CSV rejected
    ohlcv = tmp_path / "es_5m.csv"
    ohlcv.write_text("ts,open,high,low,close,volume\n2026-01-02T14:30:00Z,5000,5005,4999,5003,1200\n")
    with pytest.raises(L2DataGapError) as exc_ohlcv:
        load_l2_csv(ohlcv, symbol="ES")
    assert "l2_ohlcv_bars_rejected" in exc_ohlcv.value.reasons

    # 2. FlowMinute CSV rejected
    flow = tmp_path / "flow_minutes.csv"
    flow.write_text("symbol,minute_ms,delta,buy_volume,sell_volume,volume,covered_seconds,trades,close\nES,60000,5,10,5,15,60,3,5000\n")
    with pytest.raises(L2DataGapError) as exc_flow:
        load_l2_csv(flow, symbol="ES")
    assert "l2_flow_minute_rejected" in exc_flow.value.reasons

    # 3. Valid L2 CSV & JSONL round-trip
    feed = _sample_es_feed()
    csv_path = tmp_path / "es_l2.csv"
    with csv_path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(L2_CSV_COLUMNS))
        writer.writeheader()
        for ev in feed.events:
            writer.writerow(ev.to_dict())
    loaded_csv = load_l2_csv(csv_path, symbol="ES", source_id="synthetic-es-l2", is_synthetic=True)
    assert loaded_csv == feed

    jsonl_path = tmp_path / "es_l2.jsonl"
    jsonl_path.write_text("\n".join(json.dumps(ev.to_dict()) for ev in feed.events) + "\n")
    loaded_jsonl = load_l2_jsonl(jsonl_path, symbol="ES", source_id="synthetic-es-l2", is_synthetic=True)
    assert loaded_jsonl == feed


def test_tob_reference_fill_model_latency_walk_and_tif():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    feed = _sample_es_feed(t0)
    model = TopOfBookReferenceFillModel()
    assert isinstance(model, FillModel)

    # Zero latency: buy 4 market at t0+1ms walks 2@5000.25 + 2@5000.50 -> VWAP 5000.375 (+0.5 ticks vs 5000.25 ask)
    req_zero = FillSimulationRequest(
        instrument=es,
        feed=feed,
        intents=(
            FillOrderIntent(1, "buy", "market", "ioc", 4.0, 5000.50, t0 + 1_000_000, tag="walk"),
            FillOrderIntent(2, "buy", "limit", "gtx", 1.0, 5000.25, t0 + 1_000_000, tag="post-only-cross"),
            FillOrderIntent(3, "buy", "limit", "fok", 10.0, 5000.50, t0 + 1_000_000, tag="fok-insufficient"),
        ),
        latency=ZERO_LATENCY,
        fees=FeeSchedule(0.5, 1.25),
        partial_fills=True,
    )
    rep_zero = model.simulate_fills(req_zero)
    assert rep_zero.execution_authorized is False
    assert rep_zero.fills[0].status == "filled"
    assert rep_zero.fills[0].avg_fill_price == pytest.approx(5000.375)
    assert rep_zero.fills[0].slippage_ticks == pytest.approx(0.5)
    assert rep_zero.fills[0].fee_usd == pytest.approx(5.0)
    assert rep_zero.fills[1].status == "expired"
    assert rep_zero.fills[2].status == "expired"

    # 15ms latency: buy 1 market submitted at t0+1ms sees 5000.25 locally, arrives at t0+16ms after 5000.25 vanished -> fills 5000.50 (+1.0 tick)
    req_lat = FillSimulationRequest(
        instrument=es,
        feed=feed,
        intents=(FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5000.50, t0 + 1_000_000, tag="delayed"),),
        latency=RETAIL_IBKR_CME_LATENCY,
    )
    rep_lat = model.simulate_fills(req_lat)
    assert rep_lat.fills[0].bbo_at_submit_ask == 5000.25
    assert rep_lat.fills[0].avg_fill_price == 5000.50
    assert rep_lat.fills[0].slippage_ticks == pytest.approx(1.0)


def test_study_bridges_fail_closed_on_data_gap_and_evaluate_with_feed():
    nq = CME_FUTURES_SPECS["NQ"]
    tr_nb = FuturesTrade(
        day=date(2026, 3, 16),
        side=1,
        entry_minute=30,  # 10:00 ET
        entry_price=20000.0,
        exit_minute=60,  # 10:30 ET
        exit_price=20010.0,
        exit_reason="stop",
        points=10.0,
        usd=198.0,
    )
    # Data gap when feed=None
    gap_nb = evaluate_noise_band_fills([tr_nb], instrument=nq, feed=None, fill_model=TopOfBookReferenceFillModel())
    assert gap_nb.status == "data_gap"
    assert gap_nb.l2_net_usd is None
    assert gap_nb.bar_net_usd == 198.0
    assert gap_nb.gap_summary is not None
    assert gap_nb.gap_summary["format"] == L2_FEED_FORMAT
    assert gap_nb.execution_authorized is False
    assert describe_l2_data_gap("NQ")["status"] == "data_gap"

    # Build a synthetic NQ L2 feed covering 10:00 ET .. 10:30 ET on 2026-03-16
    entry_ns = session_minute_to_utc_ns(date(2026, 3, 16), 30)
    exit_ns = session_minute_to_utc_ns(date(2026, 3, 16), 60)
    nq_feed = L2Feed(
        "synthetic-nq",
        "NQ",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 19999.75, 5.0),
            BookEvent("depth_snapshot", "sell", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 20000.50, 5.0),
            BookEvent("trade", "buy", entry_ns + 5_000_000, entry_ns + 5_000_000, 20000.50, 2.0),
            BookEvent("depth_update", "buy", exit_ns - 1_000_000_000, exit_ns - 1_000_000_000, 20009.50, 5.0),
            BookEvent("depth_update", "sell", exit_ns - 1_000_000_000, exit_ns - 1_000_000_000, 20010.00, 5.0),
            BookEvent("trade", "sell", exit_ns + 1_000_000_000, exit_ns + 1_000_000_000, 20009.50, 3.0),
        ),
    )
    eval_nb = evaluate_noise_band_fills(
        [tr_nb],
        instrument=nq,
        feed=nq_feed,
        fill_model=TopOfBookReferenceFillModel(),
        latency=ZERO_LATENCY,
        fees=FeeSchedule(1.0, 1.0),
    )
    assert eval_nb.status == "evaluated"
    # Entered at ask 20000.50, exited at bid 20009.50 -> +9.0 pts * $20 - $2 fee = $178.0 vs $198.0 bar assumption
    assert eval_nb.l2_net_usd == pytest.approx(178.0)
    assert eval_nb.delta_usd == pytest.approx(-20.0)
    assert eval_nb.missed_entries == 0

    # order_flow_amt bridge
    tr_amt = AmtTrade(
        symbol="NQ",
        day="2026-03-16",
        rule="A",
        side=1,
        signal_bar=5,
        entry_bar=6,  # 10:00 ET
        exit_bar=12,  # 10:30 ET
        entry_price=20000.0,
        exit_price=20010.0,
        stop=19990.0,
        target=20010.0,
        stop_distance=10.0,
        target_distance=10.0,
        exit_reason="target",
    )
    intents = intents_from_amt_trades([tr_amt], instrument=nq)
    assert len(intents) == 2
    assert intents[0].submit_ts_ns == entry_ns
    assert intents[1].submit_ts_ns == exit_ns
    eval_amt = evaluate_amt_fills(
        [tr_amt],
        instrument=nq,
        feed=nq_feed,
        fill_model=TopOfBookReferenceFillModel(),
        latency=ZERO_LATENCY,
    )
    assert eval_amt.status == "evaluated"
    assert eval_amt.l2_net_usd == pytest.approx(178.0)


def test_hftbacktest_require_fails_cleanly_when_missing_or_wrong_version(monkeypatch):
    def missing(_name: str) -> str:
        raise importlib.metadata.PackageNotFoundError("hftbacktest")

    monkeypatch.setattr(importlib.metadata, "version", missing)
    with pytest.raises(hftbacktest_backend.HftBacktestUnavailable, match="requirements-hftbacktest-linux-py312.lock"):
        hftbacktest_backend.require()

    monkeypatch.setattr(importlib.metadata, "version", lambda _name: "2.0.0")
    with pytest.raises(hftbacktest_backend.HftBacktestUnavailable, match="2.4.4 is pinned"):
        hftbacktest_backend.require()


def test_study_runner_l2_fill_check_hooks(tmp_path: Path):
    from strategies import noise_band_futures_run as nb_run
    from strategies.order_flow_amt import study as amt_study

    # QQQ-proxy trade ($500.00 -> $500.25) with scale k=40.0 -> MNQ ($20,000.00 -> $20,010.00)
    tr_nb = FuturesTrade(date(2026, 3, 16), 1, 30, 500.0, 60, 500.25, "stop", 10.0, 18.0)
    tr_out_of_window = FuturesTrade(date(2025, 1, 2), 1, 30, 480.0, 60, 481.0, "close", 40.0, 78.0)
    gap = nb_run.l2_fill_check([tr_nb], l2_feed_path=None, symbol="MNQ", fill_backend="reference")
    assert gap["status"] == "data_gap"
    assert gap["symbol"] == "MNQ"
    assert gap["execution_authorized"] is False

    entry_ns = session_minute_to_utc_ns(date(2026, 3, 16), 30)
    exit_ns = session_minute_to_utc_ns(date(2026, 3, 16), 60)
    feed = L2Feed(
        "synthetic-mnq",
        "MNQ",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 19999.75, 5.0),
            BookEvent("depth_snapshot", "sell", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 20000.25, 5.0),
            BookEvent("trade", "buy", entry_ns + 50_000_000, entry_ns + 50_000_000, 20000.00, 1.0),
            BookEvent("depth_update", "buy", exit_ns - 1_000_000_000, exit_ns - 1_000_000_000, 20009.75, 5.0),
            BookEvent("depth_update", "sell", exit_ns - 1_000_000_000, exit_ns - 1_000_000_000, 20010.00, 5.0),
            BookEvent("trade", "sell", exit_ns + 50_000_000, exit_ns + 50_000_000, 20009.75, 1.0),
        ),
    )
    l2_path = tmp_path / "mnq.jsonl"
    l2_path.write_text("\n".join(json.dumps(ev.to_dict()) for ev in feed.events) + "\n")

    # Window slicing + QQQ->MNQ price scaling works in both marketable and passive_entry modes
    evaluated = nb_run.l2_fill_check(
        [tr_out_of_window, tr_nb],
        l2_feed_path=str(l2_path),
        symbol="MNQ",
        fill_backend="reference",
        execution_mode="passive_entry",
        scales_by_day={date(2026, 3, 16): 40.0, date(2025, 1, 2): 40.0},
    )
    assert evaluated["status"] == "evaluated"
    assert evaluated["total_study_trades"] == 2
    assert evaluated["covered_trades"] == 1
    # Passive entry at 500.0 * 40 = 20000.00 filled via trade print, exited at 20009.75 -> 9.75 pts * $2 - $2 = $17.5
    assert evaluated["l2_net_usd"] == pytest.approx(17.5)

    # order_flow_amt: unscaled ETF proxy QQQ fails closed with etf_to_futures_price_scale_required
    tr_amt_etf = AmtTrade("QQQ", "2026-03-16", "A", 1, 5, 6, 12, 500.0, 500.25, 499.75, 500.25, 0.25, 0.25, "target")
    amt_unscaled = amt_study.l2_fill_check({"QQQ": {"A": [tr_amt_etf]}}, {"NQ": feed}, fill_model=TopOfBookReferenceFillModel())
    assert amt_unscaled["QQQ"]["A"]["status"] == "data_gap"
    assert "etf_to_futures_price_scale_required" in amt_unscaled["QQQ"]["A"]["qualification"]["reasons"]

    # With explicit price_scales (QQQ * 40 -> NQ) and matching NQ feed, evaluates apples-to-apples
    nq_feed = L2Feed("synthetic-nq", "NQ", feed.events, is_synthetic=True)
    amt_scaled = amt_study.l2_fill_check(
        {"QQQ": {"A": [tr_amt_etf]}},
        {"NQ": nq_feed},
        fill_model=TopOfBookReferenceFillModel(),
        price_scales={"QQQ": 40.0},
    )
    assert amt_scaled["QQQ"]["A"]["status"] == "evaluated"
    assert amt_scaled["QQQ"]["A"]["bar_net_usd"] == pytest.approx(198.0)


def test_loader_and_deserialization_strict_type_checks(tmp_path: Path):
    # FlowMinute JSONL rejected explicitly
    flow_jsonl = tmp_path / "flow.jsonl"
    flow_jsonl.write_text(json.dumps({"symbol": "ES", "minute_ms": 60000, "delta": 5.0, "covered_seconds": 60}) + "\n")
    with pytest.raises(L2DataGapError) as exc_flow:
        load_l2_jsonl(flow_jsonl, symbol="ES")
    assert "l2_flow_minute_rejected" in exc_flow.value.reasons

    # Truncated CSV row raises L2DataGapError (not AttributeError)
    trunc_csv = tmp_path / "trunc.csv"
    trunc_csv.write_text("kind,side,exch_ts_ns,local_ts_ns,price,qty\ntrade,buy,100\n")
    with pytest.raises(L2DataGapError) as exc_trunc:
        load_l2_csv(trunc_csv, symbol="ES")
    assert "l2_row_invalid" in exc_trunc.value.reasons

    # BookEvent.from_dict rejects bools and non-integer timestamps; accepts order_id=None
    with pytest.raises(ValueError, match="exch_ts_ns must be an integer"):
        BookEvent.from_dict({"kind": "trade", "side": "buy", "exch_ts_ns": True, "local_ts_ns": 100, "price": 5000.0, "qty": 1.0})
    with pytest.raises(ValueError, match="local_ts_ns must be an integer"):
        BookEvent.from_dict({"kind": "trade", "side": "buy", "exch_ts_ns": 100, "local_ts_ns": 100.9, "price": 5000.0, "qty": 1.0})
    with pytest.raises(ValueError, match="price must be a number"):
        BookEvent.from_dict({"kind": "trade", "side": "buy", "exch_ts_ns": 100, "local_ts_ns": 100, "price": True, "qty": 1.0})
    ev_none_oid = BookEvent.from_dict({"kind": "trade", "side": "buy", "exch_ts_ns": 100, "local_ts_ns": 100, "price": 5000.0, "qty": 1.0, "order_id": None})
    assert ev_none_oid.order_id == 0

    # L2Feed.from_canonical_bytes rejects non-string source_id/symbol and non-bool is_synthetic
    bad_raw = json.dumps({
        "format": L2_FEED_FORMAT,
        "source_id": None,
        "symbol": "ES",
        "is_synthetic": "false",
        "events": [{"kind": "trade", "side": "buy", "exch_ts_ns": 100, "local_ts_ns": 100, "price": 5000.0, "qty": 1.0}],
    }).encode()
    with pytest.raises(ValueError, match="source_id and symbol must be strings"):
        L2Feed.from_canonical_bytes(bad_raw)


def test_tob_reference_market_gtc_and_mixed_taker_maker_fees():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    # Reject market + gtx
    with pytest.raises(ValueError, match="market orders cannot use post-only"):
        FillOrderIntent(1, "buy", "market", "gtx", 1.0, 5000.25, t0 + 1_000_000)

    # Thin bid (2 lots @ 5000.00): sell market GTC for 5 must expire unfilled 3 (not rest at 0.0!)
    thin_feed = L2Feed(
        "thin",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 2.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 2.0),
            BookEvent("trade", "sell", t0 + 50_000_000, t0 + 50_000_000, 5000.25, 3.0),
            BookEvent("trade", "buy", t0 + 100_000_000, t0 + 100_000_000, 5000.00, 1.0),
        ),
    )
    model = TopOfBookReferenceFillModel()
    rep_mkt = model.simulate_fills(
        FillSimulationRequest(
            es,
            thin_feed,
            (FillOrderIntent(1, "sell", "market", "gtc", 5.0, 0.0, t0 + 1_000_000),),
            latency=ZERO_LATENCY,
            fees=FeeSchedule(0.5, 2.0),
        )
    )
    assert rep_mkt.fills[0].status == "expired"
    assert rep_mkt.fills[0].filled_qty == pytest.approx(2.0)
    assert rep_mkt.fills[0].avg_fill_price == pytest.approx(5000.00)
    assert rep_mkt.fills[0].fee_usd == pytest.approx(4.0)

    # Mixed taker (2 @ 5000.25) + maker (3 @ 5000.25) limit GTC: exact split fee = 2*2.0 + 3*0.5 = 5.50
    rep_mix = model.simulate_fills(
        FillSimulationRequest(
            es,
            thin_feed,
            (FillOrderIntent(2, "buy", "limit", "gtc", 5.0, 5000.25, t0 + 1_000_000),),
            latency=ZERO_LATENCY,
            fees=FeeSchedule(0.5, 2.0),
        )
    )
    assert rep_mix.fills[0].status == "filled"
    assert rep_mix.fills[0].filled_qty == pytest.approx(5.0)
    assert rep_mix.fills[0].fee_usd == pytest.approx(5.5)


def test_two_pass_causal_missed_entry_no_phantom_exit_and_unclosed_partial_exit():
    es = CME_FUTURES_SPECS["ES"]
    entry_ns = session_minute_to_utc_ns(date(2026, 3, 16), 30)
    exit_ns = session_minute_to_utc_ns(date(2026, 3, 16), 60)

    # Passive buy at 4990.00 never trades before exit_ns, then trades 5s AFTER exit_ns -> must be missed, no phantom exit!
    late_feed = L2Feed(
        "late-fill",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 4999.75, 10.0),
            BookEvent("depth_snapshot", "sell", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 5000.00, 10.0),
            BookEvent("trade", "buy", entry_ns + 5_000_000, entry_ns + 5_000_000, 5000.00, 1.0),
            BookEvent("trade", "sell", exit_ns + 5_000_000_000, exit_ns + 5_000_000_000, 4990.00, 5.0),
        ),
    )
    tr = FuturesTrade(date(2026, 3, 16), 1, 30, 4990.0, 60, 5000.0, "close", 10.0, 498.0)
    ev_miss = evaluate_noise_band_fills(
        [tr],
        instrument=es,
        feed=late_feed,
        fill_model=TopOfBookReferenceFillModel(),
        execution_mode="passive_entry",
        latency=ZERO_LATENCY,
    )
    assert ev_miss.missed_entries == 1
    assert ev_miss.paired_trades[0].exit_fill is None
    assert ev_miss.fill_rate == 0.0
    assert ev_miss.total_fees_usd == 0.0
    assert ev_miss.mean_slippage_ticks is None
    assert ev_miss.l2_net_usd == 0.0

    # Partial exit fill (entered 5 contracts, only 2 bid available at exit) -> unclosed_exit=True, l2_net_usd=None
    thin_exit_feed = L2Feed(
        "thin-exit",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 4999.75, 10.0),
            BookEvent("depth_snapshot", "sell", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 5000.00, 10.0),
            BookEvent("trade", "buy", entry_ns + 5_000_000, entry_ns + 5_000_000, 5000.00, 1.0),
            BookEvent("depth_update", "buy", exit_ns - 1_000_000_000, exit_ns - 1_000_000_000, 4999.75, 2.0),
            BookEvent("trade", "sell", exit_ns + 5_000_000, exit_ns + 5_000_000, 4999.75, 1.0),
        ),
    )
    ev_unclosed = evaluate_noise_band_fills(
        [tr],
        instrument=es,
        feed=thin_exit_feed,
        fill_model=TopOfBookReferenceFillModel(),
        contracts=5.0,
        bar_contracts=1.0,
        latency=ZERO_LATENCY,
    )
    assert ev_unclosed.unclosed_exits == 1
    assert ev_unclosed.paired_trades[0].unclosed_exit is True
    assert ev_unclosed.l2_net_usd is None
    assert ev_unclosed.delta_usd is None
    # Bar net USD scaled by contracts / bar_contracts (5 / 1)
    assert ev_unclosed.bar_net_usd == pytest.approx(498.0 * 5.0)


def test_market_fok_rejected():
    with pytest.raises(ValueError, match="time_in_force"):
        FillOrderIntent(1, "sell", "market", "fok", 1.0, 0.0, 1_700_000_000_000_000_000)


def test_reference_model_consumes_swept_levels_and_cancels_partially_filled():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    feed = L2Feed(
        "es-partial-sweep-unrelated-bid",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 10.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 2.0),
            # Unrelated bid update at +50ms must NOT fill resting buy remainder at 5000.25.
            BookEvent("depth_update", "buy", t0 + 50_000_000, t0 + 50_000_000, 4999.75, 10.0),
            # Trade well above limit price at +100ms.
            BookEvent("trade", "buy", t0 + 100_000_000, t0 + 100_000_000, 5001.00, 1.0),
        ),
    )
    req_open = FillSimulationRequest(
        es,
        feed,
        (FillOrderIntent(1, "buy", "limit", "gtc", 5.0, 5000.25, t0 + 1_000_000),),
        latency=ZERO_LATENCY,
    )
    f_open = TopOfBookReferenceFillModel().simulate_fills(req_open).fills[0]
    assert f_open.status == "partially_filled"
    assert f_open.filled_qty == pytest.approx(2.0)
    assert f_open.avg_fill_price == pytest.approx(5000.25)
    assert f_open.maker is False

    req_cancel = FillSimulationRequest(
        es,
        feed,
        (FillOrderIntent(1, "buy", "limit", "gtc", 5.0, 5000.25, t0 + 1_000_000, cancel_after_ns=60_000_000),),
        latency=ZERO_LATENCY,
    )
    f_cancel = TopOfBookReferenceFillModel().simulate_fills(req_cancel).fills[0]
    assert f_cancel.status == "canceled"
    assert f_cancel.filled_qty == pytest.approx(2.0)
    assert f_cancel.avg_fill_price == pytest.approx(5000.25)


def test_reference_model_partial_depth_clear_by_price():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    feed_buy = L2Feed(
        "es-partial-clear-buy",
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
    req_buy = FillSimulationRequest(
        es,
        feed_buy,
        (FillOrderIntent(1, "sell", "market", "ioc", 1.0, 4999.50, t0 + 20_000_000),),
        latency=ZERO_LATENCY,
    )
    f_sell = TopOfBookReferenceFillModel().simulate_fills(req_buy).fills[0]
    assert f_sell.status == "filled"
    assert f_sell.avg_fill_price == pytest.approx(4999.50)

    feed_sell = L2Feed(
        "es-partial-clear-sell",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 5.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 5.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.75, 5.0),
            BookEvent("depth_clear", "sell", t0 + 10_000_000, t0 + 10_000_000, 5000.25, 0.0),
            BookEvent("trade", "buy", t0 + 50_000_000, t0 + 50_000_000, 5000.75, 1.0),
        ),
    )
    req_sell = FillSimulationRequest(
        es,
        feed_sell,
        (FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5000.75, t0 + 20_000_000),),
        latency=ZERO_LATENCY,
    )
    f_buy = TopOfBookReferenceFillModel().simulate_fills(req_sell).fills[0]
    assert f_buy.status == "filled"
    assert f_buy.avg_fill_price == pytest.approx(5000.75)


def test_empty_trades_with_none_fill_model_fails_closed():
    es = CME_FUTURES_SPECS["ES"]
    t0 = 1_700_000_000_000_000_000
    feed = L2Feed(
        "es-empty-trades",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", t0, t0, 5000.00, 5.0),
            BookEvent("depth_snapshot", "sell", t0, t0, 5000.25, 5.0),
            BookEvent("trade", "buy", t0 + 10_000_000, t0 + 10_000_000, 5000.25, 1.0),
        ),
    )
    ev = evaluate_noise_band_fills([], instrument=es, feed=feed, fill_model=None)
    assert ev.status == "data_gap"
    assert "fill_model_unavailable" in ev.qualification.reasons
    assert ev.l2_net_usd is None
    assert ev.fill_rate is None


def test_causally_rejected_late_entry_excluded_from_study_aggregates():
    from backtesting.fill_models import FillSimulationReport, SimulatedFill

    es = CME_FUTURES_SPECS["ES"]
    entry_ns = session_minute_to_utc_ns(date(2026, 3, 16), 30)
    exit_ns = session_minute_to_utc_ns(date(2026, 3, 16), 60)
    feed = L2Feed(
        "es-late-entry-stub",
        "ES",
        is_synthetic=True,
        events=(
            BookEvent("depth_snapshot", "buy", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 5000.00, 5.0),
            BookEvent("depth_snapshot", "sell", entry_ns - 1_000_000_000, entry_ns - 1_000_000_000, 5000.25, 5.0),
            BookEvent("trade", "sell", exit_ns + 5_000_000_000, exit_ns + 5_000_000_000, 5000.00, 1.0),
        ),
    )

    class _LateFillStub:
        engine_id = "stub-late-fill"

        def simulate_fills(self, req: FillSimulationRequest) -> FillSimulationReport:
            qual = qualify_l2_feed(req.feed, instrument=req.instrument, intent_ts_ns=[i.submit_ts_ns for i in req.intents])
            it = req.intents[0]
            late = SimulatedFill(
                order_id=it.order_id,
                tag=it.tag,
                side=it.side,
                order_type=it.order_type,
                time_in_force=it.time_in_force,
                status="filled",
                requested_qty=it.qty,
                filled_qty=it.qty,
                avg_fill_price=5000.00,
                submit_ts_ns=it.submit_ts_ns,
                exch_ts_ns=exit_ns + 5_000_000_000,
                bbo_at_submit_bid=5000.00,
                bbo_at_submit_ask=5000.25,
                slippage_ticks=-1.0,
                fee_usd=1.0,
                maker=True,
            )
            return FillSimulationReport(
                engine_id=self.engine_id,
                instrument=req.instrument,
                qualification=qual,
                latency=req.latency,
                queue_model=req.queue_model,
                partial_fills=req.partial_fills,
                fills=(late,),
                total_fees_usd=1.0,
                fill_rate=1.0,
                mean_slippage_ticks=-1.0,
            )

    tr = FuturesTrade(date(2026, 3, 16), 1, 30, 5000.0, 60, 5010.0, "close", 10.0, 498.0)
    ev = evaluate_noise_band_fills(
        [tr],
        instrument=es,
        feed=feed,
        fill_model=_LateFillStub(),
        execution_mode="passive_entry",
        latency=ZERO_LATENCY,
    )
    assert ev.missed_entries == 1
    assert ev.paired_trades[0].missed_entry is True
    assert ev.paired_trades[0].exit_fill is None
    assert ev.fill_rate == 0.0
    assert ev.total_fees_usd == 0.0
    assert ev.mean_slippage_ticks is None
    assert ev.l2_net_usd == 0.0


def test_hftbacktest_simulation_engine_requires_public_boundary_and_validates_attestation():
    es = CME_FUTURES_SPECS["ES"]
    intent = FillOrderIntent(1, "buy", "market", "ioc", 1.0, 5000.50, 1_700_000_000_001_000_000, tag="entry")
    boundary = PublicBoundary(validator=None, codec=None)

    # Omitting boundary must fail closed at construction time (no silent JSON fallback)
    with pytest.raises(TypeError):
        hftbacktest_backend.HftBacktestSimulationEngine(
            instrument=es,
            intents=(intent,),
        )  # type: ignore[call-arg]

    # Passing boundary=None or a non-PublicBoundary object must fail closed
    for bad_boundary in (None, object(), "not-a-boundary"):
        with pytest.raises(TypeError, match="PublicBoundary"):
            hftbacktest_backend.HftBacktestSimulationEngine(
                instrument=es,
                intents=(intent,),
                boundary=bad_boundary,  # type: ignore[arg-type]
            )

    # limits_enforced must be a strict bool (no truthy int/str coercion)
    for bad_flag in (1, 0, "true", None):
        with pytest.raises(TypeError, match="limits_enforced"):
            hftbacktest_backend.HftBacktestSimulationEngine(
                instrument=es,
                intents=(intent,),
                boundary=boundary,
                limits_enforced=bad_flag,  # type: ignore[arg-type]
            )

    # Invalid sandbox_policy_digest fails fast at construction
    with pytest.raises(ValueError, match="SHA256"):
        hftbacktest_backend.HftBacktestSimulationEngine(
            instrument=es,
            intents=(intent,),
            boundary=boundary,
            sandbox_policy_digest="not-a-sha256",
        )

    # Valid construction succeeds without importing hftbacktest and defaults to limits_enforced=False
    engine = hftbacktest_backend.HftBacktestSimulationEngine(
        instrument=es,
        intents=(intent,),
        boundary=boundary,
    )
    assert engine.limits_enforced is False
    assert engine.describe().simulation_only is True
