"""Residual reversion (ES / NQ / ZN, 5-minute bars) from Instagram reel Dg-TNT-hA3o (@thatonequant). Research only.

The reel's rules (transcript and on-screen formulas, 2026-12-15):
- Every 5 minutes, regress the NQ 5-minute return on the ES and 10-year Treasury (ZN) 5-minute returns, in basis
  points, by least squares without a constant over the previous 663 observations.
- gap = NQ return - (beta_ES * ES return + beta_ZN * ZN return) for the bar that just closed.
- Condition 1: |gap| is larger than P90 of the |residuals| of those 663 observations
  (rank = 1 + 0.9 * (663 - 1), linear interpolation, as shown in the reel).
- Condition 2 and 3: order book depth imbalance agrees with the gap and lowers the model error. Historical depth is
  not stored, so this module cannot test them; they are reported as untested.
- gap < 0: buy 1 NQ, sell round(hedge) ES; gap > 0: the opposite. hedge = beta_ES * NQ notional / ES notional,
  rounded half up, at least 1; a signal with beta_ES <= 0 or gap == 0 is skipped.
- Flatten both legs 5 minutes later.

Fill model (fixed before any result): the signal is known at the close of bar i; both legs fill at the open of
bar i + 1 and exit at the close of bar i + hold. Costs per contract and side: a commission plus a slippage of a
fraction of one tick. No orders; this module reads bars and returns numbers.
"""
from __future__ import annotations

import hashlib
import math
import random
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from strategies.pairs import ols

DESIGN = (Path(__file__).resolve().parents[4] / "docs" / "vertex-rebuild" / "designs"
          / "vertex-reel-residual-reversion" / "design.md")
DESIGN_SHA256 = "c3b249228bd04c0acce3ef17762d2c1bc77d64269bc18b423ecb4a9351cb5906"
RESULTS_HEADING = "## 12. Results"

NEW_YORK = ZoneInfo("America/New_York")
BAR_SECONDS = 300
# Regular session of the US index futures used for observations: bars that start 09:30 to 15:55 New York time.
SESSION_START_MINUTE = 9 * 60 + 30
SESSION_END_MINUTE = 16 * 60
# Same values as backtesting.l2_feed.CME_FUTURES_SPECS (a test checks this); not imported because the backtesting
# package needs pydantic and this study runs on the plain standard library.
MULTIPLIER = {"NQ": 20.0, "ES": 50.0}
TICK = {"NQ": 0.25, "ES": 0.25}
MIN_TRAIN_TRADES = 30
MIN_UNTOUCHED_TRADES = 200
MIN_T_STAT = 3.0
CONTROL_RUNS = 1000
CONTROL_SEED = 20261215


def design_sha256(path: Path = DESIGN) -> str:
    """SHA-256 of the frozen part of the design (everything above the results heading)."""
    frozen = path.read_text().split(f"\n{RESULTS_HEADING}\n", 1)[0]
    return hashlib.sha256(frozen.encode()).hexdigest()


@dataclass(frozen=True)
class Bar:
    t: int  # bar start, epoch seconds UTC
    contract: str
    open: float
    close: float


@dataclass(frozen=True)
class Observation:
    """One 5-minute bar with all three markets present and a 5-minute return for each (same contract)."""

    index: int
    t: int
    day: str
    minute: int  # minutes after New York midnight at bar start
    r_nq: float  # basis points
    r_es: float
    r_zn: float
    nq: Bar
    es: Bar


@dataclass(frozen=True)
class Signal:
    index: int
    gap: float
    threshold: float
    beta_es: float
    beta_zn: float


@dataclass(frozen=True)
class Params:
    window: int = 663
    quantile: float = 0.90
    hold: int = 1
    skip_open_minutes: int = 0  # ignore signals in the first N minutes of the session
    skip_close_minutes: int = 0  # and in the last N minutes (by bar close)
    direction: int = 1  # +1 trades against the gap (the reel); -1 trades with it (round-2 continuation variant)


@dataclass(frozen=True)
class Costs:
    commission: float = 2.25  # USD per contract and side (IBKR tiered + CME fees, approximate)
    slippage_ticks: float = 0.5  # ticks per contract and side


@dataclass(frozen=True)
class Trade:
    entry_t: int  # epoch seconds of the entry fill (open of bar i + 1)
    exit_t: int  # epoch seconds of the exit fill (close of bar i + hold)
    day: str
    side: int  # +1 long NQ / short ES; -1 short NQ / long ES
    es_contracts: int
    gap: float
    threshold: float
    nq_pnl: float
    es_pnl: float
    gross: float
    fees: float

    @property
    def net(self) -> float:
        return self.gross - self.fees


@dataclass
class Summary:
    trades: int
    wins: int
    gross: float
    fees: float
    net: float
    mean_net: float
    t_stat: float | None
    max_drawdown: float
    days: int
    daily_sharpe: float | None
    equity: list[tuple[int, float]] = field(default_factory=list)


def new_york(t: int) -> datetime:
    return datetime.fromtimestamp(t, tz=UTC).astimezone(NEW_YORK)


def in_session(t: int) -> bool:
    local = new_york(t)
    minute = local.hour * 60 + local.minute
    return local.weekday() < 5 and SESSION_START_MINUTE <= minute < SESSION_END_MINUTE


def bp(now: float, before: float) -> float:
    return (now / before - 1.0) * 1e4


def observations(nq: Iterable[Bar], es: Iterable[Bar], zn: Iterable[Bar]) -> list[Observation]:
    """Regular-session bars where NQ, ES and ZN all have this bar and the bar before it on the same contract."""
    by_t = [{bar.t: bar for bar in series} for series in (nq, es, zn)]
    out: list[Observation] = []
    for t in sorted(set(by_t[0]) & set(by_t[1]) & set(by_t[2])):
        if not in_session(t):
            continue
        now = [series[t] for series in by_t]
        before = [series.get(t - BAR_SECONDS) for series in by_t]
        if any(b is None or b.contract != n.contract for b, n in zip(before, now)):
            continue
        local = new_york(t)
        returns = [bp(n.close, b.close) for n, b in zip(now, before) if b is not None]
        out.append(Observation(len(out), t, local.date().isoformat(), local.hour * 60 + local.minute,
                               returns[0], returns[1], returns[2], now[0], now[1]))
    return out


def rank_quantile(values: Sequence[float], q: float) -> float:
    """Quantile by rank = 1 + q * (n - 1) with linear interpolation (the reel's P90 rule)."""
    ordered = sorted(values)
    if not ordered:
        raise ValueError("no values")
    rank = 1 + q * (len(ordered) - 1)
    low = math.floor(rank)
    frac = rank - low
    if low >= len(ordered):
        return ordered[-1]
    return ordered[low - 1] + frac * (ordered[low] - ordered[low - 1])


def gap_series(obs: Sequence[Observation], window: int, quantiles: Sequence[float]) -> list[dict[float, Signal]]:
    """For each observation with `window` earlier ones: the gap and the |residual| quantile threshold per quantile.

    Element k belongs to obs[window + k]. The fit uses only observations strictly before the one it scores."""
    out: list[dict[float, Signal]] = []
    for i in range(window, len(obs)):
        past = obs[i - window:i]
        y = [o.r_nq for o in past]
        x_es = [o.r_es for o in past]
        x_zn = [o.r_zn for o in past]
        fit = ols(y, [x_es, x_zn])
        b_es, b_zn = fit.coefficients
        residuals = [abs(yy - b_es * a - b_zn * b) for yy, a, b in zip(y, x_es, x_zn)]
        gap = obs[i].r_nq - b_es * obs[i].r_es - b_zn * obs[i].r_zn
        out.append({q: Signal(i, gap, rank_quantile(residuals, q), b_es, b_zn) for q in quantiles})
    return out


def hedge_contracts(beta_es: float, nq_price: float, es_price: float) -> int:
    """ES contracts per NQ contract: beta_ES * NQ notional / ES notional, rounded half up, at least 1."""
    ratio = beta_es * nq_price * MULTIPLIER["NQ"] / (es_price * MULTIPLIER["ES"])
    return max(1, math.floor(ratio + 0.5))


def trade_fees(es_contracts: int, costs: Costs) -> float:
    """Both sides of 1 NQ and `es_contracts` ES: commission and slippage."""
    per_side = (costs.commission + costs.slippage_ticks * TICK["NQ"] * MULTIPLIER["NQ"]
                + es_contracts * (costs.commission + costs.slippage_ticks * TICK["ES"] * MULTIPLIER["ES"]))
    return 2 * per_side


def _allowed(o: Observation, params: Params) -> bool:
    close_minute = o.minute + BAR_SECONDS // 60
    return (o.minute >= SESSION_START_MINUTE + params.skip_open_minutes
            and close_minute <= SESSION_END_MINUTE - params.skip_close_minutes)


def backtest(obs: Sequence[Observation], signals: Sequence[Mapping[float, Signal]], params: Params, costs: Costs,
             start: str | None = None, end: str | None = None) -> list[Trade]:
    """Trades of one parameter set. Signals at observations whose day is in [start, end] (inclusive) are used.

    One position at a time. Entry at the open of bar i + 1, exit at the close of bar i + hold; the bars from i to
    i + hold must be consecutive 5-minute bars of the same day and NQ/ES contracts, else the signal is skipped."""
    trades: list[Trade] = []
    busy_until = -1
    for row in signals:
        s = row[params.quantile]
        i = s.index
        o = obs[i]
        if i <= busy_until or (start and o.day < start) or (end and o.day > end) or not _allowed(o, params):
            continue
        if abs(s.gap) <= s.threshold or s.gap == 0 or s.beta_es <= 0:
            continue
        last = i + params.hold
        if last >= len(obs):
            continue
        path = obs[i:last + 1]
        if any(b.t - a.t != BAR_SECONDS or b.day != a.day or b.nq.contract != a.nq.contract
               or b.es.contract != a.es.contract for a, b in zip(path, path[1:])):
            continue
        entry, exit_ = obs[i + 1], obs[last]
        side = params.direction * (1 if s.gap < 0 else -1)
        n_es = hedge_contracts(s.beta_es, o.nq.close, o.es.close)
        nq_pnl = side * (exit_.nq.close - entry.nq.open) * MULTIPLIER["NQ"]
        es_pnl = -side * n_es * (exit_.es.close - entry.es.open) * MULTIPLIER["ES"]
        trades.append(Trade(entry.t, exit_.t + BAR_SECONDS, o.day, side, n_es, s.gap, s.threshold, nq_pnl, es_pnl,
                            nq_pnl + es_pnl, trade_fees(n_es, costs)))
        busy_until = last - 1  # a new signal may come at the exit bar (flatten, then enter again)
    return trades


def max_drawdown(values: Iterable[float]) -> float:
    peak, equity, worst = 0.0, 0.0, 0.0
    for value in values:
        equity += value
        peak = max(peak, equity)
        worst = min(worst, equity - peak)
    return worst


def summarize(trades: Sequence[Trade], days: Sequence[str] = ()) -> Summary:
    """Totals in USD per 1 NQ unit. `days`: every session day of the window (days without trades count as 0)."""
    nets = [t.net for t in trades]
    n = len(nets)
    mean = math.fsum(nets) / n if n else 0.0
    t_stat = None
    if n > 1:
        sd = math.sqrt(math.fsum((x - mean) ** 2 for x in nets) / (n - 1))
        t_stat = mean / (sd / math.sqrt(n)) if sd > 0 else None
    daily: dict[str, float] = {d: 0.0 for d in days}
    for t in trades:
        daily[t.day] = daily.get(t.day, 0.0) + t.net
    sharpe = None
    if len(daily) > 1:
        values = list(daily.values())
        dm = math.fsum(values) / len(values)
        dsd = math.sqrt(math.fsum((x - dm) ** 2 for x in values) / (len(values) - 1))
        sharpe = dm / dsd * math.sqrt(252) if dsd > 0 else None
    equity, running = [], 0.0
    for t in trades:
        running += t.net
        equity.append((t.exit_t, running))
    return Summary(n, sum(1 for x in nets if x > 0), math.fsum(t.gross for t in trades),
                   math.fsum(t.fees for t in trades), math.fsum(nets), mean, t_stat, max_drawdown(nets),
                   len(daily), sharpe, equity)


def session_days(obs: Sequence[Observation], start: str, end: str) -> list[str]:
    return sorted({o.day for o in obs if start <= o.day <= end})


def first_full_day(obs: Sequence[Observation], window: int) -> str | None:
    """The first session day whose first observation has at least `window` earlier observations."""
    seen: set[str] = set()
    for o in obs:
        if o.day not in seen:
            seen.add(o.day)
            if o.index >= window:
                return o.day
    return None


def total(trades: Iterable[Trade]) -> float:
    return math.fsum(t.net for t in trades)


def stress_net(trades: Iterable[Trade], costs: Costs) -> float:
    """Net P&L of the same trades with the fees recomputed at `costs`."""
    return math.fsum(t.gross - trade_fees(t.es_contracts, costs) for t in trades)


def choose(train: Mapping[str, Sequence[Trade]], order: Sequence[str]) -> str | None:
    """Highest train net P&L among variants with at least MIN_TRAIN_TRADES trades; a tie goes to the earlier
    variant in `order`; None when no variant is eligible."""
    best: str | None = None
    for name in order:
        trades = train[name]
        if len(trades) >= MIN_TRAIN_TRADES and (best is None or total(trades) > total(train[best])):
            best = name
    return best


def random_control(trades: Sequence[Trade], runs: int = CONTROL_RUNS, seed: int = CONTROL_SEED) -> float | None:
    """Share of runs with a strictly higher net P&L than the strategy when each trade's direction is a coin flip.

    Each run keeps every trade's entry, exit, ES hedge size and fees; a flip negates the trade's gross P&L."""
    if not trades:
        return None
    rng = random.Random(seed)
    actual, fees = total(trades), math.fsum(t.fees for t in trades)
    higher = 0
    for _ in range(runs):
        if math.fsum(t.gross * rng.choice((1, -1)) for t in trades) - fees > actual:
            higher += 1
    return higher / runs


@dataclass(frozen=True)
class Verdict:
    label: str  # "Edge shown", "Weak edge", "Weak edge (exploratory)" or "No edge"
    checks: tuple[tuple[str, bool, str], ...]  # (condition, passed, value)


def verdict(validation: Sequence[Trade], holdout: Sequence[Trade], stress: Costs, round_no: int = 1) -> Verdict:
    """Pre-registered verdict on the untouched trades (validation + holdout, pooled). A missing t-statistic fails
    its check. The random-direction share is reported as the last check, always passing (diagnostic). A round-2
    variant is capped at "Weak edge (exploratory)"."""
    untouched = [*validation, *holdout]
    s = summarize(untouched)
    share = random_control(untouched)
    v_net, h_net, s_net = total(validation), total(holdout), stress_net(untouched, stress)
    checks = (
        ("validation net > 0", v_net > 0, f"{v_net:.2f}"),
        ("holdout net > 0", h_net > 0, f"{h_net:.2f}"),
        (f"untouched trades >= {MIN_UNTOUCHED_TRADES}", s.trades >= MIN_UNTOUCHED_TRADES, str(s.trades)),
        (f"t >= {MIN_T_STAT:g}", s.t_stat is not None and s.t_stat >= MIN_T_STAT,
         "-" if s.t_stat is None else f"{s.t_stat:.2f}"),
        ("stress net > 0", s_net > 0, f"{s_net:.2f}"),
    )
    # Diagnostic only (not a verdict check): with >= 200 trades, t >= 3 already implies a share far below 5%.
    control = ("random-direction runs with a higher net (diagnostic)", True, "-" if share is None else f"{share:.3f}")
    if not (checks[0][1] and checks[1][1]):
        return Verdict("No edge", (*checks, control))
    if round_no > 1:
        return Verdict("Weak edge (exploratory)", (*checks, control))
    return Verdict("Edge shown" if all(c[1] for c in checks) else "Weak edge", (*checks, control))
