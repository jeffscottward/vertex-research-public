"""research/backtests/option-chain: the daily chain snapshot and the calibration report (fakes only, no network)."""

import importlib.util
import json
import math
import tempfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

DIRECTORY = Path(__file__).resolve().parents[3] / "research" / "backtests" / "option-chain"


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"option_chain_{name}", DIRECTORY / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


snapshot = _load("snapshot")
calibrate = _load("calibrate")

NOW = datetime(2026, 11, 12, 20, 30, tzinfo=UTC)  # Thursday 15:30 New York
TODAY = date(2026, 11, 12)
EXPIRY = "2026-12-18"  # third Friday, 36 days out
T = 36 / 365
SPOT, FORWARD, ATM_IV = 100.0, 100.4, 0.20
DISCOUNT = math.exp(-snapshot.RATE * T)
FRESH = NOW - timedelta(minutes=16)
CALL_SLOPE, PUT_SLOPE = -0.1, -0.2


def moneyness(strike: float) -> float:
    return math.log(strike / SPOT) / (ATM_IV * math.sqrt(T))


def smile(strike: float) -> float:
    """IV by strike: a line per wing in standardized moneyness, and a jump beyond 1.5 on both sides."""
    x = moneyness(strike)
    jump = 0.3 if abs(x) > 1.5 else 0.0
    return ATM_IV * (1 + (CALL_SLOPE if x > 0 else PUT_SLOPE) * x + jump)


def pct_of(strike: float) -> float:
    """Half-spread in percent of the mid: different at every strike, so each reference leg has its own value."""
    return 0.5 + 0.1 * abs(strike - 100)


def rows(call: bool, strikes=range(80, 121), stamp: datetime | None = FRESH, live: bool = True) -> list:
    """Quotes of one side priced on the smile with the forward FORWARD; `live` False gives a zero bid."""
    out = []
    for strike in strikes:
        price = DISCOUNT * snapshot.black(FORWARD, float(strike), T, smile(strike), call)
        pct = pct_of(strike) / 100
        out.append(SimpleNamespace(strike=float(strike), bid=price * (1 - pct) if live else 0.0, ask=price * (1 + pct),
                                   lastTradeDate=stamp))
    return out


class Frame:
    """The DataFrame calls the collector makes, over a list of rows."""

    def __init__(self, data: list) -> None:
        self.data = data

    def __len__(self) -> int:
        return len(self.data)

    def __getitem__(self, column: str):
        values = [getattr(row, column) for row in self.data]
        return SimpleNamespace(dropna=lambda: SimpleNamespace(tolist=lambda: [value for value in values if value is not None]))

    def itertuples(self):
        return iter(self.data)

    def to_csv(self, path: Path, index: bool) -> None:
        Path(path).write_text("strike,bid,ask\n" + "".join(f"{row.strike!r},{row.bid!r},{row.ask!r}\n" for row in self.data))


def spot_of(symbol: str) -> float:
    return SPOT + 0.1 * snapshot.SYMBOLS.index(symbol)  # a different spot per symbol


class Ticker:
    def __init__(self, symbol: str, stamp: datetime | None = FRESH, failures: int = 0, live: bool = True,
                 listed: tuple = ("2026-11-20", EXPIRY, "2026-12-24", "2027-03-19"), chain=None, spot="own") -> None:
        self.symbol, self.stamp, self.failures, self.live, self.listed, self.chain = symbol, stamp, failures, live, listed, chain
        self.fast_info = {"last_price": spot_of(symbol) if spot == "own" else spot}

    @property
    def options(self):
        if self.failures:
            self.failures -= 1
            raise RuntimeError("throttled")
        return self.listed

    def option_chain(self, expiry: str):
        if self.chain is not None:
            return self.chain
        return SimpleNamespace(calls=Frame(rows(True, stamp=self.stamp, live=self.live)),
                               puts=Frame(rows(False, stamp=self.stamp, live=self.live)))


def run(tmp_path: Path, special: dict | None = None, now: datetime = NOW) -> tuple[int, list[str]]:
    """One collect run; `special` maps a symbol to its Ticker arguments."""
    lines: list[str] = []
    code = snapshot.collect(lambda symbol: Ticker(symbol, **(special or {}).get(symbol, {})), now, tmp_path, "fake",
                            log=lambda *parts: lines.append(" ".join(map(str, parts))))
    return code, lines


def summary_of(tmp_path: Path) -> dict:
    return json.loads((tmp_path / "2026-11-12" / "203000Z" / "summary.json").read_text())


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(snapshot.clock, "sleep", lambda seconds: None)


def test_measure_recovers_the_forward_the_wing_slopes_and_the_leg_spreads() -> None:
    """The rows have no implied-volatility column: the measure computes it from the mids."""
    item = snapshot.measure(rows(True), rows(False), SPOT, EXPIRY, TODAY)
    assert item["dte"] == 36 and item["spot"] == SPOT
    assert item["forward"] == pytest.approx(FORWARD) and item["atmIv"] == pytest.approx(ATM_IV)
    # The wings differ, and the jump beyond 1.5 standard deviations must stay outside both fits.
    assert item["callSlope"] == pytest.approx(CALL_SLOPE) and item["putSlope"] == pytest.approx(PUT_SLOPE)
    # sigma = 100 * 0.20 * sqrt(36 / 365) = 6.28: the legs sit at spot, +1, -0.67 and -1.17 sigma.
    assert item["strike"] == {"atmCall": 100.0, "oneSigmaCall": 106.0, "put25Delta": 96.0, "putFurtherOut": 93.0}
    assert item["halfSpreadPct"] == pytest.approx({"atmCall": 0.5, "oneSigmaCall": 1.1, "put25Delta": 0.9, "putFurtherOut": 1.2})
    assert item["mid"]["atmCall"] == pytest.approx(DISCOUNT * snapshot.black(FORWARD, 100.0, T, ATM_IV, True))
    assert item["ivRatioOneSigmaCall"] == pytest.approx(1 + CALL_SLOPE * moneyness(106))
    assert item["usableQuotes"] == {"calls": 41, "puts": 41}


def test_measure_ignores_dead_quotes_and_needs_quotes_near_the_money() -> None:
    dead = [SimpleNamespace(strike=100.5, bid=0.0, ask=1.0), SimpleNamespace(strike=101.5, bid=2.0, ask=2.0),
            SimpleNamespace(strike=102.5, bid=float("nan"), ask=1.2)]
    item = snapshot.measure(rows(True) + dead, rows(False), SPOT, EXPIRY, TODAY)
    assert item["usableQuotes"]["calls"] == 41 and item["callSlope"] == pytest.approx(CALL_SLOPE)
    assert snapshot.measure(dead, rows(False), SPOT, EXPIRY, TODAY) is None
    assert snapshot.measure(rows(True, live=False), rows(False), SPOT, EXPIRY, TODAY) is None
    # Two strikes on both sides near the money are not enough for the forward.
    assert snapshot.measure(rows(True, strikes=(99, 101)), rows(False, strikes=(99, 101)), SPOT, EXPIRY, TODAY) is None
    # Three strikes with both quotes give the forward, but the nearest call must be within 2% of spot.
    puts = rows(False, strikes=[*range(80, 121), 101.9, 102.2, 102.5, 102.8])
    assert snapshot.measure(rows(True, strikes=(101.9, 102.5, 102.8, 104, 106, 108)), puts, SPOT, EXPIRY, TODAY) is not None
    assert snapshot.measure(rows(True, strikes=(102.2, 102.5, 102.8, 104, 106, 108)), puts, SPOT, EXPIRY, TODAY) is None
    assert snapshot.measure(rows(True), rows(False), SPOT, EXPIRY, date(2026, 12, 18)) is None  # expiry day
    assert snapshot.measure(rows(True), rows(False), float("nan"), EXPIRY, TODAY) is None


def test_the_forward_comes_from_the_strikes_near_the_money_only() -> None:
    """Away from the money the early-exercise value of an American put breaks the parity; it must not move the forward."""
    puts = rows(False)
    for row in puts:
        if abs(row.strike / SPOT - 1) > 0.03:
            row.bid, row.ask = row.bid + 0.5, row.ask + 0.5
    assert snapshot.parity_forward(rows(True), puts, SPOT, DISCOUNT) == pytest.approx(FORWARD)
    assert snapshot.parity_forward(rows(True, strikes=(99, 101)), puts, SPOT, DISCOUNT) is None
    assert snapshot.parity_forward(rows(True, strikes=(99, 100, 101)), puts, SPOT, DISCOUNT) == pytest.approx(FORWARD)
    # Two bad quotes among the three nearest strikes do not move the median of the five nearest.
    puts = rows(False)
    for row in puts:
        if row.strike in (100.0, 101.0):
            row.bid, row.ask = row.bid + 0.5, row.ask + 0.5
    assert snapshot.parity_forward(rows(True), puts, SPOT, DISCOUNT) == pytest.approx(FORWARD)


def flat_quotes(call: bool, strikes, forward: float) -> list:
    return [SimpleNamespace(strike=float(strike), bid=0.99 * price, ask=1.01 * price)
            for strike in strikes for price in [DISCOUNT * snapshot.black(forward, float(strike), T, 0.4, call)]]


@pytest.mark.parametrize("spot, forward", [(46.5, 46.7), (46.0, 46.2), (20.0, 20.1), (20.5, 20.6), (7.5, None)])
def test_the_forward_of_a_low_priced_etf_with_one_dollar_strikes(spot: float, forward: float | None) -> None:
    """Strike-step-aware parity window (6% floor, 1.6 listed steps up to 12% cap): $1 strikes around $46.5, $20, and
    $20.5 all yield at least 3 strikes inside the window, while at $7.5 the 3rd strike (13.3%) exceeds the 12% cap."""
    calls, puts = (flat_quotes(side, range(5, 60), forward or 7.6) for side in (True, False))
    assert snapshot.parity_forward(calls, puts, spot, DISCOUNT) == (None if forward is None else pytest.approx(forward))


def test_slope_is_the_least_squares_line_through_the_money() -> None:
    # ATM IV 0.2 and t 0.25 give x = ln(K / 100) / 0.1. Points (x, IV / ATM): (0.5, 0.9), (1, 0.95), (1.5, 0.7).
    vols = {100 * math.exp(0.1 * x): 0.2 * y for x, y in ((0.5, 0.9), (1.0, 0.95), (1.5, 0.7), (2.0, 5.0), (-1.0, 3.0), (0.0, 9.0))}
    assert snapshot.slope(vols, 100.0, 0.2, 0.25, 0.0, 1.5) == pytest.approx(-0.55 / 3.5)
    assert snapshot.slope({100 * math.exp(0.05): 0.18, 100 * math.exp(0.1): 0.19}, 100.0, 0.2, 0.25, 0.0, 1.5) is None


def test_black_is_the_black_76_price() -> None:
    assert snapshot.black(100.0, 100.0, 1.0, 0.2, True) == pytest.approx(7.9656, abs=1e-4)
    assert snapshot.black(100.0, 100.0, 1.0, 0.2, False) == pytest.approx(7.9656, abs=1e-4)
    assert snapshot.black(100.0, 110.0, 0.25, 0.3, True) == pytest.approx(2.5002, abs=1e-4)
    assert snapshot.black(100.0, 90.0, 0.5, 0.3, True) - snapshot.black(100.0, 90.0, 0.5, 0.3, False) == pytest.approx(10.0)


def test_implied_vol_inverts_the_black_price() -> None:
    for call, strike, vol in ((True, 106.0, 0.17), (False, 93.0, 0.31), (True, 95.0, 0.2), (False, 100.0, 0.9)):
        price = snapshot.black(FORWARD, strike, T, vol, call)
        assert snapshot.implied_vol(price, FORWARD, strike, T, call) == pytest.approx(vol)
    assert snapshot.implied_vol(4.0, 100.0, 95.0, T, True) is None  # below the value of exercise (5)
    assert snapshot.implied_vol(0.0, 100.0, 120.0, T, True) is None
    for vol, inside in ((0.004, False), (0.006, True), (4.9, True), (5.1, False)):  # 0.5% to 500%
        found = snapshot.implied_vol(snapshot.black(FORWARD, 100.0, T, vol, True), FORWARD, 100.0, T, True)
        assert (found == pytest.approx(vol)) if inside else (found is None)


def test_monthly_expiries_keeps_third_fridays_30_to_75_days_out() -> None:
    listed = ("2026-11-20", "2026-12-11", "2026-12-17", "2026-12-18", "2026-12-24", "2027-01-15", "2027-01-22", "2027-02-19")
    assert snapshot.monthly_expiries(listed, TODAY) == ["2026-12-18", "2027-01-15"]
    assert snapshot.monthly_expiries(listed, date(2026, 11, 18)) == ["2026-12-18", "2027-01-15"]  # 30 days
    assert snapshot.monthly_expiries(listed, date(2026, 11, 19)) == ["2027-01-15"]  # 29 days
    assert snapshot.monthly_expiries(listed, date(2026, 11, 1)) == ["2026-12-18", "2027-01-15"]  # 75 days
    assert snapshot.monthly_expiries(listed, date(2026, 10, 31)) == ["2026-12-18"]  # 76 days
    # The third Friday is the 15th to the 21st: January 2027 has Fridays on 15 and 22, August 2026 on 14 and 21.
    assert snapshot.monthly_expiries(("2026-08-14", "2026-08-21", "2026-08-28"), date(2026, 7, 10)) == ["2026-08-21"]


def test_monthly_expiries_takes_the_thursday_when_the_third_friday_is_a_holiday() -> None:
    # NYSE is closed on Friday 2027-06-18, so the June monthly expires on Thursday 06-17.
    listed = ("2027-06-11", "2027-06-17", "2027-06-25", "2027-06-10")
    assert snapshot.monthly_expiries(listed, date(2027, 5, 10)) == ["2027-06-17"]


@pytest.mark.parametrize("when, live", [
    (datetime(2026, 11, 12, 14, 44, tzinfo=UTC), False),   # 09:44 New York (EST)
    (datetime(2026, 11, 12, 14, 45, tzinfo=UTC), True),
    (datetime(2026, 11, 12, 20, 59, tzinfo=UTC), True),    # 15:59
    (datetime(2026, 11, 12, 21, 0, tzinfo=UTC), False),    # 16:00
    (datetime(2026, 11, 14, 17, 30, tzinfo=UTC), False),   # Saturday 12:30
    (datetime(2026, 7, 8, 13, 45, tzinfo=UTC), True),      # 09:45 New York (EDT)
    (datetime(2026, 7, 8, 20, 0, tzinfo=UTC), False),      # 16:00 New York (EDT)
])
def test_in_session_is_a_weekday_between_0945_and_1600_new_york(when: datetime, live: bool) -> None:
    assert snapshot.in_session(when) is live


def test_collect_writes_one_run_directory_with_all_symbols(tmp_path: Path) -> None:
    code, lines = run(tmp_path)
    directory = tmp_path / "2026-11-12" / "203000Z"
    summary = summary_of(tmp_path)
    assert code == 0 and summary["complete"] is True and summary["errors"] == {}
    assert (summary["schema"], summary["day"], summary["source"]) == (2, "2026-11-12", "fake")
    assert summary["fetchedAt"] == "2026-11-12T20:30:00+00:00" and summary["probeLastTrade"] == "2026-11-12T20:14:00+00:00"
    assert list(summary["symbols"]) == list(snapshot.SYMBOLS)
    assert summary["spots"] == {symbol: spot_of(symbol) for symbol in snapshot.SYMBOLS}
    for symbol, items in summary["symbols"].items():
        assert [(item["expiry"], item["spot"]) for item in items] == [(EXPIRY, spot_of(symbol))]
    expected_expiries = (EXPIRY, "2027-03-19")
    assert all(summary["storedExpiries"][symbol] == list(expected_expiries) for symbol in snapshot.SYMBOLS)
    assert sorted(path.name for path in directory.iterdir()) == sorted(
        [f"{symbol}-{exp}-{side}.csv" for symbol in snapshot.SYMBOLS for exp in expected_expiries for side in ("calls", "puts")]
        + ["summary.json"])
    assert lines[-1].startswith("wrote ") and lines[-1].endswith("(complete: True)")


def test_collect_names_the_run_directory_by_the_utc_time(tmp_path: Path) -> None:
    early = datetime(2026, 11, 12, 14, 50, tzinfo=UTC)
    assert run(tmp_path, {symbol: {"stamp": early} for symbol in snapshot.SYMBOLS}, now=early)[0] == 0
    assert [path.name for path in (tmp_path / "2026-11-12").iterdir()] == ["145000Z"]


@pytest.mark.parametrize("now, stamp, reason", [
    (NOW, NOW - timedelta(minutes=46), "skipped: no SPY option trade in the last 45 minutes"),  # half day, holiday
    (NOW, NOW - timedelta(days=1), "skipped: no SPY option trade in the last 45 minutes"),
    (NOW + timedelta(minutes=50), NOW + timedelta(minutes=30), "skipped: Thu 16:20 New York is outside 09:45 to 16:00"),
    (NOW + timedelta(days=2), NOW + timedelta(days=2), "skipped: Sat 15:30 New York is outside 09:45 to 16:00"),
])
def test_collect_writes_nothing_when_the_market_is_closed(tmp_path: Path, now: datetime, stamp: datetime, reason: str) -> None:
    code, lines = run(tmp_path, {"SPY": {"stamp": stamp}}, now=now)
    assert code == 0 and list(tmp_path.iterdir()) == [] and len(lines) == 1 and lines[0].startswith(reason)


def test_collect_accepts_a_trade_45_minutes_old(tmp_path: Path) -> None:
    assert run(tmp_path, {"SPY": {"stamp": NOW - timedelta(minutes=45)}})[0] == 0
    assert summary_of(tmp_path)["probeLastTrade"] == "2026-11-12T19:45:00+00:00"


def test_collect_does_not_ask_yahoo_outside_the_session(tmp_path: Path) -> None:
    def no_ticker(symbol: str):
        raise AssertionError("no fetch outside the session")

    assert snapshot.collect(no_ticker, NOW + timedelta(hours=1), tmp_path, "fake", log=lambda *parts: None) == 0


EMPTY = SimpleNamespace(calls=Frame([]), puts=Frame([]))
NO_PUTS = SimpleNamespace(calls=Frame(rows(True)), puts=Frame([]))
NO_CALLS = SimpleNamespace(calls=Frame([]), puts=Frame(rows(False)))
MISSING = SimpleNamespace(calls=None, puts=None)


@pytest.mark.parametrize("probe, message", [
    ({"listed": ()}, "no monthly expiry"), ({"chain": EMPTY}, "empty chain"), ({"chain": MISSING}, "empty chain"),
    ({"chain": NO_PUTS}, "empty chain"), ({"chain": NO_CALLS}, "empty chain"),
    ({"stamp": None}, "no trade time"), ({"failures": 3}, "throttled"),
])
def test_a_failed_reply_for_the_probe_is_an_error_not_a_closed_market(tmp_path: Path, probe: dict, message: str) -> None:
    with pytest.raises(RuntimeError, match=message):
        run(tmp_path, {"SPY": probe})
    assert list(tmp_path.iterdir()) == []


def test_collect_tries_a_failed_reply_again(tmp_path: Path) -> None:
    code, _ = run(tmp_path, {"SPY": {"failures": 2}, "GLD": {"failures": 2}})
    assert code == 0 and summary_of(tmp_path)["complete"] is True


def test_collect_tries_a_failed_spot_price_again(tmp_path: Path) -> None:
    class Flaky(dict):
        calls = 0

        def __getitem__(self, key: str):
            Flaky.calls += 1
            if Flaky.calls < 3:
                raise ConnectionError("reset")
            return super().__getitem__(key)

    def ticker_for(symbol: str) -> Ticker:
        ticker = Ticker(symbol)
        if symbol == "QQQ":
            ticker.fast_info = Flaky(ticker.fast_info)
        return ticker

    assert snapshot.collect(ticker_for, NOW, tmp_path, "fake", log=lambda *parts: None) == 0
    assert Flaky.calls == 3 and summary_of(tmp_path)["spots"]["QQQ"] == spot_of("QQQ")


def test_a_killed_run_keeps_the_symbols_it_has_and_is_incomplete(tmp_path: Path) -> None:
    def ticker_for(symbol: str) -> Ticker:
        if symbol == "GLD":
            raise KeyboardInterrupt
        return Ticker(symbol)

    with pytest.raises(KeyboardInterrupt):
        snapshot.collect(ticker_for, NOW, tmp_path, "fake", log=lambda *parts: None)
    summary = summary_of(tmp_path)
    assert summary["complete"] is False and list(summary["symbols"]) == ["SPY", "QQQ", "DIA", "IWM"]
    assert list(summary["spots"]) == ["SPY", "QQQ", "DIA", "IWM"] and summary["errors"] == {}


@pytest.mark.parametrize("broken, error, csv_files", [
    ({"failures": 3}, "RuntimeError: throttled", 0),
    ({"listed": ()}, "RuntimeError: Yahoo listed no monthly expiry", 0),
    ({"chain": MISSING}, f"RuntimeError: Yahoo sent an empty chain for {EXPIRY}", 0),
    ({"live": False}, "1 of 1 expiries without usable quotes", 4),
    ({"spot": None}, "TypeError: float() argument must be a string or a real number, not 'NoneType'", 4),
])
def test_collect_keeps_the_other_symbols_when_one_fails(tmp_path: Path, broken: dict, error: str, csv_files: int) -> None:
    code, lines = run(tmp_path, {"GLD": broken})
    summary = summary_of(tmp_path)
    assert code == 1 and summary["complete"] is False and summary["errors"] == {"GLD": error}
    assert summary["symbols"]["GLD"] == [] and all(len(summary["symbols"][symbol]) == 1 for symbol in snapshot.SYMBOLS if symbol != "GLD")
    assert len(list((tmp_path / "2026-11-12" / "203000Z").glob("GLD-*.csv"))) == csv_files  # the raw quotes survive
    assert lines[-1].endswith("(complete: False)")


def test_collect_is_incomplete_when_one_expiry_of_a_symbol_has_no_quotes(tmp_path: Path) -> None:
    class HalfDead(Ticker):
        def option_chain(self, expiry: str):
            self.live = expiry == EXPIRY
            return super().option_chain(expiry)

    listed = (EXPIRY, "2027-01-15")
    code = snapshot.collect(lambda symbol: (HalfDead if symbol == "USO" else Ticker)(symbol, listed=listed), NOW, tmp_path, "fake",
                            log=lambda *parts: None)
    summary = summary_of(tmp_path)
    assert code == 1 and summary["errors"] == {"USO": "1 of 2 expiries without usable quotes"}
    assert [item["expiry"] for item in summary["symbols"]["USO"]] == [EXPIRY] and len(summary["symbols"]["SPY"]) == 2


def test_remeasure_computes_the_summary_again_from_the_csv_files(tmp_path: Path) -> None:
    run(tmp_path, {"GLD": {"live": False}})
    directory = tmp_path / "2026-11-12" / "203000Z"
    first = summary_of(tmp_path)
    # A summary of the first schema: no spots table, the spot only inside the items, other numbers.
    old = {key: value for key, value in first.items() if key not in ("spots", "errors")} | {"schema": 1}
    old["symbols"] = {symbol: [item | {"callSlope": 9.0}] for symbol, items in first["symbols"].items() for item in items}
    old["symbols"]["GLD"] = []
    (directory / "summary.json").write_text(json.dumps(old))
    assert snapshot.remeasure(directory, log=lambda *parts: None) == 1
    again = summary_of(tmp_path)
    assert again["remeasured"] is True and again["schema"] == 2 and again["fetchedAt"] == first["fetchedAt"]
    assert again["errors"] == {"GLD": "no spot price stored"}
    assert again["symbols"] == first["symbols"]
    assert not (directory / "summary.json.part").exists()


def test_remeasure_keeps_the_reason_of_a_symbol_it_cannot_measure(tmp_path: Path) -> None:
    run(tmp_path, {"GLD": {"live": False}, "SLV": {"failures": 3}, "USO": {"spot": None}})
    directory = tmp_path / "2026-11-12" / "203000Z"
    first = summary_of(tmp_path)
    assert snapshot.remeasure(directory, log=lambda *parts: None) == 1
    again = summary_of(tmp_path)
    # GLD has quotes without a bid and a spot in the spots table; SLV has no chain; USO has a chain but no spot.
    assert again["errors"] == {"GLD": "1 of 1 expiries without usable quotes", "SLV": "RuntimeError: throttled",
                               "USO": first["errors"]["USO"]}
    assert again["symbols"] == first["symbols"] and again["spots"] == first["spots"]
    for path in directory.glob("IWM-*.csv"):
        path.unlink()
    snapshot.remeasure(directory, log=lambda *parts: None)
    assert summary_of(tmp_path)["errors"]["IWM"] == "no chain stored" and summary_of(tmp_path)["symbols"]["IWM"] == []


def test_remeasure_needs_the_summary_of_the_run(tmp_path: Path) -> None:
    lines: list[str] = []
    assert snapshot.remeasure(tmp_path, log=lines.append) == 1
    assert lines == [f"{tmp_path} has no summary.json, so no spot prices: the run cannot be measured again"]


MODEL = {"halfSpread": {"SPY": 0.01, "USO": 0.04}, "slope": {"SPY": -0.30, "USO": -0.10}}


def _item(half_spread_pct: float, call_slope: float | None, put_slope: float | None) -> dict:
    return {"halfSpreadPct": {"atmCall": half_spread_pct, "oneSigmaCall": half_spread_pct, "put25Delta": None},
            "callSlope": call_slope, "putSlope": put_slope}


def _store(root: Path, runs: dict[str, dict[str, list[dict]]]) -> Path:
    """runs: '<day>/<run>' -> symbol -> items."""
    for key, symbols in runs.items():
        path = root / key
        path.mkdir(parents=True)
        (path / "summary.json").write_text(json.dumps({"schema": 2, "day": key.split("/")[0], "symbols": symbols}))
    return root


def test_the_report_reads_the_schema_the_snapshot_writes() -> None:
    assert calibrate.SNAPSHOT_SCHEMA == snapshot.SCHEMA


def test_day_value_is_the_mean_over_legs_and_expiries() -> None:
    value = calibrate.day_value([_item(0.4, -0.10, -0.20), _item(0.4, -0.10, -0.20), _item(1.0, -0.16, -0.35)])
    assert value == pytest.approx({"halfSpread": 0.006, "callSlope": -0.12, "putSlope": -0.25})
    assert calibrate.day_value([]) is None
    assert calibrate.day_value([_item(0.4, None, -0.20)]) is None


def test_calibrate_proposes_the_median_over_the_days(tmp_path: Path) -> None:
    days = {f"2026-11-{day:02d}/203000Z": {"SPY": [_item(spread, -0.10, -0.20)], "USO": [_item(5.0, 0.07, 0.0)]}
            for day, spread in ((11, 0.3), (12, 0.4), (13, 0.9))}
    report = calibrate.calibrate(_store(tmp_path, days), MODEL, min_days=3)
    assert report["ready"] is True and report["daysMin"] == 3 and report["skipped"] == []
    assert report["proposed"] == {"halfSpread": {"SPY": 0.004, "USO": 0.05}, "callSlope": {"SPY": -0.1, "USO": 0.07},
                                  "putSlope": {"SPY": -0.2, "USO": 0.0}}
    spy = report["symbols"]["SPY"]
    assert spy["halfSpread"] == pytest.approx({"median": 0.004, "p25": 0.0035, "p75": 0.0065})
    assert (spy["days"], spy["firstDay"], spy["lastDay"]) == (3, "2026-11-11", "2026-11-13")
    assert spy["model"] == {"halfSpread": 0.01, "slope": -0.30}
    assert "| SPY | 3 | 1.00 | 0.40 (0.35 to 0.65) | -0.30 |" in calibrate.table(report)
    assert calibrate.table(report).endswith("ready: 3 of 3 days (the symbol with the fewest days)")


def test_calibrate_is_not_ready_before_every_symbol_has_the_days(tmp_path: Path) -> None:
    days = {"2026-11-11/203000Z": {"SPY": [_item(0.3, -0.10, -0.20)], "USO": [_item(5.0, 0.07, 0.0)]},
            "2026-11-12/203000Z": {"SPY": [_item(0.5, -0.10, -0.20)], "USO": []}}
    report = calibrate.calibrate(_store(tmp_path, days), MODEL, min_days=2)
    assert report["ready"] is False and (report["daysMin"], report["daysMax"]) == (1, 2)
    assert "not ready: 1 of 2 days" in calibrate.table(report)
    empty = calibrate.calibrate(tmp_path / "missing", MODEL)
    assert empty["ready"] is False and empty["proposed"] == {"halfSpread": {}, "callSlope": {}, "putSlope": {}}
    assert "| SPY | 0 | 1.00 | no data |" in calibrate.table(empty)


def test_a_day_counts_once_with_its_latest_run_that_has_quotes(tmp_path: Path) -> None:
    days = {"2026-11-11/173000Z": {"SPY": [_item(0.2, -0.10, -0.20)], "USO": [_item(4.0, 0.07, 0.0)]},
            "2026-11-11/203000Z": {"SPY": [_item(0.6, -0.10, -0.20)], "USO": []}}
    report = calibrate.calibrate(_store(tmp_path, days), MODEL, min_days=1)
    assert report["symbols"]["SPY"]["days"] == 1 and report["proposed"]["halfSpread"] == {"SPY": 0.006, "USO": 0.04}


def test_calibrate_leaves_out_damaged_runs_and_runs_of_another_schema(tmp_path: Path) -> None:
    good = {"SPY": [_item(0.3, -0.10, -0.20)], "USO": [_item(5.0, 0.07, 0.0)]}
    store = _store(tmp_path, {f"2026-11-{day}/203000Z": good for day in (11, 12, 13, 16, 17)})
    (store / "2026-11-12/203000Z/summary.json").write_text('{"schema": 2, "day": "2026-11-12", "symb')  # cut off
    (store / "2026-11-13/203000Z/summary.json").write_text(json.dumps({"schema": 1, "day": "2026-11-13", "symbols": good}))
    (store / "2026-11-16/203000Z/summary.json").write_text(json.dumps({"schema": 2, "day": "2026-11-16"}))
    (store / "2026-11-17/203000Z/summary.json").write_text("[]")
    (store / "2026-11-18/203000Z").mkdir(parents=True)  # a run killed before its first symbol: no summary
    (store / "2026-11-19/203000Z/summary.json").mkdir(parents=True)  # not readable as a file
    _store(store, {"2026-11-20/203000Z": good})
    (store / "2026-11-20/203000Z/summary.json").write_text(json.dumps({"schema": 2, "day": 20261120, "symbols": good}))
    _store(store, {"2026-11-23/203000Z": good})
    (store / "2026-11-23/203000Z/summary.json").write_text(json.dumps({"schema": 2, "day": "yesterday", "symbols": good}))
    report = calibrate.calibrate(store, MODEL, min_days=1)
    assert report["symbols"]["SPY"]["days"] == 1 and report["ready"] is True
    reasons = [entry.split("/203000Z/summary.json: ")[1] for entry in report["skipped"]]
    assert [reason.split(":")[0] for reason in reasons] == ["JSONDecodeError", "ValueError", "KeyError", "TypeError",
                                                            "IsADirectoryError", "TypeError", "ValueError"]
    assert reasons[1] == "ValueError: schema 1, not 2" and report["skipped"][0].startswith(str(store / "2026-11-12"))
    assert calibrate.table(report).count("\nleft out: ") == 7


def test_current_model_reads_the_constants_of_the_option_model(tmp_path: Path) -> None:
    model = calibrate.current_model()
    assert set(model["halfSpread"]) == set(model["slope"]) == set(snapshot.SYMBOLS)
    assert hasattr(model["slope"]["SPY"], "call")
    days = {"2026-11-11/203000Z": {sym: [_item(0.45, -0.236, -0.293)] for sym in snapshot.SYMBOLS}}
    report = calibrate.calibrate(_store(tmp_path, days), model, min_days=1)
    spy_model = report["symbols"]["SPY"]["model"]
    assert spy_model["callSlope"] == pytest.approx(-0.236) and spy_model["putSlope"] == pytest.approx(-0.293)
    assert "| -0.236 / -0.293 |" in calibrate.table(report)

# --------------------------------------------------------------------------- multi-expiry, IBKR overlay, ingest & backfill

def test_target_expiries_picks_two_near_monthlies_plus_leaps_even_when_front_is_under_30_dte() -> None:
    listed = (
        "2026-11-20",  # 1d on 2026-11-19 (ignored)
        "2026-12-18",  # 29d on 2026-11-19 (< 30d DTE_RANGE, >= 21d NEAR_DTE_RANGE)
        "2026-12-24",  # weekly (ignored)
        "2027-01-15",  # 57d (in DTE_RANGE)
        "2027-02-19",  # 92d (3rd monthly, excluded because 2 near monthlies already chosen)
        "2027-06-18",  # 211d
        "2028-01-21",  # 428d (nearest LEAPS >= 365d)
        "2029-01-19",  # further LEAPS
    )
    assert snapshot.monthly_expiries(listed, date(2026, 11, 19)) == ["2027-01-15"]
    assert snapshot.target_expiries(listed, date(2026, 11, 19)) == ["2026-12-18", "2027-01-15", "2028-01-21"]
    # Without a >=365d LEAPS, falls back to furthest >=180d monthly.
    without_leaps = listed[:-2]
    assert snapshot.target_expiries(without_leaps, date(2026, 11, 19)) == ["2026-12-18", "2027-01-15", "2027-06-18"]


def test_vertex_option_chain_client_enforces_origin_no_redirect_loopback_and_key_scrubbing() -> None:
    import io
    import urllib.error

    seen: list = []

    class FakeResp:
        def __init__(self, body: bytes) -> None:
            self._body = body

        def read(self, limit: int = -1) -> bytes:
            return self._body if limit < 0 else self._body[:limit]

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def opener(req, timeout=20.0):
        seen.append((req.full_url, dict(req.header_items()), json.loads(req.data.decode()), timeout))
        return FakeResp(json.dumps({"json": {"snapshotId": "id-1", "created": True}}).encode())

    client = snapshot.VertexOptionChainClient("https://vertex.test/", "dfk_secret_999", opener=opener)
    assert "dfk_secret_999" not in repr(client)
    ans = client.ingest_snapshot({"underlying": "QQQ"})
    assert ans["snapshotId"] == "id-1"
    url, headers, body, _ = seen[0]
    assert url == "https://vertex.test/api/orpc/optionsChain/ingestSnapshot"
    assert headers["Origin"] == "https://vertex.test"
    assert headers["X-api-key"] == "dfk_secret_999"
    assert body == {"json": {"underlying": "QQQ"}}

    # Loopback http allowed; non-loopback http refused.
    assert snapshot.VertexOptionChainClient("http://127.0.0.1:3000", "dfk_ok", opener=opener) is not None
    with pytest.raises(ValueError, match="loopback"):
        snapshot.VertexOptionChainClient("http://example.test", "dfk_bad", opener=opener)

    # Redirect refused and API key scrubbed from error messages.
    def redirect_opener(req, timeout=20.0):
        raise urllib.error.HTTPError(req.full_url, 302, "Found dfk_secret_999", {}, io.BytesIO(b""))

    redir_client = snapshot.VertexOptionChainClient("https://vertex.test", "dfk_secret_999", opener=redirect_opener)
    with pytest.raises(snapshot.OptionChainApiError) as exc_info:
        redir_client.chain("QQQ", "2027-01-15")
    assert exc_info.value.code == "REDIRECT"
    assert "dfk_secret_999" not in str(exc_info.value)


def test_overlay_ibkr_chain_prefers_ibkr_quotes_and_keeps_yahoo_gaps() -> None:
    yahoo_quotes = snapshot.build_yahoo_quotes(rows(True), rows(False), SPOT, EXPIRY, TODAY)
    api_chain = {
        "spot": 100.5,
        "sources": [
            {"source": "quantdata", "status": "used"},
            {"source": "ibkr", "status": "used"},
            {"source": "yahoo", "status": "used"},
        ],
        "rows": [
            {
                "strike": 100.0,
                "call": {
                    "bid": 2.95,
                    "ask": 3.05,
                    "last": 3.00,
                    "volume": 900,
                    "openInterest": 5000,
                    "iv": 0.21,
                    "sources": {"quote": "ibkr", "iv": "quantdata", "openInterest": "quantdata", "delta": "quantdata"},
                },
                "put": {
                    "bid": 2.55,
                    "ask": 2.65,
                    "last": None,
                    "volume": None,
                    "openInterest": None,
                    "iv": None,
                    "sources": {"quote": "ibkr", "iv": None, "openInterest": None, "delta": None},
                },
            }
        ],
    }
    merged, spot, header_source = snapshot.overlay_ibkr_chain(yahoo_quotes, api_chain, SPOT, EXPIRY, TODAY)
    assert spot == 100.5  # the spot of the API (Quant Data or IBKR) goes before Yahoo's
    assert "ibkr" in header_source and "yahoo" in header_source
    by_key = {(q["strike"], q["right"]): q for q in merged}
    # Strike 100 call overwritten with IBKR bid/ask and Quant Data IV/OI -> source "mixed"
    assert by_key[(100.0, "call")]["bid"] == 2.95
    assert by_key[(100.0, "call")]["ask"] == 3.05
    assert by_key[(100.0, "call")]["source"] == "mixed"
    assert by_key[(100.0, "call")]["quoteSource"] == "ibkr"
    assert (by_key[(100.0, "call")]["iv"], by_key[(100.0, "call")]["openInterest"]) == (0.21, 5000)
    assert by_key[(80.0, "call")]["quoteSource"] == "yahoo"
    # Outer strike 80 call preserved from Yahoo
    assert by_key[(80.0, "call")]["source"] == "yahoo"
    # Total strikes preserved (all 41 strikes * 2 sides = 82, not truncated to IBKR 12)
    assert len(merged) == 82


def test_collect_posts_multi_expiry_snapshots_with_ibkr_fallback_and_keeps_calibrate_unchanged(tmp_path: Path) -> None:
    posted: list[dict] = []

    class FakeApiClient:
        def chain(self, symbol: str, expiry: str) -> dict:
            if symbol == "GLD":
                raise snapshot.OptionChainApiError("chain", 503, "UNAVAILABLE", "ibkr down")
            return {
                "spot": spot_of(symbol),
                "sources": [{"source": "ibkr", "status": "used"}],
                "rows": [
                    {
                        "strike": 100.0,
                        "call": {
                            "bid": 2.90,
                            "ask": 3.00,
                            "last": 2.95,
                            "volume": 100,
                            "openInterest": 500,
                            "iv": 0.20,
                            "sources": {"quote": "ibkr", "iv": None, "openInterest": None, "delta": None},
                        },
                        "put": None,
                    }
                ],
            }

        def ingest_snapshot(self, payload: dict) -> dict:
            posted.append(payload)
            return {"snapshotId": f"{payload['snapshotAt']}|{payload['underlying']}|{payload['expiry']}", "created": True}

    listed = ("2026-12-18", "2027-01-15", "2028-01-21")
    code = snapshot.collect(
        lambda symbol: Ticker(symbol, listed=listed),
        NOW,
        tmp_path,
        "fake",
        log=lambda *parts: None,
        api_client=FakeApiClient(),
    )
    assert code == 0
    # 7 symbols * 3 expiries = 21 snapshots posted
    assert len(posted) == len(snapshot.SYMBOLS) * 3
    qqq_expiries = sorted(p["expiry"] for p in posted if p["underlying"] == "QQQ")
    assert qqq_expiries == ["2026-12-18", "2027-01-15", "2028-01-21"]
    # GLD fell back to Yahoo cleanly
    gld_sources = {p["source"] for p in posted if p["underlying"] == "GLD"}
    assert gld_sources == {"yahoo"}

    # summary.json measured ONLY DTE_RANGE monthlies (2026-12-18 & 2027-01-15), never LEAPS 2028-01-21
    summary = summary_of(tmp_path)
    for symbol in snapshot.SYMBOLS:
        assert [item["expiry"] for item in summary["symbols"][symbol]] == ["2026-12-18", "2027-01-15"]
        assert summary["storedExpiries"][symbol] == ["2026-12-18", "2027-01-15", "2028-01-21"]

    # calibrate.py reports identical day counts & medians before and after --remeasure on multi-expiry store
    model = calibrate.current_model()
    before_report = calibrate.calibrate(tmp_path, model, min_days=1)
    assert before_report["daysMin"] == 1 and before_report["daysMax"] == 1
    assert snapshot.remeasure(tmp_path / "2026-11-12" / "203000Z", log=lambda *parts: None) == 0
    after_report = calibrate.calibrate(tmp_path, model, min_days=1)
    assert after_report["daysMin"] == before_report["daysMin"]
    assert after_report["proposed"] == before_report["proposed"]


def test_backfill_ingests_multi_day_csv_folders_and_parses_pandas_float_ints(tmp_path: Path) -> None:
    run_dir = tmp_path / "2026-11-11" / "203000Z"
    run_dir.mkdir(parents=True)
    (run_dir / "summary.json").write_text(json.dumps({
        "schema": 2,
        "day": "2026-11-11",
        "fetchedAt": "2026-11-11T20:30:00+00:00",
        "spots": {"QQQ": 500.0},
        "symbols": {},
    }))
    (run_dir / "QQQ-2027-01-15-calls.csv").write_text(
        "contractSymbol,lastTradeDate,strike,lastPrice,bid,ask,change,percentChange,volume,openInterest,impliedVolatility,inTheMoney\n"
        "QQQ270115C00500000,2026-11-11,500.0,12.5,12.4,12.6,0.1,0.8,42.0,1500.0,0.22,False\n"
        "QQQ270115C00510000,2026-11-11,510.0,7.1,7.0,7.2,0.0,0.0,NaN,,0.00001,False\n"
    )
    (run_dir / "QQQ-2027-01-15-puts.csv").write_text(
        "contractSymbol,lastTradeDate,strike,lastPrice,bid,ask,change,percentChange,volume,openInterest,impliedVolatility,inTheMoney\n"
        "QQQ270115P00500000,2026-11-11,500.0,10.2,10.1,10.3,-0.1,-1.0,18.0,900.0,0.23,False\n"
    )

    # Dry run needs no API client
    logs: list[str] = []
    assert snapshot.backfill(tmp_path, None, dry_run=True, log=logs.append) == 0
    assert "backfill dry-run: 1 runs, 1 snapshots" in logs[-1]

    # Without --dry-run and without client fails cleanly
    assert snapshot.backfill(tmp_path, None, dry_run=False, log=lambda *a: None) == 1

    posted: list[dict] = []

    class FakeApiClient:
        def ingest_snapshot(self, payload: dict) -> dict:
            posted.append(payload)
            return {"snapshotId": "snap-1", "created": True}

    assert snapshot.backfill(tmp_path, FakeApiClient(), log=logs.append) == 0
    assert len(posted) == 1
    p0 = posted[0]
    assert p0["underlying"] == "QQQ" and p0["expiry"] == "2027-01-15" and p0["tradingDay"] == "2026-11-11"
    by_key = {(q["strike"], q["right"]): q for q in p0["quotes"]}
    assert by_key[(500.0, "call")]["volume"] == 42
    assert by_key[(500.0, "call")]["openInterest"] == 1500
    assert by_key[(500.0, "call")]["iv"] == pytest.approx(0.22)
    # NaN volume, empty openInterest, and Yahoo placeholder IV (0.00001) map to None
    assert by_key[(510.0, "call")]["volume"] is None
    assert by_key[(510.0, "call")]["openInterest"] is None
    assert by_key[(510.0, "call")]["iv"] is None


def test_empty_leaps_does_not_abort_probe_or_drop_calibration_monthlies_and_recovers_via_ibkr(tmp_path: Path) -> None:
    class EmptyLeapsTicker(Ticker):
        def option_chain(self, expiry: str):
            if expiry == "2028-01-21":
                return MISSING
            return super().option_chain(expiry)

    posted: list[dict] = []

    class FallbackApiClient:
        def chain(self, symbol: str, expiry: str) -> dict:
            return {
                "spot": spot_of(symbol),
                "sources": [{"source": "ibkr", "status": "used"}],
                "rows": [
                    {
                        "strike": 100.0,
                        "call": {
                            "bid": 15.0,
                            "ask": 15.5,
                            "last": 15.2,
                            "volume": 50,
                            "openInterest": 200,
                            "iv": 0.22,
                            "sources": {"quote": "ibkr", "iv": "quantdata", "openInterest": "quantdata", "delta": "quantdata"},
                        },
                        "put": None,
                    }
                ],
            }

        def ingest_snapshot(self, payload: dict) -> dict:
            posted.append(payload)
            return {"snapshotId": "ok", "created": True}

    listed = ("2026-12-18", "2027-01-15", "2028-01-21")
    code = snapshot.collect(
        lambda symbol: EmptyLeapsTicker(symbol, listed=listed),
        NOW,
        tmp_path,
        "fake",
        log=lambda *parts: None,
        api_client=FallbackApiClient(),
    )
    assert code == 0
    summary = summary_of(tmp_path)
    # Calibration monthlies survived for every symbol including SPY
    for symbol in snapshot.SYMBOLS:
        assert [item["expiry"] for item in summary["symbols"][symbol]] == ["2026-12-18", "2027-01-15"]
    # LEAPS recovered via IBKR optionsChain.chain and posted to Postgres
    leaps_posts = [p for p in posted if p["expiry"] == "2028-01-21"]
    assert len(leaps_posts) == len(snapshot.SYMBOLS)


def test_retry_does_not_repeat_permanent_4xx_and_backfill_aborts_early_on_403(tmp_path: Path) -> None:
    attempts = 0

    def permanent_403():
        nonlocal attempts
        attempts += 1
        raise snapshot.OptionChainApiError("ingestSnapshot", 403, "FORBIDDEN", "read-only key")

    with pytest.raises(snapshot.OptionChainApiError):
        snapshot.retry(permanent_403)
    assert attempts == 1

    # Backfill stops on first 403 and parses hyphenated symbols (e.g. BRK-B)
    run_dir = tmp_path / "2026-11-11" / "203000Z"
    run_dir.mkdir(parents=True)
    (run_dir / "summary.json").write_text(json.dumps({
        "schema": 2,
        "day": "2026-11-11",
        "fetchedAt": "2026-11-11T20:30:00+00:00",
        "spots": {"BRK-B": 450.0, "QQQ": 500.0},
        "symbols": {},
    }))
    for sym in ("BRK-B", "QQQ"):
        (run_dir / f"{sym}-2027-01-15-calls.csv").write_text(
            "strike,bid,ask,lastPrice,volume,openInterest,impliedVolatility\n"
            "450.0,10.0,10.5,10.2,5.0,100.0,0.20\n"
        )
    calls = 0

    class ForbiddenClient:
        def ingest_snapshot(self, payload: dict) -> dict:
            nonlocal calls
            calls += 1
            assert payload["underlying"] == "BRK-B"
            raise snapshot.OptionChainApiError("ingestSnapshot", 403, "FORBIDDEN", "read-only")

    assert snapshot.backfill(tmp_path, ForbiddenClient(), log=lambda *a: None) == 1
    assert calls == 1


def test_overlay_ibkr_chain_preserves_yahoo_source_and_quantdata_header_provenance() -> None:
    base = [
        {"strike": 100.0, "right": "call", "bid": 2.0, "ask": 2.2, "last": 2.1, "volume": 10, "openInterest": None, "iv": None, "source": "yahoo"},
        {"strike": 105.0, "right": "call", "bid": 1.0, "ask": 1.1, "last": 1.05, "volume": 5, "openInterest": 50, "iv": 0.2, "source": "yahoo"},
    ]
    api_chain = {
        "spot": 100.0,
        "sources": [
            {"source": "quantdata", "status": "used"},
            {"source": "ibkr", "status": "used"},
            {"source": "yahoo", "status": "used"},
        ],
        "rows": [
            {
                "strike": 100.0,
                "call": {
                    "bid": 2.0, "ask": 2.2, "last": 2.1, "volume": 10, "openInterest": 500, "iv": 0.21,
                    "sources": {"quote": "yahoo", "iv": "yahoo", "openInterest": "yahoo", "delta": "model"},
                },
                "put": None,
            },
            {
                "strike": 105.0,
                "call": {
                    "bid": 1.02, "ask": 1.08, "last": 1.05, "volume": 5, "openInterest": 60, "iv": 0.19,
                    "sources": {"quote": "ibkr", "iv": "quantdata", "openInterest": "quantdata", "delta": "quantdata"},
                },
                "put": None,
            },
            {
                "strike": 110.0,
                "call": {
                    "bid": 0.50, "ask": 0.55, "last": 0.52, "volume": 2, "openInterest": 20, "iv": None,
                    "sources": {"quote": "ibkr", "iv": None, "openInterest": None, "delta": None},
                },
                "put": None,
            },
        ],
    }
    merged, _, header_source = snapshot.overlay_ibkr_chain(base, api_chain, 100.0, EXPIRY, TODAY)
    by_key = {(q["strike"], q["right"]): q for q in merged}
    # Yahoo-only enrichment stays "yahoo" (not "mixed")
    assert by_key[(100.0, "call")]["source"] == "yahoo"
    assert by_key[(100.0, "call")]["iv"] == pytest.approx(0.21)
    # IBKR + Quant Data row is "mixed", pure IBKR row is "ibkr", and header_source includes all 3
    assert by_key[(105.0, "call")]["source"] == "mixed"
    assert by_key[(110.0, "call")]["source"] == "ibkr"
    assert header_source == "ibkr+quantdata+yahoo"


def test_extended_universe_constants_match_forms_proxy_models() -> None:
    from strategies.qc_ports import forms as fm

    forms_etfs = tuple(symbol for symbol in fm.PROXY_MODELS if symbol not in ("KO", "PEP"))
    assert set(snapshot.FORMS_ETFS) == set(forms_etfs)
    assert len(snapshot.FORMS_ETFS) == len(forms_etfs)
    expected_baseline = {symbol: (model.half_spread_pct, model.skew) for symbol, model in fm.PROXY_MODELS.items()}
    assert calibrate.PROXY_BASELINE == expected_baseline
    assert calibrate.LEADER_DEFAULT_BASELINE == (fm.LIQUID_EQUITY.half_spread_pct, fm.LIQUID_EQUITY.skew)


def test_resolve_symbols_supports_presets_and_custom_lists() -> None:
    assert snapshot.resolve_symbols(None) == snapshot.SYMBOLS
    assert snapshot.resolve_symbols("core7") == snapshot.SYMBOLS
    assert snapshot.resolve_symbols("forms-etfs") == snapshot.FORMS_ETFS
    leaders = snapshot.resolve_symbols("leaders")
    assert "AAPL" in leaders and "BRK-B" in leaders and len(leaders) >= 90
    all_syms = snapshot.resolve_symbols("forms-all")
    assert set(snapshot.SYMBOLS) <= set(all_syms)
    assert set(snapshot.FORMS_ETFS) <= set(all_syms)
    assert set(leaders) <= set(all_syms)
    assert len(all_syms) == len(set(all_syms))
    assert snapshot.resolve_symbols(" xlk , efa, brk-b , XLK ") == ("XLK", "EFA", "BRK-B")
    for bad in ("SPY,", "bad symbol", "../etc", "observed"):
        with pytest.raises(ValueError):
            snapshot.resolve_symbols(bad)


def test_collect_and_remeasure_support_extended_symbols(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="empty"):
        snapshot.collect(lambda _: None, NOW, tmp_path, "fake", log=lambda *_: None, symbols=())
    target = ("XLK", "TLT")
    tickers = {
        "SPY": Ticker("SPY", spot=SPOT, stamp=FRESH),
        "XLK": Ticker("XLK", spot=SPOT + 0.2, stamp=FRESH),
        "TLT": Ticker("TLT", spot=SPOT + 0.3, stamp=FRESH),
    }
    rc = snapshot.collect(tickers.__getitem__, NOW, tmp_path, "fake", log=lambda *_: None, symbols=target)
    assert rc == 0
    run_dir = next(tmp_path.glob("*/*"))
    summary = json.loads((run_dir / "summary.json").read_text())
    assert list(summary["symbols"]) == list(target)
    assert "SPY" not in summary["symbols"]
    assert summary["spots"] == {"XLK": SPOT + 0.2, "TLT": SPOT + 0.3}
    # Remeasure infers the stored non-Core-7 symbols automatically from summary.json, and honors explicit override.
    assert snapshot.remeasure(run_dir, log=lambda *_: None) == 0
    rem = json.loads((run_dir / "summary.json").read_text())
    assert rem["remeasured"] is True and list(rem["symbols"]) == list(target)
    assert snapshot.remeasure(run_dir, log=lambda *_: None, symbols=("XLK",)) == 0
    rem_one = json.loads((run_dir / "summary.json").read_text())
    assert list(rem_one["symbols"]) == ["XLK"]


def test_collect_marks_missing_dte_range_and_remeasure_separates_prefixed_symbols(tmp_path: Path) -> None:
    far_only = "2027-12-17"
    tickers = {
        "SPY": Ticker("SPY", spot=SPOT, stamp=FRESH),
        "BRK": Ticker("BRK", spot=SPOT + 0.1, stamp=FRESH, listed=(EXPIRY,)),
        "BRK-B": Ticker("BRK-B", spot=SPOT + 0.2, stamp=FRESH, listed=(far_only,)),
    }
    rc = snapshot.collect(tickers.__getitem__, NOW, tmp_path, "fake", log=lambda *_: None, symbols=("BRK", "BRK-B"))
    assert rc == 1
    run_dir = next(tmp_path.glob("*/*"))
    summary = json.loads((run_dir / "summary.json").read_text())
    assert summary["errors"]["BRK-B"] == "no DTE-range monthly chain stored"
    assert "BRK" not in summary["errors"]
    assert snapshot.remeasure(run_dir, log=lambda *_: None) == 1
    rem = json.loads((run_dir / "summary.json").read_text())
    assert rem["storedExpiries"]["BRK"] == [EXPIRY]
    assert rem["storedExpiries"]["BRK-B"] == [far_only]
    assert rem["errors"]["BRK-B"] == "no DTE-range monthly chain stored"


def test_calibrate_model_for_extended_and_observed_universes(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="requires --store"):
        calibrate.model_for("observed")
    empty_obs = calibrate.calibrate(tmp_path, calibrate.model_for("observed", tmp_path), min_days=2)
    assert empty_obs["ready"] is False and empty_obs["daysMin"] == 0 and empty_obs["symbols"] == {}

    forms_model = calibrate.model_for("forms-etfs")
    assert set(forms_model["halfSpread"]) == set(snapshot.FORMS_ETFS)
    assert forms_model["halfSpread"]["XLK"] == 0.02 and forms_model["slope"]["XLK"] == -0.25
    assert forms_model["halfSpread"]["TLT"] == 0.02 and forms_model["slope"]["TLT"] == 0.0
    leaders_model = calibrate.model_for("leaders")
    assert leaders_model["halfSpread"]["AAPL"] == 0.02 and leaders_model["halfSpread"]["KO"] == 0.03
    custom = calibrate.model_for("XLK,ZZZZ")
    assert custom["halfSpread"] == {"XLK": 0.02, "ZZZZ": None}
    assert custom["slope"] == {"XLK": -0.25, "ZZZZ": None}
    # Write two days of snapshots for XLK and an unknown symbol ZZZZ and calibrate observed symbols.
    for day, hs in (("2026-11-12", 0.6), ("2026-11-13", 0.8)):
        folder = tmp_path / day / "193000Z"
        folder.mkdir(parents=True)
        (folder / "summary.json").write_text(json.dumps({
            "schema": snapshot.SCHEMA,
            "day": day,
            "symbols": {
                "XLK": [{"halfSpreadPct": {"atmCall": hs}, "callSlope": -0.08, "putSlope": -0.22}],
                "ZZZZ": [{"halfSpreadPct": {"atmCall": 1.2}, "callSlope": -0.05, "putSlope": -0.18}],
            },
        }))
    obs_model = calibrate.model_for("observed", tmp_path)
    assert set(obs_model["halfSpread"]) == {"XLK", "ZZZZ"}
    report = calibrate.calibrate(tmp_path, obs_model, min_days=2)
    assert report["ready"] is True
    assert report["proposed"]["halfSpread"] == {"XLK": 0.007, "ZZZZ": 0.012}
    rendered = calibrate.table(report)
    assert "| XLK | 2 | 2.00 |" in rendered
    assert "| ZZZZ | 2 | n/a |" in rendered


def test_collect_paces_symbols_when_symbol_delay_is_set(tmp_path: Path) -> None:
    tickers = {
        sym: Ticker(sym, spot=SPOT + i * 0.1, stamp=FRESH)
        for i, sym in enumerate(("SPY", "XLK", "TLT", "EFA"))
    }
    sleeps: list[float] = []
    rc = snapshot.collect(
        tickers.__getitem__,
        NOW,
        tmp_path,
        "fake",
        log=lambda *_: None,
        symbols=("XLK", "TLT", "EFA"),
        symbol_delay_s=0.5,
        sleep=sleeps.append,
    )
    assert rc == 0
    assert sleeps == [0.5, 0.5]

    sleeps.clear()
    rc_zero = snapshot.collect(
        tickers.__getitem__,
        NOW + timedelta(seconds=10),
        tmp_path,
        "fake",
        log=lambda *_: None,
        symbols=("XLK", "TLT"),
        symbol_delay_s=0.0,
        sleep=sleeps.append,
    )
    assert rc_zero == 0
    assert sleeps == []

    for bad in (-0.1, math.nan, math.inf):
        with pytest.raises(ValueError, match="symbol_delay_s"):
            snapshot.collect(
                tickers.__getitem__,
                NOW + timedelta(seconds=20),
                tmp_path,
                "fake",
                log=lambda *_: None,
                symbols=("XLK",),
                symbol_delay_s=bad,
                sleep=sleeps.append,
            )


def test_collect_allocates_distinct_run_dirs_on_same_second_collision(tmp_path: Path) -> None:
    tickers = {
        sym: Ticker(sym, spot=SPOT + i * 0.1, stamp=FRESH)
        for i, sym in enumerate(("SPY", "XLK", "AAPL"))
    }
    ingested: list[dict] = []

    class FakeApiClient:
        def chain(self, symbol: str, expiry: str) -> dict:
            return {"rows": []}

        def ingest_snapshot(self, payload: dict) -> dict:
            ingested.append(payload)
            return {"snapshotId": f"{payload['underlying']}-{payload['expiry']}", "created": True}

    client = FakeApiClient()
    rc1 = snapshot.collect(
        tickers.__getitem__, NOW, tmp_path, "fake", log=lambda *_: None,
        api_client=client, use_ibkr=False, symbols=("XLK",),
    )
    rc2 = snapshot.collect(
        tickers.__getitem__, NOW, tmp_path, "fake", log=lambda *_: None,
        api_client=client, use_ibkr=False, symbols=("AAPL",),
    )
    assert rc1 == 0 and rc2 == 0
    run_dirs = sorted(p.name for p in (tmp_path / "2026-11-12").iterdir() if p.is_dir())
    assert run_dirs == ["203000Z", "203001Z"]
    first = json.loads((tmp_path / "2026-11-12" / "203000Z" / "summary.json").read_text())
    second = json.loads((tmp_path / "2026-11-12" / "203001Z" / "summary.json").read_text())
    assert list(first["symbols"]) == ["XLK"]
    assert list(second["symbols"]) == ["AAPL"]
    assert second["fetchedAt"] == (NOW + timedelta(seconds=1)).isoformat(timespec="seconds")
    by_sym = {item["underlying"]: item["snapshotAt"] for item in ingested}
    assert by_sym == {"XLK": "2026-11-12T20:30:00Z", "AAPL": "2026-11-12T20:30:01Z"}
    report = calibrate.calibrate(tmp_path, calibrate.model_for("XLK,AAPL"), min_days=1)
    assert report["ready"] is True
    assert report["symbols"]["XLK"]["days"] == 1 and report["symbols"]["AAPL"]["days"] == 1


def test_calibrate_cli_check_ready_exit_codes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    day_dir = tmp_path / "2026-11-12" / "193000Z"
    day_dir.mkdir(parents=True)
    (day_dir / "summary.json").write_text(json.dumps({
        "schema": snapshot.SCHEMA,
        "day": "2026-11-12",
        "symbols": {
            "XLK": [{"halfSpreadPct": {"atmCall": 0.8}, "callSlope": -0.09, "putSlope": -0.21}],
        },
    }))
    # Default behavior without --check-ready keeps returning 0 even when not ready.
    monkeypatch.setattr(
        "sys.argv",
        ["calibrate.py", "--store", str(tmp_path), "--symbols", "XLK", "--min-days", "2"],
    )
    assert calibrate.main() == 0

    out_not_ready = tmp_path / "out-not-ready.json"
    monkeypatch.setattr(
        "sys.argv",
        [
            "calibrate.py",
            "--store",
            str(tmp_path),
            "--symbols",
            "XLK",
            "--min-days",
            "2",
            "--out",
            str(out_not_ready),
            "--check-ready",
        ],
    )
    assert calibrate.main() == 3
    assert json.loads(out_not_ready.read_text())["ready"] is False

    out_ready = tmp_path / "out-ready.json"
    monkeypatch.setattr(
        "sys.argv",
        [
            "calibrate.py",
            "--store",
            str(tmp_path),
            "--symbols",
            "XLK",
            "--min-days",
            "1",
            "--out",
            str(out_ready),
            "--check-ready",
        ],
    )
    assert calibrate.main() == 0
    assert json.loads(out_ready.read_text())["ready"] is True


def test_symbol_delay_parser_and_run_dir_exhaustion(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import argparse

    assert snapshot._non_negative_float("0") == 0.0
    assert snapshot._non_negative_float("0.5") == 0.5
    for bad in ("-0.1", "nan", "inf", "abc"):
        with pytest.raises(argparse.ArgumentTypeError):
            snapshot._non_negative_float(bad)

    monkeypatch.setattr("sys.argv", ["snapshot.py", "--store", str(tmp_path), "--symbol-delay", "-1"])
    with pytest.raises(SystemExit) as exc:
        snapshot.main()
    assert exc.value.code == 2

    # Non-UTC ZoneInfo input preserves exact UTC equality for run_now and directory name.
    ny_now = datetime(2026, 11, 12, 15, 30, 0, tzinfo=snapshot.NEW_YORK)
    out_ny, run_ny = snapshot._allocate_run_dir(tmp_path, date(2026, 11, 12), ny_now)
    assert out_ny.name == "203000Z"
    assert run_ny.tzinfo == snapshot.NEW_YORK
    assert run_ny.astimezone(UTC) == datetime(2026, 11, 12, 20, 30, 0, tzinfo=UTC)

    # Full 60-slot exhaustion raises FileExistsError.
    for offset in range(1, snapshot._MAX_RUN_DIR_ATTEMPTS):
        (tmp_path / "2026-11-12" / f"2030{offset:02d}Z").mkdir(parents=True)
    with pytest.raises(FileExistsError):
        snapshot._allocate_run_dir(tmp_path, date(2026, 11, 12), ny_now)

    # Exhaustion at UTC midnight boundary stops instead of wrapping to 000000Z.
    late = datetime(2026, 11, 12, 23, 59, 59, tzinfo=UTC)
    (tmp_path / "2026-11-12" / "235959Z").mkdir(parents=True)
    with pytest.raises(FileExistsError):
        snapshot._allocate_run_dir(tmp_path, date(2026, 11, 12), late)
@pytest.mark.parametrize(
    "spot, forward, strikes",
    [
        (12.07, 12.13, (10, 11, 12, 13, 14, 15)),            # $1 strikes on $12 stock (F)
        (55.17, 55.62, (40, 45, 50, 55, 60, 65, 70)),        # $5 strikes on $55 stock (INTC Feb)
        (204.28, 205.45, (180, 190, 195, 200, 210, 220, 230)),  # $10 strikes on $204 stock (RTX)
    ],
)
def test_measure_and_parity_iv_support_coarse_equity_strike_grids(
    spot: float, forward: float, strikes: tuple[float, ...]
) -> None:
    """Coarse OCC equity strike grids scale parity/ATM windows from listed strike spacing while rejecting dead ATM gaps."""
    calls = flat_quotes(True, strikes, forward)
    puts = flat_quotes(False, strikes, forward)
    # Pass single-pass iterators (like pandas DataFrame.itertuples()) to prove no double-consumption bug.
    item = snapshot.measure(iter(calls), iter(puts), spot, EXPIRY, TODAY)
    assert item is not None
    assert item["forward"] == pytest.approx(forward, rel=1e-3)
    assert snapshot.parity_forward(iter(calls), iter(puts), spot, DISCOUNT) == pytest.approx(forward, rel=1e-3)
    call_iv, put_iv = snapshot._parity_iv_maps(iter(calls), iter(puts), spot, EXPIRY, TODAY)
    assert len(call_iv) >= 3 and len(put_iv) >= 3


def test_dense_grid_dead_atm_quotes_do_not_inflate_strike_step() -> None:
    """Dead ATM quotes on a dense $1 chain must NOT widen the strike step to accept a 3% away quote."""
    live_strikes = (95, 96, 103, 104, 105)
    all_strikes = range(90, 111)
    calls = [
        SimpleNamespace(
            strike=float(k),
            bid=(0.99 * p if k in live_strikes else 0.0),
            ask=1.01 * p,
        )
        for k in all_strikes
        for p in [DISCOUNT * snapshot.black(FORWARD, float(k), T, 0.25, True)]
    ]
    puts = [
        SimpleNamespace(
            strike=float(k),
            bid=(0.99 * p if k in live_strikes else 0.0),
            ask=1.01 * p,
        )
        for k in all_strikes
        for p in [DISCOUNT * snapshot.black(FORWARD, float(k), T, 0.25, False)]
    ]
    assert snapshot.strike_step_pct(calls, puts, SPOT) == pytest.approx(0.01)
    assert snapshot.atm_tolerance_for(calls, puts, SPOT) == pytest.approx(snapshot.ATM_TOLERANCE)
    assert snapshot.measure(calls, puts, SPOT, EXPIRY, TODAY) is None


def test_leaders_preset_uses_bny_after_bk_ticker_rename() -> None:
    leaders = snapshot.resolve_symbols("leaders")
    assert "BNY" in leaders and "BK" not in leaders


def test_min_measured_ratio_allows_thin_quotes_but_fails_hard_errors_and_low_coverage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import argparse

    assert snapshot._unit_ratio("0.90") == pytest.approx(0.90)
    assert snapshot._unit_ratio("1.0") == pytest.approx(1.0)
    for bad in ("0", "-0.1", "1.01", "nan", "inf", "abc"):
        with pytest.raises(argparse.ArgumentTypeError):
            snapshot._unit_ratio(bad)

    with pytest.raises(ValueError, match="min_measured_ratio"):
        snapshot.collect(lambda _: None, NOW, tmp_path, "fake", log=lambda *_: None, min_measured_ratio=0.0)

    monkeypatch.setattr("sys.argv", ["snapshot.py", "--store", str(tmp_path), "--min-measured-ratio", "0"])
    with pytest.raises(SystemExit) as exc:
        snapshot.main()
    assert exc.value.code == 2

    class HalfDead(Ticker):
        def option_chain(self, expiry: str):
            self.live = expiry == EXPIRY
            return super().option_chain(expiry)

    listed = (EXPIRY, "2027-01-15")
    # 1. Partial thin expiry (1 of 2 expiries thin, 0 hard errors, 100% symbols have >=1 expiry): exits 0 under 0.90.
    d1 = tmp_path / "partial-thin"
    logs: list[str] = []
    rc_ok = snapshot.collect(
        lambda s: (HalfDead if s == "SPG" else Ticker)(s, spot=SPOT, listed=listed),
        NOW, d1, "fake",
        log=lambda *parts: logs.append(" ".join(map(str, parts))),
        symbols=("AAPL", "MSFT", "SPG"),
        min_measured_ratio=0.90,
    )
    assert rc_ok == 0
    s1 = json.loads((next(d1.glob("*/*")) / "summary.json").read_text())
    assert s1["complete"] is False
    assert s1["errors"] == {"SPG": "1 of 2 expiries without usable quotes"}
    assert any("coverage: 3/3 symbols measured" in line and "0 hard errors" in line for line in logs)

    # 2. Hard error (missing expiry / broken ticker) ALWAYS exits 1 even when measured ratio >= floor.
    d2 = tmp_path / "hard-err"
    rc_hard = snapshot.collect(
        lambda s: Ticker(s, spot=SPOT, listed=() if s == "DEAD" else (EXPIRY,)),
        NOW, d2, "fake",
        log=lambda *_: None,
        symbols=("AAPL", "MSFT", "NVDA", "GOOGL", "META", "AMZN", "AVGO", "JPM", "V", "DEAD"),
        min_measured_ratio=0.90,
    )
    assert rc_hard == 1

    # 3. Thin quotes dropping measured ratio below floor exits 1.
    d3 = tmp_path / "below-floor"
    rc_low = snapshot.collect(
        lambda s: Ticker(s, spot=SPOT, live=(s != "THIN"), listed=(EXPIRY,)),
        NOW, d3, "fake",
        log=lambda *_: None,
        symbols=("AAPL", "MSFT", "THIN"),
        min_measured_ratio=0.90,
    )
    assert rc_low == 1

    # 4. Ingest failure is a hard error and always exits 1 even when all symbols measured.
    class FailingIngest:
        def chain(self, symbol: str, expiry: str) -> dict:
            return {"rows": []}

        def ingest_snapshot(self, payload: dict) -> dict:
            raise snapshot.OptionChainApiError("ingestSnapshot", 500, "db down")

    d4 = tmp_path / "ingest-err"
    rc_ingest = snapshot.collect(
        lambda s: Ticker(s, spot=SPOT, listed=(EXPIRY,)),
        NOW, d4, "fake",
        log=lambda *_: None,
        api_client=FailingIngest(),
        use_ibkr=False,
        symbols=("AAPL", "MSFT"),
        min_measured_ratio=0.50,
    )
    assert rc_ingest == 1


def test_collect_one_sided_thin_chain_in_extended_mode_vs_strict_and_probe(tmp_path: Path) -> None:
    """Extended-universe mode keeps one-sided thin chains (e.g. FXB 0 calls, 3 puts) as soft quote gaps
    so CSVs, other expiries, and Postgres ingest succeed, while strict mode, SPY probe, and two-sided
    empty chains still fail closed."""
    far_expiry = "2027-03-19"
    full_chain = SimpleNamespace(calls=Frame(rows(True)), puts=Frame(rows(False)))

    class OneSidedTicker(Ticker):
        def __init__(self, symbol: str, one_sided_chain) -> None:
            super().__init__(symbol, spot=SPOT, listed=(EXPIRY, far_expiry))
            self._one_sided = one_sided_chain

        def option_chain(self, expiry: str):
            if expiry == EXPIRY:
                return self._one_sided
            return full_chain

    ingested: list[tuple[str, str, int]] = []

    class RecordingApi:
        def chain(self, symbol: str, expiry: str) -> dict:
            return {"rows": []}

        def ingest_snapshot(self, payload: dict) -> dict:
            ingested.append((payload["underlying"], payload["expiry"], len(payload["quotes"])))
            return {"ok": True}

    # 1. Extended mode (min_measured_ratio < 1.0): NO_CALLS and NO_PUTS on non-probe symbols stay soft quote gaps,
    # preserve all expiries' CSVs + spot + Postgres ingest, and exit 0 when ratio >= floor.
    d1 = tmp_path / "extended-one-sided"
    rc = snapshot.collect(
        lambda s: (
            OneSidedTicker(s, NO_CALLS)
            if s == "FXB"
            else OneSidedTicker(s, NO_PUTS)
            if s == "THINP"
            else Ticker(s, spot=SPOT, listed=(EXPIRY,))
        ),
        NOW, d1, "fake",
        log=lambda *_: None,
        api_client=RecordingApi(),
        use_ibkr=False,
        symbols=("TLT", "IEF", "XLF", "XLK", "XLE", "XLI", "FXB", "THINP"),
        min_measured_ratio=0.75,
    )
    assert rc == 0
    s1 = summary_of(d1)
    assert s1["complete"] is False
    assert s1["errors"] == {
        "FXB": "1 of 1 expiries without usable quotes",
        "THINP": "1 of 1 expiries without usable quotes",
    }
    assert s1["spots"]["FXB"] == SPOT and s1["spots"]["THINP"] == SPOT
    assert s1["storedExpiries"]["FXB"] == [EXPIRY, far_expiry]
    assert s1["storedExpiries"]["THINP"] == [EXPIRY, far_expiry]
    # Because far_expiry (127 DTE) is a stored NEAR_DTE_RANGE monthly, fallback measures it while keeping the soft error.
    assert [item["expiry"] for item in s1["symbols"]["FXB"]] == [far_expiry]
    assert [item["expiry"] for item in s1["symbols"]["THINP"]] == [far_expiry]
    run_dir = d1 / "2026-11-12" / "203000Z"
    assert (run_dir / f"FXB-{EXPIRY}-calls.csv").is_file()
    assert (run_dir / f"FXB-{EXPIRY}-puts.csv").is_file()
    assert (run_dir / f"FXB-{far_expiry}-calls.csv").is_file()
    assert ("FXB", EXPIRY, len(NO_CALLS.puts)) in ingested
    assert ("FXB", far_expiry, len(full_chain.calls) + len(full_chain.puts)) in ingested
    assert ("THINP", EXPIRY, len(NO_PUTS.calls)) in ingested
    # Round-trip remeasure handles header-only calls/puts CSVs cleanly.
    assert snapshot.remeasure(run_dir, log=lambda *_: None) == 1
    s1_re = summary_of(d1)
    assert s1_re["storedExpiries"]["FXB"] == [EXPIRY, far_expiry]
    assert s1_re["errors"]["FXB"] == "1 of 1 expiries without usable quotes"

    # 2. Extended mode still treats truly empty (0 calls AND 0 puts) or None frames as hard errors -> exit 1.
    for bad_chain, name in ((EMPTY, "both-empty"), (MISSING, "none-frames")):
        d_bad = tmp_path / name
        rc_bad = snapshot.collect(
            lambda s, ch=bad_chain: (
                Ticker(s, spot=SPOT, listed=(EXPIRY,), chain=ch)
                if s == "FXB"
                else Ticker(s, spot=SPOT, listed=(EXPIRY,))
            ),
            NOW, d_bad, "fake",
            log=lambda *_: None,
            symbols=("TLT", "IEF", "XLF", "FXB"),
            min_measured_ratio=0.75,
        )
        assert rc_bad == 1
        assert "empty chain" in summary_of(d_bad)["errors"]["FXB"]

    # 3. Strict mode (min_measured_ratio == 1.0) still rejects one-sided chains as empty-chain errors.
    d_strict = tmp_path / "strict-one-sided"
    rc_strict = snapshot.collect(
        lambda s: (
            OneSidedTicker(s, NO_CALLS) if s == "FXB" else Ticker(s, spot=SPOT, listed=(EXPIRY,))
        ),
        NOW, d_strict, "fake",
        log=lambda *_: None,
        symbols=("TLT", "FXB"),
        min_measured_ratio=1.0,
    )
    assert rc_strict == 1
    assert "empty chain" in summary_of(d_strict)["errors"]["FXB"]

    # 4. SPY probe always rejects one-sided chains even when min_measured_ratio < 1.0.
    d_probe = tmp_path / "probe-one-sided"
    with pytest.raises(RuntimeError, match="empty chain"):
        snapshot.collect(
            lambda s: Ticker(s, spot=SPOT, listed=(EXPIRY,), chain=NO_CALLS if s == "SPY" else None),
            NOW, d_probe, "fake",
            log=lambda *_: None,
            symbols=("TLT", "IEF"),
            min_measured_ratio=0.75,
        )


def test_calibrate_emits_partial_for_symbols_with_measured_spread_and_missing_wing_slopes(tmp_path: Path) -> None:
    """Symbols with measured half-spreads but incomplete wing slopes stay 0 complete days in `symbols`/`proposed`
    (keeping --check-ready strict) while exposing per-metric medians in `partial` for downstream studies."""
    days = {
        "2026-12-07/200000Z": {
            "SPY": [_item(0.4, -0.20, -0.30)],
            "DBC": [_item(20.0, -0.22, None)],
            "F": [_item(5.0, None, -0.06)],
            "CORN": [_item(50.0, None, None)],
            "FXB": [],
        },
        "2026-12-08/200000Z": {
            "SPY": [_item(0.6, -0.24, -0.28)],
            "DBC": [_item(24.0, -0.26, None)],
            "F": [_item(7.0, -0.02, None)],
            "CORN": [],
            "FXB": [],
        },
    }
    model = calibrate.model_for("SPY,DBC,F,CORN,FXB")
    report = calibrate.calibrate(_store(tmp_path, days), model, min_days=2)
    assert report["ready"] is False
    assert report["daysMin"] == 0
    assert report["symbols"]["SPY"]["days"] == 2
    assert report["symbols"]["DBC"]["days"] == 0
    assert report["symbols"]["F"]["days"] == 0
    assert report["symbols"]["CORN"]["days"] == 0
    assert list(report["proposed"]["halfSpread"]) == ["SPY"]
    assert set(report["partial"]) == {"DBC", "F", "CORN"}
    assert report["partial"]["DBC"] == {
        "halfSpreadDays": 2, "halfSpread": 0.22,
        "callSlopeDays": 2, "callSlope": -0.24,
        "putSlopeDays": 0, "putSlope": None,
    }
    assert report["partial"]["F"] == {
        "halfSpreadDays": 2, "halfSpread": 0.06,
        "callSlopeDays": 1, "callSlope": -0.02,
        "putSlopeDays": 1, "putSlope": -0.06,
    }
    assert report["partial"]["CORN"] == {
        "halfSpreadDays": 1, "halfSpread": 0.5,
        "callSlopeDays": 0, "callSlope": None,
        "putSlopeDays": 0, "putSlope": None,
    }
    assert "FXB" not in report["partial"]
    assert "SPY" not in report["partial"]


def test_calibration_expiries_falls_back_to_near_monthly_only_on_cycle_gap() -> None:
    """When a CBOE quarterly-cycle stock lists no monthly inside DTE_RANGE (30-75 DTE) during OpEx week,
    calibration_expiries falls back to the single nearest 21-29 DTE monthly without changing DTE_RANGE."""
    assert snapshot.DTE_RANGE == (30, 75)
    gap_thu = date(2026, 12, 17)
    gap_fri = date(2026, 12, 18)
    cycle3 = ("2026-12-18", "2027-01-15", "2027-03-19", "2027-12-17")
    consecutive = ("2026-12-18", "2027-01-15", "2027-02-19", "2027-12-17")

    assert snapshot.monthly_expiries(cycle3, gap_thu) == []
    assert snapshot.calibration_expiries(cycle3, gap_thu) == ["2027-01-15"]  # 29 DTE
    assert snapshot.calibration_expiries(cycle3, gap_fri) == ["2027-01-15"]  # 28 DTE
    # Consecutive-monthly listings keep DTE_RANGE only (never add the 29 DTE expiry).
    assert snapshot.calibration_expiries(consecutive, gap_thu) == ["2027-02-19"]
    # Holiday-shifted Thursday third-week monthly (Juneteenth 2027-06-18 -> Thu 2027-06-17, 27 DTE).
    holiday_cycle = ("2027-05-21", "2027-06-17", "2027-08-20", "2028-01-21")
    assert snapshot.calibration_expiries(holiday_cycle, date(2027, 5, 21)) == ["2027-06-17"]
    # Expiries outside [21, 75] DTE (front 1 DTE, quarterly 92 DTE, LEAPS 365 DTE) do not trigger fallback.
    no_near = ("2026-12-18", "2027-03-19", "2027-12-17")
    assert snapshot.calibration_expiries(no_near, gap_thu) == []


def test_collect_and_remeasure_handle_cboe_cycle_gap_and_keep_fetch_errors_strict(tmp_path: Path) -> None:
    """On a quarterly-cycle OpEx-week gap day (2026-12-17), Cycle-3 stocks measure their stored 29-DTE
    monthly instead of triggering hard errors. A far-only chain is a soft gap in extended mode (step 2b)
    and a hard error in strict mode; a failed DTE-range fetch still fails closed in both."""
    gap_now = datetime(2026, 12, 17, 16, 15, tzinfo=UTC)  # Thu 11:15 EST
    gap_fresh = gap_now - timedelta(minutes=10)
    consecutive = ("2026-12-18", "2027-01-15", "2027-02-19", "2027-12-17")
    cycle3 = ("2026-12-18", "2027-01-15", "2027-03-19", "2028-01-21")

    def make_rows(call: bool, expiry: str, *, live: bool = True) -> list:
        dte = (date.fromisoformat(expiry) - date(2026, 12, 17)).days
        t = dte / 365
        df = math.exp(-snapshot.RATE * t)
        out = []
        for strike in range(80, 121):
            price = df * snapshot.black(FORWARD, float(strike), t, ATM_IV, call)
            out.append(SimpleNamespace(
                strike=float(strike),
                bid=price * 0.99 if live else 0.0,
                ask=price * 1.01,
                lastTradeDate=gap_fresh,
            ))
        return out

    class GapTicker(Ticker):
        def __init__(self, symbol: str, listed: tuple[str, ...], *, live: bool = True, fail_expiry: str | None = None) -> None:
            super().__init__(symbol, stamp=gap_fresh, live=live, listed=listed, spot=SPOT)
            self._fail_expiry = fail_expiry

        def option_chain(self, expiry: str):
            if expiry == self._fail_expiry:
                return EMPTY
            return SimpleNamespace(
                calls=Frame(make_rows(True, expiry, live=self.live)),
                puts=Frame(make_rows(False, expiry, live=self.live)),
            )

    # 1. Cycle-3 gap + soft thin quote passes extended-universe coverage floor with 0 hard errors.
    d1 = tmp_path / "cycle-gap-ok"
    logs: list[str] = []
    tickers = {
        "SPY": GapTicker("SPY", consecutive),
        "AAPL": GapTicker("AAPL", consecutive),
        "BNY": GapTicker("BNY", cycle3),
        "TGT": GapTicker("TGT", cycle3),
        "THIN": GapTicker("THIN", cycle3, live=False),
    }
    rc = snapshot.collect(
        tickers.__getitem__,
        gap_now,
        d1,
        "fake",
        log=lambda *parts: logs.append(" ".join(map(str, parts))),
        symbols=("AAPL", "BNY", "TGT", "THIN"),
        min_measured_ratio=0.75,
    )
    assert rc == 0
    run_dir = d1 / "2026-12-17" / "161500Z"
    s1 = json.loads((run_dir / "summary.json").read_text())
    assert [item["expiry"] for item in s1["symbols"]["AAPL"]] == ["2027-02-19"]
    assert [(item["expiry"], item["dte"]) for item in s1["symbols"]["BNY"]] == [("2027-01-15", 29)]
    assert [(item["expiry"], item["dte"]) for item in s1["symbols"]["TGT"]] == [("2027-01-15", 29)]
    assert s1["storedExpiries"]["BNY"] == ["2027-01-15", "2027-03-19", "2028-01-21"]
    assert s1["errors"] == {"THIN": "1 of 1 expiries without usable quotes"}
    assert any("coverage: 3/4 symbols measured (75.0%, floor 75.0%), 0 hard errors" in line for line in logs)

    # Remeasure matches collect() identically on the cycle-gap run directory.
    assert snapshot.remeasure(run_dir, log=lambda *_: None) == 1
    s1_re = json.loads((run_dir / "summary.json").read_text())
    assert s1_re["symbols"] == s1["symbols"]
    assert s1_re["errors"] == s1["errors"]

    # 2. Failed fetch of a listed DTE_RANGE expiry (2027-02-19) is NOT masked by a 29-DTE expiry.
    d2 = tmp_path / "failed-dte-range"
    bad_tickers = {
        "SPY": GapTicker("SPY", consecutive),
        "AAPL": GapTicker("AAPL", consecutive),
        "BROKEN": GapTicker("BROKEN", consecutive, fail_expiry="2027-02-19"),
    }
    rc_bad = snapshot.collect(
        bad_tickers.__getitem__,
        gap_now,
        d2,
        "fake",
        log=lambda *_: None,
        symbols=("AAPL", "BROKEN"),
        min_measured_ratio=0.50,
    )
    assert rc_bad == 1
    s2 = json.loads((d2 / "2026-12-17" / "161500Z" / "summary.json").read_text())
    assert "empty chain for 2027-02-19" in s2["errors"]["BROKEN"]

    # 2b. Extended mode, same far-only chain: the missing 30-75 DTE monthly is a soft gap (0 hard
    # errors) and the run exits 0; the summary keeps the far-only message.
    d2b = tmp_path / "far-only-extended"
    logs_far: list[str] = []
    rc_far_ext = snapshot.collect(
        lambda symbol: GapTicker(symbol, ("2027-03-19", "2028-01-21") if symbol == "FARONLY" else consecutive),
        gap_now,
        d2b,
        "fake",
        log=lambda *parts: logs_far.append(" ".join(map(str, parts))),
        symbols=("AAPL", "FARONLY"),
        min_measured_ratio=0.50,
    )
    assert rc_far_ext == 0
    s2b = json.loads((d2b / "2026-12-17" / "161500Z" / "summary.json").read_text())
    assert s2b["errors"]["FARONLY"] == "no DTE-range monthly chain stored"
    assert any("coverage: 1/2 symbols measured (50.0%, floor 50.0%), 0 hard errors" in line for line in logs_far)

    # 3. Strict mode keeps a ticker with only far expiries (92 DTE + LEAPS, no 21-75 DTE monthly) a
    # hard error; extended mode (2b) reports the same chain as a soft gap.
    d3 = tmp_path / "far-only"
    far_tickers = {
        "SPY": GapTicker("SPY", consecutive),
        "AAPL": GapTicker("AAPL", consecutive),
        "FARONLY": GapTicker("FARONLY", ("2027-03-19", "2028-01-21")),
    }
    rc_far = snapshot.collect(
        far_tickers.__getitem__,
        gap_now,
        d3,
        "fake",
        log=lambda *_: None,
        symbols=("AAPL", "FARONLY"),
        min_measured_ratio=1.0,
    )
    assert rc_far == 1
    s3 = json.loads((d3 / "2026-12-17" / "161500Z" / "summary.json").read_text())
    assert s3["errors"]["FARONLY"] == "no DTE-range monthly chain stored"
    # AAPL measured its 29-DTE monthly in that same run, so the failure names only the far-only chain.
    assert [item["expiry"] for item in s3["symbols"]["AAPL"]] == ["2027-02-19"]
    assert s3["symbols"]["FARONLY"] == []


def test_measure_records_the_parity_misfit_of_a_thin_chain() -> None:
    """Thin far LEAPS chains print stale mids (calls about 10% low, puts about 10% high): the parity misfit
    is recorded on the item so a failed expiry names its cause, and the solved quotes still measure."""
    def thin(call: bool) -> list:
        out = []
        for strike in (90.0, 95.0, 100.0, 105.0, 110.0):
            price = DISCOUNT * snapshot.black(FORWARD, strike, T, ATM_IV, call)
            skew = 0.90 if call else 1.10
            out.append(SimpleNamespace(strike=strike, bid=0.98 * price * skew, ask=1.02 * price * skew,
                                       lastPrice=price, lastTradeDate=FRESH))
        return out

    item = snapshot.measure(thin(True), thin(False), SPOT, EXPIRY, TODAY)
    assert item is not None
    assert item["parityMisfit"] is not None and item["parityMisfit"] > 0.001
    # A clean chain records a small misfit.
    clean = snapshot.measure(rows(True), rows(False), SPOT, EXPIRY, TODAY)
    assert clean["parityMisfit"] is not None and clean["parityMisfit"] < 0.005
    # The clean-fit helper stays honest on its own: five stale-mid strikes still build a fit near the 20% level.
    fit = snapshot._fit_smiled_ivs(thin(True), 99.0, T, DISCOUNT, call=True)
    assert fit and all(0.05 < iv < 0.60 for iv in fit.values())


def test_remeasure_reads_a_csv_last_price_column() -> None:
    """--remeasure reads stored CSVs, where lastPrice is text; the smear must coerce it and a stale last print
    at every strike must give the median mid-minus-last, not zero."""
    csv_text = (
        "strike,bid,ask,lastPrice\n"
        "95,4.10,4.30,3.78\n"
        "100,1.80,2.00,1.71\n"
        "105,0.70,0.90,0.72\n"
        "110,0.35,0.55,0.40\n"
    )
    directory = Path(tempfile.mkdtemp())
    path = directory / "AAA-2026-12-18-calls.csv"
    path.write_text(csv_text)
    # Mids 4.20, 1.90, 0.80, 0.45 against last prints 3.78, 1.71, 0.72, 0.40: median of 0.42, 0.19, 0.08, 0.05.
    smear = snapshot.quote_smear(snapshot.csv_rows(path))
    assert isinstance(smear, float)
    assert smear == pytest.approx(0.135)


def test_quote_smear_skips_a_row_without_a_mid() -> None:
    """A stored row with a last trade but no bid/ask has no mid: it must not turn the median into NaN."""
    rows_with_gap = [
        SimpleNamespace(strike=100.0, bid=1.8, ask=2.0, lastPrice=1.7),
        SimpleNamespace(strike=105.0, bid=0.7, ask=0.9, lastPrice=0.7),
        SimpleNamespace(strike=110.0, bid=0.35, ask=0.55, lastPrice=0.4),
        SimpleNamespace(strike=115.0, bid=float("nan"), ask=float("nan"), lastPrice=1.9),
    ]
    assert snapshot.quote_smear(rows_with_gap) == pytest.approx(0.1)


def test_fallback_calibration_expiries_orders_near_dte_range_by_distance() -> None:
    """Fallback calibration expiries stay strictly within standard monthlies in NEAR_DTE_RANGE (21-150 DTE),
    exclude already-tried primary expiries, and sort closest to DTE_RANGE (30-75 DTE) first."""
    today = date(2026, 12, 17)
    listed = (
        "2026-12-18",  # 1 DTE (< NEAR_DTE_RANGE[0]) -> excluded
        "2027-01-08",  # 22 DTE weekly (not standard monthly) -> excluded
        "2027-01-15",  # 29 DTE (distance 1 below DTE_RANGE) -> 1st
        "2027-02-19",  # 64 DTE (in exclude) -> excluded
        "2027-03-19",  # 92 DTE (distance 17 above DTE_RANGE) -> 2nd
        "2027-04-16",  # 120 DTE (distance 45 above DTE_RANGE) -> 3rd
        "2027-06-17",  # 182 DTE (> NEAR_DTE_RANGE[1]) -> excluded
        "2028-01-21",  # 400 DTE LEAPS -> excluded
    )
    assert snapshot.fallback_calibration_expiries(listed, today, exclude=("2027-02-19",)) == [
        "2027-01-15",
        "2027-03-19",
        "2027-04-16",
    ]
    # Equidistant below vs above DTE_RANGE breaks ties toward the nearer expiry.
    # On 2026-11-23: 2026-12-18 is 25 DTE (5 below 30), 2027-02-19 is 88 DTE (13 above 75);
    # On 2026-11-27: 2026-12-18 is 21 DTE (9 below 30), 2027-02-19 is 84 DTE (9 above 75).
    assert snapshot.fallback_calibration_expiries(
        ("2026-12-18", "2027-01-15", "2027-02-19"),
        date(2026, 11, 27),
        exclude=("2027-01-15",),
    ) == ["2026-12-18", "2027-02-19"]


def test_collect_and_remeasure_fall_back_to_stored_near_monthly_when_primary_unusable(tmp_path: Path) -> None:
    """When every primary calibration expiry has unusable quotes, collect() and remeasure() fall back to the
    closest measurable stored NEAR_DTE_RANGE (21-150 DTE) monthly without touching LEAPS, while preserving the
    soft error (so strict mode still exits 1) and never running fallback if a primary expiry already measured."""
    gap_now = datetime(2026, 12, 17, 19, 20, tzinfo=UTC)  # Thu 14:20 EST
    gap_fresh = gap_now - timedelta(minutes=5)
    today = date(2026, 12, 17)

    def make_rows(call: bool, expiry: str, *, live: bool) -> list:
        dte = (date.fromisoformat(expiry) - today).days
        t = dte / 365
        df = math.exp(-snapshot.RATE * t)
        return [
            SimpleNamespace(
                strike=float(strike),
                bid=df * snapshot.black(FORWARD, float(strike), t, ATM_IV, call) * 0.99 if live else 0.0,
                ask=df * snapshot.black(FORWARD, float(strike), t, ATM_IV, call) * 1.01,
                lastTradeDate=gap_fresh,
            )
            for strike in range(80, 121)
        ]

    class SelectiveTicker(Ticker):
        def __init__(self, symbol: str, listed: tuple[str, ...], *, live_expiries: set[str]) -> None:
            super().__init__(symbol, stamp=gap_fresh, live=True, listed=listed, spot=SPOT)
            self._live_expiries = live_expiries

        def option_chain(self, expiry: str):
            is_live = expiry in self._live_expiries
            return SimpleNamespace(
                calls=Frame(make_rows(True, expiry, live=is_live)),
                puts=Frame(make_rows(False, expiry, live=is_live)),
            )

    consecutive = ("2026-12-18", "2027-01-15", "2027-02-19", "2028-01-21")
    cycle3 = ("2026-12-18", "2027-01-15", "2027-03-19", "2027-06-17")
    leaps_sibling = ("2026-12-18", "2027-01-15", "2028-01-21")

    # 1. Extended mode: XLP recovers 29 DTE (2027-01-15) when 64 DTE (2027-02-19) is thin;
    #    EWC recovers 92 DTE (2027-03-19) when 29 DTE (2027-01-15) is thin;
    #    EWA (only LEAPS 2028-01-21 is live) stays unmeasured -> exact 3/4 (75.0%) floor passes.
    d1 = tmp_path / "fallback-extended"
    tickers = {
        "SPY": SelectiveTicker("SPY", consecutive, live_expiries={"2027-02-19", "2027-01-15"}),
        "XLK": SelectiveTicker("XLK", consecutive, live_expiries={"2027-02-19", "2027-01-15"}),
        "XLP": SelectiveTicker("XLP", consecutive, live_expiries={"2027-01-15", "2028-01-21"}),
        "EWC": SelectiveTicker("EWC", cycle3, live_expiries={"2027-03-19", "2027-06-17"}),
        "EWA": SelectiveTicker("EWA", leaps_sibling, live_expiries={"2028-01-21"}),
    }
    rc = snapshot.collect(
        tickers.__getitem__,
        gap_now,
        d1,
        "fake",
        log=lambda *_: None,
        symbols=("XLK", "XLP", "EWC", "EWA"),
        min_measured_ratio=0.75,
    )
    assert rc == 0
    run_dir = d1 / "2026-12-17" / "192000Z"
    s1 = json.loads((run_dir / "summary.json").read_text())
    assert s1["complete"] is False
    assert [(i["expiry"], i["dte"]) for i in s1["symbols"]["XLK"]] == [("2027-02-19", 64)]
    assert [(i["expiry"], i["dte"]) for i in s1["symbols"]["XLP"]] == [("2027-01-15", 29)]
    assert [(i["expiry"], i["dte"]) for i in s1["symbols"]["EWC"]] == [("2027-03-19", 92)]
    assert s1["symbols"]["EWA"] == []  # never falls back to LEAPS (> 150 DTE)
    assert s1["errors"] == {
        "XLP": "1 of 1 expiries without usable quotes",
        "EWC": "1 of 1 expiries without usable quotes",
        "EWA": "1 of 1 expiries without usable quotes",
    }

    # Remeasure matches collect() identically.
    assert snapshot.remeasure(run_dir, log=lambda *_: None) == 1
    s1_re = json.loads((run_dir / "summary.json").read_text())
    assert s1_re["symbols"] == s1["symbols"]
    assert s1_re["errors"] == s1["errors"]

    # 2. Strict mode (min_measured_ratio=1.0) still exits 1 even when fallback rescues XLP.
    d2 = tmp_path / "fallback-strict"
    rc_strict = snapshot.collect(
        tickers.__getitem__,
        gap_now,
        d2,
        "fake",
        log=lambda *_: None,
        symbols=("XLK", "XLP"),
        min_measured_ratio=1.0,
    )
    assert rc_strict == 1
    s2 = json.loads((d2 / "2026-12-17" / "192000Z" / "summary.json").read_text())
    assert s2["complete"] is False
    assert s2["errors"] == {"XLP": "1 of 1 expiries without usable quotes"}

    # 3. Coverage floor still fails when too many symbols lack measurable NEAR_DTE_RANGE chains.
    d3 = tmp_path / "fallback-below-floor"
    rc_low = snapshot.collect(
        tickers.__getitem__,
        gap_now,
        d3,
        "fake",
        log=lambda *_: None,
        symbols=("XLK", "EWA"),
        min_measured_ratio=0.75,
    )
    assert rc_low == 1

    # 4. Partial primary pass (1 of 2 DTE_RANGE expiries succeeds) never invokes fallback even when a
    #    measurable NEAR_DTE_RANGE fallback expiry (2027-03-19, 93 DTE) is present in stored expiries.
    two_primary_today = date(2026, 12, 16)  # 2027-01-15=30d, 2027-02-19=65d, 2027-03-19=93d
    called: list[str] = []

    def fake_measure(exp: str) -> dict | None:
        called.append(exp)
        return {"expiry": exp} if exp != "2027-02-19" else None

    partial_items, partial_err = snapshot._measure_calibration_expiries(
        ("2027-01-15", "2027-02-19"),
        ("2027-01-15", "2027-02-19", "2027-03-19"),
        fake_measure,
        two_primary_today,
    )
    assert called == ["2027-01-15", "2027-02-19"]
    assert partial_items == [{"expiry": "2027-01-15"}]
    assert partial_err == "1 of 2 expiries without usable quotes"


def test_overlay_takes_iv_and_open_interest_of_quant_data_and_nasdaq_before_yahoo() -> None:
    base = snapshot.build_yahoo_quotes(rows(True), rows(False), SPOT, EXPIRY, TODAY)
    contract = {"bid": 1.0, "ask": 1.1, "iv": 0.33, "openInterest": 77}
    chain = {
        "spot": None,
        "sources": [],
        "rows": [
            {"strike": 80.0, "call": {**contract, "sources": {"quote": "yahoo", "iv": "quantdata", "openInterest": "nasdaq"}}},
            {"strike": 90.0, "call": {**contract, "sources": {"quote": "yahoo", "iv": "yahoo", "openInterest": "yahoo"}}},
        ],
    }
    before = {(q["strike"], q["right"]): dict(q) for q in base}
    merged, spot, _ = snapshot.overlay_ibkr_chain(base, chain, SPOT, EXPIRY, TODAY)
    after = {(q["strike"], q["right"]): q for q in merged}
    assert spot == SPOT
    row = after[(80.0, "call")]
    assert (row["iv"], row["openInterest"], row["source"], row["quoteSource"]) == (0.33, 77, "mixed", "yahoo")
    assert row["bid"] == before[(80.0, "call")]["bid"]
    # Yahoo values of the API do not replace the collector's own Yahoo values.
    assert after[(90.0, "call")]["iv"] == before[(90.0, "call")]["iv"]


class VertexOnly:
    """Vertex without Yahoo: IBKR quotes of 41 strikes and Quant Data IV."""

    def __init__(self, listed: tuple[str, ...], quote: str = "ibkr") -> None:
        self.listed, self.quote = listed, quote
        self.asked: list[tuple[str, str]] = []
        self.posted: list[dict] = []

    def expiries(self, symbol: str) -> list[str]:
        return list(self.listed)

    def chain(self, symbol: str, expiry: str) -> dict:
        self.asked.append((symbol, expiry))
        sources = {"quote": self.quote, "iv": "quantdata", "openInterest": "quantdata"}

        def contract(row) -> dict:
            return {"bid": row.bid, "ask": row.ask, "last": None, "volume": None, "openInterest": 9, "iv": 0.2, "sources": sources}

        sides = zip(rows(True), rows(False), strict=True)
        return {
            "spot": SPOT,
            "sources": [{"source": "ibkr", "status": "used"}, {"source": "quantdata", "status": "used"}],
            "rows": [{"strike": call.strike, "call": contract(call), "put": contract(put)} for call, put in sides],
        }

    def ingest_snapshot(self, payload: dict) -> dict:
        self.posted.append(payload)
        return {"snapshotId": "id", "created": True}


class RefusedTicker:
    asked: list[str] = []

    def __init__(self, symbol: str) -> None:
        self.symbol = symbol

    @property
    def options(self):
        self.asked.append(self.symbol)
        raise RuntimeError("YFRateLimitError 429")


def test_collect_gives_every_chain_from_vertex_when_yahoo_refuses(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(snapshot.clock, "sleep", lambda seconds: None)
    monkeypatch.setattr(RefusedTicker, "asked", [])
    listed = ("2026-12-18", "2027-01-15", "2028-01-21")
    api = VertexOnly(listed)
    logs: list = []
    code = snapshot.collect(RefusedTicker, NOW, tmp_path, "fake", log=lambda *parts: logs.append(parts), api_client=api)
    summary = json.loads(next(tmp_path.glob("*/*/summary.json")).read_text())
    # Every chain is stored, but the run is not a full one: nothing is measured from IBKR's strikes.
    assert (code, summary["complete"], set(summary["errors"])) == (1, False, set(snapshot.SYMBOLS))
    assert all(text.startswith("not measured, Yahoo gave no chain: ") and "ingest" not in text for text in summary["errors"].values())
    assert "429" in summary["yahooError"]
    assert set(RefusedTicker.asked) == {"SPY"}  # one refusal stops the requests to Yahoo
    assert {(p["underlying"], p["expiry"]) for p in api.posted} == {(s, e) for s in snapshot.SYMBOLS for e in listed}
    assert {q["quoteSource"] for p in api.posted for q in p["quotes"]} == {"ibkr"}
    assert "yahoo" not in {q["source"] for p in api.posted for q in p["quotes"]}
    assert not any(summary["symbols"].values())
    assert {p["spot"] for p in api.posted} == {SPOT}
    assert list(tmp_path.glob("*/*/*.csv")) == []  # a CSV is a Yahoo chain; a backfill would tag it as one


def test_collect_without_yahoo_needs_live_ibkr_quotes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(snapshot.clock, "sleep", lambda seconds: None)
    listed = ("2026-12-18",)

    class NoExpiries(VertexOnly):
        def expiries(self, symbol: str) -> list[str]:
            raise snapshot.OptionChainApiError("expiries", 503, "UNAVAILABLE")

    for api, use_ibkr in ((None, True), (VertexOnly(listed), False), (VertexOnly(listed, "yahoo"), True), (NoExpiries(listed), True)):
        with pytest.raises(RuntimeError, match="429"):
            snapshot.collect(RefusedTicker, NOW, tmp_path, "fake", log=lambda *parts: None, api_client=api, use_ibkr=use_ibkr)
    assert list(tmp_path.iterdir()) == []


def test_collect_takes_one_refused_symbol_from_vertex(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(snapshot.clock, "sleep", lambda seconds: None)
    listed = ("2026-12-18", "2027-01-15", "2028-01-21")
    api = VertexOnly(listed)
    logs: list = []
    code = snapshot.collect(
        lambda symbol: RefusedTicker(symbol) if symbol == "GLD" else Ticker(symbol, listed=listed),
        NOW, tmp_path, "fake", log=lambda *parts: logs.append(parts), api_client=api, symbols=("SPY", "GLD"), ibkr_expiries=1,
    )
    summary = json.loads(next(tmp_path.glob("*/*/summary.json")).read_text())
    assert (code, set(summary["errors"]), summary["yahooError"]) == (1, {"GLD"}, None)
    # The two expiries that neither source gave are named.
    assert [expiry for expiry in listed if expiry in summary["errors"]["GLD"]] == list(listed[1:])
    # Only the nearest expiry of each symbol asks Vertex; Yahoo still gives the others of SPY.
    assert api.asked == [("SPY", listed[0]), ("GLD", listed[0])]
    assert [(p["underlying"], p["expiry"]) for p in api.posted] == [*(("SPY", e) for e in listed), ("GLD", listed[0])]


def test_collect_stops_asking_yahoo_after_three_refused_symbols(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(snapshot.clock, "sleep", lambda seconds: None)
    monkeypatch.setattr(RefusedTicker, "asked", [])
    listed = ("2026-12-18", "2027-01-15", "2028-01-21")
    api = VertexOnly(listed)
    snapshot.collect(
        lambda symbol: Ticker(symbol, listed=listed) if symbol in ("SPY", "DIA") else RefusedTicker(symbol),
        NOW, tmp_path, "fake", log=lambda *parts: None, api_client=api,
        symbols=("SPY", "QQQ", "IWM", "DIA", "GLD", "SLV", "USO", "TLT"),
    )
    summary = json.loads(next(tmp_path.glob("*/*/summary.json")).read_text())
    # DIA answered, so the count starts again after it.
    assert set(RefusedTicker.asked) == {"QQQ", "IWM", "GLD", "SLV", "USO"}
    assert "429" in summary["yahooError"]
    assert {p["underlying"] for p in api.posted} >= {"USO", "TLT"}


def test_collect_measures_the_probe_that_answered_before_yahoo_refused_the_others(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(snapshot.clock, "sleep", lambda seconds: None)
    listed = ("2026-12-18", "2027-01-15", "2028-01-21")
    snapshot.collect(
        lambda symbol: Ticker(symbol, listed=listed) if symbol == "SPY" else RefusedTicker(symbol),
        NOW, tmp_path, "fake", log=lambda *parts: None, api_client=VertexOnly(listed), symbols=("QQQ", "IWM", "DIA", "SPY"),
    )
    summary = json.loads(next(tmp_path.glob("*/*/summary.json")).read_text())
    assert set(summary["errors"]) == {"QQQ", "IWM", "DIA"}
    assert summary["symbols"]["SPY"] and summary["spots"]["SPY"] == SPOT


def test_ingest_drops_the_quote_source_for_an_older_server_and_expiries_are_read() -> None:
    client = snapshot.VertexOptionChainClient("https://vertex.test", "dfk_x")
    calls: list[dict] = []

    def call(procedure: str, payload: dict) -> dict:
        calls.append(payload)
        if procedure == "expiries":
            return {"expiries": [{"date": "2026-12-18", "dte": 1}]}
        if "quoteSource" in payload["quotes"][0]:
            raise snapshot.OptionChainApiError(procedure, 400, "BAD_REQUEST")
        return {"snapshotId": "id"}

    client._call = call  # type: ignore[method-assign]
    assert client.expiries("SPY") == ["2026-12-18"]
    assert client.ingest_snapshot({"quotes": [{"strike": 1.0, "quoteSource": "ibkr"}]}) == {"snapshotId": "id"}
    assert calls[-1] == {"quotes": [{"strike": 1.0}]}
    client._call = lambda procedure, payload: {}  # type: ignore[method-assign]
    with pytest.raises(snapshot.OptionChainApiError):
        client.expiries("SPY")
