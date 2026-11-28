"""Pre-registered true-delta confirmation filter study for AMT rules A and C (research only).

Follow-up of docs/specs/strategies/order-flow-amt-auction.md (card vertex-orderflow-delta-filter).
Spec: docs/specs/strategies/order-flow-amt-delta-filter.md (frozen above "## Results" by SPEC_SHA256).

Enforces the zero-peeking time gate: below MIN_SESSIONS (60) qualifying streamed ES+NQ regular sessions
from FIRST_STREAMED_DAY (2026-11-20), only session readiness is reported and no trade, P&L or delta-agreement
outcome is computed.
"""
from __future__ import annotations

import hashlib
import math
import random
from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from strategies.flow_control.control import FUTURES_RULES
from strategies.flow_control.stability import (
    EXIT_TIME_GATED,
    FIRST_STREAMED_DAY,
    MIN_STREAMED_COVERED_MINUTES,
    SESSION_MINUTES,
    classify_session_day,
    ny_session_minute,
)
from strategies.flow_control.study import row_stats
from strategies.imom.data import is_closed, is_early_close, ms_at
from strategies.noise_band import Session

from . import profile, rules
from .data import SYMBOLS, FlowMinute
from .options import OPEN_MINUTE_OF_DAY
from .rules import BAR_MINUTES, RESULTS_HEADING, RULES, Trade
from .study import CAPITAL, FLOW_WINDOW_MINUTES, STRESS, daily_pnl, trade_net, usd

SPEC = Path(__file__).resolve().parents[4] / "docs" / "specs" / "strategies" / "order-flow-amt-delta-filter.md"
# SHA-256 of the delta-filter spec above "## Results", fixed before any streamed ES/NQ delta data are read.
SPEC_SHA256 = "70c6d46e2644d3057272b1f94e6fa6142c98ce0ee9af11908b9176d55bb0c888"

SCHEMA = "order-flow-amt-delta-filter-v1"
DELTA_SOURCE = {"SPY": "ES", "QQQ": "NQ"}
STREAM_SYMBOLS = ("ES", "NQ")
MIN_SESSIONS = 60
CHECKPOINTS = (60, 120, 180)
MIN_ARM_TRADES = 30
MIN_COVERED_SECONDS = FUTURES_RULES.min_covered_seconds  # 55
MIN_WINDOW_COVERAGE = 0.90
PERMUTATIONS = 20_000
PERMUTATION_SEED = 20261128
N_TESTS = len(RULES) * len(CHECKPOINTS)  # 2 rules x 3 scheduled looks = 6
ALPHA = 0.05 / N_TESTS
LIMIT_TEXT = (
    "Underlying 5-minute bar fills; screen only (no option form or NautilusTrader replay; "
    "promising requires a follow-up confirmation study)."
)

__all__ = [
    "ALPHA",
    "CHECKPOINTS",
    "DELTA_SOURCE",
    "EXIT_TIME_GATED",
    "FIRST_STREAMED_DAY",
    "LIMIT_TEXT",
    "MIN_ARM_TRADES",
    "MIN_COVERED_SECONDS",
    "MIN_SESSIONS",
    "MIN_STREAMED_COVERED_MINUTES",
    "MIN_WINDOW_COVERAGE",
    "N_TESTS",
    "PERMUTATIONS",
    "PERMUTATION_SEED",
    "SCHEMA",
    "SPEC",
    "SPEC_SHA256",
    "STREAM_SYMBOLS",
    "bar_coverage_problems",
    "delta_reading",
    "earliest_ready_day",
    "permutation_test",
    "readiness",
    "run",
    "spec_sha256",
    "verdict_of",
]


def spec_sha256(path: Path = SPEC) -> str:
    """SHA-256 of the frozen part of the delta-filter spec (everything above the '## Results' heading)."""
    frozen = path.read_text().split(f"\n{RESULTS_HEADING}\n", 1)[0]
    return hashlib.sha256(frozen.encode()).hexdigest()


def _parse_iso_day(name: str, value: str) -> date:
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError(f"{name} must be canonical YYYY-MM-DD, got {value!r}")
    return parsed


def earliest_ready_day(remaining: int, after_day: str) -> str | None:
    """Earliest calendar date on which `remaining` additional full NYSE RTH sessions can finish after `after_day`."""
    if remaining <= 0:
        return None
    cur = _parse_iso_day("after_day", after_day) + timedelta(days=1)
    count = 0
    while True:
        if not is_closed(cur) and not is_early_close(cur):
            count += 1
            if count == remaining:
                return cur.isoformat()
        cur += timedelta(days=1)


def _validate_gate_floor(first_day: str, min_sessions: int, min_covered_minutes: int) -> None:
    parsed_first = _parse_iso_day("first_day", first_day)
    if parsed_first < date.fromisoformat(FIRST_STREAMED_DAY):
        raise ValueError(f"first_day {first_day} is before streamed tape start {FIRST_STREAMED_DAY}")
    if min_sessions < MIN_SESSIONS:
        raise ValueError(f"min_sessions {min_sessions} is below the zero-peeking floor {MIN_SESSIONS}")
    if min_covered_minutes < MIN_STREAMED_COVERED_MINUTES or min_covered_minutes > SESSION_MINUTES:
        raise ValueError(
            f"min_covered_minutes {min_covered_minutes} must be between "
            f"{MIN_STREAMED_COVERED_MINUTES} and {SESSION_MINUTES}"
        )


def readiness(
    flow: Mapping[str, Mapping[int, FlowMinute]],
    *,
    first_day: str = FIRST_STREAMED_DAY,
    min_sessions: int = MIN_SESSIONS,
    min_covered_minutes: int = MIN_STREAMED_COVERED_MINUTES,
    as_of: str | None = None,
) -> dict:
    """Count qualifying streamed ES+NQ RTH sessions without reading prices, trades or delta values."""
    _validate_gate_floor(first_day, min_sessions, min_covered_minutes)
    if as_of is not None:
        _parse_iso_day("as_of", as_of)

    covered_by_day: dict[str, dict[str, set[int]]] = {symbol: {} for symbol in STREAM_SYMBOLS}
    all_days: set[str] = set()
    for symbol in STREAM_SYMBOLS:
        for minute_ms, row in flow.get(symbol, {}).items():
            if minute_ms % 60_000 != 0:
                raise ValueError(f"{symbol}: non-minute-aligned timestamp {minute_ms}")
            ts = datetime.fromtimestamp(minute_ms / 1000.0, tz=UTC)
            loc = ny_session_minute(ts)
            if loc is None:
                continue
            day, offset = loc
            all_days.add(day)
            if row.covered_seconds >= MIN_COVERED_SECONDS:
                covered_by_day[symbol].setdefault(day, set()).add(offset)
    pre_stream_days = sorted(day for day in all_days if day < first_day)
    candidate_days = sorted(day for day in all_days if day >= first_day)

    qualifying: list[str] = []
    disqualified: list[dict] = []
    reason_counts: Counter[str] = Counter()
    for day in candidate_days:
        es_cov = len(covered_by_day["ES"].get(day, ()))
        nq_cov = len(covered_by_day["NQ"].get(day, ()))
        reason = classify_session_day(day, es_cov, nq_cov, min_covered_minutes=min_covered_minutes)
        if reason is None:
            qualifying.append(day)
        else:
            reason_counts[reason] += 1
            disqualified.append({"day": day, "reason": reason, "esCovered": es_cov, "nqCovered": nq_cov})

    remaining = max(0, min_sessions - len(qualifying))
    ready = remaining == 0
    anchor = (date.fromisoformat(first_day) - timedelta(days=1)).isoformat()
    if candidate_days and candidate_days[-1] > anchor:
        anchor = candidate_days[-1]
    if as_of is not None and as_of > anchor:
        anchor = as_of

    return {
        "ready": ready,
        "firstStreamedDay": first_day,
        "minSessions": min_sessions,
        "minCoveredMinutes": min_covered_minutes,
        "minCoveredSeconds": MIN_COVERED_SECONDS,
        "qualifyingCount": len(qualifying),
        "remainingSessions": remaining,
        "qualifyingDays": qualifying,
        "firstQualifyingDay": qualifying[0] if qualifying else None,
        "lastQualifyingDay": qualifying[-1] if qualifying else None,
        "preStreamDaysSkipped": len(pre_stream_days),
        "disqualifiedCounts": dict(sorted(reason_counts.items())),
        "disqualified": disqualified,
        "earliestReadyDay": earliest_ready_day(remaining, anchor),
    }


def bar_coverage_problems(
    sessions: Mapping[str, Sequence[Session]],
    qualifying_days: Sequence[str],
) -> list[str]:
    """Verify sessions are strictly ascending with unique dates, every qualifying day and its non-early-close prior
    trading day have full 78-bar sessions, and at least profile.ATR_SESSIONS + 1 prior sessions exist for ATR14."""
    problems: list[str] = []
    min_atr_index = profile.ATR_SESSIONS + 1
    for symbol in SYMBOLS:
        seq = sessions.get(symbol, ())
        if any(seq[i].day <= seq[i - 1].day for i in range(1, len(seq))):
            problems.append(f"{symbol}: sessions are not strictly ascending with unique dates")
            continue
        index_by_day = {session.day.isoformat(): i for i, session in enumerate(seq)}
        missing_days: list[str] = []
        missing_prior: list[str] = []
        missing_warmup: list[str] = []
        for day in qualifying_days:
            idx = index_by_day.get(day)
            if idx is None or not rules.tradable(seq[idx]):
                missing_days.append(day)
                continue
            prev = rules.previous_trading_day(date.fromisoformat(day))
            if not is_early_close(prev):
                if idx < 1 or seq[idx - 1].day != prev or not rules.tradable(seq[idx - 1]):
                    missing_prior.append(prev.isoformat())
                elif idx < min_atr_index:
                    missing_warmup.append(day)
        if missing_days:
            sample = ", ".join(missing_days[:5])
            suffix = f" (+{len(missing_days) - 5} more)" if len(missing_days) > 5 else ""
            problems.append(f"{symbol}: missing full 78-bar sessions for {len(missing_days)} qualifying day(s): {sample}{suffix}")
        if missing_prior:
            unique_prior = sorted(set(missing_prior))
            sample = ", ".join(unique_prior[:5])
            suffix = f" (+{len(unique_prior) - 5} more)" if len(unique_prior) > 5 else ""
            problems.append(f"{symbol}: missing prior full 78-bar sessions for {len(unique_prior)} day(s): {sample}{suffix}")
        if missing_warmup:
            sample = ", ".join(missing_warmup[:5])
            suffix = f" (+{len(missing_warmup) - 5} more)" if len(missing_warmup) > 5 else ""
            problems.append(
                f"{symbol}: fewer than {min_atr_index} prior sessions for ATR14 warm-up on "
                f"{len(missing_warmup)} qualifying day(s): {sample}{suffix}"
            )
    return problems


def delta_reading(trade: Trade, flow: Mapping[str, Mapping[int, FlowMinute]]) -> dict:
    """True futures delta over [max(09:30, signal_close - 30m), signal_close) for `trade`."""
    source = DELTA_SOURCE[trade.symbol]
    open_ms = int(ms_at(trade.day, OPEN_MINUTE_OF_DAY))
    end_ms = int(ms_at(trade.day, OPEN_MINUTE_OF_DAY + BAR_MINUTES * (trade.signal_bar + 1)))
    start_ms = max(open_ms, end_ms - FLOW_WINDOW_MINUTES * 60_000)
    window_minutes = (end_ms - start_ms) // 60_000
    required_minutes = math.ceil(MIN_WINDOW_COVERAGE * window_minutes)

    minutes = flow.get(source, {})
    covered_rows = [
        minutes[m]
        for m in range(start_ms, end_ms, 60_000)
        if m in minutes and minutes[m].covered_seconds >= MIN_COVERED_SECONDS
    ]
    covered_minutes = len(covered_rows)
    measured = covered_minutes >= required_minutes
    if not measured:
        delta: float | None = None
        agrees: bool | None = None
    else:
        delta = float(sum(row.delta for row in covered_rows))
        agrees = False if delta == 0.0 else (delta > 0.0) == (trade.side > 0)

    return {
        "source": source,
        "windowMinutes": window_minutes,
        "coveredMinutes": covered_minutes,
        "requiredMinutes": required_minutes,
        "coverage": covered_minutes / window_minutes if window_minutes > 0 else 0.0,
        "measured": measured,
        "delta": delta,
        "agrees": agrees,
    }


def permutation_test(
    kept_nets: Sequence[float],
    dropped_nets: Sequence[float],
    *,
    permutations: int = PERMUTATIONS,
    seed: int = PERMUTATION_SEED,
) -> dict:
    """One-sided permutation test for H1: mean(kept_nets) > mean(dropped_nets)."""
    if permutations < 1:
        raise ValueError(f"permutations must be >= 1, got {permutations}")
    n_kept = len(kept_nets)
    n_dropped = len(dropped_nets)
    kept_mean = (sum(kept_nets) / n_kept) if n_kept else None
    dropped_mean = (sum(dropped_nets) / n_dropped) if n_dropped else None
    if n_kept == 0 or n_dropped == 0:
        return {
            "pValue": None,
            "observedLiftUsd": None,
            "keptMeanUsd": kept_mean,
            "droppedMeanUsd": dropped_mean,
            "permutations": permutations,
            "seed": seed,
            "exceedances": None,
        }

    pool = [float(x) for x in kept_nets] + [float(x) for x in dropped_nets]
    total_sum = sum(pool)
    obs_lift = float(kept_mean) - float(dropped_mean)
    rng = random.Random(seed)
    exceedances = 0
    for _ in range(permutations):
        sample_sum = sum(rng.sample(pool, n_kept))
        perm_lift = (sample_sum / n_kept) - ((total_sum - sample_sum) / n_dropped)
        if perm_lift >= obs_lift - 1e-12:
            exceedances += 1

    return {
        "pValue": (1 + exceedances) / (1 + permutations),
        "observedLiftUsd": obs_lift,
        "keptMeanUsd": kept_mean,
        "droppedMeanUsd": dropped_mean,
        "permutations": permutations,
        "seed": seed,
        "exceedances": exceedances,
    }


def verdict_of(
    rule: str,
    sessions_count: int,
    kept_trades: int,
    dropped_trades: int,
    kept_net_base: float,
    kept_net_stress: float,
    perm: Mapping,
) -> tuple[str, str]:
    """Pre-registered verdict order for one rule (A or C)."""
    if sessions_count < MIN_SESSIONS:
        return (
            "needs-more-data",
            f"Needs more data. Rule {rule}: {sessions_count} streamed sessions ({MIN_SESSIONS} needed). {LIMIT_TEXT}",
        )
    head = (
        f"Rule {rule}: {kept_trades} kept / {dropped_trades} dropped trades across {sessions_count} streamed sessions, "
        f"kept net {usd(kept_net_base)} base ({usd(kept_net_stress)} stress)"
    )
    if kept_trades < MIN_ARM_TRADES or dropped_trades < MIN_ARM_TRADES:
        return (
            "needs-more-data",
            f"Needs more data. {head} ({MIN_ARM_TRADES} needed per arm). {LIMIT_TEXT}",
        )
    if kept_net_base <= 0 or kept_net_stress <= 0:
        return "no-edge", f"No edge. {head}. {LIMIT_TEXT}"
    p = perm.get("pValue")
    p_text = (
        "permutation p not computable"
        if p is None
        else f"one-sided permutation p = {p:.4f} (bar {ALPHA:.4f}, Bonferroni {N_TESTS} tests)"
    )
    if p is None or p >= ALPHA:
        return "no-edge", f"No edge. {head}, {p_text}. {LIMIT_TEXT}"
    return "promising", f"Promising (confirmation study needed). {head}, {p_text}. {LIMIT_TEXT}"


def _held_minutes(trades: Sequence[Trade]) -> float:
    return float(sum(BAR_MINUTES * (t.exit_bar - t.entry_bar + 1) for t in trades))


def _arm_stats(trades: Sequence[Trade], days: Sequence[str], cost_multiple: float = 1.0) -> dict:
    nets = [trade_net(t, cost_multiple) for t in trades]
    pnl = daily_pnl([(t.day, net) for t, net in zip(trades, nets)], days)
    return row_stats(nets, pnl, days, CAPITAL, _held_minutes(trades), len(SYMBOLS))


def _symbol_summary(kept: Sequence[Trade], dropped: Sequence[Trade], unmeasured: Sequence[Trade]) -> dict:
    out = {}
    for symbol in SYMBOLS:
        k_trades = [t for t in kept if t.symbol == symbol]
        d_trades = [t for t in dropped if t.symbol == symbol]
        u_trades = [t for t in unmeasured if t.symbol == symbol]
        k_base = [trade_net(t, 1.0) for t in k_trades]
        d_base = [trade_net(t, 1.0) for t in d_trades]
        out[symbol] = {
            "source": DELTA_SOURCE[symbol],
            "keptTrades": len(k_trades),
            "droppedTrades": len(d_trades),
            "unmeasuredTrades": len(u_trades),
            "keptBaseNetUsd": float(sum(k_base)),
            "keptStressNetUsd": float(sum(trade_net(t, STRESS) for t in k_trades)),
            "keptWinRate": (sum(1 for x in k_base if x > 0) / len(k_base)) if k_base else 0.0,
            "droppedBaseNetUsd": float(sum(d_base)),
            "droppedStressNetUsd": float(sum(trade_net(t, STRESS) for t in d_trades)),
            "droppedWinRate": (sum(1 for x in d_base if x > 0) / len(d_base)) if d_base else 0.0,
        }
    return out


def run(
    sessions: Mapping[str, Sequence[Session]],
    flow: Mapping[str, Mapping[int, FlowMinute]],
    *,
    ex_dates: Mapping[str, Collection[str]] | None = None,
    first_day: str = FIRST_STREAMED_DAY,
    min_sessions: int = MIN_SESSIONS,
    min_covered_minutes: int = MIN_STREAMED_COVERED_MINUTES,
    permutations: int = PERMUTATIONS,
    seed: int = PERMUTATION_SEED,
    as_of: str | None = None,
) -> dict:
    """Run the pre-registered delta-filter study, or return time-gated readiness with zero peeking."""
    status = readiness(
        flow,
        first_day=first_day,
        min_sessions=min_sessions,
        min_covered_minutes=min_covered_minutes,
        as_of=as_of,
    )
    spec_info = {
        "path": "docs/specs/strategies/order-flow-amt-delta-filter.md",
        "sha256": SPEC_SHA256,
        "parentPath": "docs/specs/strategies/order-flow-amt-auction.md",
        "parentSha256": rules.SPEC_SHA256,
    }
    if not status["ready"]:
        return {
            "schema": SCHEMA,
            "status": "time-gated",
            "spec": spec_info,
            "readiness": status,
            "verdict": "needs-more-data",
            "verdicts": None,
            "rules": None,
            "limit": LIMIT_TEXT,
        }

    qualifying_days: list[str] = status["qualifyingDays"]
    problems = bar_coverage_problems(sessions, qualifying_days)
    if problems:
        raise ValueError("Bar coverage incomplete for qualifying streamed sessions: " + "; ".join(problems))

    qualifying_set = frozenset(qualifying_days)
    ex = ex_dates or {}
    trades_by_rule: dict[str, list[Trade]] = {rule: [] for rule in RULES}
    for symbol in SYMBOLS:
        symbol_trades = rules.trades(symbol, sessions[symbol], first_day=qualifying_days[0], ex_dates=ex.get(symbol, ()))
        for rule in RULES:
            trades_by_rule[rule].extend(t for t in symbol_trades[rule] if t.day in qualifying_set)

    rule_results: dict[str, dict] = {}
    verdicts: dict[str, dict] = {}
    for rule in RULES:
        all_trades = sorted(trades_by_rule[rule], key=lambda t: (t.day, t.signal_bar, t.symbol))
        kept: list[Trade] = []
        dropped: list[Trade] = []
        unmeasured: list[Trade] = []
        readings: list[dict] = []
        for trade in all_trades:
            reading = delta_reading(trade, flow)
            if not reading["measured"]:
                unmeasured.append(trade)
                arm = "unmeasured"
            elif reading["agrees"]:
                kept.append(trade)
                arm = "kept"
            else:
                dropped.append(trade)
                arm = "dropped"
            readings.append({
                "symbol": trade.symbol,
                "day": trade.day,
                "side": trade.side,
                "signalBar": trade.signal_bar,
                "exitReason": trade.exit_reason,
                "baseNetUsd": trade_net(trade, 1.0),
                "stressNetUsd": trade_net(trade, STRESS),
                "arm": arm,
                "reading": reading,
            })

        measured = kept + dropped
        kept_base_stats = _arm_stats(kept, qualifying_days, 1.0)
        kept_stress_stats = _arm_stats(kept, qualifying_days, STRESS)
        dropped_base_stats = _arm_stats(dropped, qualifying_days, 1.0)
        dropped_stress_stats = _arm_stats(dropped, qualifying_days, STRESS)
        unfiltered_base_stats = _arm_stats(measured, qualifying_days, 1.0)
        unfiltered_stress_stats = _arm_stats(measured, qualifying_days, STRESS)
        all_base_stats = _arm_stats(all_trades, qualifying_days, 1.0)

        perm = permutation_test(
            [trade_net(t, 1.0) for t in kept],
            [trade_net(t, 1.0) for t in dropped],
            permutations=permutations,
            seed=seed,
        )
        verdict, text = verdict_of(
            rule,
            len(qualifying_days),
            len(kept),
            len(dropped),
            kept_base_stats["netUsd"],
            kept_stress_stats["netUsd"],
            perm,
        )
        verdicts[rule] = {"verdict": verdict, "text": text}
        rule_results[rule] = {
            "counts": {
                "allSignals": len(all_trades),
                "measured": len(measured),
                "kept": len(kept),
                "dropped": len(dropped),
                "unmeasured": len(unmeasured),
                "keepRate": (len(kept) / len(measured)) if measured else 0.0,
            },
            "arms": {
                "kept": {"base": kept_base_stats, "stress": kept_stress_stats},
                "dropped": {"base": dropped_base_stats, "stress": dropped_stress_stats},
                "unfilteredMeasured": {"base": unfiltered_base_stats, "stress": unfiltered_stress_stats},
                "allSignals": {"base": all_base_stats},
            },
            "permutation": perm,
            "bySymbol": _symbol_summary(kept, dropped, unmeasured),
            "trades": readings,
        }

    rule_verdict_values = [verdicts[rule]["verdict"] for rule in RULES]
    if "promising" in rule_verdict_values:
        overall = "promising"
    elif all(v == "needs-more-data" for v in rule_verdict_values):
        overall = "needs-more-data"
    else:
        overall = "no-edge"

    return {
        "schema": SCHEMA,
        "status": "completed",
        "spec": spec_info,
        "readiness": status,
        "days": {
            "count": len(qualifying_days),
            "first": qualifying_days[0],
            "last": qualifying_days[-1],
        },
        "alpha": ALPHA,
        "tests": N_TESTS,
        "checkpoints": list(CHECKPOINTS),
        "verdict": overall,
        "verdicts": verdicts,
        "rules": rule_results,
        "limit": LIMIT_TEXT,
    }
