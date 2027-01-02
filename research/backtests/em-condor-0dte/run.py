"""Runs the registered study of the SPX same-day iron condor at the expected move. Research only, no orders.

Design and rules: docs/vertex-rebuild/designs/vertex-backtest-0dte-em-condor/design.md.

Run (rig, standard library only):
  python research/backtests/em-condor-0dte/run.py --data ~/.local/share/vertex/0dte-em-condor/days \
      --out ~/.local/share/vertex/0dte-em-condor/out
Writes results.json and tables.md to --out. --check-prices prints the raw quotes and the fills of five fixed days and
calculates no totals.
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import sys
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from datetime import date, timedelta
from pathlib import Path
from statistics import fmean, median, pvariance, stdev

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))

from backtesting.optimizer import deflated_sharpe_ratio, probability_of_backtest_overfitting  # noqa: E402
from strategies.em_condor_0dte import (  # noqa: E402
    CHECK_GRID,
    GRID_MINUTES,
    LAST_EXIT,
    MAIN_GRID,
    PRIMARY,
    SPECS,
    STOPS,
    WIDTHS,
    Book,
    Quotes,
    Session,
    Spec,
    Trade,
    Variant,
    choose,
    condor_price,
    reality_check,
    short_strikes,
    simulate,
    summarize,
    verdict,
)
from strategies.flow_control.fomc import is_fomc_day  # noqa: E402
from strategies.gate_profiles import (  # noqa: E402
    block_bootstrap_drawdown,
    create_random,
    cvar95,
    get_gate_profile,
    seed_from,
)
from strategies.imom.data import is_closed, is_early_close  # noqa: E402

FIRST, LAST = date(2025, 1, 2), date(2026, 12, 31)
ACCOUNT = 100_000
BLOCK, DRAWS = 5, 5_000
MAX_FEED_ERROR = 10  # points
HAND_CHECK_DAYS = ("2025-01-15", "2025-04-08", "2025-09-17", "2026-03-18", "2026-10-14")
VIX_GROUPS = (("VIX below 15", 0, 15), ("VIX 15 to 25", 15, 25), ("VIX above 25", 25, 1_000))
Result = Trade | str


def label(variant: Variant) -> str:
    target = "no target" if variant.target is None else f"{variant.target:.0%} target"
    stop = "no loss exit" if variant.stop is None else f"{variant.stop:g}x loss exit"
    return f"{variant.width} wide, {target}, {stop}"


def feed_error(quotes: Quotes, spot: float) -> float:
    """Points between the SPX feed and the SPX price that the options near the money imply (amendment 3)."""
    strikes = {float(name[:-1]) for name in quotes if f"{name[:-1]}C" in quotes and f"{name[:-1]}P" in quotes}
    near = sorted(strikes, key=lambda k: abs(k - spot))[:5]
    return abs(median(k + sum(quotes[f"{k:g}C"][:2]) / 2 - sum(quotes[f"{k:g}P"][:2]) / 2 for k in near) - spot)


def load(folder: Path) -> tuple[dict[Spec, list[Session]], dict[str, str], dict[Spec, dict[str, str]]]:
    """Sessions per way to enter, the days left out for everybody, and the days without an entry per spec."""
    sessions: dict[Spec, list[Session]] = {spec: [] for spec in SPECS}
    left_out: dict[str, str] = {}
    no_entry: dict[Spec, dict[str, str]] = {spec: {} for spec in SPECS}
    for offset in range((LAST - FIRST).days + 1):
        day = FIRST + timedelta(days=offset)
        if day.weekday() >= 5:
            continue
        name = str(day)
        with gzip.open(folder / f"{name}.json.gz", "rt") as handle:  # a missing file stops the run
            doc = json.load(handle)
        if is_closed(day) or is_early_close(day) or doc.get("reason"):
            left_out[name] = ("market closed" if is_closed(day) else "13:00 close" if is_early_close(day)
                              else f"incomplete data: {doc['reason']}")
            continue
        spot = {int(m): bar for m, bar in doc["spot"].items()}
        path = {int(m): q for m, q in doc["path"].items()}
        for spec in SPECS:
            entry = doc["entries"][str(spec.entry)]
            if entry.get("reason"):
                no_entry[spec][name] = entry["reason"]
                continue
            if feed_error(entry["quotes"], entry["spot"]) > MAX_FEED_ERROR:
                no_entry[spec][name] = "the SPX feed was wrong at the entry"
                continue
            sessions[spec].append(Session(name, entry["spot"], entry["straddle"], entry["quotes"], path,
                                          spot[max(m for m in spot if m <= 960)][3]))
    return sessions, left_out, no_entry


def play(sessions: Mapping[Spec, Sequence[Session]], variants: Sequence[Variant], **options) -> dict[Variant, dict[str, Result]]:
    return {v: {s.day: simulate(s, v, **options) for s in sessions[v.spec]} for v in variants}


def trades(results: Mapping[str, Result], keep: Callable[[str], bool] = lambda _: True) -> list[Trade]:
    return [t for day, t in results.items() if isinstance(t, Trade) and keep(day)]


def in_year(year: str) -> Callable[[str], bool]:
    return lambda day: day.startswith(year)


def daily(results: Mapping[str, Result], days: Sequence[str]) -> list[float]:
    """Dollars per day; a day without a trade is $0."""
    return [t.pnl if isinstance(t := results.get(day), Trade) else 0.0 for day in days]


def interval(values: Sequence[float], level: float, seed: str) -> tuple[float, float]:
    """Block-bootstrap interval of the average. gate_profiles has the same method, but only at 95%."""
    random, size = create_random(seed_from(seed)), len(values)
    ring = [*values, *values[:BLOCK]]
    means = []
    for _ in range(DRAWS):
        sample: list[float] = []
        while len(sample) < size:
            start = int(random() * size)
            sample += ring[start:start + BLOCK]
        means.append(fmean(sample[:size]))
    means.sort()
    cut = (1 - level) / 2
    return means[round(cut * (DRAWS - 1))], means[round((1 - cut) * (DRAWS - 1))]


def moments(values: Sequence[float]) -> tuple[float, float, float]:
    mean, spread = fmean(values), math.sqrt(pvariance(values))
    return (mean / stdev(values), fmean(((v - mean) / spread) ** 3 for v in values),
            fmean(((v - mean) / spread) ** 4 for v in values))


def profile_table(primary: Mapping[str, Result], control: Mapping[str, Result], series: Mapping[str, list[float]],
                  main: Sequence[str], stressed: float) -> list[dict]:
    """The items of the 0DTE profile that this study can calculate, for the primary variant."""
    profile = get_gate_profile("daily-0dte-options")
    total, check = trades(primary), trades(primary, in_year("2026"))
    shares = [t.pnl / ACCOUNT for t in check]
    low, _ = interval([t.pnl for t in check], 0.95, "profile-mean")
    paired = [t.pnl - c.pnl for t in check if isinstance(c := control[t.day], Trade)]
    paired_low, paired_high = interval(paired, 0.95, "profile-control")
    overfit = probability_of_backtest_overfitting([series[n] for n in main], 8)
    sharpe, skew, kurtosis = moments(series[label(PRIMARY)])
    spread = pvariance([moments(v)[0] for v in series.values()])
    deflated = deflated_sharpe_ratio(sharpe, len(series), spread, len(series[label(PRIMARY)]), skew, kurtosis)
    falls = block_bootstrap_drawdown(shares, BLOCK, DRAWS)
    tail = cvar95(shares)
    assert falls is not None and tail is not None
    rows = [
        ("Trades in both years", len(total), f"at least {profile.sample.min_trades_total}",
         len(total) >= profile.sample.min_trades_total),
        ("Trades in 2026", len(check), f"at least {profile.sample.min_trades_oos}", len(check) >= profile.sample.min_trades_oos),
        ("Lower end of the 95% interval of the 2026 average", f"${low:,.0f}", "above $0", low > 0),
        ("Gain over the same condor without a target, 95% interval", f"${paired_low:,.0f} to ${paired_high:,.0f}", "above $0",
         paired_low > 0),
        ("Overfitting probability", f"{overfit.pbo:.0%}", f"at most {profile.multiple_testing.pbo_max:.0%}",
         overfit.pbo <= profile.multiple_testing.pbo_max),
        ("Deflated Sharpe ratio, 128 variants", f"{deflated.probability:.2f}",
         f"at least {profile.multiple_testing.deflated_sharpe_min:g}",
         deflated.probability >= profile.multiple_testing.deflated_sharpe_min),
        ("Average of the worst 5% of days, share of the account", f"{tail:.1%}", f"at least {profile.metrics.cvar95_min_pct_nlv:.0%}",
         tail >= profile.metrics.cvar95_min_pct_nlv),
        ("Bad-case drawdown (worst 5% of draws)", f"{falls.drawdown_p5:.1%}",
         f"at least {profile.bootstrap_and_stress.drawdown_p5_min:.0%}",
         falls.drawdown_p5 >= profile.bootstrap_and_stress.drawdown_p5_min),
        ("Chance of a profit in one year", f"{falls.probability_of_profit:.0%}",
         f"at least {profile.bootstrap_and_stress.probability_of_profit_min:.0%}",
         falls.probability_of_profit >= profile.bootstrap_and_stress.probability_of_profit_min),
        ("2026 average at 1.5x costs", f"${stressed:,.0f}", "above $0", stressed > 0),
        ("Variants registered", len(series), f"at most {profile.multiple_testing.max_pre_registered_hypotheses}", False),
    ]
    return [{"item": a, "value": str(b), "limit": c, "passed": bool(d)} for a, b, c, d in rows]


def describe(variant: Variant, results: Mapping[str, Result]) -> dict:
    return {"name": label(variant), "entry": variant.spec.name, "width": variant.width, "target": variant.target,
            "stop": variant.stop, "all": summarize(trades(results)),
            "2025": summarize(trades(results, in_year("2025"))), "2026": summarize(trades(results, in_year("2026"))),
            "no_trade": dict(Counter(t for t in results.values() if isinstance(t, str)))}


def study(folder: Path) -> dict:
    sessions, left_out, no_entry = load(folder)
    vix = json.loads((folder / "vix.json").read_text())
    base = play(sessions, MAIN_GRID + CHECK_GRID)
    main = [describe(v, base[v]) for v in MAIN_GRID]
    days = [s.day for s in sessions[PRIMARY.spec]]
    every_day = sorted({s.day for group in sessions.values() for s in group})

    def name(v: Variant) -> str:
        return label(v) if v.spec == PRIMARY.spec else f"{v.spec.name}: {label(v)}"

    series = {name(v): daily(base[v], every_day) for v in base}
    main_names = [label(v) for v in MAIN_GRID]
    corrected = reality_check({n: daily(base[v], days) for n, v in zip(main_names, MAIN_GRID)}, block=BLOCK, draws=DRAWS)
    corrected_all = reality_check(series, block=BLOCK, draws=DRAWS)
    winner = choose({v: fmean(t.pnl for t in trades(base[v], in_year("2025"))) for v in MAIN_GRID})
    extra = {
        "mid prices": play(sessions, MAIN_GRID, stress=0.0),
        "1.5x costs": play(sessions, MAIN_GRID, stress=1.5),
        "2x costs": play(sessions, MAIN_GRID, stress=2.0),
        "loss exit five minutes late": play(sessions, [v for v in MAIN_GRID if v.stop], stop_delay=1),
        "no 15:45 exit, cash settlement": play(sessions, MAIN_GRID, settle=True),
        "profit closed at the quoted price": play(sessions, MAIN_GRID, at_mark=True),  # amendment 2
    }
    no_target = [Variant(PRIMARY.spec, w, None, s) for w in WIDTHS for s in STOPS]
    held = play(sessions, no_target)
    held_mid = play(sessions, no_target, stress=0.0)

    def judge(v: Variant) -> dict:
        values = [t.pnl for t in trades(base[v], in_year("2026"))]
        low, high = interval(values, 0.975, f"decision {label(v)}")
        return {"name": label(v), "mean": fmean(values), "ci_lower": low, "ci_upper": high, "p": corrected[label(v)],
                "stressed": fmean(t.pnl for t in trades(extra["1.5x costs"][v], in_year("2026"))),
                "max_loss": max(t.max_loss for t in trades(base[v])),
                "detectable": 3.08 * stdev(values) / math.sqrt(len(values))}

    decision = [judge(v) for v in dict.fromkeys((PRIMARY, winner))]
    previous = {day: vix.get(max((d for d in vix if d < day), default="")) for day in days}
    groups: dict[str, Callable[[str], bool]] = {
        text: (lambda day, a=a, b=b: previous[day] is not None and a <= previous[day] < b) for text, a, b in VIX_GROUPS}
    groups["Federal Reserve days"] = is_fomc_day
    groups["all other days"] = lambda day: not is_fomc_day(day)
    shown = dict.fromkeys((PRIMARY, winner))
    marks = [(s, m) for s in sessions[PRIMARY.spec] for m in range(PRIMARY.spec.entry + GRID_MINUTES, LAST_EXIT + 1, GRID_MINUTES)]
    usable = sum(condor_price(Book(s, PRIMARY.spec.entry), short_strikes(s.spot, s.straddle), 20, m, opening=False) is not None
                 for s, m in marks)
    return {
        "verdict": verdict(decision),
        "decision": decision,
        "winner_2025": label(winner),
        "days": {"weekdays": sum((FIRST + timedelta(i)).weekday() < 5 for i in range((LAST - FIRST).days + 1)),
                 "full_sessions": len(every_day), "left_out": left_out,
                 "no_entry": {spec.name: no_entry[spec] for spec in SPECS},
                 "tested": {spec.name: len(sessions[spec]) for spec in SPECS}, "usable_marks": usable / len(marks)},
        "main": [row | {"p": corrected[row["name"]], "p_all": corrected_all[row["name"]]} for row in main],
        "checks": [describe(v, base[v]) | {"p_all": corrected_all[name(v)]} for v in CHECK_GRID],
        "extra": {text: [describe(v, r) for v, r in table.items()] for text, table in extra.items()},
        "held": [describe(v, r) for v, r in held.items()],
        "held_mid": [describe(v, r) for v, r in held_mid.items()],
        "groups": {label(v): {text: summarize(trades(base[v], keep)) for text, keep in groups.items()} for v in shown},
        "profile": profile_table(base[PRIMARY], held[Variant(PRIMARY.spec, PRIMARY.width, None, None)], series, main_names,
                                 decision[0]["stressed"]),
        "breach": breach(sessions[PRIMARY.spec]),
        "curves": {label(v): [[t.day, round(t.pnl, 2), t.reason, t.minute] for t in trades(base[v])] for v in MAIN_GRID},
    }


def breach(sessions: Sequence[Session]) -> dict:
    """How often SPX closed beyond one expected move, by year."""
    out = {}
    for year in ("2025", "2026"):
        group = [s for s in sessions if s.day.startswith(year)]
        out[year] = {"days": len(group), "beyond": sum(abs(s.close - s.spot) > s.straddle for s in group),
                     "average_move_share": fmean(abs(s.close - s.spot) / s.straddle for s in group)}
    return out


def money(value: float | None) -> str:
    return "none" if value is None else f"-${-value:,.0f}" if value < -0.5 else f"${abs(value):,.0f}"


def tables(result: Mapping) -> str:
    head = ("| Wings | Target | Loss exit | Trades | Win rate | Net | Average | Average win | Average loss | Worst day | "
            "Drawdown | 2025 | 2026 | Corrected p | Account for 2% |")
    lines = ["## Main grid: 10:00 entry, straddle, full spread and fees", "", head, "|" + " --- |" * 15]

    def row(r: Mapping, p: float) -> str:
        a = r["all"]
        return (f"| {r['width']} | {r['target']:.0%} | {'2x' if r['stop'] else 'none'} | {a['n']} | {a['win_rate']:.0%} | "
                f"{money(a['net'])} | {money(a['mean'])} | {money(a['avg_win'])} | {money(a['avg_loss'])} | "
                f"{money(a['worst'])} ({a['worst_day']}) | {money(a['drawdown'])} | {money(r['2025'].get('net'))} | "
                f"{money(r['2026'].get('net'))} | {p:.2f} | {money(a['max_loss'] / 0.02)} |")

    lines += [row(r, r["p"]) for r in result["main"]]
    for spec in SPECS[1:]:
        lines += ["", f"## Check: {spec.name}", "", head, "|" + " --- |" * 15]
        lines += [row(r, r["p_all"]) for r in result["checks"] if r["entry"] == spec.name]
    lines += ["", "## Average per trade under other assumptions", "",
              "| Wings | Target | Loss exit | Base | " + " | ".join(result["extra"]) + " |", "|" + " --- |" * (4 + len(result["extra"]))]
    for r in result["main"]:
        cells = [next((money(x["all"]["mean"]) for x in t if x["name"] == r["name"]), "-") for t in result["extra"].values()]
        lines.append(f"| {r['width']} | {r['target']:.0%} | {'2x' if r['stop'] else 'none'} | {money(r['all']['mean'])} | "
                     + " | ".join(cells) + " |")
    lines += ["", "## Without a profit target: held to 15:45", "", "| Wings | Loss exit | Trades | Win rate | Average | 2025 | 2026 | "
              "Average at mid prices |", "|" + " --- |" * 8]
    for r, mid in zip(result["held"], result["held_mid"]):
        lines.append(f"| {r['width']} | {'2x' if r['stop'] else 'none'} | {r['all']['n']} | {r['all']['win_rate']:.0%} | "
                     f"{money(r['all']['mean'])} | {money(r['2025']['mean'])} | {money(r['2026']['mean'])} | {money(mid['all']['mean'])} |")
    lines += ["", "## 0DTE profile, primary variant (information)", "", "| Item | Value | Limit | Passed |", "| --- | --- | --- | --- |"]
    lines += [f"| {r['item']} | {r['value']} | {r['limit']} | {'yes' if r['passed'] else 'no'} |" for r in result["profile"]]
    return "\n".join(lines) + "\n"


def check_prices(folder: Path) -> None:
    sessions, *_ = load(folder)
    for day in HAND_CHECK_DAYS:
        for s in (s for s in sessions[PRIMARY.spec] if s.day == day):
            put, call = short_strikes(s.spot, s.straddle)
            legs = [f"{put}P", f"{call}C", f"{put - PRIMARY.width}P", f"{call + PRIMARY.width}C"]
            trade = simulate(s, PRIMARY)
            print(f"\n{day} SPX {s.spot} straddle {s.straddle:.2f} close {s.close}\n  10:00", {k: s.entry.get(k) for k in legs})
            if isinstance(trade, Trade):
                near = [m for m in s.path if abs(m - trade.minute) <= GRID_MINUTES]
                for m in near:
                    print(f"  {m // 60}:{m % 60:02d}", {k: s.path[m].get(k) for k in legs})
            print("  ", trade)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--check-prices", action="store_true")
    args = parser.parse_args()
    if args.check_prices:
        check_prices(args.data)
        return
    if args.out is None:
        parser.error("--out is required")
    result = study(args.data)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "results.json").write_text(json.dumps(result, indent=1, allow_nan=False) + "\n")
    (args.out / "tables.md").write_text(tables(result))
    print(result["verdict"], json.dumps(result["decision"], indent=1))


if __name__ == "__main__":
    main()
