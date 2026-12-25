"""SEC EDGAR 10-K / 10-Q forensic section collector (`sec-forensic-filings`).

Extracts Item 1A Risk Factors, MD&A (Item 7 / Item 2), and Auditor / Controls sections from
primary SEC EDGAR HTML filings, computes deterministic red-flag hit counts across 8 forensic
categories, hashes the normalized full section text, and stores a bounded excerpt for diffing.

All SEC traffic goes through sec_guard (declared User-Agent, <= 8 requests/s).
Research context only; nothing here places orders.
"""

from __future__ import annotations

import hashlib
import json
import re
from html.parser import HTMLParser
from typing import Any

from ..context import Context
from ..upstream import UpstreamError
from ..values import cut, iso_date
from .fundamentals import COMPANY_TICKERS_URL, parse_ticker_ciks

SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik:010d}" + ".json"
ARCHIVES_URL = "https://www.sec.gov/Archives/edgar/data/{cik}/{accn_nodash}/{doc}"

_ACCESSION = re.compile(r"^\d{10}-\d{2}-\d{6}$", re.ASCII)
_SAFE_DOC_PATH = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,160}$", re.ASCII)
_ALLOWED_FORMS = frozenset(("10-K", "10-Q"))
_MAX_SEC_HTML_BYTES = 15_000_000
# The whole section in practice (the longest seen is about 260,000 characters), so a diff misses nothing.
_MAX_EXCERPT_CHARS = 400_000
_MAX_SECTION_CHARS = 1_000_000
# A heading with fewer characters of text behind it is an entry of the table of contents.
_MIN_SECTION_BODY_CHARS = 60
EXPECTED_SECTIONS = ("risk_factors", "mda", "auditor_controls")
_MAX_FILINGS_PER_FORM = 2


def is_refusal(exc: UpstreamError) -> bool:
    """SEC refused the client (403, or 429 after the retry). Fair access: stop the job at once."""
    return exc.kind in ("forbidden", "blocked") or "HTTP 429" in exc.message


def is_safe_sec_doc(doc: str) -> bool:
    """Validate an SEC EDGAR primary document path segment (no traversal, query, or fragment)."""
    return bool(_SAFE_DOC_PATH.fullmatch(doc)) and ".." not in doc and "//" not in doc


# Deterministic forensic red-flag patterns scanned on full extracted section text.
RED_FLAG_PATTERNS: dict[str, re.Pattern[str]] = {
    "goingConcernHits": re.compile(
        r"\b(?:going concern|substantial doubt(?: about)? (?:the company'?s|our) ability to continue)\b",
        re.IGNORECASE,
    ),
    # A stated weakness only. Every audited 10-K names the "risk that a material weakness exists", and
    # risk factors say "if we identify a material weakness" (`_HYPOTHETICAL_RE`).
    "materialWeaknessHits": re.compile(
        r"\b(?:material weakness(?:es)?|internal control(?:s)? over financial reporting (?:was|were) not effective|"
        r"disclosure controls and procedures were not effective)\b",
        re.IGNORECASE,
    ),
    "restatementHits": re.compile(
        r"\b(?:restat(?:ement|ed|ing) (?:of )?(?:our |the )?(?:previously issued |prior |historical )?financial statements|"
        r"non-reliance on previously issued|revision of previously issued financial statements)\b",
        re.IGNORECASE,
    ),
    "auditorChangeHits": re.compile(
        r"\b(?:change in certifying accountant|dismissed .{0,40} independent registered|"
        r"resigned as .{0,40} independent registered)\b",
        re.IGNORECASE,
    ),
    "secInquiryHits": re.compile(
        r"\b(?:wells notice|formal investigation by the sec|sec investigation|"
        r"enforcement action by the sec|subpoena from the (?:sec|doj|department of justice))\b",
        re.IGNORECASE,
    ),
    "liquidityStressHits": re.compile(
        r"\b(?:covenant breach|breach of (?:financial )?covenants?|event of default|"
        r"forbearance agreement|debt restructuring|unable to meet (?:our )?(?:debt|liquidity) obligations)\b",
        re.IGNORECASE,
    ),
    "relatedPartyHits": re.compile(
        r"\b(?:related[- ]party transaction(?:s)?|variable interest entit(?:y|ies))\b",
        re.IGNORECASE,
    ),
    "offBalanceSheetHits": re.compile(
        r"\b(?:off[- ]balance[- ]sheet|unconsolidated (?:entity|entities|joint venture)|guarantee obligation(?:s)?)\b",
        re.IGNORECASE,
    ),
}

_HYPOTHETICAL_RE = re.compile(
    r"\b(?:risk\s+that|if|whether|cannot\s+assure\s+you\s+that|no\s+assurance\s+that|identification\s+of)\b[^.;]{0,120}$"
    r"|\b(?:no|any|without)\s+(?:\w+,?\s+){0,3}$"
    r"|\b(?:not|never)\s+(?:\w+\s+){0,3}(?:identif\w+|discover\w*|find|found|aware|have|had|result\w*|constitut\w+)\b[^.;]{0,60}$"
    r"|\b(?:could|may|might|would)\s+(?:\w+\s+){0,3}(?:identify|discover|have|find|result\s+in|constitute)\b[^.;]{0,120}$",
    re.IGNORECASE,
)
# "A material weakness is a deficiency, or a combination of deficiencies, ..." only defines the term.
_DEFINITION_RE = re.compile(r"^\s+(?:is|means|as)\s+(?:a|an)\s+(?:control\s+)?(?:deficiency|combination)", re.IGNORECASE)

# Line-anchored heading regexes prevent in-body cross-references ("see Item 1A. Risk Factors")
# from hijacking section extraction.
_RISK_START = re.compile(r"^\s*item\s+1a[\.\:\-–—\s]+risk\s+factors\b", re.IGNORECASE | re.MULTILINE)
_RISK_END = re.compile(
    r"^\s*item\s+(?:1b|1c|2)[\.\:\-–—\s]+(?:unresolved\s+staff|cybersecurity|properties|unregistered|legal)\b",
    re.IGNORECASE | re.MULTILINE,
)
_MDA_10K_START = re.compile(
    r"^\s*item\s+7[\.\:\-–—\s]+management['’]?s\s+discussion\s+and\s+analysis\b",
    re.IGNORECASE | re.MULTILINE,
)
_MDA_10K_END = re.compile(
    r"^\s*item\s+(?:7a|8)[\.\:\-–—\s]+(?:quantitative\s+and\s+qualitative|financial\s+statements)\b",
    re.IGNORECASE | re.MULTILINE,
)
_MDA_10Q_START = re.compile(
    r"^\s*item\s+2[\.\:\-–—\s]+management['’]?s\s+discussion\s+and\s+analysis\b",
    re.IGNORECASE | re.MULTILINE,
)
_MDA_10Q_END = re.compile(
    r"^\s*item\s+(?:3|4)[\.\:\-–—\s]+(?:quantitative\s+and\s+qualitative|controls\s+and\s+procedures)\b",
    re.IGNORECASE | re.MULTILINE,
)
_CONTROLS_10K_START = re.compile(
    r"^\s*item\s+9a[\.\:\-–—\s]+controls\s+and\s+procedures\b",
    re.IGNORECASE | re.MULTILINE,
)
_AUDITOR_REPORT_START = re.compile(
    r"^\s*report\s+of\s+independent\s+registered\s+public\s+accounting\s+firm\b",
    re.IGNORECASE | re.MULTILINE,
)
# The auditor's report closes with "We have served as the Company's auditor since 2009." Without this end
# the section would run through all notes to the financial statements up to Item 9B.
_AUDITOR_REPORT_END = re.compile(r"\bauditor\s+since\s+\d{4}\b", re.IGNORECASE)
_MAX_AUDITOR_REPORT_CHARS = 15_000
_CONTROLS_10K_END = re.compile(
    r"^\s*item\s+(?:9b|10)[\.\:\-–—\s]+(?:other\s+information|directors)\b",
    re.IGNORECASE | re.MULTILINE,
)
_CONTROLS_10Q_START = re.compile(
    r"^\s*item\s+4[\.\:\-–—\s]+controls\s+and\s+procedures\b",
    re.IGNORECASE | re.MULTILINE,
)
_CONTROLS_10Q_END = re.compile(
    r"^\s*(?:part\s+ii[\.\:\-–—\s]+other\s+information|item\s+1[\.\:\-–—\s]+legal\s+proceedings)\b",
    re.IGNORECASE | re.MULTILINE,
)


class _FilingTextParser(HTMLParser):
    """Strip scripts, styles, and hidden XBRL nodes while preserving paragraph breaks."""

    _SKIP_TAGS = frozenset(("script", "style", "noscript", "ix:hidden"))
    _BLOCK_TAGS = frozenset(("p", "div", "li", "tr", "br", "h1", "h2", "h3", "h4", "section"))

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip = 0
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        if lower in self._SKIP_TAGS:
            self._skip += 1
            return
        if self._skip > 0:
            return
        if lower in self._BLOCK_TAGS:
            self._parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower in self._SKIP_TAGS and self._skip > 0:
            self._skip -= 1

    def handle_data(self, data: str) -> None:
        # A line break inside the HTML source is a space; only block tags start a line. Otherwise a wrapped
        # "see Part II,\nItem 1A. Risk Factors" looks like a heading.
        if self._skip == 0:
            self._parts.append(re.sub(r"\s+", " ", data))

    def text(self) -> str:
        raw = "".join(self._parts).replace("\x00", "")
        lines = [re.sub(r"\s+", " ", line).strip() for line in raw.splitlines()]
        return "\n".join(line for line in lines if line)


def strip_html_to_text(html: str) -> str:
    """Convert SEC EDGAR filing HTML into clean, newline-delimited plain text (strips ix:hidden first)."""
    parser = _FilingTextParser()
    parser.feed(html)
    return parser.text()


_NEXT_ITEM_RE = re.compile(r"^\s*item\s+\d{1,2}[a-c]?\b", re.IGNORECASE | re.MULTILINE)


def _extract_span(text: str, start_re: re.Pattern[str], end_re: re.Pattern[str]) -> str:
    """The longest span from a section heading to its end heading; empty when no heading has text behind it.

    Where the expected end heading is missing, the section ends at the next item of any number.
    """
    best = ""
    for end in (end_re, _NEXT_ITEM_RE):
        for match in start_re.finditer(text):
            end_match = end.search(text, match.end(), match.end() + _MAX_SECTION_CHARS)
            if end_match is None:
                continue
            if len(re.sub(r"[\d\s.|]+", "", text[match.end() : end_match.start()])) < _MIN_SECTION_BODY_CHARS:
                continue
            candidate = text[match.start() : end_match.start()].strip()
            if len(candidate) > len(best):
                best = candidate
        if best:
            return best
    return best


def _auditor_report(text: str) -> str:
    """The first auditor's report that ends with its "auditor since" line, or an empty string."""
    for match in _AUDITOR_REPORT_START.finditer(text):
        tail = text[match.start() : match.start() + _MAX_AUDITOR_REPORT_CHARS]
        end = _AUDITOR_REPORT_END.search(tail)
        if end is not None:
            return tail[: end.end()].strip()
    return ""


def extract_forensic_sections(plain_text: str, form_type: str) -> dict[str, str]:
    """Extract risk_factors, mda, and auditor_controls text blocks from a 10-K or 10-Q."""
    risk = _extract_span(plain_text, _RISK_START, _RISK_END)
    if form_type == "10-K":
        mda = _extract_span(plain_text, _MDA_10K_START, _MDA_10K_END)
        item_9a = _extract_span(plain_text, _CONTROLS_10K_START, _CONTROLS_10K_END)
        controls = "\n".join(part for part in (item_9a, _auditor_report(plain_text)) if part)
    else:
        mda = _extract_span(plain_text, _MDA_10Q_START, _MDA_10Q_END)
        controls = _extract_span(plain_text, _CONTROLS_10Q_START, _CONTROLS_10Q_END)

    if len(controls) < 120:
        matched_lines = [
            line
            for line in plain_text.splitlines()
            if any(
                RED_FLAG_PATTERNS[k].search(line)
                for k in ("goingConcernHits", "materialWeaknessHits", "restatementHits", "auditorChangeHits", "secInquiryHits")
            )
        ]
        if matched_lines:
            controls = "\n".join(matched_lines[:40])

    out: dict[str, str] = {}
    if risk:
        out["risk_factors"] = risk
    if mda:
        out["mda"] = mda
    if controls:
        out["auditor_controls"] = controls
    return out


def _count_material_weakness(text: str) -> int:
    hits = 0
    for match in RED_FLAG_PATTERNS["materialWeaknessHits"].finditer(text):
        lead = text[max(0, match.start() - 160) : match.start()]
        # Only the words of the same sentence can make the weakness hypothetical.
        sentence = re.split(r"[.;\n]", lead)[-1]
        if match.group(0).lower().startswith("material") and (
            _HYPOTHETICAL_RE.search(sentence) or _DEFINITION_RE.search(text[match.end() : match.end() + 60])
        ):
            continue
        hits += 1
    return hits


def count_red_flags(text: str) -> dict[str, int]:
    """Count regex matches for all 8 deterministic forensic red-flag categories."""
    counts = {name: len(pattern.findall(text)) for name, pattern in RED_FLAG_PATTERNS.items()}
    counts["materialWeaknessHits"] = _count_material_weakness(text)
    return counts


def pick_recent_10k_10q(
    submissions_text: str, first_iso: str, max_per_form: int = _MAX_FILINGS_PER_FORM
) -> list[dict[str, str]]:
    """Select the newest 10-K and 10-Q filings on/after `first_iso` from SEC submissions payload."""
    payload = json.loads(submissions_text)
    if not isinstance(payload, dict):
        return []
    recent = (payload.get("filings") or {}).get("recent")
    if not isinstance(recent, dict):
        return []

    forms = recent.get("form") or []
    accessions = recent.get("accessionNumber") or []
    filed_dates = recent.get("filingDate") or []
    report_dates = recent.get("reportDate") or []
    primary_docs = recent.get("primaryDocument") or []

    counts: dict[str, int] = {"10-K": 0, "10-Q": 0}
    picked: list[dict[str, str]] = []
    n = min(len(forms), len(accessions), len(filed_dates), len(primary_docs))
    for i in range(n):
        form = str(forms[i]).strip().upper()
        if form not in _ALLOWED_FORMS or counts[form] >= max_per_form:
            continue
        filed = iso_date(filed_dates[i])
        if not filed or filed < first_iso:
            continue
        accn = str(accessions[i]).strip()
        if not _ACCESSION.match(accn):
            continue
        doc = str(primary_docs[i]).strip()
        if not is_safe_sec_doc(doc) or not doc.lower().endswith((".htm", ".html", ".txt")):
            continue
        report_date = iso_date(report_dates[i]) if i < len(report_dates) else None
        counts[form] += 1
        picked.append(
            {
                "accessionNumber": accn,
                "filedOn": filed,
                "formType": form,
                "primaryDocument": doc,
                "reportDate": report_date or "",
            }
        )
        if all(c >= max_per_form for c in counts.values()):
            break
    return picked


def parse_forensic_filing(
    symbol: str, cik: int, filing: dict[str, str], html: str, url: str
) -> list[dict[str, Any]]:
    """Parse one 10-K or 10-Q HTML document into `sec_forensic_sections` rows."""
    plain = strip_html_to_text(html)
    if not plain:
        return []
    sections = extract_forensic_sections(plain, filing["formType"])
    rows: list[dict[str, Any]] = []
    cik_str = str(cik)
    report_date = filing["reportDate"] or None

    for section_key, text in sections.items():
        hits = count_red_flags(text)
        words = [w for w in re.split(r"\s+", text) if w]
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        excerpt = cut(text, _MAX_EXCERPT_CHARS).rstrip()
        rows.append(
            {
                "accessionNumber": filing["accessionNumber"],
                "auditorChangeHits": hits["auditorChangeHits"],
                "cik": cik_str,
                "excerpt": excerpt,
                "filedOn": filing["filedOn"],
                "formType": filing["formType"],
                "goingConcernHits": hits["goingConcernHits"],
                "liquidityStressHits": hits["liquidityStressHits"],
                "materialWeaknessHits": hits["materialWeaknessHits"],
                "offBalanceSheetHits": hits["offBalanceSheetHits"],
                "relatedPartyHits": hits["relatedPartyHits"],
                "reportDate": report_date,
                "restatementHits": hits["restatementHits"],
                "secInquiryHits": hits["secInquiryHits"],
                "sectionKey": section_key,
                "sectionSha256": digest,
                "source": "sec_edgar",
                "sourceUrl": url,
                "symbol": symbol,
                "wordCount": len(words),
            }
        )
    return rows


async def sec_forensic_filings(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """SEC EDGAR 10-K/10-Q forensic section diffs -> sec_forensic_sections."""
    start = ctx.start(730)
    first_iso = start.isoformat()
    symbols = ctx.symbols if ctx.symbols is not None else ctx.stocks
    rows = ctx.table("sec_forensic_sections")

    try:
        tickers_text = await ctx.up.http_text(COMPANY_TICKERS_URL, max_bytes=_MAX_SEC_HTML_BYTES)
        if not tickers_text:
            ctx.failed("sec company_tickers", UpstreamError("error", "empty SEC company tickers response"))
            return {"sec_forensic_sections": rows}
        ticker_map = parse_ticker_ciks(tickers_text)
        if not ticker_map:
            ctx.failed("sec company_tickers", UpstreamError("error", "empty SEC company tickers map"))
            return {"sec_forensic_sections": rows}
    except (UpstreamError, ValueError) as exc:
        err = exc if isinstance(exc, UpstreamError) else UpstreamError("error", f"malformed SEC company tickers payload: {exc}")
        ctx.failed("sec company_tickers", err)
        return {"sec_forensic_sections": rows}

    for sym in symbols:
        cik_int = ticker_map.get(sym)
        if cik_int is None:
            ctx.warn(f"sec-forensic-filings {sym}: ticker not in SEC company tickers index")
            continue
        sub_url = SUBMISSIONS_URL.format(cik=cik_int)
        try:
            sub_text = await ctx.up.http_text(sub_url, max_bytes=_MAX_SEC_HTML_BYTES)
            if not sub_text:
                ctx.failed(f"sec submissions {sym}", UpstreamError("not_found", f"HTTP 404 for {sym}"))
                continue
            filings = pick_recent_10k_10q(sub_text, first_iso)
            ctx.ok()
        except (UpstreamError, ValueError) as exc:
            err = exc if isinstance(exc, UpstreamError) else UpstreamError("error", f"malformed SEC submissions payload: {exc}")
            ctx.failed(f"sec submissions {sym}", err)
            if is_refusal(err):
                return {"sec_forensic_sections": rows}
            continue

        for filing in filings:
            accn_nodash = filing["accessionNumber"].replace("-", "")
            doc_url = ARCHIVES_URL.format(cik=cik_int, accn_nodash=accn_nodash, doc=filing["primaryDocument"])
            try:
                html = await ctx.up.http_text(doc_url, max_bytes=_MAX_SEC_HTML_BYTES)
                if not html:
                    ctx.failed(
                        f"sec forensic {sym} {filing['accessionNumber']}",
                        UpstreamError("not_found", f"HTTP 404 for {filing['accessionNumber']}"),
                    )
                    continue
                parsed = ctx.take(
                    f"sec forensic {sym} {filing['accessionNumber']}",
                    [html],
                    lambda s=sym, c=cik_int, fl=filing, h=html, u=doc_url: parse_forensic_filing(s, c, fl, h, u),
                    rows,
                    expect_rows=False,
                )
                found = {row["sectionKey"] for row in parsed}
                missing = [key for key in EXPECTED_SECTIONS if key not in found]
                if missing:
                    ctx.warn(
                        f"sec forensic {sym} {filing['formType']} {filing['accessionNumber']}: "
                        f"section not found: {', '.join(missing)}"
                    )
            except UpstreamError as exc:
                ctx.failed(f"sec forensic {sym} {filing['accessionNumber']}", exc)
                if is_refusal(exc):
                    return {"sec_forensic_sections": rows}

    return {"sec_forensic_sections": rows}
