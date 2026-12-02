"""Canonical L2/tick book-event contract and data-gap gate for intraday fill studies.

Research only. Vertex does not currently store historical CME L2/tick order-book data
for ES/NQ (only 1m/5m OHLCV bars and minute-aggregated order-flow summaries). This
module defines the immutable L2 event schema, causal validation, local file loaders
(for captures kept outside the repository), and fail-closed data-gap qualification so
queue/latency fill simulations never fabricate order books from OHLCV bars.

Nothing here contacts a provider, opens a broker session, or authorizes an order.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from .ports import require_id

L2_FEED_FORMAT = "vertex.l2-book-events.v1"
BookEventKind = Literal["depth_snapshot", "depth_update", "depth_clear", "trade"]
BookSide = Literal["buy", "sell", "none"]
QualificationStatus = Literal["qualified", "data_gap"]

VALID_EVENT_KINDS: frozenset[str] = frozenset({"depth_snapshot", "depth_update", "depth_clear", "trade"})
VALID_SIDES: frozenset[str] = frozenset({"buy", "sell", "none"})
L2_CSV_COLUMNS: tuple[str, ...] = ("kind", "side", "exch_ts_ns", "local_ts_ns", "price", "qty")
OHLCV_HINTS: frozenset[str] = frozenset({"open", "high", "low", "close"})
FLOW_MINUTE_HINTS: frozenset[str] = frozenset({"minute_ms", "delta", "covered_seconds"})
MAX_FEED_EVENTS = 5_000_000
_TICK_EPS = 1e-9


class L2DataGapError(ValueError):
    """Raised when a fill simulation is requested without qualified L2/tick order-book data."""

    def __init__(self, message: str, *, reasons: tuple[str, ...] = ()) -> None:
        super().__init__(message)
        self.reasons = tuple(reasons)


def _require_pos_finite(name: str, value: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise ValueError(f"{name} must be a positive finite number")
    return float(value)


def _require_nonneg_finite(name: str, value: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError(f"{name} must be a non-negative finite number")
    return float(value)


def _require_int(name: str, value: int, *, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ValueError(f"{name} must be an integer >= {minimum}")
    return value


def is_tick_aligned(price: float, tick_size: float) -> bool:
    """Return True when ``price`` lies on the discrete grid of ``tick_size``."""
    ticks = price / tick_size
    return abs(ticks - round(ticks)) <= _TICK_EPS * max(1.0, abs(ticks))


@dataclass(frozen=True)
class InstrumentSpec:
    """Contract geometry for a linear futures or single-asset fill simulation."""

    symbol: str
    tick_size: float
    lot_size: float
    contract_multiplier: float
    currency: str = "USD"

    def __post_init__(self) -> None:
        require_id(self.symbol)
        require_id(self.currency)
        object.__setattr__(self, "tick_size", _require_pos_finite("tick_size", self.tick_size))
        object.__setattr__(self, "lot_size", _require_pos_finite("lot_size", self.lot_size))
        object.__setattr__(
            self, "contract_multiplier", _require_pos_finite("contract_multiplier", self.contract_multiplier)
        )


# Standard CME equity index futures contract geometry (research reference presets).
CME_FUTURES_SPECS: dict[str, InstrumentSpec] = {
    "ES": InstrumentSpec(symbol="ES", tick_size=0.25, lot_size=1.0, contract_multiplier=50.0),
    "MES": InstrumentSpec(symbol="MES", tick_size=0.25, lot_size=1.0, contract_multiplier=5.0),
    "NQ": InstrumentSpec(symbol="NQ", tick_size=0.25, lot_size=1.0, contract_multiplier=20.0),
    "MNQ": InstrumentSpec(symbol="MNQ", tick_size=0.25, lot_size=1.0, contract_multiplier=2.0),
}


@dataclass(frozen=True)
class BookEvent:
    """One causal L2 order-book or trade print event in UTC nanoseconds."""

    kind: BookEventKind
    side: BookSide
    exch_ts_ns: int
    local_ts_ns: int
    price: float
    qty: float
    order_id: int = 0

    def __post_init__(self) -> None:
        if self.kind not in VALID_EVENT_KINDS:
            raise ValueError(f"unsupported book event kind: {self.kind!r}")
        if self.side not in VALID_SIDES:
            raise ValueError(f"unsupported book event side: {self.side!r}")
        exch = _require_int("exch_ts_ns", self.exch_ts_ns, minimum=1)
        local = _require_int("local_ts_ns", self.local_ts_ns, minimum=1)
        if local < exch:
            raise ValueError("local_ts_ns must be >= exch_ts_ns (causal feed timestamp)")
        oid = _require_int("order_id", self.order_id, minimum=0)
        object.__setattr__(self, "order_id", oid)
        if self.kind == "depth_clear":
            object.__setattr__(self, "price", _require_nonneg_finite("price", self.price))
            object.__setattr__(self, "qty", _require_nonneg_finite("qty", self.qty))
        else:
            if self.side == "none":
                raise ValueError(f"{self.kind} requires side 'buy' or 'sell'")
            object.__setattr__(self, "price", _require_pos_finite("price", self.price))
            if self.kind == "trade":
                object.__setattr__(self, "qty", _require_pos_finite("qty", self.qty))
            else:
                object.__setattr__(self, "qty", _require_nonneg_finite("qty", self.qty))

    def to_dict(self) -> dict[str, object]:
        out: dict[str, object] = {
            "kind": self.kind,
            "side": self.side,
            "exch_ts_ns": self.exch_ts_ns,
            "local_ts_ns": self.local_ts_ns,
            "price": self.price,
            "qty": self.qty,
        }
        if self.order_id:
            out["order_id"] = self.order_id
        return out

    @classmethod
    def from_dict(cls, row: dict[str, object]) -> BookEvent:
        if not isinstance(row, dict):
            raise ValueError("book event row must be a dict")
        kind = row.get("kind")
        side = row.get("side")
        if not isinstance(kind, str) or not isinstance(side, str):
            raise ValueError("kind and side must be strings")
        exch_raw = row.get("exch_ts_ns")
        local_raw = row.get("local_ts_ns")
        if isinstance(exch_raw, bool) or not isinstance(exch_raw, int):
            raise ValueError("exch_ts_ns must be an integer")
        if isinstance(local_raw, bool) or not isinstance(local_raw, int):
            raise ValueError("local_ts_ns must be an integer")
        px_raw = row.get("price")
        qty_raw = row.get("qty")
        if isinstance(px_raw, bool) or not isinstance(px_raw, (int, float)):
            raise ValueError("price must be a number")
        if isinstance(qty_raw, bool) or not isinstance(qty_raw, (int, float)):
            raise ValueError("qty must be a number")
        oid_raw = row.get("order_id", 0)
        if oid_raw is None:
            oid_raw = 0
        if isinstance(oid_raw, bool) or not isinstance(oid_raw, int):
            raise ValueError("order_id must be an integer")
        return cls(
            kind=kind,  # type: ignore[arg-type]
            side=side,  # type: ignore[arg-type]
            exch_ts_ns=exch_raw,
            local_ts_ns=local_raw,
            price=float(px_raw),
            qty=float(qty_raw),
            order_id=oid_raw,
        )


@dataclass(frozen=True)
class L2Feed:
    """Immutable, causally ordered L2 depth and trade feed for one instrument."""

    source_id: str
    symbol: str
    events: tuple[BookEvent, ...]
    is_synthetic: bool = False

    def __post_init__(self) -> None:
        require_id(self.source_id)
        require_id(self.symbol)
        if not isinstance(self.is_synthetic, bool):
            raise ValueError("is_synthetic must be a boolean")
        ev = tuple(self.events)
        if not ev:
            raise ValueError("L2Feed requires at least one BookEvent")
        if len(ev) > MAX_FEED_EVENTS:
            raise ValueError(f"L2Feed exceeds MAX_FEED_EVENTS ({MAX_FEED_EVENTS})")
        prev_exch = 0
        prev_local = 0
        for item in ev:
            if not isinstance(item, BookEvent):
                raise ValueError("L2Feed events must be BookEvent instances")
            if item.exch_ts_ns < prev_exch:
                raise ValueError("L2Feed exch_ts_ns must be monotonically non-decreasing")
            if item.local_ts_ns < prev_local:
                raise ValueError("L2Feed local_ts_ns must be monotonically non-decreasing")
            prev_exch = item.exch_ts_ns
            prev_local = item.local_ts_ns
        object.__setattr__(self, "events", ev)

    @property
    def start_ts_ns(self) -> int:
        return self.events[0].local_ts_ns

    @property
    def end_ts_ns(self) -> int:
        return self.events[-1].local_ts_ns

    def to_canonical_bytes(self) -> bytes:
        """Serialize as deterministic canonical JSON matching ``vertex.l2-book-events.v1``."""
        payload = {
            "format": L2_FEED_FORMAT,
            "source_id": self.source_id,
            "symbol": self.symbol,
            "is_synthetic": self.is_synthetic,
            "events": [e.to_dict() for e in self.events],
        }
        return json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")

    def content_digest(self) -> str:
        """Lowercase SHA-256 hex digest of ``to_canonical_bytes()``."""
        return hashlib.sha256(self.to_canonical_bytes()).hexdigest()

    @classmethod
    def from_canonical_bytes(cls, raw: bytes) -> L2Feed:
        if not isinstance(raw, bytes):
            raise ValueError("raw feed payload must be bytes")
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict) or data.get("format") != L2_FEED_FORMAT:
            raise L2DataGapError(
                f"unsupported feed format; expected {L2_FEED_FORMAT}",
                reasons=("l2_format_unsupported",),
            )
        raw_events = data.get("events")
        if not isinstance(raw_events, list) or not raw_events:
            raise L2DataGapError("L2 feed payload contains no events", reasons=("l2_feed_empty",))
        source_id = data.get("source_id")
        symbol = data.get("symbol")
        is_synthetic = data.get("is_synthetic", False)
        if not isinstance(source_id, str) or not isinstance(symbol, str):
            raise ValueError("source_id and symbol must be strings")
        if not isinstance(is_synthetic, bool):
            raise ValueError("is_synthetic must be a boolean")
        events = tuple(BookEvent.from_dict(item) for item in raw_events)
        return cls(
            source_id=source_id,
            symbol=symbol,
            events=events,
            is_synthetic=is_synthetic,
        )


@dataclass(frozen=True)
class L2FeedQualification:
    """Result of checking whether an L2/tick feed satisfies queue/latency fill simulation prerequisites."""

    status: QualificationStatus
    symbol: str
    reasons: tuple[str, ...]
    event_count: int = 0
    depth_event_count: int = 0
    trade_event_count: int = 0
    start_ts_ns: int | None = None
    end_ts_ns: int | None = None
    feed_digest: str | None = None
    source_id: str | None = None
    is_synthetic: bool = False

    @property
    def qualified(self) -> bool:
        return self.status == "qualified"

    def to_dict(self) -> dict[str, object]:
        return {
            "status": self.status,
            "symbol": self.symbol,
            "reasons": list(self.reasons),
            "event_count": self.event_count,
            "depth_event_count": self.depth_event_count,
            "trade_event_count": self.trade_event_count,
            "start_ts_ns": self.start_ts_ns,
            "end_ts_ns": self.end_ts_ns,
            "feed_digest": self.feed_digest,
            "source_id": self.source_id,
            "is_synthetic": self.is_synthetic,
        }


def qualify_l2_feed(
    feed: L2Feed | None,
    *,
    instrument: InstrumentSpec,
    intent_ts_ns: Sequence[int] = (),
    require_trades: bool = True,
) -> L2FeedQualification:
    """Fail-closed readiness check for L2/tick order-book data before queue/latency fill simulation."""
    if feed is None:
        return L2FeedQualification(
            status="data_gap",
            symbol=instrument.symbol,
            reasons=("l2_feed_missing",),
        )

    reasons: list[str] = []
    if feed.symbol != instrument.symbol:
        reasons.append("l2_symbol_mismatch")

    has_bid_depth = False
    has_ask_depth = False
    depth_count = 0
    trade_count = 0
    first_depth_local_ns: int | None = None
    misaligned = False

    for ev in feed.events:
        if ev.kind in ("depth_snapshot", "depth_update"):
            depth_count += 1
            if first_depth_local_ns is None:
                first_depth_local_ns = ev.local_ts_ns
            if ev.side == "buy" and ev.qty > 0:
                has_bid_depth = True
            elif ev.side == "sell" and ev.qty > 0:
                has_ask_depth = True
            if not is_tick_aligned(ev.price, instrument.tick_size):
                misaligned = True
        elif ev.kind == "trade":
            trade_count += 1
            if not is_tick_aligned(ev.price, instrument.tick_size):
                misaligned = True

    if not (has_bid_depth and has_ask_depth):
        reasons.append("l2_depth_missing")
    if require_trades and trade_count == 0:
        reasons.append("l2_trades_missing")
    if misaligned:
        reasons.append("l2_tick_misaligned")

    if intent_ts_ns:
        earliest_intent = min(intent_ts_ns)
        latest_intent = max(intent_ts_ns)
        if first_depth_local_ns is None or earliest_intent < first_depth_local_ns or latest_intent > feed.end_ts_ns:
            reasons.append("l2_window_incomplete")

    status: QualificationStatus = "data_gap" if reasons else "qualified"
    return L2FeedQualification(
        status=status,
        symbol=instrument.symbol,
        reasons=tuple(reasons),
        event_count=len(feed.events),
        depth_event_count=depth_count,
        trade_event_count=trade_count,
        start_ts_ns=feed.start_ts_ns,
        end_ts_ns=feed.end_ts_ns,
        feed_digest=feed.content_digest(),
        source_id=feed.source_id,
        is_synthetic=feed.is_synthetic,
    )


def load_l2_csv(
    path: Path | str,
    *,
    symbol: str,
    source_id: str = "local-l2-csv",
    is_synthetic: bool = False,
) -> L2Feed:
    """Load a local normalized L2/tick CSV file (stored outside the repo).

    Rejects OHLCV bar CSVs and minute-aggregated FlowMinute CSVs with ``L2DataGapError``
    so bar data can never be silently mistaken for order-book depth.
    """
    file_path = Path(path)
    with file_path.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        fieldnames = set(reader.fieldnames or ())
        if not fieldnames:
            raise L2DataGapError(f"{file_path.name}: empty CSV", reasons=("l2_feed_empty",))
        if OHLCV_HINTS.issubset(fieldnames):
            raise L2DataGapError(
                f"{file_path.name}: OHLCV bar file is not an L2/tick feed",
                reasons=("l2_ohlcv_bars_rejected",),
            )
        if FLOW_MINUTE_HINTS.issubset(fieldnames):
            raise L2DataGapError(
                f"{file_path.name}: minute order-flow summary is not an L2/tick feed",
                reasons=("l2_flow_minute_rejected",),
            )
        missing = [col for col in L2_CSV_COLUMNS if col not in fieldnames]
        if missing:
            raise L2DataGapError(
                f"{file_path.name}: missing required L2 columns: {', '.join(missing)}",
                reasons=("l2_columns_missing",),
            )
        events: list[BookEvent] = []
        for row_no, row in enumerate(reader, start=2):
            if any(row.get(col) is None for col in L2_CSV_COLUMNS):
                raise L2DataGapError(
                    f"{file_path.name}:{row_no}: truncated CSV row missing required L2 values",
                    reasons=("l2_row_invalid",),
                )
            events.append(
                BookEvent(
                    kind=str(row["kind"]).strip(),  # type: ignore[arg-type]
                    side=str(row["side"]).strip(),  # type: ignore[arg-type]
                    exch_ts_ns=int(row["exch_ts_ns"]),
                    local_ts_ns=int(row["local_ts_ns"]),
                    price=float(row["price"]),
                    qty=float(row["qty"]),
                    order_id=int(row["order_id"]) if row.get("order_id") else 0,
                )
            )
    if not events:
        raise L2DataGapError(f"{file_path.name}: no L2 events in CSV", reasons=("l2_feed_empty",))
    return L2Feed(source_id=source_id, symbol=symbol, events=tuple(events), is_synthetic=is_synthetic)


def load_l2_jsonl(
    path: Path | str,
    *,
    symbol: str,
    source_id: str = "local-l2-jsonl",
    is_synthetic: bool = False,
) -> L2Feed:
    """Load a local normalized L2/tick JSONL file (one BookEvent object per line)."""
    file_path = Path(path)
    events: list[BookEvent] = []
    with file_path.open(encoding="utf-8") as handle:
        for line_no, raw_line in enumerate(handle, start=1):
            stripped = raw_line.strip()
            if not stripped:
                continue
            row = json.loads(stripped)
            if not isinstance(row, dict):
                raise L2DataGapError(
                    f"{file_path.name}:{line_no}: expected JSON object",
                    reasons=("l2_row_invalid",),
                )
            if OHLCV_HINTS.issubset(row.keys()):
                raise L2DataGapError(
                    f"{file_path.name}:{line_no}: OHLCV bar record is not an L2/tick event",
                    reasons=("l2_ohlcv_bars_rejected",),
                )
            if FLOW_MINUTE_HINTS.issubset(row.keys()):
                raise L2DataGapError(
                    f"{file_path.name}:{line_no}: minute order-flow summary is not an L2/tick event",
                    reasons=("l2_flow_minute_rejected",),
                )
            missing = [col for col in L2_CSV_COLUMNS if col not in row]
            if missing:
                raise L2DataGapError(
                    f"{file_path.name}:{line_no}: missing required L2 fields: {', '.join(missing)}",
                    reasons=("l2_columns_missing",),
                )
            events.append(BookEvent.from_dict(row))
    if not events:
        raise L2DataGapError(f"{file_path.name}: no L2 events in JSONL", reasons=("l2_feed_empty",))
    return L2Feed(source_id=source_id, symbol=symbol, events=tuple(events), is_synthetic=is_synthetic)


def describe_l2_data_gap(symbol: str, *, date_range: tuple[str, str] | None = None) -> dict[str, object]:
    """Structured explanation of the current Vertex L2/tick data gap for study reports."""
    window = {"start_day": date_range[0], "end_day": date_range[1]} if date_range else None
    return {
        "status": "data_gap",
        "symbol": symbol,
        "format": L2_FEED_FORMAT,
        "required_columns": list(L2_CSV_COLUMNS),
        "window": window,
        "reason": (
            "Vertex stores 1m/5m OHLCV bars and minute-aggregated FlowMinute summaries, not "
            "tick-level L2 order-book depth and trades. Supply a local normalized L2 capture "
            "(for example Databento GLBX.MDP3 MBP-10 or an IBKR L2/tick recorder dump kept "
            "outside the repository) to run queue/latency fill simulation."
        ),
        "execution_authorized": False,
    }


__all__ = [
    "BookEvent",
    "BookEventKind",
    "BookSide",
    "CME_FUTURES_SPECS",
    "InstrumentSpec",
    "L2_CSV_COLUMNS",
    "L2_FEED_FORMAT",
    "L2DataGapError",
    "L2Feed",
    "L2FeedQualification",
    "QualificationStatus",
    "describe_l2_data_gap",
    "is_tick_aligned",
    "load_l2_csv",
    "load_l2_jsonl",
    "qualify_l2_feed",
]
