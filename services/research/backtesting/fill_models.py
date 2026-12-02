"""Hot-swappable queue/latency fill-model port and pure-Python reference adapter.

Research only. Intraday futures studies and replay boundaries depend on the
``FillModel`` protocol in this module, never on a vendor package. Vendor adapters
(such as ``hftbacktest_backend.HftBacktestFillModel``) implement this port behind an
optional hash-locked dependency.

Every record returned here is research simulation evidence only and carries
``execution_authorized = False``. Nothing here routes, places, or authorizes an order.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal, Protocol, runtime_checkable

from .l2_feed import (
    BookEvent,
    InstrumentSpec,
    L2DataGapError,
    L2Feed,
    L2FeedQualification,
    is_tick_aligned,
    qualify_l2_feed,
)

OrderSide = Literal["buy", "sell"]
OrderType = Literal["limit", "market"]
TimeInForce = Literal["gtc", "gtx", "ioc", "fok"]
FillStatus = Literal["filled", "partially_filled", "canceled", "expired", "open", "rejected"]
QueueModelKind = Literal["risk_adverse", "power_prob_2", "power_prob_3", "log_prob", "log_prob_2"]

VALID_ORDER_SIDES: frozenset[str] = frozenset({"buy", "sell"})
VALID_ORDER_TYPES: frozenset[str] = frozenset({"limit", "market"})
VALID_TIFS: frozenset[str] = frozenset({"gtc", "gtx", "ioc", "fok"})
VALID_QUEUE_MODELS: frozenset[str] = frozenset(
    {"risk_adverse", "power_prob_2", "power_prob_3", "log_prob", "log_prob_2"}
)
FILL_REPORT_LABEL = "research_l2_fill_simulation_not_execution_authority"
_LOT_EPS = 1e-9


def _require_nonneg_int(name: str, value: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be a non-negative integer")
    return value


def _require_nonneg_float(name: str, value: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError(f"{name} must be a non-negative finite number")
    return float(value)


def _is_lot_aligned(qty: float, lot_size: float) -> bool:
    lots = qty / lot_size
    return lots > 0 and abs(lots - round(lots)) <= _LOT_EPS * max(1.0, abs(lots))


@dataclass(frozen=True)
class LatencyConfig:
    """One-way order-entry and exchange-response latency in nanoseconds."""

    entry_latency_ns: int = 0
    response_latency_ns: int = 0

    def __post_init__(self) -> None:
        _require_nonneg_int("entry_latency_ns", self.entry_latency_ns)
        _require_nonneg_int("response_latency_ns", self.response_latency_ns)


ZERO_LATENCY = LatencyConfig(entry_latency_ns=0, response_latency_ns=0)
RETAIL_IBKR_CME_LATENCY = LatencyConfig(entry_latency_ns=15_000_000, response_latency_ns=15_000_000)
STRESSED_CME_LATENCY = LatencyConfig(entry_latency_ns=50_000_000, response_latency_ns=50_000_000)


@dataclass(frozen=True)
class FeeSchedule:
    """Per-contract commission/exchange fee schedule in USD per side."""

    maker_per_contract_usd: float = 1.0
    taker_per_contract_usd: float = 1.0

    def __post_init__(self) -> None:
        object.__setattr__(
            self, "maker_per_contract_usd", _require_nonneg_float("maker_per_contract_usd", self.maker_per_contract_usd)
        )
        object.__setattr__(
            self, "taker_per_contract_usd", _require_nonneg_float("taker_per_contract_usd", self.taker_per_contract_usd)
        )


@dataclass(frozen=True)
class FillOrderIntent:
    """One research-only replay order intent (never a live/dispatchable broker order)."""

    order_id: int
    side: OrderSide
    order_type: OrderType
    time_in_force: TimeInForce
    qty: float
    limit_price: float
    submit_ts_ns: int
    cancel_after_ns: int | None = None
    tag: str = ""

    def __post_init__(self) -> None:
        if isinstance(self.order_id, bool) or not isinstance(self.order_id, int) or self.order_id <= 0:
            raise ValueError("order_id must be a positive integer")
        if self.side not in VALID_ORDER_SIDES:
            raise ValueError(f"side must be 'buy' or 'sell', got {self.side!r}")
        if self.order_type not in VALID_ORDER_TYPES:
            raise ValueError(f"order_type must be 'limit' or 'market', got {self.order_type!r}")
        if self.time_in_force not in VALID_TIFS:
            raise ValueError(f"unsupported time_in_force: {self.time_in_force!r}")
        if self.order_type == "market" and self.time_in_force == "gtx":
            raise ValueError("market orders cannot use post-only time_in_force 'gtx'")
        if self.order_type == "market" and self.time_in_force == "fok":
            raise ValueError("market orders cannot use fill-or-kill time_in_force 'fok'")
        if isinstance(self.qty, bool) or not isinstance(self.qty, (int, float)) or not math.isfinite(self.qty) or self.qty <= 0:
            raise ValueError("qty must be a positive finite number")
        object.__setattr__(self, "qty", float(self.qty))
        if self.order_type == "limit":
            if (
                isinstance(self.limit_price, bool)
                or not isinstance(self.limit_price, (int, float))
                or not math.isfinite(self.limit_price)
                or self.limit_price <= 0
            ):
                raise ValueError("limit_price must be a positive finite number for limit orders")
        else:
            _require_nonneg_float("limit_price", self.limit_price)
        object.__setattr__(self, "limit_price", float(self.limit_price))
        if isinstance(self.submit_ts_ns, bool) or not isinstance(self.submit_ts_ns, int) or self.submit_ts_ns <= 0:
            raise ValueError("submit_ts_ns must be a positive integer")
        if self.cancel_after_ns is not None:
            _require_nonneg_int("cancel_after_ns", self.cancel_after_ns)
        if not isinstance(self.tag, str):
            raise ValueError("tag must be a string")


@dataclass(frozen=True)
class FillSimulationRequest:
    """Sealed inputs to one offline queue/latency fill simulation."""

    instrument: InstrumentSpec
    feed: L2Feed
    intents: tuple[FillOrderIntent, ...]
    latency: LatencyConfig = ZERO_LATENCY
    queue_model: QueueModelKind = "risk_adverse"
    fees: FeeSchedule = FeeSchedule()
    partial_fills: bool = True

    def __post_init__(self) -> None:
        if self.queue_model not in VALID_QUEUE_MODELS:
            raise ValueError(f"unsupported queue_model: {self.queue_model!r}")
        if not isinstance(self.partial_fills, bool):
            raise ValueError("partial_fills must be a boolean")
        intents = tuple(self.intents)
        if not intents:
            raise ValueError("FillSimulationRequest requires at least one FillOrderIntent")
        seen_ids: set[int] = set()
        for intent in intents:
            if not isinstance(intent, FillOrderIntent):
                raise ValueError("intents must be FillOrderIntent instances")
            if intent.order_id in seen_ids:
                raise ValueError(f"duplicate order_id: {intent.order_id}")
            seen_ids.add(intent.order_id)
            if not _is_lot_aligned(intent.qty, self.instrument.lot_size):
                raise ValueError(f"order {intent.order_id}: qty {intent.qty} is not a multiple of lot_size {self.instrument.lot_size}")
            if intent.order_type == "limit" and not is_tick_aligned(intent.limit_price, self.instrument.tick_size):
                raise ValueError(
                    f"order {intent.order_id}: limit_price {intent.limit_price} is not aligned to tick_size {self.instrument.tick_size}"
                )
        object.__setattr__(self, "intents", intents)


@dataclass(frozen=True)
class SimulatedFill:
    """Simulated fill outcome of one FillOrderIntent."""

    order_id: int
    tag: str
    side: OrderSide
    order_type: OrderType
    time_in_force: TimeInForce
    status: FillStatus
    requested_qty: float
    filled_qty: float
    avg_fill_price: float | None
    submit_ts_ns: int
    exch_ts_ns: int | None
    bbo_at_submit_bid: float | None
    bbo_at_submit_ask: float | None
    slippage_ticks: float | None
    fee_usd: float
    maker: bool = False
    multilevel_collapsed: bool = False

    def to_dict(self) -> dict[str, object]:
        return {
            "order_id": self.order_id,
            "tag": self.tag,
            "side": self.side,
            "order_type": self.order_type,
            "time_in_force": self.time_in_force,
            "status": self.status,
            "requested_qty": self.requested_qty,
            "filled_qty": self.filled_qty,
            "avg_fill_price": self.avg_fill_price,
            "submit_ts_ns": self.submit_ts_ns,
            "exch_ts_ns": self.exch_ts_ns,
            "bbo_at_submit_bid": self.bbo_at_submit_bid,
            "bbo_at_submit_ask": self.bbo_at_submit_ask,
            "slippage_ticks": self.slippage_ticks,
            "fee_usd": self.fee_usd,
            "maker": self.maker,
            "multilevel_collapsed": self.multilevel_collapsed,
        }


@dataclass(frozen=True)
class FillSimulationReport:
    """Immutable fill-simulation output; research evidence only."""

    engine_id: str
    instrument: InstrumentSpec
    qualification: L2FeedQualification
    latency: LatencyConfig
    queue_model: QueueModelKind
    partial_fills: bool
    fills: tuple[SimulatedFill, ...]
    total_fees_usd: float
    fill_rate: float
    mean_slippage_ticks: float | None
    execution_authorized: bool = False
    label: str = FILL_REPORT_LABEL

    def __post_init__(self) -> None:
        if self.execution_authorized is not False:
            raise ValueError("fill simulation reports never authorize execution")

    def to_dict(self) -> dict[str, object]:
        return {
            "engine_id": self.engine_id,
            "instrument": self.instrument.symbol,
            "qualification": self.qualification.to_dict(),
            "latency_ns": {
                "entry": self.latency.entry_latency_ns,
                "response": self.latency.response_latency_ns,
            },
            "queue_model": self.queue_model,
            "partial_fills": self.partial_fills,
            "fills": [f.to_dict() for f in self.fills],
            "total_fees_usd": self.total_fees_usd,
            "fill_rate": self.fill_rate,
            "mean_slippage_ticks": self.mean_slippage_ticks,
            "execution_authorized": False,
            "label": self.label,
        }


@runtime_checkable
class FillModel(Protocol):
    """Port implemented by offline L2/tick queue and latency fill simulators."""

    engine_id: str

    def simulate_fills(self, request: FillSimulationRequest) -> FillSimulationReport:
        """Simulate fills for all intents in ``request`` against its qualified L2 feed."""
        ...


def compute_slippage_ticks(
    *,
    side: OrderSide,
    fill_price: float | None,
    bbo_bid: float | None,
    bbo_ask: float | None,
    tick_size: float,
) -> float | None:
    """Adverse ticks relative to the submit-time touch (ask for buys, bid for sells).

    Positive means worse than the submit-time touch (latency walk or book sweep).
    Negative means better than the touch (e.g. passive limit fill capturing spread).
    """
    if fill_price is None:
        return None
    if side == "buy":
        if bbo_ask is None:
            return None
        return round((fill_price - bbo_ask) / tick_size, 6)
    if bbo_bid is None:
        return None
    return round((bbo_bid - fill_price) / tick_size, 6)


def summarize_fills(
    *,
    engine_id: str,
    request: FillSimulationRequest,
    qualification: L2FeedQualification,
    fills: tuple[SimulatedFill, ...],
) -> FillSimulationReport:
    """Aggregate individual SimulatedFill records into a FillSimulationReport."""
    requested = sum(f.requested_qty for f in fills)
    filled = sum(f.filled_qty for f in fills)
    total_fees = round(sum(f.fee_usd for f in fills), 6)
    slips = [f.slippage_ticks for f in fills if f.slippage_ticks is not None and f.filled_qty > 0]
    mean_slip = round(sum(slips) / len(slips), 6) if slips else None
    fill_rate = round(filled / requested, 6) if requested > 0 else 0.0
    return FillSimulationReport(
        engine_id=engine_id,
        instrument=request.instrument,
        qualification=qualification,
        latency=request.latency,
        queue_model=request.queue_model,
        partial_fills=request.partial_fills,
        fills=fills,
        total_fees_usd=total_fees,
        fill_rate=fill_rate,
        mean_slippage_ticks=mean_slip,
        execution_authorized=False,
    )


class _BookState:
    """Minimal L2 price-level map for the pure-Python zero-queue reference model."""

    def __init__(self) -> None:
        self.bids: dict[float, float] = {}
        self.asks: dict[float, float] = {}

    def apply(self, ev: BookEvent) -> None:
        if ev.kind == "depth_clear":
            if ev.side == "buy":
                if ev.price > 0:
                    for px in [p for p in self.bids if p >= ev.price]:
                        del self.bids[px]
                else:
                    self.bids.clear()
            elif ev.side == "sell":
                if ev.price > 0:
                    for px in [p for p in self.asks if p <= ev.price]:
                        del self.asks[px]
                else:
                    self.asks.clear()
            else:
                self.bids.clear()
                self.asks.clear()
            return
        if ev.kind in ("depth_snapshot", "depth_update"):
            side_map = self.bids if ev.side == "buy" else self.asks
            if ev.qty <= 0:
                side_map.pop(ev.price, None)
            else:
                side_map[ev.price] = ev.qty

    def best_bid(self) -> float | None:
        return max(self.bids) if self.bids else None

    def best_ask(self) -> float | None:
        return min(self.asks) if self.asks else None

    def sweep(
        self,
        side: OrderSide,
        qty: float,
        limit_price: float | None,
        *,
        partial_fills: bool,
        consume: bool = True,
    ) -> tuple[float, float | None]:
        """Walk opposing levels up to ``limit_price`` (None for market). Returns (filled_qty, vwap)."""
        if side == "buy":
            side_map = self.asks
            levels = sorted(side_map.items())
            eligible = [(p, q) for p, q in levels if limit_price is None or p <= limit_price]
        else:
            side_map = self.bids
            levels = sorted(side_map.items(), reverse=True)
            eligible = [(p, q) for p, q in levels if limit_price is None or p >= limit_price]
        if not eligible:
            return 0.0, None
        if not partial_fills:
            # Mirror atomic touch fill when queue/partial fills are disabled
            return qty, eligible[0][0]
        remaining = qty
        notional = 0.0
        taken: list[tuple[float, float]] = []
        for px, avail in eligible:
            take = min(remaining, avail)
            notional += take * px
            remaining -= take
            taken.append((px, take))
            if remaining <= 0:
                break
        filled = qty - remaining
        if filled <= 0:
            return 0.0, None
        if consume:
            for px, take in taken:
                left = side_map[px] - take
                if left <= 1e-12:
                    side_map.pop(px, None)
                else:
                    side_map[px] = left
        return filled, notional / filled


class TopOfBookReferenceFillModel:
    """Pure-Python zero-queue latency/book-walk reference implementing ``FillModel``.

    Models entry latency and L2 book walking on aggressive orders, and optimistic
    zero-queue touch fills on passive orders (a passive limit fills immediately when
    any subsequent trade prints at or through the limit before cancel/end-of-feed).
    Useful as a zero-dependency CI baseline and as an optimistic upper bound when
    comparing against ``hftbacktest``'s risk-adverse queue position model.
    """

    engine_id: str = "vertex-tob-reference-1.0.0"

    def simulate_fills(self, request: FillSimulationRequest) -> FillSimulationReport:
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

        events = request.feed.events
        ordered_intents = sorted(request.intents, key=lambda i: (i.submit_ts_ns, i.order_id))
        by_id: dict[int, SimulatedFill] = {}

        for intent in ordered_intents:
            # Observe local BBO strictly at submit_ts_ns (causal: local_ts_ns <= submit_ts_ns).
            local_book = _BookState()
            for ev in events:
                if ev.local_ts_ns > intent.submit_ts_ns:
                    break
                local_book.apply(ev)
            bbo_bid = local_book.best_bid()
            bbo_ask = local_book.best_ask()

            # Advance exchange book to arrival time (exch_ts_ns <= arrival_ts_ns).
            arrival_ns = intent.submit_ts_ns + request.latency.entry_latency_ns
            exch_book = _BookState()
            idx = 0
            n = len(events)
            while idx < n and events[idx].exch_ts_ns <= arrival_ns:
                exch_book.apply(events[idx])
                idx += 1

            exch_bid = exch_book.best_bid()
            exch_ask = exch_book.best_ask()

            # Check if marketable upon arrival at exchange.
            is_marketable = (
                intent.order_type == "market"
                or (intent.side == "buy" and exch_ask is not None and intent.limit_price >= exch_ask)
                or (intent.side == "sell" and exch_bid is not None and intent.limit_price <= exch_bid)
            )

            filled_qty = 0.0
            taker_qty = 0.0
            maker_qty = 0.0
            avg_px: float | None = None
            fill_exch_ts: int | None = None
            status: FillStatus = "open"
            maker = False

            if intent.time_in_force == "gtx" and is_marketable:
                status = "expired"
            elif is_marketable:
                cap = None if intent.order_type == "market" else intent.limit_price
                fqty, fpx = exch_book.sweep(
                    intent.side,
                    intent.qty,
                    cap,
                    partial_fills=request.partial_fills,
                    consume=intent.time_in_force != "fok",
                )
                if intent.time_in_force == "fok" and fqty < intent.qty:
                    status = "expired"
                elif fqty > 0:
                    filled_qty = fqty
                    taker_qty = fqty
                    avg_px = fpx
                    fill_exch_ts = arrival_ns
                    if fqty >= intent.qty:
                        status = "filled"
                    elif intent.time_in_force == "ioc" or intent.order_type == "market":
                        status = "expired"
                    else:
                        status = "partially_filled"
                elif intent.time_in_force in ("ioc", "fok") or intent.order_type == "market":
                    status = "expired"
            elif intent.time_in_force in ("ioc", "fok"):
                status = "expired"

            # If resting passive limit order, scan forward for zero-queue touch/cross until cancel_ts.
            if intent.order_type == "limit" and status in ("open", "partially_filled") and filled_qty < intent.qty:
                cancel_exch_ns = (
                    intent.submit_ts_ns + intent.cancel_after_ns + request.latency.entry_latency_ns
                    if intent.cancel_after_ns is not None
                    else None
                )
                for ev in events[idx:]:
                    if cancel_exch_ns is not None and ev.exch_ts_ns > cancel_exch_ns:
                        status = "canceled"
                        break
                    exch_book.apply(ev)
                    crossed = False
                    if ev.kind == "trade":
                        if intent.side == "buy" and ev.price <= intent.limit_price:
                            crossed = True
                        elif intent.side == "sell" and ev.price >= intent.limit_price:
                            crossed = True
                    elif ev.kind in ("depth_snapshot", "depth_update"):
                        eb, ea = exch_book.best_bid(), exch_book.best_ask()
                        if intent.side == "buy" and ea is not None and ea <= intent.limit_price:
                            crossed = True
                        elif intent.side == "sell" and eb is not None and eb >= intent.limit_price:
                            crossed = True
                    if crossed:
                        rem = intent.qty - filled_qty
                        prev_notional = (avg_px or 0.0) * filled_qty
                        filled_qty = intent.qty
                        maker_qty += rem
                        avg_px = (prev_notional + rem * intent.limit_price) / filled_qty
                        fill_exch_ts = ev.exch_ts_ns
                        status = "filled"
                        maker = True
                        break
                else:
                    if cancel_exch_ns is not None and status in ("open", "partially_filled"):
                        status = "canceled"

            fee_usd = round(
                taker_qty * request.fees.taker_per_contract_usd
                + maker_qty * request.fees.maker_per_contract_usd,
                6,
            )
            slip = compute_slippage_ticks(
                side=intent.side,
                fill_price=avg_px,
                bbo_bid=bbo_bid,
                bbo_ask=bbo_ask,
                tick_size=request.instrument.tick_size,
            )
            by_id[intent.order_id] = SimulatedFill(
                order_id=intent.order_id,
                tag=intent.tag,
                side=intent.side,
                order_type=intent.order_type,
                time_in_force=intent.time_in_force,
                status=status,
                requested_qty=intent.qty,
                filled_qty=filled_qty,
                avg_fill_price=round(avg_px, 6) if avg_px is not None else None,
                submit_ts_ns=intent.submit_ts_ns,
                exch_ts_ns=fill_exch_ts,
                bbo_at_submit_bid=bbo_bid,
                bbo_at_submit_ask=bbo_ask,
                slippage_ticks=slip,
                fee_usd=fee_usd,
                maker=maker,
            )

        # Preserve caller's original intent order in the report.
        fills = tuple(by_id[i.order_id] for i in request.intents)
        return summarize_fills(
            engine_id=self.engine_id,
            request=request,
            qualification=qualification,
            fills=fills,
        )


__all__ = [
    "FILL_REPORT_LABEL",
    "FeeSchedule",
    "FillModel",
    "FillOrderIntent",
    "FillSimulationReport",
    "FillSimulationRequest",
    "FillStatus",
    "LatencyConfig",
    "OrderSide",
    "OrderType",
    "QueueModelKind",
    "RETAIL_IBKR_CME_LATENCY",
    "STRESSED_CME_LATENCY",
    "SimulatedFill",
    "TimeInForce",
    "TopOfBookReferenceFillModel",
    "VALID_ORDER_SIDES",
    "VALID_ORDER_TYPES",
    "VALID_QUEUE_MODELS",
    "VALID_TIFS",
    "ZERO_LATENCY",
    "compute_slippage_ticks",
    "summarize_fills",
]
