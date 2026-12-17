"""NautilusTrader 1.227.0 parity tests for bearish_options_sleeve (synthetic data).

Needs nautilus-trader==1.227.0 (requirements-nautilus-linux-py312.lock). Without it the tests skip,
unless VERTEX_REQUIRE_NAUTILUS=1 (the Nautilus CI run), where a missing engine is a failure.
"""
from __future__ import annotations

import os
from datetime import date, timedelta

import pytest

from strategies.bearish_options_sleeve import pricing as pr
from strategies.bearish_options_sleeve import validation as val
from strategies.qc_ports import nautilus_runner
from strategies.qc_ports.calendar import is_nyse_holiday
from strategies.qc_ports.data import Bars, Market

pytestmark = pytest.mark.filterwarnings("ignore:The 'generic' unit for NumPy timedelta:DeprecationWarning")


def _installed() -> bool:
    if os.environ.get("VERTEX_REQUIRE_NAUTILUS") == "1":
        nautilus_runner.require()
        return True
    try:
        nautilus_runner.require()
    except nautilus_runner.NautilusUnavailable:
        return False
    return True


needs_nautilus = pytest.mark.skipif(not _installed(), reason="nautilus-trader 1.227.0 not installed")


def _synth_market(symbol: str, closes: list[float], iv: float, start: date) -> Market:
    dates: list[str] = []
    cur = start
    while len(dates) < len(closes):
        if cur.weekday() < 5 and not is_nyse_holiday(cur):
            dates.append(cur.isoformat())
        cur += timedelta(days=1)
    bars = Bars(
        symbol=symbol,
        dates=tuple(dates),
        open=tuple(closes),
        high=tuple(c * 1.005 for c in closes),
        low=tuple(c * 0.995 for c in closes),
        close=tuple(closes),
        adj_close=tuple(closes),
    )
    return Market(symbol=symbol, dates=bars.dates, close=bars.close, iv_index=(iv,) * len(closes), rate=(0.04,) * len(closes))


@needs_nautilus
def test_nautilus_parity_put_debit_and_bear_call_credit() -> None:
    closes = [450.0 - 0.7 * i if i < 40 else 422.0 + 0.5 * (i - 40) for i in range(110)]
    mkt_spy = _synth_market("SPY", closes, iv=24.0, start=date(2024, 1, 2))
    mkt_qqq = _synth_market("QQQ", [c * 0.9 for c in closes], iv=28.0, start=date(2024, 1, 2))

    put_spec = pr.VerticalSpec("putDebitVertical", 45, 30, 60, 0.50, 0.25, max_loss_pct=2.0, max_debit_pct_width=0.60)
    bcall_spec = pr.VerticalSpec(
        "callCreditVertical", 45, 30, 60, long_delta=0.15, short_delta=0.30,
        max_loss_pct=2.0, min_credit_pct_width=0.15, require_net_positive_credit=True,
    )

    t_spy, _ = pr.price_vertical_series(mkt_spy, [put_spec if i in (0, 50) else None for i in range(len(mkt_spy))], start_date=mkt_spy.dates[0])
    t_qqq, _ = pr.price_vertical_series(mkt_qqq, [bcall_spec if i in (2, 55) else None for i in range(len(mkt_qqq))], start_date=mkt_qqq.dates[0])
    combined, _refused = pr.apply_portfolio_heat_cap(
        {"SPY": t_spy, "QQQ": t_qqq},
        symbol_priority=("SPY", "QQQ"),
        vix_ratio_by_date={},
        normal_heat_cap_pct=4.0,
        stressed_heat_cap_pct=4.0,
    )
    assert len(combined) >= 2
    parity = val.verify_nautilus_parity(combined, capital=100_000.0, dates=mkt_spy.dates)
    assert parity["pass"] is True
    assert parity["maxRelEquityDiff"] <= 1e-6
    assert parity["tradeCountMatch"] is True
