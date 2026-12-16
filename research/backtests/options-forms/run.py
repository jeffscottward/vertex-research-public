"""Options forms study: runs the options form of every library strategy that had none (research only).

Places no orders and writes nothing to Postgres. Reads the public daily data of the qc-ports fetch
and of research/backtests/options-forms/fetch_data.py (one flat directory) and writes one JSON
document to --out and a results table next to it (a report work directory outside the repository;
the app never reads it).

Run (rig, in the venv with services/research/requirements-nautilus-linux-py312.lock):
  python research/backtests/options-forms/run.py --data <data dir> --capital <account value, rounded> \
      --out <report work dir>/results.json
Diagnostics / measured reruns: `--cost-scale 0` (commissions only), `--chain <path>` (repeatable;
accepts calibrate.py JSON or snapshot summary.json and applies measured half-spreads and wing slopes
to Core 7 and every matching non-Core-7 underlying) and `--require-measured` (refuse any traded
symbol without measured quotes).

Method: research/backtests/options-forms/README.md.
"""
from __future__ import annotations

import argparse
import contextlib
import csv
import dataclasses
import gzip
import hashlib
import json
import math
import sys
from collections.abc import Iterator, Mapping, Sequence
from pathlib import Path
from statistics import mean, median, variance
from typing import Any
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))
sys.path.insert(0, str(ROOT / "research" / "backtests" / "freestockalerts"))
sys.path.insert(0, str(ROOT / "research" / "backtests" / "allocation"))

import funded_pie  # noqa: E402  (research/backtests/allocation/funded_pie.py: the owner's lower bar)
import sensitivity  # noqa: E402  (research/backtests/allocation/sensitivity.py: the measured option model)
import universe  # noqa: E402  (research/backtests/freestockalerts/universe.py)
from backtesting.optimizer import effective_trials as compute_effective_trials  # noqa: E402
from strategies.qc_ports import allocation as al  # noqa: E402
from strategies.qc_ports import forms as fm  # noqa: E402
from strategies.qc_ports import forms_library as fl  # noqa: E402
from strategies.qc_ports import ideas as qi  # noqa: E402
from strategies.qc_ports import options as om  # noqa: E402
from strategies.qc_ports import portfolio as pf  # noqa: E402
from strategies.qc_ports import study  # noqa: E402
from strategies.qc_ports.book import CALENDARS  # noqa: E402
from strategies.qc_ports.data import IV_INDEX, IV_TERM, load_bars, load_series  # noqa: E402
from strategies.qc_ports.ledger import run_ledger  # noqa: E402

START = "1993-01-29"
FORMS_SUMS = "FORMS_SHA256SUMS"
# Start delays in bars of the always-on baseline. Its spreads follow each other on the monthly expiries, so
# the first entry day sets every later one and there are two chains, about a month apart. The baseline Sharpe
# of check G7 is the mean over the two (the later one in the ledger only).
BASELINE_DELAYS = (0, 21)
# research/backtests/allocation/run.py as the allocation scripts import it: its statistics and its parity run.
base = sensitivity.base


def prior_trials(data: study.StudyData, capital: float, library: Path, log, *,
                 return_maps: dict[str, dict[str, float]] | None = None) -> dict[str, float]:
    """Per-day Sharpe of the options-form runs the allocation study counted (its steps 1 and 2).

    The reference ledger only: the allocation study checked these runs against NautilusTrader.
    When ``return_maps`` is provided, populates daily return maps keyed by trial name for N_eff.
    """
    outcomes, _metrics, _variance = study.run_family(data, nautilus=False, progress=lambda key: log(f"prior family {key}"))
    trials = {}
    for key, outcome in outcomes.items():
        if outcome.run.counted:
            trials[f"family:{key}"] = study.daily_sharpe(outcome.result)
            if return_maps is not None:
                return_maps[f"family:{key}"] = base.returns_by_day(outcome.result)
    runs = qi.family(data.facts)
    candidates = al.qc_candidates(runs) + base.qj_candidates(library)
    todo = {item["key"]: (item["definition"], item["start"]) for item in candidates}
    for item in candidates:
        if item["baseline"] and item["baseline"] not in todo:
            todo[item["baseline"]] = (runs[item["baseline"]].definition, runs[item["baseline"]].start)
    for key, (made, first) in todo.items():
        priced = al.owner_rule_trades(made, data.dataset, start=first)
        result = run_ledger(priced, capital, dates=[day for day in data.dataset.calendar if day >= first])
        trials[f"owner:{key}"] = study.daily_sharpe(result)
        if return_maps is not None:
            return_maps[f"owner:{key}"] = base.returns_by_day(result)
        log(f"prior owner-rule {key}")
    return trials


def returns_sidecar_path(out_path: Path) -> Path:
    """Sibling gzipped daily return maps artifact written beside ``--out``."""
    return out_path.with_name(f"{out_path.name}.returns.json.gz")


def proxy_check(dataset: pf.Dataset) -> dict[str, dict]:
    """The proxy IV index against the Cboe index of the Core 7 symbols that have one (SPY is the reference)."""
    out = {}
    for symbol in qi.CORE7:
        if symbol == pf.CALENDAR_SYMBOL:
            continue
        proxy = fm.proxy_iv_index(dataset.bars[symbol], dataset.bars[pf.CALENDAR_SYMBOL], dataset.series["VIX"])
        actual = dataset.series[IV_INDEX[symbol]]
        ratios = [proxy[day] / actual[day] for day in proxy if actual.get(day)]
        out[symbol] = {"index": IV_INDEX[symbol], "days": len(ratios), "medianRatio": median(ratios),
                       "meanAbsError": sum(abs(ratio - 1) for ratio in ratios) / len(ratios)}
    return out


def load_extra(root: Path, symbols, *, required: bool, log) -> dict:
    bars = {}
    for symbol in symbols:
        if (root / f"{symbol}.csv").exists():
            bars[symbol] = load_bars(symbol, root)
        elif required:
            raise SystemExit(f"{symbol}.csv is missing in {root}: run research/backtests/options-forms/fetch_data.py")
        else:
            log(f"no data for {symbol}: left out")
    return bars


def load_splits(root: Path, symbol: str) -> dict[str, float]:
    """Effective date -> ratio of every split of `symbol` (`<SYMBOL>.splits.csv` of the options-forms fetch)."""
    path = root / f"{symbol}.splits.csv"
    if not path.exists():
        raise SystemExit(f"{path.name} is missing in {root}: run research/backtests/options-forms/fetch_data.py")
    with path.open(newline="") as handle:
        return {row["date"]: float(row["ratio"]) for row in csv.DictReader(handle)}


def scale_spread_costs(scale: float) -> None:
    """A cost scenario (diagnostic, not the study model): every Core 7 half spread times `scale`.

    At 0 the one-cent floor of the half spread goes too, so only the commission is left.
    """
    for symbol in om.HALF_SPREAD_PCT:
        om.HALF_SPREAD_PCT[symbol] *= scale
    if scale == 0:
        om.MIN_HALF_SPREAD = 0.0


def _finite_number(value: Any, label: str, *, non_negative: bool = False) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{label} must be a finite number")
    if non_negative and value < 0:
        raise ValueError(f"{label} must not be negative")
    return float(value)


def load_measured_quotes(paths: Sequence[Path]) -> dict[str, Any]:
    """Load measured half-spreads and wing skew slopes from one or more calibrate.py reports or
    snapshot.py summary.json files. Later files override earlier ones."""
    if not paths:
        raise ValueError("load_measured_quotes needs at least one path")
    half_spread: dict[str, float] = {}
    call_slope: dict[str, float | None] = {}
    put_slope: dict[str, float | None] = {}
    complete_symbols: set[str] = set()
    sources: list[dict[str, Any]] = []
    for raw_path in paths:
        path = Path(raw_path)
        payload = json.loads(path.read_text())
        if not isinstance(payload, Mapping):
            raise ValueError(f"Unrecognized chain file format (expected JSON object): {path}")
        loaded: list[str] = []
        partial_loaded: list[str] = []
        missing_in_file: list[str] = []
        if isinstance(payload.get("proposed"), Mapping):
            proposed = payload["proposed"]
            hs_map = proposed.get("halfSpread")
            cs_map = proposed.get("callSlope")
            ps_map = proposed.get("putSlope")
            if not all(isinstance(part, Mapping) for part in (hs_map, cs_map, ps_map)):
                raise ValueError(f"Calibration file {path} is missing proposed halfSpread/callSlope/putSlope")
            if set(hs_map) != set(cs_map) or set(hs_map) != set(ps_map):
                raise ValueError(f"Calibration file {path} has mismatched symbol sets in proposed")
            for symbol in sorted(hs_map):
                half_spread[symbol] = _finite_number(hs_map[symbol], f"{symbol} halfSpread", non_negative=True)
                call_slope[symbol] = _finite_number(cs_map[symbol], f"{symbol} callSlope")
                put_slope[symbol] = _finite_number(ps_map[symbol], f"{symbol} putSlope")
                complete_symbols.add(symbol)
                loaded.append(symbol)
            partial_map = payload.get("partial")
            skipped_complete_partial = 0
            if partial_map is not None:
                if not isinstance(partial_map, Mapping):
                    raise ValueError(f"Calibration file {path} has invalid partial section")
                for symbol in sorted(partial_map):
                    entry = partial_map[symbol]
                    if not isinstance(entry, Mapping) or "halfSpread" not in entry:
                        raise ValueError(f"Calibration file {path} has invalid partial entry for {symbol}")
                    hs_val = _finite_number(
                        entry["halfSpread"], f"{symbol} partial halfSpread", non_negative=True,
                    )
                    raw_cs = entry.get("callSlope")
                    raw_ps = entry.get("putSlope")
                    cs_val = None if raw_cs is None else _finite_number(raw_cs, f"{symbol} partial callSlope")
                    ps_val = None if raw_ps is None else _finite_number(raw_ps, f"{symbol} partial putSlope")
                    if symbol in hs_map or symbol in complete_symbols:
                        skipped_complete_partial += 1
                        continue
                    half_spread[symbol] = hs_val
                    call_slope[symbol] = cs_val
                    put_slope[symbol] = ps_val
                    loaded.append(symbol)
                    partial_loaded.append(symbol)
            if not loaded and not skipped_complete_partial:
                raise ValueError(f"Calibration file {path} has no usable measured symbols")
            src_entry: dict[str, Any] = {
                "path": str(path), "kind": "calibration", "ready": payload.get("ready"),
                "daysMin": payload.get("daysMin"), "minDays": payload.get("minDays"), "symbols": sorted(loaded),
            }
            if partial_loaded:
                src_entry["partialSymbols"] = sorted(partial_loaded)
            sources.append(src_entry)
        elif isinstance(payload.get("symbols"), Mapping):
            errors = payload.get("errors") if isinstance(payload.get("errors"), Mapping) else {}
            sym_map = payload["symbols"]
            extended = not set(sym_map).issubset(qi.CORE7)
            for symbol, expiries in sym_map.items():
                if not isinstance(expiries, list):
                    raise ValueError(f"Snapshot file {path} has invalid expiries for {symbol}")
                spreads = [
                    _finite_number(value, f"{symbol} halfSpreadPct", non_negative=True)
                    for item in expiries
                    for value in item["halfSpreadPct"].values()
                    if value is not None
                ]
                calls = [
                    _finite_number(item["callSlope"], f"{symbol} callSlope")
                    for item in expiries
                    if item["callSlope"] is not None
                ]
                puts = [
                    _finite_number(item["putSlope"], f"{symbol} putSlope")
                    for item in expiries
                    if item["putSlope"] is not None
                ]
                if not (spreads and calls and puts):
                    if symbol in errors or extended:
                        missing_in_file.append(symbol)
                        continue
                    raise ValueError(f"The chain snapshot has no usable quotes for {symbol}")
                half_spread[symbol] = sum(spreads) / len(spreads) / 100
                call_slope[symbol] = sum(calls) / len(calls)
                put_slope[symbol] = sum(puts) / len(puts)
                complete_symbols.add(symbol)
                loaded.append(symbol)
            if not loaded:
                raise ValueError(f"Snapshot file {path} has no usable measured symbols")
            sources.append({
                "path": str(path), "kind": "snapshot", "fetchedAt": payload.get("fetchedAt"),
                "source": payload.get("source"), "day": payload.get("day"),
                "symbols": sorted(loaded), "missingInFile": sorted(missing_in_file),
            })
        else:
            raise ValueError(f"Unrecognized chain file format: {path}")
    return {"sources": sources, "halfSpread": half_spread, "callSlope": call_slope, "putSlope": put_slope}


@contextlib.contextmanager
def applied_core7_model(measured: Mapping[str, Any] | None, cost_scale: float) -> Iterator[dict[str, Any] | None]:
    """Temporarily apply measured Core 7 half-spreads/wing slopes and `cost_scale` to options.py."""
    saved_spreads = dict(om.HALF_SPREAD_PCT)
    saved_skew = dict(om.SKEW)
    saved_min_spread = om.MIN_HALF_SPREAD
    core7_summary: dict[str, Any] | None = None
    try:
        if measured is not None:
            core7_syms = [symbol for symbol in qi.CORE7 if symbol in measured["halfSpread"]]
            for symbol in core7_syms:
                om.HALF_SPREAD_PCT[symbol] = measured["halfSpread"][symbol]
                base_skew = saved_skew[symbol]
                raw_put = measured["putSlope"][symbol]
                raw_call = measured["callSlope"][symbol]
                put_s = float(base_skew) if raw_put is None else raw_put
                call_s = float(getattr(base_skew, "call", base_skew)) if raw_call is None else raw_call
                om.SKEW[symbol] = om.WingSlope(put_s, call_s)
            if core7_syms:
                core7_set = set(core7_syms)
                core7_sources = [src for src in measured["sources"] if set(src.get("symbols", ())) & core7_set]
                last_src = core7_sources[-1] if core7_sources else {}
                core7_summary = {
                    "fetchedAt": last_src.get("fetchedAt") if len(core7_sources) == 1 else None,
                    "source": last_src.get("source") or last_src.get("kind") if len(core7_sources) == 1 else "multiple",
                    "sources": core7_sources,
                    "halfSpread": {symbol: measured["halfSpread"][symbol] for symbol in core7_syms},
                    "callSlope": {symbol: measured["callSlope"][symbol] for symbol in core7_syms},
                    "putSlope": {symbol: measured["putSlope"][symbol] for symbol in core7_syms},
                }
        if cost_scale != 1.0:
            scale_spread_costs(cost_scale)
        yield core7_summary
    finally:
        om.HALF_SPREAD_PCT.clear()
        om.HALF_SPREAD_PCT.update(saved_spreads)
        om.SKEW.clear()
        om.SKEW.update(saved_skew)
        om.MIN_HALF_SPREAD = saved_min_spread


def build_proxy_models(
    extra_symbols: Sequence[str],
    stocks: Mapping[str, Any],
    cost_scale: float,
    measured: Mapping[str, Any] | None = None,
) -> tuple[dict[str, fm.ProxyModel], list[str], list[str]]:
    """Build ProxyModel entries for non-Core-7 symbols, substituting measured quotes when present."""
    defaults = {**dict.fromkeys(stocks, fm.LIQUID_EQUITY), **fm.PROXY_MODELS}
    models: dict[str, fm.ProxyModel] = {}
    measured_syms: list[str] = []
    assumed_syms: list[str] = []
    measured_hs = measured["halfSpread"] if measured is not None else {}
    for symbol in extra_symbols:
        base_model = defaults[symbol]
        if symbol in measured_hs:
            raw_put = measured["putSlope"].get(symbol)
            raw_call = measured["callSlope"].get(symbol)
            default_call = base_model.call_skew if base_model.call_skew is not None else base_model.skew
            models[symbol] = fm.ProxyModel(
                measured_hs[symbol] * cost_scale,
                base_model.skew if raw_put is None else raw_put,
                call_skew=default_call if raw_call is None else raw_call,
            )
            measured_syms.append(symbol)
        else:
            models[symbol] = dataclasses.replace(base_model, half_spread_pct=base_model.half_spread_pct * cost_scale)
            assumed_syms.append(symbol)
    return models, sorted(measured_syms), sorted(assumed_syms)


def quote_source(symbols: Sequence[str], measured_symbols: set[str]) -> str:
    """Classify a form's quote provenance: `measured`, `mixed`, or `assumed`."""
    covered = sum(1 for symbol in symbols if symbol in measured_symbols)
    if covered == 0:
        return "assumed"
    return "measured" if covered == len(symbols) else "mixed"


def size_skips_by_symbol(priced: Sequence[Any], result: Any) -> dict[str, dict[str, int | float]]:
    """Per-symbol priced, booked and size-skipped counts and skip rate for one form run."""
    counts: dict[str, dict[str, int]] = {}
    for trade in priced:
        counts.setdefault(trade.symbol, {"priced": 0, "booked": 0, "skipped": 0})["priced"] += 1
    for trade in result.trades:
        counts.setdefault(trade["symbol"], {"priced": 0, "booked": 0, "skipped": 0})["booked"] += 1
    for skip in result.skipped:
        counts.setdefault(skip["symbol"], {"priced": 0, "booked": 0, "skipped": 0})["skipped"] += 1
    return {
        symbol: {
            **entry,
            "skipRate": entry["skipped"] / entry["priced"] if entry["priced"] else 0.0,
        }
        for symbol, entry in sorted(counts.items())
    }


def first_iv_day(market, blocks) -> str:
    """The first date the book can price `blocks` on (forms.first_priced: the IV index, and the IV term for a
    calendar), a date after every bar when there is none."""
    first = fm.first_priced(market, blocks)
    return market.dates[first] if first < len(market.dates) else "9999-12-31"


def lower_bar(stats: dict) -> bool:
    """The lower bar the owner picked on 2026-11-11 (funded_pie.LOWER_BAR); a run without a contract fails it."""
    return stats["sharpe"] is not None and funded_pie.lower_bar(stats)


def percent(value, digits=1) -> str:
    return "n/a" if value is None else f"{value * 100:+.{digits}f}%"


def signed(value) -> str:
    return "n/a" if value is None else f"{value:+.2f}"


def markdown(rows: list[dict]) -> str:
    lines = [("| Form | Universe | Quotes | Sharpe | Out-of-sample | Deflated Sharpe | MC P(profit) | Max drawdown | CAGR "
              "| Trades | Skip % | Baseline Sharpe | Gate checks failed | Lower bar |"),
             "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |"]

    def rank(row: dict) -> float:
        value = (row["stats"] or {}).get("sharpe")
        return -9.0 if value is None else value

    ordered = sorted(rows, key=rank, reverse=True)
    for row in ordered:
        stats = row["stats"]
        name = f"`{row['key']}`" + (f" (= `{row['duplicateOf']}`)" if row["duplicateOf"] else "")
        where = f"{len(row['symbols'])} symbols, {row['iv']} IV"
        quotes = row.get("quoteSource", "assumed")
        skip_pct = f"{row.get('sizeSkipRate', 0.0) * 100:.1f}%"
        if stats is None or stats["sharpe"] is None:
            lines.append(f"| {name} | {where} | {quotes} | no trade | | | | | | 0 | {skip_pct} | | | |")
            continue
        carlo = stats["monteCarlo"] or {}
        failed = sum(1 for check in row["checks"] if not check["pass"])
        baseline = "none" if row["baselineSharpe"] is None else signed(row["baselineSharpe"])
        lines.append(
            f"| {name} | {where} | {quotes} | {signed(stats['sharpe'])} | {signed(stats['oosSharpe'])} "
            f"| {signed(stats['deflatedSharpe']).lstrip('+')} "
            f"| {percent(carlo.get('probabilityOfProfit'), 0).lstrip('+')} | {percent(stats['maxDrawdown'])} "
            f"| {percent(stats['cagr'])} | {stats['trades']} | {skip_pct} | {baseline} | {failed} of {len(row['checks'])} "
            f"| {'pass' if row['passesLowerBar'] else 'fail'} |")
    skipped_forms = [row for row in ordered if row.get("sizeSkips", 0) > 0 and row.get("skipsBySymbol")]
    if skipped_forms:
        lines.append("")
        lines.append("## Size skips by symbol")
        for row in skipped_forms:
            lines.append("")
            lines.append(
                f"### `{row['key']}` ({row['sizeSkips']} of {row['pricedTrades']} priced skipped, "
                f"{row['sizeSkipRate'] * 100:.1f}%)"
            )
            lines.append("")
            lines.append("| Symbol | Priced | Booked | Skipped | Skip % |")
            lines.append("| --- | ---: | ---: | ---: | ---: |")
            by_sym = [
                (sym, info)
                for sym, info in row["skipsBySymbol"].items()
                if info["skipped"] > 0
            ]
            for sym, info in sorted(by_sym, key=lambda item: (-item[1]["skipRate"], -item[1]["skipped"], item[0])):
                lines.append(
                    f"| {sym} | {info['priced']} | {info['booked']} | {info['skipped']} | {info['skipRate'] * 100:.1f}% |"
                )
    return "\n".join(lines) + "\n"

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--capital", type=float, required=True, help="account value for sizing (rounded)")
    parser.add_argument("--library", type=Path, default=ROOT / "research/backtests/quantjourney/library.json")
    parser.add_argument("--cost-scale", type=float, default=1.0,
                        help="diagnostic: multiply every half spread (1 = the study model, 0 = commissions only)")
    parser.add_argument("--chain", type=Path, action="append", default=None,
                        help="measured option-chain calibration JSON (calibrate.py) or snapshot summary.json; "
                             "repeatable (later files override earlier ones), applied to Core 7 and proxy symbols")
    parser.add_argument("--require-measured", action="store_true",
                        help="fail before running if any traded symbol lacks measured quotes from --chain")
    parser.add_argument("--only", default=None, help="comma-separated form keys (a partial run; trial counts differ)")
    args = parser.parse_args()
    log = lambda text: print(text, file=sys.stderr, flush=True)  # noqa: E731
    _finite_number(args.cost_scale, "--cost-scale", non_negative=True)
    if args.require_measured and not args.chain:
        raise SystemExit("--require-measured needs at least one --chain file")
    measured = load_measured_quotes(args.chain) if args.chain else None
    data = study.load_study_data(args.data)
    dataset = data.dataset
    stocks = load_extra(args.data, universe.SP100, required=False, log=log)
    if not stocks:
        raise SystemExit(f"No stock file in {args.data}: run research/backtests/options-forms/fetch_data.py")
    forms = fl.study_forms(tuple(stocks))
    if args.only:
        wanted = set(args.only.split(","))
        unknown = sorted(wanted - {form.key for form in forms})
        if unknown:
            raise SystemExit(f"Unknown form keys: {unknown}")
        wanted |= {form.baseline for form in forms if form.key in wanted and form.baseline}
        forms = tuple(form for form in forms if form.key in wanted)
    # Baselines first: a form with the trades of its baseline is then marked as a copy of the baseline.
    forms = (*(form for form in forms if form.rule is fm.always_on), *(form for form in forms if form.rule is not fm.always_on))
    # The IV term indices the qc-ports data set does not hold (VIX6M) come from fetch_data.py of this study. Only a
    # run with a calendar form needs them; a run of verticals alone reads the directory as before.
    if any(block["structure"] in CALENDARS for form in forms for side in form.structures.values() for block in side):
        term_ids = sorted({index_id for term in IV_TERM.values() for index_id in term} - set(dataset.series))
        missing = [index_id for index_id in term_ids if not (args.data / f"{index_id}.csv").is_file()]
        if missing:
            raise SystemExit(f"No {', '.join(missing)} in {args.data}: "
                             "run research/backtests/options-forms/fetch_data.py")
        dataset = dataclasses.replace(dataset, series={**dataset.series, **{
            index_id: load_series(index_id, args.data) for index_id in term_ids}})
    traded = {symbol for form in forms for symbol in form.symbols}
    loaded = {**load_extra(args.data, sorted(traded - set(qi.CORE7) - set(stocks)), required=True, log=log),
              **{symbol: bars for symbol, bars in stocks.items() if symbol in traded}}
    # The Core 7 stay on split-adjusted closes, as in the qc study; every other underlying is priced at raw prices.
    extra, factors, events = {}, {}, {}
    for symbol, bars in loaded.items():
        extra[symbol], factors[symbol], events[symbol] = fm.raw_priced(bars, load_splits(args.data, symbol))
    models, measured_extra, assumed_extra = build_proxy_models(
        tuple(extra), stocks, args.cost_scale, measured=measured,
    )
    measured_traded = sorted(symbol for symbol in traded if measured is not None and symbol in measured["halfSpread"])
    assumed_traded = sorted(symbol for symbol in traded if symbol not in set(measured_traded))
    if args.require_measured:
        # prior_trials() prices the Core 7 allocation-study trials too, so Core 7 must be measured as well.
        missing_measured = sorted(
            symbol for symbol in (traded | set(qi.CORE7))
            if measured is None or symbol not in measured["halfSpread"]
        )
        if missing_measured:
            raise SystemExit(
                f"Missing measured quotes for {len(missing_measured)} symbol(s): {', '.join(missing_measured)}"
            )
    yields = {symbol: fm.dividend_yield(bars) for symbol, bars in extra.items()}
    reference = dataset.bars[pf.CALENDAR_SYMBOL]
    done: dict[str, dict] = {}
    trial_returns: dict[str, dict[str, float]] = {}
    with applied_core7_model(measured, args.cost_scale) as measured_core7:
        try:
            trials = prior_trials(data, args.capital, args.library, log, return_maps=trial_returns)
        except TypeError:
            trials = prior_trials(data, args.capital, args.library, log)
        with fm.proxy_symbols(models, yields):
            markets = {symbol: pf.market_of(dataset, symbol) for symbol in qi.CORE7}
            for symbol, bars in extra.items():
                index = fm.proxy_iv_index(bars, reference, dataset.series["VIX"])
                markets[symbol] = fm.proxy_market(bars, index, dataset.series["IRX"])
            bars_of = {**{symbol: dataset.bars[symbol] for symbol in qi.CORE7}, **extra}
            for form in forms:
                inputs = fm.Inputs({symbol: bars_of[symbol] for symbol in form.symbols},
                                   {symbol: markets[symbol].iv_index for symbol in form.symbols})
                book = fm.form_book(form, inputs, markets, start=START, factors=factors)
                blocks = [block for side in form.structures.values() for block in side]
                first = min(first_iv_day(markets[symbol], blocks) for symbol in form.symbols)
                dates = [day for day in dataset.calendar if day >= max(first, START)]
                run = {"priced": book.trades, "refused": book.refused, "result": None, "gap": None, "dates": dates,
                       "alwaysOn": fm.is_always_on(fm.stance_of(form, inputs), form.symbols), "phases": None}
                done[form.key] = run
                if not book.trades:
                    log(f"form {form.key}: no trade")
                    continue
                run["result"], run["gap"], run["engine"] = base.nautilus_run(book.trades, args.capital, dates)
                trials[f"form:{form.key}"] = study.daily_sharpe(run["result"])
                trial_returns[f"form:{form.key}"] = base.returns_by_day(run["result"])
                if form.rule is fm.always_on:
                    # The same basket started later: the baseline Sharpe of check G7 is the mean over the phases.
                    run["phases"] = [al.sharpe(al.daily_returns(run["result"].equity))]
                    for delay in BASELINE_DELAYS[1:]:
                        later = fm.form_trades(dataclasses.replace(form, rule=fm.always_on_after(delay)), inputs, markets,
                                               start=START, factors=factors)
                        shifted = run_ledger(later, args.capital, dates=dates)
                        run["phases"].append(al.sharpe(al.daily_returns(shifted.equity)))
                log(f"form {form.key} trades {len(run['result'].trades)} skips {len(run['result'].skipped)} gap {run['gap']:.2g}")

    traded_runs = [run for run in done.values() if run["result"] is not None]
    if not traded_runs:
        raise SystemExit("No form traded")
    n_trials = len(trials)
    trial_variance = variance(trials.values())
    neff_estimate = (
        compute_effective_trials([trial_returns[key] for key in sorted(trial_returns)], total_trials=n_trials)
        if len(trial_returns) >= 2
        else None
    )
    n_eff = neff_estimate.effective_trials if neff_estimate is not None else None
    baseline_sharpe = {key: mean(run["phases"]) for key, run in done.items() if run["phases"]}
    measured_set = set(measured_traded)
    rows, seen = [], {}
    for form in forms:
        run = done[form.key]
        proxies = sorted(symbol for symbol in form.symbols if symbol in extra)
        form_measured = sorted(symbol for symbol in form.symbols if symbol in measured_set)
        form_assumed = sorted(symbol for symbol in form.symbols if symbol not in measured_set)
        priced_count = len(run["priced"])
        row = {"key": form.key, "slug": form.slug, "name": form.name, "sleeve": form.sleeve, "symbols": list(form.symbols),
               "keeps": form.keeps, "baselineKey": form.baseline, "proxySymbols": proxies,
               "iv": "index" if not proxies else ("proxy" if len(proxies) == len(form.symbols) else "index and proxy"),
               "quoteSource": quote_source(form.symbols, measured_set),
               "measuredSymbols": form_measured, "assumedSymbols": form_assumed,
               "pricedTrades": priced_count, "sizeSkips": 0, "sizeSkipRate": 0.0, "skipsBySymbol": {},
               "start": run["dates"][0] if run["dates"] else None, "nautilusGap": run["gap"], "stats": None, "checks": [],
               "baselineSharpe": None, "baselinePhaseSharpes": run["phases"], "passesGate": False, "passesLowerBar": False,
               "duplicateOf": None, "refusedBars": run["refused"]}
        if run["result"] is not None:
            stats = base.run_stats(run["result"], run["priced"], args.capital, n_trials, trial_variance,
                                   effective_trials=n_eff)
            if form.baseline and form.baseline not in baseline_sharpe:
                raise SystemExit(f"{form.key}: its baseline {form.baseline} did not trade")
            baseline = baseline_sharpe[form.baseline] if form.baseline else None
            checks = al.gate_checks(stats, baseline)
            mark = (run["dates"][0], tuple(run["result"].equity))
            copy_of = seen.get(mark) or (form.baseline if run["alwaysOn"] and form.baseline else None)
            skip_count = len(run["result"].skipped)
            row.update(
                stats=stats, checks=checks, baselineSharpe=baseline, duplicateOf=copy_of,
                passesGate=all(check["pass"] for check in checks), passesLowerBar=lower_bar(stats),
                sizeSkips=skip_count,
                sizeSkipRate=skip_count / priced_count if priced_count else 0.0,
                skipsBySymbol=size_skips_by_symbol(run["priced"], run["result"]),
            )
            seen.setdefault(mark, form.key)
        rows.append(row)

    strategies = [row for row in rows if not row["key"].startswith("base/")]
    sums = args.data / FORMS_SUMS
    measured_extra_set = set(measured_extra)
    measured_quotes_doc = (
        None
        if measured is None
        else {
            "sources": measured["sources"],
            "requireMeasured": bool(args.require_measured),
            "measuredSymbols": measured_traded,
            "partialSlopeSymbols": sorted(
                symbol for symbol in measured_traded
                if measured["callSlope"].get(symbol) is None or measured["putSlope"].get(symbol) is None
            ),
            "assumedSymbols": assumed_traded,
            "halfSpread": {symbol: measured["halfSpread"][symbol] for symbol in measured_traded},
            "callSlope": {symbol: measured["callSlope"][symbol] for symbol in measured_traded},
            "putSlope": {symbol: measured["putSlope"][symbol] for symbol in measured_traded},
        }
    )
    document = {
        "generatedFor": dataset.calendar[-1], "engine": traded_runs[0]["engine"],
        "nautilusTrader": study.provenance("", data, True, "")["engine"], "dataSha256": data.manifest,
        "formsDataSha256": hashlib.sha256(sums.read_bytes()).hexdigest() if sums.exists() else None,
        "gate": al.GATE, "lowerBar": funded_pie.LOWER_BAR, "start": START, "costScale": args.cost_scale,
        "measuredCore7": measured_core7,
        "measuredQuotes": measured_quotes_doc,
        "baselineDelays": list(BASELINE_DELAYS),
        # `only`: the forms of an --only run (null: the whole study). run_intraday.py takes no such run as --prior.
        "only": sorted(args.only.split(",")) if args.only else None,
        # `dailySharpes`: the trial set by key, so a later study (run_intraday.py) can add its runs to it.
        "trials": {"count": n_trials,
                   "effectiveTrials": n_eff,
                   "averageCorrelation": None if neff_estimate is None else neff_estimate.average_correlation,
                   "averagePositiveCorrelation": None if neff_estimate is None else neff_estimate.average_positive_correlation,
                   "prior": sum(1 for key in trials if not key.startswith("form:")),
                   "forms": sum(1 for key in trials if key.startswith("form:")), "dailySharpeVariance": trial_variance,
                   "dailySharpes": dict(sorted(trials.items()))},
        "proxy": {"window": fm.RV_WINDOW, "premium": fm.RV_PREMIUM, "ratioRange": fm.RATIO_RANGE,
                  "atmFactor": fm.PROXY_ATM_FACTOR, "check": proxy_check(dataset),
                  "measuredSymbols": measured_extra, "assumedSymbols": assumed_extra,
                  "models": {symbol: {"halfSpreadPct": model.half_spread_pct, "skew": model.skew,
                                      "callSkew": model.call_skew, "measured": symbol in measured_extra_set,
                                      "dividendYield": yields[symbol]} for symbol, model in sorted(models.items())}},
        "splitSymbols": sorted(symbol for symbol, values in factors.items() if values and values[0] != 1.0),
        "distributions": {symbol: found for symbol, found in sorted(events.items()) if found},
        "leaders": sorted(stocks), "leadersMissing": sorted(set(universe.SP100) - set(stocks)),
        "forms": strategies, "baselines": [row for row in rows if row["key"].startswith("base/")],
        "notRun": [{"slug": item.slug, "reason": item.reason} for item in fl.NOT_RUN],
        "intradayStudy": [item.form.slug for item in fl.INTRADAY_FORMS],
        "passGate": [row["key"] for row in strategies if row["passesGate"] and not row["duplicateOf"]],
        "passLowerBar": [row["key"] for row in strategies if row["passesLowerBar"] and not row["duplicateOf"]],
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(document, indent=1))
    args.out.with_suffix(".md").write_text(markdown(rows))
    if trial_returns:
        sidecar = returns_sidecar_path(args.out)
        with gzip.open(sidecar, "wt", encoding="utf-8") as handle:
            json.dump(dict(sorted(trial_returns.items())), handle)
    log(f"wrote {args.out}: {len(document['passGate'])} pass the gate, {len(document['passLowerBar'])} pass the "
        f"lower bar, {n_trials} trials" + (f" (N_eff={n_eff:.2f})" if n_eff is not None else ""))


if __name__ == "__main__":
    main()
