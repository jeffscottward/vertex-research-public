"""The Triple RSI rule as a request of the validation command (research only).

  python -m strategies.triple_rsi.validation <daily.csv> <request.json>
  python -m backtesting.validation <request.json> <report.json>

The CSV has the columns date, open, high, low, close (a split-adjusted ETF such as SPY). 36 parameter sets
around the stated rule. The earlier study (docs/specs/strategies/triple-rsi.md) tried 360 variants on the same
idea; its count and its variance of the Sharpe ratios are part of the request, so luck is not undercounted.
"""
from __future__ import annotations

import csv
import itertools
import json
import sys
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

from .dsl import definition
from .rules import STATED

__all__ = ["cases", "request"]

COST_BPS = 5  # per side, the base cost of the earlier study
# study.py "trials" of the 2026-11-12 run: number of strategy runs and variance of their Sharpe ratios per bar.
PRIOR_TRIALS = {"count": 360, "sharpeVariance": 0.0001824070872174028}
LENGTHS, ENTRIES, TRENDS, EXITS = (4, 5, 6), (25.0, 30.0, 35.0), (150, 200), (50.0, 60.0)


def cases() -> list[dict]:
    """One case per parameter set; the stated rule is one of them."""
    grid = itertools.product(LENGTHS, ENTRIES, TRENDS, EXITS)
    params = [replace(STATED, length=length, entry_below=entry, trend_length=trend, exit_above=leave)
              for length, entry, trend, leave in grid]
    return [{"id": item.key(), "spec": {"rule": {"kind": "dsl", "definition": definition(item)}, "costBps": COST_BPS}}
            for item in params]


def request(path: Path, **settings: int) -> dict:
    with path.open(newline="") as handle:
        rows = list(csv.DictReader(handle))
    bars: dict[str, list[float]] = {name[0]: [float(row[name]) for row in rows] for name in ("open", "high", "low", "close")}
    bars["t"] = [datetime.fromisoformat(row["date"]).replace(tzinfo=UTC).timestamp() * 1000 for row in rows]
    return {"name": f"Triple RSI {path.stem}", "family": "swing-mean-reversion", "bars": bars, "cases": cases(),
            "priorTrials": PRIOR_TRIALS, "settings": settings}


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    Path(sys.argv[2]).write_text(json.dumps(request(Path(sys.argv[1]))))
