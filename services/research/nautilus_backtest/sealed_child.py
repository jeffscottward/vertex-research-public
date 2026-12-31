"""The strategy process of a sealed backtest (research only). Started by sealed.py, never imported by it.

The process gets one bar per line on stdin and answers one decision per line on stdout. The parent
writes bar N+1 only after it has stored the decision for bar N, so a later bar is not in this
process and not in the pipe. Before the strategy code is loaded, the process gives up every system
call except those for memory, random numbers and its two pipes (a Linux seccomp filter that nobody
can remove), and proves it. So the strategy cannot open a file, a socket or shared memory,
read another process, start a program, or leave a note for a later run.

  child  {"sealed": 1}                                  the seal is active
  parent {"spec": {...}}                                the run spec (rule kinds of signals.plan_run, or "python")
  parent {"i": 0, "bar": [t, o, h, l, c, v]}            v is null without a volume column
  child  {"i": 0, "signal": 1, "exit": 0, "stop": null, "target": null, "leverage": null, "trailAtr": null}
  child  {"error": "<type>: <text>"}                    the strategy or the seal failed; the process ends
"""
from __future__ import annotations

import ctypes
import errno
import io
import json
import os
import platform
import signal
import socket
import sys
from pathlib import Path

PROTOCOL = 1
INPUT, OUTPUT = 0, 1
FIRST_FREE = 3
CLOSE_UP_TO = 65_536
ERROR_MAX = 300
DAY_MS = 86_400_000
# Most bars that the compiler can ask for (signals.MAX_LENGTH is 1,000), as a power of 2.
FILL_MAX = 4096
# Modules a Python strategy may import: loaded before the seal, because a later import cannot open its file.
STRATEGY_MODULES = ("bisect", "collections", "datetime", "functools", "heapq", "itertools", "math", "operator",
                    "random", "statistics", "_strptime")

PR_SET_PDEATHSIG, PR_SET_NO_NEW_PRIVS, PR_SET_SECCOMP, SECCOMP_MODE_FILTER = 1, 38, 22, 2
LOAD, JUMP_EQUAL, RETURN = 0x20, 0x15, 0x06  # classic BPF: load a word, jump if equal, return
KILL, DENY, ALLOW = 0x8000_0000, 0x0005_0000 | errno.EPERM, 0x7FFF_0000
NUMBER_AT, ARCH_AT = 0, 4  # struct seccomp_data
# machine -> (audit architecture, allowed system calls): read, write, mmap, mprotect, munmap, brk, mremap,
# madvise, rt_sigaction, rt_sigprocmask, rt_sigreturn, sigaltstack, restart_syscall, futex, sched_yield,
# getrandom, exit, exit_group. (time.time() works without a system call; the clocks of other processes do not.)
SYSTEM_CALLS = {
    "x86_64": (0xC000_003E, (0, 1, 9, 10, 11, 12, 25, 28, 13, 14, 15, 131, 219, 202, 24, 318, 60, 231)),
    "aarch64": (0xC000_00B7, (63, 64, 222, 226, 215, 214, 216, 233, 134, 135, 139, 132, 128, 98, 124, 278, 93,
                              94)),
}


class SealBroken(RuntimeError):
    """The process can still reach something outside its pipes: the run must not start."""


class _Instruction(ctypes.Structure):
    _fields_ = [("code", ctypes.c_ushort), ("yes", ctypes.c_ubyte), ("no", ctypes.c_ubyte), ("value", ctypes.c_uint32)]


class _Program(ctypes.Structure):
    _fields_ = [("length", ctypes.c_ushort), ("instructions", ctypes.POINTER(_Instruction))]


def _install_filter() -> None:
    """Allows the listed system calls, refuses all others with EPERM, and kills a foreign architecture."""
    machine = platform.machine()
    if sys.platform != "linux" or machine not in SYSTEM_CALLS:
        raise SealBroken(f"sealed runs need Linux on x86_64 or aarch64, this is {sys.platform} on {machine}")
    architecture, allowed = SYSTEM_CALLS[machine]
    rows = [(LOAD, 0, 0, ARCH_AT), (JUMP_EQUAL, 1, 0, architecture), (RETURN, 0, 0, KILL), (LOAD, 0, 0, NUMBER_AT)]
    for number in allowed:
        rows += [(JUMP_EQUAL, 0, 1, number), (RETURN, 0, 0, ALLOW)]
    rows.append((RETURN, 0, 0, DENY))
    instructions = (_Instruction * len(rows))(*(_Instruction(*row) for row in rows))
    program = _Program(len(rows), instructions)
    libc = ctypes.CDLL(None, use_errno=True)
    # The kernel ends this process when the parent dies, also in the middle of a decision.
    if (libc.prctl(PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0) != 0
            or libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0
            or libc.prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, ctypes.byref(program), 0, 0) != 0):
        raise SealBroken(f"the kernel refused the system-call filter ({os.strerror(ctypes.get_errno())})")


def _refused(action) -> bool:
    try:
        action()
    except PermissionError:
        return True
    except OSError:
        return False
    return False


def seal() -> None:
    """Closes every inherited descriptor, installs the filter and proves it."""
    os.closerange(FIRST_FREE, CLOSE_UP_TO)
    _install_filter()
    for what, action in (("open a file", lambda: os.open("/dev/null", os.O_RDONLY)),
                         ("read a link", lambda: os.readlink("/proc/self/exe")),
                         ("open a socket", socket.socket)):
        if not _refused(action):
            raise SealBroken(f"the strategy process can still {what}")


class History:
    """The bars up to now, oldest first: lists t (epoch ms), o, h, l, c and v (None without volume)."""

    def __init__(self) -> None:
        self.t: list[float] = []
        self.o: list[float] = []
        self.h: list[float] = []
        self.l: list[float] = []  # noqa: E741 - same column name as Bars
        self.c: list[float] = []
        self.v: list[float] | None = None

    def __len__(self) -> int:
        return len(self.c)

    def append(self, bar) -> None:
        if not self.c and bar[5] is not None:
            self.v = []
        columns = (self.t, self.o, self.h, self.l, self.c, *(() if self.v is None else (self.v,)))
        for column, value in zip(columns, bar, strict=False):
            column.append(value)


def _decision(signal: int = 0, leave: int = 0, stop=None, target=None, leverage=None, trail=None) -> dict:
    return {"signal": signal, "exit": leave, "stop": stop, "target": target, "leverage": leverage, "trailAtr": trail}


class RuleDecider:
    """A fixed rule or a strategy definition: compiled again on the bars so far, value at the newest bar.

    The compiler refuses fewer bars than its longest indicator needs. Until enough bars exist, copies of the
    newest bar stand behind it, and the value is still read at the newest real bar. A copy holds no later price."""

    def __init__(self, spec: dict) -> None:
        self.spec = spec
        self.minimum = 2

    def __call__(self, history: History) -> dict:
        while True:
            try:
                return self._decide(history)
            except ValueError:  # InputError: too few bars; the parent has already compiled the rule on all bars
                if self.minimum >= FILL_MAX or len(history) >= self.minimum:
                    raise
                self.minimum *= 2

    def _decide(self, history: History) -> dict:
        from nautilus_backtest.bars import Bars
        from nautilus_backtest.signals import plan_run

        size = len(history)
        copies = range(1, max(0, self.minimum - size) + 1)
        step = history.t[-1] - history.t[-2] if size > 1 else DAY_MS

        def column(values):
            return None if values is None else (*values, *(values[-1] for _ in copies))

        times = (*history.t, *(history.t[-1] + step * copy for copy in copies))
        bars = Bars(times, *(column(values) for values in (history.o, history.h, history.l, history.c, history.v)))
        compiled, _ = plan_run(bars, self.spec)

        def value(series):
            return None if series is None else series[size - 1]

        trail = (compiled.management or {}).get("trail")
        return _decision(compiled.signals[size - 1], value(compiled.exits) or 0, value(compiled.stop_distance),
                         value(compiled.target_distance), value(compiled.leverage),
                         None if trail is None else trail["atr"][size - 1])


class PythonDecider:
    """Strategy source that defines decide(history) -> "enter", "exit", None or {"signal", "stop", "target"}."""

    SIGNALS = {None: 0, "enter": 1, "exit": -1}

    def __init__(self, spec: dict) -> None:
        names: dict = {"__name__": "strategy"}
        exec(compile(spec["rule"]["source"], "<strategy>", "exec"), names)  # noqa: S102 - the sealed strategy
        self.decide = names.get("decide")
        if not callable(self.decide):
            raise ValueError("the strategy source must define decide(history)")

    def __call__(self, history: History) -> dict:
        answer = self.decide(history)
        fields = answer if isinstance(answer, dict) else {"signal": answer}
        unknown = set(fields) - {"signal", "stop", "target"}
        if unknown or fields.get("signal") not in self.SIGNALS:
            raise ValueError(f'decide must return "enter", "exit", None or a dictionary of them, got {answer!r}')
        return _decision(self.SIGNALS[fields.get("signal")], 0, fields.get("stop"), fields.get("target"))


def _send(message: dict) -> None:
    data = (json.dumps(message, separators=(",", ":")) + "\n").encode()
    while data:
        data = data[os.write(OUTPUT, data):]


def _error(error: BaseException) -> str:
    text = " ".join(str(error).split())
    if isinstance(error, PermissionError):
        text = f"a sealed strategy gets bars only, no files, network or processes ({text})"
    elif isinstance(error, ImportError):
        text = f"a sealed strategy can import only {', '.join(STRATEGY_MODULES[:-1])} ({text})"
    return f"{type(error).__name__}: {text}"[:ERROR_MAX]


def _prepare():
    """Loads what the strategy may use while files can still be opened. The isolated interpreter (-I) knows no
    package path, so the services/research folder is added here."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    for name in STRATEGY_MODULES:
        __import__(name)
    from nautilus_backtest import bars, costs, signals  # noqa: F401 - loaded before the seal


def main() -> None:
    lines = os.fdopen(INPUT, "rb", closefd=False)
    try:
        _prepare()
        seal()
        # print() of a strategy must not reach the reply pipe.
        sys.stdout = sys.stderr = io.StringIO()
        _send({"sealed": PROTOCOL})
        spec = json.loads(lines.readline())["spec"]
        decider = PythonDecider(spec) if spec["rule"].get("kind") == "python" else RuleDecider(spec)
        history = History()
        for line in lines:
            message = json.loads(line)
            history.append(message["bar"])
            _send({"i": message["i"], **decider(history)})
    except BaseException as error:  # noqa: BLE001 - every failure goes to the parent, which stops the run
        _send({"error": _error(error)})


if __name__ == "__main__":
    main()
