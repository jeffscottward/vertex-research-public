"""Unit tests for the free EDGAR & Fed catalyst OpenBB collectors.

Covers:
- fed-fomc-text (FOMC statement text, target range fractions, SEP dot-plot HTML tables)
- sec-forensic-filings (10-K/10-Q section extraction, 8 forensic red-flag regexes, fallback scan)
- sec-equity-catalysts (424B4 IPO lockup explicit/assumed-180d, S-1, S-3, 424B5 ATM/secondary/resale, EFTS)
"""

from __future__ import annotations

import io
import json
from datetime import date

import pytest

from vertex_openbb import cli
from vertex_openbb.jobs.fomc_text import (
    parse_fomc_calendar_links,
    parse_fomc_statement,
    parse_fomc_target_rate,
    parse_sep_projection_table,
)
from vertex_openbb.jobs.sec_catalysts import (
    classify_catalyst_filing,
    parse_efts_ipo_hits,
    pick_catalyst_filings,
)
from vertex_openbb.jobs.sec_catalyst_text import (
    parse_lockup_days,
    parse_offering_amount_usd,
    parse_shares_offered,
)
from vertex_openbb.jobs.sec_forensic import (
    count_red_flags,
    extract_forensic_sections,
    parse_forensic_filing,
    pick_recent_10k_10q,
    strip_html_to_text,
)
from vertex_openbb.upstream import Upstream, UpstreamError


def test_parse_fomc_target_rate_variants() -> None:
    assert parse_fomc_target_rate(
        "The Committee decided to maintain the target range for the federal funds rate at 4-1/4 to 4-1/2 percent."
    ) == (4.25, 4.5)
    assert parse_fomc_target_rate(
        "lower the target range for the federal funds rate to 0 to 1/4 percent."
    ) == (0.0, 0.25)
    assert parse_fomc_target_rate(
        "raise the target range for the federal funds rate to 5 to 5 1/4 percent."
    ) == (5.0, 5.25)
    # Real wording of moves (2025-09-17, 2026-12-09) and of holds with the non-breaking hyphen U+2011.
    assert parse_fomc_target_rate(
        "the Committee decided to lower the target range for the federal funds rate by 1/4 percentage point to 4 to 4\u20111/4 percent."
    ) == (4.0, 4.25)
    assert parse_fomc_target_rate(
        "raise the target range for the federal funds rate by 1/4 of a percentage point, to 4 to 4-1/4 percent."
    ) == (4.0, 4.25)
    assert parse_fomc_target_rate(
        "maintain the target range for the federal funds rate at 3\u20111/2 to 3\u20113/4 percent."
    ) == (3.5, 3.75)
    assert parse_fomc_target_rate(
        "maintain the target range for the federal funds rate at 3.50 to 3.75 percent."
    ) == (3.5, 3.75)
    # Inverted or missing returns (None, None)
    assert parse_fomc_target_rate(
        "target range for the federal funds rate at 5 to 4 percent."
    ) == (None, None)
    assert parse_fomc_target_rate("No rate sentence here.") == (None, None)


def test_parse_fomc_calendar_links_and_statement() -> None:
    html = """
    <a href="/newsevents/pressreleases/monetary20240131a.htm">Old</a>
    <a href="/newsevents/pressreleases/monetary20261216a.htm">New</a>
    <a href="/monetarypolicy/fomcprojtabl20240320.htm">Old SEP</a>
    <a href="/monetarypolicy/fomcprojtabl20261216.htm">New SEP</a>
    """
    stmts, seps = parse_fomc_calendar_links(html, "2026-01-01")
    assert stmts == [("2026-12-16", "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm")]
    assert seps == [("2026-12-16", "https://www.federalreserve.gov/monetarypolicy/fomcprojtabl20261216.htm")]

    stmt_html = """<html><head><title>Federal Reserve Board - Federal Reserve issues FOMC statement</title></head><body>
    <script>ignored()</script>
    <div id="article"><p>Activity expanded solidly.\x00</p><p>Target range for the federal funds rate at 4-1/2 to 4-3/4 percent.</p></div>
    </body></html>"""
    rows = parse_fomc_statement(stmt_html, "2026-12-16", stmts[0][1])
    assert len(rows) == 1
    assert rows[0]["targetRateLow"] == 4.5
    assert rows[0]["targetRateHigh"] == 4.75
    assert "\x00" not in rows[0]["bodyText"]
    assert len(rows[0]["bodySha256"]) == 64


def test_parse_sep_projection_table_skips_prior_projections() -> None:
    html = """<table>
    <tr><th>Variable</th><th colspan="3">Median</th><th colspan="3">Range</th></tr>
    <tr><th></th><th>2026</th><th>2027</th><th>Longer run</th><th>2026</th><th>2027</th><th>Longer run</th></tr>
    <tr><td>Federal funds rate</td><td>4.4</td><td>3.9</td><td>3.1</td><td>3.9-4.9</td><td>3.4-4.4</td><td>2.6-3.9</td></tr>
    <tr><td>September projection</td><td>4.1</td><td>3.4</td><td>3.0</td><td>3.6-4.6</td><td>2.9-4.1</td><td>2.5-3.8</td></tr>
    <tr><td>Core PCE inflation</td><td>2.7</td><td>2.3</td><td></td><td>2.5-3.1</td><td>2.1-2.7</td><td></td></tr>
    </table>"""
    rows = parse_sep_projection_table(
        html, "2026-12-16", "https://www.federalreserve.gov/monetarypolicy/fomcprojtabl20261216.htm"
    )
    by_key = {(r["variable"], r["horizon"]): r for r in rows}
    assert by_key[("fed_funds_rate", "2026")]["median"] == 4.4
    assert by_key[("fed_funds_rate", "2026")]["rangeLow"] == 3.9
    assert by_key[("fed_funds_rate", "2026")]["rangeHigh"] == 4.9
    assert by_key[("fed_funds_rate", "longer_run")]["median"] == 3.1
    assert ("core_pce_inflation", "2026") in by_key
    assert ("core_pce_inflation", "longer_run") not in by_key


def test_sec_forensic_10q_and_red_flag_fallback() -> None:
    html = """<html><body>
    <ix:hidden>should not appear</ix:hidden>
    <p>Item 1A. Risk Factors</p>
    <p>There is substantial doubt about our ability to continue as a going concern following a covenant breach.</p>
    <p>Item 2. Unregistered Sales</p>
    <p>Item 2. Management's Discussion and Analysis</p>
    <p>Liquidity deteriorated after receiving a subpoena from the SEC and entering a forbearance agreement.</p>
    <p>Item 3. Quantitative and Qualitative Disclosures</p>
    <p>We also disclosed a restatement of previously issued financial statements and dismissed our independent registered public accounting firm.</p>
    </body></html>"""
    plain = strip_html_to_text(html)
    assert "should not appear" not in plain
    sections = extract_forensic_sections(plain, "10-Q")
    assert "risk_factors" in sections
    assert "mda" in sections
    # Fallback scan picks up restatement / going-concern lines when Item 4 heading is absent
    assert "auditor_controls" in sections

    all_hits = count_red_flags(plain)
    assert all_hits["goingConcernHits"] >= 1
    assert all_hits["liquidityStressHits"] >= 2
    assert all_hits["secInquiryHits"] >= 1
    assert all_hits["restatementHits"] >= 1
    assert all_hits["auditorChangeHits"] >= 1

    filing = {
        "accessionNumber": "0000111111-26-000005",
        "filedOn": "2026-11-10",
        "formType": "10-Q",
        "primaryDocument": "q3.htm",
        "reportDate": "2026-09-30",
    }
    rows = parse_forensic_filing(
        "TEST",
        111111,
        filing,
        html,
        "https://www.sec.gov/Archives/edgar/data/111111/000011111126000005/q3.htm",
    )
    assert {r["sectionKey"] for r in rows} == {"risk_factors", "mda", "auditor_controls"}


def test_pick_recent_10k_10q_bounds_per_form() -> None:
    payload = json.dumps({
        "filings": {
            "recent": {
                "form": ["8-K", "10-Q", "10-Q", "10-Q", "10-K"],
                "accessionNumber": [
                    "0000111111-26-000001",
                    "0000111111-26-000002",
                    "0000111111-26-000003",
                    "0000111111-26-000004",
                    "0000111111-26-000005",
                ],
                "filingDate": ["2026-11-01", "2026-11-02", "2026-08-02", "2026-05-02", "2026-02-20"],
                "reportDate": ["2026-10-31", "2026-09-30", "2026-06-30", "2026-03-31", "2025-12-31"],
                "primaryDocument": ["a.htm", "b.htm", "c.htm", "d.htm", "e.htm"],
            }
        }
    })
    picked = pick_recent_10k_10q(payload, "2026-01-01", max_per_form=2)
    assert [p["formType"] for p in picked] == ["10-Q", "10-Q", "10-K"]


def test_sec_catalysts_parsing_and_efts() -> None:
    assert parse_lockup_days("Our officers agreed to a lock-up period of 90 calendar days after pricing.") == 90
    assert parse_lockup_days("Restricted for 180 days after the date of this prospectus under the lockup agreement.") == 180
    assert parse_lockup_days("Only 5 days notice.") is None
    assert parse_offering_amount_usd("Up to $1.25 billion of common stock") == 1_250_000_000.0
    assert parse_shares_offered("Offering of 8,500,000 shares of common stock") == 8_500_000.0

    # Assumed 180d fallback on IPO 424B4 without explicit day count
    assumed = classify_catalyst_filing(
        accession_number="0001999999-26-000010",
        cik=1999999,
        company_name="NewCo Holdings",
        filed_on="2026-07-01",
        form_type="424B4",
        source_url="https://www.sec.gov/Archives/edgar/data/1999999/000199999926000010/ipo.htm",
        symbol="NEWC",
        doc_text="This is our initial public offering of 5,000,000 shares of common stock through underwriters.",
    )
    assert assumed is not None
    assert assumed["catalystKind"] == "ipo_lockup_expiry"
    assert assumed["lockupDays"] == 180
    assert assumed["lockupBasis"] == "assumed_180d"
    assert assumed["eventDate"] == "2026-12-28"

    # Resale S-3
    resale = classify_catalyst_filing(
        accession_number="0001999999-26-000011",
        cik=1999999,
        company_name="NewCo Holdings",
        filed_on="2026-10-01",
        form_type="S-3",
        source_url="https://www.sec.gov/Archives/edgar/data/1999999/000199999926000011/s3.htm",
        symbol="NEWC",
        doc_text="Registration for resale by selling stockholders of 2,000,000 shares of common stock.",
    )
    assert resale is not None
    assert resale["catalystKind"] == "resale_registration"
    assert resale["lockupDays"] is None
    assert resale["lockupBasis"] is None

    # EFTS hits parsing
    efts_payload = json.dumps({
        "hits": {
            "hits": [
                {
                    "_id": "0001888888-26-000001:ipo424b4.htm",
                    "_source": {
                        "adsh": "0001888888-26-000001",
                        "form": "424B4",
                        "file_date": "2026-09-15",
                        "ciks": ["0001888888"],
                        "display_names": ["ALPHA CLOUD INC (ALPH) (CIK 0001888888)"],
                    },
                }
            ]
        }
    })
    hits = parse_efts_ipo_hits(efts_payload, {}, "2026-01-01")
    assert len(hits) == 1
    assert hits[0]["symbol"] == "ALPH"
    assert hits[0]["companyName"] == "ALPHA CLOUD INC"
    assert hits[0]["primaryDocument"] == "ipo424b4.htm"

    sub_name, sub_filings = pick_catalyst_filings(
        json.dumps({
            "name": "NewCo Holdings",
            "filings": {
                "recent": {
                    "form": ["10-K", "S-3ASR", "424B5"],
                    "accessionNumber": [
                        "0001999999-26-000001",
                        "0001999999-26-000002",
                        "0001999999-26-000003",
                    ],
                    "filingDate": ["2026-10-01", "2026-10-10", "2026-11-05"],
                    "primaryDocument": ["k.htm", "s3.htm", "atm.htm"],
                }
            },
        }),
        "2026-01-01",
    )
    assert sub_name == "NewCo Holdings"
    assert [f["formType"] for f in sub_filings] == ["S-3ASR", "424B5"]


def test_fed_fomc_text_rejects_symbols_and_handles_upstream_failure() -> None:
    class FailingUp(Upstream):
        async def http_text(self, url: str, *, headers=None, timeout=None, max_bytes=None) -> str | None:
            raise UpstreamError("error", "boom")

    err = io.StringIO()
    rc_args = cli.run(["fed-fomc-text", "--symbols", "AAPL"], up=FailingUp(), stdout=io.StringIO(), stderr=err, today=date(2026, 12, 22))
    assert rc_args == cli.EXIT_ARGS

    rc_fail = cli.run(["fed-fomc-text"], up=FailingUp(), stdout=io.StringIO(), stderr=io.StringIO(), today=date(2026, 12, 22))
    assert rc_fail == cli.EXIT_UPSTREAM


@pytest.mark.parametrize("job", ["sec-forensic-filings", "sec-equity-catalysts"])
def test_sec_catalyst_jobs_require_contact_email(job: str) -> None:
    rc = cli.run([job, "--symbols", "AAPL"], env={}, stdout=io.StringIO(), stderr=io.StringIO(), today=date(2026, 12, 22))
    assert rc == cli.EXIT_ARGS


def test_fomc_rowspan_header_alignment_and_void_tag_article_depth() -> None:
    sep_html = '''<table>
    <tr><th rowspan="2">Variable</th><th colspan="3">Median</th><th colspan="3">Range</th></tr>
    <tr><th>2026</th><th>2027</th><th>Longer run</th><th>2026</th><th>2027</th><th>Longer run</th></tr>
    <tr><td>Federal funds rate</td><td>4.4</td><td>3.9</td><td>3.1</td><td>3.9-4.9</td><td>3.4-4.4</td><td>2.6-3.9</td></tr>
    </table>'''
    rows = parse_sep_projection_table(
        sep_html, "2026-12-16", "https://www.federalreserve.gov/monetarypolicy/fomcprojtabl20261216.htm"
    )
    by_h = {r["horizon"]: (r["median"], r["rangeLow"], r["rangeHigh"]) for r in rows}
    assert by_h == {
        "2026": (4.4, 3.9, 4.9),
        "2027": (3.9, 3.4, 4.4),
        "longer_run": (3.1, 2.6, 3.9),
    }

    # Void tags (<br>, <hr>, <img>) inside #article must not leak depth to trailing sidebar
    stmt_html = '''<html><body>
    <div id="article"><p>Main FOMC statement text.<br><hr><img src="x.png"></p></div>
    <div id="sidebar"><p>Related press releases and sidebar links should be excluded.</p></div>
    </body></html>'''
    stmt_rows = parse_fomc_statement(
        stmt_html, "2026-12-16", "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm"
    )
    assert len(stmt_rows) == 1
    assert "Main FOMC statement text." in stmt_rows[0]["bodyText"]
    assert "sidebar links" not in stmt_rows[0]["bodyText"]


def test_sec_forensic_ignores_in_body_cross_references_and_unsafe_doc_paths() -> None:
    text = "\n".join([
        "Item 1A. Risk Factors",
        "True risk factor paragraph discussing supply chain and competition risks.",
        "Item 1B. Unresolved Staff Comments",
        "None.",
        "Item 7. Management's Discussion and Analysis",
        "For additional details, please see Item 1A. Risk Factors elsewhere in this report.",
        "Revenue grew steadily across all segments." * 50,
        "Item 7A. Quantitative and Qualitative Disclosures About Market Risk",
    ])
    sections = extract_forensic_sections(text, "10-K")
    assert "True risk factor paragraph" in sections["risk_factors"]
    assert "Revenue grew steadily" not in sections["risk_factors"]

    bad_sub = json.dumps({
        "filings": {
            "recent": {
                "form": ["10-K", "10-K", "10-K"],
                "accessionNumber": [
                    "0000111111-26-000001",
                    "0000111111-26-000002",
                    "0000111111-26-000003",
                ],
                "filingDate": ["2026-11-01", "2026-11-02", "2026-11-03"],
                "reportDate": ["2026-09-30", "2026-09-30", "2026-09-30"],
                "primaryDocument": ["../../secret.htm", "bad.htm?x=1#y", "good-10k.htm"],
            }
        }
    })
    picked = pick_recent_10k_10q(bad_sub, "2026-01-01")
    assert [p["primaryDocument"] for p in picked] == ["good-10k.htm"]


def test_sec_catalysts_404_fails_1095d_lockup_and_efts_state_qualifier() -> None:
    assert parse_lockup_days("Subject to a lock-up period of 1095 calendar days.") == 1095
    efts_payload = json.dumps({
        "hits": {
            "hits": [
                {
                    "_id": "0001888888-26-000002:ipo424b4.htm",
                    "_source": {
                        "adsh": "0001888888-26-000002",
                        "form": "424B4",
                        "file_date": "2026-09-15",
                        "ciks": ["0001888888"],
                        "display_names": ["ACME CORP (DE) (ACME) (CIK 0001888888)"],
                    },
                }
            ]
        }
    })
    hits = parse_efts_ipo_hits(efts_payload, {}, "2026-01-01")
    assert len(hits) == 1
    assert hits[0]["symbol"] == "ACME"

    # HTTP 404 on document must fail the source instead of emitting a misclassified row
    class NotFoundDocUp(Upstream):
        async def http_text(self, url: str, *, headers=None, timeout=None, max_bytes=None) -> str | None:
            if "company_tickers" in url:
                return json.dumps({"0": {"cik_str": 1999999, "ticker": "EXMP", "title": "Example"}})
            if "submissions" in url:
                return json.dumps({
                    "name": "Example",
                    "filings": {
                        "recent": {
                            "form": ["424B4"],
                            "accessionNumber": ["0001999999-26-000099"],
                            "filingDate": ["2026-10-01"],
                            "primaryDocument": ["missing.htm"],
                        }
                    },
                })
            return None

    out = io.StringIO()
    rc = cli.run(
        ["sec-equity-catalysts", "--since", "2026-01-01", "--symbols", "EXMP"],
        env={"VERTEX_RESEARCH_CONTACT_EMAIL": "research@example.test"},
        up=NotFoundDocUp(),
        stdout=out,
        stderr=io.StringIO(),
        today=date(2026, 12, 22),
    )
    assert rc == cli.EXIT_OK  # submissions ok, doc failed -> partial with 0 misclassified rows
    doc = json.loads(out.getvalue())
    assert doc["tables"][0]["rows"] == []
    assert any("HTTP 404" in w for w in doc["warnings"])
