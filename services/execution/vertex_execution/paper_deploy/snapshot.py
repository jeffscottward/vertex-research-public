"""Read-only real-account snapshot seeder and baseline portfolio mark-to-market.

Accepts exports matching ``IbkrAccountSnapshot.to_dict()`` or canonical flat
snapshot mappings. Never writes back to any broker or account file, rejects
unmasked IBKR account identifiers, and fails closed on partial or unavailable
baseline position marks.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
from pathlib import Path
import re
from typing import Any

MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
_UNMASKED_ACCOUNT_RE = re.compile(r"^(?:[UDFIQ]|D[UFI])[0-9]{4,12}$", re.IGNORECASE)
_ZERO = Decimal("0")
_HUNDRED = Decimal("100")


class SnapshotError(ValueError):
    """Raised when a read-only account snapshot fails validation."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"account snapshot refused ({code}): {detail}")
        self.code = code
        self.detail = detail


def _decimal(value: object, field: str, *, positive: bool = False, required: bool = True) -> Decimal | None:
    if value is None:
        if required:
            raise SnapshotError("snapshot_field_missing", f"{field} is required")
        return None
    if isinstance(value, bool):
        raise SnapshotError("snapshot_field_invalid", f"{field} must be a number, not bool")
    try:
        parsed = value if isinstance(value, Decimal) else Decimal(str(value).strip())
    except (InvalidOperation, AttributeError) as error:
        raise SnapshotError("snapshot_field_invalid", f"{field} is not a valid Decimal") from error
    if not parsed.is_finite():
        raise SnapshotError("snapshot_field_invalid", f"{field} must be finite")
    if positive and parsed <= _ZERO:
        raise SnapshotError("snapshot_field_invalid", f"{field} must be positive")
    return parsed


def _plain_strike(strike: Decimal) -> str:
    return format(strike.normalize(), "f")


def _check_masked_account(value: object, field: str) -> str:
    if value is None:
        return "masked"
    if not isinstance(value, str):
        raise SnapshotError("snapshot_field_invalid", f"{field} must be text")
    cleaned = value.strip()
    if _UNMASKED_ACCOUNT_RE.fullmatch(cleaned):
        raise SnapshotError(
            "unmasked_account_id",
            f"{field} looks like a raw IBKR account id; mask account ids before seeding",
        )
    return cleaned or "masked"


def option_mark_key(symbol: str, expiry: date, right: str, strike: Decimal) -> str:
    """Canonical mark lookup key for one option contract: ``SYMBOL:YYYYMMDD:C|P:STRIKE``."""

    normalized_right = "C" if right.upper().startswith("C") else "P"
    return f"{symbol.upper()}:{expiry:%Y%m%d}:{normalized_right}:{_plain_strike(strike)}"


def _parse_expiry(raw: object) -> date | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    head = text.split()[0]
    digits = head.replace("-", "")
    if len(digits) == 8 and digits.isdigit():
        try:
            return date(int(digits[0:4]), int(digits[4:6]), int(digits[6:8]))
        except ValueError:
            return None
    try:
        return date.fromisoformat(head[:10])
    except ValueError:
        return None


def _parse_right(raw: object) -> str | None:
    if raw is None:
        return None
    text = str(raw).strip().upper()
    if text in ("C", "CALL"):
        return "call"
    if text in ("P", "PUT"):
        return "put"
    return None


@dataclass(frozen=True)
class BaselinePosition:
    """One read-only holding from the real-account snapshot."""

    symbol: str
    sec_type: str
    currency: str
    quantity: Decimal
    average_cost: Decimal
    seed_market_value: Decimal
    seed_market_price: Decimal | None = None
    expiry: date | None = None
    right: str | None = None
    strike: Decimal | None = None
    multiplier: Decimal = _HUNDRED

    def __post_init__(self) -> None:
        if not self.symbol.strip():
            raise SnapshotError("snapshot_field_invalid", "position symbol must be non-empty")
        if self.currency.upper() != "USD":
            raise SnapshotError("unsupported_currency", f"position {self.symbol} currency {self.currency!r} is not USD")
        if not self.quantity.is_finite() or not self.seed_market_value.is_finite():
            raise SnapshotError("snapshot_field_invalid", f"position {self.symbol} has non-finite values")
        if self.multiplier <= _ZERO or not self.multiplier.is_finite():
            raise SnapshotError("snapshot_field_invalid", f"position {self.symbol} multiplier must be positive")

    @property
    def mark_key(self) -> str:
        if self.sec_type == "OPT" and self.expiry is not None and self.right is not None and self.strike is not None:
            return option_mark_key(self.symbol, self.expiry, self.right, self.strike)
        return self.symbol.upper()

    def to_dict(self) -> dict[str, object]:
        return {
            "symbol": self.symbol,
            "sec_type": self.sec_type,
            "currency": self.currency,
            "quantity": str(self.quantity),
            "average_cost": str(self.average_cost),
            "seed_market_value": str(self.seed_market_value),
            "seed_market_price": None if self.seed_market_price is None else str(self.seed_market_price),
            "expiry": None if self.expiry is None else self.expiry.isoformat(),
            "right": self.right,
            "strike": None if self.strike is None else str(self.strike),
            "multiplier": str(self.multiplier),
        }

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any]) -> BaselinePosition:
        if not isinstance(raw, Mapping):
            raise SnapshotError("snapshot_field_invalid", "position entry must be an object")
        for acct_field in ("account", "account_masked"):
            if acct_field in raw and raw[acct_field] is not None:
                _check_masked_account(raw[acct_field], f"positions[].{acct_field}")
        symbol = str(raw.get("symbol", "")).strip().upper()
        sec_type = str(raw.get("sec_type") or raw.get("secType") or "STK").strip().upper()
        currency = str(raw.get("currency") or "USD").strip().upper()
        quantity = _decimal(raw.get("quantity"), f"positions[{symbol}].quantity")
        average_cost = _decimal(raw.get("average_cost", raw.get("averageCost", "0")), f"positions[{symbol}].average_cost")
        assert quantity is not None and average_cost is not None

        contract = raw.get("contract") if isinstance(raw.get("contract"), Mapping) else {}
        expiry = _parse_expiry(
            raw.get("expiry")
            or contract.get("lastTradeDateOrContractMonth")
            or contract.get("expiry")
        )
        right = _parse_right(raw.get("right") or contract.get("right"))
        raw_strike = raw.get("strike") if raw.get("strike") is not None else contract.get("strike")
        if sec_type == "OPT":
            strike = _decimal(raw_strike, f"positions[{symbol}].strike", positive=True, required=False)
        else:
            strike = None
        raw_mult = raw.get("multiplier") if raw.get("multiplier") is not None else contract.get("multiplier")
        if raw_mult in (None, ""):
            multiplier = _HUNDRED if sec_type == "OPT" else Decimal("1")
        else:
            parsed_mult = _decimal(raw_mult, f"positions[{symbol}].multiplier", positive=True)
            assert parsed_mult is not None
            multiplier = parsed_mult

        market_price = _decimal(
            raw.get("seed_market_price", raw.get("market_price", raw.get("marketPrice"))),
            f"positions[{symbol}].market_price",
            required=False,
        )
        raw_mv = raw.get("seed_market_value", raw.get("market_value", raw.get("marketValue")))
        market_value = _decimal(raw_mv, f"positions[{symbol}].market_value", required=False)
        if market_value is None:
            if market_price is None:
                raise SnapshotError(
                    "position_market_value_missing",
                    f"position {symbol} ({sec_type}) is missing both market_value and market_price",
                )
            unit_mult = multiplier if sec_type == "OPT" else Decimal("1")
            market_value = quantity * market_price * unit_mult

        return cls(
            symbol=symbol,
            sec_type=sec_type,
            currency=currency,
            quantity=quantity,
            average_cost=average_cost,
            seed_market_value=market_value,
            seed_market_price=market_price,
            expiry=expiry,
            right=right,
            strike=strike,
            multiplier=multiplier,
        )


@dataclass(frozen=True)
class BaselineValuation:
    """Mark-to-market result for the read-only real-account baseline book."""

    baseline_nlv: Decimal
    baseline_pnl: Decimal
    total_position_value: Decimal
    stale_keys: tuple[str, ...]
    position_values: dict[str, Decimal]


@dataclass(frozen=True)
class AccountSnapshotSeed:
    """Validated read-only real-account seed for the forward paper runner."""

    nlv: Decimal
    cash: Decimal
    captured_at: datetime
    positions: tuple[BaselinePosition, ...]
    account_masked: str
    snapshot_sha256: str
    market_values_status: str = "complete"

    def to_dict(self) -> dict[str, object]:
        return {
            "account_masked": self.account_masked,
            "nlv": str(self.nlv),
            "cash": str(self.cash),
            "captured_at": self.captured_at.isoformat(),
            "market_values_status": self.market_values_status,
            "snapshot_sha256": self.snapshot_sha256,
            "positions": [pos.to_dict() for pos in self.positions],
        }

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> AccountSnapshotSeed:
        if not isinstance(raw, Mapping):
            raise SnapshotError("snapshot_invalid", "snapshot must be a JSON/mapping object")
        for acct_field in ("account", "account_masked"):
            if acct_field in raw and raw[acct_field] is not None:
                _check_masked_account(raw[acct_field], acct_field)
        account_masked = _check_masked_account(raw.get("account_masked", raw.get("account")), "account_masked")

        raw_positions = raw.get("positions", [])
        if not isinstance(raw_positions, list):
            raise SnapshotError("snapshot_field_invalid", "positions must be a list")

        status = str(raw.get("market_values_status", "complete")).strip().lower()
        if raw_positions and status != "complete":
            raise SnapshotError(
                "market_values_not_complete",
                f"market_values_status is {status!r} with {len(raw_positions)} positions; "
                "an unready position feed is unknown, not zero",
            )

        summary = raw.get("summary")
        if isinstance(summary, Mapping):
            nlv_block = summary.get("NetLiquidation")
            nlv_raw = nlv_block.get("USD") if isinstance(nlv_block, Mapping) else nlv_block
            cash_block = summary.get("TotalCashValue") or summary.get("CashBalance")
            cash_raw = cash_block.get("USD") if isinstance(cash_block, Mapping) else cash_block
        else:
            nlv_raw = raw.get("nlv", raw.get("net_liquidation"))
            cash_raw = raw.get("cash", raw.get("total_cash_value"))

        nlv = _decimal(nlv_raw, "nlv", positive=True)
        cash = _decimal(cash_raw if cash_raw is not None else nlv, "cash")
        assert nlv is not None and cash is not None

        if "captured_at_epoch" in raw and raw["captured_at_epoch"] is not None:
            epoch_val = _decimal(raw["captured_at_epoch"], "captured_at_epoch", positive=True)
            assert epoch_val is not None
            captured_at = datetime.fromtimestamp(float(epoch_val), tz=UTC)
        elif "captured_at" in raw or "as_of" in raw or "asOf" in raw:
            ts_text = str(raw.get("captured_at") or raw.get("as_of") or raw.get("asOf")).strip()
            try:
                captured_at = datetime.fromisoformat(ts_text.replace("Z", "+00:00"))
            except ValueError as error:
                raise SnapshotError("snapshot_field_invalid", f"invalid captured_at timestamp {ts_text!r}") from error
            if captured_at.utcoffset() is None:
                captured_at = captured_at.replace(tzinfo=UTC)
        else:
            raise SnapshotError("snapshot_field_missing", "captured_at, as_of, or captured_at_epoch is required")

        positions = tuple(BaselinePosition.from_dict(item) for item in raw_positions)
        canonical = json.dumps(
            {
                "account_masked": account_masked,
                "nlv": str(nlv),
                "cash": str(cash),
                "captured_at": captured_at.isoformat(),
                "positions": [pos.to_dict() for pos in positions],
            },
            sort_keys=True,
            separators=(",", ":"),
        )
        digest = sha256(canonical.encode("utf-8")).hexdigest()
        return cls(
            nlv=nlv,
            cash=cash,
            captured_at=captured_at,
            positions=positions,
            account_masked=account_masked,
            snapshot_sha256=digest,
            market_values_status=status,
        )

    def value_baseline(
        self,
        marks: Mapping[str, Decimal],
        *,
        prior_values: Mapping[str, Decimal] | None = None,
    ) -> BaselineValuation:
        """Mark read-only baseline positions and compute baseline P&L and NLV."""

        baseline_pnl = _ZERO
        total_value = _ZERO
        stale_keys: list[str] = []
        values: dict[str, Decimal] = {}
        prior = prior_values or {}

        for index, pos in enumerate(self.positions):
            key = pos.mark_key
            row_id = f"{key}#{index}"
            mark_price = marks.get(key)
            if mark_price is None and pos.sec_type == "STK":
                mark_price = marks.get(pos.symbol.upper())

            if mark_price is not None and pos.sec_type in ("STK", "OPT"):
                unit_mult = pos.multiplier if pos.sec_type == "OPT" else Decimal("1")
                current_value = pos.quantity * mark_price * unit_mult
            else:
                current_value = prior.get(row_id, pos.seed_market_value)
                stale_keys.append(key)

            values[row_id] = current_value
            total_value += current_value
            baseline_pnl += current_value - pos.seed_market_value

        return BaselineValuation(
            baseline_nlv=self.nlv + baseline_pnl,
            baseline_pnl=baseline_pnl,
            total_position_value=total_value,
            stale_keys=tuple(stale_keys),
            position_values=values,
        )

    def baseline_option_risk(
        self,
        symbol: str,
        as_of_date: date,
        *,
        leaps_min_dte: int = 365,
    ) -> tuple[Decimal, Decimal]:
        """Return ``(short_dte_risk, all_expiries_risk)`` for baseline ``OPT`` positions in ``symbol``.

        Raises ``SnapshotError('baseline_option_risk_unknown', ...)`` if an option
        position has missing expiry/strike/right metadata or an unpaired short leg.
        """

        target = symbol.upper()
        opt_positions = [p for p in self.positions if p.sec_type == "OPT" and p.symbol.upper() == target]
        if not opt_positions:
            return _ZERO, _ZERO

        groups: dict[tuple[date, str, Decimal], list[BaselinePosition]] = {}
        for pos in opt_positions:
            if pos.expiry is None or pos.right is None or pos.strike is None:
                raise SnapshotError(
                    "baseline_option_risk_unknown",
                    f"baseline option in {target} lacks expiry, right, or strike metadata",
                )
            groups.setdefault((pos.expiry, pos.right, pos.multiplier), []).append(pos)

        short_dte_total = _ZERO
        all_total = _ZERO
        for (expiry, _right, _multiplier), legs in groups.items():
            longs = [p for p in legs if p.quantity > _ZERO]
            shorts = [p for p in legs if p.quantity < _ZERO]
            group_risk = _ZERO
            long_qty_available = {id(p): p.quantity for p in longs}

            for short_pos in shorts:
                needed = -short_pos.quantity
                paired = False
                for long_pos in longs:
                    avail = long_qty_available[id(long_pos)]
                    if avail >= needed and long_pos.strike is not None and short_pos.strike is not None:
                        width = abs(short_pos.strike - long_pos.strike)
                        group_risk += width * short_pos.multiplier * needed
                        long_qty_available[id(long_pos)] = avail - needed
                        paired = True
                        break
                if not paired:
                    raise SnapshotError(
                        "baseline_option_risk_unknown",
                        f"unpaired short baseline option in {target} expiring {expiry.isoformat()}",
                    )

            for long_pos in longs:
                remaining = long_qty_available[id(long_pos)]
                if remaining > _ZERO:
                    fraction = remaining / long_pos.quantity
                    group_risk += abs(long_pos.seed_market_value) * fraction

            dte = (expiry - as_of_date).days
            all_total += group_risk
            if dte < leaps_min_dte:
                short_dte_total += group_risk

        return short_dte_total, all_total


def load_snapshot_from_file(path: str | Path) -> AccountSnapshotSeed:
    """Read a UTF-8 account snapshot file from ``path`` (max 8 MiB)."""

    file_path = Path(path)
    if not file_path.is_file():
        raise SnapshotError("snapshot_file_missing", f"snapshot file does not exist: {file_path}")
    size = file_path.stat().st_size
    if size > MAX_SNAPSHOT_BYTES:
        raise SnapshotError("snapshot_too_large", f"snapshot file is {size} bytes; limit is {MAX_SNAPSHOT_BYTES}")
    try:
        raw = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SnapshotError("snapshot_parse_error", f"cannot parse snapshot file: {error}") from error
    return AccountSnapshotSeed.from_mapping(raw)
