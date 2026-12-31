"""Run the 10 pre-registered backtests of the quote menu (card vertex-backtest-menu-1230). Research only.

Usage, outside the repository for all data and output:
    python research/backtests/stoploss-alt-exit/fetch_data.py --out <data> --pit-start 2007-06-01
    uv run --no-project --python 3.12 --with duckdb --with pydantic python research/backtests/quote-menu/run.py \
        --data <data> --out <out> --intraday <bars> --odte <quotes> [--checks-only]

<data> also needs `golive/` with SPY, QQQ, IWM, VIX, VIX3M, VXN and RVX daily CSV files. <bars> holds
SPY.csv.gz and QQQ.csv.gz, IBKR 5-minute trades (timestamp in UTC milliseconds, open, high, low, close, volume).
<quotes> holds the stored SPY 0DTE quotes, one folder per session (infra/quant-vps/odte-quotes). The runner stops when the
study package or this folder has uncommitted changes, so the report always names the rules that ran.
"""
from __future__ import annotations

import argparse
import json
import multiprocessing
import pickle
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from statistics import median, variance

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SERVICE = ROOT / "services" / "research"
PACKAGE = SERVICE / "strategies" / "quote_menu"
sys.path.insert(0, str(SERVICE))

from backtesting.optimizer import effective_trials  # noqa: E402
from strategies.gann_bar_extremes.metrics import benjamini_hochberg  # noqa: E402
from strategies.gate_profiles import DateClusteredEventObservation  # noqa: E402
from strategies.qc_ports.data import align, load_bars, load_series  # noqa: E402
from strategies.quote_menu import gate, intraday, prereg  # noqa: E402
from strategies.quote_menu.harness import Entry, Trade, account_returns, run_entries, sharpe  # noqa: E402
from strategies.quote_menu.signals import Frame, Market  # noqa: E402
from strategies.quote_menu.store import DuckStore, dte  # noqa: E402
from strategies.quote_menu.structures import atm_straddle  # noqa: E402
from strategies.stoploss_premium.pit import load_pit_csv, normalize_symbol  # noqa: E402

IV_INDEX = {"SPY": "VIX", "QQQ": "VXN", "IWM": "RVX"}
QUOTES_FROM = {"SPY": "2008-01-02", "QQQ": "2011-03-23", "IWM": "2008-01-02"}
STATE: dict[str, object] = {}


def log(text: str) -> None:
    print(f"{time.strftime('%H:%M:%S')} {text}", file=sys.stderr, flush=True)


def committed_revision(allow_dirty: bool) -> str:
    """The commit of the rules; stops on uncommitted changes in the study."""
    def git(*words: str) -> str:
        return subprocess.run(["git", "-C", str(ROOT), *words], check=True, capture_output=True, text=True).stdout.strip()
    dirty = git("status", "--porcelain", "--", str(PACKAGE), str(HERE))
    if dirty and not allow_dirty:
        raise SystemExit(f"Commit the study before a run:\n{dirty}")
    return git("log", "-1", "--format=%H", "--", str(PACKAGE), str(HERE)) + (" (uncommitted changes)" if dirty else "")


def cut(bars, last: str):
    keep = [index for index, day in enumerate(bars.dates) if day <= last]
    return type(bars)(bars.symbol, *(tuple(getattr(bars, name)[index] for index in keep)
                                     for name in ("dates", "open", "high", "low", "close", "adj_close")))


def load_breadth(data: Path, dates: tuple[str, ...]) -> tuple[dict[str, float | None], dict[str, float]]:
    """(day -> share of members above their 20-day average, year -> mean share of members with data)."""
    members = load_pit_csv(data / "sp500_pit.csv")
    above: dict[str, dict[str, bool]] = {day: {} for day in dates}
    for path in sorted((data / "bars").glob("*.csv")):
        try:
            bars = load_bars(path.stem, data / "bars")
        except (ValueError, KeyError):
            continue
        name = normalize_symbol(path.stem)
        total = 0.0
        for index, close in enumerate(bars.adj_close):
            total += close - (bars.adj_close[index - 20] if index >= 20 else 0.0)
            if index >= 19 and bars.dates[index] in above:
                above[bars.dates[index]][name] = close > total / 20
    shares: dict[str, float | None] = {}
    coverage: dict[str, list[float]] = {}
    for day in dates:
        active = members.active_on(day)
        known = [above[day][name] for name in active if name in above[day]]
        share = len(known) / len(active) if active else 0.0
        coverage.setdefault(day[:4], []).append(share)
        shares[day] = sum(known) / len(known) if share >= prereg.BREADTH_COVERAGE else None
    return shares, {year: sum(row) / len(row) for year, row in coverage.items() if year >= "2008"}


def load_market(data: Path) -> tuple[Market, dict[str, float]]:
    folder = data / "golive"
    frames = {}
    for symbol in prereg.ALL:
        bars = cut(load_bars(symbol, folder), prereg.LAST_DAY)
        keep = [index for index, day in enumerate(bars.dates) if day >= "2004-01-02"]
        bars = type(bars)(symbol, *(tuple(getattr(bars, name)[keep[0]:])
                                    for name in ("dates", "open", "high", "low", "close", "adj_close")))
        columns = {name: tuple(align(load_series(name, folder), bars.dates)) for name in ("VIX", "VIX3M", IV_INDEX[symbol])}
        frames[symbol] = Frame(bars, columns["VIX"], columns["VIX3M"], columns[IV_INDEX[symbol]], IV_INDEX[symbol])
    breadth, coverage = load_breadth(data, frames["SPY"].bars.dates)
    return Market(frames, breadth, QUOTES_FROM), coverage


def data_checks(store: DuckStore, market: Market) -> dict:
    """Quality of the quote archive against itself and against the daily closes."""
    out: dict = {}
    for symbol, frame in market.frames.items():
        name = symbol.lower()
        first, last = QUOTES_FROM[symbol], prereg.LAST_DAY
        total, crossed, no_bid = store.query(
            f"SELECT count(*), sum((bid > ask)::INT), sum((bid <= 0)::INT) FROM {name}")[0]
        copies = store.query(f"SELECT count(*) - count(DISTINCT (d, e, k, r)) FROM {name}")[0][0]
        stored = {row[0] for row in store.query(f"SELECT DISTINCT d::VARCHAR FROM {name}")}
        sessions = [day for day in frame.bars.dates if first <= day <= last]
        spreads = store.query(
            f"""SELECT year(d), median((ask - bid) / ((ask + bid) / 2)), count(DISTINCT CASE WHEN e - d <= 4 THEN d END)
            FROM {name} WHERE bid > 0 AND abs(delta) BETWEEN 0.2 AND 0.55 AND e - d BETWEEN 1 AND 60 GROUP BY 1 ORDER BY 1""")
        gaps = []
        for index in range(0, len(sessions), 21):
            day = sessions[index]
            spot = frame.bars.close[frame.sessions.last_on_or_before(day)]
            quotes = store.chain(symbol, day, 5, 45)
            nearest = min({q.expiration for q in quotes}, default=None)
            pair = atm_straddle([q for q in quotes if q.expiration == nearest], spot)
            if pair is not None:
                gaps.append((pair[0].strike + pair[0].mid - pair[1].mid) / spot - 1)
        settled = store.query(
            f"""SELECT d::VARCHAR, k, r, (bid + ask) / 2 FROM {name} WHERE d = e AND bid > 0 AND ask - bid <= 0.05 * (bid + ask)""")
        errors = []
        for day, strike, right, price in settled:
            place = frame.sessions.last_on_or_before(day)
            close = frame.bars.close[place]
            value = close - strike if right == "c" else strike - close
            if frame.bars.dates[place] == day and 0.01 * close <= value <= 0.05 * close:
                errors.append((price - value) / close)
        out[symbol] = {
            "settlementQuotes": len(errors), "settlementMedian": median(errors) if errors else None,
            "settlementOver1pct": sum(abs(value) > 0.01 for value in errors),
            "rows": total, "crossed": int(crossed), "noBid": no_bid / total, "duplicates": copies,
            "sessions": len(sessions), "missingSessions": [day for day in sessions if day not in stored],
            "extraDays": sorted(stored - set(frame.bars.dates))[:5],
            "medianSpreadByYear": {str(year): round(value, 4) for year, value, _ in spreads},
            "daysWithNearExpiry": {str(year): count for year, _, count in spreads},
            "parityMedian": median(gaps), "parityWorst": max(gaps, key=abs), "paritySamples": len(gaps),
            "parityOver1pct": sum(abs(value) > 0.01 for value in gaps)}
    return out


def limited(entries, sessions, symbol: str) -> list[Entry]:
    first = QUOTES_FROM[symbol]
    return [item for item in entries if item.entry < len(sessions.dates) and sessions.dates[item.entry] >= first]


def run_arm(job: tuple[int, str]) -> tuple[int, str, list[Trade], dict]:
    """One arm in a worker: `part` is trades, baseline, control or placebo."""
    number, part = job
    arm: prereg.Arm = STATE["arms"][number]  # type: ignore[index]
    market: Market = STATE["market"]  # type: ignore[assignment]
    store = STATE.get("store")
    if store is None:
        store = STATE["store"] = DuckStore(STATE["database"])  # type: ignore[arg-type]
    rule = {"control": arm.control, "placebo": arm.placebo}.get(part, arm.rule)
    trades: list[Trade] = []
    skipped: Counter[str] = Counter()
    for symbol in arm.symbols:
        frame = market.frames[symbol]
        sessions = frame.sessions
        plan = rule(market, store, symbol)
        if part != "baseline":
            entries = limited(plan.entries, sessions, symbol)
            made, skips = run_entries(store, sessions, symbol, entries, arm.exits, plan.exits,
                                      busy=part == "trades", roll=arm.roll)
            trades += made
            skipped.update({"signals": len(entries), "noStructure": skips.no_structure,
                            "inPosition": skips.in_position, "dataEnd": skips.data_end})
            continue
        for label, build in plan.baseline.items():
            entries = limited([Entry(t, t + 1, build, label, plan.baseline_own.get(t, frozenset()))
                               for t in range(len(sessions.dates) - 1)], sessions, symbol)
            made, _ = run_entries(store, sessions, symbol, entries, arm.exits, plan.exits, roll=arm.roll)
            trades += made
    trades.sort(key=lambda trade: (trade.entry_day, trade.symbol))
    return number, part, trades, dict(skipped)


def placebo_passed(held: list[Trade], placebo: list[Trade], holdout: str) -> bool:
    moved = [trade.result() for trade in placebo if trade.entry_day >= holdout]
    band = gate.interval(moved, "placebo")
    real = [trade.result() for trade in held]
    return bool(band and real and sum(real) / len(real) > band.mean and band.low <= 0)


def intraday_runs(data: Path, args: argparse.Namespace, market: Market) -> tuple[dict, dict]:
    """Trades and controls of test 9: (rule, variant or scenario) -> (trades, control means)."""
    folder = data / "golive"
    vix = load_series("VIX", folder)
    days_vix = sorted(vix)
    before = {b: vix[a] / 100 for a, b in zip(days_vix, days_vix[1:])}
    middle, low, high, count = intraday.calibrate(args.odte, before)
    inputs = {}
    for symbol in ("SPY", "QQQ"):
        bars = market.frames[symbol].bars
        index = {day: value for day, value in zip(bars.dates, market.frames[symbol].iv_index)}
        closes, levels, known = {}, {}, dict(zip(bars.dates[1:], bars.dates))
        for i in range(1, len(bars)):
            day, last = bars.dates[i], bars.dates[i - 1]
            # The previous close without the dividend of today, so an ex-dividend day is not a gap.
            closes[day] = bars.adj_close[i - 1] * bars.close[i] / bars.adj_close[i]
            if index[last] is not None:
                levels[day] = index[last] / 100
        inputs[symbol] = (intraday.load_days(args.intraday / f"{symbol}.csv.gz", prereg.FIRST_DAY, prereg.LAST_DAY),
                          closes, levels, known)
    out: dict = {}
    for name, _, rule in intraday.RULES:
        runs = [(variant, middle, width) for variant, width in intraday.WIDTHS.items()]
        runs += [("low volatility factor", low, 0.005), ("high volatility factor", high, 0.005)]
        for variant, model, width in runs:
            trades, controls = [], []
            for symbol, (days, closes, levels, known) in inputs.items():
                made, means = intraday.run_rule(symbol, days, closes, levels, model, rule, width, known)
                trades += made
                controls += means
            order = sorted(range(len(trades)), key=lambda i: (trades[i].entry_day, trades[i].symbol))
            out[(name, variant)] = ([trades[i] for i in order], [controls[i] for i in order])
    facts = {"sessions": count, "factors": middle.factors, "lowFactors": low.factors, "highFactors": high.factors,
             "halfSpreads": middle.halves, "fullSessions": {s: len(row[0]) for s, row in inputs.items()}}
    return out, facts


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--intraday", type=Path, required=True, help="folder with SPY.csv.gz and QQQ.csv.gz, 5-minute bars")
    parser.add_argument("--odte", type=Path, required=True, help="folder of the stored SPY 0DTE quotes")
    parser.add_argument("--workers", type=int, default=10)
    parser.add_argument("--checks-only", action="store_true", help="data checks and signal counts only, no result")
    parser.add_argument("--allow-dirty", action="store_true", help="only together with --checks-only")
    args = parser.parse_args()
    if args.allow_dirty and not args.checks_only:
        parser.error("--allow-dirty needs --checks-only")
    if ROOT in args.out.resolve().parents:
        parser.error("--out must be outside the repository")
    revision = committed_revision(args.allow_dirty)
    args.out.mkdir(parents=True, exist_ok=True)
    database = args.data / "quotes.duckdb"
    if not database.exists():
        log("building the quote database")
        DuckStore.build(args.data / "real-options", database)
    log("loading daily data")
    market, coverage = load_market(args.data)
    arms = prereg.arms()
    STATE.update(arms=arms, market=market, database=database)
    if args.checks_only:
        store = DuckStore(database)
        checks = {"revision": revision, "archive": data_checks(store, market), "breadthCoverage": coverage}
        checks["breadthUnder10pct"] = [day for day, value in market.breadth.items() if value is not None and value < 0.10]
        counts = {}
        for arm in arms:
            if arm.test != 7:
                counts[arm.key] = {s: len(limited(arm.rule(market, store, s).entries, market.frames[s].sessions, s))
                                   for s in arm.symbols}
        checks["signals"] = counts
        (args.out / "checks.json").write_text(json.dumps(checks, indent=1))
        print(json.dumps(checks, indent=1))
        return 0

    jobs = [(number, "trades") for number in range(len(arms))]
    for number, arm in enumerate(arms):
        if not arm.variant and not arm.diagnostic:
            jobs += [(number, part) for part, wanted in (("baseline", arm.test in (1, 2, 3, 4, 5, 10)),
                                                         ("control", arm.control), ("placebo", arm.placebo)) if wanted]
    log(f"{len(jobs)} runs on {args.workers} workers")
    found: dict[tuple[int, str], tuple[list[Trade], dict]] = {}
    with multiprocessing.get_context("fork").Pool(args.workers) as pool:
        for number, part, trades, skips in pool.imap_unordered(run_arm, jobs):
            found[(number, part)] = (trades, skips)
            log(f"{arms[number].key} {part}: {len(trades)} trades {skips}")
    log("test 9")
    modelled, facts = intraday_runs(args.data, args, market)
    with (args.out / "trades.pickle").open("wb") as handle:
        pickle.dump({"revision": revision, "found": found, "modelled": modelled, "facts": facts,
                     "keys": [arm.key for arm in arms], "coverage": coverage}, handle)
    results = evaluate(arms, found, modelled, market)
    results.update(revision=revision, model=facts, breadthCoverage=coverage)
    (args.out / "results.json").write_text(json.dumps(results, indent=1, default=str))
    log(f"wrote {args.out / 'results.json'}")
    return 0


def evaluate(arms, found, modelled, market: Market) -> dict:
    """Scores, q-values and verdicts of every primary arm."""
    spy = market.frames["SPY"]
    dates = tuple(day for day in spy.bars.dates if day >= prereg.FIRST_DAY)
    cells = {day: ("IV rank > 50" if rank > 50 else "IV rank <= 50") + (", ratio >= 1" if ratio >= 1 else ", ratio < 1")
             for day, rank, ratio in zip(spy.bars.dates, spy.iv_rank, spy.ratio) if rank is not None and ratio is not None}
    closes = dict(zip(market.frames["QQQ"].bars.dates, market.frames["QQQ"].bars.adj_close))
    days = sorted(closes)
    qqq = {b: closes[b] / closes[a] - 1 for a, b in zip(days, days[1:])}

    runs: list[dict] = []
    for number, arm in enumerate(arms):
        trades, skips = found[(number, "trades")]
        runs.append({"test": arm.test, "name": arm.name, "variant": arm.variant, "title": arm.title, "family": arm.family,
                     "holdout": arm.holdout, "extra": arm.extra_trials, "diagnostic": arm.diagnostic, "trades": trades,
                     "skips": skips, "symbols": arm.symbols, "number": number})
    titles = {name: title for name, title, _ in intraday.RULES}
    for (name, variant), (trades, controls) in modelled.items():
        runs.append({"test": 9, "name": name, "variant": variant, "title": titles[name], "family": prereg.DAILY,
                     "holdout": prereg.HOLDOUT, "extra": 0, "diagnostic": "factor" in variant, "trades": trades,
                     "skips": {}, "symbols": ("SPY", "QQQ"), "controls": controls})
    for run in runs:
        run["daily"] = tuple(account_returns(run["trades"], dates))
    counted = [run for run in runs if not run["diagnostic"]]
    streams = [run["daily"] for run in counted]
    independent = effective_trials(streams).effective_trials
    held_start = {day: index for index, day in enumerate(dates)}
    rates = []
    for run in counted:
        start = next(held_start[day] for day in dates if day >= run["holdout"])
        held = [trade for trade in run["trades"] if trade.entry_day >= run["holdout"]]
        rate = sharpe(account_returns(held, dates[start:]))
        if rate is not None:
            rates.append(rate)
    spread = variance(rates)

    primaries = [run for run in counted if not run["variant"]]
    pools = {"real": [run for run in primaries if run["test"] != 9], "model": [run for run in primaries if run["test"] == 9]}
    for pool in pools.values():
        values = []
        for run in pool:
            held = [trade for trade in run["trades"] if trade.entry_day >= run["holdout"]]
            values.append(gate.one_sided_p(list(gate.clustered(held).values()), f"{run['name']}:p"))
        for run, p, q in zip(pool, values, benjamini_hochberg([1.0 if value is None else value for value in values])):
            run["p"], run["q"] = p, q

    rows, seen = [], {}
    for run in primaries:
        variants = [other for other in counted if other["name"] == run["name"] and other["variant"]]
        held = [trade for trade in run["trades"] if trade.entry_day >= run["holdout"]]

        def held_net(trades, holdout=run["holdout"]) -> float:
            return sum(trade.result() for trade in trades if trade.entry_day >= holdout)
        if variants:
            share = sum(held_net(other["trades"]) > 0 for other in variants) / len(variants)
        else:
            share = sum(held_net([t for t in run["trades"] if t.symbol == s]) > 0 for s in run["symbols"]) / len(run["symbols"])
        number = run.get("number")
        baseline = found.get((number, "baseline"), ([], {}))[0]
        control = found.get((number, "control"), ([], {}))[0]
        placebo = found.get((number, "placebo"), ([], {}))[0]
        observations = []
        if "controls" in run:
            observations = [DateClusteredEventObservation(t.entry_day, t.result(), c)
                            for t, c in zip(run["trades"], run["controls"]) if t.entry_day >= run["holdout"]]
        held_dates = [day for day in dates if day >= run["holdout"]]
        context = gate.Context(
            dates=dates, holdout=run["holdout"], last_day=prereg.LAST_DAY,
            family_trials=3 if run["test"] == 9 else sum(other["test"] == run["test"] for other in counted),
            study_trials=independent + prereg.PRIOR_TRIALS + run["extra"], sharpe_variance=spread, neighbour_share=share,
            variant_returns=tuple(other["daily"] for other in (run, *variants)),
            variants_positive=sum(sum(t.result() for t in other["trades"]) > 0 for other in variants),
            market_returns=tuple(qqq.get(day, 0.0) for day in held_dates), cells=cells,
            placebo_passed=bool(placebo) and placebo_passed(held, placebo, run["holdout"]), q_value=run["q"])
        held_control = [trade for trade in control if trade.entry_day >= run["holdout"]]
        score = gate.score(run["family"], run["name"], run["trades"], context, baseline=baseline, control=control,
                           observations=observations)
        needs = run["test"] in (1, 2, 3, 4, 5, 10)
        verdict = gate.verdict(run["family"], score, run["q"], needs_baseline=needs)
        seen.setdefault(run["test"], []).append(verdict)
        rows.append(describe(run, score, verdict, variants, dates, baseline, held_control, placebo, held_net))
    return {"independentTrials": independent, "runs": len(counted), "sharpeVariance": spread, "arms": rows,
            "tests": {str(test): gate.test_verdict(values) for test, values in sorted(seen.items())},
            "diagnostics": [summary(run) for run in runs if run["diagnostic"]]}


def summary(run: dict) -> dict:
    held = [trade for trade in run["trades"] if trade.entry_day >= run["holdout"]]
    return {"name": run["name"], "variant": run["variant"], "trades": len(run["trades"]), "heldTrades": len(held),
            "inSample": sum(t.result() for t in run["trades"]) - sum(t.result() for t in held),
            "held": sum(t.result() for t in held), "heldDouble": sum(t.result(2.0) for t in held)}


def describe(run, score, verdict, variants, dates, baseline, control, placebo, held_net) -> dict:
    held = [trade for trade in run["trades"] if trade.entry_day >= run["holdout"]]

    def band(value):
        return None if value is None else [value.mean, value.low, value.high, value.count]

    def average(trades) -> float | None:
        return sum(t.result() for t in trades) / len(trades) if trades else None
    curve, level = [], 0.0
    for index, value in enumerate(run["daily"]):
        level += value
        if index % 5 == 0 or index == len(dates) - 1:
            curve.append([dates[index], round(level, 6)])
    longest = max((dte(t.entry_day, t.exit_day) for t in run["trades"]), default=0)
    return {
        "test": run["test"], "name": run["name"], "title": run["title"], "family": run["family"], "holdout": run["holdout"],
        "symbols": run["symbols"], "verdict": verdict, "gateStatus": score.report.status, "failedChecks": score.failed,
        "checks": [[c.id, c.passed, c.diagnostic, c.detail] for c in score.report.checks],
        "layer1": score.report.layer1_violations,
        "trades": len(run["trades"]), "heldTrades": len(held), "days": score.count, "heldDays": score.held_back_count,
        "inSample": score.in_sample_net, "held": score.held_back_net, "net": score.net,
        "heldDouble": score.double_held_back, "netDouble": score.double_net,
        "gross": sum(prereg_gross(t) for t in run["trades"]), "heldGross": sum(prereg_gross(t) for t in held),
        "drawdown": score.drawdown, "heldDrawdown": score.held_back_drawdown, "heldSharpe": score.held_back_sharpe,
        "deflated": score.deflated, "p": run["p"], "q": run["q"], "meanInterval": band(score.held_back_interval),
        "baselineInterval": band(score.baseline_interval), "baselineTrades": len(baseline),
        "baselineHeldMean": average([t for t in baseline if t.entry_day >= run["holdout"]]), "heldMean": average(held),
        "controlTrades": len(control), "controlMean": average(control),
        "placeboMean": average([t for t in placebo if t.entry_day >= run["holdout"]]),
        "winRate": score.wins, "regimes": score.regime_table, "skips": run["skips"],
        "reasons": dict(Counter(t.reason for t in run["trades"])), "longestDays": longest,
        "bySymbol": {s: [sum(t.symbol == s for t in held), held_net([t for t in held if t.symbol == s])] for s in run["symbols"]},
        "byYear": {year: round(sum(t.result() for t in run["trades"] if t.entry_day[:4] == year), 6)
                   for year in sorted({t.entry_day[:4] for t in run["trades"]})},
        "variants": [summary(other) for other in variants], "curve": curve}


def prereg_gross(trade: Trade) -> float:
    return trade.result(0.0)


if __name__ == "__main__":
    raise SystemExit(main())
