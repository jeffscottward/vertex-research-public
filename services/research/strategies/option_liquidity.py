"""Measured option liquidity of the seven symbols of the option twin (research only, no orders).

The family `swing-mean-reversion` asks for a result of the liquidity gate v2. That gate measures leveraged and inverse
funds, so research/backtests/option-chain/liquidity.py applies its rule and its limits to the stored chains of SPY, QQQ,
DIA, IWM, GLD, SLV and USO. It reads the monthly expiry that a spread with DTE_TARGET and DTE_MIN trades, not the Friday
of the 24 to 48 hour study. The design has the other differences; no limit differs.

RESULTS holds what that script printed; the hash names the result document. A symbol without an entry has no result. Never
write an entry by hand. Design: docs/vertex-rebuild/designs/option-twin-liquidity/design.md.
"""
from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass
from datetime import date

from .leveraged_etf.liquidity import monthly_expiration

__all__ = ["DTE_MIN", "DTE_TARGET", "MEASURED_DTE", "RESULTS", "SYMBOLS", "LiquidityResult", "Session", "measured_expiry",
           "result_for"]

SYMBOLS = ("SPY", "QQQ", "DIA", "IWM", "GLD", "SLV", "USO")
DTE_TARGET, DTE_MIN = 30, 21
# The lowest and the highest number of days that measured_expiry can give. A result says nothing about other expiries.
MEASURED_DTE = (21, 56)
PASS, FAIL, NOT_MEASURED = "pass", "fail", "spread-not-measured"


@dataclass(frozen=True)
class Session:
    """A judged session: the median half spread, in percent of the mid price, of its reads; None without enough quotes."""

    day: str
    expiry: str
    half_spread_pct: float | None


@dataclass(frozen=True)
class LiquidityResult:
    label: str  # PASS, FAIL or NOT_MEASURED
    reasons: tuple[str, ...]
    build_day: str | None = None
    sessions: tuple[Session, ...] = ()  # the judged sessions behind the label, newest first
    document_sha256: str | None = None

    @property
    def passed(self) -> bool | None:
        """None: not measured. That is no fail and no pass."""
        return {PASS: True, FAIL: False}.get(self.label)


RESULTS: dict[str, LiquidityResult] = {}


def measured_expiry(day: date) -> date:
    """The monthly expiry nearest to DTE_TARGET days with at least DTE_MIN days, the earlier one of two that are equally
    near. The rule of choose_expiry in qc_ports/book.py; a test compares the two."""
    months = (divmod(day.year * 12 + day.month - 1 + ahead, 12) for ahead in range(4))
    expiries = [monthly_expiration(year, month + 1) for year, month in months]
    return min((expiry for expiry in expiries if (expiry - day).days >= DTE_MIN),
               key=lambda expiry: (abs((expiry - day).days - DTE_TARGET), expiry))


def result_for(symbol: str, entry_dtes: Collection[int]) -> LiquidityResult:
    """The result for spreads of `symbol` that were opened with these numbers of days to expiry."""
    if symbol not in RESULTS:
        return LiquidityResult(NOT_MEASURED, ("no-result",))
    low, high = MEASURED_DTE
    if not entry_dtes or not all(low <= days <= high for days in entry_dtes):
        return LiquidityResult(NOT_MEASURED, ("expiry-not-measured",))
    return RESULTS[symbol]
