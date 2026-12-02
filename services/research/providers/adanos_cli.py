"""Read-only research CLI for the Adanos Market Sentiment API (adanos.com).

Research context only for US equity/ETF dossiers and market notes. No order,
broker, risk, or arming path.

Use (from services/research):

    python -m providers.adanos_cli stock-sentiment --platform reddit --ticker AAPL
    python -m providers.adanos_cli compare --platform news --tickers AAPL,MSFT
    python -m providers.adanos_cli market-sentiment --platform x
    python -m providers.adanos_cli trending --platform reddit --limit 10 --asset-type etf
    python -m providers.adanos_cli stock-sentiment --platform polymarket --ticker NVDA --out ../../private/adanos/nvda.json  # json-data-ignore: docstring CLI example for git-ignored private output

Rules:
- The API key comes only from ADANOS_API_KEY and is sent only in the X-API-Key
  request header. It is never printed, logged, or written.
- ADANOS_API_BASE_URL may replace the default HTTPS origin (https://api.adanos.com).
  It must be a bare HTTPS origin (no path, query, or credentials).
- One run makes at most one HTTP request. No automatic retry; no redirects.
- Third-party Source Content fields (`top_mentions`, `top_tweets`, `top_authors`)
  are stripped by default (Adanos Terms Sections 6.2 & 17.3).
- `--out` must resolve strictly inside <repo root>/private/ (git-ignored) and
  is written with mode 0600 without following symlinks.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, TextIO
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, OpenerDirector, Request, build_opener

from .adanos import (
    ASSET_TYPES,
    DEFAULT_ORIGIN,
    ENDPOINT_KINDS,
    PLATFORMS,
    SUPPORTED_OPERATIONS,
    AdanosSentiment,
)
from .boundary import Boundary, BoundaryError, epoch_ns
from .client import WindowBudget
from .financialdatasets import origin_url
from .ports import HttpRequest, HttpResponse, ProviderConfig, RightRequest, RightsDecision, Unavailable

KEY_ENV_NAMES = ("ADANOS_API_KEY",)
BASE_URL_ENV_NAME = "ADANOS_API_BASE_URL"
RIGHTS_MODE = "research-only"
POLICY_ID = "adanos-research-only-cli"
RIGHTS_REVISION = "adanos-terms-2026-11-18-free-noncommercial-v1"
TERMS_REVIEWED_DATE = "2026-12-02"
VENDOR_TERMS_UPDATED = "2026-11-18"
OUTPUT_SCHEMA = "vertex.research.adanos-cli.v1"
PRIVATE_ROOT = Path(__file__).resolve().parents[3] / "private"

RATE_LIMIT_HEADERS = (
    "X-RateLimit-Limit-Monthly",
    "X-RateLimit-Remaining-Monthly",
    "X-RateLimit-Used-Monthly",
    "X-RateLimit-Reset-Monthly",
    "X-RateLimit-Limit-Burst",
    "X-RateLimit-Remaining-Burst",
    "X-RateLimit-Reset-Burst",
    "X-Account-Type",
    "X-Request-ID",
)
COOLDOWN_STATUSES = frozenset({408, 429, 500, 502, 503, 504})

EXIT_OK, EXIT_USAGE, EXIT_UNAVAILABLE, EXIT_GUARD = 0, 2, 3, 4


class UsageError(Exception):
    pass


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise UsageError(message)


class SystemClock:
    def now(self) -> str:
        return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


class CanonicalJson:
    """Local codec for capture identity only; no public contract record is made by this CLI."""

    def encode(self, value: Any) -> bytes:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")

    def digest(self, value: Any) -> str:
        return hashlib.sha256(self.encode(value)).hexdigest()


class NoContractValidator:
    """This CLI publishes no Vertex contract records, so every record request is refused."""

    def validate(self, contract_name: str, payload: dict[str, Any], schema_version: str = "1.0.0") -> bool:
        return False


class AdanosResearchRights:
    """Grants short-lived non-commercial research reads of the Free/Hobby US-equity surface."""

    def __init__(self, ttl_seconds: int = 900):
        self.ttl = timedelta(seconds=ttl_seconds)

    def decide(self, request: RightRequest) -> RightsDecision:
        checked = datetime.fromisoformat(request.evaluated_at.replace("Z", "+00:00"))
        allowed = (
            request.scope_id == "adanos"
            and request.policy_id == POLICY_ID
            and request.operation in SUPPORTED_OPERATIONS
            and not request.source_ids
        )
        expires = (checked + self.ttl).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
        return RightsDecision(
            request.scope_id,
            request.policy_id,
            request.operation,
            "granted" if allowed else "denied",
            request.evaluated_at,
            expires,
            RIGHTS_REVISION,
            request.source_ids,
            "noncommercial-personal-research-private-storage-only",
            None if allowed else "outside-adanos-research-only-scope",
        )


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def _retry_after(value: str | None) -> int | None:
    if not isinstance(value, str):
        return None
    stripped = value.strip()
    if not (stripped and stripped.isascii() and stripped.isdigit()):
        return None
    return min(int(stripped), 86_400)


def _contains_secret(text: str, secret: str | None) -> bool:
    if not secret:
        return False
    escaped_ascii = json.dumps(secret, ensure_ascii=True)[1:-1]
    escaped_utf8 = json.dumps(secret, ensure_ascii=False)[1:-1]
    return secret in text or escaped_ascii in text or escaped_utf8 in text


def _extract_rate_headers(headers: Any, secret: str | None = None) -> tuple[dict[str, str], bool]:
    if headers is None:
        return {}, False
    found: dict[str, str] = {}
    leaked = False
    for name in RATE_LIMIT_HEADERS:
        raw = headers.get(name)
        if isinstance(raw, str) and raw.strip():
            # Check raw header BEFORE truncation so a sliced key prefix cannot bypass secret-in-output.
            if _contains_secret(raw, secret):
                leaked = True
                continue
            found[name] = raw.strip()[:120]
    return found, leaked


class UrllibTransport:
    """Single-request HTTPS transport. Holds the API key privately and never exposes it."""

    def __init__(self, api_key: str, clock: Any, opener: OpenerDirector | Any | None = None):
        self.__api_key = api_key
        self._clock = clock
        self._opener = opener if opener is not None else build_opener(_NoRedirect())
        self.calls = 0
        self.last_status: int | None = None
        self.last_retry_after: int | None = None
        self.last_rate_headers: dict[str, str] = {}
        self.secret_detected_in_headers = False

    def __repr__(self) -> str:
        return "UrllibTransport(key=<hidden>)"

    def build(self, request: HttpRequest) -> Request:
        url = request.origin + request.path + ("?" + urlencode(request.query) if request.query else "")
        headers = {
            "X-API-Key": self.__api_key,
            "Accept": "application/json",
            "User-Agent": "vertex-research-adanos-cli/1",
        }
        if request.body is not None:
            headers["Content-Type"] = "application/json"
        return Request(url, data=request.body, method=request.method, headers=headers)

    def request(self, request: HttpRequest) -> HttpResponse:
        prepared = self.build(request)
        self.calls += 1
        limit = request.maximum_response_bytes + 1
        try:
            with self._opener.open(prepared, timeout=request.timeout_ms / 1000) as response:
                status, headers, body = response.status, response.headers, response.read(limit)
        except HTTPError as error:
            status, headers = error.code, error.headers
            try:
                body = error.read(limit) if error.fp is not None else b""
            finally:
                error.close()
        self.last_status = status
        self.last_retry_after = _retry_after(headers.get("Retry-After") if headers is not None else None)
        rate_headers, leaked = _extract_rate_headers(headers, self.__api_key)
        self.last_rate_headers = rate_headers
        self.secret_detected_in_headers = leaked
        return HttpResponse(status, body, self._clock.now(), self.last_retry_after)


def api_key(environ: Mapping[str, str]) -> str | None:
    for name in KEY_ENV_NAMES:
        value = (environ.get(name) or "").strip()
        if value:
            return value
    return None


def _parser() -> _Parser:
    parser = _Parser(
        prog="python -m providers.adanos_cli",
        description="Read-only research reads from Adanos Market Sentiment API. No order or broker path.",
    )
    parser.add_argument("endpoint", choices=sorted(ENDPOINT_KINDS))
    parser.add_argument("--platform", choices=PLATFORMS, default="reddit")
    parser.add_argument("--ticker", help="stock-sentiment or stock-explain ticker")
    parser.add_argument("--tickers", help="compare: comma-separated tickers (1-10)")
    parser.add_argument("--query", help="search query (2-50 characters)")
    parser.add_argument("--from", dest="start_date", help="inclusive start date YYYY-MM-DD (UTC)")
    parser.add_argument("--to", dest="end_date", help="inclusive end date YYYY-MM-DD (UTC)")
    parser.add_argument("--limit", type=int, help="row limit (1-100 trending, 1-50 search)")
    parser.add_argument("--asset-type", choices=ASSET_TYPES, help="trending only: stock|etf|all")
    parser.add_argument("--source", help="news trending endpoints only: publisher filter")
    parser.add_argument(
        "--include-source-content",
        action="store_true",
        help="keep third-party snippet arrays (top_mentions/top_tweets/top_authors); stripped by default per Terms 6.2 & 17.3",
    )
    parser.add_argument(
        "--rights-mode",
        choices=(RIGHTS_MODE,),
        default=RIGHTS_MODE,
        help="research-only non-commercial mode (Terms 5.1, 6.2, 6.4)",
    )
    parser.add_argument(
        "--out",
        help="write JSON here; path must resolve strictly inside <repo root>/private/ (git-ignored)",
    )
    return parser


def _out_path(value: str | None, private_root: Path) -> Path | None:
    if value is None:
        return None
    raw = Path(value).expanduser()
    if raw.is_symlink():
        raise UsageError("--out must not be a symlink")
    path = raw.resolve()
    if not path.is_relative_to(private_root) or path == private_root:
        raise UsageError(f"--out must be inside {private_root} (git-ignored vendor data)")
    if path.exists() and not path.is_file():
        raise UsageError("--out must name a file")
    return path


def _write_private_file(out: Path, private_root: Path, text: str) -> None:
    # Verify out.parent stays lexically inside private_root and traverses no symlink before mkdir.
    cursor = out.parent
    reached_root = False
    while True:
        if cursor.is_symlink():
            raise UsageError("--out must not traverse a symlink")
        if cursor == private_root:
            reached_root = True
            break
        if cursor.exists() and not cursor.resolve().is_relative_to(private_root):
            raise UsageError(f"--out must be inside {private_root} (git-ignored vendor data)")
        if cursor == cursor.parent:
            break
        cursor = cursor.parent
    if not reached_root:
        raise UsageError(f"--out must be inside {private_root} (git-ignored vendor data)")
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise UsageError(f"refused to create --out directory: {error.strerror or type(error).__name__}") from error
    # Re-verify resolved parent and forbid following a symlink created during the request.
    if not out.parent.resolve().is_relative_to(private_root):
        raise UsageError(f"--out must be inside {private_root} (git-ignored vendor data)")
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    try:
        descriptor = os.open(out, flags, 0o600)
    except OSError as error:
        raise UsageError(f"refused to write --out: {error.strerror or type(error).__name__}") from error
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        os.fchmod(handle.fileno(), 0o600)
        handle.write(text + "\n")


def _record_count(endpoint: str, records: Any) -> int:
    if isinstance(records, list):
        return len(records)
    if endpoint == "compare" and isinstance(records, dict) and isinstance(records.get("stocks"), list):
        return len(records["stocks"])
    if endpoint == "search" and isinstance(records, dict) and isinstance(records.get("results"), list):
        return len(records["results"])
    return 1 if isinstance(records, dict) and records else 0


def _emit(text: str, secret: str | None, stream: TextIO) -> None:
    if _contains_secret(text, secret):
        raise BoundaryError("secret-in-output")
    stream.write(text + "\n")


def _mask(message: str, secret: str | None) -> str:
    if not secret:
        return message
    masked = message.replace(secret, "<hidden>")
    escaped = json.dumps(secret, ensure_ascii=True)[1:-1]
    if escaped and escaped != secret:
        masked = masked.replace(escaped, "<hidden>")
    return masked


def main(
    argv: list[str] | None = None,
    *,
    environ: Mapping[str, str] | None = None,
    transport_factory: Callable[[str, Any], Any] | None = None,
    clock: Any | None = None,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
    private_root: Path | None = None,
) -> int:
    env = os.environ if environ is None else environ
    stdout = sys.stdout if stdout is None else stdout
    stderr = sys.stderr if stderr is None else stderr
    clock = SystemClock() if clock is None else clock
    resolved_private_root = (PRIVATE_ROOT if private_root is None else private_root).resolve()
    key = api_key(env)

    try:
        args = _parser().parse_args(argv)
        out = _out_path(args.out, resolved_private_root)
        if not key:
            raise UsageError("ADANOS_API_KEY is not set in the environment")
        if len(key) > 512 or any(ord(char) < 33 or ord(char) > 126 for char in key):
            raise UsageError("ADANOS_API_KEY has an invalid format; no request was made")
        raw_origin = (env.get(BASE_URL_ENV_NAME) or "").strip()
        origin = origin_url(raw_origin) if raw_origin else DEFAULT_ORIGIN

        symbols = [part.strip() for part in args.tickers.split(",")] if args.tickers is not None else None

        transport = (transport_factory or (lambda secret, clk: UrllibTransport(secret, clk)))(key, clock)
        adapter = AdanosSentiment(
            origin=origin,
            config=ProviderConfig("adanos", enabled=True, policy_id=POLICY_ID, timeout_ms=20_000),
            boundary=Boundary(NoContractValidator(), CanonicalJson()),
            clock=clock,
            rights=AdanosResearchRights(),
            transport=transport,
            budget=WindowBudget(1, 60_000_000_000),
        )
        plan = adapter.request_plan(
            args.platform,
            args.endpoint,
            symbol=args.ticker,
            symbols=symbols,
            start_date=args.start_date,
            end_date=args.end_date,
            limit=args.limit,
            asset_type=args.asset_type,
            source=args.source,
            query=args.query,
        )
        if isinstance(plan, Unavailable):
            raise UsageError(f"request refused by the adapter: {plan.reason}")

        request = plan.requests[0]
        capture = adapter.client.capture(plan)
        if getattr(transport, "secret_detected_in_headers", False):
            raise BoundaryError("secret-in-output")
        records = (
            capture
            if isinstance(capture, Unavailable)
            else adapter.records(capture, include_source_content=args.include_source_content)
        )
        status = getattr(transport, "last_status", None)
        rate_headers = dict(getattr(transport, "last_rate_headers", {}) or {})
        if any(_contains_secret(str(val), key) for val in rate_headers.values()):
            raise BoundaryError("secret-in-output")

        if isinstance(records, Unavailable):
            result = {
                "schema": OUTPUT_SCHEMA,
                "status": "unavailable",
                "source": "adanos",
                "platform": args.platform,
                "endpoint": args.endpoint,
                "rights_mode": RIGHTS_MODE,
                "reason": records.reason,
                "detail": records.detail,
                "http_status": status,
                "retry_after_seconds": getattr(transport, "last_retry_after", None) if status in COOLDOWN_STATUSES else None,
                "rate_limit_headers": rate_headers,
                "requests_made": getattr(transport, "calls", None),
                "automatic_retry": False,
            }
            _emit(json.dumps(result, sort_keys=True), key, stdout)
            return EXIT_UNAVAILABLE

        fetched_ns = epoch_ns(capture.received_at)
        result = {
            "schema": OUTPUT_SCHEMA,
            "status": "ok",
            "research_only": True,
            "source": "adanos",
            "source_reference": capture.source_reference,
            "platform": args.platform,
            "endpoint": args.endpoint,
            "operation": capture.operation,
            "request": {
                "method": request.method,
                "origin": request.origin,
                "path": request.path,
                "query": dict(request.query),
            },
            "http_status": status,
            "rate_limit_headers": rate_headers,
            "fetched_at": capture.received_at,
            "age_seconds": round(max(0, epoch_ns(clock.now()) - fetched_ns) / 1e9, 3),
            "raw_sha256": capture.content.digest,
            "rights": {
                "mode": RIGHTS_MODE,
                "policy_id": capture.rights.policy_id,
                "revision": capture.rights.revision,
                "retention": capture.rights.retention_policy,
                "terms_reviewed_date": TERMS_REVIEWED_DATE,
                "vendor_terms_updated": VENDOR_TERMS_UPDATED,
                "non_commercial_personal_research_permitted": True,
                "redistribution_allowed": False,
                "source_content_included": bool(args.include_source_content),
                "termination_deletion_notice": (
                    "Aggregated Data may be retained for internal audit/backtesting; "
                    "Source Content must be deleted within 30 days of termination (Terms 17.3)."
                ),
            },
            "limitations": list(capture.limitations) + [
                "Research context only; never authorizes trades, orders, risk changes, or arming.",
                "Missing sentiment values are null, never zero.",
                "Free plan enforces 250 requests/month and 30 days history server-side; any paid upgrade is an owner cost decision.",
            ],
            "record_count": _record_count(args.endpoint, records),
            "payload": records,
        }
        text = json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True)
        if _contains_secret(text, key):
            raise BoundaryError("secret-in-output")
        if out is None:
            stdout.write(text + "\n")
        else:
            _write_private_file(out, resolved_private_root, text)
            summary = {
                k: result[k]
                for k in ("status", "source", "platform", "endpoint", "http_status", "fetched_at", "record_count")
            }
            summary["out"] = str(out)
            _emit(json.dumps(summary, sort_keys=True), key, stdout)
        return EXIT_OK
    except UsageError as error:
        stderr.write("adanos_cli: " + _mask(str(error), key) + "\n")
        return EXIT_USAGE
    except BoundaryError as error:
        stderr.write(
            "adanos_cli: "
            + ("output blocked: it contained the API key" if str(error) == "secret-in-output" else f"refused: {_mask(str(error), key)}")
            + "\n"
        )
        return EXIT_GUARD if str(error) == "secret-in-output" else EXIT_USAGE
    except Exception as error:
        stderr.write(f"adanos_cli: internal error ({type(error).__name__})\n")
        return EXIT_GUARD


if __name__ == "__main__":
    raise SystemExit(main())
