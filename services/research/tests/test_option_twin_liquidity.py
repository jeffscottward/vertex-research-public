"""The measured liquidity of the option twin: the rule of the liquidity gate v2 on stored chains (fakes only, no network)."""

import importlib.util
import json
import re
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path

import pytest

from strategies import option_liquidity as measured
from strategies.leveraged_etf import liquidity, spread_gate
from strategies.option_liquidity import LiquidityResult, Session
from strategies.qc_ports.book import choose_expiry
from strategies.qc_ports.data import IV_INDEX

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "research/backtests/option-chain/liquidity.py"
_spec = importlib.util.spec_from_file_location("option_chain_liquidity", SCRIPT)
script = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(script)

DAYS = ("2027-01-04", "2027-01-05")  # Monday and Tuesday
BUILD_DAY = date(2027, 1, 5)
HEADER = "contractSymbol,lastTradeDate,strike,lastPrice,bid,ask,change,percentChange,volume,openInterest,impliedVolatility\n"


def write_run(store: Path, day: str, clock: str, half_pct: float = 1.0, *, symbols=measured.SYMBOLS, open_interest="500.0",
              one_contract: str | None = None, trade_age: int | None = 16) -> Path:
    """One run of snapshot.py at `clock` New York time. Each quote has a mid near 5 and the half spread `half_pct`. The
    newest trade is `trade_age` minutes old; the other contracts last traded two days earlier."""
    now = datetime.combine(date.fromisoformat(day), time.fromisoformat(clock), tzinfo=spread_gate.NEW_YORK).astimezone(UTC)
    folder = store / day / f"{now:%H%M%S}Z"
    folder.mkdir(parents=True)
    expiry = measured.measured_expiry(date.fromisoformat(day))
    newest = "" if trade_age is None else str(now - timedelta(minutes=trade_age))
    older = "" if trade_age is None else str(now - timedelta(days=2, minutes=trade_age))
    for symbol in symbols:
        for side in ("calls", "puts"):
            lines = [HEADER]
            for strike in range(90, 111):
                mid = 5 + (now.hour * 60 + now.minute) / 10_000  # other quotes in each run
                bid, ask = mid * (1 - half_pct / 100), mid * (1 + half_pct / 100)
                occ = f"{symbol}{expiry:%y%m%d}{side[0].upper()}{strike * 1000:08d}"
                held = one_contract if one_contract and strike == 100 else open_interest
                traded = newest if strike == 100 else older
                lines.append(f"{occ},{traded},{strike}.0,5.0,{bid},{ask},0,0,,{held},0.2\n")
            (folder / f"{symbol}-{expiry}-{side}.csv").write_text("".join(lines))
    (folder / "summary.json").write_text(json.dumps(
        {"schema": 2, "day": day, "fetchedAt": now.isoformat(timespec="seconds"), "spots": dict.fromkeys(symbols, 100.0)}))
    return folder


def funds(store: Path, build_day: date = BUILD_DAY) -> dict[str, dict]:
    document = script.build(store, build_day, datetime(2027, 1, 5, 22, tzinfo=UTC))
    return {fund["symbol"]: fund for fund in document["funds"]}


def test_the_measured_expiry_is_the_one_that_a_spread_trades():
    days = [date(1998, 1, 1) + timedelta(days=ahead) for ahead in range(30 * 365)]
    assert all(measured.measured_expiry(day) == choose_expiry(day, measured.DTE_TARGET, measured.DTE_MIN) for day in days[::7])
    ahead = {(measured.measured_expiry(day) - day).days for day in days if spread_gate.is_session(day)}
    assert (min(ahead), max(ahead)) == measured.MEASURED_DTE


def test_the_measured_symbols_are_those_of_the_option_twin():
    assert set(measured.SYMBOLS) == set(IV_INDEX)


@pytest.mark.parametrize("late", ["15:30:00", "15:30:20"])  # the store cuts the start to whole seconds
def test_runs_at_1230_and_1530_never_give_a_result(tmp_path, late):
    for day in DAYS:
        write_run(tmp_path, day, "12:30:20")
        write_run(tmp_path, day, late)
    fund = funds(tmp_path)["SPY"]
    assert (fund["label"], fund["reasons"]) == ("spread-not-measured", ["fewer-than-2-judged-sessions"])
    assert [(item["newYorkTime"], item["counted"]) for item in fund["observations"]] == [
        (late, False), ("12:30:20", True)] * 2
    assert fund["medianOfAllReadsPct"] == 1  # shown, but no result


def test_the_last_second_before_the_end_counts_and_the_end_of_a_half_day_does_not(tmp_path):
    write_run(tmp_path, "2026-11-27", "10:20:20")
    write_run(tmp_path, "2026-11-27", "12:30:00")  # the close is at 13:00, so the entry hours end at 12:30
    write_run(tmp_path, "2026-11-30", "10:20:20")
    write_run(tmp_path, "2026-11-30", "15:29:59")
    fund = funds(tmp_path, date(2026, 11, 30))["SPY"]
    assert [item["counted"] for item in fund["observations"]] == [True, True, False, True]
    assert [item["day"] for item in fund["judgedSessions"]] == ["2026-11-30"]


def timer_slots() -> list[str]:
    timer = (ROOT / "infra/option-chain/vertex-option-chain.timer").read_text()
    return re.findall(r"^OnCalendar=.* (\d\d:\d\d):00 America/New_York$", timer, re.MULTILINE)


def test_the_timer_gives_two_counted_reads_on_a_full_day(tmp_path):
    for day in DAYS:
        for slot in timer_slots():
            write_run(tmp_path, day, f"{slot}:20")
    fund = funds(tmp_path)["DIA"]
    assert (fund["label"], fund["reasons"]) == ("pass", [])
    assert [len(item["reads"]) for item in fund["judgedSessions"]] == [2, 2]


def test_no_timer_slot_follows_the_close_of_a_half_day_within_the_trade_age_of_the_snapshot():
    assert not [slot for slot in timer_slots() if "13:00" <= slot < "14:00"]


def test_the_collector_of_the_leveraged_funds_knows_the_timer_slots():
    source = (ROOT / "research/backtests/leveraged-etf/spread_reads.py").read_text()
    (line,) = re.findall(r"^OPTION_CHAIN_SLOTS = .*$", source, re.MULTILINE)
    assert [f"{hour}:{minute}" for hour, minute in re.findall(r"time\((\d+), (\d+)\)", line)] == timer_slots()


def two_sessions(store: Path, **changes) -> None:
    for day in DAYS:
        for clock in ("10:20:20", "12:30:20"):
            write_run(store, day, clock, **changes)


@pytest.mark.parametrize(("changes", "label", "reasons"), [
    ({"half_pct": 4.0}, "pass", []),  # equal to the limit is inside the limit
    ({"half_pct": 4.1}, "fail", ["spread-above-maximum"]),
    ({"half_pct": 0.0}, "fail", ["no-two-sided-quote"]),
    ({"open_interest": "20.0"}, "fail", ["open-interest-below-minimum"]),
    ({"open_interest": "0.0"}, "spread-not-measured", ["no-chain-in-store"]),  # Yahoo had no open interest
    ({"open_interest": ""}, "spread-not-measured", ["no-chain-in-store"]),
    ({"open_interest": "0.0", "one_contract": "400.0"}, "spread-not-measured", ["no-chain-in-store"]),
    ({"trade_age": 5 * 1440}, "spread-not-measured", ["fewer-than-2-judged-sessions"]),
    ({"trade_age": 31}, "spread-not-measured", ["fewer-than-2-judged-sessions"]),
    ({"trade_age": None}, "spread-not-measured", ["fewer-than-2-judged-sessions"]),
])
def test_the_label_of_two_sessions(tmp_path, changes, label, reasons):
    two_sessions(tmp_path, **changes)
    fund = funds(tmp_path)["USO"]
    assert (fund["label"], fund["reasons"]) == (label, reasons)


def test_one_session_or_an_old_store_gives_no_result(tmp_path):
    for clock in ("10:20:20", "12:30:20"):
        write_run(tmp_path, DAYS[0], clock)
    assert funds(tmp_path)["SPY"]["reasons"] == ["fewer-than-2-judged-sessions"]
    for clock in ("10:20:20", "12:30:20"):
        write_run(tmp_path, DAYS[1], clock)
    assert funds(tmp_path)["SPY"]["label"] == "pass"
    assert funds(tmp_path, date(2027, 1, 15))["SPY"]["reasons"] == ["no-recent-chain"]
    assert funds(tmp_path, date(2027, 6, 1))["SPY"]["reasons"] == ["no-chain-in-store"]


def test_a_damaged_file_loses_one_symbol_and_a_damaged_run_is_listed(tmp_path):
    two_sessions(tmp_path)
    folder = write_run(tmp_path, DAYS[1], "14:00:00")
    next(folder.glob("GLD-*-puts.csv")).unlink()
    next(folder.glob("SLV-*-calls.csv")).write_text(HEADER + "SLV,not a time,100,1,1,1,0,0,,5,0.2\n")
    (write_run(tmp_path, DAYS[1], "14:10:00") / "summary.json").write_text("{")
    (tmp_path / DAYS[1] / "191500Z").mkdir()  # a run that was killed at once
    used, listed = script.read_store(tmp_path, BUILD_DAY)
    assert set(listed[4]["missing"]) == {"GLD", "SLV"}
    assert [entry["used"] for entry in listed] == [True] * 5 + [False] * 2
    assert all(entry["problem"] for entry in listed[5:])
    assert len(used) == 5
    assert {fund["label"] for fund in funds(tmp_path).values()} == {"pass"}


def test_a_run_with_gaps_in_the_open_interest_does_not_hide_a_complete_one(tmp_path):
    two_sessions(tmp_path)
    write_run(tmp_path, DAYS[1], "14:00:00", open_interest="0.0", one_contract="400.0")
    fund = funds(tmp_path)["USO"]
    assert (fund["label"], fund["bandOpenInterest"]) == ("pass", 21_000)


def test_the_newest_open_interest_decides(tmp_path):
    write_run(tmp_path, DAYS[0], "10:20:20", open_interest="20.0")
    write_run(tmp_path, DAYS[0], "12:30:20", open_interest="20.0")
    write_run(tmp_path, DAYS[1], "10:20:20")
    write_run(tmp_path, DAYS[1], "12:30:20")
    assert funds(tmp_path)["SPY"]["bandOpenInterest"] == 21_000


def test_a_gap_at_the_edge_of_the_band_is_a_gap(tmp_path):
    two_sessions(tmp_path, symbols=("SPY",), open_interest="20.0")
    for path in tmp_path.glob("*/*/SPY-*.csv"):  # the strike 110 is 10% above the price of 100
        path.write_text(re.sub(r"(,110\.0,.*),20\.0,", r"\1,0.0,", path.read_text()))
    assert funds(tmp_path)["SPY"]["reasons"] == ["no-chain-in-store"]


def test_a_run_in_the_folder_of_another_day_is_not_used(tmp_path):
    two_sessions(tmp_path)
    write_run(tmp_path, DAYS[0], "14:00:00").rename(tmp_path / DAYS[1] / "190000Z")
    used, listed = script.read_store(tmp_path, BUILD_DAY)
    assert len(used) == 4
    assert [entry["problem"] for entry in listed if not entry["used"]] == [f"ValueError: the run is of {DAYS[0]}"]


def test_a_symbol_without_a_price_is_not_measured(tmp_path):
    two_sessions(tmp_path, symbols=("SPY",))
    assert funds(tmp_path)["SPY"]["label"] == "pass"
    assert funds(tmp_path)["QQQ"]["reasons"] == ["no-chain-in-store"]


def test_main_prints_entries_that_the_reader_takes(tmp_path, capsys, monkeypatch):
    two_sessions(tmp_path / "store", symbols=("SPY",))
    two_sessions(tmp_path / "wide", symbols=("SPY",), half_pct=5.5)
    for name, passed, value in (("store", True, 1.0), ("wide", False, 5.5)):
        assert script.main(["--store", str(tmp_path / name), "--out", str(tmp_path / "out"), "--as-of", "2027-01-05"]) == 0
        printed = capsys.readouterr().out
        rows = eval("{" + printed[printed.index("    'SPY': "):] + "}",
                    {"LiquidityResult": LiquidityResult, "Session": Session})
        monkeypatch.setattr(measured, "RESULTS", rows)
        result = measured.result_for("SPY", {21, 56})
        assert result.passed is passed
        assert [(item.day, item.expiry, item.half_spread_pct) for item in result.sessions] == [
            ("2027-01-05", "2027-02-19", value), ("2027-01-04", "2027-02-19", value)]
        assert measured.result_for("SPY", {30, 365}).reasons == ("expiry-not-measured",)
        assert measured.result_for("SPY", ()).passed is None
        assert measured.result_for("QQQ", {30}).reasons == ("no-result",)
    assert script.main(["--store", str(tmp_path / "none"), "--out", str(tmp_path / "out")]) == 1


def test_the_committed_results_agree_with_the_rule():
    for symbol, result in measured.RESULTS.items():
        assert symbol in measured.SYMBOLS
        assert result.passed is not None  # a symbol without a result has no entry
        assert re.fullmatch(r"[0-9a-f]{64}", result.document_sha256)
        if result.passed:
            assert result.reasons == ()
            assert len(result.sessions) == spread_gate.GATE_V2["minSessions"]
            assert all(item.half_spread_pct <= liquidity.GATE["maxHalfSpreadPct"] for item in result.sessions)
        else:
            assert result.reasons
