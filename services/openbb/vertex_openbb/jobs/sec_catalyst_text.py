"""Text rules of the `sec-equity-catalysts` job: what a filing offers, how much, and its lockup.

The rules were checked against about 250 real EDGAR filings (424B4, 424B5, S-3, S-3ASR). Each one
prefers "unknown" (None) to a guess, because a wrong lockup date or size looks like a fact:

- a lockup window counts only when it runs from the prospectus or the offering. The resale waits of
  Rules 144 and 701 ("90 days after ..."), over-allotment options and SPAC founder lockups that run
  from the business combination do not;
- the offering size comes from the price table or an "aggregate offering price" phrase, never from the
  largest dollar figure of the text;
- a share count is skipped when the text says authorized, outstanding, issuable or held.
"""

from __future__ import annotations

import re
from collections import Counter
from datetime import date, datetime, timedelta

from ..values import rounded

COVER_CHARS = 15_000
_DEBT_SCAN_CHARS = 5_000
# The headline names this offering. Further down, a cover often describes a parallel offering of the
# same issuer (a $40bn ATM program on the cover of a depositary share sale).
HEADLINE_CHARS = 2_500

_SECURITY = (
    r"(?:(?:our|the|its)\s+)?(?:(?:class\s+[a-z]|series\s+[a-z]|series\s+\d+)\s+)?"
    r"(?:common\s+(?:stock|shares|units)|ordinary\s+shares|shares|units|securities|"
    r"american\s+depositary\s+shares|adss?)\b"
)
_IPO_RE = re.compile(
    r"\bthis\s+is\s+(?:an?|the|our)\s+(?:\w+\s+)?initial\s+public\s+offering\b"
    r"|\b(?:prior\s+to|before)\s+this\s+offering,?\s+there\s+(?:has\s+been|has\s+not\s+been|was|is)\s+"
    r"(?:no|any|a)\s+(?:established\s+)?(?:public|trading)\s+(?:trading\s+)?market\s+(?:for|in)\s+" + _SECURITY
    + r"|\b(?:there\s+is\s+)?(?:currently\s+)?no\s+public\s+(?:trading\s+)?market\s+(?:currently\s+exists\s+)?for\s+"
    + _SECURITY
    + r"|\brelates\s+to\s+(?:the|our)\s+initial\s+public\s+offering\s+of\b"
    r"|\binitial\s+public\s+offering\s+price\s+(?:is|will\s+be|per)\b",
    re.IGNORECASE,
)
# Some documents carry their cover as an image; "this" keeps out the past IPO of a follow-on.
_THIS_IPO_RE = re.compile(r"\b(?:completion|closing)\s+of\s+this\s+initial\s+public\s+offering\b", re.IGNORECASE)
_DIRECT_LISTING_RE = re.compile(
    r"\bdirect\s+listing\b|\b(?:registration|registering)\s+(?:of\s+)?the\s+resale\b|\brelates\s+to\s+the\s+(?:re)?sale\b[^.]{0,200}?"
    r"\b(?:selling|registered)\s+(?:stock|share|security)holders?\b",
    re.IGNORECASE,
)
# "Any selling securityholder may ..." is boilerplate of a universal shelf.
_HOLDERS_SELL_RE = re.compile(
    r"(?<!\bany\s)\bselling\s+(?:stock|share|security)holders?\b|\bresale\s+(?:by|of|from\s+time\s+to\s+time)\b", re.IGNORECASE
)
_WE_SELL_RE = re.compile(
    r"\bwe\s+(?:(?:or|and)\s+(?:any|the|one\s+or\s+more|certain)\s+selling\s+\w+\s+)?(?:are|may|will)\s+(?:\w+,?\s+){0,8}?(?:offer(?:ing)?|sell(?:ing)?|issu(?:e|ing))\b(?!\s+any\b)", re.IGNORECASE
)
# A registration statement opens with the form page; the prospectus cover follows it.
_PROSPECTUS_START_RE = re.compile(r"^\W{0,3}(?:preliminary\s+|base\s+)?prospectus\b", re.IGNORECASE | re.MULTILINE)
_SPAC_RE = re.compile(r"\bblank\s+check\s+company\b|\binitial\s+business\s+combination\b", re.IGNORECASE)

# A debt security in the headline of a prospectus supplement: "4.600% NOTES DUE 2029".
_DEBT_RE = re.compile(
    r"\b(?:notes?|debentures?|bonds)\s+due\b|%\s+(?:\w+\s+){0,3}(?:notes|debentures|bonds)\b"
    r"|\bfloating\s+rate\s+(?:\w+\s+){0,2}notes\b|\bdebt\s+securities\b|\bsenior\s+notes\b",
    re.IGNORECASE,
)
_EQUITY_RE = re.compile(
    r"\b(?:common\s+(?:stock|shares|units)|ordinary\s+shares|preferred\s+(?:stock|shares)|preference\s+shares"
    r"|depositary\s+shares|warrants|convertible|exchangeable|pre-funded|subscription\s+rights)\b",
    re.IGNORECASE,
)

_MULTIPLIERS = {"thousand": 1_000.0, "million": 1_000_000.0, "billion": 1_000_000_000.0}
_MONEY = r"\$\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(thousand|million|billion)?\b"
# The dollar size that opens a cover, before the issuer's name (SPACs: "$250,000,000 ... 25,000,000 Units").
_LEADING_AMOUNT_RE = re.compile(r"\$\s*(\d{1,3}(?:,\d{3}){2,})(?:\.\d+)?(?!\S*\s+(?:in|of)\s+cash)")
_NUMBER = r"(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(million|billion)?"
_TABLE_AMOUNT_RES = (
    # Price table: "Public offering price  $ 24.00  $ 480,000,000".
    re.compile(
        r"\bpublic\s+offering\s+price\W{0,12}(?:\(\d\)\s*)?\$\s*\d[\d,]*(?:\.\d+)?\s+" + _MONEY,
        re.IGNORECASE,
    ),
    # Filing-fee table: "Total Offering Amounts: $ 15,132,000,000.00".
    re.compile(r"\btotal\s+offering\s+amounts?\s*:?\s*" + _MONEY, re.IGNORECASE),
)
_OTHER_DEAL_RE = re.compile(r"\b(?:private\s+placement|concurrent(?:ly)?)\b", re.IGNORECASE)
_HEADLINE_AMOUNT_RES = (
    re.compile(
        r"\baggregate\s+(?:\w+\s+){0,2}offering\s+(?:price|amount|proceeds)\s+(?:of\s+)?(?:up\s+to\s+)?" + _MONEY,
        re.IGNORECASE,
    ),
    # Headline of an at-the-market or registered direct offering: "Up to $100,000,000 Common Stock".
    re.compile(
        r"(?:\bup\s+to\s+)?" + _MONEY + r"\s+(?:of\s+)?(?:shares\s+of\s+)?(?:our\s+)?(?:(?:class|series)\s+[a-z0-9]\s+)?"
        r"(?:common\s+(?:stock|shares|units)|ordinary\s+shares|american\s+depositary\s+shares|preferred\s+stock|"
        r"mixed\s+securities)\b",
        re.IGNORECASE,
    ),
)
# Not after "$" (a price) or "-" (a registration number such as 333-300148).
_SHARES_RE = re.compile(
    r"(?<![\w$,.-])(?<!\$\s)" + _NUMBER + r"\s+(?:shares\s+of\s+)?(?:our\s+|the\s+company's\s+)?(?:(?:class|series)\s+[a-z0-9]\s+)?"
    r"(?:common\s+(?:stock|shares|units)|ordinary\s+shares|american\s+depositary\s+shares|depositary\s+shares|"
    r"adss?|units|shares)\b",
    re.IGNORECASE,
)
_NOT_OFFERED_RE = re.compile(
    r"\b(?:sold|authori[sz]ed|outstanding|issuable|held\s+by|own(?:s|ed)?|option|over-allotment|additional|"
    r"reserved|repurchased?|represent(?:s|ing)?|consists?\s+of|exercise\s+of|split)\b",
    re.IGNORECASE,
)
_NOT_OFFERED_AFTER_RE = re.compile(r"\b(?:outstanding|authori[sz]ed|issuable|issued|held\s+by)\b", re.IGNORECASE)

_MONTHS = {"three": 3, "six": 6, "nine": 9, "twelve": 12, "eighteen": 18}
_DAYS_PER_MONTH = 30.44
_WINDOW_RE = re.compile(
    r"\b(?:(\d{2,4})(?:\s+|-)(?:calendar\s+)?days?|(three|six|nine|twelve|eighteen)(?:\s*\(\d{1,2}\))?(?:\s+|-)months?)\b",
    re.IGNORECASE,
)
_LOCKUP_CUE_RE = re.compile(
    r"\block(?:ed)?[- ]?up|\bmarket\s+stand-?off|\bagreed?\s+(?:\w+\s+){0,6}not\s+to\b"
    r"|\b(?:may|will|shall)\s+not,?\s+(?:\w+,?\s+){0,12}(?:offer|sell|transfer|dispose)\b",
    re.IGNORECASE,
)
_FROM_OFFERING_RE = re.compile(
    r"^\W{0,3}(?:\([^)]{0,60}\)\s*)?(?:period\s+)?(?:lock[- ]?up|restricted\s+period|"
    r"(?:\w+\s+){0,3}?(?:after|from|following|beginning|commencing|immediately|subsequent)\b[^.;]{0,60}?"
    r"\b(?:prospectus|offering|commencement\s+of\s+sales?|effective(?:ness)?|pricing|trading|listing))",
    re.IGNORECASE,
)
_LOCKUP_OF_RE = re.compile(r"\block[- ]?up\s+(?:period\s+)?(?:of|for)\s+(?:a\s+period\s+of\s+)?$", re.IGNORECASE)
_OTHER_CLOCK_RE = re.compile(
    r"\bbusiness\s+combination|\bleak-?\s?out\b|\brule\s+(?:144|701)|\breporting\s+company|\baffiliates?\s+(?:of\s+ours|at\s+any)"
    r"|\bthree-month|\boption\b|\bover-allotment|\badditional\s+(?:shares|units|adss?)|\btrading[- ]day",
    re.IGNORECASE,
)

_HOLDERS_RE = re.compile(
    r"\b(?:officers|directors|sponsor|insiders|founders|(?:stock|share|security|equity)?holders|lock-up\s+parties)\b", re.IGNORECASE
)
_PROSPECTUS_DATE_RE = re.compile(
    r"\b(?:date\s+of\s+this\s+prospectus(?:\s+supplement)?\s+is|prospectus(?:\s+supplement)?\s+(?:is\s+)?dated)\s+"
    r"([A-Z][a-z]+\s+\d{1,2},\s+\d{4})",
    re.IGNORECASE,
)
_MAX_FILING_DELAY_DAYS = 7
_FIRST_YEAR_DAYS = 365


def _value(number: str, unit: str | None) -> float:
    return float(number.replace(",", "")) * _MULTIPLIERS.get((unit or "").lower(), 1.0)


def is_ipo(text: str) -> bool:
    """The cover, or a closing condition in the text, says that this is the issuer's initial public offering."""
    return _IPO_RE.search(text[:COVER_CHARS]) is not None or _THIS_IPO_RE.search(text) is not None


def is_spac(text: str) -> bool:
    """The cover describes a blank check company."""
    return _SPAC_RE.search(text[:COVER_CHARS]) is not None


def prospectus_headline(text: str) -> str:
    """The opening of the prospectus cover, behind the form page of a registration statement."""
    start = _PROSPECTUS_START_RE.search(text[:40_000])
    begin = start.start() if start else 0
    return text[begin : begin + HEADLINE_CHARS]


def is_direct_listing(text: str) -> bool:
    """The cover registers existing shares of holders for a listing without an offering by the issuer."""
    return _DIRECT_LISTING_RE.search(text[:HEADLINE_CHARS]) is not None


def is_resale(text: str) -> bool:
    """The headline offers shares of existing holders and none of the issuer."""
    headline = prospectus_headline(text)
    return _HOLDERS_SELL_RE.search(headline) is not None and _WE_SELL_RE.search(headline) is None


def is_debt_only(text: str) -> bool:
    """The headline offers notes, bonds or debentures and names no equity or convertible security."""
    head = text[:_DEBT_SCAN_CHARS]
    return _DEBT_RE.search(head) is not None and _EQUITY_RE.search(head) is None


def parse_offering_amount_usd(text: str) -> float | None:
    """The stated size of the offering in USD (>= $100k, <= $1T), or None."""
    scans = ((_TABLE_AMOUNT_RES, COVER_CHARS), (_HEADLINE_AMOUNT_RES, HEADLINE_CHARS))
    for patterns, chars in scans:
        for pattern in patterns:
            for match in pattern.finditer(text[:chars]):
                if _OTHER_DEAL_RE.search(text[max(0, match.start() - 150) : match.start()]):
                    continue
                value = _value(match.group(1), match.group(2))
                if 100_000.0 <= value <= 1_000_000_000_000.0:
                    return rounded(value, 2)
    headline = _LEADING_AMOUNT_RE.search(text[:700])
    if headline is None or _OTHER_DEAL_RE.search(text[: headline.start()]):
        return None
    return rounded(_value(headline.group(1), None), 2)


def parse_shares_offered(text: str) -> float | None:
    """The offered number of shares, ADSs or units on the cover (>= 1,000, <= 100B), or None."""
    cover = text[:COVER_CHARS]
    for match in _SHARES_RE.finditer(cover):
        before = cover[max(0, match.start() - 90) : match.start()]
        after = cover[match.end() : match.end() + 60]
        if _NOT_OFFERED_RE.search(before) or _NOT_OFFERED_AFTER_RE.search(after):
            continue
        value = _value(match.group(1), match.group(2))
        if 1_000.0 <= value <= 100_000_000_000.0:
            return rounded(value, 2)
    return None


def parse_lockup_days(text: str) -> int | None:
    """The lockup window in days (30..1095) that runs from this offering, or None. Six months = 183 days.

    A prospectus repeats the window several times. Windows of officers, directors and holders win over
    the often shorter standstill of the issuer; then the most frequent one wins, a tie the one that the
    whole text names more often, then the longer one.
    """
    votes: Counter[int] = Counter()
    holder_votes: Counter[int] = Counter()
    for match in _WINDOW_RE.finditer(text):
        if match.group(1):
            days = int(match.group(1))
            # "beginning 181 days after" is the first free day of a 180-day lockup.
            if days % 10 == 1 or days in (366, 1096):
                days -= 1
        else:
            days = round(_MONTHS[match.group(2).lower()] * _DAYS_PER_MONTH)
        if not 30 <= days <= 1095:
            continue
        before = text[max(0, match.start() - 400) : match.start()]
        after = text[match.end() : match.end() + 160]
        if not (_FROM_OFFERING_RE.search(after) or _LOCKUP_OF_RE.search(before)):
            continue
        if not (_LOCKUP_CUE_RE.search(before) or _LOCKUP_CUE_RE.search(after)):
            continue
        if _OTHER_CLOCK_RE.search(before[-160:]) or _OTHER_CLOCK_RE.search(after[:110]):
            continue
        votes[days] += 1
        if _HOLDERS_RE.search(re.split(r"[.;]\s", before)[-1]):
            holder_votes[days] += 1
    counted = holder_votes or votes
    if not counted:
        return None
    best = max(counted, key=lambda days: (counted[days], votes[days], days))
    # A staged lockup (180, 360, 540 and 720 days): the window named most in the first year, the earliest on
    # a tie, is the release to know first.
    first_year = [days for days in votes if days <= _FIRST_YEAR_DAYS]
    if best <= _FIRST_YEAR_DAYS or not first_year:
        return best
    return max(first_year, key=lambda days: (votes[days], -days))


def prospectus_date(text: str, filed_on: str) -> str:
    """The date printed on the prospectus when it is at most a week before the filing, else the filing date."""
    filed = date.fromisoformat(filed_on)
    for match in _PROSPECTUS_DATE_RE.finditer(text):
        try:
            printed = datetime.strptime(re.sub(r"\s+", " ", match.group(1)), "%B %d, %Y").date()
        except ValueError:
            continue
        if timedelta(0) <= filed - printed <= timedelta(days=_MAX_FILING_DELAY_DAYS):
            return printed.isoformat()
    return filed_on
