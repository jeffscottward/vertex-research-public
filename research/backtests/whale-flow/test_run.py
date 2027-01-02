"""Checks of run.py with made-up prices. Run command: README.md. Needs no vendor data."""

from __future__ import annotations

import csv
import datetime as dt
import tempfile
from pathlib import Path

import run

COLUMNS = "id ticker expiry strike right premium size open_interest consolidation golden_sweep sentiment underlying_price traded_at".split()
FIRST, LAST = dt.date(2026, 12, 1), dt.date(2026, 12, 23)


def weekdays() -> list[dt.date]:
    days = (FIRST + dt.timedelta(i) for i in range((LAST - FIRST).days + 1))
    return [day for day in days if day.weekday() < 5]


def study(folder: Path, daily: float, skip: dt.date | None = None, cut: dt.date | None = None,
          missing: dt.date | None = None):
    """Prices move by `daily` per session. Each ticker has 5 bullish whales and 20 mixed blocks a day."""
    rows: list[list] = []
    for n, day in enumerate(weekdays()):
        if day == skip:
            continue
        price = 100 * (1 + daily) ** n
        for ticker in run.TICKERS:
            if ticker == "NVDA" and day == missing:
                continue
            def add(strike, premium, size, kind, sentiment, time, expiry="2027-03-19"):
                rows.append([len(rows), ticker, expiry, strike, "call", premium, size, 100, kind, "f", sentiment,
                             price, f"{day} {time}:00-05"])
            for strike in range(5):
                add(strike, 2_000_000, 2000, "sweep", "bullish", "10:00")
                # A larger bearish sweep after the signal must not change the direction.
                add(strike, 3_000_000, 10, "sweep", "bearish", "11:00")
            for strike in range(20):
                add(50 + strike, 2_000_000, 10, "block", "bullish" if strike % 2 else "bearish", "10:00")
            for _ in range(200):
                add(99, 1, 1, "other", "neutral", "12:00" if day == cut else "15:59")
    prints, chain = folder / "prints.csv", folder / "chain.csv"
    with prints.open("w", newline="") as file:
        csv.writer(file).writerows([COLUMNS, *rows])
    chain.write_text("underlying,trading_day,snapshot_at,expiry,strike,right,open_interest\n"
                     "SPY,2026-12-01,2026-12-01 15:20:00+00,2027-03-19,1,call,100\n")
    con = run.load(str(prints), str(chain))
    days = run.sessions(con)
    run.build_cases(con, days)
    return con


def check_history(folder: Path) -> None:
    """The stored history fills whales without a next-day print, when its trade-day count is the base."""
    study(folder, 0.01)
    history = folder / "history.csv"
    history.write_text(
        "ticker,trade_day,expiry,strike,right,history_open_interest,history_next_open_interest\n"
        "NDX,2026-12-01,2027-03-19,0,call,100,2110\n"
        "NDX,2026-12-01,2027-03-19,1,call,100,100\n"
        # Another base, and a count that was never reported.
        "NDX,2026-12-01,2027-03-19,2,call,99,2110\n"
        "NDX,2026-12-01,2027-03-19,3,call,100,\n")
    con = run.load(str(folder / "prints.csv"), str(folder / "chain.csv"), str(history))
    # Keep the whales of the first day only; without this the next day prints them again.
    con.execute("delete from prints where day > '2026-12-01' and strike < 5")
    days = run.sessions(con)
    run.build_cases(con, days)
    run.next_day(con)
    found = con.execute("select strike, state, history_oi from results where ticker = 'NDX' order by strike").fetchall()
    assert found == [(0, "still open", 2110), (1, "gone", 100), (2, "no data", None), (3, "no data", None),
                     (4, "no data", None)], found
    text = run.history_check(con)
    assert "stored for 4 whales" in text and "differs from the prints on 1." in text, text


def stops(folder: Path, **options) -> bool:
    try:
        study(folder, 0.0, **options)
    except SystemExit:
        return True
    return False


def main() -> None:
    with tempfile.TemporaryDirectory() as name:
        folder = Path(name)
        con = study(folder, 0.01)
        directions = con.execute("select distinct sign(whale_signal['signed']) from cases where kind = 'whale'").fetchall()
        assert directions == [(1.0,)], directions
        for horizon in (1, 5):
            result = run.compare(run.returns(con, horizon), "other")
            assert result["cases"] > 0 and abs(result["diff"]) < 1e-9, result
        check_history(folder)
        assert stops(folder, skip=dt.date(2026, 12, 9))
        assert stops(folder, cut=dt.date(2026, 12, 9))
        assert stops(folder, missing=dt.date(2026, 12, 9))
        assert not stops(folder)
    print("whale flow checks passed")


if __name__ == "__main__":
    main()
