"""End-to-end study runner for the bearish/downtrend defined-risk options sleeve (research only).

Orchestrates the K = 7 primary SPY/QQQ bearish candidates (2007-01-03 .. 2026-12-14),
the isolated 3-ETF +GLD defensive comparison arm (2009-06-02 .. 2026-12-14), four exact
always-on baselines, 2x cost stress, vol-scaled crisis spread sensitivity, 16.7% thin-ETF
counterfactual, and NautilusTrader 1.227.0 parity verification.
"""
from __future__ import annotations

import os
from collections.abc import Mapping, Sequence
from pathlib import Path

from indicators import core as ind
from strategies.qc_ports import allocation as al
from strategies.qc_ports import data as qd
from strategies.qc_ports import ledger as lg
from strategies.qc_ports import options as om
from strategies.qc_ports.calendar import TradingCalendar

from . import pricing as pr
from . import signals as sig
from . import validation as val

__all__ = [
    "BASELINE_IDS",
    "CANDIDATE_IDS",
    "DEFAULT_CAPITAL",
    "DEFAULT_DATA_DIR",
    "ISOLATED_3ETF_ID",
    "PRIMARY_START",
    "THREE_ETF_START",
    "run_study",
]

DEFAULT_DATA_DIR = Path.home() / ".local" / "share" / "vertex" / "golive-data"
DEFAULT_CAPITAL = 100_000.0
PRIMARY_START = "2007-01-03"
THREE_ETF_START = "2009-06-02"  # 252nd NYSE trading day of GVZ (full causal 252d IVR warmup)

CANDIDATE_IDS: tuple[str, ...] = (
    "RB-PUT-HOLD",
    "RB-PUT-TP65",
    "RB-PUT-TP50",
    "RB-BCALL-HOLD",
    "RB-BCALL-TP50",
    "M6-VOL-PUT-HOLD",
    "M6-VOL-PUT-TP50",
)
ISOLATED_3ETF_ID = "FUNNEL-M6-3ETF-GLD"
BASELINE_IDS: tuple[str, ...] = (
    "BASE-PUT-45",
    "BASE-BCALL-45",
    "BASE-PUT-60",
    "BASE-3ETF-60",
)

BASELINE_FOR_CANDIDATE: dict[str, str] = {
    "RB-PUT-HOLD": "BASE-PUT-45",
    "RB-PUT-TP65": "BASE-PUT-45",
    "RB-PUT-TP50": "BASE-PUT-45",
    "RB-BCALL-HOLD": "BASE-BCALL-45",
    "RB-BCALL-TP50": "BASE-BCALL-45",
    "M6-VOL-PUT-HOLD": "BASE-PUT-60",
    "M6-VOL-PUT-TP50": "BASE-PUT-60",
    "FUNNEL-M6-3ETF-GLD": "BASE-3ETF-60",
}

# Pre-registered vertical specs
_RB_PUT_HOLD = pr.VerticalSpec(
    structure="putDebitVertical", dte_target=45, dte_min=30, dte_max=60,
    long_delta=0.50, short_delta=0.25, max_loss_pct=2.0, max_debit_pct_width=0.55,
)
_RB_PUT_TP65 = pr.VerticalSpec(
    structure="putDebitVertical", dte_target=45, dte_min=30, dte_max=60,
    long_delta=0.50, short_delta=0.25, max_loss_pct=2.0, max_debit_pct_width=0.55,
    profit_take_max_gain_pct=0.65,
)
_RB_PUT_TP50 = pr.VerticalSpec(
    structure="putDebitVertical", dte_target=45, dte_min=30, dte_max=60,
    long_delta=0.50, short_delta=0.25, max_loss_pct=2.0, max_debit_pct_width=0.55,
    profit_take_max_gain_pct=0.50,
)
_RB_BCALL_HOLD = pr.VerticalSpec(
    structure="callCreditVertical", dte_target=45, dte_min=30, dte_max=60,
    long_delta=0.15, short_delta=0.30, max_loss_pct=2.0, min_credit_pct_width=0.15,
    require_net_positive_credit=True,
)
_RB_BCALL_TP50 = pr.VerticalSpec(
    structure="callCreditVertical", dte_target=45, dte_min=30, dte_max=60,
    long_delta=0.15, short_delta=0.30, max_loss_pct=2.0, min_credit_pct_width=0.15,
    profit_take_max_gain_pct=0.50, require_net_positive_credit=True,
)
_FUNNEL_PUT_STD = pr.VerticalSpec(
    structure="putDebitVertical", dte_target=60, dte_min=45, dte_max=90,
    long_delta=0.55, short_delta=0.30, max_loss_pct=2.0, max_debit_pct_width=0.55,
    long_delta_window=(0.50, 0.65), short_delta_window=(0.25, 0.35),
)
_FUNNEL_PUT_TIGHT = pr.VerticalSpec(
    structure="putDebitVertical", dte_target=60, dte_min=45, dte_max=90,
    long_delta=0.55, short_delta=0.35, max_loss_pct=2.0, max_debit_pct_width=0.50,
    long_delta_window=(0.50, 0.65), short_delta_window=(0.30, 0.40),
)
_FUNNEL_PUT_STD_TP50 = pr.VerticalSpec(
    structure="putDebitVertical", dte_target=60, dte_min=45, dte_max=90,
    long_delta=0.55, short_delta=0.30, max_loss_pct=2.0, max_debit_pct_width=0.55,
    long_delta_window=(0.50, 0.65), short_delta_window=(0.25, 0.35),
    profit_take_max_gain_pct=0.50,
)
_FUNNEL_PUT_TIGHT_TP50 = pr.VerticalSpec(
    structure="putDebitVertical", dte_target=60, dte_min=45, dte_max=90,
    long_delta=0.55, short_delta=0.35, max_loss_pct=2.0, max_debit_pct_width=0.50,
    long_delta_window=(0.50, 0.65), short_delta_window=(0.30, 0.40),
    profit_take_max_gain_pct=0.50,
)
_FUNNEL_CALL_STD = pr.VerticalSpec(
    structure="callDebitVertical", dte_target=60, dte_min=45, dte_max=90,
    long_delta=0.55, short_delta=0.30, max_loss_pct=2.0, max_debit_pct_width=0.55,
    long_delta_window=(0.50, 0.65), short_delta_window=(0.25, 0.35),
)
_FUNNEL_CALL_TIGHT = pr.VerticalSpec(
    structure="callDebitVertical", dte_target=60, dte_min=45, dte_max=90,
    long_delta=0.55, short_delta=0.35, max_loss_pct=2.0, max_debit_pct_width=0.50,
    long_delta_window=(0.50, 0.65), short_delta_window=(0.30, 0.40),
)


def _load_bundle(data_dir: str | os.PathLike) -> dict:
    root = Path(data_dir)
    bars = {sym: qd.load_bars(sym, root) for sym in ("SPY", "QQQ", "GLD")}
    series = {sid: qd.load_series(sid, root) for sid in ("VIX", "VIX3M", "VXN", "GVZ", "IRX")}
    markets: dict[str, qd.Market] = {}
    aligned_vix: dict[str, list[float | None]] = {}
    aligned_vix3m: dict[str, list[float | None]] = {}
    for sym in ("SPY", "QQQ", "GLD"):
        b = bars[sym]
        iv_id = qd.IV_INDEX[sym]
        iv_aligned = qd.align(series[iv_id], b.dates)
        irx_aligned = [None if v is None else max(0.0, v / 100.0) for v in qd.align(series["IRX"], b.dates)]
        markets[sym] = qd.Market(symbol=sym, dates=b.dates, close=b.close, iv_index=tuple(iv_aligned), rate=tuple(irx_aligned))
        aligned_vix[sym] = qd.align(series["VIX"], b.dates)
        aligned_vix3m[sym] = qd.align(series["VIX3M"], b.dates)

    # SPY < SMA200 map for GLD defensive gating
    spy_bars = bars["SPY"]
    spy_sma200 = ind.sma(list(spy_bars.adj_close), 200)
    spy_bear_map = {
        d: (s200 is not None and c < s200)
        for d, c, s200 in zip(spy_bars.dates, spy_bars.adj_close, spy_sma200)
    }
    gld_spy_bear = [spy_bear_map.get(d, False) for d in bars["GLD"].dates]

    # VIX/VIX3M ratio map keyed by SPY calendar dates
    vix_ratio_by_date: dict[str, float | None] = {}
    for d, v, v3 in zip(spy_bars.dates, aligned_vix["SPY"], aligned_vix3m["SPY"]):
        vix_ratio_by_date[d] = (v / v3) if (v is not None and v3 is not None and v3 > 0) else None

    return {
        "bars": bars,
        "series": series,
        "markets": markets,
        "aligned_vix": aligned_vix,
        "aligned_vix3m": aligned_vix3m,
        "gld_spy_bear": gld_spy_bear,
        "vix_ratio_by_date": vix_ratio_by_date,
        "calendars": {sym: TradingCalendar(bars[sym].dates) for sym in ("SPY", "QQQ", "GLD")},
    }


def _build_candidate_trades(
    candidate_id: str,
    bundle: Mapping,
    *,
    cost_model: pr.CostModel,
) -> tuple[tuple[pr.PricedTrade, ...], dict, list[str], str]:
    bars = bundle["bars"]
    markets = bundle["markets"]
    vix = bundle["aligned_vix"]
    vix3m = bundle["aligned_vix3m"]
    cals = bundle["calendars"]
    vix_ratio = bundle["vix_ratio_by_date"]

    is_3etf = candidate_id in (ISOLATED_3ETF_ID, "BASE-3ETF-60")
    symbols = ("SPY", "QQQ", "GLD") if is_3etf else ("SPY", "QQQ")
    start_date = THREE_ETF_START if is_3etf else PRIMARY_START
    run_dates = [d for d in bars["SPY"].dates if d >= start_date]

    trades_by_sym: dict[str, list[pr.PricedTrade]] = {}
    skips_by_sym: dict[str, int] = {}

    for sym in symbols:
        b = bars[sym]
        m = markets[sym]
        specs: list[pr.VerticalSpec | None]

        if candidate_id in ("RB-PUT-HOLD", "RB-PUT-TP65", "RB-PUT-TP50"):
            flags = sig.relief_bounce_signals(b, vix[sym], vix3m[sym], max_vix_ratio=1.15)
            chosen = {"RB-PUT-HOLD": _RB_PUT_HOLD, "RB-PUT-TP65": _RB_PUT_TP65, "RB-PUT-TP50": _RB_PUT_TP50}[candidate_id]
            specs = [chosen if f else None for f in flags]
        elif candidate_id in ("RB-BCALL-HOLD", "RB-BCALL-TP50"):
            flags = sig.relief_bounce_signals(b, vix[sym], vix3m[sym], max_vix_ratio=None)
            chosen = _RB_BCALL_HOLD if candidate_id == "RB-BCALL-HOLD" else _RB_BCALL_TP50
            specs = [chosen if f else None for f in flags]
        elif candidate_id in ("M6-VOL-PUT-HOLD", "M6-VOL-PUT-TP50"):
            routed = sig.funnel_m6_vol_signals(b, vix[sym], vix3m[sym], m.iv_index, direction="bearish")
            std_spec = _FUNNEL_PUT_STD if candidate_id == "M6-VOL-PUT-HOLD" else _FUNNEL_PUT_STD_TP50
            tight_spec = _FUNNEL_PUT_TIGHT if candidate_id == "M6-VOL-PUT-HOLD" else _FUNNEL_PUT_TIGHT_TP50
            specs = [(std_spec if mode == "standard" else tight_spec) if ok else None for ok, mode in routed]
        elif candidate_id == ISOLATED_3ETF_ID:
            if sym == "GLD":
                routed = sig.funnel_m6_vol_signals(
                    b, vix[sym], vix3m[sym], m.iv_index, direction="bullish", spy_below_sma200=bundle["gld_spy_bear"]
                )
                specs = [(_FUNNEL_CALL_STD if mode == "standard" else _FUNNEL_CALL_TIGHT) if ok else None for ok, mode in routed]
            else:
                routed = sig.funnel_m6_vol_signals(b, vix[sym], vix3m[sym], m.iv_index, direction="bearish")
                specs = [(_FUNNEL_PUT_STD if mode == "standard" else _FUNNEL_PUT_TIGHT) if ok else None for ok, mode in routed]
        elif candidate_id == "BASE-PUT-45":
            specs = [_RB_PUT_HOLD if f else None for f in sig.always_on_signals(b)]
        elif candidate_id == "BASE-BCALL-45":
            specs = [_RB_BCALL_HOLD if f else None for f in sig.always_on_signals(b)]
        elif candidate_id == "BASE-PUT-60":
            specs = [_FUNNEL_PUT_STD if f else None for f in sig.always_on_signals(b)]
        elif candidate_id == "BASE-3ETF-60":
            base_spec = _FUNNEL_CALL_STD if sym == "GLD" else _FUNNEL_PUT_STD
            specs = [base_spec if f else None for f in sig.always_on_signals(b)]
        else:
            raise ValueError(f"Unknown candidate id: {candidate_id}")

        sym_trades, sym_skips = pr.price_vertical_series(
            m,
            specs,
            start_date=start_date,
            cost_model=cost_model,
            vix3m_aligned=vix3m[sym],
            vix_aligned=vix[sym],
            calendar=cals[sym],
        )
        trades_by_sym[sym] = sym_trades
        skips_by_sym[sym] = len(sym_skips)

    normal_cap = 6.0 if is_3etf else 4.0
    combined, refused = pr.apply_portfolio_heat_cap(
        trades_by_sym,
        symbol_priority=symbols,
        vix_ratio_by_date=vix_ratio,
        normal_heat_cap_pct=normal_cap,
        stressed_heat_cap_pct=4.0,
        equity_cluster_cap_pct=4.0,
    )
    return combined, {"skipsBySymbol": skips_by_sym, "heatRefused": refused}, run_dates, start_date


def _run_ledger_bundle(
    candidate_id: str,
    bundle: Mapping,
    capital: float,
    cost_model: pr.CostModel,
) -> tuple[lg.LedgerResult, tuple[pr.PricedTrade, ...], dict, list[str]]:
    trades, diag, run_dates, _start = _build_candidate_trades(candidate_id, bundle, cost_model=cost_model)
    result = lg.run_ledger(trades, capital=capital, dates=run_dates)
    return result, trades, diag, run_dates


def _compact_equity_curve(result: lg.LedgerResult, step: int = 5) -> list[dict]:
    """Subsampled equity points (always includes first and last bar) for lightweight charting."""
    n = len(result.dates)
    if n == 0:
        return []
    indices = sorted(set(range(0, n, step)) | {0, n - 1})
    return [{"date": result.dates[i], "equity": round(result.equity[i], 2)} for i in indices]


def run_study(
    data_dir: str | os.PathLike = DEFAULT_DATA_DIR,
    *,
    capital: float = DEFAULT_CAPITAL,
    check_nautilus: bool = True,
) -> dict:
    """Execute the full pre-registered bearish options sleeve study."""
    bundle = _load_bundle(data_dir)
    cost_1x = pr.CostModel(cost_scale=1.0)
    cost_2x = pr.CostModel(cost_scale=2.0)
    cost_vol = pr.CostModel(cost_scale=1.0, vol_scale_floor=20.0)
    cost_thin = pr.CostModel(override_half_spread=0.167)

    # 1. Baselines
    baseline_results: dict[str, lg.LedgerResult] = {}
    baselines_out: dict[str, dict] = {}
    for bid in BASELINE_IDS:
        res, _trades, diag, _dates = _run_ledger_bundle(bid, bundle, capital, cost_1x)
        baseline_results[bid] = res
        summ = val.summarize_ledger(res, n_trials=1)
        baselines_out[bid] = {
            "summary": summ,
            "holdouts": val.holdout_breakdown(res),
            "regimes": val.regime_breakdown(res),
            "diagnostics": diag,
            "equityCurve": _compact_equity_curve(res),
        }

    # 2. Primary K = 7 SPY/QQQ candidates + isolated 3-ETF +GLD arm at 1x, 2x, vol-scaled
    all_ids = (*CANDIDATE_IDS, ISOLATED_3ETF_ID)
    res_1x: dict[str, lg.LedgerResult] = {}
    trades_1x: dict[str, tuple[pr.PricedTrade, ...]] = {}
    dates_1x: dict[str, list[str]] = {}
    diag_1x: dict[str, dict] = {}
    res_2x: dict[str, lg.LedgerResult] = {}
    res_vol: dict[str, lg.LedgerResult] = {}

    for cid in all_ids:
        r1, t1, d1, dt1 = _run_ledger_bundle(cid, bundle, capital, cost_1x)
        res_1x[cid], trades_1x[cid], diag_1x[cid], dates_1x[cid] = r1, t1, d1, dt1
        r2, _t2, _d2, _dt2 = _run_ledger_bundle(cid, bundle, capital, cost_2x)
        res_2x[cid] = r2
        rv, _tv, _dv, _dtv = _run_ledger_bundle(cid, bundle, capital, cost_vol)
        res_vol[cid] = rv

    # 3. N_eff matrices: primary K = 7 (2007-2026) and aligned K = 8 (2009-06-02..2026)
    ret_maps_primary = {cid: val.daily_return_map(res_1x[cid]) for cid in CANDIDATE_IDS}
    neff_primary = val.effective_trial_count(ret_maps_primary)

    ret_maps_aligned8 = {cid: val.daily_return_map(res_1x[cid]) for cid in all_ids}
    neff_aligned8 = val.effective_trial_count(ret_maps_aligned8)

    # 4. Assemble candidate evaluations & gates
    candidates_out: dict[str, dict] = {}
    stress_2x_out: dict[str, dict] = {}
    vol_stress_out: dict[str, dict] = {}
    parity_out: dict[str, dict] = {}

    for cid in all_ids:
        r1 = res_1x[cid]
        r2 = res_2x[cid]
        rv = res_vol[cid]
        is_isolated = cid == ISOLATED_3ETF_ID
        neff_ctx = neff_aligned8 if is_isolated else neff_primary
        n_raw_ctx = neff_ctx["nRaw"]
        n_eff_ctx = neff_ctx["nEff"]
        sr_var_ctx = neff_ctx["dailySharpeVariance"]

        summ_1x = val.summarize_ledger(r1, n_trials=n_raw_ctx, sharpe_variance=sr_var_ctx)
        summ_2x = val.summarize_ledger(r2, n_trials=n_raw_ctx)
        summ_vol = val.summarize_ledger(rv, n_trials=n_raw_ctx)
        holdouts = val.holdout_breakdown(r1)
        regimes = val.regime_breakdown(r1)
        daily_rets = al.daily_returns(r1.equity)
        dsr_info = val.neff_deflated_sharpe(
            daily_rets,
            n_raw=n_raw_ctx,
            n_eff=n_eff_ctx,
            sharpe_variance=sr_var_ctx,
        )
        mc = al.monte_carlo([t["pnl"] for t in r1.trades], capital=capital, paths=1000, seed=20261215)
        mc_ror = val.date_clustered_ror_monte_carlo(r1.trades, risk_per_trade=0.02, paths=1000, seed=20261215)
        base_id = BASELINE_FOR_CANDIDATE[cid]
        base_sharpe = baselines_out[base_id]["summary"]["sharpe"]
        bear_keys = val.THREE_ETF_BEAR_REGIMES if is_isolated else val.PRIMARY_BEAR_REGIMES
        gates = val.evaluate_gates(
            summ_1x,
            holdouts,
            regimes,
            dsr_info,
            mc,
            base_sharpe,
            summ_2x["sharpe"],
            bear_regime_keys=bear_keys,
        )

        extra_diag: dict = {
            **diag_1x[cid],
            "activeRegimeSharpe": val.active_regime_sharpe(r1),
            "dateClusteredRorMc": mc_ror,
        }
        if cid.startswith("RB-BCALL"):
            extra_diag["inversionAttribution"] = val.bear_call_inversion_attribution(
                r1.trades, bundle["vix_ratio_by_date"], threshold=1.15
            )

        record = {
            "id": cid,
            "baselineId": base_id,
            "summary": summ_1x,
            "holdouts": holdouts,
            "regimes": regimes,
            "dsr": dsr_info,
            "monteCarlo": mc,
            "gates": gates,
            "diagnostics": extra_diag,
            "equityCurve": _compact_equity_curve(r1),
        }
        if is_isolated:
            isolated_record = record
        else:
            candidates_out[cid] = record

        stress_2x_out[cid] = {
            "sharpe": summ_2x["sharpe"],
            "cagr": summ_2x["cagr"],
            "totalReturn": summ_2x["totalReturn"],
            "maxDrawdown": summ_2x["maxDrawdown"],
            "trades": summ_2x["trades"],
            "winRate": summ_2x["winRate"],
        }
        vol_stress_out[cid] = {
            "sharpe": summ_vol["sharpe"],
            "cagr": summ_vol["cagr"],
            "totalReturn": summ_vol["totalReturn"],
            "maxDrawdown": summ_vol["maxDrawdown"],
            "trades": summ_vol["trades"],
            "winRate": summ_vol["winRate"],
        }

        if check_nautilus:
            parity_out[cid] = val.verify_nautilus_parity(trades_1x[cid], capital, dates_1x[cid])
        else:
            parity_out[cid] = {"checked": False, "pass": None}

    # 5. Select top G3-eligible primary candidate for 16.7% thin-ETF spread counterfactual
    eligible = [
        cid
        for cid in CANDIDATE_IDS
        if candidates_out[cid]["summary"]["trades"] >= 30 and candidates_out[cid]["summary"]["sharpe"] is not None
    ]
    rank_pool = eligible if eligible else list(CANDIDATE_IDS)
    top_id = max(
        rank_pool,
        key=lambda cid: (
            candidates_out[cid]["summary"]["sharpe"] if candidates_out[cid]["summary"]["sharpe"] is not None else -1e9,
            candidates_out[cid]["holdouts"]["autopilotOosSharpe"]
            if candidates_out[cid]["holdouts"]["autopilotOosSharpe"] is not None
            else -1e9,
        ),
    )
    r_thin, _t_thin, _d_thin, _dt_thin = _run_ledger_bundle(top_id, bundle, capital, cost_thin)
    summ_thin = val.summarize_ledger(r_thin, n_trials=neff_primary["nRaw"])

    data_coverage = {
        sym: {
            "first": bundle["bars"][sym].dates[0],
            "last": bundle["bars"][sym].dates[-1],
            "rows": len(bundle["bars"][sym]),
            "halfSpreadPct": om.HALF_SPREAD_PCT[sym],
            "putSlope": float(om.SKEW[sym]),
            "callSlope": getattr(om.SKEW[sym], "call", float(om.SKEW[sym])),
        }
        for sym in ("SPY", "QQQ", "GLD")
    }
    data_coverage["TLT"] = {
        "inGoliveData": False, "halfSpreadPct": 0.0248, "snapshotDays": 3,
        "status": "excluded: no VXTLT and bars end 2026-11-24",
    }
    data_coverage["SMH"] = {
        "inGoliveData": False, "halfSpreadPct": None, "snapshotDays": 0,
        "status": "excluded: 0 option-chain snapshots and only 374 bars (2025-06-02..2026-11-24)",
    }

    return {
        "meta": {
            "card": "vertex-bearish-options-sleeve-backtest",
            "capital": capital,
            "primaryStart": PRIMARY_START,
            "threeEtfStart": THREE_ETF_START,
            "endDate": bundle["bars"]["SPY"].dates[-1],
            "primaryCount": len(CANDIDATE_IDS),
            "priorBearishTrials": val.PRIOR_BEARISH_TRIALS,
            "noSharesEnforced": True,
            "maxLossPctCap": 2.0,
            "calibrationWindow": "2026-11-11..2026-12-09 (overlaps Holdout Window 3)",
        },
        "dataCoverage": data_coverage,
        "neffPrimary": neff_primary,
        "neffAligned8": neff_aligned8,
        "baselines": baselines_out,
        "candidates": candidates_out,
        "isolated3Etf": isolated_record,
        "costStress2x": stress_2x_out,
        "volScaledStress": vol_stress_out,
        "thinSpread167": {
            "candidateId": top_id,
            "halfSpreadPct": 0.167,
            "baseline1xSharpe": candidates_out[top_id]["summary"]["sharpe"],
            "baseline1xTotalReturn": candidates_out[top_id]["summary"]["totalReturn"],
            "thin167Sharpe": summ_thin["sharpe"],
            "thin167Cagr": summ_thin["cagr"],
            "thin167TotalReturn": summ_thin["totalReturn"],
            "thin167MaxDrawdown": summ_thin["maxDrawdown"],
            "thin167Trades": summ_thin["trades"],
        },
        "nautilusParity": parity_out,
    }
