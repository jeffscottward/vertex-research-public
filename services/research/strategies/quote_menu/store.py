"""Quote store of the quote-menu study: real end-of-day option quotes of SPY, QQQ and IWM.

`DuckStore` reads the parquet archive `options-dataset-hist` through one sorted DuckDB file, so a chain or the
life of a few contracts is one short query. DuckDB is imported lazily; `MemoryStore` holds quotes in plain
Python for tests. Both return `real_quotes.OptionQuote` rows that passed `real_quotes.validate_quote`.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from datetime import date
from pathlib import Path
from typing import Protocol

from strategies.stoploss_premium.real_quotes import OptionQuote, validate_quote

SYMBOLS = ("SPY", "QQQ", "IWM")
MAX_DTE = 800
Contract = tuple[float, str]  # (strike, "call" | "put")


def dte(day: str, expiration: str) -> int:
    return (date.fromisoformat(expiration) - date.fromisoformat(day)).days


class Store(Protocol):
    def chain(self, symbol: str, day: str, low: int, high: int) -> list[OptionQuote]:
        """Every valid quote of `day` whose expiry is `low` to `high` calendar days away."""
        ...

    def history(self, symbol: str, expiration: str, contracts: Sequence[Contract], start: str,
                end: str) -> dict[str, dict[Contract, OptionQuote]]:
        """day -> contract -> quote of the given contracts, `start` to `end` included."""
        ...

    def expirations(self, symbol: str, day: str, low: int, high: int) -> list[str]:
        """Listed expiries of `day` that are `low` to `high` calendar days away, in order."""
        ...


class MemoryStore:
    """Quotes held in memory (tests)."""

    def __init__(self, quotes: Iterable[tuple[str, OptionQuote]]) -> None:
        self._days: dict[tuple[str, str], list[OptionQuote]] = defaultdict(list)
        for symbol, quote in quotes:
            self._days[(symbol, quote.day)].append(quote)

    def chain(self, symbol: str, day: str, low: int, high: int) -> list[OptionQuote]:
        return [q for q in self._days.get((symbol, day), []) if low <= dte(day, q.expiration) <= high]

    def expirations(self, symbol: str, day: str, low: int, high: int) -> list[str]:
        return sorted({q.expiration for q in self.chain(symbol, day, low, high)})

    def history(self, symbol: str, expiration: str, contracts: Sequence[Contract], start: str,
                end: str) -> dict[str, dict[Contract, OptionQuote]]:
        wanted = set(contracts)
        out: dict[str, dict[Contract, OptionQuote]] = {}
        for (name, day), quotes in self._days.items():
            if name != symbol or not start <= day <= end:
                continue
            found = {(q.strike, q.right): q for q in quotes
                     if q.expiration == expiration and (q.strike, q.right) in wanted}
            if found:
                out[day] = found
        return out


class DuckStore:
    """The archive in one DuckDB file, sorted by day. `rejected` counts the rows that failed validation."""

    COLUMNS = "d::VARCHAR, e::VARCHAR, k, r, bid, ask, mark, iv, delta, vol, oi"

    def __init__(self, database: Path) -> None:
        import duckdb  # lazy: the CI suites run without DuckDB

        self._con = duckdb.connect(str(database), read_only=True)
        self.rejected: Counter[str] = Counter()

    @staticmethod
    def build(archive: Path, database: Path, symbols: Sequence[str] = SYMBOLS) -> None:
        """Copy the yearly parquet files into one table per symbol, sorted by day, expiry, type and strike."""
        import duckdb

        con = duckdb.connect(str(database))
        try:
            con.execute("SET memory_limit = '6GB'")
            for symbol in symbols:
                name = _table(symbol)
                files = str(archive / name / "options_*.parquet")
                con.execute(
                    f"""CREATE OR REPLACE TABLE {name} AS
                    SELECT date::DATE AS d, expiration::DATE AS e, strike::DOUBLE AS k, lower(type)[1:1] AS r,
                           bid::DOUBLE AS bid, ask::DOUBLE AS ask, mark::DOUBLE AS mark,
                           implied_volatility::DOUBLE AS iv, delta::DOUBLE AS delta,
                           COALESCE(volume, 0)::BIGINT AS vol, COALESCE(open_interest, 0)::BIGINT AS oi
                    FROM read_parquet(?)
                    WHERE datediff('day', date::DATE, expiration::DATE) BETWEEN 0 AND {MAX_DTE}
                    ORDER BY d, e, r, k""", [files])
        finally:
            con.close()

    def close(self) -> None:
        self._con.close()

    def query(self, sql: str, parameters: Sequence[object] = ()) -> list[tuple]:
        """Rows of a read-only query (data checks of the runner)."""
        return self._con.execute(sql, list(parameters)).fetchall()

    def _quotes(self, sql: str, parameters: Sequence[object]) -> list[OptionQuote]:
        out = []
        for day, expiration, strike, right, bid, ask, mark, iv, delta, volume, interest in self.query(sql, parameters):
            if bid is None or ask is None:
                self.rejected["missing"] += 1
                continue
            quote, reason = validate_quote(day, expiration, strike, right, bid, ask, mark, iv, delta, volume, interest)
            if quote is None:
                self.rejected[reason or "invalid"] += 1
            else:
                out.append(quote)
        return out

    def chain(self, symbol: str, day: str, low: int, high: int) -> list[OptionQuote]:
        return self._quotes(f"SELECT {self.COLUMNS} FROM {_table(symbol)} WHERE d = ?::DATE AND e BETWEEN "
                            "?::DATE + ?::INTEGER AND ?::DATE + ?::INTEGER ORDER BY e, r, k", [day, day, low, day, high])

    def expirations(self, symbol: str, day: str, low: int, high: int) -> list[str]:
        rows = self.query(f"SELECT DISTINCT e::VARCHAR FROM {_table(symbol)} WHERE d = ?::DATE AND e BETWEEN "
                          "?::DATE + ?::INTEGER AND ?::DATE + ?::INTEGER ORDER BY 1", [day, day, low, day, high])
        return [row[0] for row in rows]

    def history(self, symbol: str, expiration: str, contracts: Sequence[Contract], start: str,
                end: str) -> dict[str, dict[Contract, OptionQuote]]:
        strikes = sorted({strike for strike, _ in contracts})
        marks = ", ".join("?" for _ in strikes)
        wanted = set(contracts)
        out: dict[str, dict[Contract, OptionQuote]] = defaultdict(dict)
        for quote in self._quotes(f"SELECT {self.COLUMNS} FROM {_table(symbol)} WHERE d BETWEEN ?::DATE AND ?::DATE "
                                  f"AND e = ?::DATE AND k IN ({marks}) ORDER BY d, r, k",
                                  [start, end, expiration, *strikes]):
            if (quote.strike, quote.right) in wanted:
                out[quote.day][(quote.strike, quote.right)] = quote
        return dict(out)


def _table(symbol: str) -> str:
    name = symbol.lower()
    if name.upper() not in SYMBOLS:
        raise ValueError(f"Unknown symbol: {symbol}")
    return name
