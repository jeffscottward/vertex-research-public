"""SEC EDGAR XBRL CompanyFacts normalized GAAP fundamentals job (`sec-fundamentals`).

All SEC traffic goes through sec_guard (declared User-Agent, <= 8 requests/s).
"""

from __future__ import annotations

import json
import re
from datetime import date
from typing import Any

from ..context import Context
from ..upstream import UpstreamError
from ..values import iso_date, rounded

COMPANY_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
COMPANY_FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json"
_ACCESSION = re.compile(r"^\d{10}-\d{2}-\d{6}$", re.ASCII)

ALLOWED_FORMS = frozenset(("10-K", "10-Q"))
ALLOWED_PERIODS_BY_FORM: dict[str, frozenset[str]] = {
    "10-K": frozenset(("FY",)),
    "10-Q": frozenset(("Q1", "Q2", "Q3")),
}
# 10-Q filings are due within 40-45 days of quarter end; Reg S-X comparative prior-FY-end balance
# sheets carried on 10-Q filings are filed ~120-310 days after the prior fiscal year-end.
MAX_10Q_POINT_IN_TIME_LAG_DAYS = 100

# metric -> (unit, is_flow, [(namespace, xbrl_tag), ...]) in priority order.
METRIC_TAGS: dict[str, tuple[str, bool, tuple[tuple[str, str], ...]]] = {
    "revenue": (
        "USD",
        True,
        (
            ("us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"),
            ("us-gaap", "Revenues"),
            ("us-gaap", "SalesRevenueNet"),
            ("us-gaap", "RevenueFromContractWithCustomerIncludingAssessedTax"),
        ),
    ),
    "gross_profit": ("USD", True, (("us-gaap", "GrossProfit"),)),
    "operating_income": ("USD", True, (("us-gaap", "OperatingIncomeLoss"),)),
    "net_income": ("USD", True, (("us-gaap", "NetIncomeLoss"),)),
    "eps_diluted": ("USD/shares", True, (("us-gaap", "EarningsPerShareDiluted"),)),
    "research_and_development": (
        "USD",
        True,
        (("us-gaap", "ResearchAndDevelopmentExpense"),),
    ),
    "total_assets": ("USD", False, (("us-gaap", "Assets"),)),
    "total_liabilities": ("USD", False, (("us-gaap", "Liabilities"),)),
    "stockholders_equity": (
        "USD",
        False,
        (
            ("us-gaap", "StockholdersEquity"),
            ("us-gaap", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
        ),
    ),
    "cash_and_equivalents": (
        "USD",
        False,
        (
            ("us-gaap", "CashAndCashEquivalentsAtCarryingValue"),
            ("us-gaap", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
        ),
    ),
    "long_term_debt": (
        "USD",
        False,
        (
            ("us-gaap", "LongTermDebtNoncurrent"),
            ("us-gaap", "LongTermDebt"),
            ("us-gaap", "LongTermDebtAndCapitalLeaseObligations"),
        ),
    ),
    "shares_outstanding": (
        "shares",
        False,
        (("us-gaap", "CommonStockSharesOutstanding"),),
    ),
    "operating_cash_flow": (
        "USD",
        True,
        (("us-gaap", "NetCashProvidedByUsedInOperatingActivities"),),
    ),
    "capex": (
        "USD",
        True,
        (
            ("us-gaap", "PaymentsToAcquirePropertyPlantAndEquipment"),
            ("us-gaap", "PaymentsToAcquireProductiveAssets"),
        ),
    ),
    "dividends_paid": (
        "USD",
        True,
        (
            ("us-gaap", "PaymentsOfDividends"),
            ("us-gaap", "PaymentsOfDividendsCommonStock"),
        ),
    ),
}


def parse_ticker_ciks(text: str) -> dict[str, int]:
    """Map uppercase ticker symbol -> integer CIK from the SEC company tickers feed."""
    payload = json.loads(text)
    if not isinstance(payload, dict):
        return {}
    mapping: dict[str, int] = {}
    for entry in payload.values():
        if not isinstance(entry, dict):
            continue
        ticker = str(entry.get("ticker") or "").strip().upper()
        cik_raw = entry.get("cik_str")
        if ticker and isinstance(cik_raw, int) and not isinstance(cik_raw, bool) and 0 < cik_raw <= 9_999_999_999:
            mapping.setdefault(ticker, cik_raw)
    return mapping


def _duration_matches(form_type: str, start_day: str | None, end_day: str) -> bool:
    """For flow metrics, match annual duration on 10-K (~300-400 d) and quarterly on 10-Q (~60-120 d)."""
    if start_day is None:
        return False
    try:
        span = (date.fromisoformat(end_day) - date.fromisoformat(start_day)).days
    except ValueError:
        return False
    if form_type == "10-K":
        return 300 <= span <= 400
    return 60 <= span <= 120


def parse_company_facts(
    symbol: str, cik_int: int, text: str, first: str
) -> list[dict[str, Any]]:
    """Extract normalized GAAP rows + derived free_cash_flow from one SEC CompanyFacts JSON."""
    payload = json.loads(text)
    facts_root = payload.get("facts") if isinstance(payload, dict) else None
    if not isinstance(facts_root, dict):
        return []
    cik_str = str(cik_int)
    # Key: (periodEnd, formType, metric) -> (tag_priority, filedOn, row)
    best: dict[tuple[str, str, str], tuple[tuple[int, str, str], dict[str, Any]]] = {}

    for metric, (unit, is_flow, candidates) in METRIC_TAGS.items():
        for priority, (namespace, tag) in enumerate(candidates):
            ns_facts = facts_root.get(namespace)
            if not isinstance(ns_facts, dict):
                continue
            tag_obj = ns_facts.get(tag)
            if not isinstance(tag_obj, dict):
                continue
            units_obj = tag_obj.get("units")
            if not isinstance(units_obj, dict):
                continue
            entries = units_obj.get(unit)
            if not isinstance(entries, list):
                continue
            for item in entries:
                if not isinstance(item, dict):
                    continue
                form_type = str(item.get("form") or "").strip()
                if form_type not in ALLOWED_FORMS:
                    continue
                period_end = iso_date(item.get("end"))
                filed_on = iso_date(item.get("filed"))
                if period_end is None or filed_on is None or period_end < first:
                    continue
                if is_flow:
                    if not _duration_matches(form_type, iso_date(item.get("start")), period_end):
                        continue
                elif form_type == "10-Q":
                    lag_days = (date.fromisoformat(filed_on) - date.fromisoformat(period_end)).days
                    if not (0 <= lag_days <= MAX_10Q_POINT_IN_TIME_LAG_DAYS):
                        continue
                fy = item.get("fy")
                fp = str(item.get("fp") or "").strip()
                if not isinstance(fy, int) or isinstance(fy, bool) or not (1900 <= fy <= 2200):
                    continue
                if fp not in ALLOWED_PERIODS_BY_FORM[form_type]:
                    continue
                accn = str(item.get("accn") or "").strip()
                if not _ACCESSION.fullmatch(accn):
                    continue
                val = rounded(item.get("val"), 4)
                if val is None:
                    continue
                key = (period_end, form_type, metric)
                prev = best.get(key)
                # Prefer earliest original filing first (so later comparative filings never
                # overwrite the period's own fy/fp even if the issuer changes XBRL tags), then
                # higher-priority tag (lower index) within the same filing, tie-broken by accn.
                rank = (filed_on, priority, accn)
                if prev is not None and prev[0] <= rank:
                    continue
                best[key] = (
                    rank,
                    {
                        "accessionNumber": accn,
                        "cik": cik_str,
                        "filedOn": filed_on,
                        "fiscalPeriod": fp,
                        "fiscalYear": fy,
                        "formType": form_type,
                        "metric": metric,
                        "periodEnd": period_end,
                        "source": "sec_edgar",
                        "symbol": symbol,
                        "unit": unit,
                        "value": val,
                    },
                )

    rows = [entry[1] for entry in best.values()]

    # Derive free_cash_flow = operating_cash_flow - abs(capex) when both exist for a period.
    by_period: dict[tuple[str, str], dict[str, dict[str, Any]]] = {}
    for row in rows:
        by_period.setdefault((row["periodEnd"], row["formType"]), {})[row["metric"]] = row
    for metrics_map in by_period.values():
        ocf = metrics_map.get("operating_cash_flow")
        capex = metrics_map.get("capex")
        if ocf is not None and capex is not None:
            fcf_val = rounded(ocf["value"] - abs(capex["value"]), 4)
            if fcf_val is not None:
                latest = ocf if ocf["filedOn"] >= capex["filedOn"] else capex
                rows.append(
                    {
                        "accessionNumber": latest["accessionNumber"],
                        "cik": cik_str,
                        "filedOn": latest["filedOn"],
                        "fiscalPeriod": ocf["fiscalPeriod"],
                        "fiscalYear": ocf["fiscalYear"],
                        "formType": ocf["formType"],
                        "metric": "free_cash_flow",
                        "periodEnd": ocf["periodEnd"],
                        "source": "sec_edgar",
                        "symbol": symbol,
                        "unit": "USD",
                        "value": fcf_val,
                    }
                )
    return rows


async def sec_fundamentals(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """SEC EDGAR CompanyFacts XBRL financials (10-K/10-Q) -> company_fundamentals."""
    start = ctx.start(5 * 365)
    first = start.isoformat()
    symbols = ctx.symbols if ctx.symbols is not None else ctx.stocks
    rows = ctx.table("company_fundamentals")

    try:
        tickers_text = await ctx.up.http_text(COMPANY_TICKERS_URL)
        if not tickers_text:
            ctx.failed("sec company_tickers", UpstreamError("error", "empty SEC company tickers response"))
            return {"company_fundamentals": rows}
        ticker_map = parse_ticker_ciks(tickers_text)
        if not ticker_map:
            ctx.failed("sec company_tickers", UpstreamError("error", "empty SEC company tickers map"))
            return {"company_fundamentals": rows}
    except (UpstreamError, ValueError) as exc:
        err = exc if isinstance(exc, UpstreamError) else UpstreamError("error", f"malformed SEC company tickers payload: {exc}")
        ctx.failed("sec company_tickers", err)
        return {"company_fundamentals": rows}

    for sym in symbols:
        cik_int = ticker_map.get(sym)
        if cik_int is None:
            ctx.warn(f"sec-fundamentals {sym}: ticker not in SEC company tickers index")
            continue
        url = COMPANY_FACTS_URL.format(cik=cik_int)
        try:
            text = await ctx.up.http_text(url)
            if text is None:
                ctx.failed(f"sec companyfacts {sym}", UpstreamError("not_found", f"HTTP 404 for {sym}"))
                continue
            ctx.take(
                f"sec companyfacts {sym}",
                [text],
                lambda t=text, s=sym, c=cik_int: parse_company_facts(s, c, t, first),
                rows,
                expect_rows=False,
            )
        except UpstreamError as exc:
            ctx.failed(f"sec companyfacts {sym}", exc)

    return {"company_fundamentals": rows}
