"""Market Net Flow dip-buy veto study runner (research only): services/research/strategies/fom_netflow_veto/study.py.

Places no orders and writes nothing to Postgres. Reads the stored QuantData net drift history (--data, the same files
as the flow control study) and writes results.json and index.html to --out, outside the repository.

  python research/backtests/fom-netflow-veto/run.py --dry-run     sessions, skipped days and event counts only
  python research/backtests/fom-netflow-veto/run.py --out ~/Documents/reports/web/vertex-fom-netflow-veto
"""
from __future__ import annotations

import argparse
import html
import json
import subprocess
import sys
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))

from strategies.flow_control import data  # noqa: E402
from strategies.flow_control.download import outside_repository  # noqa: E402
from strategies.fom_netflow_veto import study  # noqa: E402
from strategies.imom.data import is_closed, is_early_close  # noqa: E402

DEFAULT_OUT = Path.home() / "Documents" / "reports" / "web" / "vertex-fom-netflow-veto"
EXPECTED_SESSIONS = 463


def dirty_paths() -> list[str]:
    status = subprocess.run(["git", "-C", str(ROOT), "status", "--porcelain", "--untracked-files=no"],
                            capture_output=True, text=True, check=True).stdout
    return [line[3:] for line in status.splitlines()]


def next_trading_day(day: str) -> str:
    d = date.fromisoformat(day) + timedelta(days=1)
    while is_closed(d):
        d += timedelta(days=1)
    return d.isoformat()


def load(root: Path) -> tuple[list[study.Session], Counter, int, int, list[Path]]:
    sessions, skipped, files = [], Counter(), []
    early = derived = 0
    for day in data.candidate_days(root):
        if is_early_close(date.fromisoformat(day)):
            early += 1
            continue
        spy, spx = data.read_ticker(root, "SPY", day), data.read_ticker(root, "SPX", day)
        if isinstance(spy, str) or isinstance(spx, str):
            skipped.update(f"{t}:{r}" for t, r in (("SPY", spy), ("SPX", spx)) if isinstance(r, str))
            continue
        derived += spy.derived_total or spx.derived_total
        files += [*spy.files, *spx.files]
        sessions.append(study.Session(day, spy.price, spy.minutes, spx.minutes))
    return sessions, skipped, early, derived, files


def _pct(value: float | None, digits: int = 3) -> str:
    return "-" if value is None else f"{100 * value:.{digits}f}%"


def _p(value: float | None) -> str:
    return "-" if value is None else f"{value:.4f}"


def _row(label: str, row: dict) -> str:
    f, h1, h2 = row["full"], row["half1"], row["half2"]
    cells = [label, f"{f['vetoed']}/{f['other']}", _pct(f["vetoedMean"]), _pct(f["otherMean"]), _pct(f["vetoedMedian"]),
             _pct(f["otherMedian"]), _pct(f["lift"]), f"{_pct(f['liftLow'])} to {_pct(f['liftHigh'])}",
             _pct(h1["lift"]), _pct(h2["lift"]), _p(row["p"]), _p(row["holm"]),
             f"{_num(f['vetoedMeanMinute'])}/{_num(f['otherMeanMinute'])}",
             f"{_num(f['vetoedMeanGaps'])}/{_num(f['otherMeanGaps'])}"]
    return "<tr>" + "".join(f"<td>{html.escape(c)}</td>" for c in cells) + "</tr>"


def _num(value: float | None) -> str:
    return "-" if value is None else f"{value:.0f}"


HEADER = ("cell", "vetoed/other", "vetoed mean", "other mean", "vetoed median", "other median", "lift", "lift 95%",
          "lift H1", "lift H2", "p", "Holm p", "mean dip minute vetoed/other",
          "mean missing minutes vetoed/other")


def render(result: dict) -> str:
    v = result["verdict"]
    rows = [_row(f"SPY {row['size'] * 100:.2f}% {row['rule']} {row['horizon']}"
                 + (" (primary)" if row is result["primary"] else ""), row) for row in result["grid"]]
    rows += [_row(f"SPX 0.50% simple {h}", c) for h, c in result["spx"].items()]
    rows += [_row("SPY 0.50% calls-only to_close (ablation)", result["ablation"]),
             _row("SPY 0.50% simple to_close, at most 10 missing minutes (G5)", result["sensitivity"]),
             _row("SPY 0.50% simple to_close per sqrt(minute left) (G5)", result["scaled"])]
    gates = "".join(f"<li>{g}: {'pass' if v[g] else 'fail'}</li>" for g in ("G1", "G2", "G3", "G4", "G5"))
    head = "".join(f"<th>{h}</th>" for h in HEADER)
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Net flow dip-buy veto study</title>
<style>body{{background:#111418;color:#e8e3d3;font-family:sans-serif;margin:16px;line-height:1.4}}
table{{border-collapse:collapse;font-size:13px;display:block;overflow-x:auto}}td,th{{border:1px solid #374151;padding:4px 6px;text-align:right}}
th{{color:#c9a227}}td:first-child{{text-align:left}}h1{{font-size:20px}}.v{{color:#c9a227;font-size:18px}}</style></head><body>
<h1>Market Net Flow dip-buy veto (@figuringoutmoney #4)</h1>
<p class="v">Verdict: {html.escape(v['verdict'])}</p><ul>{gates}</ul>
<p>Sessions {result['sessions']} ({html.escape(str(result['firstDay']))} to {html.escape(str(result['lastDay']))}), second
half from {html.escape(str(result['halfSplitDay']))}. Lift = mean SPY return of the other dips minus the mean of the
vetoed dips; the claim says lift &gt; 0. The primary cell is the confirmatory test; Holm p covers the 15 other SPY
cells. Dips at 10:00 (already below the level): {html.escape(json.dumps(result['dipsAtTen']))}. Research only: no
orders, no trading authority.</p>
<table><tr>{head}</tr>{''.join(rows)}</table>
<p>Generated {html.escape(result['generatedAt'])}, commit {html.escape(result['commit'])}, design
{html.escape(result['designSha256'][:16])}, data hash {html.escape(result['dataHash'][:16])}.</p></body></html>
"""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", default=None)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--permutations", type=int, default=study.PERMUTATIONS)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    root = outside_repository(data.data_root(args.data), ROOT)
    design = study.design_sha256()
    if design != study.DESIGN_SHA256:
        raise SystemExit(f"design text above '{study.RESULTS_HEADING}' changed: {design} != {study.DESIGN_SHA256}")
    sessions, skipped, early, derived, files = load(root)
    next_day = {s.day: next_trading_day(s.day) for s in sessions}
    data_hash = data.data_hash(data.data_manifest(files))
    print(f"sessions {len(sessions)} ({sessions[0].day if sessions else '-'} to {sessions[-1].day if sessions else '-'}), "
          f"early closes {early}, derived total {derived}, skipped {dict(skipped)}, data hash {data_hash}")
    if args.dry_run:
        counts = Counter((e.half, e.vetoed) for e in study.events(sessions, next_day)
                         if e.flow == "SPY" and e.size == study.PRIMARY_SIZE and e.rule == study.PRIMARY_RULE)
        for (half, vetoed), n in sorted(counts.items()):
            print(f"primary cell half {half} {'vetoed' if vetoed else 'other '} {n}")
        return 0 if len(sessions) == EXPECTED_SESSIONS else 1
    if len(sessions) != EXPECTED_SESSIONS:
        raise SystemExit(f"expected {EXPECTED_SESSIONS} sessions, found {len(sessions)}")
    if args.permutations != study.PERMUTATIONS:
        raise SystemExit(f"the pre-registered run uses {study.PERMUTATIONS} permutations")
    if dirty := dirty_paths():
        raise SystemExit(f"commit the study first; uncommitted: {dirty}")
    out = outside_repository(args.out, ROOT)
    if (out / "results.json").exists():
        raise SystemExit(f"{out / 'results.json'} exists: the study runs once")
    result = study.study(sessions, next_day, permutations=args.permutations)
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    result |= {"generatedAt": datetime.now(UTC).isoformat(timespec="seconds"), "commit": commit,
               "designSha256": design, "dataHash": data_hash, "skipped": dict(skipped),
               "earlyCloses": early, "derivedTotalSessions": derived, "permutations": args.permutations,
               "seed": study.SEED}
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps(result, indent=1))  # json-data-ignore: research report outside the repository
    (out / "index.html").write_text(render(result))
    print(json.dumps(result["verdict"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
