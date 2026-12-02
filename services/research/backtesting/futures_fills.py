"""Intraday ES/NQ futures fill-model bridges for noise-band and order-flow AMT studies.

Research only. Converts bar-level trades from ``strategies/noise_band.py``
(``FuturesTrade``) and ``strategies/order_flow_amt/rules.py`` (``Trade``) into
``FillOrderIntent`` pairs, runs a causal two-pass fill simulation through any
injected ``FillModel`` against a qualified L2/tick feed, and reports bar-assumed vs
L2 queue/latency PnL deltas.

Two-pass causality:
1. Entry intents are simulated first (with passive entries strictly canceled before
   the scheduled exit timestamp so an entry can never fill after its exit).
2. Exit intents are submitted ONLY for trades whose entry actually filled, sized to
   the exact filled entry quantity (never submitting phantom exits for missed entries).

When no qualified L2/tick feed is supplied (the current Vertex storage state), every
bridge fails closed with an explicit ``status="data_gap"`` report rather than
fabricating order books from 5-minute OHLCV bars.
"""
from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Literal, Protocol
from zoneinfo import ZoneInfo

from .fill_models import (
    FeeSchedule,
    FillModel,
    FillOrderIntent,
    FillSimulationReport,
    FillSimulationRequest,
    LatencyConfig,
    QueueModelKind,
    RETAIL_IBKR_CME_LATENCY,
    SimulatedFill,
)
from .l2_feed import (
    InstrumentSpec,
    L2Feed,
    L2FeedQualification,
    describe_l2_data_gap,
    qualify_l2_feed,
)

ET = ZoneInfo("America/New_York")
ExecutionMode = Literal["marketable", "passive_entry"]
EvaluationStatus = Literal["evaluated", "data_gap"]
_NS_PER_SEC = 1_000_000_000
_AMT_BAR_MINUTES = 5
_QTY_EPS = 1e-9


class NoiseBandTradeLike(Protocol):
    day: date
    side: int
    entry_minute: int
    entry_price: float
    exit_minute: int
    exit_price: float
    exit_reason: str
    usd: float


class AmtTradeLike(Protocol):
    symbol: str
    day: str
    rule: str
    side: int
    entry_bar: int
    exit_bar: int
    entry_price: float
    exit_price: float
    exit_reason: str


def session_minute_to_utc_ns(day: date | str, minutes_after_open: int) -> int:
    """Convert an RTH session day + minutes after 09:30 America/New_York into UTC nanoseconds."""
    d = date.fromisoformat(day) if isinstance(day, str) else day
    local_dt = datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET) + timedelta(minutes=minutes_after_open)
    utc_dt = local_dt.astimezone(UTC)
    epoch = datetime(1970, 1, 1, tzinfo=UTC)
    delta = utc_dt - epoch
    return (delta.days * 86400 + delta.seconds) * _NS_PER_SEC + delta.microseconds * 1_000


def _snap_to_tick(price: float, tick_size: float) -> float:
    return round(round(price / tick_size) * tick_size, 8)


def _validate_scales(scales: Sequence[float] | None, count: int) -> list[float]:
    if scales is None:
        return [1.0] * count
    if len(scales) != count:
        raise ValueError("price_scales length must match trades length")
    out: list[float] = []
    for k in scales:
        if isinstance(k, bool) or not isinstance(k, (int, float)) or not math.isfinite(k) or k <= 0:
            raise ValueError("every price_scale must be a positive finite number")
        out.append(float(k))
    return out


def _pair_intents(
    *,
    index: int,
    side: int,
    entry_ts_ns: int,
    exit_ts_ns: int,
    entry_price: float,
    exit_price: float,
    exit_reason: str,
    instrument: InstrumentSpec,
    contracts: float,
    execution_mode: ExecutionMode,
    passive_cancel_after_ns: int | None,
) -> tuple[FillOrderIntent, FillOrderIntent]:
    entry_side = "buy" if side > 0 else "sell"
    exit_side = "sell" if side > 0 else "buy"
    entry_oid = index * 2 + 1
    exit_oid = index * 2 + 2
    exit_submit_ns = max(exit_ts_ns, entry_ts_ns + 1)

    if execution_mode == "passive_entry":
        # Always cancel resting passive entries strictly before exit_submit_ns to prevent
        # an entry from filling after its scheduled exit.
        max_cancel = max(0, exit_submit_ns - entry_ts_ns - 1)
        cancel_ns = max_cancel if passive_cancel_after_ns is None else min(passive_cancel_after_ns, max_cancel)
        entry_intent = FillOrderIntent(
            order_id=entry_oid,
            side=entry_side,
            order_type="limit",
            time_in_force="gtc",
            qty=contracts,
            limit_price=_snap_to_tick(entry_price, instrument.tick_size),
            submit_ts_ns=entry_ts_ns,
            cancel_after_ns=cancel_ns,
            tag=f"trade-{index}:entry:passive",
        )
    else:
        entry_intent = FillOrderIntent(
            order_id=entry_oid,
            side=entry_side,
            order_type="market",
            time_in_force="ioc",
            qty=contracts,
            limit_price=_snap_to_tick(entry_price, instrument.tick_size),
            submit_ts_ns=entry_ts_ns,
            tag=f"trade-{index}:entry:marketable",
        )

    exit_intent = FillOrderIntent(
        order_id=exit_oid,
        side=exit_side,
        order_type="market",
        time_in_force="ioc",
        qty=contracts,
        limit_price=_snap_to_tick(exit_price, instrument.tick_size),
        submit_ts_ns=exit_submit_ns,
        tag=f"trade-{index}:exit:{exit_reason}",
    )
    return entry_intent, exit_intent


def intents_from_noise_band_trades(
    trades: Sequence[NoiseBandTradeLike],
    *,
    instrument: InstrumentSpec,
    contracts: float = 1.0,
    execution_mode: ExecutionMode = "marketable",
    passive_cancel_after_ns: int | None = None,
    price_scales: Sequence[float] | None = None,
) -> tuple[FillOrderIntent, ...]:
    """Translate ``noise_band.FuturesTrade`` records into chronological entry/exit intents."""
    scales = _validate_scales(price_scales, len(trades))
    out: list[FillOrderIntent] = []
    for idx, (tr, scale) in enumerate(zip(trades, scales)):
        entry_ns = session_minute_to_utc_ns(tr.day, tr.entry_minute)
        exit_ns = session_minute_to_utc_ns(tr.day, tr.exit_minute)
        e_int, x_int = _pair_intents(
            index=idx,
            side=tr.side,
            entry_ts_ns=entry_ns,
            exit_ts_ns=exit_ns,
            entry_price=tr.entry_price * scale,
            exit_price=tr.exit_price * scale,
            exit_reason=tr.exit_reason,
            instrument=instrument,
            contracts=contracts,
            execution_mode=execution_mode,
            passive_cancel_after_ns=passive_cancel_after_ns,
        )
        out.extend((e_int, x_int))
    return tuple(out)


def intents_from_amt_trades(
    trades: Sequence[AmtTradeLike],
    *,
    instrument: InstrumentSpec,
    contracts: float = 1.0,
    execution_mode: ExecutionMode = "marketable",
    passive_cancel_after_ns: int | None = None,
    bar_minutes: int = _AMT_BAR_MINUTES,
    price_scales: Sequence[float] | None = None,
) -> tuple[FillOrderIntent, ...]:
    """Translate ``order_flow_amt.rules.Trade`` records into entry/exit intents."""
    scales = _validate_scales(price_scales, len(trades))
    out: list[FillOrderIntent] = []
    for idx, (tr, scale) in enumerate(zip(trades, scales)):
        entry_ns = session_minute_to_utc_ns(tr.day, tr.entry_bar * bar_minutes)
        exit_minute = (tr.exit_bar + 1) * bar_minutes if tr.exit_reason == "time" else tr.exit_bar * bar_minutes
        exit_ns = session_minute_to_utc_ns(tr.day, exit_minute)
        e_int, x_int = _pair_intents(
            index=idx,
            side=tr.side,
            entry_ts_ns=entry_ns,
            exit_ts_ns=exit_ns,
            entry_price=tr.entry_price * scale,
            exit_price=tr.exit_price * scale,
            exit_reason=tr.exit_reason,
            instrument=instrument,
            contracts=contracts,
            execution_mode=execution_mode,
            passive_cancel_after_ns=passive_cancel_after_ns,
        )
        out.extend((e_int, x_int))
    return tuple(out)


@dataclass(frozen=True)
class PairedTradeFill:
    """Bar-assumed vs L2-simulated round-trip economics for one study trade."""

    trade_index: int
    day: str
    side: int
    exit_reason: str
    bar_net_usd: float
    entry_fill: SimulatedFill
    exit_fill: SimulatedFill | None
    filled_contracts: float
    missed_entry: bool
    unclosed_exit: bool
    l2_net_usd: float | None
    delta_usd: float | None

    def to_dict(self) -> dict[str, object]:
        return {
            "trade_index": self.trade_index,
            "day": self.day,
            "side": self.side,
            "exit_reason": self.exit_reason,
            "bar_net_usd": self.bar_net_usd,
            "filled_contracts": self.filled_contracts,
            "missed_entry": self.missed_entry,
            "unclosed_exit": self.unclosed_exit,
            "l2_net_usd": self.l2_net_usd,
            "delta_usd": self.delta_usd,
            "entry_fill": self.entry_fill.to_dict(),
            "exit_fill": self.exit_fill.to_dict() if self.exit_fill is not None else None,
        }


@dataclass(frozen=True)
class StudyFillEvaluation:
    """Study-level bar vs L2 queue/latency fill comparison (or explicit data gap)."""

    study_id: str
    status: EvaluationStatus
    symbol: str
    execution_mode: ExecutionMode
    trade_count: int
    bar_net_usd: float
    qualification: L2FeedQualification
    engine_id: str | None = None
    l2_net_usd: float | None = None
    delta_usd: float | None = None
    fill_rate: float | None = None
    missed_entries: int = 0
    unclosed_exits: int = 0
    mean_slippage_ticks: float | None = None
    total_fees_usd: float | None = None
    paired_trades: tuple[PairedTradeFill, ...] = ()
    report: FillSimulationReport | None = None
    gap_summary: dict[str, object] | None = None
    execution_authorized: bool = False

    def __post_init__(self) -> None:
        if self.execution_authorized is not False:
            raise ValueError("study fill evaluations never authorize execution")

    def to_dict(self) -> dict[str, object]:
        return {
            "study_id": self.study_id,
            "status": self.status,
            "symbol": self.symbol,
            "execution_mode": self.execution_mode,
            "trade_count": self.trade_count,
            "bar_net_usd": self.bar_net_usd,
            "engine_id": self.engine_id,
            "l2_net_usd": self.l2_net_usd,
            "delta_usd": self.delta_usd,
            "fill_rate": self.fill_rate,
            "missed_entries": self.missed_entries,
            "unclosed_exits": self.unclosed_exits,
            "mean_slippage_ticks": self.mean_slippage_ticks,
            "total_fees_usd": self.total_fees_usd,
            "qualification": self.qualification.to_dict(),
            "gap_summary": self.gap_summary,
            "paired_trades": [p.to_dict() for p in self.paired_trades],
            "execution_authorized": False,
        }


def _evaluate_pairs(
    *,
    study_id: str,
    days: Sequence[str],
    sides: Sequence[int],
    exit_reasons: Sequence[str],
    bar_nets_usd: Sequence[float],
    intents: tuple[FillOrderIntent, ...],
    instrument: InstrumentSpec,
    feed: L2Feed | None,
    fill_model: FillModel | None,
    execution_mode: ExecutionMode,
    latency: LatencyConfig,
    queue_model: QueueModelKind,
    fees: FeeSchedule,
    partial_fills: bool,
) -> StudyFillEvaluation:
    trade_count = len(days)
    bar_total = round(sum(bar_nets_usd), 4)
    date_range = (min(days), max(days)) if days else None

    if not intents:
        qual = qualify_l2_feed(feed, instrument=instrument, intent_ts_ns=(), require_trades=True)
        if not qual.qualified or feed is None or fill_model is None:
            final_qual = (
                qual
                if not qual.qualified
                else L2FeedQualification(
                    status="data_gap",
                    symbol=instrument.symbol,
                    reasons=("fill_model_unavailable",),
                    event_count=qual.event_count,
                    depth_event_count=qual.depth_event_count,
                    trade_event_count=qual.trade_event_count,
                    start_ts_ns=qual.start_ts_ns,
                    end_ts_ns=qual.end_ts_ns,
                    feed_digest=qual.feed_digest,
                    source_id=qual.source_id,
                    is_synthetic=qual.is_synthetic,
                )
            )
            return StudyFillEvaluation(
                study_id=study_id,
                status="data_gap",
                symbol=instrument.symbol,
                execution_mode=execution_mode,
                trade_count=0,
                bar_net_usd=0.0,
                qualification=final_qual,
                gap_summary=describe_l2_data_gap(instrument.symbol, date_range=date_range),
            )
        return StudyFillEvaluation(
            study_id=study_id,
            status="evaluated",
            symbol=instrument.symbol,
            execution_mode=execution_mode,
            trade_count=0,
            bar_net_usd=0.0,
            qualification=qual,
            engine_id=fill_model.engine_id,
            l2_net_usd=0.0,
            delta_usd=0.0,
            fill_rate=1.0,
        )

    qual = qualify_l2_feed(
        feed,
        instrument=instrument,
        intent_ts_ns=[i.submit_ts_ns for i in intents],
        require_trades=True,
    )
    if not qual.qualified or feed is None or fill_model is None:
        reasons = qual.reasons if not qual.qualified else ("fill_model_unavailable",)
        final_qual = (
            qual
            if not qual.qualified
            else L2FeedQualification(
                status="data_gap",
                symbol=instrument.symbol,
                reasons=reasons,
                event_count=qual.event_count,
                depth_event_count=qual.depth_event_count,
                trade_event_count=qual.trade_event_count,
                start_ts_ns=qual.start_ts_ns,
                end_ts_ns=qual.end_ts_ns,
                feed_digest=qual.feed_digest,
                source_id=qual.source_id,
                is_synthetic=qual.is_synthetic,
            )
        )
        return StudyFillEvaluation(
            study_id=study_id,
            status="data_gap",
            symbol=instrument.symbol,
            execution_mode=execution_mode,
            trade_count=trade_count,
            bar_net_usd=bar_total,
            qualification=final_qual,
            gap_summary=describe_l2_data_gap(instrument.symbol, date_range=date_range),
        )

    # Pass 1: simulate entries only so missed entries never submit phantom exits.
    entry_intents = tuple(intents[idx * 2] for idx in range(trade_count))
    exit_templates = tuple(intents[idx * 2 + 1] for idx in range(trade_count))
    entry_report = fill_model.simulate_fills(
        FillSimulationRequest(
            instrument=instrument,
            feed=feed,
            intents=entry_intents,
            latency=latency,
            queue_model=queue_model,
            fees=fees,
            partial_fills=partial_fills,
        )
    )
    entry_by_id = {f.order_id: f for f in entry_report.fills}

    # Pass 2: build exits ONLY for causally filled entries, sized to actual filled entry qty.
    active_exits: list[FillOrderIntent] = []
    valid_entries: dict[int, SimulatedFill] = {}
    for idx in range(trade_count):
        e_fill = entry_by_id[idx * 2 + 1]
        x_tmpl = exit_templates[idx]
        causally_filled = (
            e_fill.filled_qty > _QTY_EPS
            and e_fill.avg_fill_price is not None
            and (e_fill.exch_ts_ns is None or e_fill.exch_ts_ns <= x_tmpl.submit_ts_ns + latency.entry_latency_ns)
        )
        if causally_filled:
            valid_entries[idx] = e_fill
            active_exits.append(
                FillOrderIntent(
                    order_id=x_tmpl.order_id,
                    side=x_tmpl.side,
                    order_type=x_tmpl.order_type,
                    time_in_force=x_tmpl.time_in_force,
                    qty=e_fill.filled_qty,
                    limit_price=x_tmpl.limit_price,
                    submit_ts_ns=x_tmpl.submit_ts_ns,
                    cancel_after_ns=x_tmpl.cancel_after_ns,
                    tag=x_tmpl.tag,
                )
            )

    exit_by_id: dict[int, SimulatedFill] = {}
    if active_exits:
        exit_report = fill_model.simulate_fills(
            FillSimulationRequest(
                instrument=instrument,
                feed=feed,
                intents=tuple(active_exits),
                latency=latency,
                queue_model=queue_model,
                fees=fees,
                partial_fills=partial_fills,
            )
        )
        exit_by_id = {f.order_id: f for f in exit_report.fills}

    paired: list[PairedTradeFill] = []
    executed_fills: list[SimulatedFill] = []
    causal_fills: list[SimulatedFill] = []
    l2_total = 0.0
    missed = 0
    unclosed = 0

    for idx in range(trade_count):
        e_fill = entry_by_id[idx * 2 + 1]
        executed_fills.append(e_fill)
        if idx not in valid_entries:
            missed += 1
            paired.append(
                PairedTradeFill(
                    trade_index=idx,
                    day=days[idx],
                    side=sides[idx],
                    exit_reason=exit_reasons[idx],
                    bar_net_usd=round(bar_nets_usd[idx], 4),
                    entry_fill=e_fill,
                    exit_fill=None,
                    filled_contracts=0.0,
                    missed_entry=True,
                    unclosed_exit=False,
                    l2_net_usd=0.0,
                    delta_usd=round(-bar_nets_usd[idx], 4),
                )
            )
            continue

        causal_fills.append(e_fill)
        x_fill = exit_by_id[idx * 2 + 2]
        executed_fills.append(x_fill)
        causal_fills.append(x_fill)
        exit_order_valid = (
            x_fill.filled_qty >= e_fill.filled_qty - _QTY_EPS
            and x_fill.avg_fill_price is not None
            and (
                e_fill.exch_ts_ns is None
                or x_fill.exch_ts_ns is None
                or e_fill.exch_ts_ns <= x_fill.exch_ts_ns
            )
        )
        if not exit_order_valid:
            unclosed += 1
            paired.append(
                PairedTradeFill(
                    trade_index=idx,
                    day=days[idx],
                    side=sides[idx],
                    exit_reason=exit_reasons[idx],
                    bar_net_usd=round(bar_nets_usd[idx], 4),
                    entry_fill=e_fill,
                    exit_fill=x_fill,
                    filled_contracts=min(e_fill.filled_qty, x_fill.filled_qty),
                    missed_entry=False,
                    unclosed_exit=True,
                    l2_net_usd=None,
                    delta_usd=None,
                )
            )
            continue

        assert e_fill.avg_fill_price is not None and x_fill.avg_fill_price is not None
        matched_qty = e_fill.filled_qty
        gross_usd = sides[idx] * (x_fill.avg_fill_price - e_fill.avg_fill_price) * instrument.contract_multiplier * matched_qty
        net_usd = round(gross_usd - e_fill.fee_usd - x_fill.fee_usd, 4)
        l2_total += net_usd
        paired.append(
            PairedTradeFill(
                trade_index=idx,
                day=days[idx],
                side=sides[idx],
                exit_reason=exit_reasons[idx],
                bar_net_usd=round(bar_nets_usd[idx], 4),
                entry_fill=e_fill,
                exit_fill=x_fill,
                filled_contracts=matched_qty,
                missed_entry=False,
                unclosed_exit=False,
                l2_net_usd=net_usd,
                delta_usd=round(net_usd - bar_nets_usd[idx], 4),
            )
        )

    # Aggregate requested qty over all entry attempts + exits of opened positions,
    # and filled qty/fees/slippage strictly over causally valid entries and their exits.
    req_qty = sum(f.requested_qty for f in executed_fills)
    fill_qty = sum(f.filled_qty for f in causal_fills)
    fill_rate = round(fill_qty / req_qty, 6) if req_qty > 0 else 0.0
    total_fees = round(sum(f.fee_usd for f in causal_fills if f.filled_qty > _QTY_EPS), 6)
    slips = [f.slippage_ticks for f in causal_fills if f.slippage_ticks is not None and f.filled_qty > _QTY_EPS]
    mean_slip = round(sum(slips) / len(slips), 6) if slips else None

    # Do not publish a partial numeric total when any trade remains unclosed.
    l2_rounded = round(l2_total, 4) if unclosed == 0 else None
    delta_total = round(l2_rounded - bar_total, 4) if l2_rounded is not None else None
    combined_report = FillSimulationReport(
        engine_id=entry_report.engine_id,
        instrument=instrument,
        qualification=entry_report.qualification,
        latency=latency,
        queue_model=queue_model,
        partial_fills=partial_fills,
        fills=tuple(executed_fills),
        total_fees_usd=total_fees,
        fill_rate=fill_rate,
        mean_slippage_ticks=mean_slip,
        execution_authorized=False,
    )
    return StudyFillEvaluation(
        study_id=study_id,
        status="evaluated",
        symbol=instrument.symbol,
        execution_mode=execution_mode,
        trade_count=trade_count,
        bar_net_usd=bar_total,
        qualification=entry_report.qualification,
        engine_id=entry_report.engine_id,
        l2_net_usd=l2_rounded,
        delta_usd=delta_total,
        fill_rate=fill_rate,
        missed_entries=missed,
        unclosed_exits=unclosed,
        mean_slippage_ticks=mean_slip,
        total_fees_usd=total_fees,
        paired_trades=tuple(paired),
        report=combined_report,
    )


def evaluate_noise_band_fills(
    trades: Sequence[NoiseBandTradeLike],
    *,
    instrument: InstrumentSpec,
    feed: L2Feed | None,
    fill_model: FillModel | None,
    contracts: float = 1.0,
    bar_contracts: float = 1.0,
    execution_mode: ExecutionMode = "marketable",
    latency: LatencyConfig = RETAIL_IBKR_CME_LATENCY,
    queue_model: QueueModelKind = "risk_adverse",
    fees: FeeSchedule = FeeSchedule(maker_per_contract_usd=1.0, taker_per_contract_usd=1.0),
    partial_fills: bool = True,
    passive_cancel_after_ns: int | None = None,
    price_scales: Sequence[float] | None = None,
    bar_nets_usd: Sequence[float] | None = None,
) -> StudyFillEvaluation:
    """Compare bar-assumed ``noise_band`` futures trades against an L2 queue/latency fill model."""
    if isinstance(bar_contracts, bool) or not isinstance(bar_contracts, (int, float)) or bar_contracts <= 0:
        raise ValueError("bar_contracts must be positive")
    intents = intents_from_noise_band_trades(
        trades,
        instrument=instrument,
        contracts=contracts,
        execution_mode=execution_mode,
        passive_cancel_after_ns=passive_cancel_after_ns,
        price_scales=price_scales,
    )
    if bar_nets_usd is None:
        scale_ratio = float(contracts) / float(bar_contracts)
        nets = [t.usd * scale_ratio for t in trades]
    else:
        if len(bar_nets_usd) != len(trades):
            raise ValueError("bar_nets_usd length must match trades length")
        nets = list(bar_nets_usd)
    return _evaluate_pairs(
        study_id="noise_band_futures",
        days=[t.day.isoformat() for t in trades],
        sides=[t.side for t in trades],
        exit_reasons=[t.exit_reason for t in trades],
        bar_nets_usd=nets,
        intents=intents,
        instrument=instrument,
        feed=feed,
        fill_model=fill_model,
        execution_mode=execution_mode,
        latency=latency,
        queue_model=queue_model,
        fees=fees,
        partial_fills=partial_fills,
    )


def evaluate_amt_fills(
    trades: Sequence[AmtTradeLike],
    *,
    instrument: InstrumentSpec,
    feed: L2Feed | None,
    fill_model: FillModel | None,
    bar_nets_usd: Sequence[float] | None = None,
    contracts: float = 1.0,
    execution_mode: ExecutionMode = "marketable",
    latency: LatencyConfig = RETAIL_IBKR_CME_LATENCY,
    queue_model: QueueModelKind = "risk_adverse",
    fees: FeeSchedule = FeeSchedule(maker_per_contract_usd=1.0, taker_per_contract_usd=1.0),
    partial_fills: bool = True,
    passive_cancel_after_ns: int | None = None,
    price_scales: Sequence[float] | None = None,
) -> StudyFillEvaluation:
    """Compare ``order_flow_amt`` trades against an L2 queue/latency fill model."""
    scales = _validate_scales(price_scales, len(trades))
    intents = intents_from_amt_trades(
        trades,
        instrument=instrument,
        contracts=contracts,
        execution_mode=execution_mode,
        passive_cancel_after_ns=passive_cancel_after_ns,
        price_scales=scales,
    )
    if bar_nets_usd is None:
        nets = [
            t.side * ((t.exit_price - t.entry_price) * scale) * instrument.contract_multiplier * contracts
            - (fees.taker_per_contract_usd * 2.0 * contracts)
            for t, scale in zip(trades, scales)
        ]
    else:
        if len(bar_nets_usd) != len(trades):
            raise ValueError("bar_nets_usd length must match trades length")
        nets = list(bar_nets_usd)
    return _evaluate_pairs(
        study_id="order_flow_amt",
        days=[t.day for t in trades],
        sides=[t.side for t in trades],
        exit_reasons=[t.exit_reason for t in trades],
        bar_nets_usd=nets,
        intents=intents,
        instrument=instrument,
        feed=feed,
        fill_model=fill_model,
        execution_mode=execution_mode,
        latency=latency,
        queue_model=queue_model,
        fees=fees,
        partial_fills=partial_fills,
    )


__all__ = [
    "AmtTradeLike",
    "EvaluationStatus",
    "ExecutionMode",
    "NoiseBandTradeLike",
    "PairedTradeFill",
    "StudyFillEvaluation",
    "evaluate_amt_fills",
    "evaluate_noise_band_fills",
    "intents_from_amt_trades",
    "intents_from_noise_band_trades",
    "session_minute_to_utc_ns",
]
