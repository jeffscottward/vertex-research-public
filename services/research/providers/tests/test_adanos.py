"""Adanos Market Sentiment adapter and CLI tests: fake transport only. No network, key, or broker."""
from __future__ import annotations

from dataclasses import replace
import io
import json
import os
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from urllib.error import HTTPError

from providers import AdanosSentiment
from providers.adanos import (
    DEFAULT_ORIGIN,
    ENDPOINTS,
    PLATFORMS,
    SOURCE_CONTENT_FIELDS,
    adanos_ticker,
    strip_source_content,
)
from providers.adanos_cli import (
    EXIT_GUARD,
    EXIT_OK,
    EXIT_UNAVAILABLE,
    EXIT_USAGE,
    PRIVATE_ROOT,
    UrllibTransport,
    _NoRedirect,
    _retry_after,
    main,
)
from providers.boundary import Boundary, BoundaryError
from providers.client import Endpoint, ProviderClient, WindowBudget
from providers.ports import HttpRequest, HttpResponse, PagePlan, ProviderCapture, ProviderConfig, Unavailable
from providers.tests._fixtures import CodecSpy, FixedClock, NOW, RightsSpy, TransportSpy, ValidatorSpy

KEY = "adanos-test-key-0123456789abcdef-NEVER-PRINT"


class FakeCliTransport:
    """Returns one scripted response per call and records every request."""

    def __init__(self, status: int = 200, body: bytes = b"{}", retry_after: int | None = None,
                 rate_headers: dict[str, str] | None = None, secret_detected_in_headers: bool = False):
        self.status, self.body, self.retry_after = status, body, retry_after
        self.rate_headers = dict(rate_headers or {})
        self.secret_detected_in_headers = secret_detected_in_headers
        self.requests: list[HttpRequest] = []
        self.keys: list[str] = []
        self.calls = 0
        self.last_status: int | None = None
        self.last_retry_after: int | None = None
        self.last_rate_headers: dict[str, str] = {}

    def factory(self, key: str, clock: object) -> FakeCliTransport:
        self.keys.append(key)
        return self

    def request(self, request: HttpRequest) -> HttpResponse:
        self.requests.append(request)
        self.calls += 1
        self.last_status = self.status
        self.last_retry_after = self.retry_after
        self.last_rate_headers = dict(self.rate_headers)
        return HttpResponse(self.status, self.body, NOW, self.retry_after)


class FakeUrlResponse:
    def __init__(self, status: int, body: bytes, headers: dict[str, str] | None = None):
        self.status = status
        self._body = body
        self.headers = Message()
        for k, v in (headers or {}).items():
            self.headers[k] = v

    def read(self, limit: int = -1) -> bytes:
        return self._body[:limit] if limit >= 0 else self._body

    def __enter__(self) -> FakeUrlResponse:
        return self

    def __exit__(self, *args: object) -> None:
        return None


class ScriptedOpener:
    def __init__(self, *, status: int = 200, body: bytes = b"{}", headers: dict[str, str] | None = None,
                 raise_http_error: bool = False):
        self.status = status
        self.body = body
        self.headers = headers or {}
        self.raise_http_error = raise_http_error
        self.requests: list[tuple[object, float]] = []

    def open(self, request: object, timeout: float) -> FakeUrlResponse:
        self.requests.append((request, timeout))
        if self.raise_http_error:
            msg = Message()
            for k, v in self.headers.items():
                msg[k] = v
            raise HTTPError("https://api.adanos.com/test", self.status, "err", msg, io.BytesIO(self.body))
        return FakeUrlResponse(self.status, self.body, self.headers)


class AdanosAdapterCases(unittest.TestCase):
    def setUp(self) -> None:
        self.codec = CodecSpy()
        self.validator = ValidatorSpy(True)
        self.boundary = Boundary(self.validator, self.codec)
        self.rights = RightsSpy()
        self.transport = TransportSpy(HttpResponse(200, b"{}", NOW))
        self.budget = WindowBudget(5, 60_000_000_000)

    def adapter(self, *, enabled: bool = False, origin: str = DEFAULT_ORIGIN, boundary: Boundary | None = None,
                maximum_rows: int = 10_000) -> AdanosSentiment:
        return AdanosSentiment(
            origin=origin,
            config=ProviderConfig("adanos", enabled=enabled, policy_id="test-adanos-policy", maximum_rows=maximum_rows),
            boundary=boundary or self.boundary,
            clock=FixedClock(),
            rights=self.rights,
            transport=self.transport,
            budget=self.budget,
        )

    def test_identity_origin_and_surface_constraints(self) -> None:
        self.assertEqual(len(ENDPOINTS), 35)
        self.assertEqual(PLATFORMS, ("reddit", "x", "news", "polymarket"))
        with self.assertRaises(BoundaryError):
            AdanosSentiment(
                config=ProviderConfig("other", enabled=False, policy_id="test"),
                boundary=self.boundary,
                clock=FixedClock(),
                rights=self.rights,
                transport=self.transport,
                budget=self.budget,
            )
        for bad_origin in ("http://api.adanos.com", "https://api.adanos.com/reddit", "https://user:pass@api.adanos.com"):
            with self.subTest(bad_origin=bad_origin), self.assertRaises(BoundaryError):
                self.adapter(origin=bad_origin)

    def test_disabled_by_default_and_denied_rights_never_call_transport(self) -> None:
        client = self.adapter(enabled=False)
        plan = client.request_plan("reddit", "stock-sentiment", symbol="AAAA")
        self.assertIsInstance(plan, PagePlan)
        result = client.client.capture(plan)
        self.assertIsInstance(result, Unavailable)
        self.assertEqual(result.reason, "disabled")
        self.assertEqual(self.transport.calls, [])

        self.rights.denied.add("adanos")
        enabled = self.adapter(enabled=True)
        denied = enabled.client.capture(plan)
        self.assertIsInstance(denied, Unavailable)
        self.assertEqual(denied.reason, "rights-denied-expired-or-revoked")
        self.assertEqual(self.transport.calls, [])

    def test_excluded_pro_crypto_and_order_capabilities_fail_closed(self) -> None:
        adapter = self.adapter(enabled=True)
        for platform, endpoint in (
            ("crypto", "stock-sentiment"),
            ("reddit-crypto", "trending"),
            ("reddit", "mentions"),
            ("reddit", "trending-subreddits-tickers"),
            ("x", "raw-mentions"),
            ("news", "analyze"),
            ("polymarket", "stock-explain"),
            ("reddit", "orders"),
        ):
            with self.subTest(platform=platform, endpoint=endpoint):
                plan = adapter.request_plan(platform, endpoint)
                self.assertIsInstance(plan, Unavailable)
                self.assertEqual(plan.reason, "unsupported-capability")

    def test_stock_sentiment_path_binding_recursive_minimization_and_null_not_zero(self) -> None:
        body = json.dumps({
            "ticker": "AAAA",
            "company_name": "Acme Corp",
            "found": True,
            "buzz_score": 68.25,
            "mentions": 120,
            "sentiment_score": None,
            "bullish_pct": None,
            "bearish_pct": None,
            "trend": "stable",
            "period_days": 7,
            "daily_trend": [{"date": "2026-09-22", "mentions": 20, "buzz_score": 68.25, "top_mentions": [{"text": "nested"}]}],
            "top_mentions": [{"text_snippet": "synthetic third-party text", "upvotes": 5}],
            "top_tweets": [{"text_snippet": "synthetic tweet"}],
            "top_authors": [{"username": "synthetic_handle"}],
        }).encode("utf-8")
        self.transport.response = HttpResponse(200, body, NOW)
        adapter = self.adapter(enabled=True)
        plan = adapter.request_plan("reddit", "stock-sentiment", symbol="aaaa", start_date="2026-09-15", end_date="2026-09-22")
        self.assertIsInstance(plan, PagePlan)
        req = plan.requests[0]
        self.assertEqual((req.method, req.origin, req.path, req.query),
                         ("GET", DEFAULT_ORIGIN, "/reddit/stocks/v1/stock/AAAA", (("from", "2026-09-15"), ("to", "2026-09-22"))))
        capture = adapter.client.capture(plan)
        self.assertNotIsInstance(capture, Unavailable)
        self.assertTrue(any("Terms 13.2" in item for item in capture.limitations))

        minimized = adapter.records(capture)
        self.assertIsInstance(minimized, dict)
        self.assertEqual(minimized["ticker"], "AAAA")
        self.assertTrue(minimized["found"])
        self.assertEqual(minimized["buzz_score"], "68.25")
        self.assertIsNone(minimized["sentiment_score"])
        for field in SOURCE_CONTENT_FIELDS:
            self.assertNotIn(field, minimized)
        self.assertNotIn("top_mentions", minimized["daily_trend"][0])

        full = adapter.records(capture, include_source_content=True)
        self.assertIn("top_mentions", full)
        self.assertEqual(strip_source_content(full), minimized)

    def test_x_optional_defaults_and_stock_not_found(self) -> None:
        adapter = self.adapter(enabled=True)
        # XStockDetailResponse allows omitted `found` (defaults to True in OpenAPI 1.56.1).
        self.transport.response = HttpResponse(200, b'{"ticker":"AAAA","buzz_score":40.5}', NOW)
        capture = adapter.client.capture(adapter.request_plan("x", "stock-sentiment", symbol="AAAA"))
        rec = adapter.records(capture)
        self.assertEqual(rec["ticker"], "AAAA")

        # XStatsResponse has all-optional numeric fields.
        self.transport.response = HttpResponse(200, b'{"total_mentions":100}', NOW)
        stats_capture = adapter.client.capture(adapter.request_plan("x", "stats"))
        self.assertEqual(adapter.records(stats_capture)["total_mentions"], 100)

        # Polymarket/reddit/news require `found` boolean; missing `found` fails closed.
        self.transport.response = HttpResponse(200, b'{"ticker":"AAAA"}', NOW)
        pm_capture = adapter.client.capture(adapter.request_plan("polymarket", "stock-sentiment", symbol="AAAA"))
        self.assertEqual(adapter.records(pm_capture).reason, "invalid-response")

        # Explicit found=false preserves null sentiment without turning it into zero.
        self.transport.response = HttpResponse(200, b'{"ticker":"ZZZZ","found":false,"sentiment_score":null,"buzz_score":null}', NOW)
        nf_capture = adapter.client.capture(adapter.request_plan("polymarket", "stock-sentiment", symbol="ZZZZ"))
        nf = adapter.records(nf_capture)
        self.assertIs(nf["found"], False)
        self.assertIsNone(nf["sentiment_score"])

    def test_trending_array_response_and_news_source_filter(self) -> None:
        rows = [
            {"ticker": "AAAA", "company_name": "Acme Corp", "buzz_score": 81.5, "trend": "rising", "sentiment_score": 0.25},
            {"ticker": "BBBB", "company_name": "Beta Inc", "buzz_score": 64.0, "trend": "stable", "sentiment_score": None},
        ]
        self.transport.response = HttpResponse(200, json.dumps(rows).encode("utf-8"), NOW)
        adapter = self.adapter(enabled=True)
        plan = adapter.request_plan("news", "trending", start_date="2026-09-20", end_date="2026-09-22",
                                    limit=10, asset_type="etf", source="reuters")
        self.assertIsInstance(plan, PagePlan)
        req = plan.requests[0]
        self.assertEqual(req.path, "/news/stocks/v1/trending")
        self.assertEqual(req.query, (("from", "2026-09-20"), ("to", "2026-09-22"), ("limit", "10"),
                                     ("type", "etf"), ("source", "reuters")))
        capture = adapter.client.capture(plan)
        self.assertNotIsInstance(capture, Unavailable)
        decoded = adapter.records(capture)
        self.assertEqual(len(decoded), 2)
        self.assertEqual(decoded[0]["buzz_score"], "81.5")
        self.assertIsNone(decoded[1]["sentiment_score"])

        # Array maximum_rows overflow fails closed at capture.
        small = self.adapter(enabled=True, maximum_rows=1)
        overflow = small.client.capture(small.request_plan("news", "trending"))
        self.assertEqual(overflow.reason, "unexpected-provider-shape")

        # News-only source filter refused on non-news platforms.
        bad = adapter.request_plan("reddit", "trending", source="reuters")
        self.assertIsInstance(bad, Unavailable)
        self.assertEqual(bad.reason, "invalid-request")

    def test_compare_search_market_sentiment_explain_and_stats(self) -> None:
        adapter = self.adapter(enabled=True)
        cases = [
            (("x", "compare", {"symbols": ["aaaa", "bbbb", "AAAA"], "start_date": "2026-09-15"}),
             "/x/stocks/v1/compare", (("tickers", "AAAA,BBBB"), ("from", "2026-09-15")),
             b'{"period_days":7,"stocks":[{"ticker":"AAAA","buzz_score":55.5}]}',
             lambda rec: rec["period_days"] == 7 and len(rec["stocks"]) == 1),
            (("reddit", "search", {"query": "acme", "limit": 5}),
             "/reddit/stocks/v1/search", (("q", "acme"), ("limit", "5")),
             b'{"query":"acme","count":1,"period_days":7,"results":[{"ticker":"AAAA"}]}',
             lambda rec: rec["query"] == "acme" and len(rec["results"]) == 1),
            (("polymarket", "market-sentiment", {"end_date": "2026-09-22"}),
             "/polymarket/stocks/v1/market-sentiment", (("to", "2026-09-22"),),
             b'{"buzz_score":52.1,"active_tickers":410,"sentiment_score":0.11}',
             lambda rec: rec["buzz_score"] == "52.1" and rec["active_tickers"] == 410),
            (("news", "stock-explain", {"symbol": "BRK.B"}),
             "/news/stocks/v1/stock/BRK.B/explain", (),
             b'{"ticker":"BRK.B","explanation":"Synthetic summary","cached":true,"generated_at":"2026-09-22T15:00:00Z"}',
             lambda rec: rec["ticker"] == "BRK.B" and rec["cached"] is True),
            (("reddit", "stats", {}),
             "/reddit/stocks/v1/stats", (),
             b'{"supported_tickers":35000,"unique_tickers":4200}',
             lambda rec: rec["supported_tickers"] == 35000),
        ]
        for (platform, endpoint, kwargs), path, query, body, check in cases:
            with self.subTest(platform=platform, endpoint=endpoint):
                self.transport.response = HttpResponse(200, body, NOW)
                plan = adapter.request_plan(platform, endpoint, **kwargs)
                self.assertIsInstance(plan, PagePlan)
                self.assertEqual((plan.requests[0].path, plan.requests[0].query), (path, query))
                capture = adapter.client.capture(plan)
                self.assertNotIsInstance(capture, Unavailable)
                rec = adapter.records(capture)
                self.assertTrue(check(rec), rec)

    def test_records_validation_and_decode_capture_tamper_guards(self) -> None:
        adapter = self.adapter(enabled=True)
        # Non-bool include_source_content fails closed.
        self.transport.response = HttpResponse(200, b'{"ticker":"AAAA","found":true}', NOW)
        capture = adapter.client.capture(adapter.request_plan("reddit", "stock-sentiment", symbol="AAAA"))
        self.assertEqual(adapter.records(capture, include_source_content=1).reason, "invalid-response")  # type: ignore[arg-type]

        # Wrong provider / tampered normalized_json fail closed.
        self.assertEqual(adapter.records(replace(capture, provider="other")).reason, "invalid-response")
        self.assertEqual(adapter.records(replace(capture, normalized_json=b"{}")).reason, "invalid-response")

        # Malformed shapes per endpoint fail closed (booleans, empty strings, bad types).
        bad_payloads = [
            ("reddit", "compare", {"symbols": ["AAAA"]}, b'{"period_days":true,"stocks":[]}'),
            ("reddit", "market-sentiment", {}, b'{"buzz_score":true,"active_tickers":10}'),
            ("reddit", "market-sentiment", {}, b'{"buzz_score":50,"active_tickers":false}'),
            ("reddit", "stock-explain", {"symbol": "AAAA"}, b'{"ticker":"AAAA","explanation":""}'),
            ("reddit", "search", {"query": "acme"}, b'{"query":"","results":[]}'),
            ("reddit", "stats", {}, b'{"supported_tickers":true,"unique_tickers":1}'),
            ("x", "stats", {}, b'{"total_mentions":"not-an-int"}'),
        ]
        for platform, endpoint, kwargs, body in bad_payloads:
            with self.subTest(platform=platform, endpoint=endpoint):
                self.budget = WindowBudget(10, 60_000_000_000)
                fresh = self.adapter(enabled=True)
                self.transport.response = HttpResponse(200, body, NOW)
                cap = fresh.client.capture(fresh.request_plan(platform, endpoint, **kwargs))
                self.assertNotIsInstance(cap, Unavailable)
                self.assertEqual(fresh.records(cap).reason, "invalid-response")

    def test_forged_path_traversal_and_pro_mentions_rejected_at_capture(self) -> None:
        adapter = self.adapter(enabled=True)
        for forged_path in (
            "/reddit/stocks/v1/stock/AAAA/mentions",
            "/reddit/stocks/v1/stock/..",
            "/reddit/stocks/v1/stock/AAAA/../BBBB",
            "/reddit/stocks/v1/stock/AAAA?admin=1",
            "/reddit/stocks/v1/stock/",
        ):
            with self.subTest(forged_path=forged_path):
                forged = PagePlan(
                    (HttpRequest("adanos", "reddit-stock-sentiment", "GET", DEFAULT_ORIGIN, forged_path),),
                    False,
                    "forged",
                )
                result = adapter.client.capture(forged)
                self.assertIsInstance(result, Unavailable)
                self.assertEqual(result.reason, "request-binding-mismatch")
                self.assertEqual(self.transport.calls, [])

    def test_429_5xx_3xx_403_and_shape_mismatches(self) -> None:
        adapter = self.adapter(enabled=True)
        plan = adapter.request_plan("reddit", "stats")

        # 429 records cooldown and does not auto-retry.
        self.transport.response = HttpResponse(429, b'{"detail":"rate limited"}', NOW, 90)
        self.assertEqual(adapter.client.capture(plan).reason, "rate-limited")
        self.assertEqual(adapter.client.capture(plan).reason, "rate-budget-or-cooldown")
        self.assertEqual(len(self.transport.calls), 1)

        # 503 also records cooldown without retry.
        self.budget = WindowBudget(5, 60_000_000_000)
        adapter = self.adapter(enabled=True)
        self.transport.response = HttpResponse(503, b'{"detail":"down"}', NOW, 30)
        self.assertEqual(adapter.client.capture(plan).reason, "provider-unavailable")
        self.assertEqual(adapter.client.capture(plan).reason, "rate-budget-or-cooldown")

        # 302 redirect refused cleanly.
        self.budget = WindowBudget(5, 60_000_000_000)
        adapter = self.adapter(enabled=True)
        self.transport.response = HttpResponse(302, b"", NOW)
        self.assertEqual(adapter.client.capture(plan).reason, "provider-unavailable")

        # 403 -> provider-access-denied.
        self.transport.response = HttpResponse(403, b'{"detail":"window exceeds plan"}', NOW)
        self.assertEqual(adapter.client.capture(plan).reason, "provider-access-denied")

        # Object returned where array expected -> unexpected-provider-shape.
        trending_plan = adapter.request_plan("reddit", "trending")
        self.transport.response = HttpResponse(200, b'{"not":"an-array"}', NOW)
        self.assertEqual(adapter.client.capture(trending_plan).reason, "unexpected-provider-shape")

        # Array returned where object expected -> unexpected-provider-shape.
        self.transport.response = HttpResponse(200, b'[{"ticker":"AAAA"}]', NOW)
        self.assertEqual(adapter.client.capture(plan).reason, "unexpected-provider-shape")

    def test_invalid_arguments_control_chars_and_ticker_guard(self) -> None:
        adapter = self.adapter(enabled=True)
        for bad_symbol in ("", "../etc", "AAPL/mentions", "$AAPL", "AAPL;rm", "AA..BB", "AAPL."):
            with self.subTest(bad_symbol=bad_symbol), self.assertRaises(BoundaryError):
                adanos_ticker(bad_symbol)

        bad_calls = [
            ("reddit", "stock-sentiment", {}),
            ("reddit", "stock-sentiment", {"symbol": "AAAA", "start_date": "2026-09-25", "end_date": "2026-09-20"}),
            ("reddit", "stock-sentiment", {"symbol": "AAAA", "start_date": "2025-01-01", "end_date": "2026-09-20"}),
            ("reddit", "stock-sentiment", {"symbol": "AAAA", "start_date": "20260920"}),
            ("reddit", "stock-sentiment", {"symbol": "AAAA", "start_date": "2026-02-29"}),
            ("reddit", "stock-sentiment", {"symbol": "AAAA", "start_date": "\u0662\u0660\u0662\u0666-09-15"}),
            ("reddit", "stock-explain", {"symbol": "AAAA", "start_date": "2026-09-20"}),
            ("reddit", "compare", {"symbols": []}),
            ("reddit", "compare", {"symbols": [f"T{i}" for i in range(11)]}),
            ("reddit", "trending", {"limit": True}),
            ("reddit", "trending", {"limit": 101}),
            ("reddit", "trending", {"asset_type": "crypto"}),
            ("reddit", "trending-sectors", {"asset_type": "etf"}),
            ("news", "trending", {"source": "\nreuters\r\n"}),
            ("reddit", "search", {"query": "\r\nAAPL\t"}),
            ("reddit", "search", {"query": "$a"}),
            ("reddit", "search", {"query": "x" * 51}),
            ("reddit", "search", {"query": "acme", "limit": 51}),
            ("reddit", "stats", {"start_date": "2026-09-20"}),
        ]
        for platform, endpoint, kwargs in bad_calls:
            with self.subTest(platform=platform, endpoint=endpoint, kwargs=kwargs):
                res = adapter.request_plan(platform, endpoint, **kwargs)
                self.assertIsInstance(res, Unavailable)
                self.assertEqual(res.reason, "invalid-request")

    def test_provider_client_rejects_malformed_and_duplicate_endpoint_templates(self) -> None:
        for bad_endpoint in (
            Endpoint("bad1", "GET", "relative/path", "src"),
            Endpoint("bad2", "GET", "/stock/{ticker}/{ticker}", "src"),
            Endpoint("bad3", "GET", "/stock/{bad-name}", "src"),
            Endpoint("bad4", "GET", "/stock/{ticker}suffix", "src"),
            Endpoint("bad5", "GET", "/stock/ok", "src", response_shape="stream"),
            Endpoint("bad6", "GET", "/stock/.", "src"),
            Endpoint("bad7", "GET", "/stock/%2e%2e", "src"),
            Endpoint("bad8", "GET", "/stock\\a", "src"),
        ):
            with self.subTest(op=bad_endpoint.operation), self.assertRaises(BoundaryError):
                ProviderClient(
                    config=ProviderConfig("adanos", enabled=False, policy_id="p"),
                    origin=DEFAULT_ORIGIN,
                    endpoints=(bad_endpoint,),
                    boundary=self.boundary,
                    clock=FixedClock(),
                    rights=self.rights,
                    transport=self.transport,
                    budget=self.budget,
                )

        # Duplicate operation names fail closed.
        with self.assertRaises(BoundaryError):
            ProviderClient(
                config=ProviderConfig("adanos", enabled=False, policy_id="p"),
                origin=DEFAULT_ORIGIN,
                endpoints=(
                    Endpoint("dup", "GET", "/a", "src"),
                    Endpoint("dup", "GET", "/b", "src"),
                ),
                boundary=self.boundary,
                clock=FixedClock(),
                rights=self.rights,
                transport=self.transport,
                budget=self.budget,
            )

        # Missing or extra path_params fail closed in plan().
        client = self.adapter(enabled=True).client
        self.assertEqual(client.plan("reddit-stock-sentiment").reason, "invalid-path-params")
        self.assertEqual(client.plan("reddit-stats", path_params=(("ticker", "AAAA"),)).reason, "invalid-path-params")


class AdanosCliCases(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.private_root = Path(self.tmp.name) / "private"
        self.private = self.private_root / "adanos"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_cli(
        self,
        argv: list[str],
        transport: FakeCliTransport | None = None,
        environ: dict[str, str] | None = None,
        private_root: Path | None | str = "tmp",
    ) -> tuple[int, str, str, FakeCliTransport]:
        transport = transport or FakeCliTransport()
        out, err = io.StringIO(), io.StringIO()
        env = {"ADANOS_API_KEY": KEY} if environ is None else environ
        root = self.private_root if private_root == "tmp" else private_root
        code = main(
            argv,
            environ=env,
            transport_factory=transport.factory,
            clock=FixedClock(),
            stdout=out,
            stderr=err,
            private_root=root,
        )
        return code, out.getvalue(), err.getvalue(), transport

    def assert_no_key(self, *texts: str, key: str = KEY) -> None:
        for text in texts:
            self.assertNotIn(key, text)

    def test_stock_sentiment_envelope_minimization_and_opt_in_source_content(self) -> None:
        body = json.dumps({
            "ticker": "AAAA",
            "found": True,
            "buzz_score": 71.25,
            "sentiment_score": None,
            "top_mentions": [{"text_snippet": "synthetic snippet"}],
        }).encode("utf-8")
        headers = {
            "X-RateLimit-Limit-Monthly": "250",
            "X-RateLimit-Remaining-Monthly": "249",
            "X-Account-Type": "free",
        }
        code, out, err, fake = self.run_cli(
            ["stock-sentiment", "--platform", "reddit", "--ticker", "aaaa"],
            FakeCliTransport(body=body, rate_headers=headers),
        )
        self.assertEqual(code, EXIT_OK, err)
        req = fake.requests[0]
        self.assertEqual((req.method, req.origin, req.path), ("GET", DEFAULT_ORIGIN, "/reddit/stocks/v1/stock/AAAA"))
        result = json.loads(out)
        self.assertTrue(result["research_only"])
        self.assertEqual(result["rate_limit_headers"]["X-RateLimit-Remaining-Monthly"], "249")
        self.assertFalse(result["rights"]["source_content_included"])
        self.assertNotIn("top_mentions", result["payload"])
        self.assertIsNone(result["payload"]["sentiment_score"])
        self.assert_no_key(out, err)

        # Opt-in --include-source-content preserves top_mentions and marks metadata.
        code2, out2, err2, _ = self.run_cli(
            ["stock-sentiment", "--platform", "reddit", "--ticker", "aaaa", "--include-source-content"],
            FakeCliTransport(body=body),
        )
        self.assertEqual(code2, EXIT_OK, err2)
        res2 = json.loads(out2)
        self.assertTrue(res2["rights"]["source_content_included"])
        self.assertIn("top_mentions", res2["payload"])

    def test_missing_key_json_escaped_key_echo_and_header_truncation_guard(self) -> None:
        code, out, err, fake = self.run_cli(["stats", "--platform", "reddit"], environ={})
        self.assertEqual(code, EXIT_USAGE)
        self.assertIn("ADANOS_API_KEY", err)
        self.assertEqual(fake.requests, [])

        # Standard key echo in payload is blocked.
        echoed = json.dumps({"ticker": "AAAA", "found": True, "company_name": KEY}).encode("utf-8")
        code, out, err, _ = self.run_cli(
            ["stock-sentiment", "--platform", "reddit", "--ticker", "AAAA"],
            FakeCliTransport(body=echoed),
        )
        self.assertEqual(code, EXIT_GUARD)
        self.assertIn("output blocked", err)
        self.assert_no_key(out, err)

        # Key containing JSON-escaped characters (" and \) must still be blocked.
        tricky_key = 'adanos-test-abc"def\\ghi'
        tricky_body = json.dumps({"ticker": "AAAA", "found": True, "company_name": tricky_key}).encode("utf-8")
        code, out, err, _ = self.run_cli(
            ["stock-sentiment", "--platform", "reddit", "--ticker", "AAAA"],
            FakeCliTransport(body=tricky_body),
            environ={"ADANOS_API_KEY": tricky_key},
        )
        self.assertEqual(code, EXIT_GUARD)
        self.assert_no_key(out, err, key=tricky_key)

        # Key echoed inside a long header (>120 chars before truncation) is blocked before slicing.
        opener = ScriptedOpener(
            status=200,
            body=b'{"ticker":"AAAA","found":true}',
            headers={"X-Request-ID": ("p" * 105) + KEY},
        )
        code, out, err, _ = self.run_cli(
            ["stock-sentiment", "--platform", "reddit", "--ticker", "AAAA"],
            FakeCliTransport(body=b'{"ticker":"AAAA","found":true}'),
            environ={"ADANOS_API_KEY": KEY},
        )
        self.assertEqual(code, EXIT_OK)  # baseline sanity with FakeCliTransport

        out_buf, err_buf = io.StringIO(), io.StringIO()
        code = main(
            ["stock-sentiment", "--platform", "reddit", "--ticker", "AAAA"],
            environ={"ADANOS_API_KEY": KEY},
            transport_factory=lambda secret, clk: UrllibTransport(secret, clk, opener=opener),
            clock=FixedClock(),
            stdout=out_buf,
            stderr=err_buf,
            private_root=self.private_root,
        )
        self.assertEqual(code, EXIT_GUARD)
        self.assertIn("output blocked", err_buf.getvalue())
        self.assertEqual(out_buf.getvalue(), "")
        self.assert_no_key(out_buf.getvalue(), err_buf.getvalue())

    def test_tickers_cli_edge_cases_and_base_url_override(self) -> None:
        # Empty --tickers on non-compare must fail closed (not be ignored).
        for bad_argv in (
            ["stock-sentiment", "--platform", "reddit", "--ticker", "AAAA", "--tickers", ""],
            ["compare", "--platform", "reddit", "--tickers", ""],
            ["compare", "--platform", "reddit", "--tickers", "AAAA,,BBBB"],
            ["compare", "--platform", "reddit", "--tickers", "A," + ",".join([""] * 12) + "B"],
        ):
            with self.subTest(bad_argv=bad_argv):
                code, _, _, fake = self.run_cli(bad_argv)
                self.assertEqual(code, EXIT_USAGE)
                self.assertEqual(fake.requests, [])

        # Valid ADANOS_API_BASE_URL overrides origin; invalid base URL fails closed.
        code, out, err, fake = self.run_cli(
            ["stats", "--platform", "reddit"],
            FakeCliTransport(body=b'{"supported_tickers":100,"unique_tickers":50}'),
            environ={"ADANOS_API_KEY": KEY, "ADANOS_API_BASE_URL": "https://mirror.example.test"},
        )
        self.assertEqual(code, EXIT_OK, err)
        self.assertEqual(fake.requests[0].origin, "https://mirror.example.test")

        code_bad, _, _, fake_bad = self.run_cli(
            ["stats", "--platform", "reddit"],
            environ={"ADANOS_API_KEY": KEY, "ADANOS_API_BASE_URL": "http://insecure.example.test"},
        )
        self.assertEqual(code_bad, EXIT_USAGE)
        self.assertEqual(fake_bad.requests, [])

    def test_429_503_and_403_return_unavailable_without_retry(self) -> None:
        for status, reason, expect_retry in (
            (429, "rate-limited", 45),
            (503, "provider-unavailable", 45),
            (403, "provider-access-denied", None),
            (401, "provider-access-denied", None),
        ):
            with self.subTest(status=status):
                code, out, err, fake = self.run_cli(
                    ["market-sentiment", "--platform", "news"],
                    FakeCliTransport(status=status, body=KEY.encode("utf-8"), retry_after=45),
                )
                self.assertEqual(code, EXIT_UNAVAILABLE)
                result = json.loads(out)
                self.assertEqual((result["reason"], result["http_status"], result["automatic_retry"]), (reason, status, False))
                self.assertEqual(result["retry_after_seconds"], expect_retry)
                self.assertEqual(len(fake.requests), 1)
                self.assert_no_key(out, err)

    def test_out_file_mode_0600_on_overwrite_and_symlink_rejection(self) -> None:
        target = self.private / "trending.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        # Pre-create with overly broad permissions 0644; overwrite MUST tighten to 0600.
        target.write_text("old", encoding="utf-8")
        os.chmod(target, 0o644)
        self.assertEqual(target.stat().st_mode & 0o777, 0o644)

        body = b'[{"ticker":"AAAA","buzz_score":80.5}]'
        code, out, err, _ = self.run_cli(
            ["trending", "--platform", "x", "--limit", "5", "--out", str(target)],
            FakeCliTransport(body=body),
        )
        self.assertEqual(code, EXIT_OK, err)
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)
        summary = json.loads(out)
        self.assertEqual((summary["record_count"], summary["out"]), (1, str(target.resolve())))
        self.assertNotIn("payload", summary)
        self.assert_no_key(out, err, target.read_text())

        # Symlink inside private/ pointing outside (or inside) must be refused.
        outside = Path(self.tmp.name) / "outside.json"
        link_path = self.private / "link.json"
        os.symlink(outside, link_path)
        code_link, _, err_link, fake_link = self.run_cli(
            ["stats", "--platform", "reddit", "--out", str(link_path)],
        )
        self.assertEqual(code_link, EXIT_USAGE)
        self.assertIn("symlink", err_link)
        self.assertEqual(fake_link.requests, [])
        self.assertFalse(outside.exists())

        # Paths outside repo root private/ must be refused.
        repo_root = Path(__file__).resolve().parents[4]
        self.assertEqual(PRIVATE_ROOT, repo_root / "private")
        for refused in (
            repo_root / "docs" / "adanos.json",
            repo_root / "private",
            Path(self.tmp.name) / "outside" / "adanos.json",
        ):
            with self.subTest(refused=str(refused)):
                code, _, err, fake = self.run_cli(
                    ["stats", "--platform", "reddit", "--out", str(refused)],
                    private_root=None,
                )
                self.assertEqual(code, EXIT_USAGE)
                self.assertIn("--out must be inside", err)
                self.assertEqual(fake.requests, [])

    def test_urllib_transport_request_http_error_unicode_retry_after_and_oversize(self) -> None:
        # Unicode superscript/non-ASCII digits must NOT crash _retry_after or parse as seconds.
        self.assertIsNone(_retry_after("²"))
        self.assertIsNone(_retry_after("١٠"))
        self.assertEqual(_retry_after(" 120 "), 120)
        self.assertEqual(_retry_after("999999"), 86_400)
        self.assertIsNone(_NoRedirect().redirect_request())

        # 200 OK via ScriptedOpener records rate-limit headers and sends X-API-Key only in header.
        ok_opener = ScriptedOpener(
            status=200,
            body=b'{"supported_tickers":100,"unique_tickers":50}',
            headers={"X-RateLimit-Remaining-Monthly": "248", "X-Account-Type": "free"},
        )
        transport = UrllibTransport(KEY, FixedClock(), opener=ok_opener)
        self.assertNotIn(KEY, repr(transport))
        req = HttpRequest("adanos", "reddit-stats", "GET", DEFAULT_ORIGIN, "/reddit/stocks/v1/stats")
        prepared = transport.build(req)
        self.assertEqual(prepared.get_header("X-api-key"), KEY)
        self.assertNotIn(KEY, prepared.full_url)
        resp = transport.request(req)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(transport.last_rate_headers["X-RateLimit-Remaining-Monthly"], "248")

        # HTTP 429 with Unicode Retry-After "²" must NOT crash; cooldown still records default cooldown!
        err_opener = ScriptedOpener(
            status=429,
            body=b'{"detail":"rate limited"}',
            headers={"Retry-After": "²"},
            raise_http_error=True,
        )
        err_transport = UrllibTransport(KEY, FixedClock(), opener=err_opener)
        budget = WindowBudget(5, 60_000_000_000)
        adapter = AdanosSentiment(
            config=ProviderConfig("adanos", enabled=True, policy_id="p"),
            boundary=Boundary(ValidatorSpy(True), CodecSpy()),
            clock=FixedClock(),
            rights=RightsSpy(),
            transport=err_transport,
            budget=budget,
        )
        plan = adapter.request_plan("reddit", "stats")
        first = adapter.client.capture(plan)
        self.assertEqual(first.reason, "rate-limited")
        second = adapter.client.capture(plan)
        self.assertEqual(second.reason, "rate-budget-or-cooldown")
        self.assertEqual(err_transport.calls, 1)

        # Oversize response body (> maximum_response_bytes) is capped at +1 byte and rejected by boundary.
        big_opener = ScriptedOpener(status=200, body=b"{" + b"a" * 500 + b"}")
        big_transport = UrllibTransport(KEY, FixedClock(), opener=big_opener)
        tiny_adapter = AdanosSentiment(
            config=ProviderConfig("adanos", enabled=True, policy_id="p", maximum_response_bytes=128),
            boundary=Boundary(ValidatorSpy(True), CodecSpy()),
            clock=FixedClock(),
            rights=RightsSpy(),
            transport=big_transport,
            budget=WindowBudget(5, 60_000_000_000),
        )
        oversize = tiny_adapter.client.capture(tiny_adapter.request_plan("reddit", "stats"))
        self.assertEqual(oversize.reason, "response-byte-budget")

    def test_market_sentiment_rejects_non_numeric_buzz_score(self) -> None:
        adapter = AdanosSentiment(
            config=ProviderConfig("adanos", enabled=True, policy_id="p"),
            boundary=Boundary(ValidatorSpy(True), CodecSpy()),
            clock=FixedClock(),
            rights=RightsSpy(),
            transport=TransportSpy(HttpResponse(200, b"{}", NOW)),
            budget=WindowBudget(10, 60_000_000_000),
        )
        plan = adapter.request_plan("reddit", "market-sentiment")
        for bad_score in ("not-a-number", "", True):
            with self.subTest(bad_score=bad_score):
                adapter.client.transport.response = HttpResponse(
                    200,
                    json.dumps({"buzz_score": bad_score, "active_tickers": 12}).encode("utf-8"),
                    NOW,
                )
                cap = adapter.client.capture(plan)
                self.assertIsInstance(cap, ProviderCapture)
                rec = adapter.records(cap)
                self.assertIsInstance(rec, Unavailable)
                self.assertEqual(rec.reason, "invalid-response")

    def test_invalid_api_key_format_rejected_before_transport(self) -> None:
        for bad_key in ("Bearer token", "abc\r\ndef", "key-with-é", "a" * 513):
            with self.subTest(bad_key=bad_key[:20]):
                code, out, err, fake = self.run_cli(
                    ["stats", "--platform", "reddit"],
                    environ={"ADANOS_API_KEY": bad_key},
                )
                self.assertEqual(code, EXIT_USAGE)
                self.assertIn("invalid format", err)
                self.assertEqual(out, "")
                self.assertEqual(fake.requests, [])

    def test_out_rejects_symlink_ancestor_and_file_parent_as_usage(self) -> None:
        from providers.adanos_cli import UsageError, _write_private_file

        # Fresh non-existent private_root creates parent dirs and writes mode 0600.
        fresh_root = (Path(self.tmp.name) / "brand-new-private").resolve()
        fresh_out = fresh_root / "sub" / "fresh.json"
        _write_private_file(fresh_out, fresh_root, '{"ok":true}')
        self.assertTrue(fresh_out.is_file())
        self.assertEqual(fresh_out.stat().st_mode & 0o777, 0o600)

        # Symlinked ancestor under private_root is rejected before mkdir (nothing created outside).
        self.private.mkdir(parents=True, exist_ok=True)
        outside = Path(self.tmp.name) / "outside-target"
        outside.mkdir()
        link_dir = self.private / "linked-dir"
        link_dir.symlink_to(outside)
        nested_out = link_dir / "nested" / "out.json"
        with self.assertRaises(UsageError):
            _write_private_file(nested_out, self.private.resolve(), "{}")
        self.assertFalse((outside / "nested").exists())

        # Regular file used as parent directory returns EXIT_USAGE (not EXIT_GUARD).
        blocker = self.private / "not-a-dir"
        blocker.write_text("file", encoding="utf-8")
        code, _, err, fake = self.run_cli(
            ["stats", "--platform", "reddit", "--out", str(blocker / "child.json")],
            FakeCliTransport(body=b'{"supported_tickers":10,"unique_tickers":5}'),
        )
        self.assertEqual(code, EXIT_USAGE)
        self.assertIn("refused to create --out directory", err)
        self.assertEqual(len(fake.requests), 1)

if __name__ == "__main__":
    unittest.main()
