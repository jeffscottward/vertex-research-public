"""Historical study of the FlexTiger Santa checklist (rules H1-H7, research only, no orders).

Run from the repository root with the research interpreter:

    services/research/.venv/bin/python research/backtests/flextiger-santa/run.py [--end 2026-12-11]

Fetches public Yahoo daily bars and FRED RPONTTLD (not committed: Yahoo terms), evaluates the six
signs point in time at every completed session and prints the markdown tables of the spec's
"Results" section, with a SHA-256 of each series so a rerun can tell whether Yahoo restated data.
"""
from __future__ import annotations

import argparse
import hashlib
import sys
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "services" / "research"))
from strategies.santa_checklist.data import fetch_fred, fetch_series  # noqa: E402
from strategies.santa_checklist.rules import SYMBOLS, Book, Series, trim  # noqa: E402
from strategies.santa_checklist.study import (  # noqa: E402
    ALPHA,
    HORIZON,
    binomial_tail,
    crossings_per_year,
    onsets,
    outcome,
    verdict,
)

DRAWDOWN_CONTEXT = -0.10
SIGN_IDS = ("S1", "S2", "S3", "S4", "S5", "S6")


def pct(value: float) -> str:
    return f"{value * 100:.2f}%"


def digest(series: Series) -> str:
    text = "\n".join(f"{d},{c!r},{a!r}" for d, c, a in zip(series.dates, series.close, series.adj))
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def needed_hits(n: int, p: float) -> str:
    """Fewest hits out of n that reach p ≤ ALPHA (the detectable hit rate), or 'none'."""
    for hits in range(n + 1):
        if binomial_tail(hits, n, p) <= ALPHA:
            return f"{hits}/{n}"
    return "none"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--end", default="2026-12-11")
    args = parser.parse_args()
    end = date.fromisoformat(args.end)
    fetched = datetime.now(timezone.utc)
    series = {name: trim(s, end) for name, s in fetch_series(SYMBOLS, fetched).items()}
    book = Book.build(series)
    repo = [row for row in fetch_fred("RPONTTLD", "2003-01-01") if row[0] <= end]

    print(f"### Data (fetched {fetched.isoformat(timespec='seconds')})\n")
    print("|Series|Rows|First|Last|SHA-256 of date,close,adjclose (first 12)|\n|---|---|---|---|---|")
    for name in SYMBOLS:
        s = series[name]
        print(f"|{name}|{len(s.dates)}|{s.dates[0]}|{s.dates[-1]}|`{digest(s)}`|")
    print(f"|RPONTTLD (FRED)|{len(repo)}|{repo[0][0]}|{repo[-1][0]}|n/a|\n")

    qqq = series["QQQ"]
    index = {day: i for i, day in enumerate(qqq.dates)}
    days: list[date] = []
    states: list[tuple[bool, ...]] = []
    for day in qqq.dates:
        checklist = book.evaluate(day)
        if any(sign.warmup for sign in checklist.signs):
            continue
        days.append(day)
        states.append(tuple(sign.met for sign in checklist.signs))
    outcomes = [outcome(qqq.close, index[day]) for day in days]
    complete = [o for o in outcomes if o is not None]
    base_hit = sum(1 for o in complete if o[0] > 0) / len(complete)
    base_mean = sum(o[0] for o in complete) / len(complete)
    half_start = days[(len(days) + 1) // 2]
    print(f"Study period (rule H1): {days[0]} to {days[-1]}, {len(days)} sessions; complete {HORIZON}-session "
          f"outcome horizons {len(complete)}. Base: hit rate {pct(base_hit)}, mean `fwd63` {pct(base_mean)}. "
          f"Half 2 starts {half_start}.\n")

    def in_drawdown(day: date) -> bool:
        i = index[day]
        return qqq.close[i] / max(qqq.close[max(0, i - 251):i + 1]) - 1 <= DRAWDOWN_CONTEXT

    rules = [(sid, [s[k] for s in states]) for k, sid in enumerate(SIGN_IDS)]
    rules += [(f"met ≥ {k}", [sum(s) >= k for s in states]) for k in range(1, 7)]
    print("### Rules (H5) against the base (H6)\n")
    print("|Rule|Days true|Raw crossings per year|Episodes (complete)|Hits|Hits needed for p ≤ 0.05|Hit rate|p|"
          "Mean `fwd63`|Mean `mdd63`|Half 1 hits|Half 2 hits|In 10% drawdown: hits / n, mean `fwd63`|Verdict|")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    episodes_of: dict[str, list[tuple[date, tuple[float, float] | None, bool]]] = {}
    for name, flags in rules:
        rows = [(days[i], outcomes[i], in_drawdown(days[i])) for i in onsets(flags)]
        episodes_of[name] = rows
        done = [(d, o, dd) for d, o, dd in rows if o is not None]
        result = verdict([o[0] for _, o, _ in done], [d < half_start for d, _, _ in done], base_hit, base_mean)
        mdd = sum(o[1] for _, o, _ in done) / result.n if result.n else 0.0
        ctx = [o for _, o, dd in done if dd]
        ctx_text = (f"{sum(1 for o in ctx if o[0] > 0)}/{len(ctx)}, {pct(sum(o[0] for o in ctx) / len(ctx))}"
                    if ctx else "0/0")
        (h1, n1), (h2, n2) = result.halves
        rate = pct(result.hits / result.n) if result.n else "none"
        print(f"|{name}|{sum(flags)}|{crossings_per_year(flags):.1f}|{len(rows)} ({result.n})|{result.hits}|"
              f"{needed_hits(result.n, base_hit)}|{rate}|{result.p:.4f}|{pct(result.mean)}|{pct(mdd)}|"
              f"{h1}/{n1}|{h2}/{n2}|{ctx_text}|{result.verdict}|")

    print("\n### Study onsets of `met ≥ 4` (non-overlapping; the live monitor reports every crossing)\n")
    print("|Start|`fwd63`|`mdd63`|QQQ ≥ 10% below 252-session high|\n|---|---|---|---|")
    for day, o, dd in episodes_of["met ≥ 4"]:
        print(f"|{day}|{pct(o[0]) if o else 'open'}|{pct(o[1]) if o else 'open'}|{'yes' if dd else 'no'}|")

    print("\n### Funding stress flag L1 (context, report only)\n")
    on_days = [f"{d} ({v:.1f})" for d, v in repo if v >= 25 and d >= date(2021, 7, 28)]
    print(f"FRED days with `RPONTTLD` ≥ 25 bn since 2021-07-28 (SRF start): {', '.join(on_days) or 'none'}.\n")

    last = book.evaluate(days[-1])
    print(f"### Readings at the last bar ({last.as_of})\n")
    print("Units: S1, S4, S5, S6 in USD per share (MACD of the ETF price); S2, S3 in percentage points of 21-session return. "
          "Arrows read oldest to newest.\n")
    print("|Sign|State|Value|Data date|\n|---|---|---|---|")
    for sign in last.signs:
        print(f"|{sign.id}|{'MET' if sign.met else 'NOT MET'}|{sign.value}|{sign.data_date}|")
    print(f"\nCount: {last.met} of 6.")


if __name__ == "__main__":
    main()
