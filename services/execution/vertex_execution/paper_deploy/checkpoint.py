"""Durable SQLite checkpoint and daily mark-to-market ledger store.

Persists forward paper runs in a single SQLite database (WAL mode, atomic
transactions, exact ``TEXT`` serialization for ``Decimal`` amounts). No JSON
files are written to disk.
"""
from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
from typing import Any

from .exit_rule import HeldSpread
from .request import PaperRequest
from .runner import PaperPosition, PathResult
from .snapshot import AccountSnapshotSeed, BaselinePosition
from .strategy import ComboOrder, OrderLeg
from .venue import LegFill, PaperFill

SCHEMA_VERSION = 1

_DDL = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS runner_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    run_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    venue_id TEXT NOT NULL,
    ledger_backend TEXT NOT NULL,
    scenario_name TEXT NOT NULL,
    snapshot_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_step_seq INTEGER NOT NULL,
    venue_sequence INTEGER NOT NULL,
    overlay_cash TEXT NOT NULL,
    overlay_realized_pnl TEXT NOT NULL,
    overlay_fees TEXT NOT NULL,
    high_water_nlv TEXT NOT NULL,
    prior_spots_payload TEXT NOT NULL,
    sleeve_state_payload TEXT NOT NULL,
    last_marks_payload TEXT NOT NULL,
    last_baseline_values_payload TEXT NOT NULL,
    state_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_seed (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    seed_nlv TEXT NOT NULL,
    seed_cash TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    snapshot_sha256 TEXT NOT NULL,
    account_masked TEXT NOT NULL,
    positions_payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS positions (
    position_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    structure TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'closed', 'expired')),
    expiry TEXT NOT NULL,
    long_strike TEXT NOT NULL,
    short_strike TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    entry_cost TEXT NOT NULL,
    entered_on TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    loser_checked_on TEXT,
    close_attempts INTEGER NOT NULL,
    max_loss_total TEXT NOT NULL,
    realized_pnl TEXT,
    open_order_payload TEXT NOT NULL,
    open_fill_payload TEXT NOT NULL,
    close_fill_payload TEXT,
    request_payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    as_of TEXT NOT NULL,
    operation TEXT NOT NULL,
    outcome TEXT NOT NULL,
    reached TEXT NOT NULL,
    refusal_stage TEXT,
    refusal_code TEXT,
    refusal_detail TEXT,
    symbol TEXT,
    position_id TEXT,
    realized_pnl TEXT,
    payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_mtm (
    trading_date TEXT PRIMARY KEY,
    as_of TEXT NOT NULL,
    baseline_nlv TEXT NOT NULL,
    baseline_pnl TEXT NOT NULL,
    overlay_cash TEXT NOT NULL,
    overlay_realized_pnl TEXT NOT NULL,
    overlay_unrealized_pnl TEXT NOT NULL,
    overlay_fees TEXT NOT NULL,
    overlay_total_pnl TEXT NOT NULL,
    combined_nlv TEXT NOT NULL,
    combined_pnl TEXT NOT NULL,
    high_water_nlv TEXT NOT NULL,
    drawdown_usd TEXT NOT NULL,
    drawdown_pct TEXT NOT NULL,
    open_positions_count INTEGER NOT NULL,
    state_hash TEXT NOT NULL
);
"""


class CheckpointError(RuntimeError):
    """Raised when checkpoint storage or resume verification fails."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"checkpoint error ({code}): {detail}")
        self.code = code
        self.detail = detail


def _canon(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def format_decimal(value: Decimal) -> str:
    normalized = value.normalize()
    if normalized == Decimal("-0"):
        return "0"
    return format(normalized, "f")


_dec_str = format_decimal

def serialize_order(order: ComboOrder) -> dict[str, object]:
    return {
        "request_id": order.request_id,
        "intent_id": order.intent_id,
        "kind": order.kind,
        "symbol": order.symbol,
        "strategy_id": order.strategy_id,
        "structure": order.structure,
        "action": order.action,
        "quantity": order.quantity,
        "net_limit": str(order.net_limit),
        "net_side": order.net_side,
        "legs": [
            {
                "action": leg.action,
                "right": leg.right,
                "strike": str(leg.strike),
                "expiry": leg.expiry.isoformat(),
                "multiplier": str(leg.multiplier),
            }
            for leg in order.legs
        ],
        "max_loss_total": str(order.max_loss_total),
        "max_loss_pct_of_account": str(order.max_loss_pct_of_account),
        "close_reason": order.close_reason,
    }


def deserialize_order(raw: Mapping[str, Any]) -> ComboOrder:
    legs = tuple(
        OrderLeg(
            action=leg["action"],
            right=leg["right"],
            strike=Decimal(str(leg["strike"])),
            expiry=date.fromisoformat(str(leg["expiry"])),
            multiplier=Decimal(str(leg["multiplier"])),
        )
        for leg in raw["legs"]
    )
    return ComboOrder(
        request_id=str(raw["request_id"]),
        intent_id=str(raw["intent_id"]),
        kind=raw["kind"],
        symbol=str(raw["symbol"]),
        strategy_id=str(raw["strategy_id"]),
        structure=str(raw["structure"]),
        action=raw["action"],
        quantity=int(raw["quantity"]),
        net_limit=Decimal(str(raw["net_limit"])),
        net_side=raw["net_side"],
        legs=legs,  # type: ignore[arg-type]
        max_loss_total=Decimal(str(raw["max_loss_total"])),
        max_loss_pct_of_account=Decimal(str(raw["max_loss_pct_of_account"])),
        close_reason=raw.get("close_reason"),
    )


def serialize_fill(fill: PaperFill) -> dict[str, object]:
    return {
        "order": serialize_order(fill.order),
        "request_id": fill.request_id,
        "intent_id": fill.intent_id,
        "kind": fill.kind,
        "quantity": fill.quantity,
        "net_side": fill.net_side,
        "net_price": str(fill.net_price),
        "legs": [
            {
                "action": leg.action,
                "right": leg.right,
                "strike": str(leg.strike),
                "quantity": leg.quantity,
                "price": str(leg.price),
                "fee": str(leg.fee),
            }
            for leg in fill.legs
        ],
        "gross_cash": str(fill.gross_cash),
        "fees": str(fill.fees),
        "net_cash": str(fill.net_cash),
        "filled_at_ns": fill.filled_at_ns,
        "submission_key": fill.submission_key,
        "simulator_state_hash": fill.simulator_state_hash,
        "venue": fill.venue,
    }


def deserialize_fill(raw: Mapping[str, Any]) -> PaperFill:
    order = deserialize_order(raw["order"])
    legs = tuple(
        LegFill(
            action=leg["action"],
            right=leg["right"],
            strike=Decimal(str(leg["strike"])),
            quantity=int(leg["quantity"]),
            price=Decimal(str(leg["price"])),
            fee=Decimal(str(leg["fee"])),
        )
        for leg in raw["legs"]
    )
    return PaperFill(
        order=order,
        request_id=str(raw["request_id"]),
        intent_id=str(raw["intent_id"]),
        kind=raw["kind"],
        quantity=int(raw["quantity"]),
        net_side=raw["net_side"],
        net_price=Decimal(str(raw["net_price"])),
        legs=legs,  # type: ignore[arg-type]
        gross_cash=Decimal(str(raw["gross_cash"])),
        fees=Decimal(str(raw["fees"])),
        net_cash=Decimal(str(raw["net_cash"])),
        filled_at_ns=int(raw["filled_at_ns"]),
        submission_key=str(raw["submission_key"]),
        simulator_state_hash=str(raw["simulator_state_hash"]),
        venue=str(raw["venue"]),
    )


@dataclass(frozen=True)
class DailyMtmRecord:
    """One trading-day mark-to-market snapshot of baseline, overlay, and combined portfolio."""

    trading_date: date
    as_of: datetime
    baseline_nlv: Decimal
    baseline_pnl: Decimal
    overlay_cash: Decimal
    overlay_realized_pnl: Decimal
    overlay_unrealized_pnl: Decimal
    overlay_fees: Decimal
    overlay_total_pnl: Decimal
    combined_nlv: Decimal
    combined_pnl: Decimal
    high_water_nlv: Decimal
    drawdown_usd: Decimal
    drawdown_pct: Decimal
    open_positions_count: int
    state_hash: str

    def to_dict(self) -> dict[str, object]:
        return {
            "tradingDate": self.trading_date.isoformat(),
            "asOf": self.as_of.isoformat(),
            "baselineNlv": _dec_str(self.baseline_nlv),
            "baselinePnl": _dec_str(self.baseline_pnl),
            "overlayCash": _dec_str(self.overlay_cash),
            "overlayRealizedPnl": _dec_str(self.overlay_realized_pnl),
            "overlayUnrealizedPnl": _dec_str(self.overlay_unrealized_pnl),
            "overlayFees": _dec_str(self.overlay_fees),
            "overlayTotalPnl": _dec_str(self.overlay_total_pnl),
            "combinedNlv": _dec_str(self.combined_nlv),
            "combinedPnl": _dec_str(self.combined_pnl),
            "highWaterNlv": _dec_str(self.high_water_nlv),
            "drawdownUsd": _dec_str(self.drawdown_usd),
            "drawdownPct": _dec_str(self.drawdown_pct),
            "openPositionsCount": self.open_positions_count,
            "stateHash": self.state_hash,
        }


@dataclass(frozen=True)
class LoadedLedgerState:
    """Complete deterministic state hydrated from a SQLite checkpoint."""

    run_id: str
    venue_id: str
    ledger_backend: str
    scenario_name: str
    snapshot_sha256: str
    last_step_seq: int
    venue_sequence: int
    overlay_cash: Decimal
    overlay_realized_pnl: Decimal
    overlay_fees: Decimal
    high_water_nlv: Decimal
    prior_spots: dict[str, Decimal]
    sleeve_state: dict[str, dict[str, Any]]
    last_marks: dict[str, Decimal]
    last_baseline_values: dict[str, Decimal]
    state_hash: str
    seed: AccountSnapshotSeed
    open_positions: tuple[PaperPosition, ...]
    opened_intent_ids: frozenset[str]
    all_fills: tuple[PaperFill, ...]
    daily_mtm: tuple[DailyMtmRecord, ...]


def compute_state_hash(
    *,
    snapshot_sha256: str,
    scenario_name: str,
    venue_sequence: int,
    overlay_cash: Decimal,
    overlay_realized_pnl: Decimal,
    overlay_fees: Decimal,
    high_water_nlv: Decimal,
    open_positions: tuple[PaperPosition, ...],
    opened_intent_ids: frozenset[str],
    latest_mtm: Mapping[str, object] | None = None,
) -> str:
    """Deterministic SHA-256 over canonical accounting state (wall-clock mtimes excluded)."""

    payload = {
        "snapshot_sha256": snapshot_sha256,
        "scenario_name": scenario_name,
        "venue_sequence": venue_sequence,
        "overlay_cash": _dec_str(overlay_cash),
        "overlay_realized_pnl": _dec_str(overlay_realized_pnl),
        "overlay_fees": _dec_str(overlay_fees),
        "high_water_nlv": _dec_str(high_water_nlv),
        "opened_intents": sorted(opened_intent_ids),
        "open_positions": [
            {
                "position_id": p.position_id,
                "symbol": p.held.symbol,
                "expiry": p.held.expiry.isoformat(),
                "long_strike": _dec_str(p.held.long_strike),
                "short_strike": _dec_str(p.held.short_strike),
                "quantity": p.held.quantity,
                "entry_cost": _dec_str(p.held.entry_cost),
                "loser_checked_on": None if p.loser_checked_on is None else p.loser_checked_on.isoformat(),
                "close_attempts": p.close_attempts,
                "max_loss_total": _dec_str(p.max_loss_total),
            }
            for p in sorted(open_positions, key=lambda item: item.position_id)
        ],
        "latest_mtm": None if latest_mtm is None else dict(latest_mtm),
    }
    return sha256(_canon(payload).encode("utf-8")).hexdigest()


class PaperLedgerStore:
    """SQLite-backed durable checkpoint and daily MTM store."""

    def __init__(self, db_path: str | Path) -> None:
        self._path = Path(db_path)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        try:
            self._conn = sqlite3.connect(str(self._path), isolation_level=None)
            self._conn.row_factory = sqlite3.Row
            self._conn.execute("PRAGMA journal_mode = WAL")
            self._conn.execute("PRAGMA synchronous = NORMAL")
            self._conn.executescript(_DDL)
        except sqlite3.Error as error:
            raise CheckpointError("checkpoint_corrupt", f"cannot open checkpoint {self._path}: {error}") from error
        self._in_tx = False

    @property
    def path(self) -> Path:
        return self._path

    def close(self) -> None:
        try:
            self._conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except sqlite3.Error:
            pass
        self._conn.close()

    def __enter__(self) -> PaperLedgerStore:
        return self

    def __exit__(self, exc_type: object, exc: object, tb: object) -> None:
        self.close()

    @contextmanager
    def transaction(self) -> Iterator[None]:
        if self._in_tx:
            yield
            return
        self._in_tx = True
        self._conn.execute("BEGIN IMMEDIATE")
        try:
            yield
        except Exception:
            self._conn.execute("ROLLBACK")
            raise
        else:
            self._conn.execute("COMMIT")
        finally:
            self._in_tx = False

    def has_meta(self) -> bool:
        row = self._conn.execute("SELECT 1 FROM runner_meta WHERE id = 1").fetchone()
        return row is not None

    def save_seed(self, seed: AccountSnapshotSeed) -> None:
        self._conn.execute(
            """
            INSERT OR REPLACE INTO account_seed
            (id, seed_nlv, seed_cash, captured_at, snapshot_sha256, account_masked, positions_payload)
            VALUES (1, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(seed.nlv),
                str(seed.cash),
                seed.captured_at.isoformat(),
                seed.snapshot_sha256,
                seed.account_masked,
                _canon([p.to_dict() for p in seed.positions]),
            ),
        )

    def save_meta(
        self,
        *,
        run_id: str,
        venue_id: str,
        ledger_backend: str,
        scenario_name: str,
        snapshot_sha256: str,
        last_step_seq: int,
        venue_sequence: int,
        overlay_cash: Decimal,
        overlay_realized_pnl: Decimal,
        overlay_fees: Decimal,
        high_water_nlv: Decimal,
        prior_spots: Mapping[str, Decimal],
        sleeve_state: Mapping[str, Mapping[str, Any]],
        last_marks: Mapping[str, Decimal],
        last_baseline_values: Mapping[str, Decimal],
        state_hash: str,
    ) -> None:
        now_iso = datetime.now(tz=UTC).isoformat()
        existing = self._conn.execute("SELECT created_at FROM runner_meta WHERE id = 1").fetchone()
        created_at = str(existing["created_at"]) if existing is not None else now_iso
        self._conn.execute(
            """
            INSERT OR REPLACE INTO runner_meta (
                id, run_id, schema_version, venue_id, ledger_backend, scenario_name, snapshot_sha256,
                created_at, updated_at, last_step_seq, venue_sequence, overlay_cash, overlay_realized_pnl,
                overlay_fees, high_water_nlv, prior_spots_payload, sleeve_state_payload, last_marks_payload,
                last_baseline_values_payload, state_hash
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                run_id,
                SCHEMA_VERSION,
                venue_id,
                ledger_backend,
                scenario_name,
                snapshot_sha256,
                created_at,
                now_iso,
                last_step_seq,
                venue_sequence,
                str(overlay_cash),
                str(overlay_realized_pnl),
                str(overlay_fees),
                str(high_water_nlv),
                _canon({k: str(v) for k, v in prior_spots.items()}),
                _canon({k: dict(v) for k, v in sleeve_state.items()}),
                _canon({k: str(v) for k, v in last_marks.items()}),
                _canon({k: str(v) for k, v in last_baseline_values.items()}),
                state_hash,
            ),
        )

    def upsert_position(
        self,
        position: PaperPosition,
        *,
        status: str = "open",
        close_fill: PaperFill | None = None,
        realized_pnl: Decimal | None = None,
    ) -> None:
        held = position.held
        self._conn.execute(
            """
            INSERT OR REPLACE INTO positions (
                position_id, request_id, symbol, strategy_id, structure, status, expiry,
                long_strike, short_strike, quantity, entry_cost, entered_on, opened_at,
                loser_checked_on, close_attempts, max_loss_total, realized_pnl,
                open_order_payload, open_fill_payload, close_fill_payload, request_payload
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                position.position_id,
                position.request.request_id,
                held.symbol,
                position.strategy_id,
                position.structure,
                status,
                held.expiry.isoformat(),
                str(held.long_strike),
                str(held.short_strike),
                held.quantity,
                str(held.entry_cost),
                held.entered_on.isoformat(),
                position.opened_at.isoformat(),
                None if position.loser_checked_on is None else position.loser_checked_on.isoformat(),
                position.close_attempts,
                str(position.max_loss_total),
                None if realized_pnl is None else str(realized_pnl),
                _canon(serialize_order(position.open_fill.order)),
                _canon(serialize_fill(position.open_fill)),
                None if close_fill is None else _canon(serialize_fill(close_fill)),
                _canon(position.request.to_record()),
            ),
        )

    def append_event(self, as_of: datetime, result: PathResult, *, symbol: str | None = None) -> None:
        pos_id = None if result.position is None else result.position.position_id
        sym = symbol or (None if result.position is None else result.position.held.symbol)
        self._conn.execute(
            """
            INSERT INTO events (
                as_of, operation, outcome, reached, refusal_stage, refusal_code, refusal_detail,
                symbol, position_id, realized_pnl, payload
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                as_of.isoformat(),
                result.operation,
                result.outcome,
                result.reached,
                result.refusal_stage,
                result.refusal_code,
                result.refusal_detail,
                sym,
                pos_id,
                None if result.realized_pnl is None else str(result.realized_pnl),
                _canon(result.to_json()),
            ),
        )

    def upsert_daily_mtm(self, record: DailyMtmRecord) -> None:
        self._conn.execute(
            """
            INSERT OR REPLACE INTO daily_mtm (
                trading_date, as_of, baseline_nlv, baseline_pnl, overlay_cash,
                overlay_realized_pnl, overlay_unrealized_pnl, overlay_fees, overlay_total_pnl,
                combined_nlv, combined_pnl, high_water_nlv, drawdown_usd, drawdown_pct,
                open_positions_count, state_hash
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record.trading_date.isoformat(),
                record.as_of.isoformat(),
                str(record.baseline_nlv),
                str(record.baseline_pnl),
                str(record.overlay_cash),
                str(record.overlay_realized_pnl),
                str(record.overlay_unrealized_pnl),
                str(record.overlay_fees),
                str(record.overlay_total_pnl),
                str(record.combined_nlv),
                str(record.combined_pnl),
                str(record.high_water_nlv),
                str(record.drawdown_usd),
                str(record.drawdown_pct),
                record.open_positions_count,
                record.state_hash,
            ),
        )

    def list_daily_mtm(self) -> tuple[DailyMtmRecord, ...]:
        rows = self._conn.execute("SELECT * FROM daily_mtm ORDER BY trading_date ASC").fetchall()
        return tuple(
            DailyMtmRecord(
                trading_date=date.fromisoformat(str(r["trading_date"])),
                as_of=datetime.fromisoformat(str(r["as_of"])),
                baseline_nlv=Decimal(str(r["baseline_nlv"])),
                baseline_pnl=Decimal(str(r["baseline_pnl"])),
                overlay_cash=Decimal(str(r["overlay_cash"])),
                overlay_realized_pnl=Decimal(str(r["overlay_realized_pnl"])),
                overlay_unrealized_pnl=Decimal(str(r["overlay_unrealized_pnl"])),
                overlay_fees=Decimal(str(r["overlay_fees"])),
                overlay_total_pnl=Decimal(str(r["overlay_total_pnl"])),
                combined_nlv=Decimal(str(r["combined_nlv"])),
                combined_pnl=Decimal(str(r["combined_pnl"])),
                high_water_nlv=Decimal(str(r["high_water_nlv"])),
                drawdown_usd=Decimal(str(r["drawdown_usd"])),
                drawdown_pct=Decimal(str(r["drawdown_pct"])),
                open_positions_count=int(r["open_positions_count"]),
                state_hash=str(r["state_hash"]),
            )
            for r in rows
        )

    def list_events(self) -> list[dict[str, Any]]:
        rows = self._conn.execute("SELECT * FROM events ORDER BY seq ASC").fetchall()
        return [dict(r) for r in rows]

    def load_state(self) -> LoadedLedgerState:
        try:
            meta = self._conn.execute("SELECT * FROM runner_meta WHERE id = 1").fetchone()
            seed_row = self._conn.execute("SELECT * FROM account_seed WHERE id = 1").fetchone()
        except sqlite3.Error as error:
            raise CheckpointError("checkpoint_corrupt", f"cannot read checkpoint {self._path}: {error}") from error
        if meta is None or seed_row is None:
            raise CheckpointError("checkpoint_empty", f"no checkpoint metadata in {self._path}")
        if int(meta["schema_version"]) != SCHEMA_VERSION:
            raise CheckpointError(
                "schema_version_mismatch",
                f"checkpoint schema {meta['schema_version']} != supported {SCHEMA_VERSION}",
            )

        seed_positions = tuple(
            BaselinePosition.from_dict(item) for item in json.loads(str(seed_row["positions_payload"]))
        )
        seed = AccountSnapshotSeed(
            nlv=Decimal(str(seed_row["seed_nlv"])),
            cash=Decimal(str(seed_row["seed_cash"])),
            captured_at=datetime.fromisoformat(str(seed_row["captured_at"])),
            positions=seed_positions,
            account_masked=str(seed_row["account_masked"]),
            snapshot_sha256=str(seed_row["snapshot_sha256"]),
        )

        pos_rows = self._conn.execute("SELECT * FROM positions ORDER BY opened_at ASC, position_id ASC").fetchall()
        open_positions: list[PaperPosition] = []
        opened_ids: set[str] = set()
        fills: list[PaperFill] = []
        for r in pos_rows:
            pos_id = str(r["position_id"])
            opened_ids.add(pos_id)
            open_fill = deserialize_fill(json.loads(str(r["open_fill_payload"])))
            fills.append(open_fill)
            if r["close_fill_payload"] is not None:
                fills.append(deserialize_fill(json.loads(str(r["close_fill_payload"]))))
            if str(r["status"]) == "open":
                request = PaperRequest.from_record(json.loads(str(r["request_payload"])))
                held = HeldSpread(
                    position_id=pos_id,
                    symbol=str(r["symbol"]),
                    right=open_fill.order.long_leg.right,
                    expiry=date.fromisoformat(str(r["expiry"])),
                    long_strike=Decimal(str(r["long_strike"])),
                    short_strike=Decimal(str(r["short_strike"])),
                    quantity=int(r["quantity"]),
                    entry_cost=Decimal(str(r["entry_cost"])),
                    entered_on=date.fromisoformat(str(r["entered_on"])),
                )
                open_positions.append(
                    PaperPosition(
                        position_id=pos_id,
                        request=request,
                        held=held,
                        strategy_id=str(r["strategy_id"]),
                        structure=str(r["structure"]),
                        multiplier=open_fill.order.long_leg.multiplier,
                        opened_at=datetime.fromisoformat(str(r["opened_at"])),
                        open_fill=open_fill,
                        loser_checked_on=None
                        if r["loser_checked_on"] is None
                        else date.fromisoformat(str(r["loser_checked_on"])),
                        close_attempts=int(r["close_attempts"]),
                        max_loss_total=Decimal(str(r["max_loss_total"])),
                    )
                )

        fills.sort(key=lambda item: (item.filled_at_ns, item.submission_key))
        prior_spots = {k: Decimal(str(v)) for k, v in json.loads(str(meta["prior_spots_payload"])).items()}
        sleeve_state = json.loads(str(meta["sleeve_state_payload"]))
        last_marks = {k: Decimal(str(v)) for k, v in json.loads(str(meta["last_marks_payload"])).items()}
        last_baseline_values = {
            k: Decimal(str(v)) for k, v in json.loads(str(meta["last_baseline_values_payload"])).items()
        }

        return LoadedLedgerState(
            run_id=str(meta["run_id"]),
            venue_id=str(meta["venue_id"]),
            ledger_backend=str(meta["ledger_backend"]),
            scenario_name=str(meta["scenario_name"]),
            snapshot_sha256=str(meta["snapshot_sha256"]),
            last_step_seq=int(meta["last_step_seq"]),
            venue_sequence=int(meta["venue_sequence"]),
            overlay_cash=Decimal(str(meta["overlay_cash"])),
            overlay_realized_pnl=Decimal(str(meta["overlay_realized_pnl"])),
            overlay_fees=Decimal(str(meta["overlay_fees"])),
            high_water_nlv=Decimal(str(meta["high_water_nlv"])),
            prior_spots=prior_spots,
            sleeve_state=sleeve_state,
            last_marks=last_marks,
            last_baseline_values=last_baseline_values,
            state_hash=str(meta["state_hash"]),
            seed=seed,
            open_positions=tuple(open_positions),
            opened_intent_ids=frozenset(opened_ids),
            all_fills=tuple(fills),
            daily_mtm=self.list_daily_mtm(),
        )
