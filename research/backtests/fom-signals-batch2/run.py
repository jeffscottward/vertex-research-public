"""Run the second batch of @figuringoutmoney signal checks on fetched data and write the results as Markdown.

Usage: python3 research/backtests/fom-signals-batch2/run.py --data <data dir> --out <results.md>
Standard library only; reads the files of fetch_data.py. Research only: no order, no broker call.
The Holm adjustment covers the six tests of this run.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "services" / "research"))
from strategies.fom_signals import study as base
from strategies.fom_signals_batch2 import setups, study

SECTORS = ["XLB", "XLE", "XLF", "XLI", "XLK", "XLP", "XLU", "XLV", "XLY"]
SCAN = ["SOXX", "JETS", *SECTORS]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    data: Path = args.data.expanduser()

    def closes(name: str) -> dict:
        # ETFs use dividend-adjusted closes; the S&P 500 index has no dividends.
        return base.load_closes(data / f"{name}.csv", adjusted=name != "GSPC")

    def ohlc(name: str) -> setups.Ohlc:
        return setups.load_ohlc(data / f"{name}.ohlc.csv")

    spy = closes("SPY")
    claims = [
        study.oil_inverse_scan(closes("USO"), spy, {name: closes(name) for name in SCAN}),
        study.kweb_dollar_reversal(ohlc("KWEB"), ohlc("DXY")),
        study.spx_commodity_break(closes("GSPC"), closes("DBC")),
        *study.naaim_bands(setups.load_weekly(data / "NAAIM.csv"), spy),
        study.holy_grail({name: ohlc(name) for name in ["SPY", "QQQ", *SECTORS]}),
    ]
    out: Path = args.out.expanduser()
    out.write_text(base.render(base.finalize(claims)))
    print(out.read_text())


if __name__ == "__main__":
    main()
