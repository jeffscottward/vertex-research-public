"""Analytics CLI. Run from services/research: python -m analytics <command>.

Commands
  report  --data DIR [--backend gs-quant|ml4t] [--out FILE.html] [--json FILE.json]   Core 7 risk table (offline)

The default output is <repo>/private/analytics/core7-risk.html. Research only:
no orders, no broker, no Marquee and no network access. Exit code 2 means the
selected pinned backend is not installed or a GsSession is set. Exit code 1
means no data or bad data.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .gs_quant_backend import GsQuantAnalytics, GsQuantSessionActive, GsQuantUnavailable
from .ml4t_backend import Ml4tSeriesAnalytics, Ml4tUnavailable
from .ports import SeriesAnalytics
from .report import build_report, load_core7, render_html

REPO = Path(__file__).resolve().parents[3]


def _select_backend(name: str) -> SeriesAnalytics:
    if name == "ml4t":
        return Ml4tSeriesAnalytics()
    return GsQuantAnalytics()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="analytics")
    sub = parser.add_subparsers(dest="command", required=True)
    r = sub.add_parser("report")
    r.add_argument("--data", required=True, help="directory with <SYMBOL>.csv Core 7 daily files")
    r.add_argument("--backend", choices=("gs-quant", "ml4t"), default="gs-quant", help="SeriesAnalytics backend")
    r.add_argument("--out", default=str(REPO / "private" / "analytics" / "core7-risk.html"))
    r.add_argument("--json", dest="json_out")
    args = parser.parse_args(argv)

    series = load_core7(Path(args.data))
    if not series:
        print(json.dumps({"error": f"no Core 7 CSV files in {args.data}"}), file=sys.stderr)
        return 1
    try:
        report = build_report(series, _select_backend(args.backend))
    except (GsQuantUnavailable, GsQuantSessionActive, Ml4tUnavailable) as error:
        print(json.dumps({"error": str(error)}), file=sys.stderr)
        return 2
    except ValueError as error:
        print(json.dumps({"error": f"bad input data: {error}"}), file=sys.stderr)
        return 1
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(render_html(report))
    if args.json_out:
        Path(args.json_out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json_out).write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"written": str(out), "engine": report["engine"], "missing": report["missing"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
