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
# sheets and prior-year comparative 10-Q YTD cash flows are filed ~120-410 days after period end.
MAX_10Q_POINT_IN_TIME_LAG_DAYS = 100
# Under Reg S-X Rule 10-01(c)(3), 10-Q statements of cash flows are reported cumulatively YTD
# (3M Q1, 6M Q2, 9M Q3), so standalone Q2/Q3 values are derived as Q2_6M - Q1_3M and Q3_9M - Q2_6M.
CASH_FLOW_METRICS = frozenset(("operating_cash_flow", "capex", "dividends_paid"))

_Rank = tuple[str, int, str]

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


def _span_days(start_day: str | None, end_day: str) -> int | None:
    """Return calendar days from start_day to end_day, or None if missing/invalid."""
    if start_day is None:
        return None
    try:
        return (date.fromisoformat(end_day) - date.fromisoformat(start_day)).days
    except ValueError:
        return None


def _duration_matches(form_type: str, start_day: str | None, end_day: str) -> bool:
    """For flow metrics, match annual duration on 10-K (~300-400 d) and quarterly on 10-Q (~60-120 d)."""
    span = _span_days(start_day, end_day)
    if span is None:
        return False
    if form_type == "10-K":
        return 300 <= span <= 400
    return 60 <= span <= 120


def _ytd_quarter_index(fp: str, start_day: str | None, end_day: str) -> int | None:
    """Return 1/2/3 when a 10-Q cash-flow fact matches cumulative Q1 (3M), Q2 (6M), or Q3 (9M) YTD."""
    span = _span_days(start_day, end_day)
    if span is None:
        return None
    if fp == "Q1" and 60 <= span <= 120:
        return 1
    if fp == "Q2" and 150 <= span <= 215:
        return 2
    if fp == "Q3" and 240 <= span <= 305:
        return 3
    return None


def _synthesize_ytd_cash_flows(
    symbol: str,
    cik_str: str,
    first: str,
    best: dict[tuple[str, str, str], tuple[_Rank, dict[str, Any]]],
    ytd_cash_flows: dict[tuple[str, int, str, int], tuple[_Rank, dict[str, Any]]],
) -> None:
    """Fill missing standalone Q2/Q3 10-Q cash-flow rows by differencing same-tag cumulative YTD facts."""
    direct_keys = frozenset(best)
    for (metric, priority, start_day, ytd_idx), (_, curr) in ytd_cash_flows.items():
        if ytd_idx not in (2, 3) or curr["periodEnd"] < first:
            continue
        key = (curr["periodEnd"], "10-Q", metric)
        if key in direct_keys:
            continue
        prev_entry = ytd_cash_flows.get((metric, priority, start_day, ytd_idx - 1))
        if prev_entry is None:
            continue
        prev = prev_entry[1]
        quarter_span = _span_days(prev["periodEnd"], curr["periodEnd"])
        if quarter_span is None or not (60 <= quarter_span <= 120):
            continue
        diff_val = rounded(curr["value"] - prev["value"], 4)
        if diff_val is None:
            continue
        if diff_val == 0:
            diff_val = 0.0
        latest = curr if curr["filedOn"] >= prev["filedOn"] else prev
        rank: _Rank = (latest["filedOn"], priority, latest["accessionNumber"])
        existing = best.get(key)
        if existing is not None and existing[0] <= rank:
            continue
        best[key] = (
            rank,
            {
                "accessionNumber": latest["accessionNumber"],
                "cik": cik_str,
                "filedOn": latest["filedOn"],
                "fiscalPeriod": curr["fiscalPeriod"],
                "fiscalYear": curr["fiscalYear"],
                "formType": "10-Q",
                "metric": metric,
                "periodEnd": curr["periodEnd"],
                "source": "sec_edgar",
                "symbol": symbol,
                "unit": curr["unit"],
                "value": diff_val,
            },
        )


def parse_company_facts(
    symbol: str, cik_int: int, text: str, first: str
) -> list[dict[str, Any]]:
    """Extract normalized GAAP rows + derived free_cash_flow from one SEC CompanyFacts JSON."""
    payload = json.loads(text)
    facts_root = payload.get("facts") if isinstance(payload, dict) else None
    if not isinstance(facts_root, dict):
        return []
    cik_str = str(cik_int)
    # Key: (periodEnd, formType, metric) -> ((filedOn, tag_priority, accn), row)
    best: dict[tuple[str, str, str], tuple[_Rank, dict[str, Any]]] = {}
    # Key: (metric, tag_priority, startDay, ytdQuarterIndex) -> ((filedOn, tag_priority, accn), ytd_fact)
    ytd_cash_flows: dict[tuple[str, int, str, int], tuple[_Rank, dict[str, Any]]] = {}

    for metric, (unit, is_flow, candidates) in METRIC_TAGS.items():
        is_cash_flow = metric in CASH_FLOW_METRICS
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
                if period_end is None or filed_on is None:
                    continue
                fy = item.get("fy")
                fp = str(item.get("fp") or "").strip()
                if not isinstance(fy, int) or isinstance(fy, bool) or not (1900 <= fy <= 2200):
                    continue
                if fp not in ALLOWED_PERIODS_BY_FORM[form_type]:
                    continue
                # Keep prior-quarter 10-Q Q1/Q2 cash-flow YTD entries even before `first` so
                # Q2/Q3 periods >= `first` can still be differenced into standalone quarters.
                keep_for_ytd = is_cash_flow and form_type == "10-Q" and fp in ("Q1", "Q2")
                if period_end < first and not keep_for_ytd:
                    continue
                accn = str(item.get("accn") or "").strip()
                if not _ACCESSION.fullmatch(accn):
                    continue
                val = rounded(item.get("val"), 4)
                if val is None:
                    continue
                # Prefer earliest original filing first (so later comparative filings never
                # overwrite the period's own fy/fp even if the issuer changes XBRL tags), then
                # higher-priority tag (lower index) within the same filing, tie-broken by accn.
                rank: _Rank = (filed_on, priority, accn)
                start_day = iso_date(item.get("start")) if is_flow else None
                if is_cash_flow and form_type == "10-Q":
                    ytd_idx = _ytd_quarter_index(fp, start_day, period_end)
                    lag_days = _span_days(period_end, filed_on)
                    if (
                        ytd_idx is not None
                        and start_day is not None
                        and lag_days is not None
                        and 0 <= lag_days <= MAX_10Q_POINT_IN_TIME_LAG_DAYS
                    ):
                        ytd_key = (metric, priority, start_day, ytd_idx)
                        prev_ytd = ytd_cash_flows.get(ytd_key)
                        if prev_ytd is None or rank < prev_ytd[0]:
                            ytd_cash_flows[ytd_key] = (
                                rank,
                                {
                                    "accessionNumber": accn,
                                    "filedOn": filed_on,
                                    "fiscalPeriod": fp,
                                    "fiscalYear": fy,
                                    "periodEnd": period_end,
                                    "unit": unit,
                                    "value": val,
                                },
                            )
                if period_end < first:
                    continue
                if is_flow:
                    if not _duration_matches(form_type, start_day, period_end):
                        continue
                elif form_type == "10-Q":
                    lag_days = _span_days(period_end, filed_on)
                    if lag_days is None or not (0 <= lag_days <= MAX_10Q_POINT_IN_TIME_LAG_DAYS):
                        continue
                key = (period_end, form_type, metric)
                prev = best.get(key)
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

    _synthesize_ytd_cash_flows(symbol, cik_str, first, best, ytd_cash_flows)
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
