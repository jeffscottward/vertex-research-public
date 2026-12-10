"""Proposed option-model constants from the daily chain snapshots of snapshot.py (research only).

Reads every <store>/<day>/<run>/summary.json. One day counts once per symbol: the latest run of the day
that has quotes for the symbol. Per symbol and day:
- half-spread: mean over the four reference legs and the expiries, as a fraction of the mid;
- call slope and put slope: mean over the expiries (IV change per standardized-moneyness unit).
Across the days the script reports the median and the 25th and 75th percentile. The proposal is the
median. It is ready when every symbol has MIN_DAYS days (20 trading days = 4 weeks); before that the
report says "not ready" and the model constants stay as they are.

  python3 research/backtests/option-chain/calibrate.py --store ~/.local/share/vertex/option-chain \
      [--symbols core7|forms-etfs|leaders|forms-all|observed|SYM1,SYM2] \
      [--out <report work dir>/option-chain-calibration.json]

The JSON has `proposed.halfSpread` (fraction of the mid), `proposed.callSlope` and `proposed.putSlope`
per symbol.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import statistics
import sys
from datetime import date
from pathlib import Path

SCHEMA = 1
SNAPSHOT_SCHEMA = 2  # the summary.json schema of snapshot.py that this report reads
MIN_DAYS = 20
ROOT = Path(__file__).resolve().parents[3]
MODEL = ROOT / "services/research/strategies/qc_ports/options.py"
SNAPSHOT = Path(__file__).with_name("snapshot.py")
# Assumed class baselines matching services/research/strategies/qc_ports/forms.py PROXY_MODELS + LIQUID_EQUITY.
# Verified for exact parity in services/research/tests/test_option_chain.py.
PROXY_BASELINE: dict[str, tuple[float, float]] = {
    **dict.fromkeys(("EEM", "EFA", "XLE", "XLF", "XLK", "GDX"), (0.02, -0.25)),
    **dict.fromkeys(("XLB", "XLI", "XLP", "XLU", "XLV", "XLY", "XLRE", "XLC", "KO", "PEP"), (0.03, -0.25)),
    **dict.fromkeys(("VNQ", "EWA", "EWC"), (0.04, -0.25)),
    "TLT": (0.02, 0.0),
    **dict.fromkeys(("IEF", "DBC", "FXE", "FXB", "FXA", "CORN"), (0.04, 0.0)),
}
LEADER_DEFAULT_BASELINE: tuple[float, float] = (0.02, -0.25)

def day_value(items: list[dict]) -> dict | None:
    """Half-spread (fraction of the mid) and wing slopes of one symbol on one day; None when a part is missing."""
    spreads = [value for item in items for value in item["halfSpreadPct"].values() if value is not None]
    calls = [item["callSlope"] for item in items if item["callSlope"] is not None]
    puts = [item["putSlope"] for item in items if item["putSlope"] is not None]
    if not spreads or not calls or not puts:
        return None
    return {"halfSpread": statistics.fmean(spreads) / 100, "callSlope": statistics.fmean(calls),
            "putSlope": statistics.fmean(puts)}


def _scan_store(store: Path) -> tuple[dict[str, dict[str, dict]], dict[str, dict[str, dict[str, float]]], list[str]]:
    """Single pass over `<store>/*/*/summary.json`.

    Returns `(complete_days, partial_days, skipped)` where `complete_days[sym][day]` holds only days with all three
    measurements (`day_value`) and `partial_days[sym][metric][day]` keeps the latest non-null run per metric and day
    so thin-wing symbols still expose measured half-spreads and single-wing slopes without relaxing `--check-ready`.
    """
    complete: dict[str, dict[str, dict]] = {}
    partial: dict[str, dict[str, dict[str, float]]] = {}
    skipped = []
    for path in sorted(store.glob("*/*/summary.json")):  # day, then run time: later runs replace earlier ones
        try:
            summary = json.loads(path.read_text())
            if summary["schema"] != SNAPSHOT_SCHEMA:
                raise ValueError(f"schema {summary['schema']}, not {SNAPSHOT_SCHEMA}")
            day = date.fromisoformat(summary["day"]).isoformat()
            raw_symbols = summary["symbols"]
            parsed: dict[str, tuple[dict | None, float | None, float | None, float | None]] = {}
            for symbol, items in raw_symbols.items():
                full = day_value(items)
                spreads = [value for item in items for value in item["halfSpreadPct"].values() if value is not None]
                calls = [item["callSlope"] for item in items if item["callSlope"] is not None]
                puts = [item["putSlope"] for item in items if item["putSlope"] is not None]
                parsed[symbol] = (
                    full,
                    statistics.fmean(spreads) / 100 if spreads else None,
                    statistics.fmean(calls) if calls else None,
                    statistics.fmean(puts) if puts else None,
                )
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:  # JSONDecodeError is a ValueError
            skipped.append(f"{path}: {type(error).__name__}: {error}")
            continue
        for symbol, (full, hs, cs, ps) in parsed.items():
            if full is not None:
                complete.setdefault(symbol, {})[day] = full
            if hs is not None or cs is not None or ps is not None:
                bucket = partial.setdefault(symbol, {"halfSpread": {}, "callSlope": {}, "putSlope": {}})
                if hs is not None:
                    bucket["halfSpread"][day] = hs
                if cs is not None:
                    bucket["callSlope"][day] = cs
                if ps is not None:
                    bucket["putSlope"][day] = ps
    return complete, partial, skipped


def load_days(store: Path) -> tuple[dict[str, dict[str, dict]], list[str]]:
    """(symbol -> day -> day value, the run files left out). A day value comes from the latest run of the
    day that has quotes for the symbol. A file is left out when it is damaged or has another schema
    (another method of measurement): `snapshot.py --remeasure` writes it again from the stored CSV files."""
    complete, _partial, skipped = _scan_store(store)
    return complete, skipped


def spread_of(values: list[float]) -> dict:
    """Median and quartiles (inclusive method; one value gives that value three times)."""
    if len(values) == 1:
        return {"median": values[0], "p25": values[0], "p75": values[0]}
    low, median, high = statistics.quantiles(values, n=4, method="inclusive")
    return {"median": median, "p25": low, "p75": high}


def calibrate(store: Path, model: dict, min_days: int = MIN_DAYS) -> dict:
    """The report: per symbol the day count and the statistics, the proposal and whether it is ready."""
    days, partial_days, skipped = _scan_store(store)
    symbols = {}
    partial_out: dict[str, dict[str, int | float | None]] = {}
    for symbol in model["halfSpread"]:
        values = days.get(symbol, {})
        stats = {key: spread_of([value[key] for value in values.values()]) if values else None
                 for key in ("halfSpread", "callSlope", "putSlope")}
        raw_slope = model["slope"][symbol]
        model_entry: dict[str, float | None] = {
            "halfSpread": model["halfSpread"][symbol],
            "slope": None if raw_slope is None else float(raw_slope),
        }
        if raw_slope is not None and hasattr(raw_slope, "call"):
            model_entry["callSlope"] = float(raw_slope.call)
            model_entry["putSlope"] = float(raw_slope)
        symbols[symbol] = {"days": len(values), "firstDay": min(values, default=None), "lastDay": max(values, default=None),
                           "model": model_entry, **stats}
        if not values:
            p_bucket = partial_days.get(symbol)
            if p_bucket and p_bucket["halfSpread"]:
                hs_vals = list(p_bucket["halfSpread"].values())
                cs_vals = list(p_bucket["callSlope"].values())
                ps_vals = list(p_bucket["putSlope"].values())
                partial_out[symbol] = {
                    "halfSpreadDays": len(hs_vals),
                    "halfSpread": round(spread_of(hs_vals)["median"], 4),
                    "callSlopeDays": len(cs_vals),
                    "callSlope": round(spread_of(cs_vals)["median"], 3) if cs_vals else None,
                    "putSlopeDays": len(ps_vals),
                    "putSlope": round(spread_of(ps_vals)["median"], 3) if ps_vals else None,
                }
    counted = [entry["days"] for entry in symbols.values()]
    ready = bool(counted) and min(counted) >= min_days
    proposed = {key: {symbol: round(entry[key]["median"], digits) for symbol, entry in symbols.items() if entry[key]}
                for key, digits in (("halfSpread", 4), ("callSlope", 3), ("putSlope", 3))}
    return {"schema": SCHEMA, "store": str(store), "minDays": min_days, "ready": ready,
            "daysMin": min(counted, default=0), "daysMax": max(counted, default=0), "skipped": skipped,
            "symbols": symbols, "proposed": proposed, "partial": partial_out}


def table(report: dict) -> str:
    def cell(entry: dict | None, scale: float, digits: int) -> str:
        if entry is None:
            return "no data"
        return f"{entry['median'] * scale:.{digits}f} ({entry['p25'] * scale:.{digits}f} to {entry['p75'] * scale:.{digits}f})"

    def model_spread(value: float | None) -> str:
        return "n/a" if value is None else f"{value * 100:.2f}"

    def model_slope(entry_model: dict) -> str:
        if "callSlope" in entry_model and "putSlope" in entry_model:
            return f"{entry_model['callSlope']:+.3f} / {entry_model['putSlope']:+.3f}"
        value = entry_model["slope"]
        return "n/a" if value is None else f"{value:+.2f}"

    lines = ["| ETF | Days | Half-spread %, model | Measured: median (p25 to p75) | Skew slope, model | Calls | Puts |",
             "|---|---|---|---|---|---|---|"]
    for symbol, entry in report["symbols"].items():
        lines.append(f"| {symbol} | {entry['days']} | {model_spread(entry['model']['halfSpread'])} | {cell(entry['halfSpread'], 100, 2)} "
                     f"| {model_slope(entry['model'])} | {cell(entry['callSlope'], 1, 3)} | {cell(entry['putSlope'], 1, 3)} |")
    state = "ready" if report["ready"] else "not ready"
    lines.append(f"\n{state}: {report['daysMin']} of {report['minDays']} days (the symbol with the fewest days)")
    lines.extend(f"left out: {entry}" for entry in report["skipped"])
    return "\n".join(lines)


def _load_snapshot_module():
    spec = importlib.util.spec_from_file_location("option_chain_snapshot_helper", SNAPSHOT)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Cannot load {SNAPSHOT}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def current_model() -> dict:
    """The constants of the qc-ports option model, loaded from its file (it imports only math)."""
    spec = importlib.util.spec_from_file_location("qc_ports_options", MODEL)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return {"halfSpread": dict(module.HALF_SPREAD_PCT), "slope": dict(module.SKEW)}


def model_for(spec: str | None = None, store: Path | None = None) -> dict:
    """Reference model constants for a universe preset (`core7`, `forms-etfs`, `leaders`, `forms-all`,
    `observed`) or a comma-separated symbol list."""
    if spec is None or not spec.strip() or spec.strip().lower() == "core7":
        return current_model()
    core = current_model()
    snap = _load_snapshot_module()
    sp100 = set(snap.load_sp100())
    if spec.strip().lower() == "observed":
        if store is None:
            raise ValueError("--symbols observed requires --store")
        days, _ = load_days(store)
        symbols = tuple(sorted(days))
    else:
        symbols = snap.resolve_symbols(spec)
    half_spread: dict[str, float | None] = {}
    slope: dict[str, float | None] = {}
    for symbol in symbols:
        if symbol in core["halfSpread"]:
            half_spread[symbol] = core["halfSpread"][symbol]
            slope[symbol] = core["slope"][symbol]
        elif symbol in PROXY_BASELINE:
            half_spread[symbol], slope[symbol] = PROXY_BASELINE[symbol]
        elif symbol in sp100:
            half_spread[symbol], slope[symbol] = LEADER_DEFAULT_BASELINE
        else:
            half_spread[symbol], slope[symbol] = None, None
    return {"halfSpread": half_spread, "slope": slope}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--store", required=True, type=Path, help="snapshot store directory of snapshot.py")
    parser.add_argument("--min-days", type=int, default=MIN_DAYS)
    parser.add_argument(
        "--symbols",
        default=None,
        help="universe preset (core7, forms-etfs, leaders, forms-all, observed) or comma-separated symbols (default: core7)",
    )
    parser.add_argument("--out", type=Path, default=None, help="write the report JSON here")
    parser.add_argument(
        "--check-ready",
        action="store_true",
        help="exit 3 when the report is not ready yet (0 when ready), for gate timers (distinct from argparse exit 2)",
    )
    args = parser.parse_args()
    store = args.store.expanduser()
    report = calibrate(store, model_for(args.symbols, store), args.min_days)
    print(table(report))
    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(report, indent=1))
    return 3 if args.check_ready and not report["ready"] else 0

if __name__ == "__main__":
    sys.exit(main())
