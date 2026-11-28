"""Unit tests for the five LSE data-gap OpenBB jobs (sovereign-yields, global-macro, sec-fundamentals, yahoo-dividends, ais-vessels)."""

from __future__ import annotations

import json
import pytest
from datetime import date

from conftest import TEST_CONTACT, call, error, run

from vertex_openbb.jobs.ais import parse_ais_snapshot, ship_category_of
from vertex_openbb.jobs.dividends import parse_yahoo_events
from vertex_openbb.jobs.fundamentals import parse_company_facts, parse_ticker_ciks
from vertex_openbb.jobs.sovereign import parse_ecb_csv, parse_worldbank_json
from vertex_openbb.sec_guard import CONTACT_ENV


def test_parse_ecb_csv_and_worldbank_json() -> None:
    ecb_csv = (
        "KEY,TIME_PERIOD,OBS_VALUE\n"
        "YC.B.U2,2026-09-01,3.1234567\n"
        "YC.B.U2,2026-10-01,\n"
        "YC.B.U2,2026-11-26,3.305334\n"
    )
    rows = parse_ecb_csv("EUR_AAA_10Y", ecb_csv, "2026-10-01")
    assert len(rows) == 1
    assert rows[0]["date"] == "2026-11-26"
    assert rows[0]["value"] == 3.305334
    assert rows[0]["source"] == "ecb"

    wb_json = json.dumps([
        {"page": 1},
        [
            {"countryiso3code": "USA", "date": "2025", "value": 2.45678},
            {"countryiso3code": "ZZZ", "date": "2025", "value": 9.9},
            {"countryiso3code": "DEU", "date": "2020", "value": -3.7},
            {"countryiso3code": "JPN", "date": "2025", "value": None},
        ],
    ])
    wb_rows = parse_worldbank_json("WB_GDP_GROWTH", wb_json, 2024)
    assert len(wb_rows) == 1
    assert wb_rows[0]["seriesId"] == "WB_GDP_GROWTH_USA"
    assert wb_rows[0]["date"] == "2025-12-31"
    assert wb_rows[0]["value"] == 2.4568


def test_parse_company_facts_derives_fcf_and_respects_duration_and_priority() -> None:
    tickers = parse_ticker_ciks(json.dumps({
        "0": {"cik_str": 320193, "ticker": "aapl", "title": "Apple Inc."},
        "1": {"cik_str": -1, "ticker": "BAD"},
    }))
    assert tickers == {"AAPL": 320193}

    facts = {
        "facts": {
            "us-gaap": {
                "RevenueFromContractWithCustomerExcludingAssessedTax": {
                    "units": {
                        "USD": [
                            # 10-K full-year (valid)
                            {
                                "start": "2025-09-28", "end": "2026-09-26", "val": 478834000000,
                                "fy": 2026, "fp": "FY", "form": "10-K", "filed": "2026-11-03",
                                "accn": "0000320193-26-000026",
                            },
                            # 10-Q 9-month YTD (must be rejected for 10-Q flow)
                            {
                                "start": "2025-09-28", "end": "2026-06-27", "val": 350000000000,
                                "fy": 2026, "fp": "Q3", "form": "10-Q", "filed": "2026-08-01",
                                "accn": "0000320193-26-000018",
                            },
                            # 10-Q 3-month quarter (valid)
                            {
                                "start": "2026-03-29", "end": "2026-06-27", "val": 110000000000,
                                "fy": 2026, "fp": "Q3", "form": "10-Q", "filed": "2026-08-01",
                                "accn": "0000320193-26-000018",
                            },
                        ]
                    }
                },
                "Revenues": {
                    "units": {
                        "USD": [
                            # Lower-priority tag for same FY2026 period: must NOT overwrite primary tag
                            {
                                "start": "2025-09-28", "end": "2026-09-26", "val": 1.0,
                                "fy": 2026, "fp": "FY", "form": "10-K", "filed": "2026-11-05",
                                "accn": "0000320193-26-000029",
                            },
                        ]
                    }
                },
                "NetCashProvidedByUsedInOperatingActivities": {
                    "units": {
                        "USD": [
                            {
                                "start": "2025-09-28", "end": "2026-09-26", "val": 145000000000,
                                "fy": 2026, "fp": "FY", "form": "10-K", "filed": "2026-11-03",
                                "accn": "0000320193-26-000026",
                            },
                        ]
                    }
                },
                "PaymentsToAcquirePropertyPlantAndEquipment": {
                    "units": {
                        "USD": [
                            {
                                "start": "2025-09-28", "end": "2026-09-26", "val": 9000000000,
                                "fy": 2026, "fp": "FY", "form": "10-K", "filed": "2026-11-03",
                                "accn": "0000320193-26-000026",
                            },
                        ]
                    }
                },
            }
        }
    }
    rows = parse_company_facts("AAPL", 320193, json.dumps(facts), "2026-01-01")
    by_key = {(r["periodEnd"], r["formType"], r["metric"]): r for r in rows}
    assert by_key[("2026-09-26", "10-K", "revenue")]["value"] == 478834000000.0
    assert by_key[("2026-06-27", "10-Q", "revenue")]["value"] == 110000000000.0
    assert by_key[("2026-09-26", "10-K", "free_cash_flow")]["value"] == 136000000000.0


def test_parse_yahoo_events_handles_dividends_splits_and_bad_rows() -> None:
    payload = {
        "chart": {
            "result": [
                {
                    "meta": {"currency": "usd"},
                    "events": {
                        "dividends": {
                            "1": {"amount": 0.27, "date": 1794493800},
                            "2": {"amount": 0.0, "date": 1794493800},
                        },
                        "splits": {
                            "3": {"date": 1718026200, "numerator": 10, "denominator": 1},
                            "4": {"date": 1718026200, "numerator": 10, "denominator": 0},
                        },
                    },
                }
            ]
        }
    }
    rows = parse_yahoo_events("NVDA", json.dumps(payload), "2024-01-01")
    assert len(rows) == 2
    by_type = {r["actionType"]: r for r in rows}
    assert by_type["dividend"]["currency"] == "USD"
    assert by_type["dividend"]["splitNumerator"] is None
    assert by_type["split"]["amount"] == 10.0
    assert by_type["split"]["splitNumerator"] == 10.0
    assert by_type["split"]["splitDenominator"] == 1.0


def test_ais_categories_and_sentinel_filtering() -> None:
    assert ship_category_of(70) == "cargo"
    assert ship_category_of(81) == "tanker"
    assert ship_category_of(60) == "passenger"
    assert ship_category_of(30) == "fishing"
    assert ship_category_of(52) == "tug"
    assert ship_category_of(37) == "pleasure"
    assert ship_category_of(40) == "high_speed"
    assert ship_category_of(99) == "other"
    assert ship_category_of(None) == "other"

    loc = json.dumps({
        "type": "FeatureCollection",
        "features": [
            {
                "mmsi": 255805955,
                "geometry": {"type": "Point", "coordinates": [20.5, 60.1]},
                "properties": {
                    "mmsi": 255805955,
                    "sog": 102.3,  # AIS "not available" sentinel
                    "cog": 360.0,  # AIS "not available" sentinel
                    "heading": 511,  # AIS "not available" sentinel
                    "navStat": 0,
                    "timestampExternal": 1795899000000,
                },
            }
        ],
    })
    vessels = json.dumps([
        {"mmsi": 255805955, "name": "ODIN", "imo": 9101144, "callSign": "CQIG7", "shipType": 70, "draught": 59, "destination": "HULL"}
    ])
    rows = parse_ais_snapshot(loc, vessels)
    assert len(rows) == 1
    row = rows[0]
    assert row["mmsi"] == "255805955"
    assert row["sogKnots"] is None
    assert row["cogDegrees"] is None
    assert row["headingDegrees"] is None
    assert row["isMoving"] is False
    assert row["draughtMeters"] == 5.9
    assert row["shipCategory"] == "cargo"
    assert row["coverageRegion"] == "baltic_nordic"


def test_lse_jobs_argument_validation_and_contact_requirement() -> None:
    assert run(["sovereign-yields", "--symbols", "SPY"]).code == 2
    assert run(["global-macro", "--symbols", "SPY"]).code == 2
    assert run(["ais-vessels", "--symbols", "SPY"]).code == 2
    # sec-fundamentals requires SEC contact email
    assert run(["sec-fundamentals", "--symbols", "AAPL"], env={}).code == 2
    # Upstream failure returns exit 3
    res = run(
        ["ais-vessels"],
        [error("http:https://meri.digitraffic.fi/api/ais/v1/locations")],
        today=date(2026, 11, 28),
    )
    assert res.code == 3
    # Unknown ticker warns cleanly when another succeeds
    res_sec = run(
        ["sec-fundamentals", "--symbols", "NOPE,AAPL", "--since", "2026-01-01"],
        [
            call("http:https://www.sec.gov/files/company_tickers.json", json.dumps({"0": {"cik_str": 320193, "ticker": "AAPL"}})),
            call("http:https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json", json.dumps({"facts": {}})),
        ],
        today=date(2026, 11, 28),
        env={CONTACT_ENV: TEST_CONTACT},
    )
    assert res_sec.code == 0
    assert any("NOPE" in w for w in res_sec.document["warnings"])

def test_sec_fundamentals_keeps_earliest_original_filing_fy_fp() -> None:
    tickers = parse_ticker_ciks(json.dumps({
        "0": {"cik_str": True, "ticker": "BOOL"},
        "1": {"cik_str": 10_000_000_000, "ticker": "HUGE"},
        "2": {"cik_str": 320193, "ticker": "AAPL"},
    }))
    assert tickers == {"AAPL": 320193}

    facts = {
        "facts": {
            "us-gaap": {
                "StockholdersEquity": {
                    "units": {
                        "USD": [
                            # Original Q2 10-Q filing (earliest filed date)
                            {
                                "end": "2026-03-28", "val": 100000000, "fy": 2026, "fp": "Q2",
                                "form": "10-Q", "filed": "2026-05-01", "accn": "0000320193-26-000010",
                            },
                            # Later Q3 10-Q comparative balance sheet carrying fp=Q3
                            {
                                "end": "2026-03-28", "val": 100000000, "fy": 2026, "fp": "Q3",
                                "form": "10-Q", "filed": "2026-07-31", "accn": "0000320193-26-000020",
                            },
                        ]
                    }
                }
            }
        }
    }
    rows = parse_company_facts("AAPL", 320193, json.dumps(facts), "2026-01-01")
    assert len(rows) == 1
    assert rows[0]["fiscalPeriod"] == "Q2"
    assert rows[0]["filedOn"] == "2026-05-01"


def test_ais_nul_strip_malformed_vessels_imo_cap_and_dedupe_before_limit() -> None:
    loc = json.dumps({
        "type": "FeatureCollection",
        "features": [
            {
                "mmsi": 255805955,
                "geometry": {"type": "Point", "coordinates": [20.5, 60.1]},
                "properties": {"mmsi": 255805955, "sog": 10.0, "timestampExternal": 1795899000000},
            },
            {
                "mmsi": 255805955,
                "geometry": {"type": "Point", "coordinates": [20.6, 60.2]},
                "properties": {"mmsi": 255805955, "sog": 11.0, "timestampExternal": 1795899060000},
            },
            {
                "mmsi": 230011480,
                "geometry": {"type": "Point", "coordinates": [21.0, 60.5]},
                "properties": {"mmsi": 230011480, "sog": 5.0, "timestampExternal": 1795898000000},
            },
        ],
    })
    # Malformed vessels metadata degrades gracefully instead of crashing
    rows_bad_meta = parse_ais_snapshot(loc, "<html>502 Bad Gateway</html>", max_vessels=2)
    assert len(rows_bad_meta) == 2
    assert {r["mmsi"] for r in rows_bad_meta} == {"255805955", "230011480"}
    newest_dup = next(r for r in rows_bad_meta if r["mmsi"] == "255805955")
    assert newest_dup["sogKnots"] == 11.0

    # NUL byte stripped and IMO > int4 max dropped to None
    vessels = json.dumps([
        {"mmsi": 255805955, "name": "OD\x00IN", "callSign": "CQ\x001", "destination": "HU\x00LL", "imo": 3_000_000_000, "shipType": 70}
    ])
    rows = parse_ais_snapshot(loc, vessels, max_vessels=2)
    odin = next(r for r in rows if r["mmsi"] == "255805955")
    assert odin["vesselName"] == "ODIN"
    assert odin["callSign"] == "CQ1"
    assert odin["destination"] == "HULL"
    assert odin["imo"] is None


def test_http_404_fails_lse_jobs_instead_of_exiting_ok() -> None:
    res_div = run(
        ["yahoo-dividends", "--since", "2024-01-01", "--symbols", "AAPL"],
        [call("http:https://query1.finance.yahoo.com/v8/finance/chart/AAPL?period1=1704067200&period2=1795910399&interval=1d&events=div,splits", None)],
        today=date(2026, 11, 28),
    )
    assert res_div.code == 3

    res_sec = run(
        ["sec-fundamentals", "--since", "2026-01-01", "--symbols", "AAPL"],
        [
            call("http:https://www.sec.gov/files/company_tickers.json", json.dumps({"0": {"cik_str": 320193, "ticker": "AAPL"}})),
            call("http:https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json", None),
        ],
        today=date(2026, 11, 28),
        env={CONTACT_ENV: TEST_CONTACT},
    )
    assert res_sec.code == 3


def test_sec_fundamentals_rejects_comparative_10q_balance_sheet_and_tag_switch_overwrite() -> None:
    facts = {
        "facts": {
            "us-gaap": {
                "Assets": {
                    "units": {
                        "USD": [
                            # Prior FY-end balance sheet repeated in Q1 10-Q (lag > 100 days): must be ignored
                            {
                                "end": "2025-09-27", "val": 360000000, "fy": 2026, "fp": "Q1",
                                "form": "10-Q", "filed": "2026-01-30", "accn": "0000320193-26-000007",
                            },
                            # Quarter's own Q1 10-Q balance sheet (lag ~34 days): must be kept
                            {
                                "end": "2025-12-27", "val": 370000000, "fy": 2026, "fp": "Q1",
                                "form": "10-Q", "filed": "2026-01-30", "accn": "0000320193-26-000007",
                            },
                            # 10-K balance sheet with mismatched fp=Q1: must be ignored
                            {
                                "end": "2025-09-27", "val": 360000000, "fy": 2025, "fp": "Q1",
                                "form": "10-K", "filed": "2025-10-31", "accn": "0000320193-25-000077",
                            },
                        ]
                    }
                },
                # Issuer used lower-priority Revenues in FY2024 10-K, then switched to higher-priority
                # RevenueFromContractWithCustomerExcludingAssessedTax in FY2025 10-K comparative row.
                "Revenues": {
                    "units": {
                        "USD": [
                            {
                                "start": "2023-10-01", "end": "2024-09-28", "val": 391000000, "fy": 2024, "fp": "FY",
                                "form": "10-K", "filed": "2024-11-01", "accn": "0000320193-24-000123",
                            }
                        ]
                    }
                },
                "RevenueFromContractWithCustomerExcludingAssessedTax": {
                    "units": {
                        "USD": [
                            {
                                "start": "2023-10-01", "end": "2024-09-28", "val": 391000000, "fy": 2025, "fp": "FY",
                                "form": "10-K", "filed": "2025-10-31", "accn": "0000320193-25-000077",
                            }
                        ]
                    }
                },
            }
        }
    }
    rows = parse_company_facts("AAPL", 320193, json.dumps(facts), "2024-01-01")
    assets = [r for r in rows if r["metric"] == "total_assets"]
    assert len(assets) == 1
    assert assets[0]["periodEnd"] == "2025-12-27"
    assert assets[0]["fiscalPeriod"] == "Q1"

    rev = [r for r in rows if r["metric"] == "revenue"]
    assert len(rev) == 1
    assert rev[0]["fiscalYear"] == 2024
    assert rev[0]["filedOn"] == "2024-11-01"


def test_sec_fundamentals_malformed_or_empty_tickers_fails_upstream() -> None:
    res_html = run(
        ["sec-fundamentals", "--since", "2026-01-01", "--symbols", "AAPL"],
        [call("http:https://www.sec.gov/files/company_tickers.json", "<html>WAF Maintenance</html>")],
        today=date(2026, 11, 28),
        env={CONTACT_ENV: TEST_CONTACT},
    )
    assert res_html.code == 3

    res_empty = run(
        ["sec-fundamentals", "--since", "2026-01-01", "--symbols", "AAPL"],
        [call("http:https://www.sec.gov/files/company_tickers.json", "{}")],
        today=date(2026, 11, 28),
        env={CONTACT_ENV: TEST_CONTACT},
    )
    assert res_empty.code == 3


def test_ais_vessels_warns_on_vessels_404() -> None:
    loc = json.dumps({
        "type": "FeatureCollection",
        "features": [
            {
                "mmsi": 255805955,
                "geometry": {"type": "Point", "coordinates": [20.5, 60.1]},
                "properties": {"mmsi": 255805955, "sog": 10.0, "timestampExternal": 1795899000000},
            }
        ],
    })
    res = run(
        ["ais-vessels"],
        [
            call("http:https://meri.digitraffic.fi/api/ais/v1/locations", loc),
            call("http:https://meri.digitraffic.fi/api/ais/v1/vessels", None),
        ],
        today=date(2026, 11, 28),
    )
    assert res.code == 0
    assert any("HTTP 404" in w for w in res.document["warnings"])
    assert len(res.document["tables"][0]["rows"]) == 1


def test_http_200_error_envelopes_raise_in_ecb_worldbank_and_yahoo() -> None:
    with pytest.raises(ValueError, match="TIME_PERIOD"):
        parse_ecb_csv("EUR_AAA_10Y", "<html><body>Service Unavailable</body></html>", "2026-01-01")
    assert parse_ecb_csv("EUR_AAA_10Y", "   ", "2026-01-01") == []

    with pytest.raises(ValueError, match="World Bank API error"):
        parse_worldbank_json("WB_GDP_GROWTH", json.dumps([{"message": [{"id": "120", "value": "Invalid value"}]}]), 2020)
    with pytest.raises(ValueError, match="envelope"):
        parse_worldbank_json("WB_GDP_GROWTH", json.dumps({"unexpected": True}), 2020)
    with pytest.raises(ValueError, match="data array"):
        parse_worldbank_json("WB_GDP_GROWTH", json.dumps([{"total": 5}]), 2020)
    with pytest.raises(ValueError, match="data array"):
        parse_worldbank_json("WB_GDP_GROWTH", json.dumps([{"total": 5}, None]), 2020)
    assert parse_worldbank_json("WB_GDP_GROWTH", json.dumps([{"total": 0}, None]), 2020) == []

    with pytest.raises(ValueError, match="Yahoo chart API error"):
        parse_yahoo_events("AAPL", json.dumps({"chart": {"result": None, "error": {"code": "Not Found"}}}), "2020-01-01")
    with pytest.raises(ValueError, match="envelope"):
        parse_yahoo_events("AAPL", json.dumps({"unexpected": 1}), "2020-01-01")
    with pytest.raises(ValueError, match="missing result"):
        parse_yahoo_events("AAPL", json.dumps({"chart": {"result": []}}), "2020-01-01")
