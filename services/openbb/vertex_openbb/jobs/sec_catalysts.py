"""SEC EDGAR IPO lockup, shelf registration, ATM & secondary catalyst collector (`sec-equity-catalysts`).

Collects free primary SEC EDGAR filings:
- S-1 / S-1/A / F-1 / 424B4 (IPO lockup expiry calendar with explicit vs assumed-180d basis)
- S-3 / S-3ASR / S-3/A / F-3 / 424B5 (shelf registrations, ATM offerings, secondary & resale filings)

Filings that offer only debt (bonds, notes, debt shelves) dilute nobody and give no row. The text rules
are in `sec_catalyst_text`.

All SEC traffic goes through sec_guard (declared User-Agent, <= 8 requests/s).
Research context only; nothing here opens share positions or places orders.
"""

from __future__ import annotations

import asyncio
import json
import re
from datetime import date, timedelta
from typing import Any

from ..context import Context
from ..upstream import UpstreamError
from ..values import cut, iso_date
from .fundamentals import COMPANY_TICKERS_URL, parse_ticker_ciks
from .sec_catalyst_text import (
    HEADLINE_CHARS,
    is_debt_only,
    is_direct_listing,
    is_ipo,
    is_resale,
    is_spac,
    parse_lockup_days,
    parse_offering_amount_usd,
    parse_shares_offered,
    prospectus_date,
)
from .sec_forensic import ARCHIVES_URL, SUBMISSIONS_URL, is_refusal, is_safe_sec_doc, strip_html_to_text

# 424B4 prospectuses that say "initial public offering" and "no public market" (EDGAR full-text search).
EFTS_IPO_URL = (
    "https://efts.sec.gov/LATEST/search-index"
    "?q=%22initial%20public%20offering%22%20%22no%20public%20market%22"
    "&forms=424B4&dateRange=custom&startdt={start}&enddt={end}"
)
EFTS_PAGE_SIZE = 100
_EFTS_MAX_PAGES = 3
# EFTS answers HTTP 500 to a large share of valid requests; each attempt retries once inside http_text.
_EFTS_ATTEMPTS = 4
_EFTS_RETRY_DELAY_S = 1.5
# A 180-day lockup of an IPO filed before this window has already ended.
_IPO_WINDOW_DAYS = 200

_ACCESSION = re.compile(r"^\d{10}-\d{2}-\d{6}$", re.ASCII)
_TICKER = re.compile(r"^[A-Z0-9.^=-]{1,16}$", re.ASCII)
CATALYST_FORMS = frozenset(
    ("S-1", "S-1/A", "F-1", "424B4", "S-3", "S-3ASR", "S-3/A", "F-3", "424B5")
)

_MAX_SEC_HTML_BYTES = 15_000_000
# Large issuers file many bond supplements, which give no row, between two equity filings.
_MAX_FILINGS_PER_SYMBOL = 15
_MAX_EFTS_HITS = 200

_ATM_RE = re.compile(
    r"\b(?:at[- ]the[- ]market|equity distribution agreement|sales agreement|open market sale agreement)\b",
    re.IGNORECASE,
)


def _clean(text: str | None, limit: int) -> str | None:
    if not text:
        return None
    normalized = re.sub(r"\s+", " ", text.replace("\x00", "")).strip()
    if not normalized:
        return None
    return cut(normalized, limit).rstrip()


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

    if is_debt_only(doc_text):
        return None

    lockup_days: int | None = None
    lockup_basis: str | None = None
    event_date: str | None = filed_on

    if form_type in ("424B4", "S-1", "S-1/A", "F-1"):
        priced = form_type == "424B4"
        lockup_days = parse_lockup_days(doc_text)
        if lockup_days is not None:
            lockup_basis = "explicit_prospectus"
        # Holders of a direct listing can usually sell at once: never an IPO with an assumed window.
        if is_ipo(doc_text) and not is_direct_listing(doc_text):
            catalyst_kind = "ipo_lockup_expiry"
            if lockup_days is None and priced and not is_spac(doc_text):
                lockup_days = 180
                lockup_basis = "assumed_180d"
            if lockup_days is not None and priced:
                starts_on = date.fromisoformat(prospectus_date(doc_text, filed_on))
                event_date = (starts_on + timedelta(days=lockup_days)).isoformat()
                summary = (
                    f"{lockup_days}-day IPO lockup expiry parsed from {form_type} prospectus ({name_clean})."
                    if lockup_basis == "explicit_prospectus"
                    else f"Assumed 180-day IPO lockup expiry from {form_type} prospectus ({name_clean})."
                )
            else:
                event_date = None
                if priced:
                    summary = f"SPAC IPO: lockup runs from the business combination, no date yet ({name_clean})."
                elif lockup_days is None:
                    summary = f"{form_type} IPO registration, pricing date and lockup pending ({name_clean})."
                else:
                    summary = f"{form_type} IPO registration specifies {lockup_days}-day lockup, pricing date pending ({name_clean})."
        elif is_direct_listing(doc_text) or is_resale(doc_text):
            catalyst_kind = "resale_registration"
            summary = f"{form_type} selling stockholder resale filing ({name_clean})."
        else:
            catalyst_kind = "secondary_offering"
            lockup_note = f" with a {lockup_days}-day lockup" if lockup_days is not None else ""
            summary = f"{form_type} follow-on equity offering filing{lockup_note} ({name_clean})."
    elif form_type == "424B5":
        if _ATM_RE.search(doc_text[:HEADLINE_CHARS]):
            catalyst_kind = "atm_offering"
            summary = f"424B5 at-the-market (ATM) equity offering supplement ({name_clean})."
        elif is_resale(doc_text):
            catalyst_kind = "resale_registration"
            summary = f"424B5 selling stockholder resale supplement ({name_clean})."
        else:
            catalyst_kind = "secondary_offering"
            summary = f"424B5 prospectus supplement offering ({name_clean})."
    else:
        # S-3, S-3ASR, S-3/A, F-3
        if is_resale(doc_text):
            catalyst_kind = "resale_registration"
            summary = f"{form_type} selling stockholder resale registration ({name_clean})."
        else:
            catalyst_kind = "shelf_registration"
            summary = f"{form_type} shelf registration statement ({name_clean})."

    amount = parse_offering_amount_usd(doc_text)
    # Below its headline, an ATM supplement gives other counts (sold so far, "if sold at $1.14").
    shares = parse_shares_offered(doc_text[:HEADLINE_CHARS] if catalyst_kind == "atm_offering" else doc_text)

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
    recent = (payload.get("filings") or {}).get("recent")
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


def main_tickers(ticker_map: dict[str, int]) -> dict[int, str]:
    """One ticker per CIK: the shortest, so the share (OSPR) and not its unit or warrant (OSPRU, OSPRW)."""
    out: dict[int, str] = {}
    for sym, cik in ticker_map.items():
        if cik not in out or len(sym) < len(out[cik]):
            out[cik] = sym
    return out


def _efts_hits(efts_text: str) -> list[Any]:
    payload = json.loads(efts_text)
    outer = payload.get("hits") if isinstance(payload, dict) else None
    hits = outer.get("hits") if isinstance(outer, dict) else None
    return hits if isinstance(hits, list) else []


def parse_efts_ipo_hits(
    efts_text: str, cik_to_ticker: dict[int, str], first_iso: str
) -> list[dict[str, Any]]:
    """Parse EFTS search hits for recent 424B4 IPO lockup filings."""
    hits = _efts_hits(efts_text)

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
        # A hit can also be an exhibit of the filing (EX-1.1, EX-FILING FEES).
        if str(src.get("file_type") or form).strip().upper() != form:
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
        # EFTS display_names look like "ACME CORP (DE) (ACME, ACMEW) (CIK 0001234567)".
        name_clean = re.sub(r"\s*\(CIK\s+\d+\)\s*$", "", raw_name, flags=re.IGNORECASE).strip()
        tickers = re.search(r"\s*\(([A-Z0-9.^=-]{1,16})(?:,\s*[A-Z0-9.^=, -]+)?\)$", name_clean)
        sym = cik_to_ticker.get(cik_int) or (tickers.group(1) if tickers else None)
        company_only = (name_clean[: tickers.start()].strip() if tickers else "") or name_clean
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
    return out


async def _efts_page(ctx: Context, url: str) -> str | None:
    """One EFTS result page; tries again on a server error, never on a refusal (403, 429)."""
    for attempt in range(1, _EFTS_ATTEMPTS + 1):
        try:
            return await ctx.up.http_text(url, max_bytes=_MAX_SEC_HTML_BYTES)
        except UpstreamError as exc:
            if exc.kind != "error" or is_refusal(exc) or attempt == _EFTS_ATTEMPTS:
                raise
            await asyncio.sleep(_EFTS_RETRY_DELAY_S * attempt)
    return None


async def _efts_ipo_hits(
    ctx: Context, first_iso: str, end_iso: str, cik_to_ticker: dict[int, str]
) -> list[dict[str, Any]]:
    """The IPO prospectuses of the window, newest first, from every EFTS result page."""
    base = EFTS_IPO_URL.format(start=first_iso, end=end_iso)
    by_accession: dict[str, dict[str, Any]] = {}
    more = False
    for page in range(_EFTS_MAX_PAGES):
        url = f"{base}&from={page * EFTS_PAGE_SIZE}" if page else base
        try:
            text = await _efts_page(ctx, url)
            if not text:
                raise UpstreamError("error", "empty SEC EFTS response")
            hits = _efts_hits(text)
        except (UpstreamError, ValueError) as exc:
            if page == 0 or (isinstance(exc, UpstreamError) and is_refusal(exc)):
                raise
            # The hits of the earlier pages are good; the next run reads the rest.
            err = exc if isinstance(exc, UpstreamError) else UpstreamError("error", f"malformed SEC EFTS payload: {exc}")
            ctx.failed(f"sec efts ipo page {page + 1}", err)
            break
        for hit in parse_efts_ipo_hits(text, cik_to_ticker, first_iso):
            by_accession.setdefault(hit["accessionNumber"], hit)
        more = len(hits) >= EFTS_PAGE_SIZE
        if not more:
            break
    newest = sorted(by_accession.values(), key=lambda hit: hit["filedOn"], reverse=True)
    if (more and page == _EFTS_MAX_PAGES - 1) or len(newest) > _MAX_EFTS_HITS:
        ctx.warn(f"sec efts ipo: more prospectuses than one run reads; only {min(len(newest), _MAX_EFTS_HITS)} are read")
    return newest[:_MAX_EFTS_HITS]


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

    cik_to_ticker = main_tickers(ticker_map)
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
            if is_refusal(err):
                return {"sec_equity_catalysts": rows}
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
                if is_refusal(exc):
                    return {"sec_equity_catalysts": rows}

    # 2. Default (market-wide) run: also scan recent IPO 424B4 lockups via SEC EFTS.
    if ctx.symbols is None:
        ipo_first_iso = ctx.start(_IPO_WINDOW_DAYS).isoformat()
        try:
            efts_hits = await _efts_ipo_hits(ctx, ipo_first_iso, end_iso, cik_to_ticker)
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
                    if is_refusal(exc):
                        return {"sec_equity_catalysts": rows}
        except (UpstreamError, ValueError) as exc:
            err = exc if isinstance(exc, UpstreamError) else UpstreamError("error", f"malformed SEC EFTS payload: {exc}")
            ctx.failed("sec efts ipo", err)

    return {"sec_equity_catalysts": rows}
