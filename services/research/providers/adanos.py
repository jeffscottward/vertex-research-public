"""Adanos Market Sentiment API request/shape adapter (research context only).

Primary-source contract: https://api.adanos.com/openapi.json (OpenAPI 3.1.0, v1.56.1,  # json-data-ignore: vendor OpenAPI spec URL in docstring
MIT-licensed OpenAPI document only) and https://adanos.com/terms (updated 2026-11-18).
Rights review: docs/vertex-rebuild/data-sources/adanos.md.

Scope and safety boundaries:
- Research context only for US equity/ETF dossiers and market notes. No order, broker,
  risk, or arming path.
- Covers 35 read-only Free/Hobby US-equity endpoints across Reddit, X/Twitter, News, and
  Polymarket. Crypto endpoints, Reddit subreddit-ticker matrix (`/trending/subreddits/tickers`),
  Professional-only raw `/mentions` endpoints, and `POST /sentiment/v1/analyze` (outbound
  customer input) are intentionally excluded.
- Third-party Source Content fields (`top_mentions`, `top_tweets`, `top_authors`) are
  recursively stripped by default in `records()` to align with Adanos Terms Sections 6.2 & 17.3.
- Missing sentiment values remain `None` (JSON `null`), never coerced to `0`.
"""
from __future__ import annotations

from datetime import date
import re
from typing import Any

from .boundary import BoundaryError, exact_decimal, plain_text
from .client import Endpoint, ProviderClient, required_rows
from .financialdatasets import origin_url
from .ports import PagePlan, ProviderCapture, Unavailable

DEFAULT_ORIGIN = "https://api.adanos.com"
SOURCE = "adanos-openapi:1.56.1:https://api.adanos.com/openapi.json"  # json-data-ignore: vendor OpenAPI provenance reference, not local JSON data
PLATFORMS = ("reddit", "x", "news", "polymarket")
EXPLAIN_PLATFORMS = ("reddit", "x", "news")
ENDPOINT_KINDS = (
    "stock-sentiment",
    "compare",
    "market-sentiment",
    "trending",
    "trending-sectors",
    "trending-countries",
    "search",
    "stats",
    "stock-explain",
)
ASSET_TYPES = ("stock", "etf", "all")
SOURCE_CONTENT_FIELDS = frozenset({"top_mentions", "top_tweets", "top_authors"})

MAXIMUM_COMPARE_TICKERS = 10
MAXIMUM_TRENDING_LIMIT = 100
MAXIMUM_SEARCH_LIMIT = 50
MAXIMUM_SEARCH_QUERY_LENGTH = 50
MAXIMUM_SOURCE_FILTER_LENGTH = 80
MAXIMUM_WINDOW_DAYS = 366

ADANOS_LIMITATION = (
    "One bounded Adanos response only; not an immutable point-in-time archive "
    "(Terms 13.2) and research context only."
)

_ISO_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_TICKER = re.compile(r"[A-Za-z0-9][A-Za-z0-9.-]{0,11}")
_NEWS_SOURCE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _.:-]{0,79}")


def operation_name(platform: str, endpoint: str) -> str:
    return f"{platform}-{endpoint}"


def _build_endpoints() -> tuple[Endpoint, ...]:
    items: list[Endpoint] = []
    for platform in PLATFORMS:
        base = f"/{platform}/stocks/v1"
        items.extend((
            Endpoint(operation_name(platform, "stock-sentiment"), "GET", f"{base}/stock/{{ticker}}", SOURCE, "object"),
            Endpoint(operation_name(platform, "compare"), "GET", f"{base}/compare", SOURCE, "object"),
            Endpoint(operation_name(platform, "market-sentiment"), "GET", f"{base}/market-sentiment", SOURCE, "object"),
            Endpoint(operation_name(platform, "trending"), "GET", f"{base}/trending", SOURCE, "array"),
            Endpoint(operation_name(platform, "trending-sectors"), "GET", f"{base}/trending/sectors", SOURCE, "array"),
            Endpoint(operation_name(platform, "trending-countries"), "GET", f"{base}/trending/countries", SOURCE, "array"),
            Endpoint(operation_name(platform, "search"), "GET", f"{base}/search", SOURCE, "object"),
            Endpoint(operation_name(platform, "stats"), "GET", f"{base}/stats", SOURCE, "object"),
        ))
        if platform in EXPLAIN_PLATFORMS:
            items.append(
                Endpoint(operation_name(platform, "stock-explain"), "GET", f"{base}/stock/{{ticker}}/explain", SOURCE, "object")
            )
    return tuple(items)


ENDPOINTS = _build_endpoints()
SUPPORTED_OPERATIONS = frozenset(endpoint.operation for endpoint in ENDPOINTS)


def adanos_ticker(value: str) -> str:
    """Validate and normalize an equity/ETF ticker symbol for Adanos stock endpoints."""
    if (not isinstance(value, str) or _TICKER.fullmatch(value) is None
            or ".." in value or value.endswith(".") or value.endswith("-")):
        raise BoundaryError("invalid-symbol")
    return value.upper()


def _iso_date(value: str) -> date:
    if not isinstance(value, str) or _ISO_DATE.fullmatch(value) is None:
        raise BoundaryError("invalid-date")
    try:
        return date.fromisoformat(value)
    except ValueError as error:
        raise BoundaryError("invalid-date") from error


def _date_query(start_date: str | None, end_date: str | None) -> list[tuple[str, str]]:
    start = _iso_date(start_date) if start_date is not None else None
    end = _iso_date(end_date) if end_date is not None else None
    if start is not None and end is not None:
        if start > end or (end - start).days >= MAXIMUM_WINDOW_DAYS:
            raise BoundaryError("invalid-date-range")
    params: list[tuple[str, str]] = []
    if start is not None:
        params.append(("from", start.isoformat()))
    if end is not None:
        params.append(("to", end.isoformat()))
    return params


def _positive_int(value: Any, maximum: int, reason: str) -> int:
    if type(value) is not int or not 1 <= value <= maximum:
        raise BoundaryError(reason)
    return value


def _nonbool_int(value: Any) -> bool:
    return type(value) is int


def _decimal_or_none(value: Any) -> bool:
    if value is None:
        return True
    try:
        exact_decimal(value)
        return True
    except BoundaryError:
        return False


def _search_query(value: Any) -> str:
    # Validate raw string (rejecting control chars and excessive length) before trimming ASCII spaces.
    plain_text(value, maximum=MAXIMUM_SEARCH_QUERY_LENGTH)
    trimmed = value.strip(" ")
    if not trimmed or len(trimmed.replace("$", "").strip(" ")) < 2:
        raise BoundaryError("invalid-search-query")
    return trimmed


def _news_source(value: Any) -> str:
    plain_text(value, maximum=MAXIMUM_SOURCE_FILTER_LENGTH)
    trimmed = value.strip(" ")
    if not trimmed or _NEWS_SOURCE.fullmatch(trimmed) is None:
        raise BoundaryError("invalid-news-source")
    return trimmed


def strip_source_content(value: Any) -> Any:
    """Recursively omit third-party Source Content fields (Terms Sections 6.2 & 17.3)."""
    if isinstance(value, dict):
        return {
            key: strip_source_content(child)
            for key, child in value.items()
            if key not in SOURCE_CONTENT_FIELDS
        }
    if isinstance(value, list):
        return [strip_source_content(item) for item in value]
    return value


class AdanosSentiment:
    """Fail-closed Adanos stock-sentiment adapter behind ProviderClient, Transport, and RightsPort."""

    def __init__(self, *, origin: str = DEFAULT_ORIGIN, **ports: Any):
        self.client = ProviderClient(origin=origin_url(origin), endpoints=ENDPOINTS, **ports)
        if self.client.config.provider != "adanos":
            raise BoundaryError("provider-identity-mismatch")

    def request_plan(
        self,
        platform: str,
        endpoint: str,
        *,
        symbol: str | None = None,
        symbols: tuple[str, ...] | list[str] | None = None,
        start_date: str | None = None,
        end_date: str | None = None,
        limit: int | None = None,
        asset_type: str | None = None,
        source: str | None = None,
        query: str | None = None,
    ) -> PagePlan | Unavailable:
        if not isinstance(platform, str) or not isinstance(endpoint, str) or platform not in PLATFORMS:
            return self.client.unavailable(
                "unsupported-capability",
                "Only US-equity Free/Hobby Adanos platforms (reddit, x, news, polymarket) are supported.",
            )
        operation = operation_name(platform, endpoint)
        if operation not in self.client.endpoints:
            return self.client.unavailable(
                "unsupported-capability",
                "No supported Free/Hobby US-equity Adanos endpoint exists for this platform and operation.",
            )
        try:
            query_params: list[tuple[str, str]] = []
            path_params: tuple[tuple[str, str], ...] = ()

            if endpoint == "stock-sentiment":
                if any(v is not None for v in (symbols, limit, asset_type, source, query)) or symbol is None:
                    raise BoundaryError("invalid-stock-sentiment-args")
                path_params = (("ticker", adanos_ticker(symbol)),)
                query_params.extend(_date_query(start_date, end_date))
            elif endpoint == "stock-explain":
                if any(v is not None for v in (symbols, start_date, end_date, limit, asset_type, source, query)) or symbol is None:
                    raise BoundaryError("invalid-stock-explain-args")
                path_params = (("ticker", adanos_ticker(symbol)),)
            elif endpoint == "compare":
                if any(v is not None for v in (symbol, limit, asset_type, source, query)):
                    raise BoundaryError("invalid-compare-args")
                if not isinstance(symbols, (list, tuple)) or not 1 <= len(symbols) <= MAXIMUM_COMPARE_TICKERS:
                    raise BoundaryError("invalid-compare-tickers")
                normalized: list[str] = []
                for item in symbols:
                    ticker_value = adanos_ticker(item)
                    if ticker_value not in normalized:
                        normalized.append(ticker_value)
                query_params.append(("tickers", ",".join(normalized)))
                query_params.extend(_date_query(start_date, end_date))
            elif endpoint == "market-sentiment":
                if any(v is not None for v in (symbol, symbols, limit, asset_type, source, query)):
                    raise BoundaryError("invalid-market-sentiment-args")
                query_params.extend(_date_query(start_date, end_date))
            elif endpoint in ("trending", "trending-sectors", "trending-countries"):
                if any(v is not None for v in (symbol, symbols, query)):
                    raise BoundaryError("invalid-trending-args")
                if asset_type is not None:
                    if endpoint != "trending" or asset_type not in ASSET_TYPES:
                        raise BoundaryError("unsupported-asset-type")
                if source is not None and platform != "news":
                    raise BoundaryError("unsupported-source-filter")
                query_params.extend(_date_query(start_date, end_date))
                if limit is not None:
                    query_params.append(("limit", str(_positive_int(limit, MAXIMUM_TRENDING_LIMIT, "unsupported-limit"))))
                if asset_type is not None:
                    query_params.append(("type", asset_type))
                if source is not None:
                    query_params.append(("source", _news_source(source)))
            elif endpoint == "search":
                if any(v is not None for v in (symbol, symbols, start_date, end_date, asset_type, source)) or query is None:
                    raise BoundaryError("invalid-search-args")
                query_params.append(("q", _search_query(query)))
                if limit is not None:
                    query_params.append(("limit", str(_positive_int(limit, MAXIMUM_SEARCH_LIMIT, "unsupported-limit"))))
            elif endpoint == "stats":
                if any(v is not None for v in (symbol, symbols, start_date, end_date, limit, asset_type, source, query)):
                    raise BoundaryError("invalid-stats-args")
            else:
                raise BoundaryError("unsupported-capability")

            return self.client.plan(
                operation,
                query=tuple(query_params),
                path_params=path_params,
                limitation=ADANOS_LIMITATION,
            )
        except (BoundaryError, ValueError, TypeError):
            return self.client.unavailable("invalid-request", "Adanos request arguments are invalid or unsupported.")

    def records(
        self,
        capture: ProviderCapture,
        *,
        include_source_content: bool = False,
    ) -> list[dict[str, Any]] | dict[str, Any] | Unavailable:
        try:
            if type(include_source_content) is not bool:
                raise BoundaryError("invalid-source-content-flag")
            if capture.provider != "adanos" or "-" not in capture.operation:
                raise BoundaryError("capture-provider-mismatch")
            payload = self.client.decode_capture(capture)
            platform, kind = capture.operation.split("-", 1)

            if kind in ("trending", "trending-sectors", "trending-countries"):
                if (not isinstance(payload, list) or len(payload) > self.client.config.maximum_rows
                        or any(not isinstance(row, dict) for row in payload)):
                    raise BoundaryError("invalid-trending-rows")
                rows = [dict(row) for row in payload]
                return rows if include_source_content else strip_source_content(rows)

            if not isinstance(payload, dict):
                raise BoundaryError("expected-object-payload")

            if kind == "stock-sentiment":
                ticker_val = payload.get("ticker")
                if not isinstance(ticker_val, str) or not ticker_val.strip():
                    raise BoundaryError("invalid-stock-sentiment-record")
                if "found" in payload:
                    if type(payload["found"]) is not bool:
                        raise BoundaryError("invalid-stock-sentiment-record")
                elif platform != "x":
                    # OpenAPI 1.56.1 requires `found` on reddit/news/polymarket; XStockDetailResponse defaults it to True.
                    raise BoundaryError("invalid-stock-sentiment-record")
                result: dict[str, Any] = dict(payload)
                return result if include_source_content else strip_source_content(result)

            if kind == "compare":
                rows = required_rows(payload, "stocks", self.client.config.maximum_rows)
                if not _nonbool_int(payload.get("period_days")):
                    raise BoundaryError("missing-compare-period")
                result = {"period_days": payload["period_days"], "stocks": [dict(row) for row in rows]}
                return result if include_source_content else strip_source_content(result)

            if kind == "search":
                rows = required_rows(payload, "results", self.client.config.maximum_rows)
                query_val = payload.get("query")
                if not isinstance(query_val, str) or not query_val.strip():
                    raise BoundaryError("missing-search-query")
                count_val = payload.get("count")
                period_val = payload.get("period_days")
                if (count_val is not None and not _nonbool_int(count_val)) or (period_val is not None and not _nonbool_int(period_val)):
                    raise BoundaryError("invalid-search-metadata")
                result = {
                    "query": query_val,
                    "count": count_val,
                    "period_days": period_val,
                    "results": [dict(row) for row in rows],
                }
                return result if include_source_content else strip_source_content(result)

            if kind == "market-sentiment":
                if ("buzz_score" not in payload or not _decimal_or_none(payload["buzz_score"])
                        or not _nonbool_int(payload.get("active_tickers"))):
                    raise BoundaryError("invalid-market-sentiment-record")
                result = dict(payload)
                return result if include_source_content else strip_source_content(result)

            if kind == "stock-explain":
                ticker_val = payload.get("ticker")
                explanation_val = payload.get("explanation")
                cached_val = payload.get("cached")
                if (not isinstance(ticker_val, str) or not ticker_val.strip()
                        or not isinstance(explanation_val, str) or not explanation_val.strip()
                        or (cached_val is not None and type(cached_val) is not bool)):
                    raise BoundaryError("invalid-stock-explain-record")
                result = dict(payload)
                return result if include_source_content else strip_source_content(result)

            if kind == "stats":
                if platform != "x":
                    if not _nonbool_int(payload.get("supported_tickers")) or not _nonbool_int(payload.get("unique_tickers")):
                        raise BoundaryError("invalid-stats-record")
                else:
                    # OpenAPI 1.56.1 XStatsResponse has all-optional numeric fields; reject non-int values if present.
                    for field in ("total_mentions", "unique_tickers", "mentions_today", "unique_tickers_today", "supported_tickers"):
                        if field in payload and payload[field] is not None and not _nonbool_int(payload[field]):
                            raise BoundaryError("invalid-stats-record")
                result = dict(payload)
                return result if include_source_content else strip_source_content(result)

            raise BoundaryError("unsupported-response")
        except Exception:
            return self.client.unavailable(
                "invalid-response",
                "Provider response is not a supported Adanos shape; missing data is not zero.",
            )
