"""Macro series metadata (macro_points rows carry it; the server upserts openbb_macro_series)."""

from __future__ import annotations

from typing import Any

from ..values import iso_date, num, rounded

# series id -> (source, name, unit, frequency)
SERIES: dict[str, tuple[str, str, str, str]] = {
    # fed-rates (H.15 / New York Fed reference rates; OpenBB decimals x 100)
    "EFFR": ("federal_reserve", "Effective federal funds rate", "percent", "daily"),
    "SOFR": ("federal_reserve", "Secured overnight financing rate", "percent", "daily"),
    "OBFR": ("federal_reserve", "Overnight bank funding rate", "percent", "daily"),
    "UST1M": ("federal_reserve", "Treasury constant maturity 1 month", "percent", "daily"),
    "UST3M": ("federal_reserve", "Treasury constant maturity 3 months", "percent", "daily"),
    "UST6M": ("federal_reserve", "Treasury constant maturity 6 months", "percent", "daily"),
    "UST1Y": ("federal_reserve", "Treasury constant maturity 1 year", "percent", "daily"),
    "UST2Y": ("federal_reserve", "Treasury constant maturity 2 years", "percent", "daily"),
    "UST5Y": ("federal_reserve", "Treasury constant maturity 5 years", "percent", "daily"),
    "UST10Y": ("federal_reserve", "Treasury constant maturity 10 years", "percent", "daily"),
    "UST30Y": ("federal_reserve", "Treasury constant maturity 30 years", "percent", "daily"),
    # fed-regime
    "NFCI": ("fred", "Chicago Fed National Financial Conditions Index (FRED NFCI)", "index", "weekly"),
    "ANFCI": ("fred", "Chicago Fed Adjusted National Financial Conditions Index (FRED ANFCI)", "index", "weekly"),
    "KCFSI": ("federal_reserve", "Kansas City Fed Financial Stress Index", "index", "monthly"),
    "GSCPI": ("federal_reserve", "New York Fed Global Supply Chain Pressure Index", "index", "monthly"),
    "CBDI": ("federal_reserve", "New York Fed Corporate Bond Market Distress Index", "index", "weekly"),
    "CBDI_IG": ("federal_reserve", "New York Fed Corporate Bond Distress Index, investment grade", "index", "weekly"),
    "CBDI_HY": ("federal_reserve", "New York Fed Corporate Bond Distress Index, high yield", "index", "weekly"),
    "NY_GDP_NOWCAST": ("federal_reserve", "New York Fed Staff Nowcast, real GDP growth (current quarter, SAAR)", "percent", "weekly"),
    "CLEV_CPI_NOWCAST": ("federal_reserve", "Cleveland Fed inflation nowcast, CPI (month over month)", "percent", "monthly"),
    "CLEV_CORE_CPI_NOWCAST": ("federal_reserve", "Cleveland Fed inflation nowcast, core CPI (month over month)", "percent", "monthly"),
    "SOMA_TOTAL": ("federal_reserve", "System Open Market Account holdings, total par value", "usd", "weekly"),
    # treasury-tga
    "TGA": ("us_treasury", "Treasury General Account closing balance (Daily Treasury Statement)", "usd", "daily"),
    # oecd-cli
    "OECD_CLI_USA": ("oecd", "OECD composite leading indicator, United States (amplitude adjusted)", "index", "monthly"),
    # fred-keyless (units as FRED reports them)
    "HY_OAS": ("fred", "ICE BofA US High Yield Index option-adjusted spread (BAMLH0A0HYM2)", "percent", "daily"),
    "IG_OAS": ("fred", "ICE BofA US Corporate Index option-adjusted spread (BAMLC0A0CM)", "percent", "daily"),
    "T10Y3M": ("fred", "10-year minus 3-month Treasury constant maturity (T10Y3M)", "percent", "daily"),
    "T10Y2Y": ("fred", "10-year minus 2-year Treasury constant maturity (T10Y2Y)", "percent", "daily"),
    "RRP": ("fred", "Overnight reverse repurchase agreements, Treasury securities sold (RRPONTSYD)", "billions of usd", "daily"),
    "WALCL": ("fred", "Federal Reserve total assets, Wednesday level (WALCL)", "millions of usd", "weekly"),
    "DTWEXBGS": ("fred", "Nominal broad U.S. dollar index (DTWEXBGS)", "index", "daily"),
    "ICSA": ("fred", "Initial jobless claims, seasonally adjusted (ICSA)", "number", "weekly"),
    "STLFSI4": ("fred", "St. Louis Fed Financial Stress Index (STLFSI4)", "index", "weekly"),
    # macro-sentiment (FRED keyless CSV: Buffett Indicator Z.1 + GDP, consumer stress & unemployment)
    "NCBEILQ027S": (
        "fred",
        "Nonfinancial corporate equities market value (FRED Z.1 NCBEILQ027S)",
        "millions of usd",
        "quarterly",
    ),
    "GDP": ("fred", "Gross domestic product, nominal (FRED GDP)", "billions of usd", "quarterly"),
    "UMCSENT": ("fred", "University of Michigan Consumer Sentiment (FRED UMCSENT)", "index", "monthly"),
    "UNRATE": ("fred", "US Unemployment Rate, seasonally adjusted (FRED UNRATE)", "percent", "monthly"),
    "DRCCLACBS": (
        "fred",
        "Delinquency rate on credit card loans, commercial banks (FRED DRCCLACBS)",
        "percent",
        "quarterly",
    ),
    "REVOLSL": (
        "fred",
        "Revolving consumer credit owned and securitized (FRED REVOLSL)",
        "millions of usd",
        "monthly",
    ),
    "DPSACBW027SBOG": (
        "fred",
        "Deposits, all commercial banks (FRED DPSACBW027SBOG)",
        "billions of usd",
        "weekly",
    ),
    # naaim-exposure (index.naaim.org public embeddable table; 3-month public delay)
    "NAAIM_EXPOSURE": (
        "naaim",
        "NAAIM Exposure Index mean equity exposure (3-month public delay)",
        "percent",
        "weekly",
    ),
    "NAAIM_BEARISH": (
        "naaim",
        "NAAIM Exposure Index most bearish response (3-month public delay)",
        "percent",
        "weekly",
    ),
    "NAAIM_BULLISH": (
        "naaim",
        "NAAIM Exposure Index most bullish response (3-month public delay)",
        "percent",
        "weekly",
    ),
    "NAAIM_STDDEV": (
        "naaim",
        "NAAIM Exposure Index response standard deviation (3-month public delay)",
        "percent",
        "weekly",
    ),
    # cme-futures-oi (product total of the daily workbook; the final figure would get its own id)
    "CME_ES_OI": (
        "cme", "E-mini S&P 500 futures open interest, all contract months, preliminary (CME Daily Volume and Open Interest)",
        "contracts", "daily",
    ),
    "CME_NQ_OI": (
        "cme", "E-mini Nasdaq-100 futures open interest, all contract months, preliminary (CME Daily Volume and Open Interest)",
        "contracts", "daily",
    ),
    # sovereign-yields: ECB daily Euro-area AAA spot yield curve (percent)
    "EUR_AAA_3M": ("ecb", "Euro area AAA sovereign spot yield 3 months", "percent", "daily"),
    "EUR_AAA_1Y": ("ecb", "Euro area AAA sovereign spot yield 1 year", "percent", "daily"),
    "EUR_AAA_2Y": ("ecb", "Euro area AAA sovereign spot yield 2 years", "percent", "daily"),
    "EUR_AAA_5Y": ("ecb", "Euro area AAA sovereign spot yield 5 years", "percent", "daily"),
    "EUR_AAA_10Y": ("ecb", "Euro area AAA sovereign spot yield 10 years", "percent", "daily"),
    "EUR_AAA_20Y": ("ecb", "Euro area AAA sovereign spot yield 20 years", "percent", "daily"),
    "EUR_AAA_30Y": ("ecb", "Euro area AAA sovereign spot yield 30 years", "percent", "daily"),
    # sovereign-yields: OECD MEI 10-year sovereign yields via FRED keyless CSV (monthly, percent)
    "SOV10Y_USA": ("fred", "10-year government bond yield, United States (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_DEU": ("fred", "10-year government bond yield, Germany (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_GBR": ("fred", "10-year government bond yield, United Kingdom (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_JPN": ("fred", "10-year government bond yield, Japan (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_FRA": ("fred", "10-year government bond yield, France (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_ITA": ("fred", "10-year government bond yield, Italy (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_CAN": ("fred", "10-year government bond yield, Canada (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_AUS": ("fred", "10-year government bond yield, Australia (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_CHE": ("fred", "10-year government bond yield, Switzerland (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_ESP": ("fred", "10-year government bond yield, Spain (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_NLD": ("fred", "10-year government bond yield, Netherlands (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_KOR": ("fred", "10-year government bond yield, South Korea (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_SWE": ("fred", "10-year government bond yield, Sweden (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_NOR": ("fred", "10-year government bond yield, Norway (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_NZL": ("fred", "10-year government bond yield, New Zealand (OECD/FRED)", "percent", "monthly"),
    "SOV10Y_MEX": ("fred", "10-year government bond yield, Mexico (OECD/FRED)", "percent", "monthly"),
    # global-macro: G10 + KR 3-month short-term rates via FRED keyless CSV (monthly, percent)
    "SHORT3M_USA": ("fred", "3-month interbank rate, United States (OECD/FRED)", "percent", "monthly"),
    "SHORT3M_EUR": ("fred", "3-month interbank rate, Euro area (OECD/FRED)", "percent", "monthly"),
    "SHORT3M_GBR": ("fred", "3-month interbank rate, United Kingdom (OECD/FRED)", "percent", "monthly"),
    "SHORT3M_JPN": ("fred", "3-month interbank rate, Japan (OECD/FRED)", "percent", "monthly"),
    "SHORT3M_CAN": ("fred", "3-month interbank rate, Canada (OECD/FRED)", "percent", "monthly"),
    "SHORT3M_AUS": ("fred", "3-month interbank rate, Australia (OECD/FRED)", "percent", "monthly"),
    "SHORT3M_CHE": ("fred", "3-month interbank rate, Switzerland (OECD/FRED)", "percent", "monthly"),
    "SHORT3M_KOR": ("fred", "3-month interbank rate, South Korea (OECD/FRED)", "percent", "monthly"),
}

_WB_COUNTRY_NAMES: dict[str, str] = {
    "USA": "United States", "CHN": "China", "DEU": "Germany", "JPN": "Japan",
    "GBR": "United Kingdom", "FRA": "France", "IND": "India", "ITA": "Italy",
    "CAN": "Canada", "BRA": "Brazil", "AUS": "Australia", "KOR": "South Korea",
    "ESP": "Spain", "MEX": "Mexico", "CHE": "Switzerland",
}
for _iso3, _country in _WB_COUNTRY_NAMES.items():
    SERIES[f"WB_GDP_GROWTH_{_iso3}"] = ("worldbank", f"Real GDP growth (annual %), {_country} (World Bank)", "percent", "annual")
    SERIES[f"WB_CPI_YOY_{_iso3}"] = ("worldbank", f"CPI inflation (annual %), {_country} (World Bank)", "percent", "annual")
    SERIES[f"WB_UNEMP_{_iso3}"] = ("worldbank", f"Unemployment rate (% of labor force), {_country} (World Bank)", "percent", "annual")
    SERIES[f"WB_CA_GDP_{_iso3}"] = ("worldbank", f"Current account balance (% of GDP), {_country} (World Bank)", "percent", "annual")


def point(series_id: str, day: Any, value: Any, digits: int = 6) -> dict[str, Any]:
    source, name, unit, frequency = SERIES[series_id]
    return {
        "date": iso_date(day),
        "frequency": frequency,
        "name": name,
        "seriesId": series_id,
        "source": source,
        "unit": unit,
        "value": rounded(value, digits),
    }


def percent_point(series_id: str, day: Any, decimal_value: Any) -> dict[str, Any]:
    """A rate OpenBB returns as a decimal (0.0388), stored in percent (3.88)."""
    value = num(decimal_value)
    return point(series_id, day, None if value is None else rounded(value * 100, 6))
