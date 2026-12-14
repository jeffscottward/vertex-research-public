"""Market Net Flow dip-buy veto study (@figuringoutmoney signal #4); research only, standard library only.

Pre-registered in docs/vertex-rebuild/designs/vertex-fom-netflow-veto-backtest/design.md (sections 5 and 6 govern).
The study compares the SPY returns after intraday dips taken in the veto state (cumulative net calls below zero while
cumulative net puts rise) with the returns after the other dips. It places no order and gives no trading authority.
"""
from __future__ import annotations

import hashlib
import math
import random
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from strategies.flow_control.control import DriftMinute

DESIGN = (Path(__file__).resolve().parents[4] / "docs" / "vertex-rebuild" / "designs"
          / "vertex-fom-netflow-veto-backtest" / "design.md")
# SHA-256 of the design above "## 8. Results", fixed when the study was frozen (the runner refuses a different text);
# updated once for an editorial change after the run (design section 8).
DESIGN_SHA256 = "d2443cfbbac02d8e0b2661f53c1d9593e59c2d002b73d0c47f767ad0db6f1d8d"
RESULTS_HEADING = "## 8. Results"

BARS = 386  # minutes 0..385 = 09:30..15:55 New York, as in flow_control.data
CLOSE_MINUTE = BARS - 1
DIP_FIRST = 30  # 10:00
DIP_LAST = 330  # 15:00
RISE_WINDOW = 30
DIP_SIZES = (0.003, 0.005, 0.0075, 0.01)
RULES = ("simple", "strict")
ABLATION_RULE = "calls_only"
FLOWS = ("SPY", "SPX")
HORIZONS = ("to_close", "next_close")
SCALED_HORIZON = "to_close_scaled"
STRICT_HISTORY = 20
STRICT_PERCENTILE = 0.80
MAX_GAPS = 10
PERMUTATIONS = 20_000
SEED = 20261214
PRIMARY_SIZE = 0.005
PRIMARY_RULE = "simple"
PRIMARY_HORIZON = "to_close"
MIN_EVENTS_PER_HALF = 30
ALPHA = 0.05
Z95 = 1.959963984540054


def design_sha256(path: Path = DESIGN) -> str:
    """SHA-256 of the frozen part of the design (everything above the "## 8. Results" heading)."""
    frozen = path.read_text().split(f"\n{RESULTS_HEADING}\n", 1)[0]
    return hashlib.sha256(frozen.encode()).hexdigest()


@dataclass(frozen=True)
class Session:
    day: str
    price: tuple[float, ...]
    spy: tuple[DriftMinute, ...]
    spx: tuple[DriftMinute, ...]

    def flow(self, ticker: str) -> tuple[DriftMinute, ...]:
        if ticker == "SPY":
            return self.spy
        if ticker == "SPX":
            return self.spx
        raise ValueError(f"unknown flow ticker {ticker}")


@dataclass(frozen=True)
class Event:
    day: str
    half: int
    size: float
    rule: str
    flow: str
    vetoed: bool
    minute: int
    gaps: int
    to_close: float
    next_close: float | None

    def outcome(self, horizon: str) -> float | None:
        if horizon == "to_close":
            return self.to_close
        if horizon == "next_close":
            return self.next_close
        if horizon == SCALED_HORIZON:
            return self.to_close / math.sqrt(CLOSE_MINUTE - (self.minute + 1))
        raise ValueError(f"unknown horizon {horizon}")


def cumulative(minutes: Iterable[DriftMinute], bars: int = BARS) -> tuple[list[float], list[float]]:
    """Cumulative net call premium C and net put premium P for minutes 0..bars-1; a missing minute adds 0."""
    calls, puts = [0.0] * bars, [0.0] * bars
    for row in minutes:
        if 0 <= row.minute < bars:
            calls[row.minute] += row.net_call_premium
            puts[row.minute] += row.net_put_premium
    for m in range(1, bars):
        calls[m] += calls[m - 1]
        puts[m] += puts[m - 1]
    return calls, puts


def find_dip(price: Sequence[float], size: float) -> int | None:
    """First minute in DIP_FIRST..DIP_LAST with a price at or below the open times (1 - size)."""
    level = price[0] * (1 - size)
    for m in range(DIP_FIRST, min(DIP_LAST, len(price) - 2) + 1):
        if price[m] <= level:
            return m
    return None


def rises(puts: Sequence[float]) -> list[float]:
    """30-minute rises of the cumulative net put premium, minutes RISE_WINDOW..end."""
    return [puts[m] - puts[m - RISE_WINDOW] for m in range(RISE_WINDOW, len(puts))]


def q80(values: Sequence[float]) -> float:
    """Nearest-rank 80th percentile: sorted(values)[ceil(0.8 * n) - 1]."""
    if not values:
        raise ValueError("q80 of an empty list")
    return sorted(values)[math.ceil(STRICT_PERCENTILE * len(values)) - 1]


def veto(calls: Sequence[float], puts: Sequence[float], m: int, threshold: float | None = None) -> bool:
    """Veto state at the end of minute m. Simple rule: threshold None; strict rule: the trailing Q80."""
    rise = puts[m] - puts[m - RISE_WINDOW]
    surge = rise > 0 and (threshold is None or rise >= threshold)
    return calls[m] < 0 and puts[m] > 0 and surge


def calls_only(calls: Sequence[float], m: int) -> bool:
    """Calls-only ablation: cumulative net call premium below zero at the end of minute m."""
    return calls[m] < 0


def gaps(minutes: Iterable[DriftMinute], m: int) -> int:
    """Minutes 0..m without a flow bucket."""
    return m + 1 - len({row.minute for row in minutes if 0 <= row.minute <= m})


def events(sessions: Sequence[Session], next_day: Mapping[str, str]) -> list[Event]:
    """Events per loaded session with a dip, per dip size, rule (simple, strict, calls-only) and flow ticker."""
    by_day = {s.day: s for s in sessions}
    cut = len(sessions) // 2
    series = [{t: cumulative(s.flow(t)) for t in FLOWS} for s in sessions]
    history = [{t: rises(series[i][t][1]) for t in FLOWS} for i in range(len(sessions))]
    out: list[Event] = []
    for i, session in enumerate(sessions):
        half = 1 if i < cut else 2
        close = session.price[CLOSE_MINUTE]
        following = by_day.get(next_day.get(session.day, ""))
        next_close = following.price[CLOSE_MINUTE] / close - 1 if following is not None else None
        for size in DIP_SIZES:
            m = find_dip(session.price, size)
            if m is None:
                continue
            to_close = close / session.price[m + 1] - 1
            for flow in FLOWS:
                calls, puts = series[i][flow]
                missing = gaps(session.flow(flow), m)

                def add(rule: str, vetoed: bool) -> None:
                    out.append(Event(session.day, half, size, rule, flow, vetoed, m, missing, to_close, next_close))

                add("simple", veto(calls, puts, m))
                if i >= STRICT_HISTORY:
                    trailing = [v for j in range(i - STRICT_HISTORY, i) for v in history[j][flow]]
                    add("strict", veto(calls, puts, m, q80(trailing)))
                add(ABLATION_RULE, calls_only(calls, m))
    return out


def permutation(other: Sequence[float], vetoed: Sequence[float], n: int = PERMUTATIONS,
                seed: int = SEED) -> float | None:
    """One-sided permutation p-value for mean(other) > mean(vetoed); None when a group is empty.

    Adapted from order_flow_amt.delta_filter.permutation_test (design section 6): each draw takes
    rng.sample(pool, len(vetoed)) as the vetoed group, with a tie tolerance of 1e-15.
    """
    if not other or not vetoed:
        return None
    if n < 1:
        raise ValueError("permutations must be at least 1")
    pool = [*other, *vetoed]
    total, k = sum(pool), len(vetoed)
    observed = (total - sum(vetoed)) / len(other) - sum(vetoed) / k
    rng = random.Random(seed)
    hits = 0
    for _ in range(n):
        sample = sum(rng.sample(pool, k))
        if (total - sample) / len(other) - sample / k >= observed - 1e-15:
            hits += 1
    return (1 + hits) / (1 + n)


def holm(pvalues: Sequence[float | None]) -> list[float | None]:
    """Holm step-down adjusted p-values; None stays None and does not count as a test."""
    tested = sorted((p, i) for i, p in enumerate(pvalues) if p is not None)
    out: list[float | None] = [None] * len(pvalues)
    running = 0.0
    for rank, (p, i) in enumerate(tested):
        running = max(running, min(1.0, (len(tested) - rank) * p))
        out[i] = running
    return out


def _mean(values: Sequence[float]) -> float | None:
    return sum(values) / len(values) if values else None


def _median(values: Sequence[float]) -> float | None:
    if not values:
        return None
    ordered, half = sorted(values), len(values) // 2
    return ordered[half] if len(values) % 2 else (ordered[half - 1] + ordered[half]) / 2


def _variance(values: Sequence[float]) -> float | None:
    if len(values) < 2:
        return None
    mean = sum(values) / len(values)
    return sum((v - mean) ** 2 for v in values) / (len(values) - 1)


def _share_up(values: Sequence[float]) -> float | None:
    return sum(1 for v in values if v > 0) / len(values) if values else None


def _split(group: Sequence[Event], horizon: str) -> tuple[list[Event], list[Event]]:
    with_outcome = [e for e in group if e.outcome(horizon) is not None]
    return [e for e in with_outcome if not e.vetoed], [e for e in with_outcome if e.vetoed]


def _values(group: Sequence[Event], horizon: str) -> list[float]:
    return [v for e in group if (v := e.outcome(horizon)) is not None]


def summary(group: Sequence[Event], horizon: str) -> dict:
    """Counts, means, medians, share of positive returns, lift with a 95% Welch interval, and mean dip minutes."""
    other_events, vetoed_events = _split(group, horizon)
    other, vetoed = _values(other_events, horizon), _values(vetoed_events, horizon)
    other_mean, vetoed_mean = _mean(other), _mean(vetoed)
    lift = other_mean - vetoed_mean if other_mean is not None and vetoed_mean is not None else None
    var_o, var_v = _variance(other), _variance(vetoed)
    half_width = Z95 * math.sqrt(var_o / len(other) + var_v / len(vetoed)) if var_o is not None and var_v is not None \
        else None
    return {"other": len(other), "vetoed": len(vetoed), "otherMean": other_mean, "vetoedMean": vetoed_mean,
            "otherMedian": _median(other), "vetoedMedian": _median(vetoed), "otherShareUp": _share_up(other),
            "vetoedShareUp": _share_up(vetoed), "lift": lift,
            "liftLow": lift - half_width if lift is not None and half_width is not None else None,
            "liftHigh": lift + half_width if lift is not None and half_width is not None else None,
            "otherMeanMinute": _mean([e.minute for e in other_events]),
            "vetoedMeanMinute": _mean([e.minute for e in vetoed_events]),
            "otherMeanGaps": _mean([e.gaps for e in other_events]),
            "vetoedMeanGaps": _mean([e.gaps for e in vetoed_events])}


def cell(all_events: Sequence[Event], flow: str, size: float, rule: str, horizon: str, *,
         permutations: int = PERMUTATIONS) -> dict:
    group = [e for e in all_events if e.flow == flow and e.size == size and e.rule == rule]
    other_events, vetoed_events = _split(group, horizon)
    return {"flow": flow, "size": size, "rule": rule, "horizon": horizon, "full": summary(group, horizon),
            "half1": summary([e for e in group if e.half == 1], horizon),
            "half2": summary([e for e in group if e.half == 2], horizon),
            "p": permutation(_values(other_events, horizon), _values(vetoed_events, horizon), permutations),
            "holm": None}


def _positive(value: float | None) -> bool:
    return value is not None and value > 0


def verdict(primary: Mapping, spx: Mapping, sensitivity: Mapping, scaled: Mapping) -> dict:
    """Gates G1..G5 of the primary cell and the verdict word (design section 6)."""
    g1 = all(primary[h]["other"] >= MIN_EVENTS_PER_HALF and primary[h]["vetoed"] >= MIN_EVENTS_PER_HALF
             for h in ("half1", "half2"))
    g2 = _positive(primary["half1"]["lift"]) and _positive(primary["half2"]["lift"])
    g3 = primary["p"] is not None and primary["p"] < ALPHA
    g4 = _positive(spx["full"]["lift"])
    g5 = _positive(sensitivity["full"]["lift"]) and _positive(scaled["full"]["lift"])
    lift = primary["full"]["lift"]
    if g1 and g2 and g3 and g4 and g5:
        word = "supported"
    elif g1 and lift is not None and lift <= 0:
        word = "not supported"
    else:
        word = "inconclusive"
    return {"G1": g1, "G2": g2, "G3": g3, "G4": g4, "G5": g5, "verdict": word}


def study(sessions: Sequence[Session], next_day: Mapping[str, str], *, permutations: int = PERMUTATIONS) -> dict:
    """The 16 SPY cells (Holm over the 15 non-primary ones), SPX cells, ablation, robustness rows and verdict.

    `events` in the result is a count; the result holds no per-event rows.
    """
    found = events(sessions, next_day)
    grid = [cell(found, "SPY", size, rule, horizon, permutations=permutations)
            for size in DIP_SIZES for rule in RULES for horizon in HORIZONS]

    def is_primary(row: Mapping) -> bool:
        return row["size"] == PRIMARY_SIZE and row["rule"] == PRIMARY_RULE and row["horizon"] == PRIMARY_HORIZON

    secondary = [row for row in grid if not is_primary(row)]
    for row, adjusted in zip(secondary, holm([row["p"] for row in secondary])):
        row["holm"] = adjusted
    primary = next(row for row in grid if is_primary(row))
    spx = {horizon: cell(found, "SPX", PRIMARY_SIZE, PRIMARY_RULE, horizon, permutations=permutations)
           for horizon in HORIZONS}
    ablation = cell(found, "SPY", PRIMARY_SIZE, ABLATION_RULE, PRIMARY_HORIZON, permutations=permutations)
    dense = [e for e in found if e.gaps <= MAX_GAPS]
    sensitivity = cell(dense, "SPY", PRIMARY_SIZE, PRIMARY_RULE, PRIMARY_HORIZON, permutations=permutations)
    scaled = cell(found, "SPY", PRIMARY_SIZE, PRIMARY_RULE, SCALED_HORIZON, permutations=permutations)
    dips_at_ten = {f"{size}": sum(1 for e in found if e.flow == "SPY" and e.rule == PRIMARY_RULE and e.size == size
                                  and e.minute == DIP_FIRST) for size in DIP_SIZES}
    return {"sessions": len(sessions), "firstDay": sessions[0].day if sessions else None,
            "lastDay": sessions[-1].day if sessions else None,
            "halfSplitDay": sessions[len(sessions) // 2].day if sessions else None,
            "events": len(found), "dipsAtTen": dips_at_ten, "grid": grid, "primary": primary, "spx": spx,
            "ablation": ablation, "sensitivity": sensitivity, "scaled": scaled,
            "verdict": verdict(primary, spx["to_close"], sensitivity, scaled)}
