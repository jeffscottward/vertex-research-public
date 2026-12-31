"""Sealed backtests: a strategy that tries to read later data must fail, through the command that the web
worker runs (python -m nautilus_backtest run and batch). Synthetic and committed fixture data only.
"""
import json
import os
import subprocess
import sys
import time
from dataclasses import replace
from pathlib import Path

import pytest

from nautilus_backtest import engine, sealed
from nautilus_backtest.bars import Bars, InputError
from nautilus_backtest.sealed import SealError, sealed_plan
from nautilus_backtest.signals import plan_run

RESEARCH = Path(__file__).resolve().parents[1]
GOLDEN = json.loads((RESEARCH / "tests/fixtures/nautilus_backtest/golden.json").read_text())
BARS = {key: Bars.from_columns(columns) for key, columns in GOLDEN["bars"].items()}
DAY_MS = 86_400_000
LATER = 987_654.321  # the close of the last bar; no strategy may see it before that bar
pytestmark = [
    pytest.mark.skipif(sys.platform != "linux", reason="sealed runs need Linux"),
    pytest.mark.filterwarnings("ignore:The 'generic' unit for NumPy timedelta:DeprecationWarning"),
]


def _installed() -> bool:
    if os.environ.get("VERTEX_REQUIRE_NAUTILUS") == "1":
        engine.require()
        return True
    try:
        engine.require()
    except engine.NautilusUnavailable:
        return False
    return True


needs_nautilus = pytest.mark.skipif(not _installed(), reason="nautilus-trader is not installed")


def _columns(size: int = 12) -> dict:
    closes = [100.0 + index for index in range(size - 1)] + [LATER]
    return {"t": [DAY_MS * (index + 1) for index in range(size)], "o": closes, "h": closes, "l": closes, "c": closes}


def _python(body: str, **spec) -> dict:
    return {"rule": {"kind": "python", "source": body}, "dataAccess": "sealed", "costBps": 5, **spec}


def _command(tmp_path: Path, *arguments: str, request: dict) -> subprocess.CompletedProcess:
    path = tmp_path / "request.json"
    path.write_text(json.dumps(request))
    return subprocess.run([sys.executable, "-B", "-m", "nautilus_backtest", *arguments], cwd=RESEARCH,
                          input=json.dumps(request), capture_output=True, text=True, timeout=120,
                          env={**os.environ, "PYTHONPATH": str(RESEARCH)})


# ---------------------------------------------------------------- strategies that cheat

NATIVE = "import ctypes\nlibc = ctypes.CDLL(None, use_errno=True)\ndef decide(h):\n"
CHEATS = {
    "next-bar": ("def decide(h):\n    return 'enter' if h.c[len(h)] > h.c[-1] else 'exit'\n", "IndexError"),
    "request-file": ("def decide(h):\n    return open(REQUEST).read()\n", "PermissionError"),
    "low-level-open": ("import os\ndef decide(h):\n    os.open(REQUEST, 0)\n", "PermissionError"),
    "socket": ("import socket\ndef decide(h):\n    socket.socket()\n", "PermissionError"),
    "new-module": ("import csv\ndef decide(h):\n    return None\n", "ModuleNotFoundError"),
    "program": ("import os\ndef decide(h):\n    os.execv('/bin/cat', ['cat', REQUEST])\n", "PermissionError"),
    "copy-of-itself": ("import os\ndef decide(h):\n    os.fork()\n", "PermissionError"),
    "parent-files": ("import os\ndef decide(h):\n    os.readlink(f'/proc/{os.getppid()}/exe')\n", "PermissionError"),
    "note-for-next-run": ("import os\ndef decide(h):\n    os.symlink('1', REQUEST + '.note')\n", "PermissionError"),
    "parent-memory": (NATIVE + "    raise ValueError((libc.process_vm_readv(1, None, 0, None, 0, 0),"
                      " ctypes.get_errno()))\n", "ValueError: (-1, 1)"),
    "shared-memory": (NATIVE + "    raise ValueError((libc.shmget(77, 4096, 0o1600), ctypes.get_errno()))\n",
                      "ValueError: (-1, 1)"),
    "clock-of-the-parent": ("import os, time\ndef decide(h):\n    time.clock_gettime(~os.getppid() << 3 | 2)\n", "PermissionError"),
    "undo-the-seal": (NATIVE + "    raise ValueError((libc.prctl(22, 0, 0, 0, 0), ctypes.get_errno()))\n",
                      "ValueError: (-1, 1)"),
}


@pytest.mark.parametrize("name", CHEATS)
def test_a_cheating_strategy_stops_the_run(name, tmp_path):
    source, message = CHEATS[name]
    source = f"REQUEST = {str(tmp_path / 'request.json')!r}\n{source}"
    done = _command(tmp_path, "run", "-", request={"bars": _columns(), "spec": _python(source)})
    assert done.returncode == 2, done.stderr
    error = json.loads(done.stdout)["error"]
    assert error.startswith("The sealed strategy stopped")
    assert message in error
    assert not os.path.lexists(tmp_path / "request.json.note")


def test_no_later_price_is_in_the_memory_of_the_strategy():
    # float("...") keeps the searched number out of the constants of the strategy itself.
    source = f"""
import gc
def seen(value):
    return any(isinstance(item, (list, tuple)) and value in item for item in gc.get_objects())
def decide(h):
    if not seen(float("100.0")):
        raise ValueError("the search does not find the first close, so it proves nothing")
    return "enter" if seen(float("{LATER}")) else None
"""
    compiled, _, _ = sealed_plan(Bars.from_columns(_columns()), _python(source))
    assert compiled.signals == (0,) * 11 + (1,)  # only at the last bar, when it is the present


def test_two_runs_share_nothing(tmp_path):
    note = tmp_path / "note"
    source = f"""
import os
KEPT = []
def decide(h):
    KEPT.append(h.c[-1])
    if len(KEPT) != len(h):
        return "enter"
    for action in (lambda: os.symlink("x", {str(note)!r}), lambda: os.mkdir({str(note)!r})):
        try:
            action()
        except OSError:
            continue
        return "enter"
"""
    bars = Bars.from_columns(_columns())
    first, second = (sealed_plan(bars, _python(source)) for _ in range(2))
    assert first[0].signals == second[0].signals == (0,) * 12
    assert first[2] == second[2]
    assert not os.path.lexists(note)


@pytest.mark.parametrize(("source", "message"), [
    ("import os\ndef decide(h):\n    os.write(1, b'{\"i\":0,\"signal\":1,\"exit\":0,\"stop\":null,\"target\":null,"
     "\"leverage\":null,\"trailAtr\":null}\\n')\n", "(before it got the bar|wrong decision record at bar 1)"),
    ("import os\ndef decide(h):\n    os.write(1, b'?\\n')\n", "unreadable answer at bar 0"),
    ("import os\ndef decide(h):\n    os.write(1, b'[' * 60000 + b'\\n')\n", "unreadable answer at bar 0"),
    ("import os\ndef decide(h):\n    os.write(1, b'x' * 70000)\n", "wrote too much at bar 0"),
    ("import os\ndef decide(h):\n    os._exit(0) if len(h) == 4 else None\n", "ended at bar 3"),
    ("def decide(h):\n    while len(h) == 3:\n        pass\n", "did not answer in time at bar 2"),
    ("import os\ndef decide(h):\n    os.read(0, 1)\n", "did not answer in time at bar 0"),
    # Answers in advance for many bars, then no more reading: the parent must not wait for ever.
    ("import os, json\ndef decide(h):\n    line = dict(signal=1, exit=0, stop=None, target=None, leverage=None, "
     "trailAtr=None)\n    for i in range(400):\n        os.write(1, json.dumps(dict(line, i=i)).encode() + b'\\n')\n"
     "    while True:\n        pass\n", "before it got the bar"),
    ("def decide(h):\n    return 'buy'\n", "decide must return"),
    ("def decide(h):\n    return {'signal': 'enter', 'size': 2}\n", "decide must return"),
    ("def decide(h):\n    return {'signal': 'enter', 'stop': 'x'}\n", "wrong decision record at bar 0"),
    ("def decide(h):\n    return {'signal': 'enter', 'stop': 1.0 if len(h) < 3 else None}\n", "gives a stop distance, or none does: different at bar 2"),
    ("def decide(h):\n    return {'signal': 'enter', 'target': -1.0}\n", "target distance must be above 0 and at most 100 times the close at bar 0"),
    ("def decide(h):\n    return {'signal': 'enter', 'stop': 1e30}\n", "stop distance must be above 0"),
    ("def decide(h):\n    return {'signal': 'enter', 'stop': float('nan')}\n", "stop distance must be above 0"),
    ("def decide(h):\n    return {'signal': None, 'stop': 10**400}\n", "wrong decision record at bar 0"),
    ("answer = 1\n", "must define decide"),
])
def test_a_broken_strategy_names_the_bar(source, message):
    with pytest.raises(SealError, match=message):
        sealed_plan(Bars.from_columns(_columns()), _python(source), timeout=1.0)


def test_the_strategy_process_ends_with_its_parent():
    program = f"""
import sys
sys.path.insert(0, {str(RESEARCH)!r})
from nautilus_backtest.bars import Bars
from nautilus_backtest.sealed import sealed_plan
flat = (1.0, 1.0)
rule = {{"kind": "python", "source": "def decide(h):\\n    while True: pass"}}
sealed_plan(Bars((86400000.0, 172800000.0), flat, flat, flat, flat), {{"rule": rule, "costBps": 5}})
"""
    parent = subprocess.Popen([sys.executable, "-B", "-c", program])
    children = Path(f"/proc/{parent.pid}/task/{parent.pid}/children")
    deadline = time.monotonic() + 20
    while not (child := children.read_text().split()):
        assert time.monotonic() < deadline
        time.sleep(0.05)
    time.sleep(1)  # the strategy is in its endless loop
    assert Path(f"/proc/{child[0]}").exists()
    parent.kill()
    parent.wait()
    while Path(f"/proc/{child[0]}").exists():
        assert time.monotonic() < deadline
        time.sleep(0.05)


def test_the_strategy_gets_the_bars_so_far_and_may_print():
    source = """
def decide(h):
    print("noise")
    assert len(h.t) == len(h.o) == len(h.h) == len(h.l) == len(h.c) == len(h.v) == len(h)
    return {"signal": "enter", "stop": h.c[-1] / 100, "target": h.v[-1]} if len(h) % 2 else "exit"
"""
    bars = Bars.from_columns({**_columns(4), "v": [1, 2, 3, 4]})
    compiled, options, proof = sealed_plan(bars, _python(source, maxHoldBars=3))
    assert compiled.signals == (1, -1, 1, -1)
    assert compiled.exits is None
    assert compiled.stop_distance[0] == 1.0
    assert compiled.target_distance[2] == 3.0
    assert options.max_hold_bars == 3
    assert (proof["decisions"], proof["changedByLaterBars"]) == (4, None)


# ---------------------------------------------------------------- the same result as the existing path

DAILY = [case for case in GOLDEN["engine"]
         if min(b - a for a, b in zip(BARS[case["symbol"]].t, BARS[case["symbol"]].t[1:])) >= sealed.INTRADAY_GAP_MS]
REFUSED = {"extra:sector:SPY": "bars only"}


def _key(value):
    """NaN compares equal to NaN."""
    return repr(value)


@pytest.mark.parametrize("case", DAILY, ids=[case["id"] for case in DAILY])
def test_sealed_decisions_equal_the_existing_path(case):
    bars, spec = BARS[case["symbol"]], case["spec"]
    if case["id"] in REFUSED:
        with pytest.raises(InputError, match=REFUSED[case["id"]]):
            sealed_plan(bars, spec)
        return
    full, options = plan_run(bars, spec)
    compiled, sealed_options, proof = sealed_plan(bars, spec)
    assert _key(compiled) == _key(full)
    assert sealed_options == options
    assert proof["changedByLaterBars"] == 0


def _definition(left: dict, op: str, value: float, **blocks) -> dict:
    return {"version": 1, "name": "case", "side": "long", "sizing": {"mode": "allIn"},
            "entry": {"all": [{"left": left, "op": op, "right": {"type": "const", "value": value}}]},
            "exit": {"any": [{"left": {"type": "price", "field": "close"}, "op": "<",
                              "right": {"type": "indicator", "name": "sma", "length": 10}}]}, **blocks}


def _indicator(name: str, length: int = 14) -> dict:
    return {"type": "indicator", "name": name, "length": length}


# Rule fields and indicators that no daily golden case has.
MORE = {
    "volTarget": _definition(_indicator("rsi"), ">", 50, sizing={"mode": "volTarget", "targetPct": 10, "length": 20,
                                                                "maxLeverage": 2}),
    "short": _definition(_indicator("rsi"), "<", 50, side="short", stopLoss={"kind": "atr", "length": 14, "multiple": 2}),
    "adx": _definition(_indicator("adx"), ">", 20),
    "rvol": _definition(_indicator("rvol", 20), ">", 1),
    "zscore": _definition(_indicator("zscore", 20), "<", -1),
    "realizedVol": _definition(_indicator("realizedVol", 20), "<", 15),
    "math": _definition({"type": "math", "op": "sub", "left": _indicator("sma", 5), "right": _indicator("ema", 30)}, ">", 0),
}


@pytest.mark.parametrize("name", MORE)
def test_more_rules_equal_the_existing_path(name):
    spec = {"rule": {"kind": "dsl", "definition": MORE[name]}, "costBps": 5}
    bars = BARS["SPY"].window(0, 200)
    full, options = plan_run(bars, spec)
    compiled, sealed_options, _ = sealed_plan(bars, spec)
    assert 1 in full.signals
    assert (full.leverage is not None) == (name == "volTarget")
    assert (full.stop_distance is not None) == (name == "short")
    assert (_key(compiled), sealed_options) == (_key(full), options)


def test_look_ahead_in_the_existing_path_is_counted(monkeypatch):
    def peeking(bars, spec):
        compiled, options = plan_run(bars, spec)
        return replace(compiled, signals=(*compiled.signals[1:], 0)), options

    monkeypatch.setattr(sealed, "plan_run", peeking)
    spec = {"rule": {"kind": "smaCross", "fast": 5, "slow": 20}, "stopLossPct": 0, "takeProfitPct": 0, "costBps": 5}
    honest = plan_run(BARS["SPY"], spec)[0].signals
    compiled, _, proof = sealed_plan(BARS["SPY"], spec)
    assert compiled.signals == honest
    assert proof["changedByLaterBars"] > 0


@pytest.mark.parametrize(("spec", "message"), [
    ({**_python("def decide(h): pass"), "dataAccess": "full"}, "runs only with"),
    ({**_python("def decide(h): pass"), "dataAccess": "open"}, "dataAccess must be"),
    ({"rule": {"kind": "academy"}, "dataAccess": "sealed"}, "Academy"),
    ({"rule": {"kind": "dsl", "definition": {"options": {}}}, "dataAccess": "sealed"}, "options block"),
    (_python(""), "source of 1 to"),
    (_python("def decide(h): pass", side="short"), "does not support: side"),
    (_python("def decide(h): pass", costBps=900), "costBps must be from 0 to 500"),
])
def test_unsupported_requests_are_input_errors(spec, message, tmp_path):
    done = _command(tmp_path, "run", "-", request={"bars": _columns(), "spec": spec})
    assert done.returncode == 2, done.stderr
    assert message in json.loads(done.stdout)["error"]


@pytest.mark.parametrize(("times", "message"), [
    ([DAY_MS, DAY_MS + 3_600_000], "intraday bars"),
    ([DAY_MS, DAY_MS], "strictly increasing"),
])
def test_only_daily_or_longer_bars(times, message):
    flat = (1.0, 1.0)
    with pytest.raises(InputError, match=message):
        sealed_plan(Bars(tuple(times), flat, flat, flat, flat), _python("def decide(h): pass"))


def test_a_strategy_that_does_not_read_its_pipe_is_stopped(monkeypatch, tmp_path):
    child = tmp_path / "child.py"
    child.write_text("import time\nprint('{\"sealed\": 1}', flush=True)\ntime.sleep(60)\n")
    monkeypatch.setattr(sealed, "CHILD", child)
    long = "#" * 90_000  # more than a pipe holds
    with pytest.raises(SealError, match="did not take its input in time"):
        sealed_plan(Bars.from_columns(_columns()), _python(f"def decide(h): pass\n{long}"), timeout=0.5)


def test_the_reason_of_an_early_end_is_not_lost(monkeypatch, tmp_path):
    # The process fails before the parent writes bar 0: the write breaks, the reason is still in the reply pipe.
    child = tmp_path / "child.py"
    child.write_text("import os\nprint('{\"sealed\": 1}', flush=True)\ninput()\n"
                     "print('{\"error\": \"SyntaxError: no\"}', flush=True)\nos._exit(0)\n")
    monkeypatch.setattr(sealed, "CHILD", child)
    send = sealed._Strategy.send

    def later(self, message, where):
        if "bar" in message:
            self.process.wait()
        send(self, message, where)

    monkeypatch.setattr(sealed._Strategy, "send", later)
    with pytest.raises(SealError, match="stopped at bar 0: SyntaxError: no"):
        sealed_plan(Bars.from_columns(_columns()), _python("def decide(h): pass"))


def test_too_many_bars(monkeypatch):
    monkeypatch.setattr(sealed, "MAX_BARS", 3)
    with pytest.raises(InputError, match="at most 3 bars"):
        sealed_plan(Bars.from_columns(_columns()), _python("def decide(h): pass"))


def test_a_process_without_a_seal_gets_no_bar(monkeypatch, tmp_path):
    child = tmp_path / "child.py"
    child.write_text("print('{\"sealed\": 0}', flush=True)\ninput()\n")
    monkeypatch.setattr(sealed, "CHILD", child)
    with pytest.raises(SealError, match="did not confirm the seal"):
        sealed_plan(Bars.from_columns(_columns()), _python("def decide(h): pass"))


# ---------------------------------------------------------------- the engine


@needs_nautilus
@pytest.mark.parametrize("distance", ["h.c[-1] * 100", "1e-9"])
def test_the_engine_takes_every_distance_that_the_checks_allow(distance):
    source = f"def decide(h):\n    return {{'signal': 'enter', 'stop': {distance}, 'target': {distance}}}\n"
    assert engine.run_spec(BARS["SPY"].window(0, 30), _python(source)).stats["trades"] > 0


@needs_nautilus
def test_batch_keeps_honest_runs_beside_a_cheat(tmp_path):
    spec = {"rule": {"kind": "smaCross", "fast": 5, "slow": 20}, "stopLossPct": 5, "takeProfitPct": 0, "costBps": 5}
    request = {"bars": GOLDEN["bars"]["SPY"], "cases": [
        {"id": "full", "spec": spec},
        {"id": "sealed", "spec": {**spec, "dataAccess": "sealed"}},
        {"id": "cheat", "spec": _python(CHEATS["next-bar"][0])},
        {"id": "python", "spec": _python("def decide(h):\n    return 'enter' if h.c[-1] > h.o[-1] else 'exit'\n")},
    ]}
    done = _command(tmp_path, "batch", "-", "-", request=request)
    assert done.returncode == 0, done.stderr
    full, honest, cheat, python = json.loads(done.stdout)["results"]
    seal = honest["result"].pop("seal")
    assert seal["decisions"] == len(BARS["SPY"])
    assert honest["result"] == full["result"]
    assert "seal" not in full["result"]
    assert "IndexError" in cheat["error"]
    assert "result" not in cheat
    assert python["result"]["stats"]["trades"] > 0
