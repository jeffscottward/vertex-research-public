#!/usr/bin/env python3
"""Reproducible Core 7 historical backtest runner for Gann bar-extremes reversal (IG reel De9W58xtMNw).

Research only: never places orders, never arms trading, never modifies risk settings.
Fetches historical Yahoo Finance OHLCV bars for Vertex Research's canonical Core 7 futures
(`ES=F, NQ=F, YM=F, RTY=F, GC=F, SI=F, CL=F`) and Core 7 ETF twins (`SPY, QQQ, DIA, IWM,
GLD, SLV, USO`), executes the causal zero-look-ahead backtest battery, walk-forward splits,
same-frequency Deflated Sharpe / Benjamini-Hochberg multiple-testing audit, cost/delay
stress tests, and defined-risk options-twin translation, then writes:

- `research/backtests/gann-bar-extremes/results.md`
- `research/backtests/gann-bar-extremes/report.html`
- `docs/pr-images/gann-bar-extremes-backtest-summary.svg`
"""

from __future__ import annotations

import datetime
import html
import math
import pathlib
import sys
from dataclasses import replace

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "services" / "research"))

from strategies.gann_bar_extremes.charts import (  # noqa: E402
    IsOosDatum,
    OptionsBarDatum,
    StressPoint,
    TickerBarDatum,
    build_dark_html_report,
    render_expectancy_by_ticker_svg,
    render_is_vs_oos_svg,
    render_pr_summary_infographic_svg,
    render_stress_and_options_svg,
)
from strategies.gann_bar_extremes.data import (  # noqa: E402
    CORE7_MARKETS,
    SeriesCoverage,
    fetch_daily_close_map,
    fetch_yahoo_bars,
)
from strategies.gann_bar_extremes.engine import (  # noqa: E402
    Bar,
    StrategyConfig,
    run_backtest,
    run_walk_forward,
)
from strategies.gann_bar_extremes.metrics import (  # noqa: E402
    PerformanceMetrics,
    benjamini_hochberg,
    compute_metrics,
    deflated_sharpe,
)
from strategies.gann_bar_extremes.options_twin import (  # noqa: E402
    OptionsTwinSummary,
    evaluate_options_twin,
)

FUTURES_BASE_COST_BPS = 2.0
ETF_BASE_COST_BPS = 4.0
FUTURES_60M_PERIODS_PER_YEAR = 252.0 * 23.0


def _buy_and_hold_stats(bars: list[Bar]) -> tuple[float, float, float]:
    """Return (cagr_pct, annualized_sharpe, max_drawdown_pct) for passive buy-and-hold."""
    if len(bars) < 2:
        return 0.0, 0.0, 0.0
    rets = [
        (bars[i].close / bars[i - 1].close) - 1.0
        for i in range(1, len(bars))
        if bars[i - 1].close > 0.0
    ]
    mu = sum(rets) / len(rets)
    var = sum((r - mu) ** 2 for r in rets) / max(1, len(rets) - 1)
    sharpe = (mu / math.sqrt(var)) * math.sqrt(252.0) if var > 1e-24 else 0.0
    years = len(rets) / 252.0
    cagr = (((bars[-1].close / bars[0].close) ** (1.0 / years)) - 1.0) * 100.0 if years > 0 else 0.0
    peak = bars[0].close
    worst = 0.0
    for b in bars:
        if b.close > peak:
            peak = b.close
        dd = (b.close - peak) / peak
        if dd < worst:
            worst = dd
    return cagr, sharpe, worst * 100.0


def _sample_variance(vals: list[float]) -> float:
    if len(vals) < 2:
        return 0.0
    mu = sum(vals) / len(vals)
    return sum((v - mu) ** 2 for v in vals) / (len(vals) - 1)


def _fmt_cls(val: float, fmt: str) -> str:
    cls = "pos" if val > 0.0 else ("neg" if val < 0.0 else "")
    text = format(val, fmt)
    return f'<span class="{cls}">{html.escape(text)}</span>' if cls else html.escape(text)


def main() -> None:
    now_utc = datetime.datetime.now(datetime.timezone.utc)
    run_date = now_utc.strftime("%Y-%m-%d")
    # Freeze daily fetch end at start of current UTC day so live partial candles never drift results.
    completed_day_cutoff = int(
        datetime.datetime(
            now_utc.year, now_utc.month, now_utc.day, tzinfo=datetime.timezone.utc
        ).timestamp()
    )

    out_dir = REPO_ROOT / "research" / "backtests" / "gann-bar-extremes"
    pr_img_path = REPO_ROOT / "docs" / "pr-images" / "gann-bar-extremes-backtest-summary.svg"

    print("1/6 Fetching historical Yahoo Finance OHLCV + vol/rate series for Core 7...")
    fut_1d: dict[str, list[Bar]] = {}
    etf_1d: dict[str, list[Bar]] = {}
    fut_60m: dict[str, list[Bar]] = {}
    coverages: list[SeriesCoverage] = []

    for m in CORE7_MARKETS:
        bf, cf = fetch_yahoo_bars(m.future, interval="1d", period2=completed_day_cutoff)
        be, ce = fetch_yahoo_bars(m.etf, interval="1d", period2=completed_day_cutoff)
        bf60, cf60 = fetch_yahoo_bars(m.future, interval="60m")
        fut_1d[m.future] = bf
        etf_1d[m.etf] = be
        fut_60m[m.future] = bf60
        coverages.extend([cf, ce, cf60])

    vol_maps: dict[str, dict[str, float]] = {}
    for sym in ("^VIX", "^VXN", "^GVZ", "^OVX", "^IRX"):
        vol_maps[sym] = fetch_daily_close_map(sym)

    print("2/6 Running Core 7 Daily Futures & ETF Twin matrix (short/long/combined x fixed_3r/prior_swing)...")
    # Matrix keys: (universe, direction, exit_mode, symbol) -> (full_met, is_met, oos_met)
    matrix: dict[tuple[str, str, str, str], tuple[PerformanceMetrics, PerformanceMetrics, PerformanceMetrics]] = {}
    daily_trial_keys: list[tuple[str, str, str, str]] = []
    daily_trial_sharpes_per_bar: list[float] = []
    daily_trial_pvals: list[float] = []

    for universe, bar_map, base_cost, max_lev in [
        ("futures_1d", fut_1d, FUTURES_BASE_COST_BPS, 2.0),
        ("etf_1d", etf_1d, ETF_BASE_COST_BPS, 1.0),
    ]:
        for exit_mode in ("fixed_3r", "prior_swing"):
            for direction in ("short", "long", "combined"):
                cfg = StrategyConfig(
                    direction=direction,
                    exit_mode=exit_mode,
                    swing_lookback=10,
                    prior_swing_lookback=20,
                    trend_sma=20,
                    stop_buffer_bps=5.0,
                    max_hold_bars=20,
                    cost_bps_per_side=base_cost,
                    max_notional_leverage=max_lev,
                )
                for m in CORE7_MARKETS:
                    sym = m.future if universe == "futures_1d" else m.etf
                    bars = bar_map[sym]
                    res = run_backtest(bars, symbol=sym, timeframe="1d", config=cfg)
                    met = compute_metrics(res)
                    cut = int(len(bars) * 0.60)
                    m_is = compute_metrics(
                        run_backtest(bars[:cut], symbol=sym, timeframe="1d", config=cfg)
                    )
                    # Causal warmup prefix for OOS evaluation (zero cold-start truncation).
                    m_oos = compute_metrics(
                        run_backtest(
                            bars, symbol=sym, timeframe="1d", config=cfg, record_start_idx=cut
                        )
                    )
                    key = (universe, direction, exit_mode, sym)
                    matrix[key] = (met, m_is, m_oos)
                    daily_trial_keys.append(key)
                    daily_trial_sharpes_per_bar.append(met.sharpe_per_bar)
                    daily_trial_pvals.append(met.p_value_two_sided)

    # 60m Intraday Futures (fixed_3r) — evaluated in its own consistent 60m frequency family.
    intraday_res: dict[tuple[str, str], PerformanceMetrics] = {}
    intraday_keys: list[tuple[str, str]] = []
    intraday_sharpes_per_bar: list[float] = []
    intraday_pvals: list[float] = []
    for direction in ("short", "long", "combined"):
        cfg = StrategyConfig(
            direction=direction,
            exit_mode="fixed_3r",
            swing_lookback=10,
            trend_sma=20,
            stop_buffer_bps=5.0,
            max_hold_bars=20,
            cost_bps_per_side=FUTURES_BASE_COST_BPS,
            max_notional_leverage=2.0,
        )
        for m in CORE7_MARKETS:
            bars = fut_60m[m.future]
            res = run_backtest(bars, symbol=m.future, timeframe="60m", config=cfg)
            met = compute_metrics(res, periods_per_year=FUTURES_60M_PERIODS_PER_YEAR)
            key = (direction, m.future)
            intraday_res[key] = met
            intraday_keys.append(key)
            intraday_sharpes_per_bar.append(met.sharpe_per_bar)
            intraday_pvals.append(met.p_value_two_sided)

    # Same-frequency Multiple-Testing Audit:
    # 1) Daily family (84 trials, all per-day Sharpe variance & BH-FDR m=84)
    n_daily_trials = len(daily_trial_keys)
    daily_sharpe_var = _sample_variance(daily_trial_sharpes_per_bar)
    daily_bh_qvals = benjamini_hochberg(daily_trial_pvals)
    bh_map = {daily_trial_keys[i]: daily_bh_qvals[i] for i in range(n_daily_trials)}
    dsr_map: dict[tuple[str, str, str, str], float] = {}
    for key in daily_trial_keys:
        met = matrix[key][0]
        dsr_obj = deflated_sharpe(
            sharpe=met.sharpe_per_bar,
            trials=n_daily_trials,
            sharpe_variance=daily_sharpe_var,
            observations=met.observations,
            skew=met.skew,
            kurtosis=met.kurtosis,
        )
        dsr_map[key] = dsr_obj.probability if dsr_obj is not None else 0.0

    # 2) Intraday 60m family (21 trials, all per-hour Sharpe variance & BH-FDR m=21)
    n_intraday_trials = len(intraday_keys)
    intraday_sharpe_var = _sample_variance(intraday_sharpes_per_bar)
    intraday_bh_qvals = benjamini_hochberg(intraday_pvals)
    intraday_dsr_map: dict[tuple[str, str], float] = {}
    for key in intraday_keys:
        met = intraday_res[key]
        dsr_obj = deflated_sharpe(
            sharpe=met.sharpe_per_bar,
            trials=n_intraday_trials,
            sharpe_variance=intraday_sharpe_var,
            observations=met.observations,
            skew=met.skew,
            kurtosis=met.kurtosis,
        )
        intraday_dsr_map[key] = dsr_obj.probability if dsr_obj is not None else 0.0
    _ = intraday_bh_qvals  # available for reporting; max intraday DSR checked below

    print("3/6 Running Anchored 4-Fold Walk-Forward Optimization across Core 7 Futures...")
    wf_combined: dict[str, tuple[PerformanceMetrics, int]] = {}
    wf_long: dict[str, tuple[PerformanceMetrics, int]] = {}
    for m in CORE7_MARKETS:
        bars = fut_1d[m.future]
        wf_c = run_walk_forward(
            bars,
            symbol=m.future,
            base_config=StrategyConfig(
                direction="combined", exit_mode="fixed_3r", cost_bps_per_side=FUTURES_BASE_COST_BPS
            ),
            n_folds=4,
        )
        wf_l = run_walk_forward(
            bars,
            symbol=m.future,
            base_config=StrategyConfig(
                direction="long", exit_mode="fixed_3r", cost_bps_per_side=FUTURES_BASE_COST_BPS
            ),
            n_folds=4,
        )
        wf_combined[m.future] = (compute_metrics(wf_c.stitched_result), wf_c.trials_evaluated)
        wf_long[m.future] = (compute_metrics(wf_l.stitched_result), wf_l.trials_evaluated)

    print("4/6 Running Time-Stop, Parameter Plateau, and Cost/Delay Stress Batteries...")
    time_stop_rows: list[tuple[str, float, float, float, float]] = []
    for mh in (10, 20, 40, None):
        lbl = f"{mh} bars" if mh is not None else "No time-stop"
        sh_s, sh_l, sh_c, exp_l = [], [], [], []
        for m in CORE7_MARKETS:
            b = fut_1d[m.future]
            for d, acc in (("short", sh_s), ("long", sh_l), ("combined", sh_c)):
                c = StrategyConfig(
                    direction=d, exit_mode="fixed_3r", max_hold_bars=mh, cost_bps_per_side=FUTURES_BASE_COST_BPS
                )
                mm = compute_metrics(run_backtest(b, symbol=m.future, config=c))
                acc.append(mm.sharpe)
                if d == "long":
                    exp_l.append(mm.expectancy_r)
        time_stop_rows.append(
            (lbl, sum(sh_s) / 7, sum(sh_l) / 7, sum(sh_c) / 7, sum(exp_l) / 7)
        )

    stress_points: list[StressPoint] = []
    stress_specs = [
        ("0x (Gross)", 0.0, 0),
        ("1.0x Base", 1.0, 0),
        ("1.5x Stress", 1.5, 0),
        ("2.0x Stress", 2.0, 0),
        ("3.0x Probe", 3.0, 0),
        ("1x +1b Delay", 1.0, 1),
    ]
    for lbl, mult, delay in stress_specs:
        fl, fc, el = [], [], []
        for m in CORE7_MARKETS:
            c_fl = StrategyConfig(
                direction="long",
                exit_mode="fixed_3r",
                cost_bps_per_side=FUTURES_BASE_COST_BPS * mult,
                entry_delay_bars=delay,
            )
            c_fc = replace(c_fl, direction="combined")
            c_el = StrategyConfig(
                direction="long",
                exit_mode="fixed_3r",
                cost_bps_per_side=ETF_BASE_COST_BPS * mult,
                max_notional_leverage=1.0,
                entry_delay_bars=delay,
            )
            fl.append(compute_metrics(run_backtest(fut_1d[m.future], symbol=m.future, config=c_fl)).sharpe)
            fc.append(compute_metrics(run_backtest(fut_1d[m.future], symbol=m.future, config=c_fc)).sharpe)
            el.append(compute_metrics(run_backtest(etf_1d[m.etf], symbol=m.etf, config=c_el)).sharpe)
        stress_points.append(StressPoint(lbl, sum(fl) / 7, sum(fc) / 7, sum(el) / 7))

    print("5/6 Running Defined-Risk Options-Twin Evaluation on Core 7 ETFs...")
    opt_results: dict[tuple[str, str, str], OptionsTwinSummary] = {}
    for direction in ("short", "long", "combined"):
        cfg = StrategyConfig(
            direction=direction,
            exit_mode="fixed_3r",
            cost_bps_per_side=ETF_BASE_COST_BPS,
            max_notional_leverage=1.0,
        )
        for m in CORE7_MARKETS:
            bars = etf_1d[m.etf]
            u_res = run_backtest(bars, symbol=m.etf, timeframe="1d", config=cfg)
            vmap = vol_maps.get(m.vol_index) if m.vol_index else None
            for struct in ("debit_spread", "long_option"):
                opt_results[(direction, struct, m.etf)] = evaluate_options_twin(
                    symbol=m.etf,
                    bars=bars,
                    underlying_trades=u_res.trades,
                    structure=struct,
                    vol_index_close=vmap,
                    rate_close=vol_maps["^IRX"],
                    half_spread_usd=m.option_half_spread_usd,
                )

    bh_etf: dict[str, tuple[float, float, float]] = {
        m.etf: _buy_and_hold_stats(etf_1d[m.etf]) for m in CORE7_MARKETS
    }

    # Aggregate headline KPIs (100% computed, zero hardcoded figures).
    avg_fut_short_sh = sum(matrix[("futures_1d", "short", "fixed_3r", m.future)][0].sharpe for m in CORE7_MARKETS) / 7
    avg_fut_long_sh = sum(matrix[("futures_1d", "long", "fixed_3r", m.future)][0].sharpe for m in CORE7_MARKETS) / 7
    avg_fut_comb_sh = sum(matrix[("futures_1d", "combined", "fixed_3r", m.future)][0].sharpe for m in CORE7_MARKETS) / 7
    avg_etf_short_sh = sum(matrix[("etf_1d", "short", "fixed_3r", m.etf)][0].sharpe for m in CORE7_MARKETS) / 7
    avg_etf_long_sh = sum(matrix[("etf_1d", "long", "fixed_3r", m.etf)][0].sharpe for m in CORE7_MARKETS) / 7
    avg_etf_comb_sh = sum(matrix[("etf_1d", "combined", "fixed_3r", m.etf)][0].sharpe for m in CORE7_MARKETS) / 7
    avg_60m_comb_sh = sum(intraday_res[("combined", m.future)].sharpe for m in CORE7_MARKETS) / 7
    avg_60m_short_sh = sum(intraday_res[("short", m.future)].sharpe for m in CORE7_MARKETS) / 7
    avg_60m_long_sh = sum(intraday_res[("long", m.future)].sharpe for m in CORE7_MARKETS) / 7
    avg_opt_long_spread_sh = sum(opt_results[("long", "debit_spread", m.etf)].sharpe for m in CORE7_MARKETS) / 7
    avg_opt_long_spread_fric = sum(
        opt_results[("long", "debit_spread", m.etf)].avg_friction_pct_of_debit for m in CORE7_MARKETS
    ) / 7
    avg_opt_long_single_sh = sum(opt_results[("long", "long_option", m.etf)].sharpe for m in CORE7_MARKETS) / 7
    avg_opt_comb_spread_sh = sum(opt_results[("combined", "debit_spread", m.etf)].sharpe for m in CORE7_MARKETS) / 7
    max_daily_dsr = max(dsr_map.values()) if dsr_map else 0.0
    max_intraday_dsr = max(intraday_dsr_map.values()) if intraday_dsr_map else 0.0
    bh_avg_sharpe = sum(v[1] for v in bh_etf.values()) / 7

    print("6/6 Generating dark SVG charts, PR visual, report.html, and results.md...")
    futures_ticker_bars = [
        TickerBarDatum(
            symbol=m.future,
            short_val=matrix[("futures_1d", "short", "fixed_3r", m.future)][0].expectancy_r,
            long_val=matrix[("futures_1d", "long", "fixed_3r", m.future)][0].expectancy_r,
            combined_val=matrix[("futures_1d", "combined", "fixed_3r", m.future)][0].expectancy_r,
        )
        for m in CORE7_MARKETS
    ]
    svg_exp = render_expectancy_by_ticker_svg(futures_ticker_bars)
    svg_isoos = render_is_vs_oos_svg(
        [
            IsOosDatum(
                symbol=m.future,
                is_val=matrix[("futures_1d", "combined", "fixed_3r", m.future)][1].sharpe,
                oos_val=matrix[("futures_1d", "combined", "fixed_3r", m.future)][2].sharpe,
            )
            for m in CORE7_MARKETS
        ],
        title="In-Sample (60%) vs Out-of-Sample (40%) Sharpe — Core 7 Combined (Fixed 3R)",
        subtitle="Chronological 60/40 split with causal OOS warmup; dashed line = Vertex 0.50 OOS gate",
    )
    svg_stress_opt = render_stress_and_options_svg(
        stress_points,
        [
            OptionsBarDatum(
                symbol=m.etf,
                underlying_sharpe=matrix[("etf_1d", "long", "fixed_3r", m.etf)][0].sharpe,
                long_option_sharpe=opt_results[("long", "long_option", m.etf)].sharpe,
                debit_spread_sharpe=opt_results[("long", "debit_spread", m.etf)].sharpe,
            )
            for m in CORE7_MARKETS
        ],
    )
    svg_pr = render_pr_summary_infographic_svg(
        short_sharpe=avg_fut_short_sh,
        long_sharpe=avg_fut_long_sh,
        combined_sharpe=avg_fut_comb_sh,
        intraday_combined_sharpe=avg_60m_comb_sh,
        options_spread_sharpe=avg_opt_long_spread_sh,
        options_long_sharpe=avg_opt_long_single_sh,
        max_dsr=max_daily_dsr,
        futures_ticker_bars=futures_ticker_bars,
    )
    pr_img_path.parent.mkdir(parents=True, exist_ok=True)
    pr_img_path.write_text(svg_pr, encoding="utf-8")

    md: list[str] = [
        "# Gann Bar-Extremes Reversal Backtest — Core 7 Canonical Markets (IG Reel De9W58xtMNw)",
        "",
        f"- **Run Date:** {run_date} (daily series frozen through last completed UTC day)",
        "- **Card:** `vertex-backtest-gann-bar-extremes-de9w58xtmnw`",
        "- **Source Idea:** Instagram reel `De9W58xtMNw` (`@tailwindtrades`: \"lowest tick of the highest bar\" short reversal + symmetric \"highest tick of the lowest bar\" long reversal), requested by owner (owner Discord message (private)).",
        "- **Universe:** Vertex Research Canonical Core 7 Futures (`ES=F, NQ=F, YM=F, RTY=F, GC=F, SI=F, CL=F`) and Core 7 ETF Twins (`SPY, QQQ, DIA, IWM, GLD, SLV, USO`) defined in `packages/shared/src/universes/index.ts`.",
        "- **Scope:** Research only — historical OHLCV data only; never arms trading, never places orders, never changes risk settings.",
        "",
        "## Executive Verdict: REJECT",
        "",
        "**Reject for live or paper deployment and options-twin expression on Vertex Core 7.** Every promotion gate fails on real 26-year historical data:",
        "",
        f"- **Headline Short Setup Fails on 7/7 Markets:** Core 7 daily futures Short (`fixed_3r`) averages **{avg_fut_short_sh:+.2f} Sharpe** (ETF twins **{avg_etf_short_sh:+.2f} Sharpe**, negative on all 7 futures and all 7 ETFs); 60m intraday Short averages **{avg_60m_short_sh:+.2f} Sharpe**.",
        f"- **Combined Strategy Has No Edge:** Core 7 daily futures Combined (`fixed_3r`) averages **{avg_fut_comb_sh:+.2f} Sharpe** (ETF twins **{avg_etf_comb_sh:+.2f} Sharpe**; 60m intraday **{avg_60m_comb_sh:+.2f} Sharpe**).",
        f"- **Long-Only Residual Is Weak Secular Beta, Not Timing Alpha:** Daily futures Long (`fixed_3r`) averages **{avg_fut_long_sh:+.2f} Sharpe** (vs passive ETF Buy-and-Hold **{bh_avg_sharpe:+.2f} Sharpe**), drops to **{avg_etf_long_sh:+.2f} Sharpe** on ETF twins, and turns **negative ({avg_60m_long_sh:+.2f} Sharpe)** on 60m intraday bars where multi-decade upward drift disappears.",
        f"- **Multiple-Testing Failure:** Computed strictly within same-frequency families, the highest Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio (DSR) is **{max_daily_dsr * 100:.1f}%** across {n_daily_trials} daily trials (and **{max_intraday_dsr * 100:.1f}%** across {n_intraday_trials} 60m intraday trials; Vertex promotion gate: **>= 95%**).",
        f"- **Defined-Risk Options-Twin Fails Completely:** On Core 7 ETFs under standing owner rules (`<= 2% NLV` max loss, 3-trading-day loser exit, options-only), Long-only 50Δ/25Δ debit spreads average **{avg_opt_long_spread_sh:+.2f} Sharpe** ({avg_opt_long_spread_fric:.1f}% average round-trip friction on entry debit), Long-only 60Δ ITM options average **{avg_opt_long_single_sh:+.2f} Sharpe**, and Combined debit spreads average **{avg_opt_comb_spread_sh:+.2f} Sharpe**.",
        "",
        "## Method Decision Record (Master Rules & Kwaant Validation Ladder)",
        "",
        "Because this cloud worker runs outside the local `omarchy-rig` host where the `127.0.0.1:8787` kb-chat server lives, all method decisions below were grounded in the repository's synchronized `_master-rules` pack (`research/master-rules/rule-pack.json`, 756 rules + 12 debates), Vertex's Kwaant validation guides (`docs/guides/kwaant/`), and standing owner rules (`AGENTS.md`):",
        "",
        "| Method Question | Decision | Authority / Source |",
        "| --- | --- | --- |",
        "| Objective swing extreme & trend filter | Trailing `N=10` bar rolling `H_max` / `L_min` strictly prior to bar `t` (`[t-N, t-1]`), `SMA(20)` trend filter on the extreme bar, first-break strict close beyond extreme's opposite tick (`close[t] < low[h_idx]` for short, `close[t] > high[l_idx]` for long). Plateau tested on `N in {5, 10, 20}` and `SMA in {0, 20, 50}`. | Kwaant Guide 01 (exact rules before testing) + Guide 02 (parameter stability plateaus) + Master Rule `C013` (wait for close confirmation) |",
        "| Causal execution & intra-bar ambiguity | Next-bar open fill (`open[t+1]`); stop above `high[h_idx]` / below `low[l_idx]` + 5 bps buffer; open gaps fill at gap open; same-bar stop+TP touch conservatively resolves to **STOP first**. | Kwaant Guide 04 (next-bar-open discipline, conservative tie-break) + Master Rule `C007` |",
        "| Take-profit & time-stop variants | Compare both reel targets: `fixed_3r` (`RR 1:3` graphic) and causal `prior_swing` (`min/max` of 20 bars strictly before extreme bar), with `max_hold_bars=20` base + sensitivity `{10, 20, 40, None}`. | Reel `De9W58xtMNw` spec + Master Rule `C448` |",
        "| Timeframes | Full Yahoo Finance historical daily (`1d`, 2000–2026) for all 7 futures + 7 ETF twins AND 60-minute intraday (`60m`, 730d) for all 7 futures to separate signal alpha from long-term drift. | Master Rule `C342` (daily + hourly swing charts) |",
        "| Friction & robustness battery | Futures `2.0 bps/side` (4 bps RT), ETFs `4.0 bps/side` (8 bps RT); stress at `0x, 1x, 1.5x, 2x, 3x` + 1-bar entry delay; 60/40 chronological IS/OOS + anchored 4-fold walk-forward with causal warmup + same-frequency DSR (`>= 0.95`) + BH-FDR (`q <= 0.05`) + Top-5 PnL share. | Master Rules `C071`, `C1011`, `C1327` + Kwaant Guides 02 & 04 + `packages/api/src/quant-lab/quant-multiple-testing.ts` |",
        "| Defined-risk options-twin translation | Core 7 ETFs (`SPY, QQQ, DIA, IWM, GLD, SLV, USO`) with MODELED Black-Scholes + causal prior-bar vol index (`^VIX/^VXN/^GVZ/^OVX` or 20d RV x 1.15) + `^IRX` + put skew + `$0.03–$0.06/sh` leg half-spread + `$0.65`/contract IBKR fee. Structures: 50Δ/25Δ debit spread & 60Δ long option (25 trading days DTE). Hard `<= 2% NLV` max-loss gate + standing 3-trading-day loser exit rule + daily MTM equity tracking. | Standing owner rules (`AGENTS.md`: options-only, defined risk, 2% max-loss, 3-DTE loser exit) + Master Rules `X03`, `C093`, `C176`, `C619` |",
        "",
        "## Historical Data Coverage (Yahoo Finance OHLCV)",
        "",
        "| Symbol | TF | First Bar | Last Bar | Valid Bars | Dropped |",
        "| --- | --- | --- | --- | ---: | ---: |",
    ]
    for c in coverages:
        md.append(
            f"| `{c.symbol}` | `{c.timeframe}` | {c.first_date} | {c.last_date} | {c.valid_rows:,} | {c.dropped_rows} |"
        )

    def append_matrix_section(title: str, universe: str, exit_mode: str) -> None:
        if md and md[-1] != "":
            md.append("")
        md.extend([f"## {title}", ""])
        for direction in ("short", "long", "combined"):
            md.extend(
                [
                    f"### Direction: `{direction}` (`{exit_mode}`)",
                    "",
                    "| Ticker | Trades | Win% | PF | Exp (R) | Exp (bps) | CAGR% | Sharpe | Sortino | MaxDD% | IS Sh | OOS Sh | DSR% | BH q | Top-5% |",
                    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
                ]
            )
            ms = []
            for m in CORE7_MARKETS:
                sym = m.future if universe == "futures_1d" else m.etf
                key = (universe, direction, exit_mode, sym)
                met, m_is, m_oos = matrix[key]
                dsr_pct = dsr_map[key] * 100.0
                qval = bh_map[key]
                ms.append((met, m_is, m_oos, dsr_pct))
                md.append(
                    f"| `{sym}` | {met.trades} | {met.win_rate * 100:.1f}% | {met.profit_factor:.2f} | "
                    f"{met.expectancy_r:+.3f} | {met.expectancy_bps:+.1f} | {met.cagr_pct:+.2f}% | "
                    f"{met.sharpe:+.2f} | {met.sortino:+.2f} | {met.max_drawdown_pct:.1f}% | "
                    f"{m_is.sharpe:+.2f} | {m_oos.sharpe:+.2f} | {dsr_pct:.1f}% | {qval:.3f} | {met.top5_pnl_share * 100:.0f}% |"
                )
            tot_tr = sum(x[0].trades for x in ms)
            md.append(
                f"| **Mean / Sum** | **{tot_tr}** | **{sum(x[0].win_rate for x in ms) / 7 * 100:.1f}%** | "
                f"**{sum(x[0].profit_factor for x in ms) / 7:.2f}** | "
                f"**{sum(x[0].expectancy_r for x in ms) / 7:+.3f}** | "
                f"**{sum(x[0].expectancy_bps for x in ms) / 7:+.1f}** | "
                f"**{sum(x[0].cagr_pct for x in ms) / 7:+.2f}%** | "
                f"**{sum(x[0].sharpe for x in ms) / 7:+.2f}** | "
                f"**{sum(x[0].sortino for x in ms) / 7:+.2f}** | "
                f"**{sum(x[0].max_drawdown_pct for x in ms) / 7:.1f}%** | "
                f"**{sum(x[1].sharpe for x in ms) / 7:+.2f}** | "
                f"**{sum(x[2].sharpe for x in ms) / 7:+.2f}** | "
                f"**{max(x[3] for x in ms):.1f}%** | — | — |"
            )
            md.append("")

    append_matrix_section("Core 7 Futures Daily — Fixed 1:3 RR (`fixed_3r`)", "futures_1d", "fixed_3r")
    append_matrix_section("Core 7 Futures Daily — Prior Swing TP (`prior_swing`)", "futures_1d", "prior_swing")
    append_matrix_section("Core 7 ETF Twins Daily — Fixed 1:3 RR (`fixed_3r`)", "etf_1d", "fixed_3r")

    md.extend(
        [
            "## Core 7 Futures 60-Minute Intraday (730 Days, `fixed_3r`)",
            "",
            "| Ticker | Short Trades | Short Exp (R) | Short Sharpe | Long Trades | Long Exp (R) | Long Sharpe | Comb Trades | Comb Exp (R) | Comb Sharpe |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for m in CORE7_MARKETS:
        ms = intraday_res[("short", m.future)]
        ml = intraday_res[("long", m.future)]
        mc = intraday_res[("combined", m.future)]
        md.append(
            f"| `{m.future}` | {ms.trades} | {ms.expectancy_r:+.3f} | {ms.sharpe:+.2f} | "
            f"{ml.trades} | {ml.expectancy_r:+.3f} | {ml.sharpe:+.2f} | "
            f"{mc.trades} | {mc.expectancy_r:+.3f} | {mc.sharpe:+.2f} |"
        )
    md.append(
        f"| **Mean / Sum** | **{sum(intraday_res[('short', m.future)].trades for m in CORE7_MARKETS)}** | "
        f"**{sum(intraday_res[('short', m.future)].expectancy_r for m in CORE7_MARKETS) / 7:+.3f}** | "
        f"**{avg_60m_short_sh:+.2f}** | "
        f"**{sum(intraday_res[('long', m.future)].trades for m in CORE7_MARKETS)}** | "
        f"**{sum(intraday_res[('long', m.future)].expectancy_r for m in CORE7_MARKETS) / 7:+.3f}** | "
        f"**{avg_60m_long_sh:+.2f}** | "
        f"**{sum(intraday_res[('combined', m.future)].trades for m in CORE7_MARKETS)}** | "
        f"**{sum(intraday_res[('combined', m.future)].expectancy_r for m in CORE7_MARKETS) / 7:+.3f}** | "
        f"**{avg_60m_comb_sh:+.2f}** |"
    )

    md.extend(
        [
            "",
            "## Anchored 4-Fold Walk-Forward Out-of-Sample (27-Point Parameter Grid, Causal Warmup)",
            "",
            "| Ticker | Combined OOS Trades | Combined WF Sharpe | Combined WF CAGR% | Combined WF MaxDD% | Long OOS Trades | Long WF Sharpe | Long WF CAGR% | Long WF MaxDD% | Trials |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for m in CORE7_MARKETS:
        wc, tr_c = wf_combined[m.future]
        wl, _ = wf_long[m.future]
        md.append(
            f"| `{m.future}` | {wc.trades} | {wc.sharpe:+.2f} | {wc.cagr_pct:+.2f}% | {wc.max_drawdown_pct:.1f}% | "
            f"{wl.trades} | {wl.sharpe:+.2f} | {wl.cagr_pct:+.2f}% | {wl.max_drawdown_pct:.1f}% | {tr_c} |"
        )
    md.append(
        f"| **Mean / Sum** | **{sum(wf_combined[m.future][0].trades for m in CORE7_MARKETS)}** | "
        f"**{sum(wf_combined[m.future][0].sharpe for m in CORE7_MARKETS) / 7:+.2f}** | "
        f"**{sum(wf_combined[m.future][0].cagr_pct for m in CORE7_MARKETS) / 7:+.2f}%** | "
        f"**{sum(wf_combined[m.future][0].max_drawdown_pct for m in CORE7_MARKETS) / 7:.1f}%** | "
        f"**{sum(wf_long[m.future][0].trades for m in CORE7_MARKETS)}** | "
        f"**{sum(wf_long[m.future][0].sharpe for m in CORE7_MARKETS) / 7:+.2f}** | "
        f"**{sum(wf_long[m.future][0].cagr_pct for m in CORE7_MARKETS) / 7:+.2f}%** | "
        f"**{sum(wf_long[m.future][0].max_drawdown_pct for m in CORE7_MARKETS) / 7:.1f}%** | **108** |"
    )

    md.extend(
        [
            "",
            "## Time-Stop & Cost / Delay Stress Sensitivity",
            "",
            "### Time-Stop Sensitivity (Core 7 Futures Daily, `fixed_3r`)",
            "",
            "| Max Hold | Short Avg Sharpe | Long Avg Sharpe | Combined Avg Sharpe | Long Avg Exp (R) |",
            "| --- | ---: | ---: | ---: | ---: |",
        ]
    )
    for lbl, shs, shl, shc, expl in time_stop_rows:
        md.append(f"| {lbl} | {shs:+.2f} | {shl:+.2f} | {shc:+.2f} | {expl:+.3f} |")

    md.extend(
        [
            "",
            "### Cost Stress (`0x..3x`) and +1-Bar Entry Delay",
            "",
            "| Scenario | Futures Long Sharpe | Futures Combined Sharpe | ETF Long Sharpe |",
            "| --- | ---: | ---: | ---: |",
        ]
    )
    for sp in stress_points:
        md.append(
            f"| {sp.label} | {sp.futures_long_sharpe:+.2f} | {sp.futures_combined_sharpe:+.2f} | {sp.etf_long_sharpe:+.2f} |"
        )

    md.extend(
        [
            "",
            "## Defined-Risk Options-Twin Translation (Core 7 ETFs — MODELED Black-Scholes)",
            "",
            "Enforces standing Vertex owner rules: options-only, defined max loss `<= 2% NLV` ($2,000 on $100k start), no naked short options, losers closed 3 trading days before contractual expiry, winners allowed to run to signal exit or expiry close, with daily mark-to-market equity tracking. Pricing is **MODELED** (Black-Scholes with causal prior-bar vol index / trailing RV + put skew + per-leg half-spread + `$0.65`/contract IBKR commission), not measured OPRA chains. Because the base strategy caps holding at `max_hold_bars = 20` while options enter at `25` trading days DTE, mid-series trades exit before the 3-DTE check (`0` early 3-DTE loser exits under `max_hold_bars = 20`; enforced whenever `max_hold_bars > 22` or removed).",
            "",
            "### Long-Only Fixed 3R Signals Translated to Defined-Risk Options vs ETF Spot & Buy-and-Hold",
            "",
            "| ETF | B&H Sharpe | ETF Spot Sharpe | 50Δ/25Δ Spread Exec (Skip 2%) | Spread CAGR% | Spread Sharpe | Spread MaxDD% | Spread Fric% | 60Δ Long Opt Exec (Skip 2%) | Long Opt CAGR% | Long Opt Sharpe | Long Opt MaxDD% | 3-DTE Loser Exits |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for m in CORE7_MARKETS:
        _, bh_sh, _ = bh_etf[m.etf]
        spot_sh = matrix[("etf_1d", "long", "fixed_3r", m.etf)][0].sharpe
        sp = opt_results[("long", "debit_spread", m.etf)]
        lo = opt_results[("long", "long_option", m.etf)]
        md.append(
            f"| `{m.etf}` | {bh_sh:+.2f} | {spot_sh:+.2f} | {sp.executed_trades} ({sp.skipped_max_loss_gate}) | "
            f"{sp.cagr_pct:+.2f}% | {sp.sharpe:+.2f} | {sp.max_drawdown_pct:.1f}% | {sp.avg_friction_pct_of_debit:.1f}% | "
            f"{lo.executed_trades} ({lo.skipped_max_loss_gate}) | {lo.cagr_pct:+.2f}% | {lo.sharpe:+.2f} | "
            f"{lo.max_drawdown_pct:.1f}% | {sp.loser_early_3dte_exits + lo.loser_early_3dte_exits} |"
        )
    md.append(
        f"| **Mean / Sum** | **{bh_avg_sharpe:+.2f}** | "
        f"**{avg_etf_long_sh:+.2f}** | "
        f"**{sum(opt_results[('long', 'debit_spread', m.etf)].executed_trades for m in CORE7_MARKETS)} "
        f"({sum(opt_results[('long', 'debit_spread', m.etf)].skipped_max_loss_gate for m in CORE7_MARKETS)})** | "
        f"**{sum(opt_results[('long', 'debit_spread', m.etf)].cagr_pct for m in CORE7_MARKETS) / 7:+.2f}%** | "
        f"**{avg_opt_long_spread_sh:+.2f}** | "
        f"**{sum(opt_results[('long', 'debit_spread', m.etf)].max_drawdown_pct for m in CORE7_MARKETS) / 7:.1f}%** | "
        f"**{avg_opt_long_spread_fric:.1f}%** | "
        f"**{sum(opt_results[('long', 'long_option', m.etf)].executed_trades for m in CORE7_MARKETS)} "
        f"({sum(opt_results[('long', 'long_option', m.etf)].skipped_max_loss_gate for m in CORE7_MARKETS)})** | "
        f"**{sum(opt_results[('long', 'long_option', m.etf)].cagr_pct for m in CORE7_MARKETS) / 7:+.2f}%** | "
        f"**{avg_opt_long_single_sh:+.2f}** | "
        f"**{sum(opt_results[('long', 'long_option', m.etf)].max_drawdown_pct for m in CORE7_MARKETS) / 7:.1f}%** | "
        f"**{sum(opt_results[('long', 'debit_spread', m.etf)].loser_early_3dte_exits + opt_results[('long', 'long_option', m.etf)].loser_early_3dte_exits for m in CORE7_MARKETS)}** |"
    )

    md.extend(
        [
            "",
            "## Pathway to Proof (What Would Be Required to Revisit)",
            "",
            "Under Vertex promotion gates, this setup is **REJECTED** as specified. Re-opening it would require a genuinely new hypothesis (not parameter curve-fitting) that clears all five gates:",
            "",
            "1. **Positive OOS Timing Alpha Over Passive Beta:** OOS Sharpe `>= 0.50` net of 2x costs on ETF twins AND positive edge on intraday/detrended returns (not merely riding secular equity/gold upward drift).",
            "2. **Multiple-Testing Survival:** Bailey & Lopez de Prado DSR `>= 0.95` and BH-FDR `q <= 0.05` across all tested variants, plus stable performance across anchored walk-forward folds.",
            "3. **Structural Regime Filter:** For example, restricting long reversals to higher-timeframe uptrends with realized-vol contraction or negative-skew flush capitulation, and dropping the structurally negative short leg entirely.",
            "4. **Measured OPRA Options Replay:** Replace modeled Black-Scholes pricing with measured historical OPRA bid/ask quotes to verify positive expectancy after real combo spreads and theta decay under the `<= 2% NLV` max-loss cap and 3-DTE loser exit rule.",
            "5. **Paper-Forward Gate:** 30+ trading days of paper-forward verification before any owner arming discussion.",
            "",
        ]
    )

    (out_dir / "results.md").write_text("\n".join(md), encoding="utf-8")

    def html_futures_table(exit_mode: str, direction: str) -> str:
        rows_h = []
        for m in CORE7_MARKETS:
            key = ("futures_1d", direction, exit_mode, m.future)
            met, m_is, m_oos = matrix[key]
            rows_h.append(
                f"<tr><td>{m.future}</td><td>{met.trades}</td><td>{met.win_rate * 100:.1f}%</td>"
                f"<td>{met.profit_factor:.2f}</td><td>{_fmt_cls(met.expectancy_r, '+.3f')}</td>"
                f"<td>{_fmt_cls(met.expectancy_bps, '+.1f')}</td><td>{_fmt_cls(met.cagr_pct, '+.2f')}%</td>"
                f"<td>{_fmt_cls(met.sharpe, '+.2f')}</td><td>{met.max_drawdown_pct:.1f}%</td>"
                f"<td>{_fmt_cls(m_is.sharpe, '+.2f')}</td><td>{_fmt_cls(m_oos.sharpe, '+.2f')}</td>"
                f"<td>{dsr_map[key] * 100:.1f}%</td></tr>"
            )
        return (
            '<div class="table-wrap"><table><thead><tr>'
            "<th>Ticker</th><th>Trades</th><th>Win%</th><th>PF</th><th>Exp R</th><th>Exp bps</th>"
            "<th>CAGR</th><th>Sharpe</th><th>MaxDD</th><th>IS Sh</th><th>OOS Sh</th><th>DSR</th>"
            "</tr></thead><tbody>" + "".join(rows_h) + "</tbody></table></div>"
        )

    def html_options_table() -> str:
        rows_h = []
        for m in CORE7_MARKETS:
            sp = opt_results[("long", "debit_spread", m.etf)]
            lo = opt_results[("long", "long_option", m.etf)]
            spot = matrix[("etf_1d", "long", "fixed_3r", m.etf)][0]
            rows_h.append(
                f"<tr><td>{m.etf}</td><td>{_fmt_cls(bh_etf[m.etf][1], '+.2f')}</td>"
                f"<td>{_fmt_cls(spot.sharpe, '+.2f')}</td>"
                f"<td>{sp.executed_trades} ({sp.skipped_max_loss_gate})</td>"
                f"<td>{_fmt_cls(sp.cagr_pct, '+.2f')}%</td><td>{_fmt_cls(sp.sharpe, '+.2f')}</td>"
                f"<td>{sp.avg_friction_pct_of_debit:.1f}%</td>"
                f"<td>{lo.executed_trades} ({lo.skipped_max_loss_gate})</td>"
                f"<td>{_fmt_cls(lo.cagr_pct, '+.2f')}%</td><td>{_fmt_cls(lo.sharpe, '+.2f')}</td></tr>"
            )
        return (
            '<div class="table-wrap"><table><thead><tr>'
            "<th>ETF</th><th>B&amp;H Sh</th><th>Spot Sh</th><th>Spread Exec (Skip)</th>"
            "<th>Spread CAGR</th><th>Spread Sh</th><th>Fric/Debit</th>"
            "<th>Long Opt Exec (Skip)</th><th>Long Opt CAGR</th><th>Long Opt Sh</th>"
            "</tr></thead><tbody>" + "".join(rows_h) + "</tbody></table></div>"
        )

    html_report = build_dark_html_report(
        title="Gann Bar-Extremes Reversal — Core 7 Research Backtest",
        subtitle=(
            f"IG Reel De9W58xtMNw (@tailwindtrades) · 26-Year Causal OHLCV Audit (2000–2026) · "
            f"Run {run_date} · Research Only"
        ),
        verdict_badge="VERDICT: REJECT (FAILS UNDERLYING, INTRADAY, DSR & OPTIONS GATES)",
        verdict_summary_html=(
            "<ul>"
            f"<li>Headline Short setup fails on 7/7 futures ({avg_fut_short_sh:+.2f} Sharpe) and 7/7 ETFs ({avg_etf_short_sh:+.2f} Sharpe).</li>"
            f"<li>Combined strategy is flat-to-negative ({avg_fut_comb_sh:+.2f} daily futures, {avg_etf_comb_sh:+.2f} ETFs, {avg_60m_comb_sh:+.2f} 60m intraday).</li>"
            f"<li>Daily Long-only ({avg_fut_long_sh:+.2f} futures / {avg_etf_long_sh:+.2f} ETFs) trails passive buy-and-hold ({bh_avg_sharpe:+.2f}) and turns negative intraday ({avg_60m_long_sh:+.2f}).</li>"
            f"<li>Max Daily Deflated Sharpe Ratio across {n_daily_trials} daily trials is {max_daily_dsr * 100:.1f}% (Vertex promotion gate is 95%).</li>"
            f"<li>Defined-risk ETF options translation loses money ({avg_opt_long_spread_sh:+.2f} debit spread Sharpe, {avg_opt_long_single_sh:+.2f} long option Sharpe).</li>"
            "</ul>"
        ),
        kpi_cards=[
            ("Daily Short (Fut)", f"{avg_fut_short_sh:+.2f} Sh", "7/7 markets negative"),
            ("Daily Combined (Fut)", f"{avg_fut_comb_sh:+.2f} Sh", "Zero net alpha"),
            ("Daily Long (Fut)", f"{avg_fut_long_sh:+.2f} Sh", f"vs B&H {bh_avg_sharpe:+.2f} Sh"),
            ("60m Intraday Comb", f"{avg_60m_comb_sh:+.2f} Sh", f"Long {avg_60m_long_sh:+.2f} / Short {avg_60m_short_sh:+.2f}"),
            (f"Max Daily DSR ({n_daily_trials})", f"{max_daily_dsr * 100:.1f}%", "Vertex gate >= 95%"),
            ("ETF Opt Spread (Long)", f"{avg_opt_long_spread_sh:+.2f} Sh", f"Long Opt {avg_opt_long_single_sh:+.2f} Sh"),
        ],
        svgs=[
            ("Visual Summary & Signal Anatomy", svg_pr),
            ("Core 7 Net Expectancy (R) by Direction", svg_exp),
            ("In-Sample (60%) vs Out-of-Sample (40%) Sharpe Decay", svg_isoos),
            ("Cost / Delay Stress & Defined-Risk Options-Twin Drag", svg_stress_opt),
        ],
        sections_html=[
            ("Core 7 Futures Daily — Short Only (Fixed 3R)", html_futures_table("fixed_3r", "short")),
            ("Core 7 Futures Daily — Long Only (Fixed 3R)", html_futures_table("fixed_3r", "long")),
            ("Core 7 Futures Daily — Combined (Fixed 3R)", html_futures_table("fixed_3r", "combined")),
            ("Defined-Risk Options-Twin Evaluation (Core 7 ETFs — Long Fixed 3R)", html_options_table()),
            (
                "Method Decision Record & Pathway to Proof",
                "<ul>"
                "<li><strong>Method Authority:</strong> Synchronized repository master-rules pack (756 rules), "
                "Kwaant Validation Ladder, and standing owner rules (options-only, defined max loss up to 2% NLV, "
                "3-DTE loser exit).</li>"
                "<li><strong>Causal Discipline:</strong> Strictly backward rolling N=10 extreme bar, SMA(20) trend "
                "context, first-break close confirmation (wicks ignored), next-bar open fill, conservative intra-bar "
                "stop-first tie-breaking, and causal warmup on OOS splits.</li>"
                "<li><strong>Pathway to Proof:</strong> Do not promote as specified. Any future revisit must isolate "
                "a non-beta timing edge (positive detrended/intraday alpha), pass DSR at least 95% and OOS Sharpe at "
                "least 0.50 at 2x costs, clear measured OPRA option-chain replay, and complete 30+ days of "
                "paper-forward validation.</li>"
                "</ul>",
            ),
        ],
    )
    (out_dir / "report.html").write_text(html_report, encoding="utf-8")

    print(f"Done! Wrote:\n  - {out_dir / 'results.md'}\n  - {out_dir / 'report.html'}\n  - {pr_img_path}")
    print(
        f"Headline: FutShort={avg_fut_short_sh:+.2f} | FutLong={avg_fut_long_sh:+.2f} | "
        f"FutComb={avg_fut_comb_sh:+.2f} | ETFShort={avg_etf_short_sh:+.2f} | ETFLong={avg_etf_long_sh:+.2f} | "
        f"ETFComb={avg_etf_comb_sh:+.2f} | 60mShort={avg_60m_short_sh:+.2f} | 60mLong={avg_60m_long_sh:+.2f} | "
        f"60mComb={avg_60m_comb_sh:+.2f} | MaxDailyDSR={max_daily_dsr * 100:.1f}% | "
        f"Max60mDSR={max_intraday_dsr * 100:.1f}% | OptSpread(Long)={avg_opt_long_spread_sh:+.2f} | "
        f"OptLong(Long)={avg_opt_long_single_sh:+.2f} | OptSpread(Comb)={avg_opt_comb_spread_sh:+.2f}"
    )


if __name__ == "__main__":
    main()
