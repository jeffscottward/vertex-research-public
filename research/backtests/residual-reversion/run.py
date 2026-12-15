"""Residual reversion study runner (research only): services/research/strategies/residual_reversion/study.py.

Reads the CSV bars of fetch_data.py, runs the pre-registered variants on the train window, picks one, runs the reel
rules (V0) and the chosen variant once on validation and once on the holdout week, and writes a Markdown report
and an SVG equity curve to ``--out`` (default ~/Documents/reports/web/vertex-residual-reversion), outside the
repository. Design and frozen rules: docs/vertex-rebuild/designs/vertex-reel-residual-reversion/design.md.

Usage: ``python3 research/backtests/residual-reversion/run.py`` (then ``report-page <out>/report.md
vertex-residual-reversion``).
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import subprocess
import sys
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))

from strategies.residual_reversion import study  # noqa: E402
from strategies.residual_reversion.study import Costs, Params  # noqa: E402

DEFAULT_OUT = Path.home() / "Documents" / "reports" / "web" / "vertex-residual-reversion"
TRAIN_END = "2026-11-06"
WINDOWS = {"validation": ("2026-11-09", "2026-12-04"), "holdout": ("2026-12-07", "2026-12-11")}
BASE, STRESS = Costs(), Costs(slippage_ticks=1.5)
SYMBOLS = ("NQ", "ES", "ZN")


@dataclass(frozen=True)
class Variant:
    name: str
    params: Params
    round: int
    reason: str


VARIANTS = (
    Variant("V0", Params(), 1, "The reel's rules (R1-R4, R7-R9)"),
    Variant("V1", Params(hold=2), 1, "Gap may need longer than 5 minutes to close"),
    Variant("V2", Params(hold=3), 1, "Gap may need longer than 5 minutes to close"),
    Variant("V3", Params(quantile=0.95), 1, "Fewer, larger gaps may pay the costs"),
    Variant("V4", Params(quantile=0.97), 1, "Fewer, larger gaps may pay the costs"),
    Variant("V5", Params(quantile=0.95, hold=3), 1, "Larger gaps and longer hold together"),
    Variant("V6", Params(window=200), 1, "A shorter fit window follows the current ES/NQ relation"),
    Variant("V7", Params(skip_open_minutes=30, skip_close_minutes=15), 1, "Open and close bars are noisy"),
)
# Round 2 (design section 8): one variant, run alone, output to <out>/round-2/, verdict capped.
ROUND2 = Variant("V8", Params(quantile=0.97, hold=12, direction=-1), 2,
                 "Train-only horizon scan: gaps continue over 30-60 minutes; trade with the gap, hold 60 minutes")


def load(path: Path) -> list[study.Bar]:
    with path.open() as handle:
        return [study.Bar(int(r["t"]), r["contract"], float(r["open"]), float(r["close"])) for r in csv.DictReader(handle)]


def usd(value: float | None) -> str:
    return "-" if value is None else f"{'-' if value < 0 else ''}${abs(value):,.0f}"


def num(value: float | None, digits: int = 2) -> str:
    return "-" if value is None else f"{value:.{digits}f}"


def metrics(trades: list[study.Trade], days: list[str]) -> dict:
    s = study.summarize(trades, days)
    return {"trades": s.trades, "wins": s.wins, "gross": s.gross, "fees": s.fees, "net": s.net,
            "stressNet": study.stress_net(trades, STRESS), "meanNet": s.mean_net, "tStat": s.t_stat,
            "maxDrawdown": s.max_drawdown, "days": s.days, "dailySharpe": s.daily_sharpe,
            "controlShare": study.random_control(trades)}


def row(label: str, m: dict) -> str:
    win = f"{100 * m['wins'] / m['trades']:.0f}%" if m["trades"] else "-"
    share = m["controlShare"]
    return (f"|{label}|{m['trades']}|{win}|{usd(m['gross'])}|{usd(m['fees'])}|**{usd(m['net'])}**|"
            f"{usd(m['stressNet'])}|{usd(m['meanNet'])}|{num(m['tStat'])}|{usd(m['maxDrawdown'])}|"
            f"{num(m['dailySharpe'])}|{'-' if share is None else f'{100 * share:.1f}%'}|")


HEAD = ("|Run|Trades|Win rate|Gross|Fees|Net (base)|Net (stress)|Net per trade|t|Max drawdown|Daily Sharpe|"
        "Random runs > net|\n|---|---|---|---|---|---|---|---|---|---|---|---|")


def outside_repository(path: Path) -> Path:
    resolved, top = path.expanduser().resolve(), ROOT.resolve()
    if resolved == top or top in resolved.parents:
        raise SystemExit(f"refusing a folder inside the repository: {resolved}")
    return resolved


# The files of the study; `git status --porcelain` on them also reports untracked files.
WATCHED = ("docs/vertex-rebuild/designs/vertex-reel-residual-reversion", "services/research/strategies/residual_reversion",
           "services/research/tests/test_residual_reversion.py", "research/backtests/residual-reversion")


def dirty_paths() -> list[str]:
    status = subprocess.run(["git", "-C", str(ROOT), "status", "--porcelain", "--", *WATCHED],
                            capture_output=True, text=True, check=True).stdout
    return [line[3:] for line in status.splitlines()]


def data_hash(paths: list[Path]) -> str:
    digest = hashlib.sha256()
    for path in paths:
        digest.update(path.name.encode())
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def equity_svg(series: dict[str, list[tuple[int, float]]], bounds: list[tuple[str, int]]) -> str:
    """Dark SVG of cumulative net P&L per series over time; vertical lines at the window starts."""
    width, height, pad = 960, 360, 48
    points = [p for s in series.values() for p in s]
    if not points:
        return ""
    t0, t1 = min(p[0] for p in points), max(p[0] for p in points)
    lo, hi = min(0.0, min(p[1] for p in points)), max(0.0, max(p[1] for p in points))
    span_t, span_v = max(1, t1 - t0), max(1.0, hi - lo)

    def xy(t: int, v: float) -> tuple[float, float]:
        return (pad + (t - t0) / span_t * (width - 2 * pad), height - pad - (v - lo) / span_v * (height - 2 * pad))

    colors = ["#f2c14e", "#5cc8ff", "#9be38f", "#ff8a80"]
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" '
             f'aria-label="Cumulative net P&amp;L">', f'<rect width="{width}" height="{height}" fill="#101418"/>']
    _, zero = xy(t0, 0.0)
    parts.append(f'<line x1="{pad}" x2="{width - pad}" y1="{zero:.1f}" y2="{zero:.1f}" stroke="#55606b"/>')
    for label, t in bounds:
        x, _ = xy(max(t0, min(t, t1)), 0.0)
        parts.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{pad / 2}" y2="{height - pad}" stroke="#3a444e" '
                     f'stroke-dasharray="4 4"/><text x="{x + 4:.1f}" y="{pad / 2 + 12}" fill="#9aa5b1" '
                     f'font-size="13" font-family="sans-serif">{html.escape(label)}</text>')
    for k, (name, s) in enumerate(series.items()):
        coords = " ".join(f"{x:.1f},{y:.1f}" for x, y in (xy(t, v) for t, v in s))
        color = colors[k % len(colors)]
        parts.append(f'<polyline fill="none" stroke="{color}" stroke-width="2" points="{coords}"/>')
        last = s[-1][1] if s else 0.0
        parts.append(f'<text x="{pad}" y="{height - 12 - 18 * k}" fill="{color}" font-size="14" '
                     f'font-family="sans-serif">{html.escape(name)}: {html.escape(usd(last))}</text>')
    parts.append(f'<text x="{width - pad}" y="{zero - 6:.1f}" fill="#9aa5b1" font-size="12" text-anchor="end" '
                 f'font-family="sans-serif">$0</text>')
    parts.append(f'<text x="{width - pad}" y="{pad / 2 + 32}" fill="#9aa5b1" font-size="12" text-anchor="end" '
                 f'font-family="sans-serif">{html.escape(usd(hi))}</text>')
    parts.append(f'<text x="{width - pad}" y="{height - pad + 16}" fill="#9aa5b1" font-size="12" text-anchor="end" '
                 f'font-family="sans-serif">{html.escape(usd(lo))}</text>')
    parts.append("</svg>")
    return "\n".join(parts)


def cumulative(trades: list[study.Trade]) -> list[tuple[int, float]]:
    out, total = [], 0.0
    for t in trades:
        total += t.net
        out.append((t.exit_t, total))
    return out


def stamp(t: int) -> str:
    return study.new_york(t).strftime("%a %m-%d %H:%M")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, default=DEFAULT_OUT / "data")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--round", type=int, choices=(1, 2), default=1)
    parser.add_argument("--scan", action="store_true", help="train-only horizon scan that chose V8 (no validation or holdout)")
    args = parser.parse_args(argv)
    variants = VARIANTS if args.round == 1 else (ROUND2,)
    design = study.design_sha256()
    if design != study.DESIGN_SHA256:
        raise SystemExit(f"design text above '{study.RESULTS_HEADING}' changed: {design} != {study.DESIGN_SHA256}")
    data_dir = outside_repository(args.data)
    out = outside_repository(args.out if args.round == 1 else args.out / "round-2")
    files = [data_dir / f"{s}_5min.csv" for s in SYMBOLS]
    obs = study.observations(*(load(f) for f in files))
    hashed = data_hash(files)
    rows_by_lookback = {w: study.gap_series(obs, w, (0.90, 0.95, 0.97))
                        for w in sorted({v.params.window for v in (*VARIANTS, ROUND2)})}
    train_start = study.first_full_day(obs, max(rows_by_lookback))
    if train_start is None:
        raise SystemExit("not enough observations for the longest fit lookback")
    windows = {"train": (train_start, TRAIN_END), **WINDOWS}
    print(f"observations {len(obs)} ({obs[0].day} to {obs[-1].day}), first train day {train_start}, data {hashed}")

    def run(v: Variant, window: str) -> list[study.Trade]:
        return study.backtest(obs, rows_by_lookback[v.params.window], v.params, BASE, *windows[window])

    def days(window: str) -> list[str]:
        return study.session_days(obs, *windows[window])

    if args.scan:
        for q in (0.90, 0.95, 0.97):
            for hold in (1, 2, 3, 4, 6, 9, 12):
                cells = []
                for direction in (1, -1):
                    v = Variant("scan", Params(quantile=q, hold=hold, direction=direction), 2, "scan")
                    got = run(v, "train")
                    cells.append(f"direction {direction:+d}: {len(got)} trades, gross/trade "
                                 f"{sum(t.gross for t in got) / max(1, len(got)):.1f}, net {study.total(got):.1f}")
                print(f"q {q:.2f} hold {hold:2d} | " + " | ".join(cells))
        return 0
    if args.dry_run:
        for v in variants:
            counts = []
            for w, (start, end) in windows.items():
                n = sum(1 for r in rows_by_lookback[v.params.window]
                        if start <= obs[r[v.params.quantile].index].day <= end
                        and abs(r[v.params.quantile].gap) > r[v.params.quantile].threshold)
                counts.append(f"{w} {n}")
            print(f"{v.name} signals: " + ", ".join(counts))
        return 0
    if dirty := dirty_paths():
        raise SystemExit(f"commit the study first; uncommitted: {dirty}")
    if (out / "results.json").exists():
        raise SystemExit(f"{out / 'results.json'} exists: the study runs once")
    if args.round == 2:
        first = outside_repository(args.out) / "results.json"
        labels = ({v["label"] for v in json.loads(first.read_text())["verdicts"].values()}  # json-data-ignore: research report outside the repository
                  if first.exists() else set())
        if labels != {"No edge"}:
            raise SystemExit("round 2 runs only after a round-1 run whose every verdict is 'No edge'")

    train = {v.name: run(v, "train") for v in variants}
    chosen_name = study.choose(train, [v.name for v in variants])
    reel = variants[0]
    by_name = {v.name: v for v in variants}
    picks = [reel] if chosen_name in (None, reel.name) else [reel, by_name[chosen_name]]
    trades = {(v.name, "train"): train[v.name] for v in picks}
    trades |= {(v.name, w): run(v, w) for v in picks for w in WINDOWS}
    verdicts = {v.name: study.verdict(trades[(v.name, "validation")], trades[(v.name, "holdout")], STRESS, v.round)
                for v in picks}
    if chosen_name is None:
        verdicts[reel.name] = study.Verdict("No edge", verdicts[reel.name].checks)
    windows_m = {f"{v.name} {w}": metrics(trades[(v.name, w)], days(w)) for v in picks for w in windows}
    log = [{"variant": v.name, "round": v.round, "reason": v.reason, "params": asdict(v.params),
            "train": metrics(train[v.name], days("train"))} for v in variants]
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    holdout_trades = {v.name: [asdict(t) | {"net": t.net} for t in trades[(v.name, "holdout")]] for v in picks}
    result = {"generatedAt": datetime.now(UTC).isoformat(timespec="seconds"), "commit": commit, "designSha256": design,
              "dataHash": hashed, "observations": len(obs), "firstTrainDay": train_start, "windows": windows,
              "chosen": chosen_name, "iterationLog": log, "results": windows_m,
              "verdicts": {k: {"label": v.label, "checks": v.checks} for k, v in verdicts.items()},
              "holdoutTrades": holdout_trades}
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps(result, indent=1))  # json-data-ignore: research report outside the repository

    series = {f"{v.name} {'(reel)' if v is VARIANTS[0] else '(chosen)' if v.round == 1 else '(round 2)'}": cumulative(
        trades[(v.name, "train")] + trades[(v.name, "validation")] + trades[(v.name, "holdout")]) for v in picks}
    bounds = [(name, int(datetime.fromisoformat(start + "T09:30:00").replace(tzinfo=study.NEW_YORK).timestamp()))
              for name, (start, _) in windows.items()]
    (out / "equity.svg").write_text(equity_svg(series, bounds))

    md: list[str] = ["# Residual reversion (reel Dg-TNT-hA3o): backtest on ES, NQ and ZN 5-minute bars\n",
                     f"Run {result['generatedAt']} at commit {commit[:9]}. Research only: no orders. Design: "
                     "docs/vertex-rebuild/designs/vertex-reel-residual-reversion/design.md.\n", "## Answer\n"]
    for v in picks:
        vd, hold = verdicts[v.name], trades[(v.name, "holdout")]
        label = " (reel rules)" if v is VARIANTS[0] else " (chosen on train)" if v.round == 1 else " (round 2)"
        md.append(f"- **{v.name}{label}: {vd.label}.** Last week "
                  f"(2026-12-07 to 12-11): {len(hold)} trades, net {usd(study.total(hold))} after costs; validation "
                  f"net {usd(study.total(trades[(v.name, 'validation')]))}.")
        md.extend(f"  - {'✅' if ok else '❌'} {name}: {value}" for name, ok, value in vd.checks)
    md.append("\n![Cumulative net P&L per NQ unit](equity.svg)\n")
    md.append(f"Data: {len(obs)} regular-session 5-minute observations, {obs[0].day} to {obs[-1].day}; first train "
              f"day {train_start}; data hash {hashed[:12]}; design hash {design[:12]}.\n")
    md.append("## Results per window (USD per 1 NQ + ES hedge)\n")
    md.append(HEAD)
    md.extend(row(k, m) for k, m in windows_m.items())
    md.append("\n## Iteration log (train window, base costs)\n")
    md.append(HEAD)
    md.extend(row(f"{e['variant']}: {e['reason']}", e["train"]) for e in log)
    md.append(f"\nChosen: **{chosen_name or 'none (no variant with 30 train trades)'}**.\n")
    md.append("## Last week's trades\n")
    for v in picks:
        md.append(f"### {v.name}\n")
        md.append("|Entry (New York)|Exit|Side|ES hedge|Gap bp|P90 bp|NQ P&L|ES P&L|Fees|Net|\n"
                  "|---|---|---|---|---|---|---|---|---|---|")
        for t in trades[(v.name, "holdout")]:
            side = "long NQ / short ES" if t.side > 0 else "short NQ / long ES"
            md.append(f"|{stamp(t.entry_t)}|{stamp(t.exit_t)}|{side}|{t.es_contracts}|{t.gap:.2f}|{t.threshold:.2f}|"
                      f"{usd(t.nq_pnl)}|{usd(t.es_pnl)}|{usd(t.fees)}|{usd(t.net)}|")
        md.append("")
    (out / "report.md").write_text("\n".join(md) + "\n")
    print("\n".join(md[:16]))
    print(f"report: {out / 'report.md'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
