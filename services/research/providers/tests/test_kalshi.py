"""Offline unit and boundary tests for the read-only Kalshi REST v2 provider adapter."""
from __future__ import annotations

import ast
import json
import unittest
from dataclasses import replace
from pathlib import Path

import pytest

from providers.boundary import Boundary, BoundaryError
from providers.client import WindowBudget
from providers.kalshi import (
    DEFAULT_ORIGIN,
    ENDPOINTS,
    Kalshi,
    KalshiBatch,
    KalshiPage,
    kalshi_ticker,
    normalize_market_row,
    normalize_trade_row,
    price_dollars_to_cents,
)
from providers.ports import HttpResponse, ProviderConfig, Unavailable
from providers.prediction_markets import Position, kalshi_calibration, kalshi_positions, kalshi_resolution
from providers.tests._fixtures import CodecSpy, FixedClock, NOW, RightsSpy, TransportSpy, ValidatorSpy

ROOT = Path(__file__).resolve().parents[2]


class SequenceTransport:
    """Fake transport returning a preset sequence of HttpResponse objects."""

    def __init__(self, responses: list[HttpResponse]):
        self.responses = list(responses)
        self.calls = []

    def request(self, request):
        self.calls.append(request)
        if not self.responses:
            raise RuntimeError("unexpected extra transport request")
        return self.responses.pop(0)


def _json_response(payload: dict, *, status_code: int = 200, received_at: str = NOW,
                   retry_after: int | None = None) -> HttpResponse:
    return HttpResponse(status_code, json.dumps(payload).encode("utf-8"), received_at, retry_after)


class KalshiBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.codec = CodecSpy()
        self.validator = ValidatorSpy()
        self.boundary = Boundary(self.validator, self.codec)
        self.rights = RightsSpy()
        self.budget = WindowBudget(10, 60_000_000_000)

    def make_client(self, *, enabled: bool = True, transport=None, rights=None, budget=None,
                    origin: str = DEFAULT_ORIGIN, maximum_pages: int = 5, maximum_rows: int = 1000) -> Kalshi:
        return Kalshi(
            origin=origin,
            config=ProviderConfig(
                "kalshi",
                enabled=enabled,
                policy_id="kalshi-research-v1",
                maximum_pages=maximum_pages,
                maximum_rows=maximum_rows,
            ),
            boundary=self.boundary,
            clock=FixedClock(),
            rights=self.rights if rights is None else rights,
            transport=transport if transport is not None else TransportSpy(_json_response({"markets": [], "cursor": ""})),
            budget=self.budget if budget is None else budget,
        )

    def test_strictly_read_only_endpoints_and_no_ambient_network_imports(self):
        forbidden_segments = ("order", "portfolio", "account", "balance", "fill", "position", "api_key", "fcm", "withdraw")
        for endpoint in ENDPOINTS:
            self.assertEqual(endpoint.method, "GET")
            self.assertTrue(endpoint.path.startswith("/trade-api/v2/"))
            lowered = endpoint.path.lower()
            for segment in forbidden_segments:
                self.assertNotIn(segment, lowered)

        tree = ast.parse((ROOT / "providers" / "kalshi.py").read_text())
        imports = {alias.name.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
        imports |= {node.module.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module}
        forbidden_imports = {"urllib", "http", "socket", "ssl", "requests", "httpx", "aiohttp", "pykalshi", "subprocess"}
        self.assertTrue(imports.isdisjoint(forbidden_imports), f"Unexpected imports: {imports & forbidden_imports}")

    def test_provider_identity_and_origin_validation(self):
        with self.assertRaises(BoundaryError):
            Kalshi(
                config=ProviderConfig("not-kalshi"),
                boundary=self.boundary,
                clock=FixedClock(),
                rights=self.rights,
                transport=None,
                budget=None,
            )
        for bad_origin in (
            "http://api.elections.kalshi.com",
            "https://api.elections.kalshi.com/trade-api/v2",
            "https://user:pass@api.elections.kalshi.com",
            "https://api.elections.kalshi.com?foo=bar",
        ):
            with self.subTest(bad_origin=bad_origin), self.assertRaises(BoundaryError):
                self.make_client(origin=bad_origin)

    def test_default_disabled_and_denied_rights_never_call_transport(self):
        transport = TransportSpy(_json_response({"markets": [], "cursor": ""}))
        disabled = self.make_client(enabled=False, transport=transport)
        plan = disabled.markets_plan(status="settled", limit=10)
        result = disabled.client.capture(plan)
        self.assertIsInstance(result, Unavailable)
        self.assertEqual(result.reason, "disabled")
        self.assertEqual(transport.calls, [])

        self.rights.denied.add("kalshi")
        enabled = self.make_client(enabled=True, transport=transport)
        denied = enabled.client.capture(plan)
        self.assertIsInstance(denied, Unavailable)
        self.assertEqual(denied.reason, "rights-denied-expired-or-revoked")
        self.assertEqual(transport.calls, [])

    def test_rate_limit_429_cooldown_and_redirect_refusal(self):
        transport = SequenceTransport([
            HttpResponse(429, b"rate limit exceeded", NOW, 120),
            HttpResponse(302, b"", NOW),
        ])
        client = self.make_client(transport=transport)
        plan = client.trades_plan(ticker="KXFED-26DEC-T4.25", limit=50)
        first = client.client.capture(plan)
        second = client.client.capture(plan)
        self.assertIsInstance(first, Unavailable)
        self.assertEqual(first.reason, "rate-limited")
        self.assertIsInstance(second, Unavailable)
        self.assertEqual(second.reason, "rate-budget-or-cooldown")
        self.assertEqual(len(transport.calls), 1)

        # Fresh budget verifies 302 redirect is refused without following.
        redirect_client = self.make_client(transport=transport, budget=WindowBudget(5, 60_000_000_000))
        redirected = redirect_client.client.capture(plan)
        self.assertIsInstance(redirected, Unavailable)
        self.assertEqual(redirected.reason, "provider-unavailable")
        self.assertEqual(len(transport.calls), 2)

    def test_markets_and_trades_plan_validation(self):
        client = self.make_client()

        plan = client.markets_plan(tickers=["kxfed-26dec-t4.25", "KXHIGHNY-26NOV25-T50"])
        self.assertEqual(plan.requests[0].path, "/trade-api/v2/markets")
        self.assertEqual(plan.requests[0].query, (("tickers", "KXFED-26DEC-T4.25,KXHIGHNY-26NOV25-T50"),))

        hist_plan = client.markets_plan(historical=True, series_ticker="kxfed", limit=100)
        self.assertEqual(hist_plan.requests[0].path, "/trade-api/v2/historical/markets")
        self.assertEqual(hist_plan.requests[0].query, (("series_ticker", "KXFED"), ("limit", "100")))

        trades_plan = client.trades_plan(
            ticker="kxfed-26dec-t4.25",
            min_ts=1_760_000_000,
            max_ts=1_760_100_000,
            limit=200,
            is_block_trade=False,
        )
        self.assertEqual(trades_plan.requests[0].path, "/trade-api/v2/markets/trades")
        self.assertEqual(
            trades_plan.requests[0].query,
            (
                ("ticker", "KXFED-26DEC-T4.25"),
                ("min_ts", "1760000000"),
                ("max_ts", "1760100000"),
                ("limit", "200"),
                ("is_block_trade", "false"),
            ),
        )

        # Invalid arguments fail closed to Unavailable("invalid-request").
        bad_plans = [
            client.markets_plan(status="finalized"),  # query filter is 'settled', not 'finalized'
            client.markets_plan(tickers="KXFED-26DEC-T4.25"),  # bare string instead of sequence
            client.markets_plan(tickers=[]),
            client.markets_plan(limit=0),
            client.markets_plan(limit=1001),
            client.markets_plan(limit=True),
            client.markets_plan(min_close_ts=1_760_000_000_000),  # milliseconds rejected
            client.markets_plan(min_close_ts=200, max_close_ts=100),  # min > max
            client.markets_plan(min_close_ts=100, min_settled_ts=100),  # mutually exclusive
            client.markets_plan(status="open", min_settled_ts=100),  # incompatible status
            client.markets_plan(status="settled", min_close_ts=100),  # incompatible status
            client.markets_plan(historical=True, status="settled"),  # unsupported on historical
            client.markets_plan(historical=True, min_settled_ts=100),  # unsupported on historical
            client.markets_plan(historical=True, event_ticker="EV1", series_ticker="SR1"),  # mutually exclusive
            client.markets_plan(cursor="bad cursor with space"),
            client.trades_plan(min_ts=1_760_000_000_000),  # milliseconds rejected
            client.trades_plan(min_ts=200, max_ts=100),
            client.trades_plan(is_block_trade="false"),  # must be bool
            client.trades_plan(ticker="../orders"),
        ]
        for bad in bad_plans:
            self.assertIsInstance(bad, Unavailable)
            self.assertEqual(bad.reason, "invalid-request")

    def test_price_and_row_normalization_v2_and_legacy(self):
        self.assertEqual(kalshi_ticker("kxfed-26dec-t4.25"), "KXFED-26DEC-T4.25")
        self.assertEqual(price_dollars_to_cents("0.3400"), 34)
        self.assertEqual(price_dollars_to_cents("0.0000"), 0)
        self.assertEqual(price_dollars_to_cents("1.0000"), 100)
        self.assertEqual(price_dollars_to_cents("0.5650"), "56.5")

        for bad_price in ("-0.01", "1.01", 0.34, True, "NaN", ""):
            with self.subTest(bad_price=bad_price), self.assertRaises(BoundaryError):
                price_dollars_to_cents(bad_price)

        # Canonical 2026 Kalshi v2 Trade payload
        v2_row = normalize_trade_row({
            "trade_id": "t-1",
            "ticker": "KXFED-26DEC-T4.25",
            "count_fp": "25.00",
            "yes_price_dollars": "0.6000",
            "no_price_dollars": "0.4000",
            "taker_outcome_side": "yes",
            "taker_book_side": "bid",
            "created_time": "2026-11-25T00:21:26.363655Z",
            "is_block_trade": False,
        })
        self.assertEqual(v2_row["ticker"], "KXFED-26DEC-T4.25")
        self.assertEqual(v2_row["yes_price"], 60)
        self.assertEqual(v2_row["no_price"], 40)
        self.assertEqual(v2_row["taker_side"], "yes")
        self.assertEqual(v2_row["yes_price_dollars"], "0.6000")

        # Book-side only ('ask' -> 'no')
        ask_row = normalize_trade_row({
            "ticker": "KXFED-26DEC-T4.25",
            "yes_price_dollars": "0.3000",
            "no_price_dollars": "0.7000",
            "taker_book_side": "ask",
        })
        self.assertEqual(ask_row["taker_side"], "no")

        # Legacy cent payload compatibility
        legacy_row = normalize_trade_row({
            "ticker": "KXFED-26DEC-T4.25",
            "yes_price": 45,
            "no_price": 55,
            "taker_side": "no",
        })
        self.assertEqual(legacy_row["yes_price"], 45)
        self.assertEqual(legacy_row["no_price"], 55)
        self.assertEqual(legacy_row["taker_side"], "no")

        # Conflicting v2 vs legacy prices or sides MUST fail closed.
        for bad_row in (
            {"ticker": "A", "yes_price": 60, "yes_price_dollars": "0.6100", "no_price": 40, "taker_side": "yes"},
            {"ticker": "A", "yes_price_dollars": "0.60", "no_price_dollars": "0.40", "taker_side": "yes", "taker_outcome_side": "no"},
            {"ticker": "A", "yes_price_dollars": "0.60", "no_price_dollars": "0.40", "taker_outcome_side": "yes", "taker_book_side": "ask"},
            {"ticker": "A", "yes_price_dollars": "0.60", "taker_outcome_side": "yes"},  # missing no_price
            {"ticker": "A", "yes_price_dollars": "0.60", "no_price_dollars": "0.40"},  # missing taker side
        ):
            with self.subTest(bad_row=bad_row), self.assertRaises(BoundaryError):
                normalize_trade_row(bad_row)

        # Market row validation
        mkt = normalize_market_row({"ticker": "A", "status": "finalized", "result": "yes", "market_type": "binary"})
        self.assertEqual(mkt, {"ticker": "A", "status": "finalized", "result": "yes", "market_type": "binary"})
        self.assertEqual(normalize_market_row({"ticker": "B", "status": "active", "result": ""})["result"], "")
        with self.assertRaises(BoundaryError):
            normalize_market_row({"ticker": "A", "status": "finalized"})  # missing result

    def test_records_refuses_non_empty_cursor_no_silent_truncation(self):
        transport = TransportSpy(_json_response({
            "markets": [{"ticker": "A", "status": "finalized", "result": "yes"}],
            "cursor": "next-page-token-1",
        }))
        client = self.make_client(transport=transport)
        capture = client.client.capture(client.markets_plan(status="settled", limit=1))

        # Single-page records() refuses silent truncation.
        truncated = client.records(capture)
        self.assertIsInstance(truncated, Unavailable)
        self.assertEqual(truncated.reason, "unsupported-pagination")

        # Explicit page() surfaces the cursor and complete=False.
        page = client.page(capture)
        self.assertIsInstance(page, KalshiPage)
        self.assertFalse(page.complete)
        self.assertEqual(page.next_cursor, "next-page-token-1")
        self.assertEqual(len(page.rows), 1)

    def test_capture_pages_pagination_deduplication_and_cursor_loop_guard(self):
        transport = SequenceTransport([
            _json_response({
                "markets": [
                    {"ticker": "A", "status": "active", "result": ""},
                    {"ticker": "B", "status": "finalized", "result": "no"},
                ],
                "cursor": "cur-2",
            }),
            _json_response({
                "markets": [
                    # Duplicate ticker A updated on page 2 (per Kalshi docs, deduplicate by ticker).
                    {"ticker": "A", "status": "finalized", "result": "yes"},
                    {"ticker": "C", "status": "finalized", "result": "yes"},
                ],
                "cursor": "",
            }),
        ])
        client = self.make_client(transport=transport, maximum_pages=5)
        batch = client.capture_pages(lambda cursor: client.markets_plan(status="settled", limit=2, cursor=cursor))
        self.assertIsInstance(batch, KalshiBatch)
        self.assertTrue(batch.complete)
        self.assertIsNone(batch.next_cursor)
        self.assertEqual(batch.pages_fetched, 2)
        self.assertEqual([r["ticker"] for r in batch.rows], ["A", "B", "C"])
        self.assertEqual(batch.rows[0]["status"], "finalized")
        self.assertEqual(batch.rows[0]["result"], "yes")
        self.assertEqual(transport.calls[1].query, (("status", "settled"), ("limit", "2"), ("cursor", "cur-2")))

        # Cursor loop detection (Kalshi ignores undecodable cursors and repeats page 1).
        loop_transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "loop-cur"}),
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "loop-cur"}),
        ])
        loop_client = self.make_client(transport=loop_transport, maximum_pages=5)
        looped = loop_client.capture_pages(lambda cursor: loop_client.markets_plan(status="settled", limit=1, cursor=cursor))
        self.assertIsInstance(looped, Unavailable)
        self.assertEqual(looped.reason, "pagination-cursor-loop")

    def test_capture_pages_enforces_max_pages_and_row_budget(self):
        transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "c2"}),
            _json_response({"markets": [{"ticker": "B", "status": "finalized", "result": "no"}], "cursor": "c3"}),
        ])
        client = self.make_client(transport=transport, maximum_pages=2)
        batch = client.capture_pages(lambda cursor: client.markets_plan(status="settled", limit=1, cursor=cursor))
        self.assertIsInstance(batch, KalshiBatch)
        self.assertFalse(batch.complete)
        self.assertEqual(batch.next_cursor, "c3")
        self.assertEqual(batch.pages_fetched, 2)

        # Row budget exceeded across pages fails closed.
        budget_transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "c2"}),
            _json_response({"markets": [{"ticker": "B", "status": "finalized", "result": "no"}], "cursor": ""}),
        ])
        tight = self.make_client(transport=budget_transport, maximum_pages=3, maximum_rows=1)
        over = tight.capture_pages(lambda cursor: tight.markets_plan(status="settled", limit=1, cursor=cursor))
        self.assertIsInstance(over, Unavailable)
        self.assertEqual(over.reason, "row-budget")

    def test_end_to_end_real_row_shape_to_prediction_markets_calibration(self):
        transport = SequenceTransport([
            _json_response({
                "markets": [
                    {"ticker": "KXFED-26DEC-T4.25", "status": "finalized", "result": "yes", "market_type": "binary"},
                    {"ticker": "KXHIGHNY-26NOV25-T50", "status": "finalized", "result": "no", "market_type": "binary"},
                    {"ticker": "KXOPEN-26DEC-T1", "status": "active", "result": "", "market_type": "binary"},
                ],
                "cursor": "",
            }),
            _json_response({
                "trades": [
                    {
                        "trade_id": "tr-1",
                        "ticker": "KXFED-26DEC-T4.25",
                        "count_fp": "10.00",
                        "yes_price_dollars": "0.6000",
                        "no_price_dollars": "0.4000",
                        "taker_outcome_side": "yes",
                        "taker_book_side": "bid",
                        "created_time": "2026-11-24T12:00:00Z",
                        "is_block_trade": False,
                    },
                    {
                        # Duplicate trade_id should be deduplicated once.
                        "trade_id": "tr-1",
                        "ticker": "KXFED-26DEC-T4.25",
                        "count_fp": "10.00",
                        "yes_price_dollars": "0.6000",
                        "no_price_dollars": "0.4000",
                        "taker_outcome_side": "yes",
                        "taker_book_side": "bid",
                        "created_time": "2026-11-24T12:00:00Z",
                        "is_block_trade": False,
                    },
                    {
                        "trade_id": "tr-2",
                        "ticker": "KXHIGHNY-26NOV25-T50",
                        "count_fp": "5.00",
                        "yes_price_dollars": "0.3000",
                        "no_price_dollars": "0.7000",
                        "taker_outcome_side": "yes",
                        "taker_book_side": "bid",
                        "created_time": "2026-11-24T13:00:00Z",
                        "is_block_trade": False,
                    },
                    {
                        # Sub-cent trade is preserved as exact string "56.5" and cleanly counted as skipped by calibration.
                        "trade_id": "tr-subcent",
                        "ticker": "KXFED-26DEC-T4.25",
                        "count_fp": "2.00",
                        "yes_price_dollars": "0.5650",
                        "no_price_dollars": "0.4350",
                        "taker_outcome_side": "yes",
                        "taker_book_side": "bid",
                        "created_time": "2026-11-24T14:00:00Z",
                        "is_block_trade": False,
                    },
                    {
                        # Trade on open (unresolved) market is left out without skipping.
                        "trade_id": "tr-open",
                        "ticker": "KXOPEN-26DEC-T1",
                        "count_fp": "1.00",
                        "yes_price_dollars": "0.5000",
                        "no_price_dollars": "0.5000",
                        "taker_outcome_side": "no",
                        "taker_book_side": "ask",
                        "created_time": "2026-11-24T15:00:00Z",
                        "is_block_trade": False,
                    },
                ],
                "cursor": "",
            }),
        ])
        client = self.make_client(transport=transport)
        mkt_cap = client.client.capture(client.markets_plan(status="settled", limit=100))
        trd_cap = client.client.capture(client.trades_plan(limit=100))

        # Direct records() works on single complete pages and feeds prediction_markets directly.
        markets = client.records(mkt_cap)
        trades = client.records(trd_cap)
        self.assertEqual(kalshi_resolution(markets), {"KXFED-26DEC-T4.25": "yes", "KXHIGHNY-26NOV25-T50": "no"})

        # calibration_from_captures verifies digests, re-authorizes RightsPort, deduplicates and scores.
        report = client.calibration_from_captures([mkt_cap], [trd_cap])
        self.assertEqual(report.total_trades, 4)
        self.assertEqual(report.skipped_rows, 1)  # tr-subcent
        self.assertEqual([(b.price_cents, b.total_trades, b.wins) for b in report.buckets],
                         [(30, 1, 0), (40, 1, 0), (60, 1, 1), (70, 1, 1)])
        self.assertEqual(report.brier_score, 0.125)
        self.assertEqual(report.ece, 0.35)
        self.assertEqual(report.log_loss, pytest.approx(0.43375, abs=1e-4))

        # Matches direct kalshi_calibration on deduplicated rows.
        dedup_trades = [row for i, row in enumerate(trades) if i != 1]
        self.assertEqual(report, kalshi_calibration(markets, dedup_trades))
        self.assertEqual(
            list(kalshi_positions(dedup_trades[:2], kalshi_resolution(markets))),
            [Position(60, True), Position(40, False), Position(30, False), Position(70, True)],
        )

    def test_historical_cutoff_and_tampered_or_revoked_capture_rejection(self):
        transport = TransportSpy(_json_response({
            "market_settled_ts": "2026-09-01T00:00:00Z",
            "trades_created_ts": "2026-09-01T00:00:00Z",
            "orders_updated_ts": "2026-09-01T00:00:00Z",
            "market_positions_last_updated_ts": "2026-09-01T00:00:00Z",
        }))
        client = self.make_client(transport=transport)
        cutoff_cap = client.client.capture(client.cutoff_plan())
        cutoff = client.records(cutoff_cap)
        self.assertEqual(cutoff["market_settled_ts"], "2026-09-01T00:00:00Z")

        # Tampered raw bytes fail integrity verification.
        tampered = replace(cutoff_cap, content=replace(cutoff_cap.content, data=b"{}"))
        self.assertIsInstance(client.records(tampered), Unavailable)

        # Wrong operation passed to calibration_from_captures fails closed.
        self.assertIsInstance(client.calibration_from_captures([cutoff_cap], []), Unavailable)

        # Revoking RightsPort after capture blocks subsequent decode.
        self.rights.denied.add("kalshi")
        self.assertIsInstance(client.records(cutoff_cap), Unavailable)

    def test_exported_from_providers_package_and_historical_trades_capture(self):
        from providers import Kalshi as ExportedKalshi

        self.assertIs(ExportedKalshi, Kalshi)
        transport = TransportSpy(_json_response({
            "trades": [
                {
                    "trade_id": "ht-1",
                    "ticker": "KXFED-25DEC-T4.25",
                    "yes_price_dollars": "0.7500",
                    "no_price_dollars": "0.2500",
                    "taker_outcome_side": "no",
                }
            ],
            "cursor": None,
        }))
        client = self.make_client(transport=transport)
        plan = client.trades_plan(historical=True, ticker="kxfed-25dec-t4.25", limit=10)
        self.assertEqual(plan.requests[0].path, "/trade-api/v2/historical/trades")
        capture = client.client.capture(plan)
        rows = client.records(capture)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["yes_price"], 75)
        self.assertEqual(rows[0]["no_price"], 25)
        self.assertEqual(rows[0]["taker_side"], "no")

    def test_capture_pages_mid_batch_error_operation_mismatch_and_invalid_args(self):
        transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "c2"}),
            HttpResponse(429, b"slow down", NOW, 60),
        ])
        client = self.make_client(transport=transport, maximum_pages=3)
        mid_fail = client.capture_pages(lambda c: client.markets_plan(status="settled", limit=1, cursor=c))
        self.assertIsInstance(mid_fail, Unavailable)
        self.assertEqual(mid_fail.reason, "rate-limited")

        # Operation mismatch across pages fails closed.
        mismatch_transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "c2"}),
            _json_response({"trades": [], "cursor": ""}),
        ])
        mismatch_client = self.make_client(
            transport=mismatch_transport,
            budget=WindowBudget(10, 60_000_000_000),
            maximum_pages=3,
        )
        mismatched = mismatch_client.capture_pages(
            lambda c: mismatch_client.markets_plan(status="settled", limit=1) if c is None else mismatch_client.trades_plan(cursor=c)
        )
        self.assertIsInstance(mismatched, Unavailable)
        self.assertEqual(mismatched.reason, "operation-mismatch")

        # Invalid max_pages / deduplicate / cursor types fail closed.
        self.assertEqual(client.capture_pages(lambda c: client.markets_plan(), max_pages=0).reason, "invalid-page-budget")
        self.assertEqual(client.capture_pages(lambda c: client.markets_plan(), max_pages=4).reason, "invalid-page-budget")
        self.assertEqual(client.capture_pages(lambda c: client.markets_plan(), max_pages=True).reason, "invalid-page-budget")
        self.assertEqual(client.capture_pages(lambda c: client.markets_plan(), deduplicate="yes").reason, "invalid-request")
        self.assertEqual(client.calibration_from_captures([], [], deduplicate="no").reason, "invalid-request")

        bad_cursor_client = self.make_client(
            transport=TransportSpy(_json_response({"markets": [], "cursor": 123})),
            budget=WindowBudget(10, 60_000_000_000),
        )
        bad_cap = bad_cursor_client.client.capture(bad_cursor_client.markets_plan())
        self.assertEqual(bad_cursor_client.page(bad_cap).reason, "invalid-response")

    def test_calibration_from_captures_refuses_incomplete_invalid_unavailable_and_budgets(self):
        transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "more-1"}),
            _json_response({"markets": [{"ticker": "B", "status": "finalized", "result": "no"}], "cursor": ""}),
            _json_response({
                "trades": [
                    {
                        "trade_id": "t-1",
                        "ticker": "A",
                        "yes_price_dollars": "0.6000",
                        "no_price_dollars": "0.4000",
                        "taker_outcome_side": "yes",
                    }
                ],
                "cursor": "",
            }),
        ])
        client = self.make_client(transport=transport, maximum_pages=2, maximum_rows=2)
        mkt_p1 = client.client.capture(client.markets_plan(status="settled", limit=1))
        mkt_p2 = client.client.capture(client.markets_plan(status="settled", limit=1, cursor="more-1"))
        trd_p1 = client.client.capture(client.trades_plan(limit=10))

        # Truncated single capture refused by default (no silent truncation).
        truncated = client.calibration_from_captures([mkt_p1], [trd_p1])
        self.assertIsInstance(truncated, Unavailable)
        self.assertEqual(truncated.reason, "unsupported-pagination")

        # Explicit allow_incomplete=True opts in to calibrating the bounded subset.
        partial_report = client.calibration_from_captures([mkt_p1], [trd_p1], allow_incomplete=True)
        self.assertEqual(partial_report.total_trades, 2)

        # Full two-page stream whose final page is complete succeeds without allow_incomplete.
        full_report = client.calibration_from_captures([mkt_p1, mkt_p2], [trd_p1])
        self.assertEqual(full_report.total_trades, 2)

        # Non-boolean allow_incomplete and non-iterable streams fail closed.
        self.assertEqual(client.calibration_from_captures([mkt_p2], [trd_p1], allow_incomplete=1).reason, "invalid-request")
        self.assertEqual(client.calibration_from_captures("not-captures", []).reason, "invalid-request")
        self.assertEqual(client.calibration_from_captures([], "not-captures").reason, "invalid-request")

        # Unchecked Unavailable and non-ProviderCapture elements fail closed without AttributeError.
        unavail = Unavailable("rate-limited", "kalshi", "cooldown")
        self.assertEqual(client.calibration_from_captures([unavail], []).reason, "rate-limited")
        self.assertEqual(client.calibration_from_captures([mkt_p2], [unavail]).reason, "rate-limited")
        self.assertEqual(client.calibration_from_captures([None], []).reason, "invalid-response")
        self.assertEqual(client.calibration_from_captures([mkt_p2], [object()]).reason, "invalid-response")

        # Capture count cap (maximum_pages=2) refuses 3 captures even if rows are small.
        self.assertEqual(client.calibration_from_captures([mkt_p2, mkt_p2, mkt_p2], []).reason, "page-budget")

        # Row budget exhaustion across captures (maximum_rows=2) fails closed.
        row_tight = self.make_client(transport=transport, maximum_pages=5, maximum_rows=1)
        self.assertEqual(row_tight.calibration_from_captures([mkt_p1, mkt_p2], []).reason, "row-budget")

        # Tampered normalized_json and revoked rights fail closed inside calibration_from_captures.
        tampered_norm = replace(mkt_p2, normalized_json=b"{}")
        self.assertEqual(client.calibration_from_captures([tampered_norm], [trd_p1]).reason, "invalid-response")
        self.rights.denied.add("kalshi")
        self.assertEqual(client.calibration_from_captures([mkt_p2], [trd_p1]).reason, "invalid-response")

    def test_capture_pages_pre_transport_guards_cursor_echo_and_trade_dedup(self):
        # Pre-transport guard refuses cutoff_plan without touching transport or budget.
        unused_transport = SequenceTransport([])
        client = self.make_client(transport=unused_transport, maximum_pages=3)
        non_paged = client.capture_pages(lambda c: client.cutoff_plan())
        self.assertEqual(non_paged.reason, "operation-mismatch")
        self.assertEqual(unused_transport.calls, [])

        # Planner raising an exception fails closed without propagating.
        def boom(_cursor):
            raise RuntimeError("planner bug")

        self.assertEqual(client.capture_pages(boom).reason, "invalid-request")
        self.assertEqual(client.capture_pages(lambda _c: "not-a-plan").reason, "invalid-request")

        # Missing cursor forwarding fails closed BEFORE making a second transport call.
        no_fwd_transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "c2"}),
        ])
        no_fwd_client = self.make_client(transport=no_fwd_transport, budget=WindowBudget(10, 60_000_000_000), maximum_pages=3)
        not_fwd = no_fwd_client.capture_pages(lambda _c: no_fwd_client.markets_plan(status="settled", limit=1))
        self.assertEqual(not_fwd.reason, "cursor-not-forwarded")
        self.assertEqual(len(no_fwd_transport.calls), 1)

        # Immediate cursor echo on page 0 when resuming from an initial cursor is detected even at max_pages=1.
        echo_transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "resume-cur"}),
        ])
        echo_client = self.make_client(transport=echo_transport, budget=WindowBudget(10, 60_000_000_000), maximum_pages=3)
        echoed = echo_client.capture_pages(
            lambda c: echo_client.markets_plan(status="settled", limit=1, cursor=c or "resume-cur"),
            max_pages=1,
        )
        self.assertEqual(echoed.reason, "pagination-cursor-loop")

        # Multi-page trade deduplication (keeps rows without trade_id, deduplicates matching trade_id),
        # plus deduplicate=False and max_pages < config.maximum_pages.
        trade_transport = SequenceTransport([
            _json_response({
                "trades": [
                    {"trade_id": "t-1", "ticker": "A", "yes_price_dollars": "0.60", "no_price_dollars": "0.40", "taker_outcome_side": "yes"},
                    {"ticker": "A", "yes_price_dollars": "0.50", "no_price_dollars": "0.50", "taker_outcome_side": "no"},
                ],
                "cursor": "tc2",
            }),
            _json_response({
                "trades": [
                    {"trade_id": "t-1", "ticker": "A", "yes_price_dollars": "0.60", "no_price_dollars": "0.40", "taker_outcome_side": "yes"},
                    {"ticker": "A", "yes_price_dollars": "0.50", "no_price_dollars": "0.50", "taker_outcome_side": "no"},
                ],
                "cursor": "",
            }),
        ])
        trade_client = self.make_client(transport=trade_transport, budget=WindowBudget(10, 60_000_000_000), maximum_pages=5)
        dedup_batch = trade_client.capture_pages(lambda c: trade_client.trades_plan(limit=2, cursor=c), max_pages=2)
        self.assertIsInstance(dedup_batch, KalshiBatch)
        self.assertTrue(dedup_batch.complete)
        self.assertEqual(len(dedup_batch.rows), 3)  # t-1 once + both unkeyed rows

        raw_transport = SequenceTransport([
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": "m2"}),
            _json_response({"markets": [{"ticker": "A", "status": "finalized", "result": "yes"}], "cursor": ""}),
        ])
        raw_client = self.make_client(transport=raw_transport, budget=WindowBudget(10, 60_000_000_000), maximum_pages=5)
        raw_batch = raw_client.capture_pages(
            lambda c: raw_client.markets_plan(status="settled", limit=1, cursor=c),
            max_pages=2,
            deduplicate=False,
        )
        self.assertEqual(len(raw_batch.rows), 2)

    def test_cutoff_errors_ticker_query_bound_subcent_conflict_and_boundary_prices(self):
        # Oversized joined tickers (> 500 chars) returns consistent invalid-request.
        client = self.make_client()
        long_tickers = [f"KXVERYLONGTICKERNAME-{i:02d}" for i in range(30)]
        self.assertEqual(client.markets_plan(tickers=long_tickers).reason, "invalid-request")

        # historical-cutoff with invalid/missing timestamp and page() on cutoff both fail closed.
        bad_cutoff_client = self.make_client(
            transport=TransportSpy(_json_response({"market_settled_ts": "not-a-timestamp"})),
            budget=WindowBudget(10, 60_000_000_000),
        )
        bad_cutoff_cap = bad_cutoff_client.client.capture(bad_cutoff_client.cutoff_plan())
        self.assertEqual(bad_cutoff_client.records(bad_cutoff_cap).reason, "invalid-response")
        self.assertEqual(bad_cutoff_client.page(bad_cutoff_cap).reason, "invalid-response")

        # Sub-cent yes_price_dollars conflicting with rounded legacy yes_price fails closed.
        with self.assertRaises(BoundaryError):
            normalize_trade_row({
                "ticker": "A",
                "yes_price_dollars": "0.5650",
                "yes_price": 56,
                "no_price_dollars": "0.4350",
                "taker_outcome_side": "yes",
            })

        # Boundary 0/100 cent trades normalize cleanly and count as out_of_range_positions in kalshi_calibration.
        edge_row = normalize_trade_row({
            "ticker": "A",
            "yes_price_dollars": "0.0000",
            "no_price_dollars": "1.0000",
            "taker_outcome_side": "yes",
        })
        self.assertEqual((edge_row["yes_price"], edge_row["no_price"]), (0, 100))
        report = kalshi_calibration([{"ticker": "A", "status": "finalized", "result": "yes"}], [edge_row])
        self.assertEqual((report.available, report.total_trades, report.out_of_range_positions), (False, 0, 2))
