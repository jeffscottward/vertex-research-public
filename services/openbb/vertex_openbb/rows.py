"""Row shapes of every ingest table (mirror of packages/api/src/contracts/openbb.ts).

`row_problem` applies the same rules as the Zod row schemas (strict keys, finite numbers,
non-negative safe-integer counts, real calendar dates, whole-string id patterns, string lengths in
UTF-16 code units). The fetcher drops a row that fails
and reports how many it dropped, so the document it prints always passes the contract.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable
from datetime import date
from typing import Any

from .values import utf16_len

VOL_INDEX_IDS = (
    "VIX", "VIX1D", "VIX9D", "VIX3M", "VIX6M", "VIX1Y", "VVIX",
    "SKEW", "VXN", "VXD", "RVX", "GVZ", "OVX", "VXSLV",
)
# Price series of the job daily-prices (OPENBB_PRICE_SERIES_KINDS in the contract): id -> kind.
ETF_IDS = ("SPY", "QQQ", "DIA", "IWM", "GLD", "SLV", "USO")
FUTURE_IDS = ("ES=F", "NQ=F", "YM=F", "RTY=F", "GC=F", "SI=F", "CL=F")
YIELD_INDEX_IDS = ("TNX", "IRX")
DERIVED_IDS = ("EY_TNX_RATIO",)
PRICE_SERIES_IDS = ETF_IDS + FUTURE_IDS + YIELD_INDEX_IDS + DERIVED_IDS
# Symbols with a stored 1d bar series (OPENBB_DAILY_BAR_SYMBOLS in the contract).
DAILY_BAR_SYMBOLS = ETF_IDS + FUTURE_IDS
# Series of the job cross-asset-prices (OPENBB_CROSS_ASSET_SERIES_KINDS in the contract).
CROSS_ASSET_IDS = (
    "BTC-USD", "SPX", "HGX", "DXY", "MOVE", "US02Y", "DBC", "KWEB", "KRE", "SOXX", "JETS",
    "XLB", "XLC", "XLE", "XLF", "XLI", "XLK", "XLP", "XLRE", "XLU", "XLV", "XLY",
    "CPER", "ITB", "XRT", "ARKK", "SPHB", "SPLV", "HYG", "IEF",
)
COT_CATEGORIES = (
    "dealer", "asset_manager", "leveraged_funds", "producer_merchant",
    "swap_dealer", "managed_money", "other_reportables", "nonreportable",
)
FACTORS = ("mkt_rf", "smb", "hml", "rmw", "cma", "rf", "mom")

# JavaScript Number.MAX_SAFE_INTEGER: Zod 4 `.int()` accepts only safe integers.
MAX_SAFE_INTEGER = 2**53 - 1
_DATE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$", re.ASCII)
SYMBOL = re.compile(r"^[A-Z0-9.^=-]{1,16}$", re.ASCII)
# FINRA Reg SHO symbols keep FINRA's own suffixes (lowercase `p` preferred, `/` class).
FINRA_SYMBOL = re.compile(r"^[A-Za-z0-9./^=-]{1,16}$", re.ASCII)
_ACCESSION = re.compile(r"^\d{10}-\d{2}-\d{6}$", re.ASCII)
_CUSIP = re.compile(r"^[0-9A-Z]{9}$", re.ASCII)
_CIK = re.compile(r"^\d{1,10}$", re.ASCII)
_MACRO_ID = re.compile(r"^[A-Z0-9_]{1,40}$", re.ASCII)
_MONTH = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$", re.ASCII)
_KIND = re.compile(r"^[a-z0-9_]{1,40}$", re.ASCII)
_CLOCK = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$", re.ASCII)
_MARKET = re.compile(r"^[A-Z0-9]{1,8}$", re.ASCII)
_MARKET_CODE = re.compile(r"^[0-9A-Z]{1,12}$", re.ASCII)
_HOUSE_DOC_ID = re.compile(r"^\d{1,12}$", re.ASCII)
_SENATE_DOC_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.ASCII)
_CONGRESS_DOC_ID = re.compile(f"{_HOUSE_DOC_ID.pattern}|{_SENATE_DOC_ID.pattern}", re.ASCII)
CHAMBERS = ("house", "senate")
# ISO 8601 date-time with seconds and a UTC offset (Zod `z.iso.datetime({ offset: true })`).
_TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,6})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$", re.ASCII)
# SEC Form 4 transaction codes (OpenBB transaction_code_map plus K and V).
FORM4_CODES = tuple("ACDEFGHIJKLMOPSUVWXZ")
FUNDAMENTAL_FORM_TYPES = ("10-K", "10-Q")
FUNDAMENTAL_PERIODS = ("FY", "Q1", "Q2", "Q3", "Q4")
FUNDAMENTAL_METRICS = (
    "revenue", "gross_profit", "operating_income", "net_income", "eps_diluted",
    "research_and_development", "total_assets", "total_liabilities", "stockholders_equity",
    "cash_and_equivalents", "long_term_debt", "shares_outstanding", "operating_cash_flow",
    "capex", "free_cash_flow", "dividends_paid",
)
FUNDAMENTAL_UNITS = ("USD", "USD/shares", "shares")
CORPORATE_ACTION_TYPES = ("dividend", "split")
AIS_CATEGORIES = ("cargo", "tanker", "passenger", "fishing", "tug", "pleasure", "high_speed", "other")
AIS_COVERAGE_REGIONS = ("baltic_nordic",)
_CURRENCY = re.compile(r"^[A-Z]{3}$", re.ASCII)
_MMSI = re.compile(r"^[0-9]{9}$", re.ASCII)
_SHA256 = re.compile(r"^[0-9a-f]{64}$", re.ASCII)
_HTTPS_URL = re.compile(r"^https://[\x21-\x7e]{1,492}$", re.ASCII)
_PG_INT4_MAX = 2_147_483_647
_DOT_HORIZON = re.compile(r"^(?:[0-9]{4}|longer_run)$", re.ASCII)
FOMC_DOT_VARIABLES = (
    "fed_funds_rate",
    "real_gdp",
    "unemployment_rate",
    "pce_inflation",
    "core_pce_inflation",
)
SEC_FORENSIC_FORMS = ("10-K", "10-Q")
SEC_FORENSIC_SECTIONS = ("risk_factors", "mda", "auditor_controls")
SEC_CATALYST_KINDS = (
    "ipo_lockup_expiry",
    "shelf_registration",
    "atm_offering",
    "secondary_offering",
    "resale_registration",
)
SEC_CATALYST_FORMS = ("S-1", "S-1/A", "F-1", "424B4", "S-3", "S-3ASR", "S-3/A", "F-3", "424B5", "EFFECT")
LOCKUP_BASES = ("explicit_prospectus", "assumed_180d")


class Field:
    """One column rule: kind plus nullability and options."""

    def __init__(self, kind: str, nullable: bool = False, **options: Any) -> None:
        self.kind = kind
        self.nullable = nullable
        self.options = options

    def check(self, value: Any) -> bool:  # noqa: PLR0911 - one branch per kind
        if value is None:
            return self.nullable
        kind = self.kind
        if kind == "date":
            return isinstance(value, str) and _real_date(value)
        if kind == "finite":
            if not _finite(value):
                return False
            low, high = self.options.get("min"), self.options.get("max")
            if self.options.get("positive") and not value > 0:
                return False
            if self.options.get("nonnegative") and value < 0:
                return False
            return (low is None or value >= low) and (high is None or value <= high)
        if kind == "count":
            return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_SAFE_INTEGER
        if kind == "int":
            if not isinstance(value, int) or isinstance(value, bool):
                return False
            low, high = self.options.get("min"), self.options.get("max")
            return (low is None or value >= low) and (high is None or value <= high)
        if kind == "regex":
            return isinstance(value, str) and bool(self.options["pattern"].fullmatch(value))
        if kind == "enum":
            return value in self.options["values"]
        if kind == "boolean":
            return isinstance(value, bool)
        if kind == "label":
            # Zod: utf16Text(max).trim().min(1): the untrimmed value is at most `max` UTF-16 units
            # and the value trimmed of JavaScript whitespace is not empty.
            return (
                isinstance(value, str)
                and "\x00" not in value
                and utf16_len(value) <= self.options["max"]
                and bool(value.strip(JS_WHITESPACE))
            )
        if kind == "text":
            return isinstance(value, str) and "\x00" not in value and utf16_len(value) <= self.options["max"]
        if kind == "timestamp":
            return isinstance(value, str) and bool(_TIMESTAMP.fullmatch(value)) and _real_date(value[:10])
        if kind == "https":
            return isinstance(value, str) and value.startswith("https://") and utf16_len(value) <= 2000
        raise ValueError(f"unknown field kind {kind}")


def _finite(value: Any) -> bool:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:  # int beyond the float range
        return False


def _real_date(value: str) -> bool:
    if not _DATE.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


# Characters JavaScript's String.prototype.trim removes (WhiteSpace + LineTerminator).
JS_WHITESPACE = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

D = Field("date")
D_NULL = Field("date", nullable=True)
F = Field("finite")
F_NULL = Field("finite", nullable=True)
C = Field("count")
C_NULL = Field("count", nullable=True)
SYM = Field("regex", pattern=SYMBOL)
IV = Field("finite", nullable=True, min=0, max=10)  # decimal IV; 10 = 1,000 %
PRICE = Field("finite", positive=True)


def _label(limit: int, nullable: bool = False) -> Field:
    return Field("label", nullable=nullable, max=limit)


TABLES: dict[str, dict[str, Field]] = {
    "daily_series": {
        "adjClose": F_NULL, "close": F, "date": D, "high": F_NULL, "low": F_NULL, "open": F_NULL,
        "seriesId": Field("enum", values=VOL_INDEX_IDS + PRICE_SERIES_IDS + CROSS_ASSET_IDS),
    },
    "daily_bars": {
        "close": PRICE, "date": D, "high": PRICE, "low": PRICE, "open": PRICE,
        "symbol": Field("enum", values=DAILY_BAR_SYMBOLS),
        "volume": Field("finite", nullable=True, nonnegative=True),
    },
    "vx_curve": {
        "asOf": D, "contractMonth": Field("regex", pattern=_MONTH), "price": PRICE,
    },
    "option_iv_daily": {
        "asOf": D, "atmIv30d": IV, "callIv25d30d": IV, "callOi": C, "callVolume": C,
        "callWall": F_NULL, "contracts": C, "gammaFlip": F_NULL, "netGex": F_NULL,
        "putIv25d30d": IV, "putOi": C, "putVolume": C, "putWall": F_NULL,
        "source": Field("enum", values=("cboe", "yahoo_fallback")),
        "underlying": SYM, "underlyingPrice": PRICE,
    },
    "option_iv_term": {
        "asOf": D, "atmIv": IV, "atmStrike": F_NULL, "callOi": C, "callVolume": C,
        "dte": C, "expiration": D, "putOi": C, "putVolume": C, "underlying": SYM,
    },
    "cot_positions": {
        "category": Field("enum", values=COT_CATEGORIES), "long": C,
        "market": Field("regex", pattern=_MARKET), "marketCode": Field("regex", pattern=_MARKET_CODE),
        "openInterest": C, "reportDate": D, "reportType": Field("enum", values=("tff", "disaggregated")),
        "short": C, "spreading": C_NULL,
    },
    "macro_points": {
        "date": D, "frequency": _label(20), "name": _label(200),
        "seriesId": Field("regex", pattern=_MACRO_ID), "source": _label(80), "unit": _label(40),
        "value": F,
    },
    "event_calendar": {
        "date": D, "detail": Field("text", nullable=True, max=2000), "eventKey": _label(200),
        "kind": Field("regex", pattern=_KIND), "source": _label(80),
        "time": Field("regex", nullable=True, pattern=_CLOCK), "title": _label(300),
    },
    "finra_otc_weekly": {
        "lastUpdated": D_NULL, "shares": C, "symbol": SYM, "tier": _label(20), "trades": C,
        "venue": Field("enum", values=("ats", "non_ats")), "weekStart": D,
    },
    "short_interest": {
        "avgDailyVolume": C_NULL, "daysToCover": Field("finite", nullable=True, nonnegative=True),
        "previousShortInterest": C_NULL, "settlementDate": D, "shortInterest": C, "symbol": SYM,
    },
    "short_volume_daily": {
        "date": D, "shortExemptVolume": C, "shortVolume": C, "symbol": Field("regex", pattern=FINRA_SYMBOL), "totalVolume": C,
    },
    "sec_filings": {
        "accessionNumber": Field("regex", pattern=_ACCESSION), "cik": Field("regex", pattern=_CIK),
        "description": Field("text", max=2000), "filingDate": D, "formType": _label(20),
        "reportDate": D_NULL, "symbol": SYM, "url": Field("https"),
    },
    "sec_ftd": {
        "cusip": Field("regex", pattern=_CUSIP), "price": F_NULL, "quantity": C,
        "settlementDate": D, "symbol": SYM,
    },
    "sec_13f_holdings": {
        "assetClass": _label(40, nullable=True), "cusip": Field("regex", pattern=_CUSIP),
        "filerCik": Field("regex", pattern=_CIK), "filerName": _label(200), "issuer": _label(200),
        "optionType": Field("enum", values=("put", "call", "")), "periodEnding": D,
        "accessionNumber": Field("regex", nullable=True, pattern=_ACCESSION), "filedOn": D_NULL,
        "shares": C_NULL, "symbol": Field("regex", nullable=True, pattern=SYMBOL), "value": F, "weight": F_NULL,
    },
    "sec_13f_filings": {
        "accessionNumber": Field("regex", pattern=_ACCESSION), "filedOn": D, "filerCik": Field("regex", pattern=_CIK),
        "filerName": _label(200), "periodEnding": D, "rows": C,
    },
    "cusip_symbols": {
        "cusip": Field("regex", pattern=_CUSIP), "lastSeen": D, "symbol": SYM,
    },
    "factor_returns": {
        "date": D, "factor": Field("enum", values=FACTORS),
        "frequency": Field("enum", values=("daily", "monthly")), "value": F,
    },
    "congress_trades": {
        "amountHigh": C_NULL, "amountLabel": _label(60), "amountLow": C_NULL,
        "asset": Field("text", max=500), "assetType": _label(40, nullable=True),
        "chamber": Field("enum", values=CHAMBERS), "docId": Field("regex", pattern=_CONGRESS_DOC_ID),
        "filedOn": D, "holder": Field("enum", nullable=True, values=("self", "spouse", "joint", "dependent")),
        "member": _label(200), "rowNumber": C, "ticker": Field("regex", nullable=True, pattern=SYMBOL),
        "transactionDate": D_NULL,
        "transactionType": Field("enum", values=("purchase", "sale", "sale_partial", "exchange", "other")),
    },
    "congress_filings": {
        "amends": Field("boolean"), "chamber": Field("enum", values=CHAMBERS),
        "docId": Field("regex", pattern=_CONGRESS_DOC_ID), "filedOn": D, "member": _label(200),
        "parserVersion": _label(20),
        "reason": Field("enum", nullable=True, values=("scanned_image", "no_transactions", "layout_unknown")),
        "rowCount": C, "stateDistrict": _label(10, nullable=True), "status": Field("enum", values=("parsed", "unparsed")),
        "url": Field("https"),
    },
    "sec_form4_filings": {
        "acceptedAt": Field("timestamp", nullable=True), "accessionNumber": Field("regex", pattern=_ACCESSION),
        "formType": Field("enum", values=("4", "4/A")), "indexDay": D,
        "issuerCik": Field("regex", nullable=True, pattern=_CIK), "issuerName": _label(200, nullable=True),
        "issuerSymbol": Field("regex", nullable=True, pattern=SYMBOL), "parserVersion": _label(20),
        "periodOfReport": D_NULL, "plan10b51": Field("boolean", nullable=True),
        "reason": Field("enum", nullable=True, values=("no_xml", "too_large", "not_found", "layout_unknown")),
        "rowCount": C, "status": Field("enum", values=("parsed", "unparsed")), "url": Field("https"),
    },
    "sec_form4_transactions": {
        "accessionNumber": Field("regex", pattern=_ACCESSION), "acquiredDisposed": Field("enum", nullable=True, values=("A", "D")),
        "derivative": Field("boolean"), "directIndirect": Field("enum", nullable=True, values=("D", "I")),
        "price": F_NULL, "rowNumber": C, "securityTitle": _label(200), "shares": F_NULL, "sharesAfter": F_NULL,
        "transactionCode": Field("enum", nullable=True, values=FORM4_CODES), "transactionDate": D_NULL,
    },
    "sec_form4_owners": {
        "accessionNumber": Field("regex", pattern=_ACCESSION), "isDirector": Field("boolean"), "isOfficer": Field("boolean"),
        "isOther": Field("boolean"), "isTenPercentOwner": Field("boolean"), "officerTitle": _label(200, nullable=True),
        "ownerCik": Field("regex", pattern=_CIK), "ownerName": _label(200),
    },
    "sec_form4_index_days": {
        "complete": Field("boolean"), "entriesDone": C, "entriesListed": C, "indexDay": D,
    },
    "company_fundamentals": {
        "accessionNumber": Field("regex", pattern=_ACCESSION), "cik": Field("regex", pattern=_CIK),
        "filedOn": D, "fiscalPeriod": Field("enum", values=FUNDAMENTAL_PERIODS),
        "fiscalYear": Field("int", min=1900, max=2200), "formType": Field("enum", values=FUNDAMENTAL_FORM_TYPES),
        "metric": Field("enum", values=FUNDAMENTAL_METRICS), "periodEnd": D,
        "source": Field("enum", values=("sec_edgar",)), "symbol": SYM,
        "unit": Field("enum", values=FUNDAMENTAL_UNITS), "value": F,
    },
    "corporate_actions": {
        "actionType": Field("enum", values=CORPORATE_ACTION_TYPES), "amount": PRICE,
        "currency": Field("regex", nullable=True, pattern=_CURRENCY), "exDate": D,
        "source": Field("enum", values=("yahoo",)),
        "splitDenominator": Field("finite", nullable=True, positive=True),
        "splitNumerator": Field("finite", nullable=True, positive=True),
        "symbol": SYM,
    },
    "ais_vessels": {
        "callSign": _label(32, nullable=True),
        "cogDegrees": Field("finite", nullable=True, min=0, max=360),
        "coverageRegion": Field("enum", values=AIS_COVERAGE_REGIONS),
        "destination": _label(120, nullable=True),
        "draughtMeters": Field("finite", nullable=True, nonnegative=True),
        "headingDegrees": Field("int", nullable=True, min=0, max=359),
        "imo": Field("int", nullable=True, min=1, max=2_147_483_647),
        "isMoving": Field("boolean"),
        "latitude": Field("finite", min=-90, max=90),
        "longitude": Field("finite", min=-180, max=180),
        "mmsi": Field("regex", pattern=_MMSI),
        "navStatus": Field("int", nullable=True, min=0, max=15),
        "observedAt": Field("timestamp"),
        "shipCategory": Field("enum", values=AIS_CATEGORIES),
        "shipTypeCode": Field("int", nullable=True, min=0, max=255),
        "sogKnots": Field("finite", nullable=True, nonnegative=True),
        "source": Field("enum", values=("digitraffic",)),
        "vesselName": _label(120, nullable=True),
    },
    "fomc_statements": {
        "bodySha256": Field("regex", pattern=_SHA256),
        "bodyText": _label(32_000),
        "meetingDate": D,
        "source": Field("enum", values=("federal_reserve",)),
        "sourceUrl": Field("regex", pattern=_HTTPS_URL),
        "targetRateHigh": Field("finite", nullable=True, min=0, max=30),
        "targetRateLow": Field("finite", nullable=True, min=0, max=30),
        "title": _label(300),
        "wordCount": Field("int", min=1, max=_PG_INT4_MAX),
    },
    "fomc_dot_plot": {
        "horizon": Field("regex", pattern=_DOT_HORIZON),
        "median": Field("finite"),
        "meetingDate": D,
        "rangeHigh": Field("finite", nullable=True),
        "rangeLow": Field("finite", nullable=True),
        "source": Field("enum", values=("federal_reserve",)),
        "sourceUrl": Field("regex", pattern=_HTTPS_URL),
        "variable": Field("enum", values=FOMC_DOT_VARIABLES),
    },
    "sec_forensic_sections": {
        "accessionNumber": Field("regex", pattern=_ACCESSION),
        "auditorChangeHits": Field("int", min=0, max=_PG_INT4_MAX),
        "cik": Field("regex", pattern=_CIK),
        "excerpt": Field("text", max=8_000),
        "filedOn": D,
        "formType": Field("enum", values=SEC_FORENSIC_FORMS),
        "goingConcernHits": Field("int", min=0, max=_PG_INT4_MAX),
        "liquidityStressHits": Field("int", min=0, max=_PG_INT4_MAX),
        "materialWeaknessHits": Field("int", min=0, max=_PG_INT4_MAX),
        "offBalanceSheetHits": Field("int", min=0, max=_PG_INT4_MAX),
        "relatedPartyHits": Field("int", min=0, max=_PG_INT4_MAX),
        "reportDate": Field("date", nullable=True),
        "restatementHits": Field("int", min=0, max=_PG_INT4_MAX),
        "secInquiryHits": Field("int", min=0, max=_PG_INT4_MAX),
        "sectionKey": Field("enum", values=SEC_FORENSIC_SECTIONS),
        "sectionSha256": Field("regex", pattern=_SHA256),
        "source": Field("enum", values=("sec_edgar",)),
        "sourceUrl": Field("regex", pattern=_HTTPS_URL),
        "symbol": SYM,
        "wordCount": Field("int", min=0, max=_PG_INT4_MAX),
    },
    "sec_equity_catalysts": {
        "accessionNumber": Field("regex", pattern=_ACCESSION),
        "catalystKind": Field("enum", values=SEC_CATALYST_KINDS),
        "cik": Field("regex", pattern=_CIK),
        "companyName": _label(240),
        "eventDate": Field("date", nullable=True),
        "filedOn": D,
        "formType": Field("enum", values=SEC_CATALYST_FORMS),
        "lockupBasis": Field("enum", nullable=True, values=LOCKUP_BASES),
        "lockupDays": Field("int", nullable=True, min=1, max=1825),
        "offeringAmountUsd": Field("finite", nullable=True, positive=True),
        "sharesOffered": Field("finite", nullable=True, positive=True),
        "source": Field("enum", values=("sec_edgar",)),
        "sourceUrl": Field("regex", pattern=_HTTPS_URL),
        "summary": _label(500, nullable=True),
        "symbol": Field("regex", nullable=True, pattern=SYMBOL),
    },
}

# Primary keys (docs/vertex-rebuild/openbb.md, migration 0064); rows are de-duplicated on them.
KEYS: dict[str, tuple[str, ...]] = {
    "daily_series": ("seriesId", "date"),
    "daily_bars": ("symbol", "date"),
    "vx_curve": ("asOf", "contractMonth"),
    "option_iv_daily": ("asOf", "underlying"),
    "option_iv_term": ("asOf", "underlying", "expiration"),
    "cot_positions": ("reportDate", "marketCode", "category"),
    "macro_points": ("seriesId", "date"),
    "event_calendar": ("source", "eventKey"),
    "finra_otc_weekly": ("weekStart", "symbol", "venue"),
    "short_interest": ("settlementDate", "symbol"),
    "short_volume_daily": ("date", "symbol"),
    "sec_filings": ("accessionNumber", "symbol"),
    "sec_ftd": ("settlementDate", "symbol"),
    "sec_13f_holdings": ("filerCik", "periodEnding", "cusip", "optionType"),
    "sec_13f_filings": ("accessionNumber",),
    "cusip_symbols": ("cusip", "symbol"),
    "factor_returns": ("date", "frequency", "factor"),
    "congress_trades": ("chamber", "docId", "rowNumber"),
    "congress_filings": ("chamber", "docId"),
    "sec_form4_filings": ("accessionNumber",),
    "sec_form4_transactions": ("accessionNumber", "rowNumber"),
    "sec_form4_owners": ("accessionNumber", "ownerCik"),
    "sec_form4_index_days": ("indexDay",),
    "company_fundamentals": ("symbol", "periodEnd", "formType", "metric"),
    "corporate_actions": ("symbol", "exDate", "actionType"),
    "ais_vessels": ("mmsi",),
    "fomc_statements": ("meetingDate",),
    "fomc_dot_plot": ("meetingDate", "variable", "horizon"),
    "sec_forensic_sections": ("symbol", "accessionNumber", "sectionKey"),
    "sec_equity_catalysts": ("accessionNumber", "catalystKind"),
}


def row_problem(table: str, row: dict[str, Any]) -> str | None:
    """Return why `row` fails the table's row schema, or None when it passes."""
    fields = TABLES[table]
    if set(row) != set(fields):
        extra = sorted(set(row) - set(fields))
        missing = sorted(set(fields) - set(row))
        return f"keys differ (extra {extra}, missing {missing})"
    for name, rule in fields.items():
        if not rule.check(row[name]):
            return f"{name}={row[name]!r}"
    if table == "daily_bars" and not (row["low"] <= min(row["open"], row["close"]) and row["high"] >= max(row["open"], row["close"])):
        return "low <= open, close <= high does not hold"
    if table == "option_iv_term" and row["expiration"] < row["asOf"]:
        return "expiration before asOf"
    if table in ("congress_trades", "congress_filings"):
        return _congress_problem(table, row)
    if table.startswith("sec_form4_"):
        return _form4_problem(table, row)
    if table == "corporate_actions":
        is_div = row["actionType"] == "dividend"
        if is_div and (row["splitNumerator"] is not None or row["splitDenominator"] is not None):
            return "dividend must have null splitNumerator and splitDenominator"
        if not is_div and (row["splitNumerator"] is None or row["splitDenominator"] is None):
            return "split must set splitNumerator and splitDenominator"
    if table == "fomc_statements":
        low, high = row["targetRateLow"], row["targetRateHigh"]
        if (low is None) != (high is None):
            return "targetRateLow and targetRateHigh must both be set or both null"
        if low is not None and high is not None and high < low:
            return "targetRateHigh below targetRateLow"
    if table == "fomc_dot_plot":
        low, high = row["rangeLow"], row["rangeHigh"]
        if low is not None and high is not None and low > high:
            return "rangeLow above rangeHigh"
    if table == "sec_equity_catalysts":
        if (row["lockupDays"] is None) != (row["lockupBasis"] is None):
            return "lockupDays and lockupBasis must both be set or both null"
    return None


def _form4_problem(table: str, row: dict[str, Any]) -> str | None:
    """Rules across fields of the Form 4 tables (ledger status, row numbers, index-day counts)."""
    if table == "sec_form4_transactions" and row["rowNumber"] < 1:
        return "rowNumber below 1"
    if table == "sec_form4_filings":
        if (row["status"] == "parsed") != (row["reason"] is None):
            return "reason must be null exactly when status is parsed"
        if row["status"] == "unparsed" and row["rowCount"] != 0:
            return "rowCount must be 0 when unparsed"
        if row["status"] == "parsed" and (row["acceptedAt"] is None or row["issuerCik"] is None):
            return "a parsed filing needs acceptedAt and issuerCik"
    if table == "sec_form4_index_days":
        if row["entriesDone"] > row["entriesListed"]:
            return "entriesDone above entriesListed"
        if row["complete"] != (row["entriesDone"] == row["entriesListed"]):
            return "complete must be true exactly when entriesDone equals entriesListed"
    return None


def _congress_problem(table: str, row: dict[str, Any]) -> str | None:
    """Rules across fields: the doc id form per chamber, and the ledger status rules."""
    pattern = _HOUSE_DOC_ID if row["chamber"] == "house" else _SENATE_DOC_ID
    if not pattern.fullmatch(row["docId"]):
        return f"docId={row['docId']!r} is not a {row['chamber']} document id"
    if table == "congress_trades" and row["rowNumber"] < 1:
        return "rowNumber below 1"
    if table == "congress_filings":
        if (row["status"] == "parsed") != (row["reason"] is None):
            return "reason must be null exactly when status is parsed"
        if row["status"] == "unparsed" and row["rowCount"] != 0:
            return "rowCount must be 0 when unparsed"
    return None


def validate_rows(table: str, rows: Iterable[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[str]]:
    """Keep rows that pass the schema, de-duplicate on the primary key (last wins).

    Returns (rows sorted by key, problems of dropped rows).
    """
    keep: dict[tuple[Any, ...], dict[str, Any]] = {}
    problems: list[str] = []
    key_fields = KEYS[table]
    for row in rows:
        problem = row_problem(table, row)
        if problem is not None:
            problems.append(problem)
            continue
        keep[tuple(row[k] for k in key_fields)] = row
    ordered = [keep[k] for k in sorted(keep, key=_sort_key)]
    return ordered, problems


def _sort_key(key: tuple[Any, ...]) -> tuple[tuple[int, int, str], ...]:
    return tuple((0, part, "") if isinstance(part, int) else (1, 0, str(part)) for part in key)
