"""The validation command: published values, walk-forward without later data, joined runs and play-forward paths.

The end-to-end tests need nautilus-trader. Synthetic and committed fixture data only: no network or broker.
"""
import json
import math
import os
import random
import signal
import statistics
import subprocess
import sys
import time
from pathlib import Path

import pytest

from backtesting import play_forward, validation
from nautilus_backtest import engine
from nautilus_backtest.bars import Bars, InputError
from nautilus_backtest.engine import RunResult
from nautilus_backtest.sealed import SealError
from nautilus_backtest.signals import Compiled, RunOptions
from strategies.triple_rsi import validation as triple_rsi

RESEARCH = Path(__file__).resolve().parents[1]
SPY = json.loads((RESEARCH / "tests/fixtures/nautilus_backtest/golden.json").read_text())["bars"]["SPY"]
BARS = Bars.from_columns(SPY)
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

# ---------------------------------------------------------------- statistics


def test_published_sharpe_spreads():
    # Lopez de Prado, Lipton and Zoonekynd (2025): 24 months, mean 3.6%, deviation 7.9%.
    values = (0.036 / 0.079, -2.448, 10.164)
    assert math.sqrt(validation._sharpe_spread(*values, 0.2) / 24) == pytest.approx(0.379, abs=5e-4)
    assert math.sqrt(validation._sharpe_spread(*values, 0.0) / 24) == pytest.approx(0.329, abs=5e-4)
    # Bailey and Lopez de Prado (2012): 59.895 months for an annual Sharpe ratio of 2 to beat 1.
    sharpe, benchmark = 2 / math.sqrt(12), 1 / math.sqrt(12)
    spread = validation._sharpe_spread(sharpe, -0.72, 5.78, 0.0)
    assert 1 + spread * (validation.CONFIDENCE_Z / (sharpe - benchmark)) ** 2 == pytest.approx(59.895, abs=1e-3)


def test_track_record_length_is_where_the_probability_reaches_95_percent():
    rng = random.Random(3)
    returns = [rng.gauss(0.0006, 0.01) for _ in range(3000)]
    needed = validation.minimum_track_record(returns)
    assert (validation.probabilistic_sharpe(returns) >= 0.95) == (len(returns) >= needed)
    assert validation.probabilistic_sharpe(returns, 1.0) < 1e-6
    assert validation.minimum_track_record([-value for value in returns]) is None
    assert validation.probabilistic_sharpe([0.0] * 50) == 0.5


def test_serial_correlation_lowers_the_probability():
    rng = random.Random(5)
    noise = [rng.gauss(0.0004, 0.01) for _ in range(2000)]
    smooth = [0.0004 + 0.6 * (left - 0.0004) + 0.8 * (right - 0.0004) for left, right in zip(noise, noise[1:])]
    sharpe, skew, kurtosis, lagged = validation._moments(smooth)
    simple = statistics.NormalDist().cdf(
        sharpe * math.sqrt(len(smooth) - 1) / math.sqrt(validation._sharpe_spread(sharpe, skew, kurtosis, 0.0)))
    assert lagged > 0.4
    assert validation.probabilistic_sharpe(smooth) < simple


# ---------------------------------------------------------------- walk-forward and joined runs


def _case(returns, signals=None, **compiled) -> validation._Case:
    size = len(returns)
    return validation._Case(
        Compiled(signals=tuple(signals or [0] * size), exits=None, stop_distance=None, target_distance=None, **compiled),
        RunOptions(cost_bps=5, stop_loss_pct=0, take_profit_pct=0, costs=None), {}, RunResult((), (), {}), tuple(returns))


def _random_returns(seed: int, size: int = 600) -> list[float]:
    rng = random.Random(seed)
    return [0.0, *(rng.gauss(0.0002, 0.01) for _ in range(size - 1))]


def test_walk_forward_picks_do_not_change_with_later_returns():
    settings = validation.Settings(trainBars=200, testBars=90)
    streams = {name: _random_returns(seed) for seed, name in enumerate("abc")}
    folds = validation._walk_forward({name: _case(values) for name, values in streams.items()}, settings, 600, 252)
    assert [fold["test"] for fold in folds] == [[240, 330], [330, 420], [420, 510], [510, 600]]
    assert all(fold["train"] == [fold["test"][0] - 200, fold["test"][0]] for fold in folds)
    for fold in folds:
        first = fold["test"][0]
        changed = {name: _case([*values[:first], *_random_returns(90 + seed)[first:]])
                   for seed, (name, values) in enumerate(streams.items())}
        again = validation._walk_forward(changed, settings, 600, 252)
        assert [item["case"] for item in again if item["test"][0] <= first] == [
            item["case"] for item in folds if item["test"][0] <= first]
        # One extreme return on the first test bar: a window that is one bar too long would pick another case.
        for name in streams:
            peek = {key: _case([*values[:first], 10.0 if key == name else -0.5, *values[first + 1:]])
                    for key, values in streams.items()}
            picked = next(item for item in validation._walk_forward(peek, settings, 600, 252) if item["test"][0] == first)
            assert picked["case"] == fold["case"]
        best = max(streams, key=lambda name: validation._annual_sharpe(streams[name][first - 200:first], 252))
        assert fold["case"] == best


def test_joined_decisions_come_from_the_case_of_each_window():
    cases = {"a": _case([0.0] * 10, [1] * 10), "b": _case([0.0] * 10, [-1] * 10)}
    folds = [{"case": "b", "test": [4, 6]}, {"case": "a", "test": [6, 8]}, {"case": "b", "test": [8, 10]}]
    joined = validation._join(cases, folds)
    assert joined.signals[4:] == (-1, -1, 1, 1, -1, -1)
    assert validation._late(joined).signals[4:] == (-1, -1, -1, 1, 1, -1)
    assert validation._late(joined).signals[0] == 0


def test_definitions_with_other_stops_are_refused_before_the_runs(monkeypatch):
    monkeypatch.setattr(validation, "ProcessPoolExecutor", None)  # a run would fail
    rule = {"kind": "smaCross", "fast": 5, "slow": 20}
    cases = [{"id": str(stop), "spec": {"rule": rule, "costBps": 5, "stopLossPct": stop, "takeProfitPct": 0}}
             for stop in (0, 8)]
    with pytest.raises(InputError, match="percent stops"):
        validation.validate(_request(cases=cases))


def test_cases_with_other_constants_cannot_be_joined():
    trail = {"breakevenR": 1, "trail": {"activateR": 1, "multiple": 3, "atr": (1.0, 2.0)}}
    first = _case([0.0, 0.0], management=trail)
    same = _case([0.0, 0.0], management={**trail, "trail": {**trail["trail"], "atr": (5.0, 6.0)}})
    other = _case([0.0, 0.0], management={**trail, "breakevenR": 2})
    assert validation._constants(first) == validation._constants(same)
    assert validation._constants(first) != validation._constants(other)
    assert validation._constants(first) != validation._constants(_case([0.0, 0.0]))
    assert validation._late(first.compiled).management["trail"]["atr"][1] == 1.0
    assert first.compiled.management["trail"]["atr"] == (1.0, 2.0)


def test_a_case_without_entries_can_be_joined_with_a_case_that_has_stops():
    stops = _case([0.0, 0.0], [1, 0])
    stops = validation.replace(stops, compiled=validation.replace(stops.compiled, stop_distance=(1.0, 1.0)))
    filled = validation._with_all_distances({"stops": stops, "never": _case([0.0, 0.0]), "no-stop": _case([0.0, 0.0], [1, 0])})
    assert validation._constants(filled["never"]) == validation._constants(filled["stops"])
    assert all(math.isnan(value) for value in filled["never"].compiled.stop_distance)
    assert validation._constants(filled["no-stop"]) != validation._constants(filled["stops"])


def test_share_of_the_other_cases_that_hold():
    sharpes = {"picked": 1.0, "above": 0.5, "below": 0.49, "loss": -1.0}
    assert validation._share_that_holds(sharpes, "picked") == pytest.approx(1 / 3)
    assert validation._share_that_holds(sharpes, "loss") == 0
    assert validation._share_that_holds({"picked": 1.0}, "picked") is None


def test_regime_labels_use_earlier_bars_only():
    rng = random.Random(1)
    closes = [100.0]
    for _ in range(399):
        closes.append(closes[-1] * (1 + rng.gauss(0, 0.01)))
    times = tuple(86_400_000.0 * index for index in range(1, 401))
    labels = validation._regime_labels(Bars(times, *(tuple(closes),) * 4))
    changed = [*closes[:300], *(1.0 for _ in range(100))]
    again = validation._regime_labels(Bars(times, *(tuple(changed),) * 4))
    assert labels[:200] == [None] * 200
    assert None not in labels[200:]
    assert again[:301] == labels[:301]
    assert again[302].startswith("falling")


def test_overfitting_counts_earlier_trials():
    cases = {name: _case(_random_returns(seed, 1700)) for seed, name in enumerate("abcd")}
    alone = validation._overfitting(cases, (0, 0.0), 252)
    counted = validation._overfitting(cases, (360, 0.0002), 252)
    assert (alone["trials"], counted["trials"]) == (4, 364)
    assert counted["sharpeVariance"] >= 0.0002
    assert counted["luckSharpe"] > alone["luckSharpe"]
    assert counted["deflatedSharpe"] < alone["deflatedSharpe"]
    p_values = sorted(1 - validation.probabilistic_sharpe(case.returns[1:]) for case in cases.values())
    assert alone["qValue"] == pytest.approx(min(value * 4 / rank for rank, value in enumerate(p_values, 1)))
    assert counted["qValue"] == pytest.approx(min(1, *(value * 364 / rank for rank, value in enumerate(p_values, 1))))
    assert counted["qValue"] > alone["qValue"]
    assert 0 <= counted["pbo"] <= 1
    single = validation._overfitting({"a": cases["a"]}, (0, 0.0), 252)
    assert single["pbo"] is None
    assert single["luckSharpe"] == 0
    assert single["deflatedSharpeStrict"] == validation.probabilistic_sharpe(cases["a"].returns[1:])
    assert single["deflatedSharpe"] >= single["deflatedSharpeStrict"]
    assert validation._overfitting({"a": cases["a"]}, (360, 0.0002), 252)["deflatedSharpe"] < single["deflatedSharpe"]


# ---------------------------------------------------------------- play-forward


def test_stationary_indexes_are_blocks_of_the_wanted_length():
    indexes = play_forward.stationary_indexes(random.Random(1), 1, 500, 40_000, 21)
    assert min(indexes) == 1
    assert max(indexes) == 499
    follows = sum(right == left + 1 or (left, right) == (499, 1) for left, right in zip(indexes, indexes[1:]))
    assert len(indexes) / (len(indexes) - follows) == pytest.approx(21, rel=0.05)
    with pytest.raises(ValueError, match="stationary_indexes needs"):
        play_forward.stationary_indexes(random.Random(1), 5, 5, 1, 21)


def test_synthetic_bars_keep_the_shape_of_the_drawn_bars():
    path = play_forward.synthetic_bars(BARS, [7, 8, 3], 50)
    assert len(path) == 53
    assert path.c[:50] == BARS.c[-50:]
    for at, index in ((50, 7), (51, 8), (52, 3)):
        for name in ("o", "h", "l", "c"):
            assert getattr(path, name)[at] / path.c[at - 1] == pytest.approx(getattr(BARS, name)[index] / BARS.c[index - 1])
        assert path.v[at] == BARS.v[index]
    assert all(after > before for before, after in zip(path.t, path.t[1:]))
    # All bars once, in order, without the average rise: the path ends where it started.
    level = play_forward.synthetic_bars(BARS, list(range(1, len(BARS))), 2, play_forward.average_log_return(BARS))
    assert level.c[-1] == pytest.approx(BARS.c[-1])


def test_path_result_and_quantile():
    assert play_forward.path_result([1.0, 2.0, 1.0, 1.5]) == (0.5, -0.5)
    assert play_forward.quantile([3.0, 1.0, 2.0], 0.25) == 1.5


# ---------------------------------------------------------------- the command

RANDOM_RULE = """
import random
dice = random.Random({seed})
def decide(h):
    return dice.choice(["enter", "exit", None])
"""


def _request(**changes) -> dict:
    cases = [{"id": f"random-{seed}", "spec": {"rule": {"kind": "python", "source": RANDOM_RULE.format(seed=seed)},
                                              "dataAccess": "sealed", "costBps": 5}} for seed in range(3)]
    return {"name": "random rule", "family": "swing-mean-reversion", "bars": SPY, "cases": cases,
            "priorTrials": {"count": 0, "sharpeVariance": None},
            "settings": {"trainBars": 200, "testBars": 100, "paths": 4, "horizonBars": 30, "warmupBars": 40, "workers": 2},
            **changes}


@needs_nautilus
def test_a_random_rule_gets_a_complete_report_and_does_not_pass():
    report = validation.validate(_request())
    json.dumps(report, allow_nan=False)
    assert report["gate"]["status"] == "fail"
    assert {"oosSharpe", "deflatedSharpe"} <= set(report["gate"]["failed"])
    assert report["gate"]["executionAuthority"] == "none"
    assert [fold["test"] for fold in report["folds"]] == [[200, 300], [300, 400], [400, 500]]
    period = report["outOfSample"]
    assert period["trades"] == sum(fold["testTrades"] for fold in report["folds"]) == sum(
        row["trades"] for row in report["years"])
    compounded = math.prod(1 + fold["testReturn"] for fold in report["folds"]) - 1
    assert compounded == pytest.approx(period["totalReturn"])
    assert report["stress"]["doubleCost"]["totalReturn"] < period["totalReturn"]
    assert report["curve"]["strategy"][-1] - 1 == pytest.approx(period["totalReturn"])
    assert [row["market"] for row in report["playForward"]] == ["past average rise", "no average rise"]
    assert all(len(row["totals"]) == 4 for row in report["playForward"])
    assert len({case["decisionsSha256"] for case in report["cases"]}) == 3
    assert validation.validate(_request()) == report  # the same request gives the same report


@needs_nautilus
def test_the_gate_gets_the_numbers_of_the_report(monkeypatch):
    calls, paths, runs = [], [], []
    gate, run = validation.evaluate_strategy_family_gate, validation._run

    def capture_gate(**arguments):
        calls.append(arguments)
        return gate(**arguments)

    def capture_run(bars, compiled, options, capital):
        runs.append((bars, compiled, options))
        return run(bars, compiled, options, capital)

    def capture_paths(_pool, bars, spec, settings):
        paths.append((bars, spec, settings))
        return []

    monkeypatch.setattr(validation, "evaluate_strategy_family_gate", capture_gate)
    monkeypatch.setattr(validation, "_run", capture_run)
    monkeypatch.setattr(validation, "_play_forward", capture_paths)
    request = _request(priorTrials={"count": 7, "sharpeVariance": 0.001})
    report = validation.validate(request)
    period, overfitting = report["outOfSample"], report["overfitting"]
    (sent,) = calls
    assert (sent["trials_total"], sent["trades_oos"]) == (10, period["trades"])
    assert (sent["pbo"], sent["fdr_q_value"]) == (overfitting["pbo"], overfitting["qValue"])
    assert (sent["oos_sharpe"], sent["oos_max_drawdown"]) == (period["sharpe"], period["maxDrawdown"])
    assert sent["deflated_sharpe_probability"] == overfitting["deflatedSharpe"]
    assert sent["neighbour_pass_share"] == report["otherCasesThatHold"]
    returns = {case["id"]: validation._returns(run(BARS, *validation.sealed_plan(BARS, case["spec"])[:2], None).equity)
               for case in request["cases"]}  # returns[i] belongs to bar i + 1; the first test bar is 200
    shares = {name: statistics.fmean(values[199:]) / statistics.stdev(values[199:]) for name, values in returns.items()}
    assert sent["neighbour_pass_share"] == validation._share_that_holds(shares, report["folds"][-1]["case"])
    assert sent["seed"] == "random rule:20261230"
    assert sent["zero_drawdown_positive_cagr"] is False
    assert sent["trades_total"] == next(
        case["trades"] for case in report["cases"] if case["id"] == report["folds"][-1]["case"])
    assert sent["equity_cost_stress"].stressed_oos_sharpe == report["stress"]["doubleCost"]["sharpe"]
    assert sent["equity_cost_stress"].cost_bps == 5
    assert (sent["bars_count"], sent["years_covered"]) == (500, pytest.approx(500 / 252, rel=0.01))
    assert sent["regime_split_validated"] == (sent["regimes_covered"] > 1)
    assert sent["calmar"] == pytest.approx(period["annualReturn"] / -period["maxDrawdown"])
    gains, losses = ([abs(value) for value in sent["oos_returns"] if value * sign > 0] for sign in (1, -1))
    assert sent["avg_win_to_loss_ratio"] == pytest.approx(statistics.fmean(gains) / statistics.fmean(losses))
    assert sent["profit_factor"] == period["profitFactor"]
    marks = [report["curve"]["strategy"][at] for at in (0, 100, 199, 299)]
    assert sent["profitable_folds"] == sum(after > before for before, after in zip(marks, marks[1:]))
    assert sent["regimes_covered"] == sum(row["trades"] > 0 for row in report["regimes"])
    assert math.prod(1 + value for value in sent["oos_returns"]) - 1 == pytest.approx(period["totalReturn"], abs=1e-6)
    # Three runs over the test windows: as decided, at double cost, one bar late.
    assert [options.cost_bps for _, _, options in runs] == [5, 10, 5]
    assert all(bars.t == BARS.t[200:] for bars, _, _ in runs)
    assert runs[2][1].signals[1:] == runs[0][1].signals[:-1]
    # The play-forward uses the pick of the last window.
    assert paths[0][1] == next(case["spec"] for case in request["cases"] if case["id"] == report["folds"][-1]["case"])


def _numbers(**changes) -> dict:
    period = {"maxDrawdown": -0.05, "annualReturn": 0.1, "sharpe": 1.0, "profitFactor": None}
    overfitting = {"trials": 1, "deflatedSharpe": 0.99, "pbo": None, "qValue": 0.01}
    return {"outOfSample": period, "overfitting": overfitting, "settings": {"seed": 1}, "costBps": 5,
            "regimes": [{"trades": 2}, {"trades": 0}], "cases": [{}], "finalCase": {"trades": 9},
            "otherCasesThatHold": None, "stress": {"doubleCost": {"sharpe": 0.5}}, **changes}


@pytest.mark.parametrize(("family", "count", "missing"), [
    ("swing-mean-reversion", 1, ["stage2OptionTwin", "pbo", "neighbours"]),
    ("swing-mean-reversion", 2, ["stage2OptionTwin"]),
    ("trend-following", 1, ["stage2OptionTwin", "pbo"]),
    ("macro-regime", 2, ["stage2OptionTwin", "binomialBaseline"]),
])
def test_checks_without_an_input_are_listed_apart(family, count, missing):
    # A rule without a losing trade: its ratios of wins to losses are not failures.
    trades = tuple({"entryIndex": at, "pnl": 0.02} for at in (1, 2, 3))
    gate = validation._gate({"family": family, "name": "x"}, RunResult((1.0, 1.02, 1.04, 1.06), trades, {}), BARS,
                            _numbers(cases=[{}] * count))
    assert gate["notTested"] == missing
    assert not {"profitFactor", "avgWinToLoss", *missing} & set(gate["failed"])
    assert "regimeSplit" in gate["failed"]  # trades in one regime only: a value, not a missing input


def test_a_run_without_a_fall_has_no_calmar_ratio_to_fail(monkeypatch):
    calls = []
    gate = validation.evaluate_strategy_family_gate
    monkeypatch.setattr(validation, "evaluate_strategy_family_gate", lambda **sent: calls.append(sent) or gate(**sent))
    period = {"maxDrawdown": 0.0, "annualReturn": 0.1, "sharpe": 1.0, "profitFactor": None}
    trades = tuple({"entryIndex": at, "pnl": 0.02} for at in (1, 2, 3))
    run = RunResult((1.0, 1.02, 1.04, 1.06), trades, {})
    report = validation._gate({"family": "trend-following", "name": "x"}, run, BARS, _numbers(outOfSample=period))
    assert (calls[0]["calmar"], calls[0]["zero_drawdown_positive_cagr"]) == (None, True)
    assert "calmar" not in report["failed"]


@needs_nautilus
def test_play_forward_paths_start_at_the_last_real_bar(monkeypatch):
    class Direct:
        @staticmethod
        def map(function, jobs, chunksize):
            assert chunksize
            return map(function, jobs)

    seen = []
    run = validation._run
    monkeypatch.setattr(validation, "_run", lambda bars, *rest: seen.append(bars) or run(bars, *rest))
    settings = validation.Settings(paths=3, horizonBars=30, warmupBars=40)
    spec = {"rule": {"kind": "python", "source": "def decide(h): return 'enter'"}, "costBps": 5}
    rising, level = validation._play_forward(Direct, BARS, spec, settings)
    assert all((len(bars), bars.c[0]) == (31, BARS.c[-1]) for bars in seen)
    rise = play_forward.average_log_return(BARS)
    for number in range(3):  # the same drawn bars, once with and once without the average rise
        assert math.log(seen[number].c[-1] / seen[number + 3].c[-1]) == pytest.approx(30 * rise)
    assert rising["buyHold"]["returnP50"] > level["buyHold"]["returnP50"]


def _descendants(pid: int) -> set[int]:
    found = set()
    for path in Path(f"/proc/{pid}/task").glob("*/children"):
        for child in map(int, path.read_text().split()):
            found |= {child} | _descendants(child)
    return found


@pytest.mark.skipif(sys.platform != "linux", reason="needs /proc")
def test_no_run_goes_on_after_the_command_is_killed(tmp_path):
    loop = {"rule": {"kind": "python", "source": "def decide(h):\n    while True: pass"}, "costBps": 5}
    path = tmp_path / "request.json"
    path.write_text(json.dumps(_request(cases=[{"id": str(at), "spec": loop} for at in range(2)])))
    command = subprocess.Popen([sys.executable, "-B", "-m", "backtesting.validation", str(path), str(tmp_path / "out.json")],
                               cwd=RESEARCH, env={**os.environ, "PYTHONPATH": str(RESEARCH)})
    deadline = time.monotonic() + 60
    children: set[int] = set()
    while sum(b"sealed_child" in Path(f"/proc/{pid}/cmdline").read_bytes() for pid in children) < 2:
        assert time.monotonic() < deadline
        time.sleep(0.2)
        children = {pid for pid in _descendants(command.pid) if Path(f"/proc/{pid}").exists()}
    command.kill()
    command.wait()
    end = time.monotonic() + 10
    while (left := [pid for pid in children if Path(f"/proc/{pid}").exists()]) and time.monotonic() < end:
        time.sleep(0.1)
    for pid in left:
        os.kill(pid, signal.SIGKILL)
    assert left == []


def _bars_with_an_edge(size: int = 2200) -> dict:
    """Daily bars where about one day in eight falls hard and the next day rises: a real edge for a dip buyer."""
    rng = random.Random(11)
    opens, closes, close, fell = [], [], 100.0, False
    for _ in range(size):
        opens.append(close)
        rise = rng.gauss(0.009, 0.002) if fell else rng.gauss(0.0002, 0.003)
        fell = not fell and rng.random() < 0.125
        close *= 1 + (-0.012 if fell else rise)
        closes.append(close)
    return {"t": [86_400_000 * (15_000 + index) for index in range(size)], "o": opens, "c": closes,
            "h": [max(pair) for pair in zip(opens, closes)], "l": [min(pair) for pair in zip(opens, closes)]}


@needs_nautilus
def test_a_rule_with_a_real_edge_fails_no_check():
    # Positive control: the gate can say yes. Only the option test, which this command does not run, stays open.
    dips = [("def decide(h):\n    if len(h) < 2: return None\n"
             f"    return 'enter' if h.c[-1] / h.c[-2] < {limit} else 'exit'\n") for limit in (0.995, 0.993, 0.991, 0.9895)]
    cases = [{"id": f"case-{at}", "spec": {"rule": {"kind": "python", "source": source}, "costBps": 1}}
             for at, source in enumerate([*dips, RANDOM_RULE.format(seed=1)])]
    report = validation.validate(_request(name="dip", bars=_bars_with_an_edge(), cases=cases, settings={
        "paths": 4, "horizonBars": 60, "warmupBars": 40, "workers": 2, "trainBars": 500, "testBars": 200}))
    assert report["gate"]["failed"] == []
    assert report["gate"]["notTested"] == ["stage2OptionTwin"]
    assert report["finalCase"]["id"] != "case-4"


@needs_nautilus
def test_a_cheating_case_stops_the_command():
    cheat = {"id": "cheat", "spec": {"rule": {"kind": "python", "source": "def decide(h): return h.c[len(h)]"},
                                     "costBps": 5}}
    with pytest.raises(SealError, match="IndexError"):
        validation.validate(_request(cases=[cheat]))


def _spec(**fields) -> dict:
    return {"rule": {"kind": "python", "source": "def decide(h): pass"}, "costBps": 5, **fields}


def _changed_bars(**columns) -> dict:
    return {**SPY, **{name: [value, *SPY[name][1:]] for name, value in columns.items()}}


SMA = {"rule": {"kind": "smaCross", "fast": 5, "slow": 60}, "costBps": 5, "stopLossPct": 0, "takeProfitPct": 0}


@pytest.mark.parametrize(("changes", "message"), [
    ({"extra": 1}, "Unknown request fields: extra"),
    ({"name": ""}, "needs a name"),
    ({"family": "none"}, "family must be one of"),
    ({"family": "leaps-options"}, "family must be one of"),
    ({"family": ["swing-mean-reversion"]}, "family must be one of"),
    ({"priorTrials": None}, "priorTrials needs count"),
    ({"priorTrials": {"count": -1, "sharpeVariance": None}}, "priorTrials.count"),
    ({"priorTrials": {"count": 1, "sharpeVariance": 0}}, "sharpeVariance must be a number above 0"),
    ({"priorTrials": {"count": 1, "sharpeVariance": None}}, "null only when count is 0"),
    ({"bars": {"t": [1, 2]}}, "bars needs the number lists"),
    ({"bars": None}, "bars needs the number lists"),
    ({"bars": _changed_bars(c=None)}, "Bar 0 needs four prices above 0"),
    ({"bars": _changed_bars(o=-1)}, "Bar 0 needs four prices above 0"),
    ({"bars": _changed_bars(h=1)}, "Bar 0 has a price outside"),
    ({"bars": _changed_bars(t=SPY["t"][5])}, "strictly increasing"),
    ({"bars": {**SPY, "v": [1]}}, "equal length"),
    ({"bars": {**SPY, "t": [7 * 86_400_000 * index for index in range(1, 501)]}}, "needs daily bars"),
    ({"settings": [1]}, "settings must be an object"),
    ({"settings": {"trainBars": 200, "testBars": 100, "warmupBars": 40, "horizonBars": 19_990}}, "At most 20000 bars"),
    ({"settings": {"folds": 3}}, "Unknown settings: folds"),
    ({"settings": {"trainBars": 450}}, "too few"),
    ({"settings": {"trainBars": 50, "testBars": 5, "warmupBars": 9}}, None),
    ({"settings": {"trainBars": 100, "testBars": 50, "warmupBars": 900}}, "warmupBars must be at most"),
    ({"settings": {"trainBars": 1.5}}, "trainBars must be a whole number"),
    ({"settings": {"trainBars": 200, "testBars": 100, "warmupBars": 59}, "cases": [{"id": "a", "spec": SMA}]},
     "warmupBars is too small for case a"),
    ({"cases": []}, "at least one parameter set"),
    ({"cases": [{"id": "a"}]}, "text id and a spec"),
    ({"cases": [{"id": "a", "spec": _spec(rule="x")}]}, "a spec with a rule"),
    ({"cases": [{"id": "a", "spec": _spec()}] * 2}, "unique"),
    ({"cases": [{"id": str(at), "spec": _spec()} for at in range(400)]}, "At most 388 cases"),
    ({"cases": [{"id": "a", "spec": _spec(costBps=0)}]}, "proves nothing"),
    ({"cases": [{"id": "a", "spec": _spec(dataAccess="full")}]}, "every case runs sealed"),
    ({"cases": [{"id": "a", "spec": _spec(initialCapital=-5)}]}, "initialCapital must be above 0"),
    ({"cases": [{"id": "a", "spec": _spec(costs={"capital": 1})}]}, "cost profile"),
])
def test_input_errors(changes, message, monkeypatch):
    # No case may start before the whole request is checked.
    def started(*_arguments, **_options):
        raise AssertionError("started")

    monkeypatch.setattr(validation, "ProcessPoolExecutor", started)
    if message is None:  # 90 test windows are allowed
        with pytest.raises(AssertionError, match="started"):
            validation.validate(_request(**changes))
        return
    with pytest.raises(InputError, match=message):
        validation.validate(_request(**changes))


def test_too_many_bars(monkeypatch):
    monkeypatch.setattr(validation, "MAX_BARS", 499)
    with pytest.raises(InputError, match="At most 499 bars"):
        validation.validate(_request())


def test_too_many_windows_and_a_request_that_is_no_object():
    with pytest.raises(InputError, match="at most 100 test windows"):
        validation._settings({"trainBars": 50, "testBars": 5, "warmupBars": 9}, 556)
    with pytest.raises(InputError, match="must be an object"):
        validation.validate([1])


def test_command_exit_status(tmp_path, monkeypatch, capsys):
    request, report = tmp_path / "request.json", tmp_path / "report.json"
    request.write_text(json.dumps(_request(name="")))
    assert validation.main([str(request), str(report)]) == 2
    assert "needs a name" in capsys.readouterr().err
    assert not report.exists()
    broken = tmp_path / "broken.json"
    broken.write_text("{")
    assert validation.main([str(broken), str(report)]) == 2
    assert validation.main([str(tmp_path / "missing.json"), str(report)]) == 2
    assert validation.main([str(request), str(tmp_path / "missing" / "report.json")]) == 2
    assert validation.main([str(request), str(tmp_path)]) == 2
    assert capsys.readouterr().err.count("cannot be written") == 2
    broken.write_bytes(b"\xff\xfe")
    assert validation.main([str(broken), str(report)]) == 2
    assert validation.main([]) == 64
    monkeypatch.setattr(validation, "validate", lambda _request: {"ok": 1})
    assert validation.main([str(request), str(report)]) == 0
    assert json.loads(report.read_text()) == {"ok": 1}

    def missing(_request):
        raise engine.NautilusUnavailable("no engine")

    def killed(_request):
        raise validation.BrokenProcessPool("gone")

    monkeypatch.setattr(validation, "validate", killed)
    assert validation.main([str(request), str(report)]) == 4
    monkeypatch.setattr(validation, "validate", missing)
    assert validation.main([str(request), str(report)]) == 3


def test_triple_rsi_request(tmp_path):
    path = tmp_path / "SPY.csv"
    path.write_text("date,open,high,low,close,adj_close\n2024-01-02,1,3,0.5,2,2\n2024-01-03,2,2,2,2,2\n")
    request = triple_rsi.request(path, paths=9)
    assert request["bars"] == {"o": [1, 2], "h": [3, 2], "l": [0.5, 2], "c": [2, 2],
                               "t": [1704153600000, 1704240000000]}
    assert request["settings"] == {"paths": 9}
    ids = [case["id"] for case in request["cases"]]
    assert len(set(ids)) == 36
    assert "wilder-rsi5-in30-out50-sma200" in ids
    assert request["priorTrials"]["count"] == 360
