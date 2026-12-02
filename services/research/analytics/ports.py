"""Ports for cross-asset series analytics and factor/signal evaluation (research only).

The ports take plain chronological ISO dates and finite numbers and return
plain Python values aligned to the input dates. ``None`` marks a warmup bar or
an undefined value. Implementations live in adapters (``gs_quant_backend.py``,
``ml4t_backend.py``); report and research code depend on these ports only,
never on a vendor package. Results are research data and grant no trading
authority.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Literal, Protocol, TypedDict, runtime_checkable

Series = list[float | None]
PriceMap = Mapping[str, tuple[Sequence[str], Sequence[float]]]
FactorMap = Mapping[str, Mapping[str, float]]


class IcSummary(TypedDict):
    """Cross-sectional Spearman rank IC summary for one forward-return horizon."""

    mean: float | None
    std: float | None
    ir: float | None
    t_stat: float | None
    p_value: float | None
    hit_rate: float | None
    count: int


class SignalEvaluationReport(TypedDict):
    """Plain JSON-serializable factor/signal IC and quantile evaluation report."""

    engine: str
    research_only: Literal[True]
    quantiles: int
    periods: list[int]
    observations: int
    dates: list[str]
    ic_series: dict[str, Series]
    ic_summary: dict[str, IcSummary]
    quantile_mean_returns: dict[str, dict[str, float | None]]
    factor_returns: dict[str, Series]
    quantile_turnover: dict[str, float | None]
    rank_autocorrelation: float | None


@runtime_checkable
class SeriesAnalytics(Protocol):
    """Rolling risk and statistics functions over one price series (optionally against a benchmark)."""

    engine_id: str

    def realized_volatility(self, dates: Sequence[str], closes: Sequence[float], window: int) -> Series:
        """Annualized volatility of simple returns over ``window`` returns, in percent."""
        ...

    def exponential_volatility(self, dates: Sequence[str], closes: Sequence[float], beta: float) -> Series:
        """Annualized exponentially weighted volatility of simple returns, in percent (decay ``beta``)."""
        ...

    def zscore(self, dates: Sequence[str], values: Sequence[float], window: int) -> Series:
        """Rolling z-score of each value against the trailing ``window`` values (sample deviation)."""
        ...

    def beta(self, dates: Sequence[str], closes: Sequence[float], benchmark_dates: Sequence[str],
             benchmark_closes: Sequence[float], window: int) -> Series:
        """Rolling beta of simple returns against the benchmark on common dates."""
        ...

    def correlation(self, dates: Sequence[str], closes: Sequence[float], benchmark_dates: Sequence[str],
                    benchmark_closes: Sequence[float], window: int) -> Series:
        """Rolling correlation of simple returns with the benchmark on common dates."""
        ...

    def max_drawdown(self, dates: Sequence[str], closes: Sequence[float], window: int | None) -> Series:
        """Worst fall from a running peak (a fraction, 0 or negative).

        With ``window=None`` it is the worst fall since the first bar. With a window it is the lowest
        ``close / running peak - 1`` of the last ``window`` bars, each running peak taken over the
        ``window`` bars up to that bar (the gs-quant ``max_drawdown`` convention).
        """
        ...


@runtime_checkable
class SignalEvaluation(Protocol):
    """Cross-sectional factor/signal information coefficient and quantile evaluation."""

    engine_id: str

    def evaluate_signal(
        self,
        factor: FactorMap,
        prices: PriceMap,
        periods: Sequence[int] = (1, 5, 10),
        quantiles: int = 5,
    ) -> SignalEvaluationReport:
        """Compute cross-sectional Spearman rank IC, quantile returns, turnover and rank autocorrelation."""
        ...
