"""Optional NautilusTrader sandbox ledger mirror for offline cash/fill reconciliation.

Lazily imports ``nautilus_trader`` only when ``ledger_backend='nautilus-sandbox'``
is explicitly requested. Validates a ``SandboxExecutionClientConfig`` via
``assert_nautilus_sandbox_only`` (zero live or IBKR clients) and replays recorded
``PaperFill`` legs through an offline ``BacktestEngine`` with exact leg fees and
9-decimal currency precision so Nautilus's own ledger reconciles overlay cash.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, time
from decimal import Decimal
import importlib
import itertools
from typing import Any

from .broker_guard import assert_nautilus_sandbox_only, assert_no_broker_modules_loaded
from .venue import LegFill, PaperFill

LEDGER_CURRENCY = "USDX"
PRECISION = 9
QUOTE_SIZE = 10**6
_RUN_COUNTER = itertools.count(1)
_ZERO = Decimal("0")
_CENT = Decimal("0.01")

_NAUTILUS_IMPORTS = {
    "SandboxExecutionClientConfig": ("nautilus_trader.adapters.sandbox.config", "SandboxExecutionClientConfig"),
    "BacktestEngine": ("nautilus_trader.backtest.engine", "BacktestEngine"),
    "BacktestEngineConfig": ("nautilus_trader.backtest.engine", "BacktestEngineConfig"),
    "FeeModel": ("nautilus_trader.backtest.models", "FeeModel"),
    "LoggingConfig": ("nautilus_trader.config", "LoggingConfig"),
    "StrategyConfig": ("nautilus_trader.config", "StrategyConfig"),
    "QuoteTick": ("nautilus_trader.model.data", "QuoteTick"),
    "AccountType": ("nautilus_trader.model.enums", "AccountType"),
    "AssetClass": ("nautilus_trader.model.enums", "AssetClass"),
    "CurrencyType": ("nautilus_trader.model.enums", "CurrencyType"),
    "OmsType": ("nautilus_trader.model.enums", "OmsType"),
    "OptionKind": ("nautilus_trader.model.enums", "OptionKind"),
    "OrderSide": ("nautilus_trader.model.enums", "OrderSide"),
    "InstrumentId": ("nautilus_trader.model.identifiers", "InstrumentId"),
    "Symbol": ("nautilus_trader.model.identifiers", "Symbol"),
    "Venue": ("nautilus_trader.model.identifiers", "Venue"),
    "OptionContract": ("nautilus_trader.model.instruments", "OptionContract"),
    "Currency": ("nautilus_trader.model.objects", "Currency"),
    "Money": ("nautilus_trader.model.objects", "Money"),
    "Price": ("nautilus_trader.model.objects", "Price"),
    "Quantity": ("nautilus_trader.model.objects", "Quantity"),
    "Strategy": ("nautilus_trader.trading.strategy", "Strategy"),
}


class NautilusSandboxUnavailable(RuntimeError):
    """Raised when the optional ``nautilus_trader`` package is not installed."""


class NautilusLedgerMismatchError(RuntimeError):
    """Raised when Nautilus offline cash ledger diverges from simulated overlay cash."""


@dataclass(frozen=True)
class NautilusReconciliation:
    """Result of replaying persisted fills into Nautilus offline ledger."""

    venue: str
    fills_replayed: int
    starting_cash: Decimal
    ending_cash: Decimal
    nautilus_overlay_cash: Decimal
    expected_overlay_cash: Decimal
    delta: Decimal
    sandbox_config_venue: str


def _load_nautilus() -> dict[str, Any]:
    assert_no_broker_modules_loaded()
    try:
        loaded = {
            name: getattr(importlib.import_module(module), attr)
            for name, (module, attr) in _NAUTILUS_IMPORTS.items()
        }
    except Exception as error:
        raise NautilusSandboxUnavailable(
            f"nautilus_trader sandbox backend is unavailable in this environment: {error}"
        ) from error
    assert_no_broker_modules_loaded()
    return loaded


class NautilusSandboxLedger:
    """Broker-free Nautilus offline ledger verifier over ``SandboxExecutionClientConfig`` + ``BacktestEngine``."""

    __slots__ = ("_fills", "_nt", "_sandbox_config", "_starting_cash")

    def __init__(self, starting_cash: Decimal, *, venue_name: str = "SIMPAPER") -> None:
        if not isinstance(starting_cash, Decimal) or not starting_cash.is_finite() or starting_cash <= _ZERO:
            raise ValueError("starting_cash must be a positive finite Decimal")
        nt = _load_nautilus()
        sandbox_cfg = nt["SandboxExecutionClientConfig"](
            venue=venue_name,
            starting_balances=[f"{starting_cash:.2f} USD"],
            oms_type="NETTING",
            account_type="CASH",
        )
        assert_nautilus_sandbox_only(sandbox_cfg)
        self._nt = nt
        self._sandbox_config = sandbox_cfg
        self._starting_cash = starting_cash
        self._fills: list[PaperFill] = []

    @property
    def sandbox_config(self) -> Any:
        return self._sandbox_config

    @property
    def fills(self) -> tuple[PaperFill, ...]:
        return tuple(self._fills)

    def record_fill(self, fill: PaperFill) -> None:
        assert_no_broker_modules_loaded()
        assert_nautilus_sandbox_only(self._sandbox_config)
        if not isinstance(fill, PaperFill):
            raise TypeError("fill must be a PaperFill")
        self._fills.append(fill)

    def restore_fills(self, fills: tuple[PaperFill, ...]) -> None:
        assert_no_broker_modules_loaded()
        self._fills = list(fills)

    def reconcile_cash(self, expected_overlay_cash: Decimal, *, tolerance: Decimal = _CENT) -> NautilusReconciliation:
        """Replay all recorded ``PaperFill`` legs in an offline ``BacktestEngine`` and assert cash parity."""

        assert_no_broker_modules_loaded()
        assert_nautilus_sandbox_only(self._sandbox_config)
        if not self._fills:
            delta = abs(_ZERO - expected_overlay_cash)
            if delta > tolerance:
                raise NautilusLedgerMismatchError(
                    f"nautilus overlay cash 0 differs from expected {expected_overlay_cash} by {delta}"
                )
            return NautilusReconciliation(
                venue=self._sandbox_config.venue,
                fills_replayed=0,
                starting_cash=self._starting_cash,
                ending_cash=self._starting_cash,
                nautilus_overlay_cash=_ZERO,
                expected_overlay_cash=expected_overlay_cash,
                delta=delta,
                sandbox_config_venue=self._sandbox_config.venue,
            )

        nt = self._nt
        usd = nt["Currency"](
            LEDGER_CURRENCY,
            PRECISION,
            0,
            "US dollar (9 decimals, paper ledger)",
            nt["CurrencyType"].FIAT,
        )
        nt["Currency"].register(usd, overwrite=True)

        venue = nt["Venue"](f"SIMP{next(_RUN_COUNTER)}")
        tick = nt["Price"](10**-PRECISION, PRECISION)
        one = nt["Quantity"].from_int(1)
        size = nt["Quantity"].from_int(QUOTE_SIZE)

        # Build deterministic leg schedule with strictly increasing timestamps
        events: list[tuple[int, str, LegFill, PaperFill]] = []
        last_ts = 0
        for fill in self._fills:
            base_ts = max(fill.filled_at_ns, last_ts + 10)
            for leg_idx, leg in enumerate(fill.legs):
                ts = base_ts + leg_idx * 4
                sym_code = (
                    f"{fill.order.symbol}{fill.order.long_leg.expiry:%y%m%d}"
                    f"{'C' if leg.right == 'call' else 'P'}{int((leg.strike * 1000).to_integral_value()):08d}"
                )
                events.append((ts, sym_code, leg, fill))
                last_ts = ts

        instruments: dict[str, Any] = {}
        fee_queue: list[Decimal] = []
        feed: list[Any] = []
        scheduled_orders: dict[int, tuple[Any, Any, int]] = {}

        for ts, sym_code, leg, fill in events:
            if sym_code not in instruments:
                symbol = nt["Symbol"](sym_code)
                inst_id = nt["InstrumentId"](symbol, venue)
                exp_dt = datetime.combine(fill.order.long_leg.expiry, time(23, 59, 59), tzinfo=UTC)
                exp_ns = max(int(exp_dt.timestamp() * 1_000_000_000), last_ts + 1_000_000)
                instruments[sym_code] = nt["OptionContract"](
                    instrument_id=inst_id,
                    raw_symbol=symbol,
                    asset_class=nt["AssetClass"].EQUITY,
                    currency=usd,
                    price_precision=PRECISION,
                    price_increment=tick,
                    multiplier=nt["Quantity"].from_int(int(fill.order.long_leg.multiplier)),
                    lot_size=one,
                    underlying=fill.order.symbol,
                    option_kind=nt["OptionKind"].CALL if leg.right == "call" else nt["OptionKind"].PUT,
                    strike_price=nt["Price"](float(leg.strike), PRECISION),
                    activation_ns=0,
                    expiration_ns=exp_ns,
                    ts_event=0,
                    ts_init=0,
                )
            inst = instruments[sym_code]
            price_obj = nt["Price"](float(leg.price), PRECISION)
            # Quote tick 1 ns before order trigger, then trigger tick
            feed.append(nt["QuoteTick"](inst.id, price_obj, price_obj, size, size, ts, ts))
            feed.append(nt["QuoteTick"](inst.id, price_obj, price_obj, size, size, ts + 1, ts + 1))
            side = nt["OrderSide"].BUY if leg.action == "BUY" else nt["OrderSide"].SELL
            scheduled_orders[ts + 1] = (inst.id, side, leg.quantity)
            fee_queue.append(leg.fee)

        fee_iter = iter(fee_queue)

        class _ExactPaperFeeModel(nt["FeeModel"]):
            def get_commission(self, order: Any, fill_qty: Any, fill_px: Any, instrument: Any) -> Any:
                amount = next(fee_iter, _ZERO)
                return nt["Money"](float(amount), usd)

        class _MirrorStrategy(nt["Strategy"]):
            def on_start(self) -> None:
                for inst in instruments.values():
                    self.subscribe_quote_ticks(inst.id)

            def on_quote_tick(self, quote_tick: Any) -> None:
                plan = scheduled_orders.pop(quote_tick.ts_event, None)
                if plan is None:
                    return
                inst_id, side, qty = plan
                order = self.order_factory.market(
                    instrument_id=inst_id,
                    order_side=side,
                    quantity=nt["Quantity"].from_int(qty),
                )
                self.submit_order(order)

        engine = nt["BacktestEngine"](
            config=nt["BacktestEngineConfig"](
                logging=nt["LoggingConfig"](log_level="ERROR", bypass_logging=True),
            )
        )
        engine.add_venue(
            venue=venue,
            oms_type=nt["OmsType"].NETTING,
            account_type=nt["AccountType"].CASH,
            base_currency=usd,
            starting_balances=[nt["Money"](float(self._starting_cash), usd)],
            allow_cash_borrowing=True,
            fee_model=_ExactPaperFeeModel(),
        )
        for inst in instruments.values():
            engine.add_instrument(inst)
        engine.add_data(feed)
        engine.add_strategy(_MirrorStrategy(config=nt["StrategyConfig"]()))
        try:
            engine.run()
            account = engine.portfolio.account(venue)
            balance_total = account.balance_total(usd)
            ending_cash = Decimal(str(balance_total.as_decimal()))
        finally:
            engine.dispose()
        nautilus_overlay_cash = ending_cash - self._starting_cash
        delta = abs(nautilus_overlay_cash - expected_overlay_cash)
        if delta > tolerance:
            raise NautilusLedgerMismatchError(
                f"nautilus overlay cash {nautilus_overlay_cash} differs from simulated "
                f"{expected_overlay_cash} by {delta} (tolerance {tolerance})"
            )
        return NautilusReconciliation(
            venue=venue.value,
            fills_replayed=len(self._fills),
            starting_cash=self._starting_cash,
            ending_cash=ending_cash,
            nautilus_overlay_cash=nautilus_overlay_cash,
            expected_overlay_cash=expected_overlay_cash,
            delta=delta,
            sandbox_config_venue=self._sandbox_config.venue,
        )
