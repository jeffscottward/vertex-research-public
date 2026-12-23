"""SEC EDGAR IPO lockup, shelf registration, ATM & secondary catalyst collector (`sec-equity-catalysts`).

Collects free primary SEC EDGAR filings:
- S-1 / S-1/A / F-1 / 424B4 (IPO lockup expiry calendar with explicit vs assumed-180d basis)
- S-3 / S-3ASR / S-3/A / F-3 / 424B5 / EFFECT (shelf registrations, ATM offerings, secondary & resale filings)

All SEC traffic goes through sec_guard (declared User-Agent, <= 8 requests/s).
Research context only; nothing here opens share positions or places orders.
"""

from __future__ import annotations

import json
import re
from datetime import date, timedelta
from typing import Any

from ..context import Context
from ..upstream import UpstreamError
from ..values import cut, iso_date, rounded
from .fundamentals import COMPANY_TICKERS_URL, parse_ticker_ciks
from .sec_forensic import ARCHIVES_URL, SUBMISSIONS_URL, is_safe_sec_doc, strip_html_to_text

EFTS_IPO_URL = (
    "https://efts.sec.gov/LATEST/search-index"
    "?q=%22lock-up%22&forms=424B4&dateRange=custom&startdt={start}&enddt={end}"
)

_ACCESSION = re.compile(r"^\d{10}-\d{2}-\d{6}$", re.ASCII)
_TICKER = re.compile(r"^[A-Z0-9.^=-]{1,16}$", re.ASCII)
CATALYST_FORMS = frozenset(
    ("S-1", "S-1/A", "F-1", "424B4", "S-3", "S-3ASR", "S-3/A", "F-3", "424B5", "EFFECT")
)

_MAX_SEC_HTML_BYTES = 15_000_000
_MAX_FILINGS_PER_SYMBOL = 6
_MAX_EFTS_HITS = 25

_LOCKUP_DAYS_RE = re.compile(
    r"(?:lock[- ]?up(?:\s+agreements?|\s+period)?[^.]{0,160}?\b(\d{2,4})\s*(?:calendar\s+)?days\b|"
    r"\b(\d{2,4})\s*(?:calendar\s+)?days\b[^.]{0,120}?lock[- ]?up)",
    re.IGNORECASE,
)
_ATM_RE = re.compile(
    r"\b(?:at[- ]the[- ]market|equity distribution agreement|sales agreement|open market sale agreement)\b",
    re.IGNORECASE,
)
_RESALE_RE = re.compile(
    r"\b(?:selling stockholders?|selling securityholders?|resale by selling)\b",
    re.IGNORECASE,
)
_IPO_RE = re.compile(
    r"\b(?:initial public offering|lock[- ]?up|underwriters?)\b",
    re.IGNORECASE,
)
_DOLLAR_AMOUNT_RE = re.compile(
    r"\$\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(billion|million|thousand)?\b",
    re.IGNORECASE,
)
_SHARES_RE = re.compile(
    r"\b(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(million|billion)?\s+shares\s+of\s+(?:our\s+)?(?:common\s+stock|class\s+[a-z]\s+common|ordinary\s+shares)\b",
    re.IGNORECASE,
)
_MULTIPLIERS = {"thousand": 1_000.0, "million": 1_000_000.0, "billion": 1_000_000_000.0}


def _clean(text: str | None, limit: int) -> str | None:
    if not text:
        return None
    normalized = re.sub(r"\s+", " ", text.replace("\x00", "")).strip()
    if not normalized:
        return None
    return cut(normalized, limit).rstrip()


def parse_lockup_days(text: str) -> int | None:
    """Extract an explicit lockup window in days (30..1095) from prospectus text."""
    for match in _LOCKUP_DAYS_RE.finditer(text):
        raw = match.group(1) or match.group(2)
        if not raw:
            continue
        days = int(raw)
        if 30 <= days <= 1095:
            return days
    return None


def parse_offering_amount_usd(text: str) -> float | None:
    """Extract the largest plausible offering dollar amount (USD >= $100k, <= $1T) from header text."""
    best: float | None = None
    header = text[:20_000]
    for match in _DOLLAR_AMOUNT_RE.finditer(header):
        raw_num = match.group(1).replace(",", "")
        unit = (match.group(2) or "").lower()
        try:
            val = float(raw_num) * _MULTIPLIERS.get(unit, 1.0)
        except ValueError:
            continue
        if 100_000.0 <= val <= 1_000_000_000_000.0:
            if best is None or val > best:
                best = val
    return rounded(best, 2) if best is not None else None


def parse_shares_offered(text: str) -> float | None:
    """Extract offered share count (>= 1,000, <= 100B) from header text."""
    header = text[:20_000]
    for match in _SHARES_RE.finditer(header):
        raw_num = match.group(1).replace(",", "")
        unit = (match.group(2) or "").lower()
        try:
            val = float(raw_num) * _MULTIPLIERS.get(unit, 1.0)
        except ValueError:
            continue
        if 1_000.0 <= val <= 100_000_000_000.0:
            return rounded(val, 2)
    return None


def classify_catalyst_filing(
    *,
    accession_number: str,
    cik: int,
    company_name: str,
    filed_on: str,
    form_type: str,
    source_url: str,
    symbol: str | None,
    doc_text: str,
) -> dict[str, Any] | None:
    """Classify one SEC registration/prospectus filing into a `sec_equity_catalysts` row."""
    if not _ACCESSION.match(accession_number) or form_type not in CATALYST_FORMS:
        return None
    name_clean = _clean(company_name, 240)
    if not name_clean:
        return None
    sym_clean = symbol.strip().upper() if symbol else None
    if sym_clean and not _TICKER.match(sym_clean):
        sym_clean = None

    lockup_days: int | None = None
    lockup_basis: str | None = None
    event_date: str | None = filed_on

    if form_type == "424B4":
        explicit_days = parse_lockup_days(doc_text)
        if explicit_days is not None:
            catalyst_kind = "ipo_lockup_expiry"
            lockup_days = explicit_days
            lockup_basis = "explicit_prospectus"
            event_date = (date.fromisoformat(filed_on) + timedelta(days=explicit_days)).isoformat()
            summary = f"{explicit_days}-day IPO lockup expiry parsed from 424B4 prospectus ({name_clean})."
        elif _IPO_RE.search(doc_text[:30_000]):
            catalyst_kind = "ipo_lockup_expiry"
            lockup_days = 180
            lockup_basis = "assumed_180d"
            event_date = (date.fromisoformat(filed_on) + timedelta(days=180)).isoformat()
            summary = f"Assumed 180-day IPO lockup expiry from 424B4 prospectus ({name_clean})."
        else:
            catalyst_kind = "secondary_offering"
            summary = f"424B4 final prospectus filing ({name_clean})."
    elif form_type in ("S-1", "S-1/A", "F-1"):
        explicit_days = parse_lockup_days(doc_text)
        if _RESALE_RE.search(doc_text[:30_000]) and explicit_days is None:
            catalyst_kind = "resale_registration"
            summary = f"{form_type} resale registration statement ({name_clean})."
        elif explicit_days is not None:
            catalyst_kind = "ipo_lockup_expiry"
            lockup_days = explicit_days
            lockup_basis = "explicit_prospectus"
            event_date = None
            summary = f"{form_type} registration specifies {explicit_days}-day lockup (pricing date pending)."
        else:
            catalyst_kind = "secondary_offering"
            summary = f"{form_type} equity registration statement ({name_clean})."
    elif form_type == "424B5":
        if _ATM_RE.search(doc_text[:40_000]):
            catalyst_kind = "atm_offering"
            summary = f"424B5 at-the-market (ATM) equity offering supplement ({name_clean})."
        elif _RESALE_RE.search(doc_text[:30_000]):
            catalyst_kind = "resale_registration"
            summary = f"424B5 selling stockholder resale supplement ({name_clean})."
        else:
            catalyst_kind = "secondary_offering"
            summary = f"424B5 prospectus supplement offering ({name_clean})."
    else:
        # S-3, S-3ASR, S-3/A, F-3, EFFECT
        if _RESALE_RE.search(doc_text[:30_000]):
            catalyst_kind = "resale_registration"
            summary = f"{form_type} selling stockholder resale registration ({name_clean})."
        else:
            catalyst_kind = "shelf_registration"
            summary = f"{form_type} shelf registration statement ({name_clean})."

    amount = parse_offering_amount_usd(doc_text)
    shares = parse_shares_offered(doc_text)

    return {
        "accessionNumber": accession_number,
        "catalystKind": catalyst_kind,
        "cik": str(cik),
        "companyName": name_clean,
        "eventDate": event_date,
        "filedOn": filed_on,
        "formType": form_type,
        "lockupBasis": lockup_basis,
        "lockupDays": lockup_days,
        "offeringAmountUsd": amount,
        "sharesOffered": shares,
        "source": "sec_edgar",
        "sourceUrl": source_url,
        "summary": _clean(summary, 500),
        "symbol": sym_clean,
    }


def pick_catalyst_filings(
    submissions_text: str, first_iso: str, max_filings: int = _MAX_FILINGS_PER_SYMBOL
) -> tuple[str, list[dict[str, str]]]:
    """Extract company name and recent registration/prospectus filings from SEC submissions."""
    payload = json.loads(submissions_text)
    if not isinstance(payload, dict):
        return ("", [])
    company_name = str(payload.get("name") or "").strip()
    recent = payload.get("filings", {}).get("recent", {})
    if not isinstance(recent, dict):
        return (company_name, [])

    forms = recent.get("form") or []
    accessions = recent.get("accessionNumber") or []
    filed_dates = recent.get("filingDate") or []
    primary_docs = recent.get("primaryDocument") or []

    picked: list[dict[str, str]] = []
    n = min(len(forms), len(accessions), len(filed_dates), len(primary_docs))
    for i in range(n):
        form = str(forms[i]).strip().upper()
        if form not in CATALYST_FORMS:
            continue
        filed = iso_date(filed_dates[i])
        if not filed or filed < first_iso:
            continue
        accn = str(accessions[i]).strip()
        if not _ACCESSION.match(accn):
            continue
        doc = str(primary_docs[i]).strip()
        if not is_safe_sec_doc(doc):
            continue
        picked.append(
            {
                "accessionNumber": accn,
                "filedOn": filed,
                "formType": form,
                "primaryDocument": doc,
            }
        )
        if len(picked) >= max_filings:
            break
    return (company_name, picked)


def parse_efts_ipo_hits(
    efts_text: str, cik_to_ticker: dict[int, str], first_iso: str
) -> list[dict[str, Any]]:
    """Parse EFTS search hits for recent 424B4 IPO lockup filings."""
    payload = json.loads(efts_text)
    if not isinstance(payload, dict):
        return []
    hits = payload.get("hits", {}).get("hits", [])
    if not isinstance(hits, list):
        return []

    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for hit in hits:
        if not isinstance(hit, dict):
            continue
        src = hit.get("_source")
        if not isinstance(src, dict):
            continue
        accn = str(src.get("adsh") or "").strip()
        if not _ACCESSION.match(accn) or accn in seen:
            continue
        form = str(src.get("form") or "").strip().upper()
        if form not in CATALYST_FORMS:
            continue
        filed = iso_date(src.get("file_date"))
        if not filed or filed < first_iso:
            continue
        ciks = src.get("ciks") or []
        if not isinstance(ciks, list) or not ciks:
            continue
        cik_digits = re.sub(r"\D", "", str(ciks[0]))
        if not cik_digits or len(cik_digits) > 10:
            continue
        cik_int = int(cik_digits)
        names = src.get("display_names") or []
        raw_name = str(names[0]) if isinstance(names, list) and names else f"CIK {cik_int}"
        # EFTS display_names often look like "ACME CORP (DE) (ACME) (CIK 0001234567)"
        name_clean = re.sub(r"\s*\(CIK\s+\d+\)\s*$", "", raw_name, flags=re.IGNORECASE).strip()
        paren_tokens = re.findall(r"\(([A-Z0-9.^=-]{1,16})\)", name_clean)
        sym = cik_to_ticker.get(cik_int) or (paren_tokens[-1] if paren_tokens else None)
        company_only = re.sub(r"\s*\([A-Z0-9.^=-]{1,16}\)\s*$", "", name_clean).strip() or name_clean
        raw_id = str(hit.get("_id") or "")
        doc = raw_id.split(":", 1)[1].strip() if ":" in raw_id else ""
        if not is_safe_sec_doc(doc):
            continue
        seen.add(accn)
        out.append(
            {
                "accessionNumber": accn,
                "cik": cik_int,
                "companyName": company_only,
                "filedOn": filed,
                "formType": form,
                "primaryDocument": doc,
                "symbol": sym,
            }
        )
        if len(out) >= _MAX_EFTS_HITS:
            break
    return out


async def sec_equity_catalysts(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """SEC EDGAR IPO lockup expiries & S-3/ATM/secondary dilution catalysts -> sec_equity_catalysts."""
    start = ctx.start(365)
    first_iso = start.isoformat()
    end_iso = ctx.today.isoformat()
    symbols = ctx.symbols if ctx.symbols is not None else ctx.stocks
    rows = ctx.table("sec_equity_catalysts")

    try:
        tickers_text = await ctx.up.http_text(COMPANY_TICKERS_URL, max_bytes=_MAX_SEC_HTML_BYTES)
        if not tickers_text:
            ctx.failed("sec company_tickers", UpstreamError("error", "empty SEC company tickers response"))
            return {"sec_equity_catalysts": rows}
        ticker_map = parse_ticker_ciks(tickers_text)
        if not ticker_map:
            ctx.failed("sec company_tickers", UpstreamError("error", "empty SEC company tickers map"))
            return {"sec_equity_catalysts": rows}
    except (UpstreamError, ValueError) as exc:
        err = exc if isinstance(exc, UpstreamError) else UpstreamError("error", f"malformed SEC company tickers payload: {exc}")
        ctx.failed("sec company_tickers", err)
        return {"sec_equity_catalysts": rows}

    cik_to_ticker = {cik: sym for sym, cik in ticker_map.items()}
    seen_accessions: set[str] = set()
    seen_ciks: set[int] = set()

    # 1. Tracked symbols: shelf registrations, ATMs, secondaries, and lockups via submissions.
    for sym in symbols:
        cik_int = ticker_map.get(sym)
        if cik_int is None:
            ctx.warn(f"sec-equity-catalysts {sym}: ticker not in SEC company tickers index")
            continue
        if cik_int in seen_ciks:
            continue
        seen_ciks.add(cik_int)
        sub_url = SUBMISSIONS_URL.format(cik=cik_int)
        try:
            sub_text = await ctx.up.http_text(sub_url, max_bytes=_MAX_SEC_HTML_BYTES)
            if not sub_text:
                ctx.failed(f"sec submissions {sym}", UpstreamError("not_found", f"HTTP 404 for {sym}"))
                continue
            company_name, filings = pick_catalyst_filings(sub_text, first_iso)
            ctx.ok()
        except (UpstreamError, ValueError) as exc:
            err = exc if isinstance(exc, UpstreamError) else UpstreamError("error", f"malformed SEC submissions payload: {exc}")
            ctx.failed(f"sec submissions {sym}", err)
            continue

        for filing in filings:
            accn = filing["accessionNumber"]
            if accn in seen_accessions:
                continue
            seen_accessions.add(accn)
            accn_nodash = accn.replace("-", "")
            doc_url = ARCHIVES_URL.format(cik=cik_int, accn_nodash=accn_nodash, doc=filing["primaryDocument"])
            try:
                html = await ctx.up.http_text(doc_url, max_bytes=_MAX_SEC_HTML_BYTES)
                if not html:
                    ctx.failed(f"sec catalyst {sym} {accn}", UpstreamError("not_found", f"HTTP 404 for {accn}"))
                    continue
                doc_text = strip_html_to_text(html)
                ctx.take(
                    f"sec catalyst {sym} {accn}",
                    [doc_url],
                    lambda a=accn, c=cik_int, cn=company_name or sym, fl=filing, u=doc_url, s=sym, dt=doc_text: (
                        [row]
                        if (
                            row := classify_catalyst_filing(
                                accession_number=a,
                                cik=c,
                                company_name=cn,
                                filed_on=fl["filedOn"],
                                form_type=fl["formType"],
                                source_url=u,
                                symbol=s,
                                doc_text=dt,
                            )
                        )
                        is not None
                        else []
                    ),
                    rows,
                    expect_rows=False,
                )
            except UpstreamError as exc:
                ctx.failed(f"sec catalyst {sym} {accn}", exc)

    # 2. Default (market-wide) run: also scan recent IPO 424B4 lockups via SEC EFTS.
    if ctx.symbols is None:
        efts_url = EFTS_IPO_URL.format(start=first_iso, end=end_iso)
        try:
            efts_text = await ctx.up.http_text(efts_url, max_bytes=_MAX_SEC_HTML_BYTES)
            if efts_text:
                efts_hits = parse_efts_ipo_hits(efts_text, cik_to_ticker, first_iso)
                ctx.ok()
                for hit in efts_hits:
                    accn = hit["accessionNumber"]
                    if accn in seen_accessions:
                        continue
                    seen_accessions.add(accn)
                    cik_int = hit["cik"]
                    accn_nodash = accn.replace("-", "")
                    doc_url = ARCHIVES_URL.format(cik=cik_int, accn_nodash=accn_nodash, doc=hit["primaryDocument"])
                    try:
                        html = await ctx.up.http_text(doc_url, max_bytes=_MAX_SEC_HTML_BYTES)
                        if not html:
                            ctx.failed(f"sec ipo lockup {accn}", UpstreamError("not_found", f"HTTP 404 for {accn}"))
                            continue
                        doc_text = strip_html_to_text(html)
                        ctx.take(
                            f"sec ipo lockup {accn}",
                            [doc_url],
                            lambda a=accn, c=cik_int, h=hit, u=doc_url, dt=doc_text: (
                                [row]
                                if (
                                    row := classify_catalyst_filing(
                                        accession_number=a,
                                        cik=c,
                                        company_name=h["companyName"],
                                        filed_on=h["filedOn"],
                                        form_type=h["formType"],
                                        source_url=u,
                                        symbol=h["symbol"],
                                        doc_text=dt,
                                    )
                                )
                                is not None
                                else []
                            ),
                            rows,
                            expect_rows=False,
                        )
                    except UpstreamError as exc:
                        ctx.failed(f"sec ipo lockup {accn}", exc)
        except (UpstreamError, ValueError) as exc:
            err = exc if isinstance(exc, UpstreamError) else UpstreamError("error", f"malformed SEC EFTS payload: {exc}")
            ctx.failed("sec efts ipo", err)

    return {"sec_equity_catalysts": rows}
