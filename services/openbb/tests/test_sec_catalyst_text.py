"""Text rules of sec-equity-catalysts and sec-forensic-filings on wording from real EDGAR filings."""

from __future__ import annotations

import io
import json
from datetime import date
from typing import Any

import pytest

from vertex_openbb import cli
from vertex_openbb.jobs import sec_catalysts
from vertex_openbb.jobs.sec_catalyst_text import (
    is_debt_only,
    is_ipo,
    is_spac,
    parse_lockup_days,
    parse_offering_amount_usd,
    parse_shares_offered,
)
from vertex_openbb.jobs.sec_catalysts import classify_catalyst_filing, main_tickers, parse_efts_ipo_hits
from vertex_openbb.jobs.sec_forensic import count_red_flags, extract_forensic_sections
from vertex_openbb.upstream import Upstream, UpstreamError

IPO_COVER = (
    "PROSPECTUS 25,000,000 Shares Common Stock This is an initial public offering of shares of common stock of "
    "Example Bio, Inc. Prior to this offering, there has been no public market for our common stock. "
    "Per Share Total Initial public offering price $16.00 $400,000,000 Underwriting discounts $1.12 $28,000,000 "
)
SPAC_COVER = (
    "PROSPECTUS $250,000,000 Example Acquisition Corp 25,000,000 Units Example Acquisition Corp is a blank check "
    "company formed for the purpose of effecting an initial business combination. This is an initial public offering "
    "of our securities. We may withdraw up to $100,000 of interest to pay dissolution expenses. "
)
RULE_701 = (
    "Rule 701 also requires holders to wait until 90 days after the date of this prospectus before selling those "
    "shares under Rule 701, subject to the expiration of the lock-up agreements described below. "
)
LOCKUP_180 = (
    "Our directors, officers and holders have entered into lock-up agreements with the underwriters under which they "
    "may not, for a period of 180 days after the date of this prospectus, sell any shares. "
)
FOUNDER_LOCKUP = (
    "The founder shares are subject to a lock-up: if the price of our Class A ordinary shares exceeds $12.00 for any "
    "20 trading days within any 30-trading day period commencing at least 150 days after our initial business "
    "combination, the founder shares will be released from the lock-up. "
)


def _classify(form: str, text: str) -> dict[str, Any] | None:
    return classify_catalyst_filing(
        accession_number="0001999999-26-000010",
        cik=1999999,
        company_name="Example Inc.",
        filed_on="2026-06-18",
        form_type=form,
        source_url="https://www.sec.gov/Archives/edgar/data/1999999/000199999926000010/x.htm",
        symbol="EXMP",
        doc_text=text,
    )


@pytest.mark.parametrize(
    ("text", "days"),
    [
        # The Rule 701 wait comes first in the text and is not the lockup.
        (RULE_701 + LOCKUP_180, 180),
        (RULE_701, None),
        (FOUNDER_LOCKUP, None),
        ("Upon expiration of the 160-day lock-up period, about 43.1 million shares can be sold.", 160),
        ("Subject to the lock-up agreements, shares can be sold beginning 181 days after the date of this prospectus.", 180),
        ("Lock-Up Agreements: holders agreed not to sell for a period of six (6) months from the date of this prospectus.", 183),
        (
            "The underwriters have an option for a period of 30 days from the date of this prospectus to purchase "
            "additional shares. We agreed to lock-up terms.",
            None,
        ),
        ("We will not sell shares for 90 days after the date of this prospectus, and our holders will not sell shares "
         "for 180 days after the date of this prospectus.", 180),
        ("The lock-up lasts 12 days after pricing and 2000 days after the offering.", None),
    ],
)
def test_lockup_window_runs_from_the_offering(text: str, days: int | None) -> None:
    assert parse_lockup_days(text) == days


def test_cover_kind_amount_and_shares() -> None:
    assert is_ipo(IPO_COVER) and not is_spac(IPO_COVER)
    assert parse_offering_amount_usd(IPO_COVER) == 400_000_000.0
    assert parse_shares_offered(IPO_COVER) == 25_000_000.0

    assert is_ipo(SPAC_COVER) and is_spac(SPAC_COVER)
    assert parse_offering_amount_usd(SPAC_COVER) == 250_000_000.0  # not the $100,000 of expenses
    assert parse_shares_offered(SPAC_COVER) == 25_000_000.0

    # Warrants without a market do not make an offering an IPO.
    assert not is_ipo("There is no established public trading market for the pre-funded warrants.")
    # Market sizes and revenue are not the offering.
    assert parse_offering_amount_usd("We target a $613 billion market and had revenue of $15.2 billion.") is None


@pytest.mark.parametrize(
    "text",
    [
        "Our authorized capital stock consists of 3,000,000,000 shares of our Class A common stock.",
        "As of June 1 there were 88,000,000 shares of common stock outstanding.",
        "Through this date we have sold 114,672 shares of common stock.",
        "$5,228,226 Shares of Common Stock",
        "Registration Nos. 333-299633 and 333-300148 Class A Common Stock",
        "500 shares of common stock",
    ],
)
def test_counts_that_are_not_offered_shares(text: str) -> None:
    assert parse_shares_offered(text) is None


def test_debt_offerings_give_no_dilution_row() -> None:
    notes = "PROSPECTUS SUPPLEMENT Example Inc. $750,000,000 FLOATING RATE NOTES DUE 2029 $3,500,000,000 4.600% NOTES DUE 2029"
    shelf = "PROSPECTUS We may offer and sell debt securities from time to time."
    convertible = "PROSPECTUS SUPPLEMENT $500,000,000 1.25% Convertible Senior Notes due 2031"
    assert is_debt_only(notes) and is_debt_only(shelf) and not is_debt_only(convertible)
    assert _classify("424B5", notes) is None
    assert _classify("S-3ASR", shelf) is None
    row = _classify("424B5", convertible)
    assert row is not None and row["catalystKind"] == "secondary_offering"


def test_ipo_spac_and_follow_on_rows() -> None:
    ipo = _classify("424B4", IPO_COVER + RULE_701 + LOCKUP_180)
    assert ipo is not None
    assert (ipo["catalystKind"], ipo["lockupDays"], ipo["lockupBasis"], ipo["eventDate"]) == (
        "ipo_lockup_expiry", 180, "explicit_prospectus", "2026-12-15",
    )

    # A SPAC founder lockup has no date before the business combination: undated, never "assumed".
    spac = _classify("424B4", SPAC_COVER + FOUNDER_LOCKUP)
    assert spac is not None
    assert (spac["catalystKind"], spac["lockupDays"], spac["lockupBasis"], spac["eventDate"]) == (
        "ipo_lockup_expiry", None, None, None,
    )

    follow_on = _classify("424B4", "PROSPECTUS 10,000,000 Shares Common Stock listed on Nasdaq. " + LOCKUP_180)
    assert follow_on is not None
    assert (follow_on["catalystKind"], follow_on["lockupDays"], follow_on["eventDate"]) == (
        "secondary_offering", 180, "2026-06-18",
    )
    assert "180-day lockup" in follow_on["summary"]

    pending = _classify("S-1", IPO_COVER)
    assert pending is not None and pending["eventDate"] is None and "lockup pending" in pending["summary"]
    dated = _classify("S-1/A", IPO_COVER + LOCKUP_180)
    assert dated is not None and dated["eventDate"] is None and dated["lockupDays"] == 180
    resale = _classify("S-1", "PROSPECTUS The selling stockholders may resell 2,000,000 shares of common stock.")
    assert resale is not None and resale["catalystKind"] == "resale_registration"


def test_atm_is_read_from_the_headline_only() -> None:
    atm = _classify(
        "424B5",
        "Up to $75,000,000 Common Stock We have entered into an equity distribution agreement. "
        + "x " * 1_300
        + "We are offering 87,719,298 shares of common stock if sold at $1.14.",
    )
    assert atm is not None
    assert (atm["catalystKind"], atm["offeringAmountUsd"], atm["sharesOffered"]) == ("atm_offering", 75_000_000.0, None)
    # A parallel ATM program lower on the cover does not turn this sale into an ATM.
    sale = _classify(
        "424B5",
        "167,500,000 Series A Depositary Shares of Example Inc. " + "x " * 1_300
        + "In parallel, up to $40,000,000,000 of common stock under an equity distribution agreement.",
    )
    assert sale is not None
    assert (sale["catalystKind"], sale["offeringAmountUsd"], sale["sharesOffered"]) == (
        "secondary_offering", None, 167_500_000.0,
    )


def _hit(number: int, *, file_type: str = "424B4") -> dict[str, Any]:
    accession = f"0001888888-26-{number:06d}"
    return {
        "_id": f"{accession}:ipo.htm",
        "_source": {
            "adsh": accession,
            "form": "424B4",
            "file_type": file_type,
            "file_date": "2026-09-15" if number % 2 else "2026-10-15",
            "ciks": ["0001888888"],
            "display_names": ["ALPHA CLOUD INC  (ALPH)  (CIK 0001888888)"],
        },
    }


def _page(hits: list[dict[str, Any]]) -> str:
    return json.dumps({"hits": {"hits": hits}})


def test_efts_skips_exhibits() -> None:
    hits = parse_efts_ipo_hits(_page([_hit(1, file_type="EX-1.1"), _hit(2)]), {}, "2026-01-01")
    assert [hit["accessionNumber"] for hit in hits] == ["0001888888-26-000002"]
    assert parse_efts_ipo_hits("[]", {}, "2026-01-01") == []


def test_spac_rows_carry_the_share_ticker() -> None:
    assert main_tickers({"OSPRU": 7, "OSPR": 7, "OSPRW": 7, "ALPH": 8}) == {7: "OSPR", 8: "ALPH"}
    hit = _hit(1)
    hit["_source"]["display_names"] = ["Osprey Corp. III  (OSPR, OSPRU, VII-UN)  (CIK 0001888888)"]
    parsed = parse_efts_ipo_hits(_page([hit]), {}, "2026-01-01")[0]
    assert (parsed["symbol"], parsed["companyName"]) == ("OSPR", "Osprey Corp. III")


class _EftsUp(Upstream):
    """Two EFTS pages; the first request of each page fails with `failures` server errors."""

    def __init__(self, message: str = "HTTP 500 from efts", failures: int = 2) -> None:
        super().__init__()
        self.message = message
        self.failures = failures
        self.efts_calls: list[str] = []

    async def http_text(self, url: str, headers: Any = None, *, max_bytes: int | None = None) -> str | None:
        if "company_tickers" in url:
            return json.dumps({"0": {"cik_str": 1888888, "ticker": "ALPH", "title": "Alpha"}})
        if "submissions" in url:
            return json.dumps({"name": "Alpha", "filings": {"recent": {}}})
        if "efts" in url:
            self.efts_calls.append(url)
            if self.efts_calls.count(url) <= self.failures:
                raise UpstreamError("error", self.message)
            return _page([_hit(n) for n in ([101] if "&from=100" in url else range(1, 101))])
        return f"<p>{IPO_COVER}</p><p>{LOCKUP_180}</p>"


def _run(up: Upstream) -> dict[str, Any]:
    out = io.StringIO()
    rc = cli.run(
        ["sec-equity-catalysts"],
        env={"VERTEX_RESEARCH_CONTACT_EMAIL": "research@example.test", "OPENBB_STOCK_UNIVERSE": "ALPH"},
        up=up,
        stdout=out,
        stderr=io.StringIO(),
        today=date(2026, 12, 22),
    )
    assert rc == cli.EXIT_OK
    return json.loads(out.getvalue())


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sec_catalysts, "_EFTS_RETRY_DELAY_S", 0.0)


def test_efts_reads_every_page_newest_first_and_survives_server_errors() -> None:
    up = _EftsUp()
    doc = _run(up)
    rows = doc["tables"][0]["rows"]
    assert len(rows) == 101 and doc["warnings"] == []
    assert {row["catalystKind"] for row in rows} == {"ipo_lockup_expiry"}
    assert len(up.efts_calls) == 6  # two pages, two failures each
    assert "startdt=2026-06-05" in up.efts_calls[0]


@pytest.mark.parametrize(("message", "calls"), [("HTTP 500 from efts", 4), ("HTTP 429 from efts", 1)])
def test_efts_gives_up_with_a_warning(message: str, calls: int) -> None:
    up = _EftsUp(message, failures=99)
    doc = _run(up)
    assert doc["tables"][0]["rows"] == []
    assert any(message in warning for warning in doc["warnings"])
    assert len(up.efts_calls) == calls


def test_efts_empty_first_page_is_a_failure() -> None:
    class EmptyUp(_EftsUp):
        async def http_text(self, url: str, headers: Any = None, *, max_bytes: int | None = None) -> str | None:
            return None if "efts" in url else await super().http_text(url, headers, max_bytes=max_bytes)

    assert any("empty SEC EFTS response" in warning for warning in _run(EmptyUp())["warnings"])


def test_material_weakness_counts_stated_weaknesses_only() -> None:
    boilerplate = (
        "Our audit included assessing the risk that a material weakness exists. "
        "If we identify a material weakness in the future, our stock price may fall. "
        "Management did not identify any material weakness."
    )
    assert count_red_flags(boilerplate)["materialWeaknessHits"] == 0
    stated = (
        "We identified a material weakness in our controls over revenue. "
        "Our disclosure controls and procedures were not effective because of the material weaknesses described below."
    )
    assert count_red_flags(stated)["materialWeaknessHits"] == 3


def test_auditor_controls_stops_at_the_auditor_signature() -> None:
    report = "Report of Independent Registered Public Accounting Firm\nOpinion text.\nWe have served as the Company's auditor since 2013."
    notes = "\n".join(["Notes to the financial statements about leases."] * 200)
    item_9a = "Item 9A. Controls and Procedures\nOur controls were effective.\nItem 9B. Other Information\nNone."
    controls = extract_forensic_sections("\n".join([report, notes, item_9a]), "10-K")["auditor_controls"]
    assert "Our controls were effective." in controls and "auditor since 2013" in controls
    assert "Notes to the financial statements" not in controls
    # Without the closing line the report is left out; Item 9A stays.
    unsigned = "\n".join(["Report of Independent Registered Public Accounting Firm", notes, item_9a])
    assert extract_forensic_sections(unsigned, "10-K")["auditor_controls"].startswith("Item 9A.")
