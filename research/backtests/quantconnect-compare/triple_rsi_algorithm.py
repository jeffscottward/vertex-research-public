"""The Triple RSI rule as a QuantConnect LEAN algorithm (research only, backtests only).

It uses LEAN's own RSI, average, order, fill and portfolio code and no Vertex code. So it is a second, independent
implementation.

Parameter `prices`:
- file   : the CSV file of parameter `csv` (date,open,high,low,close). Each day has two price points: 09:30 (open) and
           16:00 (close). Orders fill at the open point and are sized at that price, in fractions of a share. This is
           the order model of the Vertex engine.
- equity : the SPY stock of the LEAN data folder. The order is a market-on-open order in whole shares, sized at the
           close before. This is how LEAN users trade.

Rule: buy at the next open when RSI(5) < 30, RSI fell 3 days in a row, RSI 3 days ago < 60 and close > SMA(200). Sell
at the next open when RSI(5) crosses above 50. Cost: 5 basis points of the traded value on each side. Cash earns nothing.

Parameter `cost`: `value` is the cost above. `spend` takes the 5 basis points of a buy from all the money spent, cost
included. The Vertex engine does that.
"""
import math
from collections import deque
from datetime import date, datetime

from AlgorithmImports import *  # noqa: F403

COST = 0.0005
TICK = 10_000  # prices are whole numbers of 0.0001 dollar
LOT = 1_000_000  # fractional shares have 6 decimals
YEAR_DAYS = 365.25
LOG_TRADES_PER_LINE = 4


class FrozenSpy(PythonData):  # noqa: F405
    """The price file. LEAN calls `reader` once for each line; one line gives the open point and the close point."""

    path = ""

    def get_source(self, config, day, is_live):
        return SubscriptionDataSource(  # noqa: F405
            FrozenSpy.path, SubscriptionTransportMedium.LOCAL_FILE, FileFormat.UNFOLDING_COLLECTION)  # noqa: F405

    def reader(self, config, line, day, is_live):
        if not line[:1].isdigit():  # the header
            return BaseDataCollection(day, config.symbol, [])  # noqa: F405
        text, opening, _high, _low, close = line.split(",")
        when = date.fromisoformat(text)
        points = []
        for hour, minute, price, kind in ((9, 30, opening, 0.0), (16, 0, close, 1.0)):
            point = FrozenSpy()
            point.symbol = config.symbol
            point.time = datetime(when.year, when.month, when.day, hour, minute)
            point.end_time = point.time
            point.value = float(price)
            point["is_close"] = kind
            points.append(point)
        return BaseDataCollection(points[-1].end_time, config.symbol, points)  # noqa: F405


class FlatCost(FeeModel):  # noqa: F405
    """`open` is the fill price: both order types fill at the open."""

    def __init__(self, buy_rate):
        self._buy_rate = buy_rate

    def get_order_fee(self, parameters):
        quantity = float(parameters.order.quantity)
        rate = self._buy_rate if quantity > 0 else COST
        return OrderFee(CashAmount(abs(quantity) * float(parameters.security.open) * rate, "USD"))  # noqa: F405


class TripleRsi(QCAlgorithm):  # noqa: F405
    def initialize(self):
        self._from_file = (self.get_parameter("prices") or "file") == "file"
        first = date.fromisoformat(self.get_parameter("first") or "1993-01-29")
        last = date.fromisoformat(self.get_parameter("last") or "2026-11-10")
        self.set_time_zone(TimeZones.NEW_YORK)  # noqa: F405
        self.set_start_date(first.year, first.month, first.day)
        self.set_end_date(last.year, last.month, last.day)
        self.set_cash(1_000_000)
        self.set_benchmark(lambda _: 1)
        self.settings.free_portfolio_value_percentage = 0
        self.settings.minimum_order_margin_portfolio_percentage = 0
        if self._from_file:
            FrozenSpy.path = self.get_parameter("csv")
            self._spy = self.add_data(
                FrozenSpy, "SPYFILE", SymbolProperties("Frozen SPY", "USD", 1, 1 / TICK, 1 / LOT, "SPYFILE"),  # noqa: F405
                SecurityExchangeHours.always_open(TimeZones.NEW_YORK), Resolution.MINUTE, False, 1)  # noqa: F405
        else:
            # LEAN's usual 2x limit for stocks. With 1x it refuses the order on each day that opens above the last close.
            self._spy = self.add_equity("SPY", Resolution.DAILY, fill_forward=False, leverage=2,  # noqa: F405
                                        data_normalization_mode=DataNormalizationMode.RAW)  # noqa: F405
        self._buy_rate = COST / (1 - COST) if self.get_parameter("cost") == "spend" else COST
        self._spy.set_fee_model(FlatCost(self._buy_rate))
        self._rsi = RelativeStrengthIndex(5, MovingAverageType.WILDERS)  # noqa: F405
        self._average = SimpleMovingAverage(200)  # noqa: F405
        self._strength = deque(maxlen=4)
        self._wanted = 0  # 1: buy at the next open, -1: sell at the next open
        self._entry = None
        self._trades, self._equity, self._days, self._problems = [], [], [], []
        self._dividends = 0.0

    def on_data(self, data):
        symbol = self._spy.symbol
        for payment in data.dividends.values():
            self._dividends += float(payment.distribution) * float(self.portfolio[symbol].quantity)
        if not data.contains_key(symbol) or data[symbol] is None:
            return
        bar = data[symbol]
        if self._from_file and bar["is_close"] == 0:
            self._trade(float(bar.value))
            return
        close = float(bar.value)
        self._decide(close)
        self._days.append(self.time.date())
        self._equity.append(float(self.portfolio.total_portfolio_value))
        if not self._from_file:
            self._trade(close)

    def _decide(self, close):
        self._rsi.update(self.time, close)
        self._average.update(self.time, close)
        if not self._rsi.is_ready:
            return
        self._strength.append(float(self._rsi.current.value))
        now = self._strength[-1]
        if self._entry is not None:
            if len(self._strength) > 1 and now > 50 >= self._strength[-2]:
                self._wanted = -1
            return
        if len(self._strength) < 4 or not self._average.is_ready:
            return
        falling = all(later < earlier for earlier, later in zip(self._strength, list(self._strength)[1:]))
        if now < 30 and falling and self._strength[0] < 60 and close > float(self._average.current.value):
            self._wanted = 1

    def _trade(self, price):
        wanted, self._wanted = self._wanted, 0
        if wanted == 0:
            return
        if wanted < 0:
            quantity = -float(self.portfolio[self._spy.symbol].quantity)
        else:
            lot = LOT if self._from_file else 1
            cash = float(self.portfolio.cash_book["USD"].amount)
            quantity = math.floor((cash - 0.01) / (price * (1 + self._buy_rate)) * lot) / lot
        send = self.market_order if self._from_file else self.market_on_open_order
        send(self._spy.symbol, quantity)

    def on_order_event(self, event):
        if event.status == OrderStatus.SUBMITTED:  # noqa: F405
            return
        if event.status != OrderStatus.FILLED:  # noqa: F405
            self._problems.append(f"{self.time:%Y-%m-%d} {event.status} {event.message}")
            return
        fill = (self.time.date(), float(event.fill_price), float(event.fill_quantity), float(event.order_fee.value.amount))
        if fill[2] > 0:
            self._entry = fill
        else:
            self._trades.append((self._entry, fill))
            self._entry = None

    def on_end_of_algorithm(self):
        """run.py reads these lines: T = trades, P = refused orders, S = totals."""
        rows = [f"{a[0]:%y%m%d},{a[1]:.4f},{b[0]:%y%m%d},{b[1]:.4f},{a[2]:.6f},{a[3] + b[3]:.2f}" for a, b in self._trades]
        for at in range(0, len(rows), LOG_TRADES_PER_LINE):
            self.log("T " + ";".join(rows[at:at + LOG_TRADES_PER_LINE]))
        for problem in self._problems[:5]:
            self.log(f"P {problem}")
        curve = self._equity
        steps = [after / before - 1 for before, after in zip(curve, curve[1:])]
        years = (self._days[-1] - self._days[0]).days / YEAR_DAYS
        mean = sum(steps) / len(steps)
        spread = math.sqrt(sum((step - mean) ** 2 for step in steps) / (len(steps) - 1))
        peak, worst = curve[0], 0.0
        for value in curve:
            peak = max(peak, value)
            worst = min(worst, value / peak - 1)
        fees = sum(a[3] + b[3] for a, b in self._trades)
        for name, value in (("days", len(curve)), ("first", self._days[0]), ("last", self._days[-1]),
                            ("trades", len(self._trades)), ("open", int(self._entry is not None)),
                            ("problems", len(self._problems)), ("endEquity", repr(curve[-1])),
                            ("totalReturn", repr(curve[-1] / curve[0] - 1)),
                            ("cagr", repr((curve[-1] / curve[0]) ** (1 / years) - 1)),
                            ("sharpe", repr(mean / spread * math.sqrt(len(steps) / years) if spread else 0.0)),
                            ("maxDrawdown", repr(worst)), ("fees", repr(fees)), ("dividends", repr(self._dividends))):
            self.log(f"S {name}={value}")
