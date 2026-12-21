"""Deterministic offline unit and integration tests for SPX 0DTE paper variants and optimizer."""
from __future__ import annotations

from datetime import datetime
import io
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

from vertex_execution.paper_deploy import (
    FOMC_DECISION_DAYS,
    SPX_0DTE_PAPER_ONLY_PLAN_IDS,
    BrokerClientForbiddenError,
    Spx0dteError,
    Spx0dteLedgerStore,
    Spx0dtePaperRunner,
    Spx0dteSessionData,
    Spx0dteVariantSpec,
    default_approved_variants,
    is_fomc_decision_day,
    load_sessions_from_cache_db,
    load_spx_0dte_suite_config,
    run_parallel_optimization_loop,
    run_parallel_variants,
)
from vertex_execution.paper_deploy.calendar import NEW_YORK
from vertex_execution.paper_deploy.cli import main as cli_main
from vertex_execution.paper_deploy.spx_0dte_variants import bs_price, t_years_from_minutes

EXAMPLE_YAML = (
    Path(__file__).resolve().parents[1]
    / "vertex_execution"
    / "paper_deploy"
    / "examples"
    / "spx_0dte_paper_variants.yaml"
)


def _synthetic_chain(spot: float, iv: float = 0.16) -> dict[float, dict[str, tuple[float, float]]]:
    """Build a synthetic 5-pt SPX 0DTE chain with realistic monotone deltas around spot."""
    center = round(spot / 5.0) * 5.0
    out: dict[float, dict[str, tuple[float, float]]] = {}
    for offset in range(-80, 85, 5):
        k = center + float(offset)
        # Approximate 0DTE call/put deltas smoothly across moneyness
        call_d = max(0.02, min(0.98, 0.50 - offset / 60.0))
        put_d = -(1.0 - call_d)
        out[k] = {"CALL": (iv, round(call_d, 4)), "PUT": (iv * 1.03, round(put_d, 4))}
    return out


def _make_session(
    day: str,
    *,
    kind: str,  # "calm", "bull_trend", "bear_trend", "chop", "bull_reversal"
    base_spot: float = 6000.0,
    iv: float = 0.18,
    calm_range_pts: float = 12.0,
) -> Spx0dteSessionData:
    """Create a deterministic full-day (09:30..16:00 ET) 1m bar + chain session."""
    bars: list[tuple[int, float, float, float, float]] = []
    for m in range(570, 961):
        frac = (m - 570) / 390.0
        if kind == "calm":
            # Stays within tight morning range around base_spot -> low MRR2, settles near ATM
            half = calm_range_pts / 2.0
            if m <= 600:
                p = base_spot + (half * 0.5 if (m % 2 == 0) else -half * 0.5)
            elif m <= 780:
                p = base_spot + (half if m == 660 else (-half if m == 720 else 0.0))
            else:
                p = base_spot + 1.0 * (1.0 - frac)
            hi = p + 0.5
            lo = p - 0.5
        elif kind == "bull_trend":
            # ORB 09:30-10:00: 6000..6010; 10:30 at 6022 (eff > 0.85, > ORH); drifts to 6040
            if m <= 600:
                p = base_spot + (m - 570) * (10.0 / 30.0)
            elif m <= 630:
                p = base_spot + 10.0 + (m - 600) * (12.0 / 30.0)
            else:
                p = base_spot + 22.0 + (m - 630) * (18.0 / 330.0)
            hi, lo = p + 0.5, p - 0.5
        elif kind == "bear_trend":
            if m <= 600:
                p = base_spot - (m - 570) * (10.0 / 30.0)
            elif m <= 630:
                p = base_spot - 10.0 - (m - 600) * (12.0 / 30.0)
            else:
                p = base_spot - 22.0 - (m - 630) * (18.0 / 330.0)
            hi, lo = p + 0.5, p - 0.5
        elif kind == "bull_reversal":
            # Triggers bull trend at 10:30 then crashes 60 pts into close (triggers stop_2x)
            if m <= 600:
                p = base_spot + (m - 570) * (10.0 / 30.0)
            elif m <= 630:
                p = base_spot + 10.0 + (m - 600) * (12.0 / 30.0)
            else:
                p = base_spot + 22.0 - (m - 630) * (80.0 / 330.0)
            hi, lo = p + 0.5, p - 0.5
        else:  # "chop": wide volatile range, low 10:30 efficiency, high MRR2 -> flat
            if m == 585:
                p = base_spot + 45.0
            elif m == 615:
                p = base_spot - 45.0
            else:
                p = base_spot + 2.0
            hi, lo = p + 1.0, p - 1.0
        bars.append((m, p, hi, lo, p))

    bmap = {b[0]: (b[1], b[2], b[3], b[4]) for b in bars}
    chains = {
        "1000": _synthetic_chain(bmap[600][3], iv=iv),
        "1030": _synthetic_chain(bmap[630][3], iv=iv),
        "1300": _synthetic_chain(bmap[780][3], iv=iv),
        "1400": _synthetic_chain(bmap[840][3], iv=iv),
        "1545": _synthetic_chain(bmap[945][3], iv=iv * 0.90),
    }
    return Spx0dteSessionData(day=day, bars=tuple(bars), bar_map=bmap, chains=chains, vix_open=16.5)


def _write_synthetic_cache_db(path: Path, sessions: list[Spx0dteSessionData]) -> None:
    conn = sqlite3.connect(str(path))
    conn.executescript(
        """
        CREATE TABLE daily_bars (symbol TEXT, day TEXT, payload TEXT);
        CREATE TABLE intraday_1m (symbol TEXT, day TEXT, payload TEXT);
        CREATE TABLE term_structure (symbol TEXT, day TEXT, slot TEXT, payload TEXT);
        """
    )
    for s in sessions:
        conn.execute(
            "INSERT INTO daily_bars VALUES (?, ?, ?)",
            ("VIX", s.day, json.dumps({"openPrice": s.vix_open or 16.5, "closePrice": 16.0})),
        )
        bar_dict = {}
        y, mo, da = (int(part) for part in s.day.split("-"))
        for m, op, hi, lo, cl in s.bars:
            dt = datetime(y, mo, da, m // 60, m % 60, tzinfo=NEW_YORK)
            ts_ms = str(int(dt.timestamp() * 1000))
            bar_dict[ts_ms] = {"openPrice": op, "highPrice": hi, "lowPrice": lo, "closePrice": cl}
        conn.execute("INSERT INTO intraday_1m VALUES (?, ?, ?)", ("SPX", s.day, json.dumps(bar_dict)))
        for slot, chain in s.chains.items():
            exp0 = {
                str(int(k)): {
                    r: {"iv": iv_val * 100.0, "delta": delta_val}
                    for r, (iv_val, delta_val) in legs.items()
                }
                for k, legs in chain.items()
            }
            conn.execute(
                "INSERT INTO term_structure VALUES (?, ?, ?, ?)",
                ("SPX", s.day, slot, json.dumps({"data": {s.day: exp0}})),
            )
    conn.commit()
    conn.close()


class Spx0dtePaperVariantsTests(unittest.TestCase):
    def test_approved_variants_and_yaml_config_validation(self) -> None:
        variants = default_approved_variants()
        self.assertEqual(len(variants), 3)
        for v in variants:
            self.assertIn(v.plan_id, SPX_0DTE_PAPER_ONLY_PLAN_IDS)
            self.assertTrue(v.paper_only)
            self.assertTrue(v.exclude_fomc)
            self.assertLessEqual(v.max_loss_pct_nlv, 0.02)

        suite = load_spx_0dte_suite_config(EXAMPLE_YAML)
        self.assertEqual(suite.name, "spx-0dte-reel-dhn6hagl45-paper-variants")
        self.assertEqual(len(suite.variants), 3)
        self.assertEqual([v.variant_id for v in suite.variants], [v.variant_id for v in variants])

    def test_variant_spec_fail_closed_guardrails(self) -> None:
        with self.assertRaises(Spx0dteError) as ctx:
            Spx0dteVariantSpec(
                variant_id="bad_live",
                plan_id="spx-0dte-regime-switch-mrr075-paper",
                label="Bad",
                portfolio_mode="regime_switch",
                exit_mode="cash_1600",
                paper_only=False,
            )
        self.assertEqual(ctx.exception.code, "paper_only_required")

        with self.assertRaises(Spx0dteError) as ctx2:
            Spx0dteVariantSpec(
                variant_id="bad_cap",
                plan_id="spx-0dte-regime-switch-mrr075-paper",
                label="Bad",
                portfolio_mode="regime_switch",
                exit_mode="cash_1600",
                max_loss_pct_nlv=0.03,
            )
        self.assertEqual(ctx2.exception.code, "risk_cap_above_ceiling")

        with self.assertRaises(Spx0dteError) as ctx3:
            Spx0dteVariantSpec(
                variant_id="bad_fomc",
                plan_id="spx-0dte-regime-switch-mrr075-paper",
                label="Bad",
                portfolio_mode="regime_switch",
                exit_mode="cash_1600",
                exclude_fomc=False,
            )
        self.assertEqual(ctx3.exception.code, "fomc_exclusion_required")

        with self.assertRaises(Spx0dteError) as ctx4:
            Spx0dteVariantSpec(
                variant_id="bad_live_plan",
                plan_id="funded-lower-bar-pie",
                label="Bad live plan",
                portfolio_mode="regime_switch",
                exit_mode="cash_1600",
            )
        self.assertEqual(ctx4.exception.code, "plan_not_paper_only")

        with self.assertRaises(Spx0dteError) as ctx5:
            Spx0dteVariantSpec(
                variant_id="bad_entry_min",
                plan_id="spx-0dte-regime-switch-mrr075-paper",
                label="Bad entry min",
                portfolio_mode="regime_switch",
                exit_mode="cash_1600",
                edge2_entry_min=600,
            )
        self.assertEqual(ctx5.exception.code, "variant_invalid")

        # YAML string "false" for paper_only or exclude_fomc must fail closed (never bool("false") == True)
        with tempfile.TemporaryDirectory() as tmp:
            bad_yaml = Path(tmp) / "bad.yaml"
            bad_yaml.write_text(
                'name: bad\nstarting_nlv: "100000"\ncost_mult: "1.0"\nvariants:\n'
                '  - variant_id: v1\n    plan_id: spx-0dte-regime-switch-mrr075-paper\n'
                '    label: bad\n    portfolio_mode: regime_switch\n    exit_mode: cash_1600\n'
                '    paper_only: "false"\n',
                encoding="utf-8",
            )
            with self.assertRaises(Spx0dteError) as ctx6:
                load_spx_0dte_suite_config(bad_yaml)
            self.assertEqual(ctx6.exception.code, "config_invalid")

    def test_causal_spot_at_and_iv_lookup_never_read_future_bars_or_chains(self) -> None:
        # Bar only exists at minute 631 (future relative to 630) -> spot_at(630) must return None
        s_future_only = Spx0dteSessionData(
            day="2026-08-03",
            bars=((631, 6010.0, 6011.0, 6009.0, 6010.0),),
            bar_map={631: (6010.0, 6011.0, 6009.0, 6010.0)},
            chains={},
        )
        self.assertIsNone(s_future_only.spot_at(630))
        # Bar at 629 (prior) is allowed for spot_at(630)
        s_prior = Spx0dteSessionData(
            day="2026-08-03",
            bars=((629, 6005.0, 6006.0, 6004.0, 6005.0), (631, 6099.0, 6100.0, 6098.0, 6099.0)),
            bar_map={
                629: (6005.0, 6006.0, 6004.0, 6005.0),
                631: (6099.0, 6100.0, 6098.0, 6099.0),
            },
            chains={},
        )
        self.assertEqual(s_prior.spot_at(630), 6005.0)

        # Future 1545 chain IV spike must NOT affect stop_2x evaluation at 11:00 ET
        s_base = _make_session("2026-08-03", kind="bull_reversal", iv=0.18)
        s_future_iv = Spx0dteSessionData(
            day=s_base.day,
            bars=s_base.bars,
            bar_map=s_base.bar_map,
            chains={
                **s_base.chains,
                "1300": _synthetic_chain(s_base.bar_map[780][3], iv=0.95),
                "1400": _synthetic_chain(s_base.bar_map[840][3], iv=0.95),
                "1545": _synthetic_chain(s_base.bar_map[945][3], iv=0.95),
            },
            vix_open=s_base.vix_open,
        )
        stop_v = Spx0dteVariantSpec(
            variant_id="e2_stop_2x_causal",
            plan_id="spx-0dte-edge2-standalone-1545-paper",
            label="Causal stop check",
            portfolio_mode="edge2_only",
            exit_mode="stop_2x",
        )
        r_base = Spx0dtePaperRunner(stop_v).run_sessions([s_base])
        r_future = Spx0dtePaperRunner(stop_v).run_sessions([s_future_iv])
        # Both exit well before 13:00 ET, so future 13:00/14:00/15:45 IV spikes must produce identical trade
        self.assertLess(r_base.trades[0].exit_min, 780)
        self.assertEqual(r_base.trades[0].exit_min, r_future.trades[0].exit_min)
        self.assertEqual(r_base.trades[0].net_pnl_usd, r_future.trades[0].net_pnl_usd)

    def test_fomc_and_early_close_calendar_hygiene_fail_closed(self) -> None:
        self.assertTrue(is_fomc_decision_day("2026-07-29"))
        self.assertIn("2026-12-09", FOMC_DECISION_DAYS)
        self.assertFalse(is_fomc_decision_day("2026-07-30"))
        with self.assertRaises(Spx0dteError) as ctx:
            is_fomc_decision_day("2027-01-27")
        self.assertEqual(ctx.exception.code, "fomc_calendar_uncovered")

        sessions = [
            _make_session("2026-07-29", kind="bull_trend"),  # FOMC -> skipped
            _make_session("2026-11-27", kind="bull_trend"),  # Day after Thanksgiving 13:00 early close -> skipped
            _make_session("2026-07-30", kind="bull_trend"),  # Regular session -> trades
        ]
        res = Spx0dtePaperRunner(default_approved_variants()[0]).run_sessions(sessions)
        statuses = {row.day: row.status for row in res.daily_mtm}
        self.assertEqual(statuses["2026-07-29"], "skipped_fomc")
        self.assertEqual(statuses["2026-11-27"], "skipped_early_close")
        self.assertEqual(statuses["2026-07-30"], "traded")
        self.assertEqual(len(res.trades), 1)

    def test_parallel_variants_regime_switch_mrr075_vs_mrr090_and_variant_b_1545(self) -> None:
        # 2026-08-03: Bull trend -> Edge 2 trades on ALL 3 variants (non-overlapping on Variant A)
        # 2026-08-04: Bear trend -> Edge 2 trades on ALL 3 variants
        # 2026-08-05: Tight calm (MRR2 ~ 0.30) -> Edge 1 trades on both Variant A (0.75 & 0.90), flat on Variant B
        # 2026-08-06: Moderate calm (MRR2 ~ 0.83) -> Edge 1 trades ONLY on Variant A MRR2<=0.90
        # 2026-08-07: Chop -> flat on all 3 variants
        # With iv=0.18, spot=6000, EM_1000 ~ 40 pts -> 2*EM ~ 80 pts; calm_range_pts=66 -> MRR2 ~ 0.825
        sessions = [
            _make_session("2026-08-03", kind="bull_trend", iv=0.18),
            _make_session("2026-08-04", kind="bear_trend", iv=0.18),
            _make_session("2026-08-05", kind="calm", iv=0.18, calm_range_pts=14.0),
            _make_session("2026-08-06", kind="calm", iv=0.18, calm_range_pts=48.0),
            _make_session("2026-08-07", kind="chop", iv=0.18),
        ]
        # Verify MRR2 calibration on 2026-08-06 lands strictly between 0.75 and 0.90
        em = (
            bs_price(6000.0, 6000.0, t_years_from_minutes(360.0), 0.18, "CALL")
            + bs_price(6000.0, 6000.0, t_years_from_minutes(360.0), 0.18 * 1.03, "PUT")
        )
        mrr_target = 0.82
        sessions[3] = _make_session("2026-08-06", kind="calm", iv=0.18, calm_range_pts=mrr_target * 2.0 * em - 1.0)

        with tempfile.TemporaryDirectory() as tmp:
            runs = run_parallel_variants(default_approved_variants(), sessions, checkpoint_dir=tmp)
            by_id = {r.variant.variant_id: r for r in runs}

            a075 = by_id["variant_a_mrr075_cash1600"]
            a090 = by_id["variant_a_mrr090_cash1600"]
            b1545 = by_id["variant_b_e2_1545"]

            # Variant A Primary: Bull, Bear, Tight Calm = 3 trades (all 16:00 cash settlement)
            self.assertEqual([t.day for t in a075.trades], ["2026-08-03", "2026-08-04", "2026-08-05"])
            self.assertEqual([t.structure for t in a075.trades], ["putCreditVertical", "callCreditVertical", "ironButterfly"])
            self.assertTrue(all(t.exit_reason == "cash_1600" for t in a075.trades))

            # Variant A Expanded (MRR2 <= 0.90): picks up 2026-08-06 too = 4 trades
            self.assertEqual([t.day for t in a090.trades], ["2026-08-03", "2026-08-04", "2026-08-05", "2026-08-06"])
            self.assertEqual(a090.trades[-1].structure, "ironButterfly")

            # Variant B Standalone: ONLY Edge 2 trend days (2 trades), both closed at 15:45 ET
            self.assertEqual([t.day for t in b1545.trades], ["2026-08-03", "2026-08-04"])
            self.assertTrue(all(t.exit_reason == "close_1545" and t.exit_min == 945 for t in b1545.trades))

            # SQLite checkpoints exist and replay determinism produces identical state hashes
            runs2 = run_parallel_variants(default_approved_variants(), sessions)
            self.assertEqual([r.state_hash for r in runs], [r.state_hash for r in runs2])
            with Spx0dteLedgerStore(Path(tmp) / "variant_a_mrr075_cash1600.sqlite3") as store:
                summary = store.load_summary()
                self.assertTrue(summary["paperOnly"])
                self.assertEqual(summary["tradesCount"], 3)
                self.assertEqual(summary["stateHash"], a075.state_hash)

    def test_hard_2pct_running_nlv_cap_rejects_wider_wings(self) -> None:
        # 30-pt wing on $100k NLV has max loss ~$2,600 > $2,000 (2% cap) -> refused_risk_cap
        wide = Spx0dteVariantSpec(
            variant_id="wide_30pt_test",
            plan_id="spx-0dte-edge2-standalone-1545-paper",
            label="Wide 30-pt test",
            portfolio_mode="edge2_only",
            exit_mode="cash_1600",
            edge2_wing_pts=30.0,
        )
        sessions = [_make_session("2026-08-03", kind="bull_trend", iv=0.16)]
        res = Spx0dtePaperRunner(wide, starting_nlv=100_000.0).run_sessions(sessions)
        self.assertEqual(res.metrics.n_trades, 0)
        self.assertEqual(res.metrics.refused_risk_cap, 1)
        self.assertEqual(res.metrics.max_loss_cap_breaches, 0)
        self.assertEqual(res.daily_mtm[0].status, "refused_risk_cap")

    def test_intraday_stop_2x_fires_on_bull_reversal(self) -> None:
        stop_v = Spx0dteVariantSpec(
            variant_id="e2_stop_2x",
            plan_id="spx-0dte-edge2-standalone-1545-paper",
            label="Edge 2 2x credit stop",
            portfolio_mode="edge2_only",
            exit_mode="stop_2x",
        )
        sessions = [_make_session("2026-08-03", kind="bull_reversal", iv=0.18)]
        res = Spx0dtePaperRunner(stop_v).run_sessions(sessions)
        self.assertEqual(len(res.trades), 1)
        self.assertEqual(res.trades[0].exit_reason, "stop_2x")
        self.assertLess(res.trades[0].exit_min, 960)

    def test_broker_guard_blocks_runner_and_cli_when_broker_module_loaded(self) -> None:
        with mock.patch.dict(sys.modules, {"ib_insync": object()}):
            with self.assertRaises(BrokerClientForbiddenError) as ctx:
                Spx0dtePaperRunner(default_approved_variants()[0])
            self.assertEqual(ctx.exception.code, "broker_module_loaded")

            out, err = io.StringIO(), io.StringIO()
            rc = cli_main(["spx0dte", "validate", "--config", str(EXAMPLE_YAML)], stdout=out, stderr=err)
            self.assertEqual(rc, 1)
            self.assertIn("broker_module_loaded", err.getvalue())

    def test_optimization_loop_and_cli_end_to_end_with_synthetic_cache_db(self) -> None:
        # Build 20 regular sessions in July/August 2026 (no FOMC, no holidays/early closes)
        trading_days = [
            "2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10",
            "2026-07-13", "2026-07-14", "2026-07-15", "2026-07-16", "2026-07-17",
            "2026-07-20", "2026-07-21", "2026-07-22", "2026-07-23", "2026-07-24",
            "2026-08-03", "2026-08-04", "2026-08-05", "2026-08-06", "2026-08-07",
        ]
        pattern = ["bull_trend", "calm", "bear_trend", "calm", "bull_trend"]
        sessions = [
            _make_session(day, kind=pattern[i % len(pattern)], iv=0.18, calm_range_pts=14.0)
            for i, day in enumerate(trading_days)
        ]

        with tempfile.TemporaryDirectory() as tmp:
            cache_db = Path(tmp) / "cache.sqlite"
            ckpt_dir = Path(tmp) / "checkpoints"
            _write_synthetic_cache_db(cache_db, sessions)

            loaded = load_sessions_from_cache_db(cache_db, start_day="2026-07-01", end_day="2026-08-31")
            self.assertEqual(len(loaded), 20)

            report = run_parallel_optimization_loop(
                loaded,
                starting_nlv=100_000.0,
                checkpoint_dir=ckpt_dir,
                min_trades_train=3,
                min_trades_val=2,
            )
            self.assertGreater(report.total_candidates_tested, 12)
            self.assertIsNotNone(report.champion)
            self.assertIn("variant_a_mrr075_cash1600", report.holdout_evaluations)
            self.assertIn("variant_a_mrr090_cash1600", report.holdout_evaluations)
            self.assertIn("variant_b_e2_1545", report.holdout_evaluations)
            self.assertTrue((ckpt_dir / "optimization_summary.sqlite3").is_file())

            # CLI validate, run (parallel), and status
            out, err = io.StringIO(), io.StringIO()
            self.assertEqual(cli_main(["spx0dte", "validate", "--config", str(EXAMPLE_YAML)], stdout=out, stderr=err), 0)
            self.assertTrue(json.loads(out.getvalue())["valid"])

            out2, err2 = io.StringIO(), io.StringIO()
            rc_run = cli_main(
                [
                    "spx0dte",
                    "run",
                    "--config",
                    str(EXAMPLE_YAML),
                    "--cache-db",
                    str(cache_db),
                    "--checkpoint-dir",
                    str(Path(tmp) / "cli_ckpt"),
                    "--start-day",
                    "2026-07-01",
                    "--end-day",
                    "2026-08-31",
                ],
                stdout=out2,
                stderr=err2,
            )
            self.assertEqual(rc_run, 0, err2.getvalue())
            payload = json.loads(out2.getvalue())
            self.assertEqual(len(payload["runs"]), 3)

            out3, err3 = io.StringIO(), io.StringIO()
            rc_status = cli_main(
                [
                    "spx0dte",
                    "status",
                    "--checkpoint",
                    str(Path(tmp) / "cli_ckpt" / "variant_a_mrr075_cash1600.sqlite3"),
                ],
                stdout=out3,
                stderr=err3,
            )
            self.assertEqual(rc_status, 0, err3.getvalue())
            self.assertEqual(json.loads(out3.getvalue())["variantId"], "variant_a_mrr075_cash1600")

            # Explicit --nlv 100000 overrides config starting_nlv of 250000
            custom_cfg = Path(tmp) / "custom_nlv.yaml"
            custom_cfg.write_text(
                EXAMPLE_YAML.read_text(encoding="utf-8").replace('starting_nlv: "100000"', 'starting_nlv: "250000"'),
                encoding="utf-8",
            )
            out_ovr, err_ovr = io.StringIO(), io.StringIO()
            rc_ovr = cli_main(
                [
                    "spx0dte",
                    "run",
                    "--config",
                    str(custom_cfg),
                    "--cache-db",
                    str(cache_db),
                    "--checkpoint-dir",
                    str(Path(tmp) / "ovr_ckpt"),
                    "--nlv",
                    "100000",
                    "--start-day",
                    "2026-07-01",
                    "--end-day",
                    "2026-08-31",
                ],
                stdout=out_ovr,
                stderr=err_ovr,
            )
            self.assertEqual(rc_ovr, 0, err_ovr.getvalue())
            self.assertEqual(json.loads(out_ovr.getvalue())["startingNlv"], 100_000.0)

            # Re-running optimization into same checkpoint dir clears stale optimization_rounds rows
            with Spx0dteLedgerStore(ckpt_dir / "optimization_summary.sqlite3") as store:
                before_count = store.load_summary()["optimizationRoundsCount"]
            run_parallel_optimization_loop(
                loaded,
                starting_nlv=100_000.0,
                checkpoint_dir=ckpt_dir,
                min_trades_train=3,
                min_trades_val=2,
            )
            with Spx0dteLedgerStore(ckpt_dir / "optimization_summary.sqlite3") as store:
                after_count = store.load_summary()["optimizationRoundsCount"]
            self.assertEqual(after_count, before_count)

            # Missing checkpoint returns exit 2
            out4, err4 = io.StringIO(), io.StringIO()
            self.assertEqual(
                cli_main(["spx0dte", "status", "--checkpoint", str(Path(tmp) / "missing.sqlite3")], stdout=out4, stderr=err4),
                2,
            )


if __name__ == "__main__":
    unittest.main()
