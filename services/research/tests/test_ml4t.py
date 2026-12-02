"""ML4T stats backend (empyrical-reloaded 0.7.3 + alphalens-reloaded 0.5.1) parity and signal IC tests.

These tests need empyrical-reloaded==0.7.3 and alphalens-reloaded==0.5.1
(lock: requirements-ml4t-linux-py312.lock). Without them the file skips, except
when VERTEX_REQUIRE_ML4T=1 (the ml4t run of scripts/ci/research-python.sh),
where missing or wrong packages fail instead of skipping.

Every test runs offline with network sockets blocked. No Yahoo, FRED,
Fama-French, broker, model or plotting access is used.
"""
from __future__ import annotations

import csv
import json
import math
import os
import random
import socket
from datetime import date, timedelta
from pathlib import Path

import pytest

import indicators
from analytics import __main__ as cli
from analytics import ml4t_backend
from analytics.ml4t_backend import Ml4tSeriesAnalytics, Ml4tSignalEvaluation
from analytics.report import CORE7, build_report, render_html
from nautilus_backtest import engine as nautilus_engine
from quantlab import engine as quantlab_engine
from strategies.rvol_intraday import spearman

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def _require_ml4t() -> None:
    if os.environ.get("VERTEX_REQUIRE_ML4T") == "1":
        ml4t_backend.require()  # the ml4t CI run fails here instead of skipping
        return
    try:
        ml4t_backend.require()
    except ml4t_backend.Ml4tUnavailable:
        pytest.skip(
            "ml4t-stats optional backend not installed (set VERTEX_REQUIRE_ML4T=1 to require)",
            allow_module_level=True,
        )


_require_ml4t()


@pytest.fixture(autouse=True)
def _block_network(monkeypatch):
    """Fail immediately if empyrical, alphalens or any helper tries to open a socket."""

    def denied(*args, **kwargs):
        raise AssertionError(f"network call is forbidden in offline ml4t tests: {args!r}")

    monkeypatch.setattr(socket, "socket", denied)
    monkeypatch.setattr(socket, "create_connection", denied)


def business_days(n: int, start: date = date(2020, 1, 2)) -> list[str]:
    out: list[str] = []
    day = start
    while len(out) < n:
        if day.weekday() < 5:
            out.append(day.isoformat())
        day += timedelta(days=1)
    return out


def closes(n: int, *, seed: int = 7, step: float = 0.02) -> list[float]:
    rng = random.Random(seed)
    price = 100.0
    out = [price]
    for _ in range(1, n):
        price *= max(0.5, 1.0 + rng.uniform(-step, step))
        out.append(price)
    return out


# --- SeriesAnalytics & gs-quant / indicator kernel parity -----------------------------------------


def test_ml4t_matches_vertex_kernels_and_gs_quant_reference_fixture():
    ind_ref = json.loads((FIXTURES / "indicator-reference.json").read_text())
    gs_ref = json.loads((FIXTURES / "gs-quant-reference.json").read_text())["expected"]
    ref_closes = ind_ref["bars"]["close"]
    days = business_days(len(ref_closes), date(2024, 1, 1))

    ml4t = Ml4tSeriesAnalytics()
    assert ml4t.engine_id == "ml4t-empyrical-0.7.3-alphalens-0.5.1"

    for window in (5, 20):
        vol = ml4t.realized_volatility(days, ref_closes, window)
        z = ml4t.zscore(days, ref_closes, window)
        assert vol[:window] == [None] * window
        assert z[: window - 1] == [None] * (window - 1)
        for ours, kernel, gs in (
            (vol, indicators.realized_volatility(ref_closes, window), gs_ref[f"realized_vol_{window}"]),
            (z, indicators.zscore(ref_closes, window), gs_ref[f"zscore_{window}"]),
        ):
            for a, b, c in zip(ours, kernel, gs, strict=True):
                assert (a is None) == (b is None) == (c is None)
                if a is not None:
                    assert math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12)
                    assert math.isclose(a, c, rel_tol=1e-9, abs_tol=1e-12)


def test_ml4t_beta_correlation_drawdown_and_ewvol_against_brute_force():
    import empyrical.stats as ep_stats
    import pandas as pd

    days = business_days(300)
    bench = closes(300, seed=5)
    rng = random.Random(9)
    asset = [100.0]
    for index in range(1, 300):
        asset.append(asset[-1] * (1.0 + 1.5 * (bench[index] / bench[index - 1] - 1.0) + rng.uniform(-0.002, 0.002)))
    bench_days = [day for index, day in enumerate(days) if index % 10]
    bench_values = [value for index, value in enumerate(bench) if index % 10]

    ml4t = Ml4tSeriesAnalytics()
    beta = ml4t.beta(days, asset, bench_days, bench_values, 60)
    corr = ml4t.correlation(days, asset, bench_days, bench_values, 60)
    assert all(beta[index] is None for index in range(0, 300, 10))
    common = [index for index in range(300) if index % 10]
    position = {index: k for k, index in enumerate(common)}
    assert all(beta[index] is None and corr[index] is None for index in common[:60])
    for index in common[60:]:
        k = position[index]
        window = common[k - 59 : k + 1]
        ra = [asset[i] / asset[common[position[i] - 1]] - 1.0 for i in window]
        rb = [bench[i] / bench[common[position[i] - 1]] - 1.0 for i in window]
        ma, mb = sum(ra) / 60, sum(rb) / 60
        cov = sum((a - ma) * (b - mb) for a, b in zip(ra, rb)) / 59
        var_a = sum((a - ma) ** 2 for a in ra) / 59
        var_b = sum((b - mb) ** 2 for b in rb) / 59
        assert math.isclose(beta[index], cov / var_b, rel_tol=1e-9)
        assert math.isclose(corr[index], cov / math.sqrt(var_a * var_b), rel_tol=1e-9)
    assert 1.3 < beta[-1] < 1.7 and corr[-1] > 0.9

    # Full-history max drawdown equals empyrical.max_drawdown and brute force.
    drawdown = ml4t.max_drawdown(days, asset, None)
    peak, worst = asset[0], 0.0
    for index, value in enumerate(asset):
        peak = max(peak, value)
        worst = min(worst, value / peak - 1.0)
        assert math.isclose(drawdown[index], worst, abs_tol=1e-12)
    rets = pd.Series([asset[i] / asset[i - 1] - 1.0 for i in range(1, len(asset))])
    assert math.isclose(drawdown[-1], float(ep_stats.max_drawdown(rets)), abs_tol=1e-12)

    # Windowed max drawdown obeys SeriesAnalytics (gs-quant convention).
    window_dd = ml4t.max_drawdown(days, asset, 20)
    assert window_dd[:19] == [None] * 19
    falls = [asset[i] / max(asset[max(0, i - 19) : i + 1]) - 1.0 for i in range(300)]
    for index in range(19, 300):
        assert math.isclose(window_dd[index], min(falls[index - 19 : index + 1]), abs_tol=1e-12)

    # empyrical.roll_max_drawdown single-window parity check against brute force.
    roll_dd = ep_stats.roll_max_drawdown(rets, 20)
    for end_idx in range(19, len(rets)):
        sub = [1.0]
        for r in rets.iloc[end_idx - 19 : end_idx + 1]:
            sub.append(sub[-1] * (1.0 + r))
        p, w_dd = sub[0], 0.0
        for v in sub:
            p = max(p, v)
            w_dd = min(w_dd, v / p - 1.0)
        assert math.isclose(float(roll_dd.loc[end_idx]), w_dd, abs_tol=1e-12)

    # Exponential volatility matches independent pure-Python EWMA variance recursion (adjust=False, bias-corrected).
    ewvol = ml4t.exponential_volatility(days, asset, 0.94)
    assert ewvol[:2] == [None, None]
    alpha = 0.06
    ret_list = [asset[i] / asset[i - 1] - 1.0 for i in range(1, len(asset))]
    mean_ew = ret_list[0]
    var_ew = 0.0
    sum_w = 1.0
    sum_w2 = 1.0
    for idx in range(1, len(ret_list)):
        # pandas ewm(alpha=a, adjust=False) weights: w_0=(1-a)^k, w_j=a*(1-a)^(k-j) for j>=1
        r = ret_list[idx]
        delta = r - mean_ew
        mean_ew = (1.0 - alpha) * mean_ew + alpha * r
        var_ew = (1.0 - alpha) * (var_ew + alpha * delta * delta)
        sum_w2 = ((1.0 - alpha) ** 2) * sum_w2 + alpha * alpha
        bias_corr = (sum_w * sum_w) / (sum_w * sum_w - sum_w2)
        expected_val = math.sqrt(var_ew * bias_corr) * 100.0 * math.sqrt(252)
        assert math.isclose(ewvol[idx + 1], expected_val, rel_tol=1e-12)


def test_ml4t_short_flat_and_invalid_inputs():
    ml4t = Ml4tSeriesAnalytics()
    for n in range(0, 21):
        days, data = business_days(n), closes(n) if n else []
        assert ml4t.realized_volatility(days, data, 20) == [None] * n
        assert ml4t.zscore(days, data, 21) == [None] * n
        assert ml4t.max_drawdown(days, data, 21) == [None] * n
        assert ml4t.beta(days, data, days, data, 20) == [None] * n
        assert ml4t.correlation(days, data, days, data, 20) == [None] * n
        if n < 3:
            assert ml4t.exponential_volatility(days, data, 0.94) == [None] * n
    assert ml4t.max_drawdown([], [], None) == []
    assert ml4t.max_drawdown(["2024-01-02"], [100.0], None) == [0.0]

    # Exact flat windows return None for zscore, beta (flat bench) and correlation (flat bench or own).
    flat_tail = closes(80, step=0.2)[:40] + [123.456] * 40
    days80 = business_days(80)
    z = ml4t.zscore(days80, flat_tail, 20)
    assert all(v is None for v in z[59:]) and all(v is not None for v in z[19:40])
    flat_series = [100.0] * 40
    days40 = business_days(40)
    assert all(v is None for v in ml4t.beta(days40, closes(40), days40, flat_series, 10))
    assert all(v is None for v in ml4t.correlation(days40, closes(40), days40, flat_series, 10))
    assert all(v is None for v in ml4t.correlation(days40, flat_series, days40, closes(40), 10))
    # Flat own series against non-flat benchmark has well-defined beta == 0.0.
    flat_own_beta = ml4t.beta(days40, flat_series, days40, closes(40), 10)
    assert flat_own_beta[:10] == [None] * 10
    assert all(math.isclose(v, 0.0, abs_tol=1e-12) for v in flat_own_beta[10:])


@pytest.mark.parametrize(
    ("call", "message"),
    [
        (lambda a: a.realized_volatility(["2020-01-02", "2020-01-01"], [1.0, 2.0], 2), "strictly increasing"),
        (lambda a: a.realized_volatility(["2020-01-01", "2020-01-02"], [1.0, -2.0], 2), "positive"),
        (lambda a: a.zscore(["2020-01-01"], [1.0, 2.0], 2), "one value per date"),
        (lambda a: a.zscore(["2020-01-01", "2020-01-02"], [1.0, 2.0], 1), "window"),
        (lambda a: a.zscore(["2020-01-01", "2020-01-02"], [1.0, 2.0], True), "window"),
        (lambda a: a.zscore(["2020-01-01", "2020-01-02"], [1.0, True], 2), "finite numbers"),
        (lambda a: a.zscore(["2020-01-01", "2020-01-02"], [1.0, float("nan")], 2), "finite numbers"),
        (lambda a: a.exponential_volatility(["2020-01-01", "2020-01-02", "2020-01-03"], [1.0, 2.0, 3.0], 1.0), "beta"),
        (lambda a: a.exponential_volatility(["2020-01-01", "2020-01-02", "2020-01-03"], [1.0, 2.0, 3.0], True), "beta"),
        (lambda a: a.performance_summary(["2020-01-01", "2020-01-02"], [1.0, 2.0], risk_free=float("inf")), "risk_free"),
        (lambda a: a.performance_summary(["2020-01-01", "2020-01-02"], [1.0, 2.0], risk_free=True), "risk_free"),
        (
            lambda a: a.performance_summary(
                ["2020-01-01", "2020-01-02"], [1.0, 2.0], benchmark_dates=["2020-01-01"]
            ),
            "together",
        ),
        (
            lambda a: a.performance_summary(
                ["2020-01-01"], [100.0], benchmark_dates=["2020-01-01"], benchmark_closes=[-5.0]
            ),
            "positive",
        ),
    ],
)
def test_ml4t_series_validation(call, message):
    with pytest.raises((TypeError, ValueError), match=message):
        call(Ml4tSeriesAnalytics())


# --- empyrical-reloaded performance statistics parity against Vertex engines ----------------------


def test_performance_summary_matches_quantlab_and_nautilus_metrics():
    days = business_days(300)
    asset = closes(300, seed=13, step=0.015)
    bench = closes(300, seed=17, step=0.012)
    returns = [asset[i] / asset[i - 1] - 1.0 for i in range(1, len(asset))]

    ml4t = Ml4tSeriesAnalytics()
    summary = ml4t.performance_summary(days, asset, benchmark_dates=days, benchmark_closes=bench, risk_free=0.0)
    assert summary["research_only"] is True
    assert summary["engine"] == ml4t.engine_id
    json.dumps(summary)

    ql = quantlab_engine.metrics(returns, [0.0] * len(returns))
    assert math.isclose(summary["total_return"], ql["total_return"], abs_tol=1e-5)
    assert math.isclose(summary["cagr"], ql["cagr"], abs_tol=1e-5)
    assert math.isclose(summary["annual_volatility"], ql["ann_vol"], abs_tol=1e-5)
    assert math.isclose(summary["sharpe"], ql["sharpe"], abs_tol=1e-3)
    assert math.isclose(summary["max_drawdown"], ql["max_drawdown"], abs_tol=1e-5)

    # Sortino parity against nautilus_backtest._ratio_stats with identical 252 annualization.
    years = len(returns) / 252.0
    naut_ratios = nautilus_engine._ratio_stats(asset, years)
    assert math.isclose(summary["sharpe"], naut_ratios["sharpe"], rel_tol=1e-12)
    assert math.isclose(summary["sortino"], naut_ratios["sortino"], rel_tol=1e-12)

    # Calmar equals cagr / abs(max_drawdown).
    assert math.isclose(summary["calmar"], summary["cagr"] / abs(summary["max_drawdown"]), rel_tol=1e-12)
    assert summary["omega"] is not None and summary["omega"] > 0
    assert summary["tail_ratio"] is not None and summary["tail_ratio"] > 0
    assert summary["stability"] is not None and 0.0 <= summary["stability"] <= 1.0
    assert summary["alpha"] is not None and summary["beta"] is not None

    # Short series returns None fields cleanly without raising.
    short = ml4t.performance_summary(["2024-01-02"], [100.0])
    assert short["observations"] == 1 and short["sharpe"] is None and short["total_return"] is None


# --- Core 7 report and CLI via SeriesAnalytics port -----------------------------------------------


def test_core7_report_and_cli_work_with_ml4t_backend(tmp_path):
    data_dir = tmp_path / "daily"
    data_dir.mkdir()
    days = business_days(270)
    data = {}
    for idx, (_, future, etf) in enumerate(CORE7[:2]):
        for offset, symbol in enumerate((future, etf)):
            px = closes(270, seed=20 + idx * 5 + offset)
            data[symbol] = (days, px)
            with (data_dir / f"{symbol}.csv").open("w", newline="") as handle:
                writer = csv.writer(handle)
                writer.writerow(["date", "open", "high", "low", "close", "adj_close", "volume"])
                for day, value in zip(days, px):
                    writer.writerow([day, value, value, value, value, value, 1000])

    report = build_report(data, Ml4tSeriesAnalytics())
    assert report["engine"] == "ml4t-empyrical-0.7.3-alphalens-0.5.1"
    assert report["markets"][0]["future"]["vol20"] is not None
    assert report["markets"][1]["future"]["beta60"] is not None
    html = render_html(report)
    assert "ml4t-empyrical-0.7.3-alphalens-0.5.1" in html

    out_html = tmp_path / "core7.html"
    out_json = tmp_path / "core7.json"
    rc = cli.main(["report", "--backend", "ml4t", "--data", str(data_dir), "--out", str(out_html), "--json", str(out_json)])
    assert rc == 0
    assert out_html.exists() and out_json.exists()
    parsed = json.loads(out_json.read_text())
    assert parsed["engine"] == "ml4t-empyrical-0.7.3-alphalens-0.5.1"


# --- alphalens-reloaded SignalEvaluation port -----------------------------------------------------


def _synthetic_universe(n_days: int = 55, n_assets: int = 10, seed: int = 31, drop_holidays: bool = False):
    days = business_days(n_days, date(2024, 1, 2))
    if drop_holidays:
        # Remove two mid-series trading days to mimic NYSE holidays (non-contiguous business calendar).
        days = [d for i, d in enumerate(days) if i not in (12, 29)]
    assets = [f"A{i:02d}" for i in range(n_assets)]
    prices = {symbol: (days, closes(len(days), seed=seed + i, step=0.02)) for i, symbol in enumerate(assets)}
    return days, assets, prices


def test_signal_evaluation_perfect_and_inverted_factor_and_spearman_parity(capsys):
    days, assets, prices = _synthetic_universe(n_days=55, n_assets=10, seed=41, drop_holidays=True)
    # Build a perfect 1-bar forward-return signal (research fixture only) and its negation.
    perfect_factor: dict[str, dict[str, float]] = {}
    inverted_factor: dict[str, dict[str, float]] = {}
    for idx in range(len(days) - 6):
        day = days[idx]
        perfect_factor[day] = {}
        inverted_factor[day] = {}
        for symbol in assets:
            px = prices[symbol][1]
            fwd1 = px[idx + 1] / px[idx] - 1.0
            perfect_factor[day][symbol] = fwd1
            inverted_factor[day][symbol] = -fwd1

    evaluator = Ml4tSignalEvaluation()
    result = evaluator.evaluate_signal(perfect_factor, prices, periods=(1, 5), quantiles=5)
    # alphalens stdout spam must be suppressed.
    captured = capsys.readouterr()
    assert captured.out == ""

    assert result["engine"] == "ml4t-empyrical-0.7.3-alphalens-0.5.1"
    assert result["research_only"] is True
    assert result["periods"] == [1, 5]
    assert result["quantiles"] == 5
    assert result["observations"] == len(perfect_factor) * len(assets)
    assert result["dates"] == sorted(perfect_factor.keys())
    json.dumps(result)

    # Every daily 1-bar IC must be +1.0 and equal Vertex's pure-Python spearman rank correlation.
    for day, ic_1 in zip(result["dates"], result["ic_series"]["1"], strict=True):
        idx = days.index(day)
        fwd1 = [prices[s][1][idx + 1] / prices[s][1][idx] - 1.0 for s in assets]
        fac = [perfect_factor[day][s] for s in assets]
        assert math.isclose(ic_1, 1.0, abs_tol=1e-12)
        assert math.isclose(ic_1, spearman(fac, fwd1), abs_tol=1e-12)

    # 5-bar IC also matches Vertex's spearman on every date.
    for day, ic_5 in zip(result["dates"], result["ic_series"]["5"], strict=True):
        idx = days.index(day)
        fwd5 = [prices[s][1][idx + 5] / prices[s][1][idx] - 1.0 for s in assets]
        fac = [perfect_factor[day][s] for s in assets]
        assert math.isclose(ic_5, spearman(fac, fwd5), abs_tol=1e-12)

    assert math.isclose(result["ic_summary"]["1"]["mean"], 1.0, abs_tol=1e-12)
    assert result["ic_summary"]["1"]["hit_rate"] == 1.0
    assert result["ic_summary"]["1"]["count"] == len(result["dates"])

    # Quantile mean returns are strictly increasing for the perfect 1-bar signal.
    q_rets = [result["quantile_mean_returns"]["1"][str(q)] for q in range(1, 6)]
    assert all(q_rets[i] < q_rets[i + 1] for i in range(4))
    assert all(r is not None and r > 0 for r in result["factor_returns"]["1"])

    # Inverted factor produces -1.0 IC and decreasing quantile mean returns.
    inv = evaluator.evaluate_signal(inverted_factor, prices, periods=(1,), quantiles=5)
    assert math.isclose(inv["ic_summary"]["1"]["mean"], -1.0, abs_tol=1e-12)
    assert inv["ic_summary"]["1"]["hit_rate"] == 0.0
    inv_q = [inv["quantile_mean_returns"]["1"][str(q)] for q in range(1, 6)]
    assert all(inv_q[i] > inv_q[i + 1] for i in range(4))


def test_signal_evaluation_turnover_and_autocorrelation_on_static_factor():
    days, assets, prices = _synthetic_universe(n_days=40, n_assets=10, seed=55)
    # Static cross-sectional ranking: zero turnover and +1.0 rank autocorrelation.
    static_factor = {day: {symbol: float(idx) for idx, symbol in enumerate(assets)} for day in days[:-5]}
    result = Ml4tSignalEvaluation().evaluate_signal(static_factor, prices, periods=(1, 3), quantiles=5)
    for q in range(1, 6):
        assert math.isclose(result["quantile_turnover"][str(q)], 0.0, abs_tol=1e-12)
    assert math.isclose(result["rank_autocorrelation"], 1.0, abs_tol=1e-12)
    # Non-constant IC across dates yields finite t_stat, p_value and IR.
    summary = result["ic_summary"]["1"]
    assert summary["count"] == len(static_factor)
    assert summary["std"] is not None and summary["std"] > 0
    assert summary["ir"] is not None
    assert summary["t_stat"] is not None and summary["p_value"] is not None


def test_signal_evaluation_unsorted_periods_small_universe_constant_ic_and_edge_cases():
    days, assets, prices = _synthetic_universe(n_days=35, n_assets=10, seed=77)
    # 20-day perfect 1-bar signal triggers floating-point constant-IC cancellation if unchecked.
    perfect_20 = {
        days[idx]: {s: prices[s][1][idx + 1] / prices[s][1][idx] - 1.0 for s in assets}
        for idx in range(20)
    }
    evaluator = Ml4tSignalEvaluation()
    # Unsorted periods (10, 1, 5) must normalize to sorted [1, 5, 10] and align every column accurately.
    res = evaluator.evaluate_signal(perfect_20, prices, periods=(10, 1, 5), quantiles=5)
    assert res["periods"] == [1, 5, 10]
    assert math.isclose(res["ic_summary"]["1"]["mean"], 1.0, abs_tol=1e-12)
    assert res["ic_summary"]["1"]["std"] == 0.0
    assert res["ic_summary"]["1"]["ir"] is None
    assert res["ic_summary"]["1"]["t_stat"] is None
    assert res["ic_summary"]["1"]["p_value"] is None
    # Verify 10-bar IC is NOT silently swapped with 1-bar IC.
    assert abs(res["ic_summary"]["10"]["mean"]) < 0.9

    # Small universe (3 assets, 5 quantiles): quantile_mean_returns and quantile_turnover share exact keys "1".."5".
    small_assets = assets[:3]
    small_prices = {s: prices[s] for s in small_assets}
    small_factor = {
        days[idx]: {s: float(rank) for rank, s in enumerate(small_assets)}
        for idx in range(10)
    }
    small_res = evaluator.evaluate_signal(small_factor, small_prices, periods=(1,), quantiles=5)
    assert sorted(small_res["quantile_mean_returns"]["1"].keys()) == ["1", "2", "3", "4", "5"]
    assert sorted(small_res["quantile_turnover"].keys()) == ["1", "2", "3", "4", "5"]
    assert small_res["quantile_mean_returns"]["1"]["2"] is None
    assert small_res["quantile_mean_returns"]["1"]["4"] is None

    # Single-date evaluation returns count == 1 and None dispersion metrics cleanly.
    one_day = {days[0]: {s: prices[s][1][1] / prices[s][1][0] - 1.0 for s in assets}}
    one_res = evaluator.evaluate_signal(one_day, prices, periods=(1,), quantiles=5)
    assert one_res["ic_summary"]["1"]["count"] == 1
    assert one_res["ic_summary"]["1"]["std"] is None
    assert one_res["ic_summary"]["1"]["t_stat"] is None

    # Constant/tied factor produces empty clean factor_data and raises a clear ValueError.
    tied_factor = {days[idx]: {s: 1.0 for s in assets} for idx in range(10)}
    with pytest.raises(ValueError, match="no clean factor observations remain"):
        evaluator.evaluate_signal(tied_factor, prices, periods=(1,), quantiles=5)

    # Duplicate calendar date via distinct ISO strings raises ValueError.
    dup_factor = {
        days[0]: {s: float(i) for i, s in enumerate(assets)},
        days[0].replace("-", ""): {s: float(i) for i, s in enumerate(assets)},
    }
    with pytest.raises(ValueError, match="duplicate factor date"):
        evaluator.evaluate_signal(dup_factor, prices, periods=(1,), quantiles=5)


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"factor": {}, "prices": {"A": (["2024-01-02"], [10.0])}}, "factor must be a non-empty"),
        ({"factor": {"2024-01-02": {"A": 1.0}}, "prices": {}}, "prices must be a non-empty"),
        ({"factor": {"2024-01-02": {"A": 1.0}}, "prices": {"A": (["2024-01-02"], [10.0])}, "periods": ()}, "periods"),
        (
            {"factor": {"2024-01-02": {"A": 1.0}}, "prices": {"A": (["2024-01-02"], [10.0])}, "periods": (True,)},
            "each period",
        ),
        (
            {"factor": {"2024-01-02": {"A": 1.0}}, "prices": {"A": (["2024-01-02"], [10.0])}, "periods": (1, 1)},
            "unique",
        ),
        (
            {"factor": {"2024-01-02": {"A": 1.0}}, "prices": {"A": (["2024-01-02"], [10.0])}, "quantiles": 1},
            "quantiles",
        ),
        (
            {"factor": {"2024-01-02": {"A": 1.0}}, "prices": {"A": (["2024-01-02"], [10.0])}, "quantiles": True},
            "quantiles",
        ),
        (
            {"factor": {"2024-01-02": {"A": True}}, "prices": {"A": (["2024-01-02"], [10.0])}},
            "finite number",
        ),
        (
            {"factor": {"2024-01-02": {"A": 1.0}}, "prices": {"A": (["2024-01-02"], [-5.0])}},
            "positive prices",
        ),
    ],
)
def test_signal_evaluation_validation(kwargs, message):
    with pytest.raises((TypeError, ValueError), match=message):
        Ml4tSignalEvaluation().evaluate_signal(**kwargs)
