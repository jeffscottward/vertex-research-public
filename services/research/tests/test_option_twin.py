"""The option twin of the validation command: the same positions as defined-risk spreads, and what the gate gets.

The tests that book spreads need nautilus-trader. Synthetic and committed fixture data only: no network or broker.
"""
import json
import os
import random
import sys
from pathlib import Path

import pytest

from backtesting import option_twin, validation
from nautilus_backtest import engine
from nautilus_backtest.bars import Bars, InputError
from nautilus_backtest.engine import RunResult
from strategies.gate_profiles import combo_spread_cost_dollars, require_option_twin_cost_pass
from strategies.qc_ports import options as om
from strategies.qc_ports.ledger import run_ledger
from strategies.triple_rsi import validation as triple_rsi

RESEARCH = Path(__file__).resolve().parents[1]
SPY = json.loads((RESEARCH / "tests/fixtures/nautilus_backtest/golden.json").read_text())["bars"]["SPY"]
BARS = Bars.from_columns(SPY)
DAYS = [validation._day(time) for time in BARS.t]
CALL = {"structure": "callDebitVertical", "dte": {"target": 30, "min": 21}, "longDelta": 0.5, "widthSigma": 1.0,
        "maxLossPct": 2}
PUT = {**CALL, "structure": "putDebitVertical"}
LIQUID = {"passed": True, "source": "liquidity gate v2, SPY, test"}
pytestmark = pytest.mark.filterwarnings("ignore:The 'generic' unit for NumPy timedelta:DeprecationWarning")


def _installed() -> bool:
    if os.environ.get("VERTEX_REQUIRE_NAUTILUS") == "1":
        engine.require()
        return True
    try:
        engine.require()
    except engine.NautilusUnavailable:
        return False
    return True


needs_nautilus = pytest.mark.skipif(not (_installed() and sys.platform == "linux"),
                                    reason="needs nautilus-trader on Linux")


def _block(size: int = len(BARS), **changes) -> dict:
    return {"symbol": "SPY", "options": CALL, "ivIndex": [20.0] * size, "rate": [0.03] * size, **changes}


def _plan(short: bool = False, **changes) -> option_twin.TwinPlan:
    return option_twin.parse_twin(_block(**changes), BARS, DAYS, 200, short)


def _position(entry: int, leave: int) -> dict:
    return {"entryIndex": entry, "exitIndex": leave}


def test_a_stance_is_one_bar_before_the_trade():
    assert option_twin._stance([_position(2, 4), _position(6, 6), _position(7, 8)], 9, -1) == [
        0, -1, -1, 0, 0, 0, -1, 0, 0]


# ---------------------------------------------------------------- spreads


@needs_nautilus
def test_spreads_trade_on_the_days_of_the_rule_at_model_prices():
    twin = option_twin.run_twin(_plan(), 200, 500, [_position(5, 9), _position(20, 20), _position(30, 41)])
    first, second = twin.result.trades
    assert [(item["entryDate"], item["exitDate"]) for item in (first, second)] == [
        (DAYS[205], DAYS[209]), (DAYS[230], DAYS[241])]
    assert twin.positions == {"total": 3, "withSpread": 2, "endedOnFirstDay": 1}
    assert twin.not_opened == {}
    # The price of the first spread again, from the model functions.
    spot = BARS.c[205]
    years = (option_twin.forms.date.fromisoformat(first["expiry"]) - option_twin.forms.date.fromisoformat(DAYS[205])).days / 365
    atm = om.atm_iv("VIX", 20.0)
    mids = [om.bs_price("call", spot, strike, years, 0.03, om.DIVIDEND_YIELD["SPY"],
                        om.smile_iv(atm, spot, strike, years, om.SKEW["SPY"]))
            for strike in (first["longStrike"], first["shortStrike"])]
    assert first["longStrike"] < first["shortStrike"]
    assert first["entryPrice"] == pytest.approx(100 * (mids[0] - mids[1]), abs=0.006)
    fees = sum(om.leg_cost("SPY", mid) + 0.0253 for mid in mids)
    assert first["entryFee"] == pytest.approx(first["contracts"] * fees, abs=0.006 * first["contracts"])


@needs_nautilus
def test_nautilus_and_the_reference_ledger_agree():
    positions = [_position(at, at + 1 + at % 9) for at in range(3, 280, 12)]
    twin = option_twin.run_twin(_plan(), 200, 500, positions)
    ledger = run_ledger(tuple(twin.trades.values()), 100_000, dates=DAYS[200:500])
    assert len(ledger.trades) == len(positions) == len(twin.result.trades)
    assert twin.result.equity == pytest.approx(ledger.equity, rel=1e-9)


@needs_nautilus
def test_a_long_position_opens_the_next_spread_after_each_expiry():
    twin = option_twin.run_twin(_plan(), 200, 500, [_position(1, 299)])
    trades = twin.result.trades
    assert len(trades) >= 8
    assert twin.positions["withSpread"] == 1
    for before, after in zip(trades, trades[1:]):
        assert DAYS.index(after["entryDate"]) == DAYS.index(before["exitDate"]) + 1
    assert {trade["exitReason"] for trade in trades} <= {"expiry", "ownerLoserCut", "end", "signal"}
    # A spread that ends with value is sold: it pays a closing cost also on expiry day.
    assert all((trade["exitFee"] > 0) == (trade["exitPrice"] > 0) for trade in trades if trade["exitReason"] == "expiry")


@needs_nautilus
def test_a_split_does_not_change_the_result():
    # The same days once at the traded prices of a 10-for-1 split on day 230, once split-adjusted with the split named.
    traded = tuple(close * 10 if index < 230 else close for index, close in enumerate(BARS.c))
    named = option_twin.run_twin(_plan(splits={DAYS[230]: 10}, capital=10_000_000), 200, 500, [_position(5, 15), _position(40, 50)])
    plan = _plan(capital=10_000_000)
    plain = option_twin.run_twin(plan, 200, 500, [_position(5, 15), _position(40, 50)])
    market = option_twin.replace(plan.market, close=traded)
    before = option_twin.run_twin(option_twin.replace(plan, market=market), 200, 500, [_position(5, 15)])
    assert named.result.trades[0] == before.result.trades[0]
    assert named.result.trades[0]["longStrike"] > 5 * plain.result.trades[0]["longStrike"]
    assert named.trades[2].long_strike == plain.trades[2].long_strike


@needs_nautilus
def test_a_short_rule_holds_put_spreads():
    twin = option_twin.run_twin(_plan(short=True, options=PUT), 200, 500, [_position(5, 10)])
    (trade,) = twin.result.trades
    assert trade["structure"] == "putDebitVertical"
    assert trade["longStrike"] > trade["shortStrike"]


@needs_nautilus
def test_an_account_that_is_too_small_opens_nothing_and_fails_the_check():
    plan = _plan(capital=5_000, liquidityGateV2=LIQUID)
    twin = option_twin.run_twin(plan, 200, 500, [_position(5, 25)])
    assert twin.result.trades == ()
    assert twin.not_opened["size"] >= 1
    assert twin.positions["withSpread"] == 0
    assert not twin.complete
    report = require_option_twin_cost_pass("trend-following", option_twin.cost_input(plan, twin))
    assert report.failure_reasons == ("empty_trades",)


# ---------------------------------------------------------------- costs


@needs_nautilus
@pytest.mark.parametrize("options", [
    CALL, {**CALL, "longDelta": 0.9, "widthSigma": 0.3},
    {"structure": "putCreditVertical", "dte": {"target": 30, "min": 21}, "widthSigma": 0.5, "maxLossPct": 2}])
def test_the_gate_gets_the_costs_and_the_risk_of_the_run(options):
    # Prices that fall and rise by a lot: spreads end at their maximum loss, at their maximum gain and between.
    rng = random.Random(4)
    closes = [400.0]
    for index in range(1, len(BARS)):
        closes.append(closes[-1] * (1 + rng.gauss(0.004 if index // 25 % 2 else -0.004, 0.012)))
    bars = Bars(BARS.t, *(tuple(closes),) * 4)
    plan = option_twin.parse_twin(_block(options=options), bars, DAYS, 200, False)
    twin = option_twin.run_twin(plan, 200, 500, [_position(1, 299)])
    sent = option_twin.cost_input(plan, twin)
    assert len(sent.trades) == len(twin.result.trades) > 5
    for combo, trade in zip(sent.trades, twin.result.trades, strict=True):
        cost = combo_spread_cost_dollars(combo.legs, combo.contracts, 1.0, combo.model)
        assert cost.total_cost_dollars == pytest.approx(trade["entryFee"] + trade["exitFee"], abs=0.02)
        assert combo.gross_pnl_dollars - cost.total_cost_dollars == pytest.approx(trade["pnl"], abs=0.02)
        assert trade["pnl"] >= -0.02 * combo.nlv_dollars
        assert combo.max_risk_dollars == pytest.approx(trade["contracts"] * trade["entryPrice"])
    assert min(trade["returnOnRisk"] for trade in twin.result.trades) < -0.5
    report = require_option_twin_cost_pass("trend-following", sent)
    assert report.layer1_violations == ()
    tiers = report.combo_stress_report.tiers
    assert tiers.base_1x.total_net_pnl_dollars == pytest.approx(twin.result.equity[-1] - 100_000, abs=0.5)
    # Stress raises the bid/ask part only, by half of it at 1.5 times.
    fees = sum(combo.model.round_trip_sides * 2 * combo.contracts * 0.6753 for combo in sent.trades)
    assert tiers.pass_tier.total_cost_dollars - fees == pytest.approx(1.5 * (tiers.base_1x.total_cost_dollars - fees))


@needs_nautilus
def test_a_complete_loss_stays_inside_the_two_percent_limit():
    # A put credit spread that a crash takes to its maximum loss, closed on the rule's exit with capped closing costs.
    closes = [100.0 if index < 208 else 30.0 for index in range(len(BARS))]
    bars = Bars(BARS.t, *(tuple(closes),) * 4)
    credit = {"structure": "putCreditVertical", "dte": {"target": 30, "min": 21}, "widthSigma": 0.5, "maxLossPct": 2}

    def run(capital: float):
        plan = option_twin.parse_twin(_block(options=credit, capital=capital, rate=[0.0] * 500), bars, DAYS, 200, False)
        twin = option_twin.run_twin(plan, 200, 500, [_position(5, 9)])
        return twin, require_option_twin_cost_pass("trend-following", option_twin.cost_input(plan, twin))

    (spread,) = run(100_000)[0].trades.values()
    # An account whose 2% is the maximum loss of exactly 20 spreads, to the cent.
    twin, report = run(spread.max_loss * 20 / 0.02 + 0.5)
    (trade,) = twin.result.trades
    assert (trade["contracts"], trade["exitPrice"]) == (20, 0)
    assert trade["pnl"] == pytest.approx(-20 * spread.max_loss, abs=0.05)
    assert report.layer1_violations == ()


# ---------------------------------------------------------------- the gate


def _numbers() -> dict:
    period = {"maxDrawdown": -0.05, "annualReturn": 0.1, "sharpe": 1.0, "profitFactor": None}
    overfitting = {"trials": 1, "deflatedSharpe": 0.99, "pbo": None, "qValue": 0.01}
    return {"outOfSample": period, "overfitting": overfitting, "settings": {"seed": 1}, "costBps": 5,
            "regimes": [{"trades": 2}], "cases": [{}, {}], "finalCase": {"trades": 9},
            "otherCasesThatHold": 1.0, "stress": {"doubleCost": {"sharpe": 0.5}}}


def _gate(family: str, gross: float, liquid: bool | None, complete: bool = True) -> dict:
    model = option_twin.OptionComboCostModel(2.0)
    combo = option_twin.OptionComboTrade(legs=2, gross_pnl_dollars=gross, max_risk_dollars=1_000, model=model)
    twin = option_twin.OptionTwinCostInput([combo], account_nlv_dollars=100_000, liquidity_gate_v2_passed=liquid)
    run = RunResult((1.0, 1.02, 1.04), ({"entryIndex": 1, "pnl": 0.02}, {"entryIndex": 2, "pnl": 0.02}), {})
    return validation._gate({"family": family, "name": "x"}, run, BARS, _numbers(), twin, complete)


@pytest.mark.parametrize(("family", "gross", "liquid", "place"), [
    ("trend-following", 100.0, None, None),
    ("trend-following", -1.0, None, "failed"),
    ("swing-mean-reversion", 100.0, True, None),
    ("swing-mean-reversion", 100.0, None, "notTested"),  # the liquidity result is the only open point
    ("swing-mean-reversion", 100.0, False, "failed"),
    ("swing-mean-reversion", -1.0, None, "failed"),
    ("swing-mean-reversion", -1.0, True, "failed"),
])
def test_the_option_check_is_passed_failed_or_open(family, gross, liquid, place):
    gate = _gate(family, gross, liquid)
    assert [name for name in ("failed", "notTested") if "stage2OptionTwin" in gate[name]] == ([place] if place else [])
    assert gate["optionTwin"]["passed"] is (place is None)
    assert [level["spreadMultiple"] for level in gate["optionTwin"]["costLevels"]] == [0, 1, 1.5, 2]


@pytest.mark.parametrize("liquid", [True, None])
def test_a_position_without_a_spread_fails_the_option_check(liquid, monkeypatch):
    evaluate = validation.evaluate_strategy_family_gate
    monkeypatch.setattr(validation, "evaluate_strategy_family_gate",
                        lambda **values: validation.replace(evaluate(**values), status="pilot-only",
                                                            warnings=("low_power_pilot", "other")))
    whole = _gate("swing-mean-reversion", 100.0, True)
    assert (whole["status"], whole["warnings"]) == ("pilot-only", ["low_power_pilot", "other"])
    gate = _gate("swing-mean-reversion", 100.0, liquid, complete=False)
    assert (gate["status"], gate["warnings"]) == ("fail", ["other"])
    assert "stage2OptionTwin" in gate["failed"]
    assert "stage2OptionTwin" not in gate["notTested"]
    assert gate["optionTwin"]["passed"] is False
    assert "positions_without_spread" in gate["optionTwin"]["failureReasons"]


@pytest.mark.parametrize(("skipped", "spreads", "complete"), [
    ({}, 2, True), ({}, 1, False), ({"size": 1}, 2, False), ({"degenerate": 4}, 2, False)])
def test_a_twin_is_complete_when_every_position_had_its_spreads(skipped, spreads, complete):
    positions = {"total": 3, "withSpread": spreads, "endedOnFirstDay": 1}
    assert option_twin.TwinRun({}, run_ledger([]), skipped, positions).complete is complete


# ---------------------------------------------------------------- the command

BUY_WEEKS = "def decide(h):\n    return 'enter' if len(h) // {span} % 2 else 'exit'\n"


def _request(**changes) -> dict:
    cases = [{"id": f"span-{span}", "spec": {"rule": {"kind": "python", "source": BUY_WEEKS.format(span=span)},
                                            "costBps": 5}} for span in (9, 10)]
    return {"name": "weeks", "family": "trend-following", "bars": SPY, "cases": cases,
            "priorTrials": {"count": 0, "sharpeVariance": None}, "optionTwin": _block(),
            "settings": {"trainBars": 200, "testBars": 100, "paths": 2, "horizonBars": 30, "warmupBars": 40, "workers": 2},
            **changes}


@needs_nautilus
def test_the_report_has_the_option_twin_and_the_rest_does_not_change():
    report = validation.validate(_request())
    json.dumps(report, allow_nan=False)
    twin = report["optionTwin"]
    assert twin["priceBasis"] == "model"
    assert twin["positions"]["total"] == report["outOfSample"]["trades"]
    assert twin["positions"]["withSpread"] > 0
    assert twin["outOfSample"]["trades"] == len(twin["spreads"])
    assert report["curve"]["optionTwin"][-1] - 1 == pytest.approx(twin["outOfSample"]["totalReturn"])
    assert len(report["curve"]["optionTwin"]) == len(report["curve"]["t"])
    assert "stage2OptionTwin" not in report["gate"]["notTested"]
    assert report["gate"]["executionAuthority"] == "none"
    plain = validation.validate({name: value for name, value in _request().items() if name != "optionTwin"})
    assert "optionTwin" not in plain
    assert plain["gate"]["notTested"] == ["stage2OptionTwin"]
    for part in ("outOfSample", "folds", "overfitting", "stress", "playForward", "cases"):
        assert plain[part] == report[part]


def _bars_with_long_moves(size: int = 2200) -> dict:
    """Daily bars that rise for three weeks after a hard fall and drift sideways after that: an edge that lasts long
    enough for an option spread that opens one close later."""
    rng = random.Random(11)
    opens, closes, close, left = [], [], 100.0, 0
    for _ in range(size):
        opens.append(close)
        if left == 0 and rng.random() < 0.08:
            change, left = -0.03, 15
        else:
            change, left = (rng.gauss(0.0042, 0.003), left - 1) if left else (rng.gauss(-0.0012, 0.003), 0)
        close *= 1 + change
        closes.append(close)
    return {"t": [86_400_000 * (15_000 + index) for index in range(size)], "o": opens, "c": closes,
            "h": [max(pair) for pair in zip(opens, closes)], "l": [min(pair) for pair in zip(opens, closes)]}


@needs_nautilus
def test_a_rule_with_a_real_edge_passes_the_complete_gate():
    # Positive control: with the option twin and a liquidity result nothing stays open, and the status can be pass.
    source = ("days = 0\ndef decide(h):\n    global days\n    if len(h) < 2: return None\n"
              "    if h.c[-1] / h.c[-2] < {limit}:\n        days = {hold}\n        return 'enter'\n"
              "    days -= 1\n    return None if days > 0 else 'exit'\n")
    cases = [{"id": f"hold-{hold}", "spec": {"rule": {"kind": "python", "source": source.format(limit=0.98, hold=hold)},
                                            "costBps": 1}} for hold in (12, 13, 14, 15)]
    cases.append({"id": "never", "spec": {"rule": {"kind": "python", "source": "def decide(h): return None"}, "costBps": 1}})
    bars = _bars_with_long_moves()
    report = validation.validate(_request(
        name="fall", family="swing-mean-reversion", bars=bars, cases=cases,
        optionTwin=_block(len(bars["t"]), liquidityGateV2=LIQUID),
        settings={"paths": 2, "horizonBars": 60, "warmupBars": 40, "workers": 2, "trainBars": 500, "testBars": 200}))
    assert (report["gate"]["failed"], report["gate"]["notTested"]) == ([], [])
    assert report["gate"]["status"] == "pass"
    assert report["gate"]["executionAuthority"] == "none"
    assert report["gate"]["optionTwin"]["costLevels"][2]["netPnl"] > 0


SHORT = {"rule": {"kind": "dsl", "definition": {**triple_rsi.cases()[0]["spec"]["rule"]["definition"], "side": "short"}},
         "costBps": 5}


@pytest.mark.parametrize(("changes", "message"), [
    ({"extra": 1}, "optionTwin needs"),
    ({"symbol": "AAPL"}, "symbol must be one of SPY"),
    ({"symbol": ["SPY"]}, "symbol must be one of SPY"),
    ({"options": None}, "options must be an object with a structure"),
    ({"options": {**CALL, "structure": ["callDebitVertical"]}}, "options must be an object with a structure"),
    ({"options": {**CALL, "structure": "nakedPut"}}, "structure must be one of"),
    ({"options": {**CALL, "widthSigma": 10**400}}, "optionTwin.options: "),
    ({"options": {**CALL, "maxLossPct": 3}}, "the cap is 2%"),
    ({"options": {**CALL, "profitTakePct": 50, "exitDte": 21}}, "remove profitTakePct, exitDte"),
    ({"options": PUT}, "earns when the price falls, but the rule is long"),
    ({"options": {**CALL, "structure": "callCreditVertical"}}, "earns when the price falls, but the rule is long"),
    ({"ivIndex": [20.0]}, "ivIndex needs one value per bar"),
    ({"ivIndex": "x"}, "ivIndex needs one value per bar"),
    ({"ivIndex": [0.2] * 500}, "ivIndex at bar 0 must be from 1 to"),
    ({"ivIndex": [None] * 201 + [20.0] * 299}, r"ivIndex at bar 200 .*null only before bar 200"),
    ({"ivIndex": [None] * 200 + [20.0] * 300}, None),
    ({"rate": [4.5] * 500}, "rate at bar 0 must be from 0 to 0.25"),
    ({"rate": [-0.001] * 500}, "rate at bar 0 must be from 0 to 0.25"),
    ({"rate": [True] * 500}, "rate at bar 0"),
    ({"ivIndex": [5000.0] * 500}, "ivIndex at bar 0 must be from 1 to 400"),
    ({"capital": 0.001}, "capital must be from 1,000 to 1,000,000,000"),
    ({"capital": 1e15}, "capital must be from 1,000 to 1,000,000,000"),
    ({"splits": [1]}, "splits must be an object"),
    ({"splits": {"2020": 2}}, "splits: '2020' needs a day"),
    ({"splits": {f"20{year}-01-02": 100 for year in range(20, 30)}}, "all ratios together must be from"),
    ({"splits": {"2020-04-29": 0}}, "splits: '2020-04-29' needs a day"),
    ({"splits": {"2020-04-29": None}}, "splits: '2020-04-29' needs a day"),
    ({"liquidityGateV2": True}, "liquidityGateV2 needs passed"),
    ({"liquidityGateV2": {"passed": True, "source": " "}}, "liquidityGateV2 needs passed"),
])
def test_input_errors(changes, message, monkeypatch):
    # No case may start before the whole request is checked.
    def started(*_arguments, **_options):
        raise AssertionError("started")

    monkeypatch.setattr(validation, "ProcessPoolExecutor", started)
    request = _request(optionTwin=_block(**changes))
    if message is None:
        with pytest.raises(AssertionError, match="started"):
            validation.validate(request)
        return
    with pytest.raises(InputError, match=message):
        validation.validate(request)


def test_the_side_of_the_rule_decides_the_structure(monkeypatch):
    monkeypatch.setattr(validation, "ProcessPoolExecutor", lambda *_a, **_k: pytest.fail("started"))
    settings = {"trainBars": 200, "testBars": 100, "horizonBars": 30, "warmupBars": 250}
    with pytest.raises(InputError, match="earns when the price rises, but the rule is short"):
        validation.validate(_request(cases=[{"id": "short", "spec": SHORT}], settings=settings))


def test_two_bars_of_one_date_are_refused():
    with pytest.raises(InputError, match="one bar per date"):
        option_twin.parse_twin(_block(), BARS, [DAYS[0], *DAYS[:-1]], 200, False)


def test_triple_rsi_request_with_the_option_twin(tmp_path):
    (tmp_path / "SPY.csv").write_text("date,open,high,low,close\n2020-03-24,1,3,0.5,2\n2020-03-25,2,2,2,2\n")
    (tmp_path / "VIX.csv").write_text("date,close\n2020-03-24,61.7\n2020-03-25,64\n")
    (tmp_path / "IRX.csv").write_text("date,close\n2020-03-24,0.02\n2020-03-25,-0.1\n")
    twin = triple_rsi.request(tmp_path / "SPY.csv", tmp_path)["optionTwin"]
    assert (twin["symbol"], twin["ivIndex"], twin["rate"]) == ("SPY", [61.7, 64], [0.0002, 0.0])
    assert twin["options"]["structure"] == "callDebitVertical"
    assert "optionTwin" not in triple_rsi.request(tmp_path / "SPY.csv")
