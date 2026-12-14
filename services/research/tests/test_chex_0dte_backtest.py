"""Deterministic offline unit tests for the 3:05 PM 0DTE CHEX backtest engine."""
from __future__ import annotations

import math
from dataclasses import replace

import pytest

from strategies.chex_0dte_backtest import (
    MINUTES_PER_YEAR,
    SessionSnapshot,
    StrikeQuote,
    StudyConfig,
    bs_charm_per_day,
    bs_gamma,
    bs_price,
    compute_strike_exposures,
    evaluate_gates,
    evaluate_session_structures,
    expected_move_55m,
    filter_sessions_zero_lookahead,
    leg_half_spread,
    mcnemar_exact_p,
    qd_years_to_1700_et,
    run_study,
    select_chex_walls,
)


def _make_chain(
    spot: float,
    step: float = 5.0,
    iv: float = 0.16,
    wall_dn: float = 5985.0,
    wall_up: float = 6015.0,
    wall_size: int = 8000,
    base_size: int = 300,
    missing_strike: float | None = None,
) -> tuple[StrikeQuote, ...]:
    rows: list[StrikeQuote] = []
    lo = int((spot - 60.0) // step) * step
    hi = int((spot + 60.0) // step) * step
    k = lo
    while k <= hi + 1e-9:
        if missing_strike is not None and abs(k - missing_strike) < 1e-9:
            k += step
            continue
        c_oi = wall_size if abs(k - wall_up) < 1e-9 else (base_size if k > spot else base_size // 5)
        p_oi = wall_size if abs(k - wall_dn) < 1e-9 else (base_size if k < spot else base_size // 5)
        c_vol = int(c_oi * 1.5)
        p_vol = int(p_oi * 1.5)
        rows.append(
            StrikeQuote(
                strike=round(k, 2),
                call_iv=iv,
                put_iv=iv * 1.05,
                call_oi=c_oi,
                put_oi=p_oi,
                call_vol=c_vol,
                put_vol=p_vol,
            )
        )
        k += step
    return tuple(rows)


def _make_session(
    day: str,
    spot_1505: float = 6000.0,
    spot_1545: float = 6002.0,
    spot_1600: float = 6001.0,
    wall_dn: float = 5985.0,
    wall_up: float = 6015.0,
    wall_size: int = 8000,
    iv_1505: float = 0.18,
    iv_1545: float = 0.14,
    symbol: str = "SPX",
    step: float = 5.0,
    high_1506_1545: float | None = None,
    low_1506_1545: float | None = None,
    missing_strike_1505: float | None = None,
) -> SessionSnapshot:
    return SessionSnapshot(
        symbol=symbol,  # type: ignore[arg-type]
        day=day,
        spot_1505=spot_1505,
        spot_1545=spot_1545,
        spot_1600=spot_1600,
        atm_iv_1505=iv_1505,
        chain_1505=_make_chain(
            spot_1505,
            step=step,
            iv=iv_1505,
            wall_dn=wall_dn,
            wall_up=wall_up,
            wall_size=wall_size,
            missing_strike=missing_strike_1505,
        ),
        chain_1545=_make_chain(
            spot_1545,
            step=step,
            iv=iv_1545,
            wall_dn=wall_dn,
            wall_up=wall_up,
            wall_size=wall_size,
        ),
        high_1506_1545=high_1506_1545 if high_1506_1545 is not None else max(spot_1505, spot_1545),
        low_1506_1545=low_1506_1545 if low_1506_1545 is not None else min(spot_1505, spot_1545),
        high_1506_1600=high_1506_1545 if high_1506_1545 is not None else max(spot_1505, spot_1545, spot_1600),
        low_1506_1600=low_1506_1545 if low_1506_1545 is not None else min(spot_1505, spot_1545, spot_1600),
    )


def test_bs_parity_charm_signs_and_invalid_inputs() -> None:
    t = 55.0 / MINUTES_PER_YEAR
    s, k_up, k_dn, iv = 6000.0, 6015.0, 5985.0, 0.18
    # Put-call parity at r=q=0: C - P == S - K
    c = bs_price(s, k_up, iv, t, "CALL")
    p = bs_price(s, k_up, iv, t, "PUT")
    assert math.isclose(c - p, s - k_up, abs_tol=1e-9)
    # Charm per day: negative for OTM call (K > S, d2 < 0), positive for OTM put (K < S, d2 > 0)
    assert bs_charm_per_day(s, k_up, iv, t) < 0.0
    assert bs_charm_per_day(s, k_dn, iv, t) > 0.0
    assert bs_gamma(s, k_up, iv, t) > 0.0
    # Invalid inputs raise ValueError
    for bad in (0.0, -1.0, float("nan"), float("inf")):
        with pytest.raises(ValueError):
            bs_charm_per_day(bad, k_up, iv, t)
        with pytest.raises(ValueError):
            bs_price(s, k_up, bad, t, "CALL")


def test_qd_clock_handles_edt_and_est_identically() -> None:
    # Both EDT (2026-10-15) and EST (2026-12-11) yield exact 115m at 15:05 and 75m at 15:45
    assert math.isclose(qd_years_to_1700_et("2026-10-15", "15:05"), 115.0 / MINUTES_PER_YEAR, rel_tol=1e-12)
    assert math.isclose(qd_years_to_1700_et("2026-12-11", "15:05"), 115.0 / MINUTES_PER_YEAR, rel_tol=1e-12)
    assert math.isclose(qd_years_to_1700_et("2026-10-15", "15:45"), 75.0 / MINUTES_PER_YEAR, rel_tol=1e-12)
    assert math.isclose(qd_years_to_1700_et("2026-12-11", "15:45"), 75.0 / MINUTES_PER_YEAR, rel_tol=1e-12)
    with pytest.raises(ValueError):
        qd_years_to_1700_et("2026-12-11", "17:05")


def test_wing_opposing_vs_vertex_dealer_sign_proof() -> None:
    """Proves wing_opposing finds opposing walls while Vertex (+C/-P) is negative on both OTM wings."""
    chain = _make_chain(6000.0, wall_dn=5985.0, wall_up=6015.0, wall_size=9000)
    t = 55.0 / MINUTES_PER_YEAR
    em = expected_move_55m(6000.0, 0.18)

    wing_exp = compute_strike_exposures(chain, 6000.0, t, "combined", "wing_opposing")
    wing_walls = select_chex_walls(wing_exp, 6000.0, em, 5.0)
    assert wing_walls.qualifies_base is True
    assert wing_walls.k_dn == 5985.0
    assert wing_walls.k_up == 6015.0
    assert wing_walls.chex_dn < 0.0 and wing_walls.chex_up > 0.0

    vertex_exp = compute_strike_exposures(chain, 6000.0, t, "combined", "vertex_dealer")
    # Above spot (calls > puts, d2 < 0) -> negative; below spot (puts > calls, d2 > 0) -> ALSO negative
    up_chex = [e.chex for e in vertex_exp if e.strike == 6015.0][0]
    dn_chex = [e.chex for e in vertex_exp if e.strike == 5985.0][0]
    assert up_chex < 0.0 and dn_chex < 0.0
    vertex_walls = select_chex_walls(vertex_exp, 6000.0, em, 5.0)
    assert vertex_walls.qualifies_base is False
    assert vertex_walls.reason == "missing_opposing_wall"


def test_qqq_rejects_1600_cash_settlement_exit() -> None:
    sess = _make_session("2026-10-15", spot_1505=500.0, spot_1545=500.2, spot_1600=500.1, wall_dn=498.0, wall_up=502.0, symbol="QQQ", step=1.0)
    cfg = StudyConfig(symbol="QQQ", wing_width=2.0, strike_step=1.0, exit_mode="1600_et")
    with pytest.raises(ValueError, match="QQQ"):
        evaluate_session_structures(sess, cfg)


def test_cost_monotonicity_sizing_cap_and_missing_iv_exclusion() -> None:
    sess = _make_session("2026-10-15", spot_1505=6000.0, spot_1545=6001.0, spot_1600=6000.5, wall_dn=5990.0, wall_up=6010.0)
    pnls = []
    for lvl in ("0x", "1x", "2x"):
        cfg = StudyConfig(symbol="SPX", wing_width=10.0, strike_step=5.0, cost_level=lvl)  # type: ignore[arg-type]
        ev = evaluate_session_structures(sess, cfg)
        tr = ev.trades["cand1_chex_ic"]
        assert not tr.skipped
        assert tr.contracts >= 1
        assert tr.max_loss_per_spread * tr.contracts <= cfg.reference_nlv * cfg.max_loss_pct_nlv + 1e-6
        pnls.append(tr.pnl_per_spread)
    assert pnls[0] > pnls[1] > pnls[2]

    # Missing protective long wing IV (5980.0) excludes trade cleanly (never ATM IV fallback)
    sess_missing = _make_session(
        "2026-10-15", spot_1505=6000.0, spot_1545=6001.0, wall_dn=5990.0, wall_up=6010.0, missing_strike_1505=5980.0
    )
    ev_m = evaluate_session_structures(sess_missing, StudyConfig(symbol="SPX", wing_width=10.0, strike_step=5.0))
    assert ev_m.trades["cand1_chex_ic"].skipped is True
    assert ev_m.trades["cand1_chex_ic"].skip_reason == "missing_iv"

    # Near-zero 15:05 chain IV leaves the credit at or below entry fees: the trade is excluded.
    sess_flat = _make_session("2026-10-15", spot_1505=6000.0, wall_dn=5990.0, wall_up=6010.0)
    sess_flat = replace(sess_flat, chain_1505=_make_chain(6000.0, iv=0.01, wall_dn=5990.0, wall_up=6010.0))
    ev_f = evaluate_session_structures(sess_flat, StudyConfig(symbol="SPX", wing_width=10.0, strike_step=5.0))
    assert ev_f.trades["cand1_chex_ic"].skipped is True
    assert ev_f.trades["cand1_chex_ic"].skip_reason == "non_positive_credit"


def test_spx_tick_minimum_and_breached_exit_widening() -> None:
    assert leg_half_spread("SPX", 1.50, is_exit=False, breached_or_near=False, cost_level="1x") == 0.05
    assert leg_half_spread("SPX", 4.00, is_exit=False, breached_or_near=False, cost_level="1x") == 0.10
    assert math.isclose(
        leg_half_spread("SPX", 4.00, is_exit=True, breached_or_near=True, cost_level="1x"), 0.15, abs_tol=1e-9
    )
    assert leg_half_spread("SPX", 4.00, is_exit=False, breached_or_near=False, cost_level="0x") == 0.0


def test_zero_lookahead_concentration_filter_and_path_breach_tracking() -> None:
    cfg = StudyConfig(symbol="SPX", wing_width=10.0, strike_step=5.0, bootstrap_iters=200)
    # IS has low wall_size (2000) and medium (6000); OOS has huge (20000) and tiny (500).
    # IS median must not shift when OOS changes.
    is_sessions = [
        _make_session(f"2026-08-{10+i:02d}", wall_dn=5990.0, wall_up=6010.0, wall_size=2000 if i < 3 else 6000)
        for i in range(6)
    ]
    oos_sessions = [
        _make_session(
            f"2026-09-{10+i:02d}",
            wall_dn=5990.0,
            wall_up=6010.0,
            wall_size=20000 if i < 4 else 500,
            high_1506_1545=6015.0 if i == 0 else 6002.0,  # breaches upper wall intraday yet closes inside!
            spot_1545=6001.0,
        )
        for i in range(6)
    ]
    is_evals = [evaluate_session_structures(s, cfg) for s in is_sessions]
    oos_evals = [evaluate_session_structures(s, cfg) for s in oos_sessions]
    is_f1, oos_f1, tau1 = filter_sessions_zero_lookahead(is_evals, oos_evals, "top50")
    # Perturb OOS completely -> tau1 must remain bit-identical (zero lookahead!)
    oos_evals_alt = [evaluate_session_structures(_make_session(f"2026-09-{20+i:02d}", wall_size=90000), cfg) for i in range(6)]
    _, _, tau2 = filter_sessions_zero_lookahead(is_evals, oos_evals_alt, "top50")
    assert tau1 == tau2
    assert len(is_f1) >= 3
    assert len(oos_f1) == 4  # the 4 high-concentration OOS days pass, 2 low days dropped
    assert oos_f1[0].trades["cand1_chex_ic"].breached_intraday is True
    assert oos_f1[0].trades["cand1_chex_ic"].contained_exit is True


def test_run_study_deterministic_bootstrap_and_gate_verdict() -> None:
    cfg = StudyConfig(symbol="SPX", wing_width=10.0, strike_step=5.0, bootstrap_iters=300, bootstrap_seed=42)
    # Build 12 sessions where CHEX walls are asymmetric (5990 / 6015) and spot moves slightly inside
    sessions = [
        _make_session(
            f"2026-10-{10+i:02d}",
            spot_1505=6000.0,
            spot_1545=6002.0 if i % 4 != 0 else 6018.0,  # occasional breach
            spot_1600=6001.0,
            wall_dn=5990.0,
            wall_up=6010.0,
            wall_size=6000 if i % 2 == 0 else 12000,
        )
        for i in range(12)
    ]
    r1 = run_study(sessions, is_count=6, config=cfg, filter_mode="top50")
    r2 = run_study(sessions, is_count=6, config=cfg, filter_mode="top50")
    assert r1["oos_summaries"]["cand1_chex_ic"] == r2["oos_summaries"]["cand1_chex_ic"]
    # Identical sessions give zero alpha over Control A, so G2 fails and the verdict is NO-GO.
    assert r1["gates"].verdict == "NO-GO"
    # Matched 2-leg control always has 2 legs
    assert r1["oos_evals_filtered"][0].trades["cand2a_defended_spread"].legs == 2
    assert r1["oos_evals_filtered"][0].trades["ctrl_a2_centered_spread"].legs == 2
    assert r1["oos_evals_filtered"][0].trades["cand2a_defended_spread"].side == r1["oos_evals_filtered"][0].trades["ctrl_a2_centered_spread"].side


def test_mcnemar_and_strict_no_go_on_any_gate_failure() -> None:
    assert math.isclose(mcnemar_exact_p(0, 0), 1.0)
    assert mcnemar_exact_p(10, 0) < 0.005
    cfg = StudyConfig(symbol="SPX", wing_width=10.0, strike_step=5.0)
    # Construct a summary that passes G1, G2, G4, G5 but fails G3 (2x stress <= 0) -> must be NO-GO
    sess = [_make_session(f"2026-10-{10+i:02d}", wall_dn=5990.0, wall_up=6010.0, spot_1545=6000.0) for i in range(10)]
    res = run_study(sess, is_count=5, config=replace(cfg, bootstrap_iters=200), filter_mode="all")
    oos_pos = replace(res["oos_summaries"]["cand1_chex_ic"], mean_pnl_sized=50.0, ci_low_sized=10.0, worst_loss_sized=-200.0, max_dd_sized=200.0, n_traded=5)
    is_pos = replace(oos_pos)
    stress_neg = replace(oos_pos, mean_pnl_sized=-5.0)
    paired_ok = {
        k: replace(res["paired_4leg"][k], ev_diff_sized=20.0, ci_low_diff=5.0)
        for k in ("ctrl_a_centered_ic", "ctrl_b_iv_ic", "ctrl_c_gex_ic")
    }
    g = evaluate_gates(oos_pos, is_pos, paired_ok, stress_neg, {"oi": 30.0, "volume": 25.0, "combined": 50.0}, cfg)
    assert g.g1_positive_ev_ci is True
    assert g.g2_alpha_over_controls is True
    assert g.g3_cost_2x_survival is False
    assert g.verdict == "NO-GO"


def test_fetcher_cache_quota_guard_and_bar_parsing(tmp_path) -> None:
    import importlib.util
    from pathlib import Path

    repo_root = Path(__file__).resolve().parents[3]
    spec = importlib.util.spec_from_file_location(
        "chex_fetch_and_run", repo_root / "research/backtests/chex-0dte/fetch_and_run.py"
    )
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    # Repo-outside guard rejects paths inside repo and accepts tmp_path
    with pytest.raises(ValueError):
        mod.ensure_outside_repo(repo_root / "private_leak.sqlite", repo_root)
    mod.ensure_outside_repo(tmp_path / "cache.sqlite", repo_root)

    # SQLite cache round-trip
    cache = mod.SnapshotCache(tmp_path / "cache.sqlite")
    try:
        assert cache.get_snapshot("SPX", "2026-10-15", "ts_1505") is None
        cache.put_snapshot("SPX", "2026-10-15", "ts_1505", {"stockPrice": 7000.0, "data": {}})
        assert cache.get_snapshot("SPX", "2026-10-15", "ts_1505")["stockPrice"] == 7000.0
    finally:
        cache.close()

    # Falling-counter quota guard ignores constant stuck "19" and sleeps only when falling < 60
    sleeps: list[float] = []
    fetcher = mod.QuantDataFetcher(api_key="secret-test-key", min_interval=0.0, sleep_fn=sleeps.append)
    fetcher._handle_quota_headers("19", "55")
    fetcher._handle_quota_headers("19", "55")
    assert sleeps == []  # constant stuck 19 must not stall
    fetcher._handle_quota_headers("50", "12")
    fetcher._handle_quota_headers("49", "12")
    assert sleeps == [12.0]  # falling below 60 triggers reset sleep

    # 0DTE chain extraction with mismatched strike key formatting ("6000" vs "6000.0")
    spot, chain = mod._extract_0dte_chain(
        {"stockPrice": 6000.0, "data": {"2026-10-15": {"6000.0": {"CALL": {"iv": 15.0}, "PUT": {"iv": 16.0}}}}},
        "2026-10-15",
        {"data": {"2026-10-15": {"6000": {"callValue": 100.0, "putValue": 200.0}}}},
        {"data": {"2026-10-15": {"6000.0": {"callValue": 500.0, "putValue": 700.0}}}},
    )
    assert spot == 6000.0 and len(chain) == 1
    assert chain[0].call_oi == 100 and chain[0].put_vol == 700
    assert math.isclose(chain[0].call_iv or 0.0, 0.15)

    # 1m bar summary across 15:06-15:45 and 15:59-16:00 ET
    from datetime import datetime
    from zoneinfo import ZoneInfo

    ny = ZoneInfo("America/New_York")
    t_1510 = str(int(datetime(2026, 10, 15, 15, 10, tzinfo=ny).timestamp() * 1000))
    t_1600 = str(int(datetime(2026, 10, 15, 16, 0, tzinfo=ny).timestamp() * 1000))
    s1600, h45, l45, h60, l60 = mod._summarize_1m_bars(
        "2026-10-15",
        {
            t_1510: {"highPrice": 6012.0, "lowPrice": 5994.0, "closePrice": 6005.0},
            t_1600: {"highPrice": 6008.0, "lowPrice": 5990.0, "closePrice": 6001.5},
        },
    )
    assert s1600 == 6001.5 and h45 == 6012.0 and l45 == 5994.0 and h60 == 6012.0 and l60 == 5990.0


def test_build_report_renders_charts_and_markdown(tmp_path) -> None:
    import importlib.util
    from pathlib import Path

    repo_root = Path(__file__).resolve().parents[3]
    spec = importlib.util.spec_from_file_location(
        "chex_build_report", repo_root / "research/backtests/chex-0dte/build_report.py"
    )
    assert spec is not None and spec.loader is not None
    bmod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bmod)

    spec_f = importlib.util.spec_from_file_location(
        "chex_fetch_and_run2", repo_root / "research/backtests/chex-0dte/fetch_and_run.py"
    )
    assert spec_f is not None and spec_f.loader is not None
    fmod = importlib.util.module_from_spec(spec_f)
    spec_f.loader.exec_module(fmod)

    sessions = [
        _make_session(
            f"2026-10-{10+i:02d}",
            spot_1505=6000.0,
            spot_1545=6001.0,
            spot_1600=6000.5,
            wall_dn=5990.0,
            wall_up=6010.0,
            wall_size=6000 + i * 500,
        )
        for i in range(10)
    ]
    arm = fmod.analyze_symbol("SPX", sessions, [])
    md_path = bmod.build_charts_and_markdown({"generated_at": "2026-12-12T00:00:00Z", "arms": {"SPX": arm}}, tmp_path)
    assert md_path.exists()
    md_text = md_path.read_text(encoding="utf-8")
    assert "3:05 PM 0DTE Charm Exposure" in md_text
    for fn in ("chart-containment.svg", "chart-ev-vs-controls.svg", "chart-sensitivity.svg", "chart-equity.svg", "chart-tail-dist.svg"):
        assert (tmp_path / fn).exists()
        assert "<svg" in (tmp_path / fn).read_text(encoding="utf-8")
