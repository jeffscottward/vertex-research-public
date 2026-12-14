"""Santa checklist monitor: evaluate the six signs and report the count (research only, no orders).

Use (from services/research; on the rig through infra/santa-checklist/vertex-santa-checklist-run):

    python -m strategies.santa_checklist.monitor [--send] [--test-alert] [--format text|json]

Operating rules O1-O9 of docs/specs/research/flextiger-santa-checklist.md. Without --send the
monitor only prints. Nothing is stored between runs: it evaluates the last completed session and the
session before it from the same fetch. With --send it posts to the omp-discord-bot loopback /post
route (channel trading-alerts) when the count crosses the threshold or a week ends, and only for a
session dated today in New York. The timer is the only scheduled sender; a manual --send run on the
same day sends again. No path to orders, arming or risk settings.

Exit codes: 0 done, 1 fetch failure, incomplete data on a send run, or delivery failure, 2 wrong
command line.
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.parse
import urllib.request
from collections.abc import Callable, Sequence
from datetime import date, datetime, timedelta

from .data import NEW_YORK, SESSION_FINAL_MINUTE, fetch_fred, fetch_series, http_get
from .rules import (
    COUNT_THRESHOLD,
    SYMBOLS,
    Book,
    Checklist,
    Sign,
    common_end,
    count_crossing,
    flips,
    funding_stress,
    is_session,
    period_complete,
    trim,
    week_key,
)

DEFAULT_POST_URL = "http://127.0.0.1:47821/post"
DEFAULT_CHANNEL = "trading-alerts"
FRED_LOOKBACK_DAYS = 45
MESSAGE_LIMIT = 1900
DISCLAIMER = "Research only, not an instruction to trade. Nothing changes orders, arming or risk settings."
SPEC = "docs/specs/research/flextiger-santa-checklist.md"

# Study verdicts (spec "Results", first run 2026-12-14, deviation 1): watched, not validated.
VERDICTS: dict[str, str] = {
    "S1": "FAIL", "S2": "FAIL", "S3": "FAIL", "S4": "FAIL", "S5": "INCONCLUSIVE", "S6": "INCONCLUSIVE",
}
COUNT_VERDICT = "FAIL"

TITLES = {
    "count-reached": f"📋 RESEARCH, study {COUNT_VERDICT}: {COUNT_THRESHOLD} or more of 6 FlexTiger signs met",
    "count-dropped": f"📋 RESEARCH, study {COUNT_VERDICT}: FlexTiger signs met fell below {COUNT_THRESHOLD} of 6",
    "digest": "📋 RESEARCH: FlexTiger Santa checklist, weekly status",
    "test": "🧪 TEST ONLY: Santa checklist alert channel check. NO SIGNAL.",
}

Post = Callable[[str, bytes], tuple[int, bytes]]


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """The bot route never redirects; a redirect could carry the alert off this machine."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("the post route answered with a redirect")


# No proxy from the environment and no redirects: the alert goes to the loopback bot only.
_POST_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirects())


def http_post(url: str, body: bytes) -> tuple[int, bytes]:
    request = urllib.request.Request(loopback_url(url), data=body, headers={"content-type": "application/json"},
                                     method="POST")
    with _POST_OPENER.open(request, timeout=20) as response:
        return response.status, response.read()


def loopback_url(url: str) -> str:
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError("the post URL must be http on this machine (127.0.0.1, localhost or ::1)")
    return url


def sign_line(sign: Sign) -> str:
    mark = "✅ MET" if sign.met else "⬜ NOT MET"
    return (f"{sign.id} {mark} — {sign.name}: {sign.value} | rule {sign.threshold} | {sign.reason} | "
            f"data {sign.data_date.isoformat()} | study {VERDICTS[sign.id]}")


def compose(kind: str, before: Checklist, after: Checklist, week_flips: Sequence[str], stress: str) -> str:
    lines = [
        f"**{TITLES[kind]}**",
        DISCLAIMER,
        f"Session {after.as_of.isoformat()}: {after.met} of 6 met (session before: {before.met}). "
        f"Count rule {COUNT_THRESHOLD} of 6: study {COUNT_VERDICT} (70.6% of onsets up 63 sessions later vs 73.0% "
        f"on any day).",
        f"Flipped this week: {', '.join(week_flips) if week_flips else 'none'}.",
        *(sign_line(sign) for sign in after.signs),
        f"Funding context (not counted): {stress}",
        f"S5 and S6 are Vertex proxies, not FlexTiger InstFlow. Rules: {SPEC}.",
    ]
    return "\n".join(lines)


def previous_week_end(axis: Sequence[date], day: date) -> date | None:
    """The last session before the ISO week of `day` (the base of 'flipped this week')."""
    earlier = [d for d in axis if week_key(d) < week_key(day)]
    return earlier[-1] if earlier else None


def week_flips(book: Book, after: Checklist) -> list[str]:
    start = previous_week_end(book.sessions(), after.as_of)
    if start is None:
        return []
    return [f"{new.id} to {'MET' if new.met else 'NOT MET'}" for _, new in flips(book.evaluate(start), after)]


def evaluate(book: Book) -> tuple[Checklist, Checklist]:
    """O1: the checklist at the last completed session and at the session before it."""
    axis = book.sessions()
    if len(axis) < 2:
        raise ValueError("fewer than two completed QQQ sessions")
    return book.evaluate(axis[-2]), book.evaluate(axis[-1])


def decide(before: Checklist, after: Checklist) -> str | None:
    """O3/O4: count-reached, count-dropped, digest on a week-end session, or None."""
    kind = count_crossing(before, after)
    if kind is None and period_complete(after.as_of, week_key):
        return "digest"
    return kind


def post_alert(post: Post, url: str, channel: str, text: str) -> tuple[bool, str]:
    status, raw = post(loopback_url(url), json.dumps({"channel": channel, "text": text[:MESSAGE_LIMIT],
                                                       "urgent": False}).encode())
    try:
        reply = json.loads(raw)
    except ValueError:
        reply = None
    ok = 200 <= status < 300 and isinstance(reply, dict) and reply.get("ok") is True
    message_id = reply.get("id") if isinstance(reply, dict) else None
    return ok, f"HTTP {status}{' ok' if ok else ' (not ok)'}{f' id={message_id}' if message_id else ''}"


def summary(before: Checklist, after: Checklist, kind: str | None, flipped: Sequence[str], stress: str,
            delivery: str) -> dict[str, object]:
    return {
        "asOf": after.as_of.isoformat(),
        "met": after.met,
        "previousMet": before.met,
        "countThreshold": COUNT_THRESHOLD,
        "countReached": after.count_reached,
        "countVerdict": COUNT_VERDICT,
        "alert": kind,
        "delivery": delivery,
        "fundingContext": stress,
        "flippedThisWeek": list(flipped),
        "signs": [{"id": s.id, "name": s.name, "state": "MET" if s.met else "NOT MET", "value": s.value,
                   "threshold": s.threshold, "reason": s.reason, "dataDate": s.data_date.isoformat(),
                   "proxy": s.proxy, "study": VERDICTS[s.id]} for s in after.signs],
    }


def run(argv: Sequence[str], now: datetime | None = None, get: Callable[[str, str], bytes] = http_get,
        post: Post = http_post, out: Callable[[str], None] = print) -> int:
    parser = argparse.ArgumentParser(prog="santa-checklist", description="Santa checklist monitor (research only)")
    parser.add_argument("--send", action="store_true", help="post the alert (the timer passes this)")
    parser.add_argument("--test-alert", action="store_true", help="post one TEST message with the current status")
    parser.add_argument("--format", choices=("text", "json"), default="text")
    parser.add_argument("--post-url", default=DEFAULT_POST_URL)
    parser.add_argument("--channel", default=DEFAULT_CHANNEL)
    try:
        args = parser.parse_args(list(argv))
        loopback_url(args.post_url)
    except SystemExit:
        return 2
    except ValueError as error:
        out(f"santa-checklist: {error}")
        return 2
    clock = (now or datetime.now(NEW_YORK)).astimezone(NEW_YORK)
    try:
        series = fetch_series(SYMBOLS, clock, get)
    except (OSError, ValueError) as error:
        out(f"santa-checklist: data fetch failed: {error}")
        return 1
    try:
        repo = fetch_fred("RPONTTLD", (clock.date() - timedelta(days=FRED_LOOKBACK_DAYS)).isoformat(), get)
    except (OSError, ValueError):
        repo = None
    today = clock.date()
    behind = sorted(name for name, s in series.items() if s.dates[-1] != today)
    session_over = is_session(today) and clock.hour * 60 + clock.minute >= SESSION_FINAL_MINUTE
    if args.send and session_over and behind:
        # O2: a send run after today's close needs today's bar in every series; exit 1 so the unit retries.
        out(f"santa-checklist: data incomplete: {', '.join(behind)} have no bar for {today.isoformat()} yet")
        return 1
    end = common_end(series)
    try:
        book = Book.build({name: trim(s, end) for name, s in series.items()})
        before, after = evaluate(book)
    except ValueError as error:
        out(f"santa-checklist: {error}")
        return 1
    _, stress = funding_stress(repo)
    kind = "test" if args.test_alert else decide(before, after)
    flipped = week_flips(book, after)
    text = compose(kind or "digest", before, after, flipped, stress)
    ok = True
    if kind is None:
        delivery = "not sent: no count crossing and not a week-end session"
    elif not (args.send or args.test_alert):
        delivery = f"not sent: print only (pass --send to post {kind})"
    elif kind != "test" and after.as_of != clock.date():
        delivery = f"not sent: {kind} belongs to {after.as_of.isoformat()}, not today (late run)"
    else:
        try:
            ok, delivery = post_alert(post, args.post_url, args.channel, text)
        except (OSError, ValueError) as error:
            ok, delivery = False, f"error: {error}"
    report = summary(before, after, kind, flipped, stress, delivery)
    out(json.dumps(report, indent=2) if args.format == "json" else f"{text}\nDelivery: {delivery}")
    return 0 if ok else 1


def main() -> None:
    sys.exit(run(sys.argv[1:]))


if __name__ == "__main__":
    main()
