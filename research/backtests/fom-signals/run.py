"""Run the @figuringoutmoney signal checks on fetched data and write the results as Markdown.

Usage: python3 research/backtests/fom-signals/run.py --data <data dir> --out <results.md>
Standard library only; reads the files of fetch_data.py. Research only: no order, no broker call.
"""
from __future__ import annotations

import argparse
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "services" / "research"))
from strategies.fom_signals import study

# ETFs use dividend-adjusted closes; indices, futures and crypto have no dividends.
ADJUSTED = {"SPY", "QQQ", "XLP"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    data: Path = args.data.expanduser()
    load = {name: study.load_closes(data / f"{name}.csv", name in ADJUSTED)
            for name in ("GSPC", "NDX", "SPY", "QQQ", "XLP", "VIX", "VIX3M", "VXN", "HGX", "BTC", "GOLD")}
    last = max(load["GSPC"])
    claims = [
        study.rule_of_16(load["GSPC"], load["VIX"]),
        study.iv_hv_discount(load["QQQ"], load["VXN"]),
        study.term_inversion(load["SPY"], load["VIX"], load["VIX3M"]),
        study.btc_gold_roc(load["BTC"], load["GOLD"]),
        study.toothpaste(load["XLP"], load["SPY"]),
        study.housing_correlation(load["GSPC"], load["HGX"], date(2007, 1, 1)),
        study.santa_rally(load["GSPC"], last.year - 1),
        study.santa_warning(load["GSPC"], last.year - 1),
        study.post_midterm(load["GSPC"], 1950, last.year),
        study.three_corrections(load["NDX"]),
        study.thirty_week(load["SPY"]),
    ]
    out: Path = args.out.expanduser()
    out.write_text(study.render(study.finalize(claims)))
    print(out.read_text())


if __name__ == "__main__":
    main()
