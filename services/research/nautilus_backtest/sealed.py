"""Sealed decisions: the strategy gets one bar at a time, in its own process (research only).

`sealed_plan` replaces signals.plan_run for a run spec with "dataAccess": "sealed". It starts a new
strategy process (sealed_child.py) for every run, writes bar N+1 only after it has checked and stored
the decision for bar N, and returns the same `Compiled` and `RunOptions` that the engine runs. So a
strategy cannot read a later bar: it is not in its memory, not in the pipe, and the process has no
system call left to get it from somewhere else. What this does not cover:
docs/vertex-rebuild/backtest-validation.md.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import selectors
import signal
import subprocess
import sys
import time
from collections.abc import Mapping
from dataclasses import replace
from pathlib import Path
from typing import Any

from .bars import (
    Bars,
    InputError,
    SectorQuadrantDataError,
    StrategyUnsupportedError,
    assert_columns,
    assert_params,
)
from .signals import INTRADAY_GAP_MS, Compiled, RunOptions, plan_run

__all__ = ["DATA_ACCESS", "SealError", "data_access", "sealed_plan"]

PROTOCOL = 1
DATA_ACCESS = ("full", "sealed")
CHILD = Path(__file__).with_name("sealed_child.py")
MAX_BARS = 20_000
MAX_SOURCE = 100_000
MAX_DISTANCE = 100  # times the close; far larger numbers are outside the price range of Nautilus
DECISION_TIMEOUT = 60.0
START_TIMEOUT = 60.0
READ_SIZE = 65_536
MAX_LINE = 65_536
# Fields of a run spec that a python rule reads. Any other field would be ignored, so it is refused.
PYTHON_FIELDS = {"rule", "dataAccess", "costBps", "costs", "stopLossPct", "takeProfitPct", "maxHoldBars",
                 "initialCapital"}
FIELDS = ("signal", "exit", "stop", "target", "leverage", "trailAtr")
# Inputs of a run spec that hold more than the bars so far: they are left out, so a rule that needs one is refused.
UNSEALED_INPUTS = ("context", "sectorQuadrants", "calendar")


class SealError(InputError):
    """A sealed run stopped: the seal is not active, or the strategy failed, cheated or timed out."""


def data_access(spec: Mapping[str, Any]) -> str:
    """The run's data access: "full" (default) or "sealed". Any other value is an input error."""
    mode = spec.get("dataAccess", "full")
    if mode not in DATA_ACCESS:
        raise InputError(f'dataAccess must be "full" or "sealed", got {mode!r}')
    if mode == "full" and (spec.get("rule") or {}).get("kind") == "python":
        raise InputError('A python rule runs only with "dataAccess": "sealed"')
    return mode


def _refuse_unsealed(bars: Bars, spec: Mapping[str, Any]) -> None:
    rule = spec["rule"]
    if rule.get("kind") == "academy":
        raise InputError("A sealed run does not support Academy rules yet")
    definition = rule.get("definition")
    if isinstance(definition, Mapping):
        for block in ("intraday", "options", "portfolio"):
            if definition.get(block) is not None:
                raise InputError(f"A sealed run does not support the {block} block of a definition yet")
    if len(bars) > MAX_BARS:
        raise InputError(f"A sealed run takes at most {MAX_BARS} bars, got {len(bars)}")
    if any(not after > before for before, after in zip(bars.t, bars.t[1:], strict=False)):
        raise InputError("Bar times must be strictly increasing")
    if any(after - before < INTRADAY_GAP_MS for before, after in zip(bars.t, bars.t[1:], strict=False)):
        raise InputError("A sealed run needs daily or longer bars; intraday bars are not supported yet")


def _python_options(spec: Mapping[str, Any]) -> RunOptions:
    source = spec["rule"].get("source")
    if not isinstance(source, str) or not 0 < len(source) <= MAX_SOURCE:
        raise InputError(f"A python rule needs a source of 1 to {MAX_SOURCE} characters")
    unknown = set(spec) - PYTHON_FIELDS
    if unknown:
        raise InputError(f"A python rule does not support: {', '.join(sorted(unknown))}")
    stop, target = spec.get("stopLossPct", 0), spec.get("takeProfitPct", 0)
    cost, costs = spec.get("costBps", 0), spec.get("costs")
    assert_params(stop, target, cost, costs)
    return RunOptions(cost_bps=cost, stop_loss_pct=stop, take_profit_pct=target, costs=costs,
                      max_hold_bars=spec.get("maxHoldBars"))


class _Strategy:
    """One strategy process. Used for one run and never again."""

    def __init__(self, timeout: float) -> None:
        self.timeout = timeout
        self.pending = b""
        self.process = subprocess.Popen(  # noqa: S603 - our own interpreter and program
            [sys.executable, "-I", "-B", str(CHILD)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, env={}, cwd="/", close_fds=True, start_new_session=True, bufsize=0)
        self.replies, self.bars = selectors.DefaultSelector(), selectors.DefaultSelector()
        self.replies.register(self.process.stdout, selectors.EVENT_READ)
        os.set_blocking(self.process.stdin.fileno(), False)
        self.bars.register(self.process.stdin, selectors.EVENT_WRITE)

    def close(self) -> None:
        self.replies.close()
        self.bars.close()
        try:
            os.killpg(self.process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        self.process.wait()
        self.process.stdin.close()
        self.process.stdout.close()

    def send(self, message: dict, where: str) -> None:
        """Writes one line. A strategy that does not read its pipe is stopped like one that does not answer."""
        if self.pending:
            raise SealError(f"The strategy answered {where} before it got the bar")
        data = (json.dumps(message, separators=(",", ":")) + "\n").encode()
        deadline = time.monotonic() + self.timeout
        try:
            while data:
                left = deadline - time.monotonic()
                if left <= 0 or not self.bars.select(left):
                    raise SealError(f"The strategy did not take its input in time {where}")
                data = data[os.write(self.process.stdin.fileno(), data):]
        except BrokenPipeError:
            # The process has ended. Its last line says why (receive raises), or there is none ("ended").
            self.receive(where)
            raise SealError(f"The strategy process ended {where}") from None

    def receive(self, where: str, timeout: float | None = None) -> dict:
        """The next reply line. Every failure names the bar."""
        deadline = time.monotonic() + (self.timeout if timeout is None else timeout)
        while b"\n" not in self.pending:
            left = deadline - time.monotonic()
            if left <= 0 or not self.replies.select(left):
                raise SealError(f"The strategy did not answer in time {where}")
            chunk = os.read(self.process.stdout.fileno(), READ_SIZE)
            if not chunk:
                raise SealError(f"The strategy process ended {where}")
            self.pending += chunk
            if len(self.pending) > MAX_LINE:
                raise SealError(f"The strategy wrote too much {where}")
        line, self.pending = self.pending.split(b"\n", 1)
        try:
            message = json.loads(line)
        except (ValueError, RecursionError) as error:
            raise SealError(f"The strategy wrote an unreadable answer {where}") from error
        if not isinstance(message, dict):
            raise SealError(f"The strategy wrote an unreadable answer {where}")
        if "error" in message:
            raise SealError(f"The sealed strategy stopped {where}: {message['error']}")
        return message


def _number(value: Any) -> bool:
    """None, or a number that fits a float (NaN is a value that a rule does not have yet)."""
    if value is None:
        return True
    if type(value) not in (int, float):
        return False
    try:
        float(value)
    except OverflowError:
        return False
    return True


def _checked(message: dict, index: int, where: str) -> dict:
    """The decision of bar `index`, or an error when the record is not exactly that."""
    decision = {name: message.get(name) for name in FIELDS}
    if (set(message) != {"i", *FIELDS} or message["i"] != index
            or type(decision["signal"]) is not int or decision["signal"] not in (-1, 0, 1)
            or type(decision["exit"]) is not int or decision["exit"] not in (0, 1)
            or not all(_number(decision[name]) for name in ("stop", "target", "leverage", "trailAtr"))):
        raise SealError(f"The strategy wrote a wrong decision record {where}")
    return decision


def _check_distances(decision: dict, given: dict[str, bool], close: float, where: str) -> None:
    """The stop and target of a python rule: a sensible distance, and on every entry or on none (`given`: what
    the first entry did). The engine would skip an entry without a distance that other entries have."""
    if decision["signal"] != 1:
        return
    for name in ("stop", "target"):
        value = decision[name]
        if value is not None and not 0 < value <= MAX_DISTANCE * close:
            raise SealError(f"The {name} distance must be above 0 and at most {MAX_DISTANCE} times the close {where}")
        if given.setdefault(name, value is not None) != (value is not None):
            raise SealError(f"Every entry of a python rule gives a {name} distance, or none does: different {where}")


def _series(decisions: list[dict], name: str) -> tuple[float, ...]:
    return tuple(math.nan if item[name] is None else float(item[name]) for item in decisions)


def _python_compiled(decisions: list[dict], given: Mapping[str, bool]) -> Compiled:
    """Decisions of a python rule. Distances of other bars than entries mean nothing to the engine."""
    return Compiled(signals=tuple(item["signal"] for item in decisions), exits=None,
                    stop_distance=_series(decisions, "stop") if given.get("stop") else None,
                    target_distance=_series(decisions, "target") if given.get("target") else None)


def _changed(full: Compiled, sealed: Compiled) -> int:
    """Bars whose decision differs when the strategy also sees the later bars. Above 0: look-ahead in the rule."""

    def columns(compiled: Compiled) -> list:
        trail = (compiled.management or {}).get("trail")
        series = (compiled.signals, compiled.exits, compiled.stop_distance, compiled.target_distance,
                  compiled.leverage, None if trail is None else trail["atr"])
        return [column for column in series if column is not None]

    def same(left: float, right: float) -> bool:
        return left == right or (left != left and right != right)

    pairs = list(zip(columns(full), columns(sealed), strict=True))
    return sum(1 for index in range(len(full.signals))
               if not all(same(left[index], right[index]) for left, right in pairs))


def _rule_compiled(static: Compiled, decisions: list[dict]) -> Compiled:
    """The decisions in the fields that the rule has (`static`: the same rule compiled on all bars)."""
    management = static.management
    if management is not None and management.get("trail") is not None:
        management = {**management, "trail": {**management["trail"], "atr": _series(decisions, "trailAtr")}}
    return replace(
        static,
        signals=tuple(item["signal"] for item in decisions),
        exits=None if static.exits is None else tuple(item["exit"] for item in decisions),
        stop_distance=None if static.stop_distance is None else _series(decisions, "stop"),
        target_distance=None if static.target_distance is None else _series(decisions, "target"),
        leverage=None if static.leverage is None else _series(decisions, "leverage"),
        management=management,
    )


def sealed_plan(bars: Bars, spec: Mapping[str, Any],
                timeout: float = DECISION_TIMEOUT) -> tuple[Compiled, RunOptions, dict]:
    """(decisions, run options, proof) of a run spec whose strategy never sees a later bar."""
    size = assert_columns(bars)
    _refuse_unsealed(bars, spec)
    python = spec["rule"].get("kind") == "python"
    bars_only = {name: value for name, value in spec.items() if name not in ("dataAccess", *UNSEALED_INPUTS)}
    full = None
    if python:
        options = _python_options(spec)
    else:
        # The trusted parent checks the rule and compiles it on all bars: for the run options, and to count
        # the decisions that change when the later bars are hidden. The strategy process gets none of it.
        try:
            full, options = plan_run(bars, bars_only)
        except (SectorQuadrantDataError, StrategyUnsupportedError) as error:
            raise InputError(f"A sealed run gives the strategy bars only: {error}") from error
    decisions: list[dict] = []
    given: dict[str, bool] = {}
    digest = hashlib.sha256()
    strategy = _Strategy(timeout)
    try:
        if strategy.receive("before the first bar", START_TIMEOUT) != {"sealed": PROTOCOL}:
            raise SealError("The strategy process did not confirm the seal")
        strategy.send({"spec": bars_only}, "before the first bar")
        for index in range(size):
            where = f"at bar {index}"
            bar = [bars.t[index], bars.o[index], bars.h[index], bars.l[index], bars.c[index],
                   None if bars.v is None else bars.v[index]]
            strategy.send({"i": index, "bar": bar}, where)
            decision = _checked(strategy.receive(where), index, where)
            if python:
                _check_distances(decision, given, bars.c[index], where)
            decisions.append(decision)
            digest.update(json.dumps(decision, sort_keys=True).encode())
    finally:
        strategy.close()
    compiled = _python_compiled(decisions, given) if python else _rule_compiled(full, decisions)
    proof = {"protocol": PROTOCOL, "decisions": size, "decisionsSha256": digest.hexdigest(),
             "changedByLaterBars": None if python else _changed(full, compiled)}
    return compiled, options, proof
