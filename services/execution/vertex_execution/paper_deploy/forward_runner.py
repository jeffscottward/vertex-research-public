"""Nautilus-only forward paper runner, standing risk policy, and read-only quote loader.

Wires ``SimulatedPaperVenue`` + ``PaperPath`` + ``AccountSnapshotSeed`` +
``PaperLedgerStore`` + optional ``NautilusSandboxLedger`` with fail-closed
zero-broker guards enforced at construction and every runtime step.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_DOWN, ROUND_UP, Decimal, InvalidOperation
from fractions import Fraction
import json
import math
from pathlib import Path
import tomllib
from typing import Any, Literal

from .broker_guard import (
    assert_broker_free_object,
    assert_broker_free_venue,
    assert_no_broker_modules_loaded,
)
from .calendar import NEW_YORK, NYSE, NyseCalendar
from .checkpoint import (
    CheckpointError,
    DailyMtmRecord,
    PaperLedgerStore,
    compute_state_hash,
    format_decimal,
)
from .exit_rule import DEFAULT_MAX_MARK_AGE, SpreadMark
from .nautilus_ledger import NautilusReconciliation, NautilusSandboxLedger
from .policy import PolicyDecision, PolicyPort, allow_all
from .request import MAX_LOSS_PCT_CEILING, STRUCTURES
from .runner import PaperPath, PaperPosition, PathResult
from .scenario import ForwardRiskConfig, ForwardScenario, SleeveSpec
from .snapshot import AccountSnapshotSeed, BaselineValuation, SnapshotError, option_mark_key
from .strategy import ComboOrder, PaperSpreadStrategy, SpreadIntent, strikes_fit
from .venue import (
    VENUE_ID,
    LegQuote,
    PaperVenueModel,
    SimulatedPaperVenue,
    SpreadQuote,
    epoch_ns,
    estimate_leg_fee,
    venue_sequence,
)

MAX_QUOTES_BYTES = 32 * 1024 * 1024
_ZERO = Decimal("0")
_HUNDRED = Decimal("100")
_SHARE_SEC_TYPES = frozenset({"STK", "STOCK", "EQUITY", "ETF", "SHARES"})
_SHARE_STRUCTURES = frozenset({"shares", "stock", "equity", "longStock", "shortStock", "longShares", "shortShares"})

LedgerBackend = Literal["simulated-paper", "nautilus-sandbox"]


class QuoteLoadError(ValueError):
    """Raised when a read-only quote snapshot payload fails validation."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"quote snapshot invalid ({code}): {detail}")
        self.code = code
        self.detail = detail


def _dec(value: object, field: str, *, positive: bool = False, nonnegative: bool = False) -> Decimal:
    if isinstance(value, bool) or value is None:
        raise QuoteLoadError("quote_field_invalid", f"{field} must be a number")
    try:
        parsed = value if isinstance(value, Decimal) else Decimal(str(value).strip())
    except (InvalidOperation, AttributeError) as error:
        raise QuoteLoadError("quote_field_invalid", f"{field} is not a valid Decimal") from error
    if not parsed.is_finite():
        raise QuoteLoadError("quote_field_invalid", f"{field} must be finite")
    if positive and parsed <= _ZERO:
        raise QuoteLoadError("quote_field_invalid", f"{field} must be positive")
    if nonnegative and parsed < _ZERO:
        raise QuoteLoadError("quote_field_invalid", f"{field} must be zero or more")
    return parsed


def _parse_dt(raw: object, field: str) -> datetime:
    if isinstance(raw, datetime):
        if raw.utcoffset() is None:
            raise QuoteLoadError("quote_field_invalid", f"{field} must carry a time zone")
        return raw
    if not isinstance(raw, str) or not raw.strip():
        raise QuoteLoadError("quote_field_invalid", f"{field} must be an ISO-8601 timestamp with time zone")
    try:
        parsed = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError as error:
        raise QuoteLoadError("quote_field_invalid", f"{field} is invalid: {raw!r}") from error
    if parsed.utcoffset() is None:
        raise QuoteLoadError("quote_field_invalid", f"{field} must carry a time zone")
    return parsed


@dataclass(frozen=True)
class OptionChainQuote:
    """One read-only option top-of-book quote."""

    symbol: str
    expiry: date
    right: Literal["call", "put"]
    strike: Decimal
    bid: Decimal
    ask: Decimal
    bid_size: int
    ask_size: int
    observed_at: datetime
    delta: Decimal | None = None
    implied_vol: Decimal | None = None

    def __post_init__(self) -> None:
        if not self.symbol.strip():
            raise QuoteLoadError("quote_field_invalid", "option quote symbol required")
        if self.right not in ("call", "put"):
            raise QuoteLoadError("quote_field_invalid", f"option right must be call or put, got {self.right!r}")
        if self.strike <= _ZERO or self.bid < _ZERO or self.ask <= _ZERO or self.bid >= self.ask:
            raise QuoteLoadError("quote_field_invalid", "invalid option strike/bid/ask")
        if type(self.bid_size) is not int or type(self.ask_size) is not int or self.bid_size < 0 or self.ask_size < 0:
            raise QuoteLoadError("quote_field_invalid", "bid_size and ask_size must be non-negative ints")
        if self.observed_at.utcoffset() is None:
            raise QuoteLoadError("quote_field_invalid", "observed_at must carry a time zone")

    @property
    def mid(self) -> Decimal:
        return (self.bid + self.ask) / Decimal("2")

    @property
    def mark_key(self) -> str:
        return option_mark_key(self.symbol, self.expiry, self.right, self.strike)

    def to_leg_quote(self) -> LegQuote:
        return LegQuote(self.bid, self.ask, self.bid_size, self.ask_size)

    @classmethod
    def from_mapping(cls, symbol: str, raw: Mapping[str, Any], *, default_as_of: datetime) -> OptionChainQuote:
        if not isinstance(raw, Mapping):
            raise QuoteLoadError("quote_field_invalid", "option chain entry must be an object")
        right_text = str(raw.get("right", "")).strip().lower()
        if right_text in ("c", "call"):
            right: Literal["call", "put"] = "call"
        elif right_text in ("p", "put"):
            right = "put"
        else:
            raise QuoteLoadError("quote_field_invalid", f"invalid option right {raw.get('right')!r}")
        expiry_raw = raw.get("expiry")
        if isinstance(expiry_raw, date) and not isinstance(expiry_raw, datetime):
            expiry = expiry_raw
        else:
            try:
                expiry = date.fromisoformat(str(expiry_raw).strip()[:10])
            except ValueError as error:
                raise QuoteLoadError("quote_field_invalid", f"invalid option expiry {expiry_raw!r}") from error
        obs = default_as_of if raw.get("observed_at") is None else _parse_dt(raw.get("observed_at"), "observed_at")
        delta = None if raw.get("delta") is None else _dec(raw.get("delta"), "delta")
        iv = None if raw.get("implied_vol") is None else _dec(raw.get("implied_vol"), "implied_vol", positive=True)
        return cls(
            symbol=symbol.upper(),
            expiry=expiry,
            right=right,
            strike=_dec(raw.get("strike"), "strike", positive=True),
            bid=_dec(raw.get("bid"), "bid", nonnegative=True),
            ask=_dec(raw.get("ask"), "ask", positive=True),
            bid_size=int(raw.get("bid_size", 0)),
            ask_size=int(raw.get("ask_size", 0)),
            observed_at=obs,
            delta=delta,
            implied_vol=iv,
        )


@dataclass(frozen=True)
class MarketSnapshot:
    """One timestamped read-only market snapshot (spots, option chains, optional baseline marks)."""

    as_of: datetime
    spots: Mapping[str, Decimal]
    option_chains: Mapping[str, tuple[OptionChainQuote, ...]]
    baseline_marks: Mapping[str, Decimal] = ()  # type: ignore[assignment]
    roll_due_positions: frozenset[str] = frozenset()

    def __post_init__(self) -> None:
        if not isinstance(self.as_of, datetime) or self.as_of.utcoffset() is None:
            raise QuoteLoadError("quote_field_invalid", "MarketSnapshot.as_of must carry a time zone")
        if not isinstance(self.baseline_marks, Mapping):
            object.__setattr__(self, "baseline_marks", {})

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> MarketSnapshot:
        if not isinstance(raw, Mapping):
            raise QuoteLoadError("quote_field_invalid", "market snapshot step must be an object")
        as_of = _parse_dt(raw.get("as_of"), "as_of")
        raw_spots = raw.get("spots", {})
        if not isinstance(raw_spots, Mapping):
            raise QuoteLoadError("quote_field_invalid", "spots must be a mapping")
        spots = {str(k).strip().upper(): _dec(v, f"spots.{k}", positive=True) for k, v in raw_spots.items()}

        raw_chains = raw.get("option_chains", {})
        if not isinstance(raw_chains, Mapping):
            raise QuoteLoadError("quote_field_invalid", "option_chains must be a mapping")
        chains: dict[str, tuple[OptionChainQuote, ...]] = {}
        for sym, entries in raw_chains.items():
            if not isinstance(entries, list):
                raise QuoteLoadError("quote_field_invalid", f"option_chains.{sym} must be a list")
            upper_sym = str(sym).strip().upper()
            chains[upper_sym] = tuple(
                OptionChainQuote.from_mapping(upper_sym, item, default_as_of=as_of) for item in entries
            )

        raw_marks = raw.get("baseline_marks", {})
        if not isinstance(raw_marks, Mapping):
            raise QuoteLoadError("quote_field_invalid", "baseline_marks must be a mapping")
        baseline_marks = {str(k).strip().upper(): _dec(v, f"baseline_marks.{k}", nonnegative=True) for k, v in raw_marks.items()}

        raw_rolls = raw.get("roll_due_positions", [])
        if not isinstance(raw_rolls, list):
            raise QuoteLoadError("quote_field_invalid", "roll_due_positions must be a list")
        roll_due = frozenset(str(item).strip() for item in raw_rolls if str(item).strip())

        return cls(
            as_of=as_of,
            spots=spots,
            option_chains=chains,
            baseline_marks=baseline_marks,
            roll_due_positions=roll_due,
        )


def load_market_snapshots(path: str | Path) -> tuple[MarketSnapshot, ...]:
    """Load a chronological sequence of read-only ``MarketSnapshot`` steps from JSON or TOML."""

    file_path = Path(path)
    if not file_path.is_file():
        raise QuoteLoadError("quotes_file_missing", f"quotes file does not exist: {file_path}")
    size = file_path.stat().st_size
    if size > MAX_QUOTES_BYTES:
        raise QuoteLoadError("quotes_too_large", f"quotes file is {size} bytes; limit is {MAX_QUOTES_BYTES}")
    try:
        text = file_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise QuoteLoadError("quotes_read_error", f"cannot read quotes file: {error}") from error

    if file_path.suffix.lower() == ".toml":
        try:
            parsed = tomllib.loads(text)
        except tomllib.TOMLDecodeError as error:
            raise QuoteLoadError("quotes_parse_error", f"cannot parse TOML quotes: {error}") from error
    else:
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError as error:
            raise QuoteLoadError("quotes_parse_error", f"cannot parse quotes payload: {error}") from error

    if isinstance(parsed, list):
        items = parsed
    elif isinstance(parsed, Mapping) and isinstance(parsed.get("steps"), list):
        items = parsed["steps"]
    else:
        raise QuoteLoadError("quotes_schema_invalid", "quotes file must be a list or an object with a 'steps' list")
    return tuple(MarketSnapshot.from_mapping(item) for item in items)


@dataclass(frozen=True)
class RawOrderCandidate:
    """Untrusted pre-strategy candidate validated against options-only and defined-risk rules."""

    symbol: str
    sec_type: str
    structure: str
    legs: tuple[Mapping[str, Any], ...] = ()
    quantity: int = 1


def validate_defined_risk_option_candidate(candidate: RawOrderCandidate) -> PolicyDecision:
    """Enforce standing rule: options only, defined risk always (zero shares, zero naked shorts)."""

    if not isinstance(candidate, RawOrderCandidate):
        raise TypeError("candidate must be a RawOrderCandidate")
    if type(candidate.quantity) is not int or candidate.quantity <= 0:
        return PolicyDecision(
            False,
            "quantity_invalid",
            f"candidate quantity must be a positive whole number, got {candidate.quantity!r}",
        )
    sec_type = candidate.sec_type.strip().upper()
    structure = candidate.structure.strip()

    if sec_type in _SHARE_SEC_TYPES or structure in _SHARE_STRUCTURES:
        return PolicyDecision(
            False,
            "shares_forbidden",
            f"options only: share/stock order rejected for {candidate.symbol} (sec_type={sec_type!r}, structure={structure!r})",
        )
    if sec_type not in ("OPT", "BAG"):
        return PolicyDecision(
            False,
            "options_only",
            f"options only: unsupported sec_type {sec_type!r} for {candidate.symbol}",
        )

    if candidate.legs:
        long_qty = 0
        short_qty = 0
        seen_expiries: set[str] = set()
        expected_right = STRUCTURES[structure][0] if structure in STRUCTURES else None
        for leg in candidate.legs:
            if not isinstance(leg, Mapping):
                return PolicyDecision(False, "structure_not_defined_risk", "each leg must be a mapping")
            leg_sec_type = str(leg.get("sec_type", "OPT")).strip().upper()
            if leg_sec_type in _SHARE_SEC_TYPES:
                return PolicyDecision(
                    False,
                    "shares_forbidden",
                    f"options only: share leg ({leg_sec_type}) rejected inside combo for {candidate.symbol}",
                )
            if leg_sec_type != "OPT":
                return PolicyDecision(
                    False,
                    "options_only",
                    f"options only: unsupported leg sec_type {leg_sec_type!r} for {candidate.symbol}",
                )
            raw_qty = leg.get("quantity", candidate.quantity)
            if type(raw_qty) is not int or raw_qty <= 0:
                return PolicyDecision(
                    False,
                    "quantity_invalid",
                    f"leg quantity must be a positive whole number, got {raw_qty!r}",
                )
            action = str(leg.get("action", "")).strip().upper()
            if action == "BUY":
                long_qty += raw_qty
            elif action == "SELL":
                short_qty += raw_qty
            else:
                return PolicyDecision(False, "structure_not_defined_risk", f"unknown leg action {action!r}")
            if "right" in leg and leg["right"] is not None:
                leg_right = str(leg["right"]).strip().lower()
                norm_right = "call" if leg_right in ("c", "call") else ("put" if leg_right in ("p", "put") else "")
                if not norm_right or (expected_right is not None and norm_right != expected_right):
                    return PolicyDecision(
                        False,
                        "structure_not_defined_risk",
                        f"leg right {leg['right']!r} does not match {structure!r}",
                    )
            if "expiry" in leg and leg["expiry"] is not None:
                seen_expiries.add(str(leg["expiry"]).strip())
        if short_qty > 0 and (long_qty == 0 or short_qty > long_qty):
            return PolicyDecision(
                False,
                "naked_short_forbidden",
                f"defined risk always: short quantity {short_qty} exceeds protective long quantity {long_qty}",
            )
        if len(candidate.legs) != 2 or long_qty <= 0 or short_qty <= 0:
            return PolicyDecision(
                False,
                "structure_not_defined_risk",
                "defined-risk vertical spread requires exactly one long leg and one short leg",
            )
        if len(seen_expiries) > 1:
            return PolicyDecision(
                False,
                "structure_not_defined_risk",
                "both legs of a vertical spread must share the same expiry",
            )

    if structure not in STRUCTURES:
        if "short" in structure.lower() or "naked" in structure.lower():
            return PolicyDecision(
                False,
                "naked_short_forbidden",
                f"defined risk always: naked/uncovered short structure {structure!r} is forbidden",
            )
        return PolicyDecision(
            False,
            "structure_not_defined_risk",
            f"structure {structure!r} is not an allowed defined-risk vertical option spread",
        )

    return PolicyDecision(True, "defined_risk_option_valid", f"defined-risk option structure {structure} allowed")


@dataclass(frozen=True)
class RiskContext:
    """Immutable per-step portfolio context bound into ``ForwardRiskPolicy``."""

    current_nlv: Decimal
    as_of_date: date
    open_positions: tuple[PaperPosition, ...]
    baseline_seed: AccountSnapshotSeed


class ForwardRiskPolicy:
    """``PolicyPort`` enforcing standing 2% max-loss, 2%/6% per-name, and 10% total open-risk caps."""

    __slots__ = ("_context", "_inner", "_risk")

    def __init__(
        self,
        risk: ForwardRiskConfig,
        *,
        inner: PolicyPort | None = None,
        context: RiskContext | None = None,
    ) -> None:
        if not isinstance(risk, ForwardRiskConfig):
            raise TypeError("risk must be a ForwardRiskConfig")
        if inner is not None:
            if not callable(inner):
                raise TypeError("inner policy must be callable")
            assert_broker_free_object(inner, role="inner_policy")
        self._risk = risk
        self._inner = allow_all() if inner is None else inner
        self._context = context

    def set_context(self, context: RiskContext) -> None:
        if not isinstance(context, RiskContext):
            raise TypeError("context must be a RiskContext")
        self._context = context

    def __call__(self, order: ComboOrder) -> PolicyDecision:
        if not isinstance(order, ComboOrder):
            raise TypeError("order must be a ComboOrder")
        # Close orders always reduce risk and bypass entry caps
        if order.kind == "close":
            return self._inner(order)

        ctx = self._context
        if ctx is None:
            return PolicyDecision(False, "risk_context_missing", "ForwardRiskPolicy requires a step RiskContext")
        if ctx.current_nlv <= _ZERO or not ctx.current_nlv.is_finite():
            return PolicyDecision(False, "account_value_invalid", f"current NLV {ctx.current_nlv} is not positive")

        nlv = Fraction(ctx.current_nlv)
        order_risk = Fraction(order.max_loss_total)

        # 1. Hard 2% max-loss gate per spread
        max_loss_pct = min(self._risk.max_loss_pct_per_spread, MAX_LOSS_PCT_CEILING)
        if order_risk > Fraction(max_loss_pct) * nlv / 100:
            return PolicyDecision(
                False,
                "max_loss_exceeded",
                f"order max loss {order.max_loss_total} exceeds {max_loss_pct}% of NLV {ctx.current_nlv}",
            )

        # 2. Existing baseline option risk in this symbol (fail closed if unknown/unpaired short)
        try:
            base_short, base_all = ctx.baseline_seed.baseline_option_risk(
                order.symbol,
                ctx.as_of_date,
                leaps_min_dte=self._risk.leaps_min_dte,
            )
        except SnapshotError as error:
            return PolicyDecision(False, error.code, error.detail)

        # 3. Existing simulated open spread risk (measured by positive max_loss_total, never signed entry_cost)
        sim_short_symbol = _ZERO
        sim_all_symbol = _ZERO
        sim_total_portfolio = _ZERO
        for pos in ctx.open_positions:
            pos_risk = pos.max_loss_total
            sim_total_portfolio += pos_risk
            if pos.held.symbol.upper() == order.symbol.upper():
                sim_all_symbol += pos_risk
                pos_dte = (pos.held.expiry - ctx.as_of_date).days
                if pos_dte < self._risk.leaps_min_dte:
                    sim_short_symbol += pos_risk

        order_dte = (order.long_leg.expiry - ctx.as_of_date).days
        short_symbol_after = Fraction(base_short + sim_short_symbol) + order_risk
        all_symbol_after = Fraction(base_all + sim_all_symbol) + order_risk

        # 4. Per-name caps (short-DTE orders must pass BOTH <= 2% short-DTE AND <= 6% all-expiries)
        if order_dte < self._risk.leaps_min_dte:
            if short_symbol_after > Fraction(self._risk.short_dte_premium_cap_pct) * nlv / 100:
                return PolicyDecision(
                    False,
                    "premium_cap_exceeded",
                    f"{order.symbol} short-DTE (<{self._risk.leaps_min_dte}d) risk "
                    f"{base_short + sim_short_symbol + order.max_loss_total} exceeds "
                    f"{self._risk.short_dte_premium_cap_pct}% of NLV {ctx.current_nlv}",
                )
        if all_symbol_after > Fraction(self._risk.leaps_premium_cap_pct) * nlv / 100:
            return PolicyDecision(
                False,
                "leaps_premium_cap_exceeded",
                f"{order.symbol} total option risk {base_all + sim_all_symbol + order.max_loss_total} "
                f"exceeds {self._risk.leaps_premium_cap_pct}% of NLV {ctx.current_nlv}",
            )

        # 5. Portfolio-wide total open option risk cap across all symbols
        base_opt_symbols = {p.symbol.upper() for p in ctx.baseline_seed.positions if p.sec_type == "OPT"}
        base_portfolio_total = _ZERO
        for sym in sorted(base_opt_symbols):
            try:
                _, sym_all = ctx.baseline_seed.baseline_option_risk(
                    sym, ctx.as_of_date, leaps_min_dte=self._risk.leaps_min_dte
                )
            except SnapshotError as error:
                return PolicyDecision(False, error.code, error.detail)
            base_portfolio_total += sym_all
        portfolio_after = Fraction(base_portfolio_total + sim_total_portfolio) + order_risk
        if portfolio_after > Fraction(self._risk.total_open_risk_cap_pct) * nlv / 100:
            return PolicyDecision(
                False,
                "portfolio_risk_cap_exceeded",
                f"total open option risk {base_portfolio_total + sim_total_portfolio + order.max_loss_total} "
                f"exceeds {self._risk.total_open_risk_cap_pct}% of NLV {ctx.current_nlv}",
            )

        return self._inner(order)


def _round_to_tick(value: Decimal, tick: Decimal, *, rounding: str) -> Decimal:
    units = (value / tick).to_integral_value(rounding=rounding)
    return units * tick


def _sessions_between(start: date, end: date, calendar: NyseCalendar) -> int:
    if end <= start:
        return 0
    count = 0
    cursor = calendar.next_session(start)
    while cursor <= end:
        count += 1
        cursor = calendar.next_session(cursor)
    return count


def select_spread_from_chain(
    sleeve: SleeveSpec,
    spot: Decimal,
    chain: tuple[OptionChainQuote, ...],
    ny_date: date,
    venue_model: PaperVenueModel,
) -> tuple[SpreadIntent, SpreadQuote] | None:
    """Deterministically select a vertical spread matching ``sleeve`` from read-only chain quotes."""

    right, kind = STRUCTURES[sleeve.structure]
    eligible = [
        q
        for q in chain
        if q.symbol.upper() == sleeve.symbol.upper()
        and q.right == right
        and sleeve.dte_min <= (q.expiry - ny_date).days <= sleeve.dte_max
        and q.ask > q.bid >= _ZERO
        and q.ask_size > 0
        and q.bid_size > 0
    ]
    if not eligible:
        return None

    by_expiry: dict[date, list[OptionChainQuote]] = {}
    for q in eligible:
        by_expiry.setdefault(q.expiry, []).append(q)

    # Sort expiries: closest to dte_target, tie -> earlier expiry
    sorted_expiries = sorted(
        by_expiry.keys(),
        key=lambda exp: (abs((exp - ny_date).days - sleeve.dte_target), exp),
    )

    for expiry in sorted_expiries:
        quotes = by_expiry[expiry]
        if len(quotes) < 2:
            continue
        dte = (expiry - ny_date).days

        # Anchor selection: closest abs(delta) to anchor_delta, else closest strike to spot
        def _anchor_key(q: OptionChainQuote) -> tuple[int, Decimal, Decimal]:
            if q.delta is not None:
                dist = abs(abs(q.delta) - sleeve.anchor_delta)
                tie = -q.strike if right == "put" else q.strike
                return (0, dist, tie)
            dist = abs(q.strike - spot)
            tie = -q.strike if right == "put" else q.strike
            return (1, dist, tie)

        anchor = min(quotes, key=_anchor_key)

        if sleeve.width_unit == "price":
            target_width = sleeve.width_value
        else:
            if anchor.implied_vol is None:
                continue
            sigma_move = spot * anchor.implied_vol * Decimal(str(math.sqrt(dte / 365.0)))
            target_width = sigma_move * sleeve.width_value

        wing_candidates: list[tuple[Decimal, Decimal, Decimal, OptionChainQuote]] = []
        for candidate in quotes:
            if candidate.strike == anchor.strike:
                continue
            long_strike = anchor.strike if kind == "debit" else candidate.strike
            short_strike = candidate.strike if kind == "debit" else anchor.strike
            if not strikes_fit(sleeve.structure, long_strike, short_strike):
                continue
            actual_width = abs(long_strike - short_strike)
            wing_candidates.append((abs(actual_width - target_width), actual_width, -candidate.strike, candidate))

        if not wing_candidates:
            continue
        wing = min(wing_candidates, key=lambda row: (row[0], row[1], row[2]))[3]

        long_q = anchor if kind == "debit" else wing
        short_q = wing if kind == "debit" else anchor
        width = abs(long_q.strike - short_q.strike)
        tick = venue_model.tick_size
        slippage_pad = (
            Decimal(2 * venue_model.slippage_ticks) * tick
            + (long_q.ask + short_q.bid) * venue_model.slippage_bps / Decimal("10000")
        )

        if kind == "debit":
            raw_limit = (long_q.ask - short_q.bid) + slippage_pad
            net_limit = _round_to_tick(raw_limit, tick, rounding=ROUND_UP)
            if net_limit <= _ZERO or net_limit > width * sleeve.max_net_debit_pct_of_width:
                continue
        else:
            raw_limit = (short_q.bid - long_q.ask) - slippage_pad
            net_limit = _round_to_tick(raw_limit, tick, rounding=ROUND_DOWN)
            if net_limit <= _ZERO or net_limit < width * sleeve.min_net_credit_pct_of_width:
                continue

        observed_ns = min(epoch_ns(long_q.observed_at), epoch_ns(short_q.observed_at))
        intent_id = (
            f"{sleeve.request_id}:{ny_date.isoformat()}:{expiry.isoformat()}:"
            f"{format(long_q.strike.normalize(), 'f')}:{format(short_q.strike.normalize(), 'f')}"
        )
        intent = SpreadIntent(
            intent_id=intent_id,
            request_id=sleeve.request_id,
            kind="open",
            strategy_id=sleeve.strategy_id,
            symbol=sleeve.symbol,
            structure=sleeve.structure,
            expiry=expiry,
            long_strike=long_q.strike,
            short_strike=short_q.strike,
            net_limit=net_limit,
            signal_date=ny_date,
        )
        spread_quote = SpreadQuote(observed_ns, long_q.to_leg_quote(), short_q.to_leg_quote())
        return intent, spread_quote

    return None


@dataclass(frozen=True)
class StepSummary:
    """Observable result of one forward paper runner step."""

    as_of: datetime
    trading_date: date
    exit_results: tuple[PathResult, ...]
    open_results: tuple[PathResult, ...]
    baseline: BaselineValuation
    mtm: DailyMtmRecord
    nautilus_reconciliation: NautilusReconciliation | None = None


class ForwardPaperRunner:
    """Broker-free, Nautilus-only forward paper runner seeded from a real account snapshot."""

    def __init__(
        self,
        *,
        scenario: ForwardScenario,
        seed: AccountSnapshotSeed,
        store: PaperLedgerStore,
        venue: SimulatedPaperVenue | None = None,
        inner_policy: PolicyPort | None = None,
        calendar: NyseCalendar = NYSE,
        ledger_backend: LedgerBackend = "simulated-paper",
        run_id: str | None = None,
        _resumed: bool = False,
    ) -> None:
        assert_no_broker_modules_loaded()
        if not isinstance(scenario, ForwardScenario):
            raise TypeError("scenario must be a ForwardScenario")
        if not isinstance(seed, AccountSnapshotSeed):
            raise TypeError("seed must be an AccountSnapshotSeed")
        if not isinstance(store, PaperLedgerStore):
            raise TypeError("store must be a PaperLedgerStore")
        if not isinstance(calendar, NyseCalendar):
            raise TypeError("calendar must be a NyseCalendar")
        if ledger_backend not in ("simulated-paper", "nautilus-sandbox"):
            raise ValueError(f"unsupported ledger_backend {ledger_backend!r}")

        actual_venue = (
            SimulatedPaperVenue(scenario.venue_model, calendar=calendar, provenance_id=scenario.provenance_id)
            if venue is None
            else venue
        )
        assert_broker_free_venue(actual_venue)
        if inner_policy is not None:
            assert_broker_free_object(inner_policy, role="policy")

        self._scenario = scenario
        self._seed = seed
        self._store = store
        self._venue = actual_venue
        self._calendar = calendar
        self._ledger_backend: LedgerBackend = ledger_backend
        self._risk_policy = ForwardRiskPolicy(scenario.risk, inner=inner_policy)
        self._path = PaperPath(
            self._risk_policy,
            self._venue,
            strategy=PaperSpreadStrategy(),
            calendar=calendar,
        )
        self._nautilus_ledger: NautilusSandboxLedger | None = (
            NautilusSandboxLedger(seed.nlv) if ledger_backend == "nautilus-sandbox" else None
        )
        self._run_id = run_id or f"{scenario.name}:{seed.snapshot_sha256[:12]}"
        self._step_seq = 0
        self._venue_sequence = venue_sequence(actual_venue)
        self._overlay_cash = _ZERO
        self._overlay_realized_pnl = _ZERO
        self._overlay_fees = _ZERO
        self._high_water_nlv = seed.nlv
        self._prior_spots: dict[str, Decimal] = {}
        self._sleeve_state: dict[str, dict[str, Any]] = {}
        self._last_marks: dict[str, Decimal] = {}
        self._last_baseline_values: dict[str, Decimal] = {}
        self._state_hash = compute_state_hash(
            snapshot_sha256=seed.snapshot_sha256,
            scenario_name=scenario.name,
            venue_sequence=self._venue_sequence,
            overlay_cash=_ZERO,
            overlay_realized_pnl=_ZERO,
            overlay_fees=_ZERO,
            high_water_nlv=seed.nlv,
            open_positions=(),
            opened_intent_ids=frozenset(),
            latest_mtm=None,
        )
        if not _resumed:
            if self._store.has_meta():
                raise CheckpointError(
                    "checkpoint_exists",
                    f"checkpoint {self._store.path} already contains a run; use ForwardPaperRunner.resume()",
                )
            with self._store.transaction():
                self._store.save_seed(seed)
                self._persist_meta()
    @classmethod
    def resume(
        cls,
        *,
        scenario: ForwardScenario,
        store: PaperLedgerStore,
        seed: AccountSnapshotSeed | None = None,
        inner_policy: PolicyPort | None = None,
        calendar: NyseCalendar = NYSE,
        ledger_backend: LedgerBackend | None = None,
    ) -> ForwardPaperRunner:
        """Resume a persisted runner deterministically from SQLite checkpoint ``store``."""

        assert_no_broker_modules_loaded()
        loaded = store.load_state()
        if loaded.scenario_name != scenario.name:
            raise CheckpointError(
                "scenario_mismatch",
                f"checkpoint scenario {loaded.scenario_name!r} != {scenario.name!r}",
            )
        if seed is not None and seed.snapshot_sha256 != loaded.snapshot_sha256:
            raise CheckpointError(
                "snapshot_mismatch",
                f"checkpoint snapshot {loaded.snapshot_sha256[:12]} != {seed.snapshot_sha256[:12]}",
            )
        active_seed = loaded.seed if seed is None else seed
        backend: LedgerBackend = (
            loaded.ledger_backend if ledger_backend is None else ledger_backend  # type: ignore[assignment]
        )
        venue = SimulatedPaperVenue(
            scenario.venue_model,
            calendar=calendar,
            provenance_id=scenario.provenance_id,
            initial_sequence=loaded.venue_sequence,
        )
        runner = cls(
            scenario=scenario,
            seed=active_seed,
            store=store,
            venue=venue,
            inner_policy=inner_policy,
            calendar=calendar,
            ledger_backend=backend,
            run_id=loaded.run_id,
            _resumed=True,
        )
        runner._step_seq = loaded.last_step_seq
        runner._venue_sequence = loaded.venue_sequence
        runner._overlay_cash = loaded.overlay_cash
        runner._overlay_realized_pnl = loaded.overlay_realized_pnl
        runner._overlay_fees = loaded.overlay_fees
        runner._high_water_nlv = loaded.high_water_nlv
        runner._prior_spots = dict(loaded.prior_spots)
        runner._sleeve_state = {k: dict(v) for k, v in loaded.sleeve_state.items()}
        runner._last_marks = dict(loaded.last_marks)
        runner._last_baseline_values = dict(loaded.last_baseline_values)
        runner._state_hash = loaded.state_hash
        for intent_id in sorted(loaded.opened_intent_ids):
            runner._path.restore_opened_intent(intent_id)
        for pos in loaded.open_positions:
            runner._path.restore_position(pos)
        if runner._nautilus_ledger is not None:
            runner._nautilus_ledger.restore_fills(loaded.all_fills)
        return runner

    @property
    def path(self) -> PaperPath:
        return self._path

    @property
    def state_hash(self) -> str:
        return self._state_hash

    @property
    def overlay_cash(self) -> Decimal:
        return self._overlay_cash

    @property
    def overlay_realized_pnl(self) -> Decimal:
        return self._overlay_realized_pnl

    @property
    def overlay_fees(self) -> Decimal:
        return self._overlay_fees

    @property
    def high_water_nlv(self) -> Decimal:
        return self._high_water_nlv

    def validate_candidate(self, candidate: RawOrderCandidate) -> PolicyDecision:
        """Explicitly validate an untrusted order candidate (rejects shares and naked shorts)."""

        assert_no_broker_modules_loaded()
        return validate_defined_risk_option_candidate(candidate)

    def _persist_meta(self) -> None:
        self._store.save_meta(
            run_id=self._run_id,
            venue_id=VENUE_ID,
            ledger_backend=self._ledger_backend,
            scenario_name=self._scenario.name,
            snapshot_sha256=self._seed.snapshot_sha256,
            last_step_seq=self._step_seq,
            venue_sequence=self._venue_sequence,
            overlay_cash=self._overlay_cash,
            overlay_realized_pnl=self._overlay_realized_pnl,
            overlay_fees=self._overlay_fees,
            high_water_nlv=self._high_water_nlv,
            prior_spots=self._prior_spots,
            sleeve_state=self._sleeve_state,
            last_marks=self._last_marks,
            last_baseline_values=self._last_baseline_values,
            state_hash=self._state_hash,
        )

    def _lookup_spread_quotes(
        self,
        pos: PaperPosition,
        snapshot: MarketSnapshot,
    ) -> tuple[OptionChainQuote | None, OptionChainQuote | None]:
        chain = snapshot.option_chains.get(pos.held.symbol.upper(), ())
        long_q: OptionChainQuote | None = None
        short_q: OptionChainQuote | None = None
        for q in chain:
            if q.expiry != pos.held.expiry or q.right != pos.held.right:
                continue
            if q.strike == pos.held.long_strike:
                long_q = q
            elif q.strike == pos.held.short_strike:
                short_q = q
        return long_q, short_q

    def _spread_close_value(
        self,
        pos: PaperPosition,
        long_q: OptionChainQuote | None,
        short_q: OptionChainQuote | None,
    ) -> Decimal | None:
        if long_q is None or short_q is None:
            return None
        qty = pos.held.quantity
        gross = (long_q.bid - short_q.ask) * pos.multiplier * Decimal(qty)
        fees = estimate_leg_fee(self._scenario.venue_model, long_q.bid, qty, pos.multiplier) + estimate_leg_fee(
            self._scenario.venue_model, short_q.ask, qty, pos.multiplier
        )
        return gross - fees

    def _compute_overlay_unrealized(self, snapshot: MarketSnapshot) -> Decimal:
        unrealized = _ZERO
        for pos in self._path.positions:
            long_q, short_q = self._lookup_spread_quotes(pos, snapshot)
            close_val = self._spread_close_value(pos, long_q, short_q)
            if close_val is not None:
                self._last_marks[pos.position_id] = close_val
            else:
                close_val = self._last_marks.get(pos.position_id, pos.held.entry_cost)
            unrealized += close_val - pos.held.entry_cost
        return unrealized

    def _combined_marks_map(self, snapshot: MarketSnapshot) -> dict[str, Decimal]:
        marks: dict[str, Decimal] = {k.upper(): v for k, v in snapshot.spots.items()}
        for quotes in snapshot.option_chains.values():
            for q in quotes:
                marks[q.mark_key] = q.mid
        for k, v in snapshot.baseline_marks.items():
            marks[k.strip().upper()] = v
        return marks

    def step(self, snapshot: MarketSnapshot) -> StepSummary:
        """Process one read-only ``MarketSnapshot``: exits first, then bounce entries, then MTM & checkpoint."""

        assert_no_broker_modules_loaded()
        assert_broker_free_venue(self._venue)
        if not isinstance(snapshot, MarketSnapshot):
            raise TypeError("snapshot must be a MarketSnapshot")

        local_dt = snapshot.as_of.astimezone(NEW_YORK)
        ny_date = local_dt.date()
        marks_map = self._combined_marks_map(snapshot)
        baseline = self._seed.value_baseline(marks_map, prior_values=self._last_baseline_values)
        self._last_baseline_values = dict(baseline.position_values)

        exit_results: list[PathResult] = []
        open_results: list[PathResult] = []
        closed_positions: list[tuple[PaperPosition, str, Any, Decimal | None]] = []

        # 1. Evaluate exits on ALL open positions first (deterministic order)
        for pos in sorted(self._path.positions, key=lambda item: item.position_id):
            long_q, short_q = self._lookup_spread_quotes(pos, snapshot)
            close_val = self._spread_close_value(pos, long_q, short_q)
            spot = snapshot.spots.get(pos.held.symbol.upper())
            mark_as_of = snapshot.as_of
            spread_quote: SpreadQuote | None = None
            if long_q is not None and short_q is not None:
                quote_ts = min(long_q.observed_at, short_q.observed_at)
                spread_quote = SpreadQuote(epoch_ns(quote_ts), long_q.to_leg_quote(), short_q.to_leg_quote())
                age = snapshot.as_of - quote_ts
                if timedelta(0) <= age <= DEFAULT_MAX_MARK_AGE:
                    mark_as_of = quote_ts
                else:
                    # Preserve fresh spot at snapshot.as_of instead of letting stale option quotes blank it out
                    close_val = None
                    mark_as_of = snapshot.as_of
            mark = None if (spot is None and close_val is None) else SpreadMark(mark_as_of, spot=spot, close_value=close_val)

            current_nlv = baseline.baseline_nlv + self._overlay_realized_pnl + self._compute_overlay_unrealized(snapshot)
            self._risk_policy.set_context(RiskContext(current_nlv, ny_date, self._path.positions, self._seed))

            res = self._path.evaluate_exit(
                pos,
                snapshot.as_of,
                mark,
                spread_quote,
                roll_due=pos.position_id in snapshot.roll_due_positions,
            )
            self._venue_sequence = venue_sequence(self._venue)
            exit_results.append(res)

            if res.outcome == "closed" and res.fill is not None and res.position is not None:
                self._overlay_cash += res.fill.net_cash
                self._overlay_fees += res.fill.fees
                if res.realized_pnl is not None:
                    self._overlay_realized_pnl += res.realized_pnl
                self._last_marks.pop(pos.position_id, None)
                if self._nautilus_ledger is not None:
                    self._nautilus_ledger.record_fill(res.fill)
                closed_positions.append((res.position, "closed", res.fill, res.realized_pnl))
            elif res.outcome == "expired" and res.position is not None:
                if res.realized_pnl is not None:
                    self._overlay_realized_pnl += res.realized_pnl
                self._last_marks.pop(pos.position_id, None)
                closed_positions.append((res.position, "expired", None, res.realized_pnl))

        # 2. Evaluate bounce-entry triggers only while NYSE session is open
        session_open = self._calendar.is_open_at(local_dt)
        for sleeve in self._scenario.sleeves:
            sym = sleeve.symbol.upper()
            spot = snapshot.spots.get(sym)
            if spot is None:
                continue
            st = self._sleeve_state.setdefault(sleeve.request_id, {"cross_armed": False, "last_entry_date": None})
            rule = sleeve.bounce_entry

            if rule.require_cross and rule.is_opposite_side(spot):
                st["cross_armed"] = True

            trigger_ready = rule.matches_spot(spot) and (st["cross_armed"] if rule.require_cross else True)
            self._prior_spots[sym] = spot

            if not (session_open and trigger_ready):
                continue

            open_for_sleeve = sum(1 for p in self._path.positions if p.request.request_id == sleeve.request_id)
            if open_for_sleeve >= rule.max_open_positions:
                continue

            last_entry_text = st.get("last_entry_date")
            if last_entry_text is not None:
                last_entry = date.fromisoformat(str(last_entry_text))
                if _sessions_between(last_entry, ny_date, self._calendar) < rule.cooldown_trading_days:
                    continue

            chain = snapshot.option_chains.get(sym, ())
            selected = select_spread_from_chain(sleeve, spot, chain, ny_date, self._scenario.venue_model)
            if selected is None:
                continue
            intent, spread_quote = selected

            current_nlv = baseline.baseline_nlv + self._overlay_realized_pnl + self._compute_overlay_unrealized(snapshot)
            self._risk_policy.set_context(RiskContext(current_nlv, ny_date, self._path.positions, self._seed))

            res = self._path.open(sleeve.to_paper_request(), intent, current_nlv, spread_quote, snapshot.as_of)
            self._venue_sequence = venue_sequence(self._venue)
            open_results.append(res)

            if res.outcome == "opened" and res.fill is not None and res.position is not None:
                self._overlay_cash += res.fill.net_cash
                self._overlay_fees += res.fill.fees
                self._last_marks[res.position.position_id] = res.position.held.entry_cost
                st["cross_armed"] = False
                st["last_entry_date"] = ny_date.isoformat()
                if self._nautilus_ledger is not None:
                    self._nautilus_ledger.record_fill(res.fill)

        # 3. Compute final step MTM, combined P&L, drawdown, and deterministic state_hash
        overlay_unrealized = self._compute_overlay_unrealized(snapshot)
        overlay_total = self._overlay_realized_pnl + overlay_unrealized
        combined_nlv = baseline.baseline_nlv + overlay_total
        combined_pnl = baseline.baseline_pnl + overlay_total
        if combined_nlv > self._high_water_nlv:
            self._high_water_nlv = combined_nlv
        drawdown_usd = max(_ZERO, self._high_water_nlv - combined_nlv)
        drawdown_pct = (drawdown_usd / self._high_water_nlv * _HUNDRED) if self._high_water_nlv > _ZERO else _ZERO

        self._step_seq += 1
        mtm_core = {
            "trading_date": ny_date.isoformat(),
            "baseline_nlv": format_decimal(baseline.baseline_nlv),
            "overlay_total_pnl": format_decimal(overlay_total),
            "combined_nlv": format_decimal(combined_nlv),
            "drawdown_usd": format_decimal(drawdown_usd),
        }
        self._state_hash = compute_state_hash(
            snapshot_sha256=self._seed.snapshot_sha256,
            scenario_name=self._scenario.name,
            venue_sequence=self._venue_sequence,
            overlay_cash=self._overlay_cash,
            overlay_realized_pnl=self._overlay_realized_pnl,
            overlay_fees=self._overlay_fees,
            high_water_nlv=self._high_water_nlv,
            open_positions=self._path.positions,
            opened_intent_ids=self._path.opened_intents,
            latest_mtm=mtm_core,
        )
        mtm = DailyMtmRecord(
            trading_date=ny_date,
            as_of=snapshot.as_of,
            baseline_nlv=baseline.baseline_nlv,
            baseline_pnl=baseline.baseline_pnl,
            overlay_cash=self._overlay_cash,
            overlay_realized_pnl=self._overlay_realized_pnl,
            overlay_unrealized_pnl=overlay_unrealized,
            overlay_fees=self._overlay_fees,
            overlay_total_pnl=overlay_total,
            combined_nlv=combined_nlv,
            combined_pnl=combined_pnl,
            high_water_nlv=self._high_water_nlv,
            drawdown_usd=drawdown_usd,
            drawdown_pct=drawdown_pct,
            open_positions_count=len(self._path.positions),
            state_hash=self._state_hash,
        )

        # 4. Reconcile optional Nautilus ledger & commit atomically (rollback SQLite on mismatch)
        reconciliation: NautilusReconciliation | None = None
        with self._store.transaction():
            for closed_pos, status_label, close_fill, realized in closed_positions:
                self._store.upsert_position(
                    closed_pos, status=status_label, close_fill=close_fill, realized_pnl=realized
                )
            for open_pos in self._path.positions:
                self._store.upsert_position(open_pos, status="open")
            for res in exit_results:
                self._store.append_event(snapshot.as_of, res)
            for res in open_results:
                sym = None if res.order is None else res.order.symbol
                self._store.append_event(snapshot.as_of, res, symbol=sym)
            self._store.upsert_daily_mtm(mtm)
            self._persist_meta()
            if self._nautilus_ledger is not None:
                reconciliation = self._nautilus_ledger.reconcile_cash(self._overlay_cash)
        return StepSummary(
            as_of=snapshot.as_of,
            trading_date=ny_date,
            exit_results=tuple(exit_results),
            open_results=tuple(open_results),
            baseline=baseline,
            mtm=mtm,
            nautilus_reconciliation=reconciliation,
        )

    def run_feed(self, feed: Iterable[MarketSnapshot]) -> tuple[StepSummary, ...]:
        """Step through an iterable read-only quote feed after checking it is broker-free."""

        assert_no_broker_modules_loaded()
        assert_broker_free_object(feed, role="quote_feed")
        return tuple(self.step(item) for item in feed)
