"""Gann highest-bar-low / lowest-bar-high reversal research strategy (IG reel De9W58xtMNw).

Research only: causal historical backtest engine, walk-forward validation, multiple-testing
statistics (DSR / PSR / Benjamini-Hochberg), defined-risk options-twin translation, and
dark SVG/HTML reporting across Vertex Research's Core 7 canonical markets.
"""

from .engine import (
    BacktestResult,
    Bar,
    StrategyConfig,
    Trade,
    WalkForwardFold,
    WalkForwardResult,
    run_backtest,
    run_walk_forward,
    split_is_oos,
)
from .metrics import (
    DeflatedSharpe,
    PerformanceMetrics,
    benjamini_hochberg,
    compute_metrics,
    deflated_sharpe,
    expected_max_sharpe,
    normal_cdf,
    normal_quantile,
)

__all__ = [
    "BacktestResult",
    "Bar",
    "DeflatedSharpe",
    "PerformanceMetrics",
    "StrategyConfig",
    "Trade",
    "WalkForwardFold",
    "WalkForwardResult",
    "benjamini_hochberg",
    "compute_metrics",
    "deflated_sharpe",
    "expected_max_sharpe",
    "normal_cdf",
    "normal_quantile",
    "run_backtest",
    "run_walk_forward",
    "split_is_oos",
]
