"""Causal zero-look-ahead backtest engine for the Gann bar-extremes reversal strategy.

Strategy rules (IG reel De9W58xtMNw — @tailwindtrades):
- Short setup ("lowest tick of the highest bar"):
  1. Identify the highest-high bar `h_idx` within the trailing N-bar window `[t - N, t - 1]`.
  2. Optionally require an uptrend context (`close[h_idx] > SMA_M[h_idx]` when `trend_sma > 0`).
  3. Mark `trigger_level = low[h_idx]` ("lowest tick of the highest bar") and
     `stop_price = high[h_idx] * (1 + stop_buffer_bps / 10_000)`.
  4. Require all intermediate bars `(h_idx, t)` to close `>= trigger_level` (buyers in control),
     and bar `t` to be the FIRST candle to close strictly below `trigger_level` (close, not wick).
  5. Enter SHORT at `open[t + 1 + entry_delay_bars]` (strict causal next-bar open).
  6. Take profit: either `fixed_3r` (`entry - 3 * R`) or `prior_swing` (causal lowest low in
     `[h_idx - prior_swing_lookback, h_idx - 1]`), plus optional `max_hold_bars` time-stop.
- Symmetric long setup ("highest tick of the lowest bar"):
  Exact mirror around `l_idx` (lowest-low bar), `trigger_level = high[l_idx]`, close strictly
  above `trigger_level`, stop below `low[l_idx]`, enter LONG at next-bar open.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Literal

Direction = Literal["short", "long", "combined"]
TradeDirection = Literal["short", "long"]
ExitMode = Literal["prior_swing", "fixed_3r"]
ExitReason = Literal["stop", "tp", "time_stop", "end_of_data"]

BPS = 10_000.0


@dataclass(frozen=True)
class Bar:
    """Single OHLCV market bar ordered ascending in time."""

    timestamp: int
    date: str
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0


@dataclass(frozen=True)
class StrategyConfig:
    """Deterministic configuration for the Gann bar-extremes reversal strategy."""

    direction: Direction = "combined"
    exit_mode: ExitMode = "fixed_3r"
    swing_lookback: int = 10
    prior_swing_lookback: int = 20
    trend_sma: int = 20
    stop_buffer_bps: float = 5.0
    max_hold_bars: int | None = 20
    cost_bps_per_side: float = 2.0
    entry_delay_bars: int = 0
    risk_pct_equity: float = 0.01
    max_notional_leverage: float = 2.0
    initial_capital: float = 100_000.0
    min_risk_bps: float = 5.0
    min_prior_swing_r: float = 0.25

    def __post_init__(self) -> None:
        if self.swing_lookback < 1:
            raise ValueError(f"swing_lookback must be >= 1, got {self.swing_lookback}")
        if self.prior_swing_lookback < 1:
            raise ValueError(f"prior_swing_lookback must be >= 1, got {self.prior_swing_lookback}")
        if self.trend_sma < 0:
            raise ValueError(f"trend_sma must be >= 0, got {self.trend_sma}")
        if self.entry_delay_bars < 0:
            raise ValueError(f"entry_delay_bars must be >= 0, got {self.entry_delay_bars}")
        if self.cost_bps_per_side < 0.0:
            raise ValueError(f"cost_bps_per_side must be >= 0, got {self.cost_bps_per_side}")
        if self.max_hold_bars is not None and self.max_hold_bars < 1:
            raise ValueError(f"max_hold_bars must be >= 1 or None, got {self.max_hold_bars}")
        if self.risk_pct_equity <= 0.0:
            raise ValueError(f"risk_pct_equity must be > 0, got {self.risk_pct_equity}")
        if self.initial_capital <= 0.0:
            raise ValueError(f"initial_capital must be > 0, got {self.initial_capital}")


@dataclass(frozen=True)
class SignalCandidate:
    """Causal signal detected at bar `signal_idx` using only bars `[0..signal_idx]`."""

    direction: TradeDirection
    extreme_idx: int
    signal_idx: int
    trigger_level: float
    stop_price: float


@dataclass(frozen=True)
class Trade:
    """Completed simulated trade with full audit trail."""

    symbol: str
    direction: TradeDirection
    extreme_idx: int
    extreme_date: str
    signal_idx: int
    signal_date: str
    entry_idx: int
    entry_date: str
    exit_idx: int
    exit_date: str
    trigger_level: float
    entry_price_raw: float
    entry_price_net: float
    stop_price: float
    tp_price: float
    exit_price_raw: float
    exit_price_net: float
    exit_reason: ExitReason
    risk_per_unit: float
    units: float
    hold_bars: int
    gross_pnl: float
    cost_dollars: float
    net_pnl: float
    r_multiple: float
    return_bps: float


@dataclass(frozen=True)
class BacktestResult:
    """Output of a single causal backtest run."""

    symbol: str
    timeframe: str
    config: StrategyConfig
    trades: tuple[Trade, ...]
    equity_curve: tuple[tuple[str, float], ...]
    bar_returns: tuple[float, ...]


@dataclass(frozen=True)
class WalkForwardFold:
    """One chronological out-of-sample fold from anchored walk-forward evaluation."""

    fold_index: int
    train_start: str
    train_end: str
    test_start: str
    test_end: str
    selected_config: StrategyConfig
    train_sharpe: float
    train_trades: int
    test_result: BacktestResult


@dataclass(frozen=True)
class WalkForwardResult:
    """Combined stitched out-of-sample result across all anchored walk-forward folds."""

    symbol: str
    timeframe: str
    folds: tuple[WalkForwardFold, ...]
    stitched_result: BacktestResult
    trials_evaluated: int


def compute_causal_sma(bars: Sequence[Bar], period: int) -> list[float | None]:
    """Causal simple moving average of `close` (index `i` uses only `0..i`)."""
    n = len(bars)
    out: list[float | None] = [None] * n
    if period <= 0 or n < period:
        return out
    running = 0.0
    for i, bar in enumerate(bars):
        running += bar.close
        if i >= period:
            running -= bars[i - period].close
        if i >= period - 1:
            out[i] = running / period
    return out


def detect_signal_at_bar(
    bars: Sequence[Bar],
    t: int,
    sma: Sequence[float | None],
    config: StrategyConfig,
) -> SignalCandidate | None:
    """Detect a strictly causal Gann bar-extreme reversal signal at bar `t`.

    Inspects ONLY `bars[0..t]` and `sma[0..t]`. Never accesses any index `> t`.
    """
    lookback = config.swing_lookback
    min_idx = lookback
    if config.trend_sma > 0:
        min_idx = max(min_idx, config.trend_sma)
    if config.exit_mode == "prior_swing":
        min_idx = max(min_idx, lookback + config.prior_swing_lookback)
    if t < min_idx or t >= len(bars):
        return None

    win_start = t - lookback
    short_cand: SignalCandidate | None = None
    long_cand: SignalCandidate | None = None

    if config.direction in ("short", "combined"):
        # Highest bar strictly prior to t in [t - lookback, t - 1]; ties broken by latest bar.
        h_idx = win_start
        best_high = bars[h_idx].high
        for k in range(win_start + 1, t):
            if bars[k].high >= best_high:
                best_high = bars[k].high
                h_idx = k

        trend_ok = True
        if config.trend_sma > 0:
            sma_val = sma[h_idx]
            trend_ok = sma_val is not None and bars[h_idx].close > sma_val

        if trend_ok and bars[t].high < best_high:
            trigger = bars[h_idx].low
            if bars[t].close < trigger and all(
                bars[k].close >= trigger for k in range(h_idx + 1, t)
            ):
                stop_price = best_high * (1.0 + config.stop_buffer_bps / BPS)
                short_cand = SignalCandidate(
                    direction="short",
                    extreme_idx=h_idx,
                    signal_idx=t,
                    trigger_level=trigger,
                    stop_price=stop_price,
                )

    if config.direction in ("long", "combined"):
        # Lowest bar strictly prior to t in [t - lookback, t - 1]; ties broken by latest bar.
        l_idx = win_start
        best_low = bars[l_idx].low
        for k in range(win_start + 1, t):
            if bars[k].low <= best_low:
                best_low = bars[k].low
                l_idx = k

        trend_ok = True
        if config.trend_sma > 0:
            sma_val = sma[l_idx]
            trend_ok = sma_val is not None and bars[l_idx].close < sma_val

        if trend_ok and bars[t].low > best_low:
            trigger = bars[l_idx].high
            if bars[t].close > trigger and all(
                bars[k].close <= trigger for k in range(l_idx + 1, t)
            ):
                stop_price = best_low * (1.0 - config.stop_buffer_bps / BPS)
                long_cand = SignalCandidate(
                    direction="long",
                    extreme_idx=l_idx,
                    signal_idx=t,
                    trigger_level=trigger,
                    stop_price=stop_price,
                )

    if short_cand is not None and long_cand is not None:
        return None
    return short_cand if short_cand is not None else long_cand


def _resolve_tp_price(
    bars: Sequence[Bar],
    cand: SignalCandidate,
    entry_raw: float,
    risk_per_unit: float,
    config: StrategyConfig,
) -> float | None:
    """Compute causal take-profit target at entry, or None if invalid/already reached."""
    if config.exit_mode == "fixed_3r":
        if cand.direction == "short":
            tp = entry_raw - 3.0 * risk_per_unit
            return tp if tp > 0.0 else None
        return entry_raw + 3.0 * risk_per_unit

    p_start = cand.extreme_idx - config.prior_swing_lookback
    p_end = cand.extreme_idx
    if p_start < 0 or p_end <= p_start:
        return None

    if cand.direction == "short":
        tp = min(bars[k].low for k in range(p_start, p_end))
        if (entry_raw - tp) < config.min_prior_swing_r * risk_per_unit:
            return None
        return tp

    tp = max(bars[k].high for k in range(p_start, p_end))
    if (tp - entry_raw) < config.min_prior_swing_r * risk_per_unit:
        return None
    return tp


def run_backtest(
    bars: Sequence[Bar],
    *,
    symbol: str = "SYNTH",
    timeframe: str = "1d",
    config: StrategyConfig | None = None,
    record_start_idx: int = 0,
) -> BacktestResult:
    """Execute a strictly causal, zero-look-ahead backtest across `bars`.

    When `record_start_idx > 0`, bars `[0..record_start_idx - 1]` provide causal warmup
    for SMA and swing-lookback initialization only; trading and equity accounting begin
    strictly at bar `record_start_idx` (signals detected before `record_start_idx` may
    fill at `open[record_start_idx]` only if scheduled for `>= record_start_idx`).
    """
    cfg = config or StrategyConfig()
    n = len(bars)
    start_idx = max(0, record_start_idx)
    if n == 0 or start_idx >= n:
        return BacktestResult(
            symbol=symbol,
            timeframe=timeframe,
            config=cfg,
            trades=(),
            equity_curve=(),
            bar_returns=(),
        )

    sma = compute_causal_sma(bars, cfg.trend_sma)
    cost_rate = cfg.cost_bps_per_side / BPS

    realized_equity = cfg.initial_capital
    equity_curve: list[tuple[str, float]] = []
    trades: list[Trade] = []

    in_pos = False
    pos_cand: SignalCandidate | None = None
    pos_entry_idx = -1
    pos_entry_raw = 0.0
    pos_entry_net = 0.0
    pos_stop = 0.0
    pos_tp = 0.0
    pos_risk_unit = 0.0
    pos_units = 0.0
    pos_entry_cost = 0.0

    pending_cand: SignalCandidate | None = None
    pending_entry_idx = -1

    # Optional causal signal on the bar immediately preceding `start_idx` so OOS begins active.
    if start_idx > 0:
        pre_sig_idx = start_idx - 1 - cfg.entry_delay_bars
        if pre_sig_idx >= 0:
            pre_cand = detect_signal_at_bar(bars, pre_sig_idx, sma, cfg)
            if pre_cand is not None:
                pending_cand = pre_cand
                pending_entry_idx = start_idx

    for j in range(start_idx, n):
        bar = bars[j]

        # 1. Execute scheduled entry at bar j open (strict causal fill).
        if not in_pos and pending_cand is not None and j == pending_entry_idx:
            entry_raw = bar.open
            valid_open = (
                (pending_cand.direction == "short" and entry_raw < pending_cand.stop_price)
                or (pending_cand.direction == "long" and entry_raw > pending_cand.stop_price)
            )
            if valid_open and entry_raw > 0.0:
                risk_unit = abs(pending_cand.stop_price - entry_raw)
                if (risk_unit / entry_raw) >= (cfg.min_risk_bps / BPS):
                    tp_price = _resolve_tp_price(bars, pending_cand, entry_raw, risk_unit, cfg)
                    if tp_price is not None and realized_equity > 0.0:
                        risk_budget = realized_equity * cfg.risk_pct_equity
                        raw_units = risk_budget / risk_unit
                        max_units = (realized_equity * cfg.max_notional_leverage) / entry_raw
                        units = min(raw_units, max_units)
                        if units > 0.0:
                            entry_cost = units * entry_raw * cost_rate
                            entry_net = (
                                entry_raw * (1.0 - cost_rate)
                                if pending_cand.direction == "short"
                                else entry_raw * (1.0 + cost_rate)
                            )
                            in_pos = True
                            pos_cand = pending_cand
                            pos_entry_idx = j
                            pos_entry_raw = entry_raw
                            pos_entry_net = entry_net
                            pos_stop = pending_cand.stop_price
                            pos_tp = tp_price
                            pos_risk_unit = risk_unit
                            pos_units = units
                            pos_entry_cost = entry_cost
            pending_cand = None
            pending_entry_idx = -1

        # 2. Evaluate exit conditions on bar j if holding a position.
        if in_pos and pos_cand is not None:
            exit_raw: float | None = None
            exit_reason: ExitReason | None = None
            is_short = pos_cand.direction == "short"

            # On bars strictly after entry, check adverse/favorable open gaps first.
            if j > pos_entry_idx:
                if is_short and bar.open >= pos_stop:
                    exit_raw = bar.open
                    exit_reason = "stop"
                elif not is_short and bar.open <= pos_stop:
                    exit_raw = bar.open
                    exit_reason = "stop"
                elif is_short and bar.open <= pos_tp:
                    exit_raw = bar.open
                    exit_reason = "tp"
                elif not is_short and bar.open >= pos_tp:
                    exit_raw = bar.open
                    exit_reason = "tp"

            # Intra-bar stop and TP checks (conservative: stop wins ties).
            if exit_raw is None:
                hit_stop = (bar.high >= pos_stop) if is_short else (bar.low <= pos_stop)
                hit_tp = (bar.low <= pos_tp) if is_short else (bar.high >= pos_tp)
                if hit_stop:
                    exit_raw = pos_stop
                    exit_reason = "stop"
                elif hit_tp:
                    exit_raw = pos_tp
                    exit_reason = "tp"

            # Time-stop at bar close if neither stop nor TP fired.
            if exit_raw is None and cfg.max_hold_bars is not None:
                if (j - pos_entry_idx + 1) >= cfg.max_hold_bars:
                    exit_raw = bar.close
                    exit_reason = "time_stop"

            # End-of-series mark-to-market close.
            if exit_raw is None and j == n - 1:
                exit_raw = bar.close
                exit_reason = "end_of_data"

            if exit_raw is not None and exit_reason is not None:
                exit_cost = pos_units * exit_raw * cost_rate
                exit_net = (
                    exit_raw * (1.0 + cost_rate)
                    if is_short
                    else exit_raw * (1.0 - cost_rate)
                )
                gross_pnl = (
                    pos_units * (pos_entry_raw - exit_raw)
                    if is_short
                    else pos_units * (exit_raw - pos_entry_raw)
                )
                total_cost = pos_entry_cost + exit_cost
                net_pnl = gross_pnl - total_cost
                denom_risk = pos_units * pos_risk_unit
                r_mult = (net_pnl / denom_risk) if denom_risk > 0.0 else 0.0
                notional = pos_units * pos_entry_raw
                ret_bps = ((net_pnl / notional) * BPS) if notional > 0.0 else 0.0

                realized_equity = max(0.0, realized_equity + net_pnl)
                trades.append(
                    Trade(
                        symbol=symbol,
                        direction=pos_cand.direction,
                        extreme_idx=pos_cand.extreme_idx,
                        extreme_date=bars[pos_cand.extreme_idx].date,
                        signal_idx=pos_cand.signal_idx,
                        signal_date=bars[pos_cand.signal_idx].date,
                        entry_idx=pos_entry_idx,
                        entry_date=bars[pos_entry_idx].date,
                        exit_idx=j,
                        exit_date=bar.date,
                        trigger_level=pos_cand.trigger_level,
                        entry_price_raw=pos_entry_raw,
                        entry_price_net=pos_entry_net,
                        stop_price=pos_stop,
                        tp_price=pos_tp,
                        exit_price_raw=exit_raw,
                        exit_price_net=exit_net,
                        exit_reason=exit_reason,
                        risk_per_unit=pos_risk_unit,
                        units=pos_units,
                        hold_bars=j - pos_entry_idx + 1,
                        gross_pnl=gross_pnl,
                        cost_dollars=total_cost,
                        net_pnl=net_pnl,
                        r_multiple=r_mult,
                        return_bps=ret_bps,
                    )
                )
                in_pos = False
                pos_cand = None

        # 3. Record end-of-bar mark-to-market equity.
        if in_pos and pos_cand is not None:
            unrealized = (
                pos_units * (pos_entry_raw - bar.close)
                if pos_cand.direction == "short"
                else pos_units * (bar.close - pos_entry_raw)
            )
            mtm_eq = max(0.0, realized_equity - pos_entry_cost + unrealized)
        else:
            mtm_eq = realized_equity
        equity_curve.append((bar.date, mtm_eq))

        # 4. At bar j close, scan for a new causal signal if flat and no entry pending.
        if not in_pos and pending_cand is None:
            entry_target = j + 1 + cfg.entry_delay_bars
            if entry_target < n:
                cand = detect_signal_at_bar(bars, j, sma, cfg)
                if cand is not None:
                    pending_cand = cand
                    pending_entry_idx = entry_target

    # Compute per-bar simple returns from the mark-to-market equity curve.
    bar_returns: list[float] = []
    prev_eq = cfg.initial_capital
    for _, eq in equity_curve:
        if prev_eq > 0.0:
            bar_returns.append((eq / prev_eq) - 1.0)
        else:
            bar_returns.append(0.0)
        prev_eq = eq

    return BacktestResult(
        symbol=symbol,
        timeframe=timeframe,
        config=cfg,
        trades=tuple(trades),
        equity_curve=tuple(equity_curve),
        bar_returns=tuple(bar_returns),
    )


def split_is_oos(
    bars: Sequence[Bar],
    *,
    is_fraction: float = 0.60,
) -> tuple[list[Bar], list[Bar]]:
    """Chronological in-sample / out-of-sample split with zero look-ahead overlap."""
    if not (0.1 <= is_fraction <= 0.9):
        raise ValueError(f"is_fraction must lie in [0.1, 0.9], got {is_fraction}")
    cut = int(len(bars) * is_fraction)
    return list(bars[:cut]), list(bars[cut:])


def _quick_sharpe(bar_returns: Sequence[float], periods_per_year: float) -> float:
    """Internal annualized Sharpe helper for walk-forward fold selection."""
    n = len(bar_returns)
    if n < 2:
        return -999.0
    mu = sum(bar_returns) / n
    var = sum((r - mu) ** 2 for r in bar_returns) / (n - 1)
    if var <= 1e-24:
        return 0.0
    return (mu / math.sqrt(var)) * math.sqrt(periods_per_year)


def run_walk_forward(
    bars: Sequence[Bar],
    *,
    symbol: str,
    timeframe: str = "1d",
    base_config: StrategyConfig | None = None,
    n_folds: int = 4,
    lookback_grid: Sequence[int] = (5, 10, 20),
    trend_sma_grid: Sequence[int] = (0, 20, 50),
    max_hold_grid: Sequence[int | None] = (10, 20, 40),
    min_train_trades: int = 10,
    periods_per_year: float = 252.0,
) -> WalkForwardResult:
    """Anchored expanding-window walk-forward validation across `n_folds` unseen OOS blocks.

    Splits `bars` into `n_folds + 1` chronological blocks `[B0, B1, ..., B_n]`.
    For fold `k in 1..n_folds`, trains strictly on `B0..B_{k-1}` to select parameters,
    then evaluates the frozen config on unseen block `B_k` using `record_start_idx` so
    prior bars provide causal indicator warmup without cold-start truncation while trades
    and equity are recorded strictly within `B_k`.
    """
    base = base_config or StrategyConfig()
    total = len(bars)
    blocks = n_folds + 1
    if total < blocks * 60:
        empty = run_backtest((), symbol=symbol, timeframe=timeframe, config=base)
        return WalkForwardResult(
            symbol=symbol,
            timeframe=timeframe,
            folds=(),
            stitched_result=empty,
            trials_evaluated=0,
        )

    block_size = total // blocks
    candidate_configs = [
        replace(
            base,
            swing_lookback=lb,
            trend_sma=sma_p,
            max_hold_bars=mh,
        )
        for lb in lookback_grid
        for sma_p in trend_sma_grid
        for mh in max_hold_grid
    ]

    folds: list[WalkForwardFold] = []
    stitched_trades: list[Trade] = []
    stitched_returns: list[float] = []
    stitched_equity: list[tuple[str, float]] = []
    running_eq = base.initial_capital
    trials_evaluated = 0

    for k in range(1, blocks):
        train_end_idx = k * block_size
        test_end_idx = (k + 1) * block_size if k < blocks - 1 else total
        train_bars = bars[:train_end_idx]

        best_cfg = base
        best_sharpe = -1e9
        best_train_trades = 0

        for cand_cfg in candidate_configs:
            trials_evaluated += 1
            res = run_backtest(train_bars, symbol=symbol, timeframe=timeframe, config=cand_cfg)
            n_tr = len(res.trades)
            if n_tr < min_train_trades:
                continue
            sh = _quick_sharpe(res.bar_returns, periods_per_year)
            if sh > best_sharpe:
                best_sharpe = sh
                best_cfg = cand_cfg
                best_train_trades = n_tr

        if best_sharpe <= -1e8:
            base_res = run_backtest(train_bars, symbol=symbol, timeframe=timeframe, config=base)
            best_cfg = base
            best_sharpe = _quick_sharpe(base_res.bar_returns, periods_per_year)
            best_train_trades = len(base_res.trades)

        # Evaluate strictly on unseen OOS block [train_end_idx : test_end_idx] with causal warmup.
        test_res = run_backtest(
            bars[:test_end_idx],
            symbol=symbol,
            timeframe=timeframe,
            config=replace(best_cfg, initial_capital=running_eq),
            record_start_idx=train_end_idx,
        )
        folds.append(
            WalkForwardFold(
                fold_index=k,
                train_start=train_bars[0].date,
                train_end=train_bars[-1].date,
                test_start=bars[train_end_idx].date,
                test_end=bars[test_end_idx - 1].date,
                selected_config=best_cfg,
                train_sharpe=best_sharpe,
                train_trades=best_train_trades,
                test_result=test_res,
            )
        )
        stitched_trades.extend(test_res.trades)
        stitched_returns.extend(test_res.bar_returns)
        for dt, eq in test_res.equity_curve:
            stitched_equity.append((dt, eq))
        if test_res.equity_curve:
            running_eq = test_res.equity_curve[-1][1]

    stitched = BacktestResult(
        symbol=symbol,
        timeframe=timeframe,
        config=base,
        trades=tuple(stitched_trades),
        equity_curve=tuple(stitched_equity),
        bar_returns=tuple(stitched_returns),
    )
    return WalkForwardResult(
        symbol=symbol,
        timeframe=timeframe,
        folds=tuple(folds),
        stitched_result=stitched,
        trials_evaluated=trials_evaluated,
    )
