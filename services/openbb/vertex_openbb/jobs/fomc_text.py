"""Federal Reserve FOMC statement text & SEP dot-plot collector (`fed-fomc-text`).

Fetches public keyless HTML pages from federalreserve.gov:
- FOMC calendars index (statement and SEP projection table links)
- FOMC monetary policy statements -> `fomc_statements`
- Summary of Economic Projections (SEP) HTML tables -> `fomc_dot_plot`

Research context only; nothing here places orders.
"""

from __future__ import annotations

import hashlib
import re
from html.parser import HTMLParser
from typing import Any

from ..context import ArgumentError, Context
from ..upstream import UpstreamError
from ..values import cut, iso_date, rounded

FOMC_CALENDARS_URL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
FED_ORIGIN = "https://www.federalreserve.gov"

MAX_STATEMENTS = 40
MAX_SEPS = 20
MAX_BODY_CHARS = 32_000
_MAX_HEAD_LINES = 8
MAX_FED_HTML_BYTES = 2_000_000

_STATEMENT_HREF = re.compile(
    r"(?:https?://www\.federalreserve\.gov)?(/newsevents/pressreleases/monetary(\d{8})a\.htm)",
    re.IGNORECASE,
)
_SEP_HREF = re.compile(
    r"(?:https?://www\.federalreserve\.gov)?(/monetarypolicy/fomcprojtabl(\d{8})\.htm)",
    re.IGNORECASE,
)
# Unicode hyphens and dashes; the Fed writes rates with U+2011 ("3\u20111/2").
_DASHES = str.maketrans(dict.fromkeys("\u2010\u2011\u2012\u2013\u2014\u2015", "-"))
# The same press-release URL pattern also carries other releases ("Statement on Longer-Run Goals").
_POLICY_TITLE_RE = re.compile(r"\bFOMC statement\b", re.IGNORECASE)
_RATE_TOKEN = r"(?:\d+(?:\s*-\s*\d+/\d+|\s+\d+/\d+|\.\d+)?|\d+/\d+)"
# Holds say "at 3-1/2 to 3-3/4 percent"; moves say "by 1/4 percentage point to 3-3/4 to 4 percent".
_TARGET_RANGE_RE = re.compile(
    rf"target range for the federal funds rate(?:\s+by\s+{_RATE_TOKEN}\s+(?:of\s+a\s+)?percentage\s+points?,?)?"
    rf"(?:\s+at|\s+to|\s+of)?\s+({_RATE_TOKEN})\s+to\s+({_RATE_TOKEN})\s+percent",
    re.IGNORECASE,
)
_YEAR_RE = re.compile(r"^\d{4}$", re.ASCII)
_RANGE_PAIR_RE = re.compile(r"(-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)")
_SINGLE_NUM_RE = re.compile(r"^-?\d+(?:\.\d+)?$", re.ASCII)

_SEP_VARIABLES: tuple[tuple[str, str], ...] = (
    ("core pce inflation", "core_pce_inflation"),
    ("pce inflation", "pce_inflation"),
    ("change in real gdp", "real_gdp"),
    ("unemployment rate", "unemployment_rate"),
    ("federal funds rate", "fed_funds_rate"),
)
_PRIOR_ROW_MARKERS = (
    "march projection",
    "june projection",
    "september projection",
    "december projection",
    "prior projection",
    "previous projection",
)
_VOID_TAGS = frozenset(
    ("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr")
)


def _yyyymmdd_to_iso(digits: str) -> str | None:
    if len(digits) != 8 or not digits.isdigit():
        return None
    return iso_date(f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}")


def _clean_text(text: str) -> str:
    no_nul = text.replace("\x00", "")
    return re.sub(r"\s+", " ", no_nul).strip()


def _parse_rate_token(token: str) -> float | None:
    s = _clean_text(token)
    mixed = re.match(r"^(\d+)(?:\s*-\s*|\s+)(\d+)/(\d+)$", s)
    if mixed:
        whole, num, den = int(mixed.group(1)), int(mixed.group(2)), int(mixed.group(3))
        if den <= 0:
            return None
        return rounded(whole + num / den, 4)
    frac = re.match(r"^(\d+)/(\d+)$", s)
    if frac:
        num, den = int(frac.group(1)), int(frac.group(2))
        if den <= 0:
            return None
        return rounded(num / den, 4)
    try:
        return rounded(float(s), 4)
    except ValueError:
        return None


def parse_fomc_target_rate(text: str) -> tuple[float | None, float | None]:
    """Extract the FOMC federal funds target range (low, high) in percent from statement text."""
    match = _TARGET_RANGE_RE.search(text.translate(_DASHES))
    if not match:
        return (None, None)
    low = _parse_rate_token(match.group(1))
    high = _parse_rate_token(match.group(2))
    if low is None or high is None:
        return (None, None)
    if low < 0 or high < low or high > 30:
        return (None, None)
    return (low, high)


def parse_fomc_calendar_links(
    html: str, first_iso: str
) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """Extract (meeting_date, url) pairs for FOMC statements and SEP tables on/after `first_iso`."""
    statements: dict[str, str] = {}
    seps: dict[str, str] = {}

    for match in _STATEMENT_HREF.finditer(html):
        path, digits = match.group(1), match.group(2)
        day = _yyyymmdd_to_iso(digits)
        if day and day >= first_iso:
            statements[day] = f"{FED_ORIGIN}{path}"

    for match in _SEP_HREF.finditer(html):
        path, digits = match.group(1), match.group(2)
        day = _yyyymmdd_to_iso(digits)
        if day and day >= first_iso:
            seps[day] = f"{FED_ORIGIN}{path}"

    stmt_list = sorted(statements.items(), key=lambda pair: pair[0], reverse=True)
    sep_list = sorted(seps.items(), key=lambda pair: pair[0], reverse=True)
    return stmt_list, sep_list


class _StatementParser(HTMLParser):
    """Extract title and clean paragraph text from a Federal Reserve FOMC press release page."""

    _SKIP_TAGS = frozenset(("script", "style", "nav", "header", "footer", "noscript"))
    _BLOCK_TAGS = frozenset(("p", "li", "div", "br", "h1", "h2", "h3", "h4"))

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_title = False
        self._in_h3_title = False
        self._in_article = False
        self._article_depth = 0
        self.title_parts: list[str] = []
        self.heading_parts: list[str] = []
        self.article_parts: list[str] = []
        self.fallback_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if lower in self._SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        if lower == "title":
            self._in_title = True
        if lower in ("h1", "h3") and "title" in attr_map.get("class", "").lower():
            self._in_h3_title = True
        if not self._in_article and attr_map.get("id", "").lower() == "article":
            self._in_article = True
            self._article_depth = 1
        elif self._in_article and lower not in _VOID_TAGS:
            self._article_depth += 1
        if lower in self._BLOCK_TAGS:
            if self._in_article:
                self.article_parts.append("\n")
            self.fallback_parts.append("\n")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        if self._skip_depth > 0:
            return
        if lower in self._BLOCK_TAGS:
            if self._in_article:
                self.article_parts.append("\n")
            self.fallback_parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower in self._SKIP_TAGS:
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return
        if self._skip_depth > 0:
            return
        if lower == "title":
            self._in_title = False
        if lower in ("h1", "h3"):
            self._in_h3_title = False
        if self._in_article and lower not in _VOID_TAGS:
            self._article_depth -= 1
            if self._article_depth <= 0:
                self._in_article = False

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_title:
            self.title_parts.append(data)
        if self._in_h3_title:
            self.heading_parts.append(data)
        if self._in_article:
            self.article_parts.append(data)
        self.fallback_parts.append(data)


def parse_fomc_statement(html: str, meeting_date: str, url: str) -> list[dict[str, Any]]:
    """Parse one FOMC statement HTML page into a `fomc_statements` row; none for another release."""
    parser = _StatementParser()
    parser.feed(html)
    raw_body = "".join(parser.article_parts).strip() or "".join(parser.fallback_parts).strip()
    paragraphs = [_clean_text(p) for p in raw_body.splitlines()]
    lines = [p for p in paragraphs if p]
    # The page head (date, title, release time, "Share") is not statement text and changes every time.
    if "Share" in lines[:_MAX_HEAD_LINES]:
        lines = lines[lines.index("Share") + 1 :]
    body = "\n".join(lines)
    if not body:
        return []
    body = cut(body, MAX_BODY_CHARS).rstrip()
    title = _clean_text("".join(parser.heading_parts)) or _clean_text("".join(parser.title_parts))
    if not title:
        title = f"Federal Reserve FOMC statement ({meeting_date})"
    elif not _POLICY_TITLE_RE.search(title):
        return []
    title = cut(title, 300).rstrip()

    low, high = parse_fomc_target_rate(body)
    words = [w for w in re.split(r"\s+", body) if w]
    digest = hashlib.sha256(body.encode("utf-8")).hexdigest()
    return [
        {
            "bodySha256": digest,
            "bodyText": body,
            "meetingDate": meeting_date,
            "source": "federal_reserve",
            "sourceUrl": url,
            "targetRateHigh": high,
            "targetRateLow": low,
            "title": title,
            "wordCount": len(words),
        }
    ]


class _TableParser(HTMLParser):
    """Extract tables as lists of rows of (text, colspan, rowspan) tuples."""

    _SKIP_TAGS = frozenset(("script", "style", "noscript"))

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip = 0
        self._in_table = 0
        self._in_cell = False
        self._cell_colspan = 1
        self._cell_rowspan = 1
        self._cell_buf: list[str] = []
        self._cur_row: list[tuple[str, int, int]] = []
        self._cur_table: list[list[tuple[str, int, int]]] = []
        self.tables: list[list[list[tuple[str, int, int]]]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        if lower in self._SKIP_TAGS:
            self._skip += 1
            return
        if self._skip > 0:
            return
        if lower == "table":
            self._in_table += 1
            if self._in_table == 1:
                self._cur_table = []
        elif self._in_table == 1 and lower == "tr":
            self._cur_row = []
        elif self._in_table == 1 and lower in ("th", "td"):
            self._in_cell = True
            self._cell_buf = []
            colspan = 1
            rowspan = 1
            for k, v in attrs:
                kl = k.lower()
                if kl == "colspan" and v and v.isdigit():
                    colspan = max(1, min(int(v), 20))
                elif kl == "rowspan" and v and v.isdigit():
                    rowspan = max(1, min(int(v), 20))
            self._cell_colspan = colspan
            self._cell_rowspan = rowspan

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower in self._SKIP_TAGS:
            if self._skip > 0:
                self._skip -= 1
            return
        if self._skip > 0:
            return
        if self._in_table == 1 and lower in ("th", "td") and self._in_cell:
            text = _clean_text("".join(self._cell_buf))
            self._cur_row.append((text, self._cell_colspan, self._cell_rowspan))
            self._in_cell = False
        elif self._in_table == 1 and lower == "tr":
            if self._cur_row:
                self._cur_table.append(self._cur_row)
                self._cur_row = []
        elif lower == "table" and self._in_table > 0:
            if self._in_table == 1 and self._cur_table:
                self.tables.append(self._cur_table)
                self._cur_table = []
            self._in_table -= 1

    def handle_data(self, data: str) -> None:
        if self._skip == 0 and self._in_cell:
            self._cell_buf.append(data)


def _expand_table_grid(raw_table: list[list[tuple[str, int, int]]]) -> list[list[str]]:
    """Expand HTML colspan and rowspan attributes into a 2D aligned cell grid."""
    grid: list[list[str]] = []
    # pending[col] = (remaining_rows, cell_text)
    pending: dict[int, tuple[int, str]] = {}

    for raw_row in raw_table:
        row: list[str] = []
        col = 0
        next_pending: dict[int, tuple[int, str]] = {}

        def _flush_pending() -> None:
            nonlocal col
            while col in pending:
                rem, text = pending.pop(col)
                row.append(text)
                if rem > 1:
                    next_pending[col] = (rem - 1, text)
                col += 1

        for text, colspan, rowspan in raw_row:
            _flush_pending()
            for offset in range(colspan):
                row.append(text)
                if rowspan > 1:
                    next_pending[col + offset] = (rowspan - 1, text)
            col += colspan

        _flush_pending()
        # Carry any remaining pending cells beyond the row's own columns
        for rem_col in sorted(pending):
            while col < rem_col:
                row.append("")
                col += 1
            rem, text = pending[rem_col]
            row.append(text)
            if rem > 1:
                next_pending[rem_col] = (rem - 1, text)
            col += 1

        pending = next_pending
        grid.append(row)
    return grid


def _normalize_horizon(cell: str) -> str | None:
    cleaned = _clean_text(cell).lower()
    if _YEAR_RE.match(cleaned):
        return cleaned
    if "longer" in cleaned and "run" in cleaned:
        return "longer_run"
    return None


def _match_sep_variable(label: str) -> str | None:
    lowered = _clean_text(label).lower()
    if not lowered:
        return None
    if any(marker in lowered for marker in _PRIOR_ROW_MARKERS):
        return None
    for needle, code in _SEP_VARIABLES:
        if needle in lowered:
            return code
    return None


def _parse_range_pair(cell: str) -> tuple[float | None, float | None]:
    match = _RANGE_PAIR_RE.search(cell)
    if not match:
        # All participants gave the same number: one value is both ends.
        single = _clean_text(cell)
        if _SINGLE_NUM_RE.match(single):
            value = rounded(float(single), 4)
            return (value, value)
        return (None, None)
    try:
        low = rounded(float(match.group(1)), 4)
        high = rounded(float(match.group(2)), 4)
    except ValueError:
        return (None, None)
    if low is None or high is None or low > high:
        return (None, None)
    return (low, high)


def parse_sep_projection_table(html: str, meeting_date: str, url: str) -> list[dict[str, Any]]:
    """Parse Fed SEP Table 1 HTML (`fomcprojtablYYYYMMDD.htm`) into `fomc_dot_plot` rows."""
    parser = _TableParser()
    parser.feed(html)

    for raw_table in parser.tables:
        grid = _expand_table_grid(raw_table)
        horizon_row_idx: int | None = None
        median_cols: list[tuple[int, str]] = []
        range_cols: dict[str, int] = {}

        for idx, cells in enumerate(grid[:5]):
            horizons = [(c_idx, _normalize_horizon(val)) for c_idx, val in enumerate(cells)]
            valid = [(c_idx, h) for c_idx, h in horizons if h is not None]
            if len(valid) < 2:
                continue
            first_h = valid[0][1]
            blocks: list[list[tuple[int, str]]] = []
            current: list[tuple[int, str]] = []
            for pair in valid:
                if current and pair[1] == first_h:
                    blocks.append(current)
                    current = [pair]
                else:
                    current.append(pair)
            if current:
                blocks.append(current)
            median_cols = blocks[0]
            if len(blocks) >= 3:
                range_cols = {h: c_idx for c_idx, h in blocks[2]}
            elif len(blocks) == 2:
                range_cols = {h: c_idx for c_idx, h in blocks[1]}
            horizon_row_idx = idx
            break

        if horizon_row_idx is None or not median_cols:
            continue

        rows: list[dict[str, Any]] = []
        seen: set[tuple[str, str]] = set()
        for cells in grid[horizon_row_idx + 1 :]:
            if not cells:
                continue
            variable = _match_sep_variable(cells[0])
            if variable is None:
                continue
            for col_idx, horizon in median_cols:
                if (variable, horizon) in seen or col_idx >= len(cells):
                    continue
                val_text = _clean_text(cells[col_idx])
                if not _SINGLE_NUM_RE.match(val_text):
                    continue
                median = rounded(float(val_text), 4)
                if median is None:
                    continue
                r_low: float | None = None
                r_high: float | None = None
                r_col = range_cols.get(horizon)
                if r_col is not None and r_col < len(cells):
                    r_low, r_high = _parse_range_pair(cells[r_col])
                seen.add((variable, horizon))
                rows.append(
                    {
                        "horizon": horizon,
                        "median": median,
                        "meetingDate": meeting_date,
                        "rangeHigh": r_high,
                        "rangeLow": r_low,
                        "source": "federal_reserve",
                        "sourceUrl": url,
                        "variable": variable,
                    }
                )
        if rows:
            return rows
    return []


async def fomc_text(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """FOMC statements + SEP dot-plot median projections from federalreserve.gov."""
    if ctx.symbols is not None:
        raise ArgumentError("fed-fomc-text takes no --symbols")

    start = ctx.start(540)
    first_iso = start.isoformat()
    stmt_rows = ctx.table("fomc_statements")
    dot_rows = ctx.table("fomc_dot_plot")

    try:
        cal_html = await ctx.up.http_text(FOMC_CALENDARS_URL, max_bytes=MAX_FED_HTML_BYTES)
        if not cal_html:
            ctx.failed("fomc calendars", UpstreamError("error", "empty FOMC calendars HTML"))
            return {"fomc_statements": stmt_rows, "fomc_dot_plot": dot_rows}
        stmt_links, sep_links = parse_fomc_calendar_links(cal_html, first_iso)
    except UpstreamError as exc:
        ctx.failed("fomc calendars", exc)
        return {"fomc_statements": stmt_rows, "fomc_dot_plot": dot_rows}

    ctx.ok()
    for name, links, cap in (("statements", stmt_links, MAX_STATEMENTS), ("SEP tables", sep_links, MAX_SEPS)):
        if len(links) > cap:
            ctx.warn(f"fed-fomc-text: {len(links)} {name} since {first_iso}, only the newest {cap} are read")
            del links[cap:]
    for meeting_date, url in stmt_links:
        try:
            html = await ctx.up.http_text(url, max_bytes=MAX_FED_HTML_BYTES)
            if not html:
                ctx.failed(f"fomc statement {meeting_date}", UpstreamError("not_found", f"HTTP 404 for {meeting_date}"))
                continue
            parsed = ctx.take(
                f"fomc statement {meeting_date}",
                [html],
                lambda h=html, d=meeting_date, u=url: parse_fomc_statement(h, d, u),
                stmt_rows,
                expect_rows=False,
            )
            if parsed and parsed[0]["targetRateLow"] is None:
                ctx.warn(f"fomc statement {meeting_date}: no federal funds target range found in the text")
        except UpstreamError as exc:
            ctx.failed(f"fomc statement {meeting_date}", exc)

    if stmt_links and not stmt_rows:
        ctx.warn("fed-fomc-text: no linked page gave a policy statement (title change?)")

    for meeting_date, url in sep_links:
        try:
            html = await ctx.up.http_text(url, max_bytes=MAX_FED_HTML_BYTES)
            if not html:
                ctx.failed(f"fomc sep {meeting_date}", UpstreamError("not_found", f"HTTP 404 for {meeting_date}"))
                continue
            ctx.take(
                f"fomc sep {meeting_date}",
                [html],
                lambda h=html, d=meeting_date, u=url: parse_sep_projection_table(h, d, u),
                dot_rows,
            )
        except UpstreamError as exc:
            ctx.failed(f"fomc sep {meeting_date}", exc)

    return {"fomc_statements": stmt_rows, "fomc_dot_plot": dot_rows}
