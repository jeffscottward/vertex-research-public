"""Read-only Kalshi REST v2 market-data capture adapter behind ProviderClient ports.

Research only. This module plans and decodes read-only Kalshi public market and
trade captures through the injected ``Transport``, ``RightsPort``, ``RateBudget``,
``Boundary`` and ``Clock`` ports, normalizing Kalshi OpenAPI v2 responses into
the row shape consumed by ``providers.prediction_markets`` (``kalshi_resolution``,
``kalshi_positions``, ``kalshi_calibration``).

Source specification: Kalshi Trade API v2 OpenAPI specification
(https://docs.kalshi.com/openapi.yaml). Only public market-data ``GET``
endpoints are bound:

* ``markets``: ``GET /trade-api/v2/markets``
* ``trades``: ``GET /trade-api/v2/markets/trades``
* ``historical-markets``: ``GET /trade-api/v2/historical/markets``
* ``historical-trades``: ``GET /trade-api/v2/historical/trades``
* ``historical-cutoff``: ``GET /trade-api/v2/historical/cutoff``

No order, portfolio, account, balance, fill, settlement, API-key or write
endpoint exists here. No network client or third-party SDK is imported; live
requests remain disabled by default (``ProviderConfig.enabled = False``) and
require an explicit ``RightsPort`` grant (including any Kalshi Data Terms of Use
consent required by the host policy) on every capture and decode.

Kalshi API v2 notes:

* Market status query filter accepts ``unopened``, ``open``, ``closed`` and
  ``settled``, whereas response ``Market.status`` uses lifecycle values
  (``finalized`` for settled markets read by ``kalshi_resolution``).
* Trade prices in OpenAPI v2 are fixed-point dollar strings
  (``yes_price_dollars``, ``no_price_dollars``) and taker direction is
  ``taker_outcome_side`` (or ``taker_book_side``: ``bid`` -> ``yes``,
  ``ask`` -> ``no``). Legacy integer-cent ``yes_price``/``no_price`` and
  ``taker_side`` are also accepted; conflicting aliases fail closed.
* Whole-cent dollar prices convert to exact ``int`` cents (0..100). Sub-cent
  dollar prices (e.g. ``"0.5650"``) preserve exact decimal text (``"56.5"``)
  without silent rounding, so ``kalshi_positions`` skips and counts them cleanly.
* Single-page ``records(capture)`` refuses non-empty ``cursor`` tokens rather
  than silently truncating; callers that want explicit bounded pagination use
  ``page(capture)`` or ``capture_pages(...)``.
"""
from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from .boundary import BoundaryError, epoch_ns, exact_decimal, plain_text
from .client import Endpoint, ProviderClient, required_rows
from .financialdatasets import origin_url
from .ports import PagePlan, ProviderCapture, Unavailable
from .prediction_markets import CalibrationReport, kalshi_calibration

SOURCE = "kalshi-openapi-v2:https://docs.kalshi.com/openapi.yaml"
DEFAULT_ORIGIN = "https://api.elections.kalshi.com"
EXTERNAL_ORIGIN = "https://external-api.kalshi.com"
DEMO_ORIGIN = "https://demo-api.kalshi.co"

MAXIMUM_LIMIT = 1000
MAXIMUM_TICKERS = 50
MAXIMUM_QUERY_VALUE_CHARS = 500  # Matches ProviderClient.plan()'s per-query-value length bound.
_MAX_EPOCH_SECONDS = 999_999_999_999  # Reject millisecond timestamps (>= 10^12), which Kalshi rejects with 400.

MARKET_STATUS_FILTERS = ("unopened", "open", "closed", "settled")
MARKET_OPERATIONS = ("markets", "historical-markets")
TRADE_OPERATIONS = ("trades", "historical-trades")
PAGED_OPERATIONS = MARKET_OPERATIONS + TRADE_OPERATIONS
ENDPOINTS = tuple(Endpoint(operation, "GET", path, SOURCE) for operation, path in (
    ("markets", "/trade-api/v2/markets"),
    ("trades", "/trade-api/v2/markets/trades"),
    ("historical-markets", "/trade-api/v2/historical/markets"),
    ("historical-trades", "/trade-api/v2/historical/trades"),
    ("historical-cutoff", "/trade-api/v2/historical/cutoff"),
))

_TICKER = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
_BOOK_SIDE_TO_OUTCOME = {"bid": "yes", "ask": "no"}
_MARKET_METADATA_KEYS = (
    "event_ticker",
    "market_type",
    "created_time",
    "updated_time",
    "open_time",
    "close_time",
    "latest_expiration_time",
    "volume_fp",
    "open_interest_fp",
    "last_price_dollars",
    "notional_value_dollars",
)
_TRADE_METADATA_KEYS = (
    "trade_id",
    "created_time",
    "count_fp",
    "count",
    "yes_price_dollars",
    "no_price_dollars",
    "taker_outcome_side",
    "taker_book_side",
    "is_block_trade",
)


@dataclass(frozen=True)
class KalshiPage:
    """One decoded, verified Kalshi page with explicit continuation state."""

    operation: str
    rows: tuple[dict[str, Any], ...]
    next_cursor: str | None
    complete: bool
    raw_digest: str
    received_at: str


@dataclass(frozen=True)
class KalshiBatch:
    """Bounded multi-page Kalshi capture result; ``complete`` is False if stopped at ``max_pages``."""

    operation: str
    rows: tuple[dict[str, Any], ...]
    pages_fetched: int
    next_cursor: str | None
    complete: bool
    captures: tuple[ProviderCapture, ...]


def kalshi_ticker(value: str) -> str:
    """Validate and normalize a Kalshi market, event or series ticker for query parameters."""
    if not isinstance(value, str) or _TICKER.fullmatch(value) is None:
        raise BoundaryError("invalid-kalshi-ticker")
    return value.upper()


def _cursor(value: str) -> str:
    if (not isinstance(value, str) or not 1 <= len(value) <= 500
            or any(ord(char) < 33 or ord(char) > 126 for char in value)):
        raise BoundaryError("invalid-cursor")
    return value


def _limit(value: int) -> str:
    if type(value) is not int or not 1 <= value <= MAXIMUM_LIMIT:
        raise BoundaryError("invalid-limit")
    return str(value)


def _epoch_seconds(value: int) -> str:
    if type(value) is not int or not 0 <= value <= _MAX_EPOCH_SECONDS:
        raise BoundaryError("invalid-epoch-seconds")
    return str(value)


def price_dollars_to_cents(value: Any) -> int | str:
    """Convert an exact Kalshi fixed-point dollar price (0..1) into cents.

    Whole-cent values return ``int`` (0..100). Sub-cent values return exact
    decimal text (e.g. ``"56.5"``) so precision is never lost and downstream
    whole-cent calibration skips and counts them without silent rounding.
    """
    exact = exact_decimal(value, nonnegative=True)
    dollars = Decimal(exact)
    if dollars > Decimal("1"):
        raise BoundaryError("price-out-of-bounds")
    cents = dollars * Decimal("100")
    if cents == cents.to_integral_value():
        return int(cents)
    return exact_decimal(cents, nonnegative=True)


def _price_cents(value: Any) -> int:
    exact = exact_decimal(value, nonnegative=True)
    cents = Decimal(exact)
    if cents > Decimal("100") or cents != cents.to_integral_value():
        raise BoundaryError("invalid-trade-price")
    return int(cents)


def _resolve_price(row: Mapping[str, Any], *, dollars_key: str, cents_key: str) -> int | str:
    raw_dollars = row.get(dollars_key)
    raw_cents = row.get(cents_key)
    from_dollars = None if raw_dollars is None else price_dollars_to_cents(raw_dollars)
    from_cents = None if raw_cents is None else _price_cents(raw_cents)
    if from_dollars is None and from_cents is None:
        raise BoundaryError("missing-trade-price")
    if from_dollars is not None and from_cents is not None:
        if Decimal(str(from_dollars)) != Decimal(from_cents):
            raise BoundaryError("conflicting-price-fields")
    return from_dollars if from_dollars is not None else from_cents


def _resolve_taker_side(row: Mapping[str, Any]) -> str:
    sides: set[str] = set()
    for key in ("taker_outcome_side", "taker_side"):
        raw = row.get(key)
        if raw is None:
            continue
        if raw not in ("yes", "no"):
            raise BoundaryError("invalid-taker-side")
        sides.add(raw)
    raw_book = row.get("taker_book_side")
    if raw_book is not None:
        mapped = _BOOK_SIDE_TO_OUTCOME.get(raw_book) if isinstance(raw_book, str) else None
        if mapped is None:
            raise BoundaryError("invalid-taker-side")
        sides.add(mapped)
    if not sides:
        raise BoundaryError("missing-taker-side")
    if len(sides) > 1:
        raise BoundaryError("conflicting-taker-side")
    return next(iter(sides))


def normalize_market_row(row: Mapping[str, Any]) -> dict[str, Any]:
    """Validate and normalize one Kalshi market row for ``providers.prediction_markets``."""
    if not isinstance(row, Mapping):
        raise BoundaryError("invalid-market-row")
    ticker = plain_text(row.get("ticker"), maximum=128)
    status = plain_text(row.get("status"), maximum=64)
    raw_result = row.get("result")
    if not isinstance(raw_result, str):
        raise BoundaryError("invalid-market-result")
    result = "" if raw_result == "" else plain_text(raw_result, maximum=64)
    normalized: dict[str, Any] = {"ticker": ticker, "status": status, "result": result}
    for key in _MARKET_METADATA_KEYS:
        if key in row and row[key] is not None:
            normalized[key] = row[key]
    return normalized


def normalize_trade_row(row: Mapping[str, Any]) -> dict[str, Any]:
    """Validate and normalize one Kalshi trade row for ``providers.prediction_markets``."""
    if not isinstance(row, Mapping):
        raise BoundaryError("invalid-trade-row")
    ticker = plain_text(row.get("ticker"), maximum=128)
    yes_price = _resolve_price(row, dollars_key="yes_price_dollars", cents_key="yes_price")
    no_price = _resolve_price(row, dollars_key="no_price_dollars", cents_key="no_price")
    taker_side = _resolve_taker_side(row)
    normalized: dict[str, Any] = {
        "ticker": ticker,
        "yes_price": yes_price,
        "no_price": no_price,
        "taker_side": taker_side,
    }
    for key in _TRADE_METADATA_KEYS:
        if key in row and row[key] is not None:
            normalized[key] = row[key]
    return normalized


def _deduplicate_markets(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    by_ticker: dict[str, dict[str, Any]] = {}
    for row in rows:
        by_ticker[row["ticker"]] = row
    return list(by_ticker.values())


def _deduplicate_trades(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    seen_ids: set[str] = set()
    result: list[dict[str, Any]] = []
    for row in rows:
        trade_id = row.get("trade_id")
        if isinstance(trade_id, str) and trade_id:
            if trade_id in seen_ids:
                continue
            seen_ids.add(trade_id)
        result.append(row)
    return result


class Kalshi:
    """Read-only Kalshi REST v2 adapter behind ``ProviderClient`` ports."""

    def __init__(self, *, origin: str = DEFAULT_ORIGIN, **ports: Any):
        self.client = ProviderClient(origin=origin_url(origin), endpoints=ENDPOINTS, **ports)
        if self.client.config.provider != "kalshi":
            raise BoundaryError("provider-identity-mismatch")

    def markets_plan(
        self,
        *,
        historical: bool = False,
        status: str | None = None,
        tickers: Sequence[str] | None = None,
        event_ticker: str | None = None,
        series_ticker: str | None = None,
        min_close_ts: int | None = None,
        max_close_ts: int | None = None,
        min_settled_ts: int | None = None,
        max_settled_ts: int | None = None,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> PagePlan | Unavailable:
        try:
            if not isinstance(historical, bool):
                raise BoundaryError("invalid-historical-flag")
            query: list[tuple[str, str]] = []

            if tickers is not None:
                if isinstance(tickers, (str, bytes)) or not isinstance(tickers, Sequence) or not 1 <= len(tickers) <= MAXIMUM_TICKERS:
                    raise BoundaryError("invalid-tickers-filter")
                joined_tickers = ",".join(kalshi_ticker(t) for t in tickers)
                if len(joined_tickers) > MAXIMUM_QUERY_VALUE_CHARS:
                    raise BoundaryError("invalid-tickers-filter")
                query.append(("tickers", joined_tickers))
            if event_ticker is not None:
                query.append(("event_ticker", kalshi_ticker(event_ticker)))
            if series_ticker is not None:
                query.append(("series_ticker", kalshi_ticker(series_ticker)))

            has_close = min_close_ts is not None or max_close_ts is not None
            has_settled = min_settled_ts is not None or max_settled_ts is not None

            if historical:
                if status is not None or has_close or has_settled:
                    raise BoundaryError("unsupported-historical-filter")
                if sum(x is not None for x in (tickers, event_ticker, series_ticker)) > 1:
                    raise BoundaryError("mutually-exclusive-historical-filters")
            else:
                if status is not None:
                    if status not in MARKET_STATUS_FILTERS:
                        raise BoundaryError("invalid-market-status")
                    query.append(("status", status))
                if has_close and has_settled:
                    raise BoundaryError("mutually-exclusive-timestamp-filters")
                if has_close:
                    if status not in (None, "closed"):
                        raise BoundaryError("incompatible-status-for-close-ts")
                    if min_close_ts is not None and max_close_ts is not None and min_close_ts > max_close_ts:
                        raise BoundaryError("invalid-time-range")
                    if min_close_ts is not None:
                        query.append(("min_close_ts", _epoch_seconds(min_close_ts)))
                    if max_close_ts is not None:
                        query.append(("max_close_ts", _epoch_seconds(max_close_ts)))
                if has_settled:
                    if status not in (None, "settled"):
                        raise BoundaryError("incompatible-status-for-settled-ts")
                    if min_settled_ts is not None and max_settled_ts is not None and min_settled_ts > max_settled_ts:
                        raise BoundaryError("invalid-time-range")
                    if min_settled_ts is not None:
                        query.append(("min_settled_ts", _epoch_seconds(min_settled_ts)))
                    if max_settled_ts is not None:
                        query.append(("max_settled_ts", _epoch_seconds(max_settled_ts)))

            if limit is not None:
                query.append(("limit", _limit(limit)))
            if cursor is not None:
                query.append(("cursor", _cursor(cursor)))

            operation = "historical-markets" if historical else "markets"
            return self.client.plan(operation, query=tuple(query))
        except (BoundaryError, TypeError, ValueError):
            return self.client.unavailable("invalid-request", "Kalshi market query arguments are invalid or unsupported.")

    def trades_plan(
        self,
        *,
        historical: bool = False,
        ticker: str | None = None,
        min_ts: int | None = None,
        max_ts: int | None = None,
        limit: int | None = None,
        cursor: str | None = None,
        is_block_trade: bool | None = None,
    ) -> PagePlan | Unavailable:
        try:
            if not isinstance(historical, bool):
                raise BoundaryError("invalid-historical-flag")
            query: list[tuple[str, str]] = []
            if ticker is not None:
                query.append(("ticker", kalshi_ticker(ticker)))
            if min_ts is not None and max_ts is not None and min_ts > max_ts:
                raise BoundaryError("invalid-time-range")
            if min_ts is not None:
                query.append(("min_ts", _epoch_seconds(min_ts)))
            if max_ts is not None:
                query.append(("max_ts", _epoch_seconds(max_ts)))
            if limit is not None:
                query.append(("limit", _limit(limit)))
            if cursor is not None:
                query.append(("cursor", _cursor(cursor)))
            if is_block_trade is not None:
                if type(is_block_trade) is not bool:
                    raise BoundaryError("invalid-block-trade-flag")
                query.append(("is_block_trade", "true" if is_block_trade else "false"))
            operation = "historical-trades" if historical else "trades"
            return self.client.plan(operation, query=tuple(query))
        except (BoundaryError, TypeError, ValueError):
            return self.client.unavailable("invalid-request", "Kalshi trade query arguments are invalid or unsupported.")

    def cutoff_plan(self) -> PagePlan | Unavailable:
        return self.client.plan("historical-cutoff")

    def page(self, capture: ProviderCapture) -> KalshiPage | Unavailable:
        """Verify integrity and rights on one capture and return normalized rows with its cursor."""
        try:
            if capture.provider != "kalshi":
                raise BoundaryError("capture-provider-mismatch")
            if capture.operation in MARKET_OPERATIONS:
                list_key, normalizer = "markets", normalize_market_row
            elif capture.operation in TRADE_OPERATIONS:
                list_key, normalizer = "trades", normalize_trade_row
            else:
                raise BoundaryError("unsupported-page-operation")
            payload = self.client.decode_capture(capture)
            raw_cursor = payload.get("cursor", "")
            if raw_cursor is None:
                cursor_text = ""
            elif isinstance(raw_cursor, str):
                cursor_text = "" if raw_cursor == "" else _cursor(raw_cursor)
            else:
                raise BoundaryError("invalid-cursor")
            raw_rows = required_rows(payload, list_key, self.client.config.maximum_rows)
            normalized = tuple(normalizer(row) for row in raw_rows)
            return KalshiPage(
                operation=capture.operation,
                rows=normalized,
                next_cursor=cursor_text or None,
                complete=(cursor_text == ""),
                raw_digest=capture.content.digest,
                received_at=capture.received_at,
            )
        except Exception:
            return self.client.unavailable(
                "invalid-response",
                "Kalshi response failed integrity, rights or schema validation; missing data is not fabricated.",
            )

    def records(self, capture: ProviderCapture) -> list[dict[str, Any]] | dict[str, Any] | Unavailable:
        """Decode one complete capture; refuses non-empty cursors instead of silently truncating."""
        try:
            if capture.provider != "kalshi":
                raise BoundaryError("capture-provider-mismatch")
            if capture.operation == "historical-cutoff":
                payload = self.client.decode_capture(capture)
                for key in ("market_settled_ts", "trades_created_ts"):
                    epoch_ns(payload.get(key))
                return payload
        except Exception:
            return self.client.unavailable(
                "invalid-response",
                "Kalshi response failed integrity, rights or schema validation; missing data is not fabricated.",
            )
        decoded = self.page(capture)
        if isinstance(decoded, Unavailable):
            return decoded
        if not decoded.complete:
            return self.client.unavailable(
                "unsupported-pagination",
                "Response has a non-empty continuation cursor; use page() or capture_pages() instead of silent truncation.",
            )
        return list(decoded.rows)

    def capture_pages(
        self,
        plan_for_cursor: Callable[[str | None], PagePlan | Unavailable],
        *,
        max_pages: int | None = None,
        deduplicate: bool = True,
    ) -> KalshiBatch | Unavailable:
        """Explicit bounded multi-page capture through ``ProviderClient.capture``.

        Every page re-checks ``enabled``, ``RightsPort`` (before and after
        transport), ``RateBudget`` and response limits. Stops immediately on any
        ``Unavailable`` (including HTTP 429) without retrying or returning
        unverified partial data, and rejects cyclic cursors.
        """
        limit = self.client.config.maximum_pages if max_pages is None else max_pages
        if type(limit) is not int or not 1 <= limit <= self.client.config.maximum_pages:
            return self.client.unavailable("invalid-page-budget", "Requested page budget exceeds provider bounds.")
        if type(deduplicate) is not bool:
            return self.client.unavailable("invalid-request", "deduplicate must be a boolean.")

        cursor: str | None = None
        seen_cursors: set[str] = set()
        captures: list[ProviderCapture] = []
        collected: list[dict[str, Any]] = []
        operation: str | None = None
        complete = False

        for page_index in range(limit):
            try:
                plan = plan_for_cursor(cursor)
            except Exception:
                return self.client.unavailable("invalid-request", "Pagination planner raised an error.")
            if isinstance(plan, Unavailable):
                return plan
            if not isinstance(plan, PagePlan) or len(plan.requests) != 1:
                return self.client.unavailable("invalid-request", "Pagination planner must return a single-request PagePlan.")
            planned_request = plan.requests[0]
            if planned_request.operation not in PAGED_OPERATIONS:
                return self.client.unavailable("operation-mismatch", "Pagination requires a paged market or trade operation.")
            if operation is not None and planned_request.operation != operation:
                return self.client.unavailable("operation-mismatch", "Pagination callback changed operation mid-batch.")
            if page_index == 0:
                for key, value in planned_request.query:
                    if key == "cursor" and value:
                        seen_cursors.add(value)
            elif cursor is not None and ("cursor", cursor) not in planned_request.query:
                return self.client.unavailable(
                    "cursor-not-forwarded",
                    "Pagination planner did not forward the continuation cursor.",
                )

            captured = self.client.capture(plan)
            if isinstance(captured, Unavailable):
                return captured
            decoded = self.page(captured)
            if isinstance(decoded, Unavailable):
                return decoded
            if operation is None:
                operation = decoded.operation
            elif decoded.operation != operation:
                return self.client.unavailable("operation-mismatch", "Pagination callback changed operation mid-batch.")

            captures.append(captured)
            collected.extend(decoded.rows)
            if len(collected) > self.client.config.maximum_rows:
                return self.client.unavailable("row-budget", "Cumulative rows exceeded configured maximum_rows.")
            if decoded.complete:
                complete = True
                cursor = None
                break
            assert decoded.next_cursor is not None
            if decoded.next_cursor in seen_cursors:
                return self.client.unavailable("pagination-cursor-loop", "Provider repeated a previous continuation cursor.")
            seen_cursors.add(decoded.next_cursor)
            cursor = decoded.next_cursor

        assert operation is not None
        if deduplicate:
            if operation in MARKET_OPERATIONS:
                collected = _deduplicate_markets(collected)
            else:
                collected = _deduplicate_trades(collected)
        return KalshiBatch(
            operation=operation,
            rows=tuple(collected),
            pages_fetched=len(captures),
            next_cursor=cursor,
            complete=complete,
            captures=tuple(captures),
        )

    def _collect_capture_stream(
        self,
        captures: Iterable[ProviderCapture],
        *,
        allowed_operations: tuple[str, ...],
        label: str,
        allow_incomplete: bool,
    ) -> list[dict[str, Any]] | Unavailable:
        if isinstance(captures, (str, bytes)) or not isinstance(captures, Iterable):
            return self.client.unavailable("invalid-request", f"{label} captures must be an iterable of ProviderCapture.")
        rows: list[dict[str, Any]] = []
        count = 0
        stream_complete: dict[str, bool] = {}
        for capture in captures:
            if isinstance(capture, Unavailable):
                return capture
            if not isinstance(capture, ProviderCapture):
                return self.client.unavailable("invalid-response", f"Expected a Kalshi {label} ProviderCapture.")
            count += 1
            if count > self.client.config.maximum_pages:
                return self.client.unavailable("page-budget", f"{label} capture count exceeded configured maximum_pages.")
            if capture.operation not in allowed_operations:
                return self.client.unavailable("invalid-response", f"Expected a Kalshi {label} capture.")
            decoded = self.page(capture)
            if isinstance(decoded, Unavailable):
                return decoded
            stream_complete[decoded.operation] = decoded.complete
            rows.extend(decoded.rows)
            if len(rows) > self.client.config.maximum_rows:
                return self.client.unavailable("row-budget", f"{label} rows exceeded configured maximum_rows.")
        if not allow_incomplete and any(not is_complete for is_complete in stream_complete.values()):
            return self.client.unavailable(
                "unsupported-pagination",
                "Capture stream has a non-empty continuation cursor; pass allow_incomplete=True to calibrate a bounded subset explicitly.",
            )
        return rows

    def calibration_from_captures(
        self,
        market_captures: Iterable[ProviderCapture],
        trade_captures: Iterable[ProviderCapture],
        *,
        deduplicate: bool = True,
        allow_incomplete: bool = False,
    ) -> CalibrationReport | Unavailable:
        """Verify captures and compute a ``providers.prediction_markets`` calibration report."""
        if type(deduplicate) is not bool or type(allow_incomplete) is not bool:
            return self.client.unavailable("invalid-request", "deduplicate and allow_incomplete must be booleans.")
        markets = self._collect_capture_stream(
            market_captures,
            allowed_operations=MARKET_OPERATIONS,
            label="market",
            allow_incomplete=allow_incomplete,
        )
        if isinstance(markets, Unavailable):
            return markets
        trades = self._collect_capture_stream(
            trade_captures,
            allowed_operations=TRADE_OPERATIONS,
            label="trade",
            allow_incomplete=allow_incomplete,
        )
        if isinstance(trades, Unavailable):
            return trades
        if deduplicate:
            markets = _deduplicate_markets(markets)
            trades = _deduplicate_trades(trades)
        return kalshi_calibration(markets, trades)
