"""Unit and integration tests for the Nautilus-only forward paper runner.

Offline and dependency-free (runs in base Python 3.12 CI): zero broker calls,
zero network calls, synthetic fixtures only (no real account numbers or balances).
"""
from __future__ import annotations

import ast
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
import io
import json
from pathlib import Path
import tempfile
import unittest

from vertex_execution.paper_deploy import (
    AccountSnapshotSeed,
    BounceEntryRule,
    BrokerClientForbiddenError,
    CheckpointError,
    ForwardPaperRunner,
    ForwardRiskConfig,
    ForwardRiskPolicy,
    ForwardScenario,
    MarketSnapshot,
    OptionChainQuote,
    PaperLedgerStore,
    PaperVenueModel,
    RawOrderCandidate,
    RiskContext,
    ScenarioError,
    SimulatedPaperVenue,
    SleeveSpec,
    SnapshotError,
    assert_broker_free_object,
    assert_broker_free_venue,
    assert_nautilus_sandbox_only,
    assert_no_broker_modules_loaded,
    load_scenario_from_file,
    option_mark_key,
    parse_simple_yaml,
    validate_defined_risk_option_candidate,
)
from vertex_execution.paper_deploy.calendar import NEW_YORK
from vertex_execution.paper_deploy.cli import main as cli_main
from vertex_execution.paper_deploy.exit_rule import REASON_LOSER, REASON_WINNER
from vertex_execution.paper_deploy.strategy import ComboOrder, OrderLeg

D = Decimal
PAPER_DEPLOY_DIR = Path(__file__).resolve().parents[1] / "vertex_execution" / "paper_deploy"
EXAMPLE_YAML = PAPER_DEPLOY_DIR / "examples" / "put_debit_hedges.yaml"


def ny(year: int, month: int, day: int, hour: int, minute: int, second: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, second, tzinfo=NEW_YORK)


def venue_model(**overrides) -> PaperVenueModel:
    params = dict(
        tick_size=D("0.01"),
        fee_per_contract=D("0.65"),
        fee_rate=D("0"),
        minimum_fee=D("0"),
        slippage_bps=D("0"),
        slippage_ticks=1,
        quote_ttl_ns=60_000_000_000,
        submit_latency_ns=0,
        depth_fraction=D("1"),
        participation_rate=D("1"),
        max_fill_contracts=500,
    )
    params.update(overrides)
    return PaperVenueModel(**params)


def ibkr_snapshot_dict(**overrides) -> dict:
    """Synthetic read-only snapshot matching IbkrAccountSnapshot.to_dict()."""

    base = {
        "account_masked": "U***1234",
        "summary": {
            "NetLiquidation": {"USD": "100000.00"},
            "TotalCashValue": {"USD": "42000.00"},
            "AvailableFunds": {"USD": "42000.00"},
        },
        "positions": [
            {
                "account_masked": "U***1234",
                "symbol": "SPY",
                "sec_type": "STK",
                "currency": "USD",
                "quantity": 100,
                "average_cost": 570.0,
                "contract": {"secType": "STK", "symbol": "SPY"},
                "market_price": 580.0,
                "market_value": 58000.0,
                "unrealized_pnl": 1000.0,
                "realized_pnl": 0.0,
            }
        ],
        "captured_at_epoch": 1794400000.0,
        "market_values_status": "complete",
    }
    base.update(overrides)
    return base


def put_chain(
    symbol: str,
    as_of: datetime,
    expiry: date,
    long_strike: str,
    short_strike: str,
    *,
    long_bid: str = "4.80",
    long_ask: str = "4.90",
    short_bid: str = "2.60",
    short_ask: str = "2.70",
    size: int = 100,
    long_delta: str = "-0.45",
    short_delta: str = "-0.25",
    age: timedelta = timedelta(seconds=2),
) -> tuple[OptionChainQuote, ...]:
    obs = as_of - age
    return (
        OptionChainQuote(
            symbol=symbol,
            expiry=expiry,
            right="put",
            strike=D(long_strike),
            bid=D(long_bid),
            ask=D(long_ask),
            bid_size=size,
            ask_size=size,
            observed_at=obs,
            delta=D(long_delta),
        ),
        OptionChainQuote(
            symbol=symbol,
            expiry=expiry,
            right="put",
            strike=D(short_strike),
            bid=D(short_bid),
            ask=D(short_ask),
            bid_size=size,
            ask_size=size,
            observed_at=obs,
            delta=D(short_delta),
        ),
    )


def single_sleeve_scenario(
    symbol: str = "SPY",
    *,
    trigger_spot: str = "580.00",
    require_cross: bool = False,
    cooldown: int = 1,
    budget_pct: str = "1.5",
    max_loss_pct: str = "2.0",
    width: str = "10.00",
    dte_min: int = 30,
    dte_target: int = 38,
    dte_max: int = 45,
    max_open: int = 1,
    risk: ForwardRiskConfig | None = None,
) -> ForwardScenario:
    return ForwardScenario(
        name=f"test-{symbol.lower()}",
        venue_model=venue_model(),
        risk=risk or ForwardRiskConfig(),
        sleeves=(
            SleeveSpec(
                request_id=f"req-{symbol.lower()}",
                strategy_id=f"strat-{symbol.lower()}",
                symbol=symbol,
                structure="putDebitVertical",
                dte_min=dte_min,
                dte_target=dte_target,
                dte_max=dte_max,
                width_unit="price",
                width_value=D(width),
                anchor_delta=D("0.45"),
                budget_pct_of_account=D(budget_pct),
                max_loss_pct_of_account=D(max_loss_pct),
                max_order_size=10,
                max_position=20,
                bounce_entry=BounceEntryRule(
                    trigger_spot=D(trigger_spot),
                    direction="rebound_to_or_above",
                    require_cross=require_cross,
                    cooldown_trading_days=cooldown,
                    max_open_positions=max_open,
                ),
            ),
        ),
    )


class BrokerGuardTests(unittest.TestCase):
    def test_rejects_broker_like_venue_and_subclasses(self):
        class FakeIbkrVenue:
            def placeOrder(self, *args, **kwargs):
                return None

        class VenueSubclass(SimulatedPaperVenue):
            pass

        with self.assertRaises(BrokerClientForbiddenError) as ctx1:
            assert_broker_free_venue(FakeIbkrVenue())
        self.assertEqual(ctx1.exception.code, "broker_venue_forbidden")

        with self.assertRaises(BrokerClientForbiddenError) as ctx2:
            assert_broker_free_venue(VenueSubclass(venue_model()))
        self.assertEqual(ctx2.exception.code, "broker_venue_forbidden")

        real_venue = SimulatedPaperVenue(venue_model())
        self.assertIs(assert_broker_free_venue(real_venue), real_venue)

    def test_rejects_broker_policy_and_quote_feed_at_runner_boundary(self):
        class BrokerPolicy:
            def place_order(self):
                pass

            def __call__(self, order):
                return None

        class BrokerFeed:
            def reqIds(self):
                pass

            def __iter__(self):
                return iter(())

        with tempfile.TemporaryDirectory() as tmp:
            seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())
            scenario = single_sleeve_scenario()
            with PaperLedgerStore(Path(tmp) / "ledger.sqlite3") as store:
                with self.assertRaises(BrokerClientForbiddenError) as p_ctx:
                    ForwardPaperRunner(
                        scenario=scenario,
                        seed=seed,
                        store=store,
                        inner_policy=BrokerPolicy(),
                    )
                self.assertEqual(p_ctx.exception.code, "broker_object_forbidden")

                with self.assertRaises(BrokerClientForbiddenError) as v_ctx:
                    ForwardPaperRunner(
                        scenario=scenario,
                        seed=seed,
                        store=store,
                        venue=BrokerPolicy(),  # type: ignore[arg-type]
                    )
                self.assertEqual(v_ctx.exception.code, "broker_venue_forbidden")

                runner = ForwardPaperRunner(scenario=scenario, seed=seed, store=store)
                with self.assertRaises(BrokerClientForbiddenError) as f_ctx:
                    runner.run_feed(BrokerFeed())  # type: ignore[arg-type]
                self.assertEqual(f_ctx.exception.code, "broker_object_forbidden")

    def test_detects_loaded_broker_modules_and_ignores_none_tombstones(self):
        clean = {"json": object(), "ibapi": None, "nautilus_trader.adapters.interactive_brokers": None}
        assert_no_broker_modules_loaded(clean)

        for bad_mod in (
            "ibapi",
            "ibapi.client",
            "ib_insync.ib",
            "nautilus_trader.adapters.interactive_brokers.execution",
            "nautilus_trader.live.node",
            "vertex_execution.live",
            "run_live",
        ):
            with self.subTest(module=bad_mod):
                with self.assertRaises(BrokerClientForbiddenError) as ctx:
                    assert_no_broker_modules_loaded({"json": object(), bad_mod: object()})
                self.assertEqual(ctx.exception.code, "broker_module_loaded")

    def test_rejects_non_sandbox_nautilus_client(self):
        class FakeInteractiveBrokersExecutionClient:
            pass

        FakeInteractiveBrokersExecutionClient.__module__ = "nautilus_trader.adapters.interactive_brokers.execution"
        with self.assertRaises(BrokerClientForbiddenError) as ctx:
            assert_nautilus_sandbox_only(FakeInteractiveBrokersExecutionClient())
        self.assertEqual(ctx.exception.code, "nautilus_client_not_sandbox")

    def test_static_import_boundary_zero_broker_imports_in_paper_deploy(self):
        forbidden = (
            "ibapi",
            "ib_insync",
            "ib_async",
            "nautilus_trader.adapters.interactive_brokers",
            "nautilus_trader.live",
            "run_live",
        )
        for py_file in sorted(PAPER_DEPLOY_DIR.glob("*.py")):
            tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    names = [alias.name for alias in node.names]
                elif isinstance(node, ast.ImportFrom) and node.module:
                    names = [node.module]
                else:
                    continue
                for name in names:
                    for prefix in forbidden:
                        self.assertFalse(
                            name == prefix or name.startswith(f"{prefix}."),
                            f"{py_file.name} imports forbidden broker module {name!r}",
                        )


class SnapshotSeederTests(unittest.TestCase):
    def test_loads_ibkr_and_flat_snapshot_and_marks_baseline(self):
        seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())
        self.assertEqual(seed.nlv, D("100000.00"))
        self.assertEqual(seed.cash, D("42000.00"))
        self.assertEqual(len(seed.positions), 1)

        # SPY drops from 580 -> 560: baseline loses $2,000
        val = seed.value_baseline({"SPY": D("560.00")})
        self.assertEqual(val.baseline_pnl, D("-2000.00"))
        self.assertEqual(val.baseline_nlv, D("98000.00"))
        self.assertEqual(val.stale_keys, ())

        # Missing mark carries forward prior value instead of zeroing out
        stale = seed.value_baseline({}, prior_values=val.position_values)
        self.assertEqual(stale.baseline_nlv, D("98000.00"))
        self.assertEqual(stale.stale_keys, ("SPY",))

        flat = AccountSnapshotSeed.from_mapping(
            {
                "account_masked": "demo-acct",
                "nlv": "50000",
                "cash": "50000",
                "as_of": "2026-11-11T16:00:00Z",
                "positions": [],
            }
        )
        self.assertEqual(flat.nlv, D("50000"))

    def test_rejects_unmasked_accounts_partial_marks_and_non_usd(self):
        for bad_acct in ("U1234567", "DU7654321", "D123456"):
            with self.subTest(acct=bad_acct):
                with self.assertRaises(SnapshotError) as ctx:
                    AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict(account_masked=bad_acct))
                self.assertEqual(ctx.exception.code, "unmasked_account_id")

                bad_pos = ibkr_snapshot_dict()
                bad_pos["positions"][0]["account_masked"] = bad_acct
                with self.assertRaises(SnapshotError) as ctx2:
                    AccountSnapshotSeed.from_mapping(bad_pos)
                self.assertEqual(ctx2.exception.code, "unmasked_account_id")

        for bad_status in ("unavailable", "partial"):
            with self.subTest(status=bad_status):
                with self.assertRaises(SnapshotError) as ctx:
                    AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict(market_values_status=bad_status))
                self.assertEqual(ctx.exception.code, "market_values_not_complete")

        non_usd = ibkr_snapshot_dict()
        non_usd["positions"][0]["currency"] = "EUR"
        with self.assertRaises(SnapshotError) as ctx:
            AccountSnapshotSeed.from_mapping(non_usd)
        self.assertEqual(ctx.exception.code, "unsupported_currency")


class RiskAndOptionsPolicyTests(unittest.TestCase):
    def test_rejects_shares_naked_shorts_and_non_verticals(self):
        res_share = validate_defined_risk_option_candidate(RawOrderCandidate("SPY", "STK", "shares"))
        self.assertFalse(res_share.allowed)
        self.assertEqual(res_share.code, "shares_forbidden")

        res_naked_leg = validate_defined_risk_option_candidate(
            RawOrderCandidate("SPY", "OPT", "putDebitVertical", legs=({"action": "SELL", "quantity": 1},))
        )
        self.assertFalse(res_naked_leg.allowed)
        self.assertEqual(res_naked_leg.code, "naked_short_forbidden")

        res_ratio = validate_defined_risk_option_candidate(
            RawOrderCandidate(
                "SPY",
                "BAG",
                "putDebitVertical",
                legs=({"action": "BUY", "quantity": 1}, {"action": "SELL", "quantity": 2}),
            )
        )
        self.assertFalse(res_ratio.allowed)
        self.assertEqual(res_ratio.code, "naked_short_forbidden")

        res_naked_struct = validate_defined_risk_option_candidate(RawOrderCandidate("SPY", "OPT", "shortPut"))
        self.assertFalse(res_naked_struct.allowed)
        self.assertEqual(res_naked_struct.code, "naked_short_forbidden")

        res_ok = validate_defined_risk_option_candidate(
            RawOrderCandidate(
                "SPY",
                "BAG",
                "putDebitVertical",
                legs=({"action": "BUY", "quantity": 2}, {"action": "SELL", "quantity": 2}),
            )
        )
        self.assertTrue(res_ok.allowed)

    def _combo(
        self,
        symbol: str,
        expiry: date,
        max_loss_total: Decimal,
        *,
        kind: str = "open",
        close_reason: str | None = None,
    ) -> ComboOrder:
        return ComboOrder(
            request_id="req-1",
            intent_id="intent-1",
            kind=kind,  # type: ignore[arg-type]
            symbol=symbol,
            strategy_id="strat-1",
            structure="putDebitVertical",
            action="BUY",
            quantity=1,
            net_limit=D("2.00"),
            net_side="debit" if kind == "open" else "credit",
            legs=(
                OrderLeg("BUY" if kind == "open" else "SELL", "put", D("580"), expiry, D("100")),
                OrderLeg("SELL" if kind == "open" else "BUY", "put", D("570"), expiry, D("100")),
            ),
            max_loss_total=D("0") if kind == "close" else max_loss_total,
            max_loss_pct_of_account=D("0") if kind == "close" else D("1"),
            close_reason=close_reason,
        )

    def test_enforces_2pct_max_loss_2pct_short_dte_6pct_leaps_and_close_bypass(self):
        # Seed with a baseline SPY short-DTE long put ($1,200) and a LEAPS long put ($4,200) -> total $5,400 (5.4%)
        snap = ibkr_snapshot_dict()
        snap["positions"].extend(
            [
                {
                    "account_masked": "U***1234",
                    "symbol": "SPY",
                    "sec_type": "OPT",
                    "currency": "USD",
                    "quantity": 2,
                    "average_cost": 6.0,
                    "contract": {
                        "secType": "OPT",
                        "symbol": "SPY",
                        "lastTradeDateOrContractMonth": "20261218",
                        "right": "P",
                        "strike": 570,
                        "multiplier": "100",
                    },
                    "market_price": 6.0,
                    "market_value": 1200.0,
                },
                {
                    "account_masked": "U***1234",
                    "symbol": "SPY",
                    "sec_type": "OPT",
                    "currency": "USD",
                    "quantity": 2,
                    "average_cost": 21.0,
                    "contract": {
                        "secType": "OPT",
                        "symbol": "SPY",
                        "lastTradeDateOrContractMonth": "20280121",
                        "right": "P",
                        "strike": 550,
                        "multiplier": "100",
                    },
                    "market_price": 21.0,
                    "market_value": 4200.0,
                },
            ]
        )
        seed = AccountSnapshotSeed.from_mapping(snap)
        as_of = date(2026, 11, 12)
        policy = ForwardRiskPolicy(
            ForwardRiskConfig(),
            context=RiskContext(D("100000"), as_of, (), seed),
        )

        # 1. Single spread > 2% NLV ($2,050 > $2,000) -> max_loss_exceeded
        d1 = policy(self._combo("SPY", date(2026, 12, 18), D("2050")))
        self.assertFalse(d1.allowed)
        self.assertEqual(d1.code, "max_loss_exceeded")

        # 2. Short-DTE order $900 + existing short-DTE $1,200 = $2,100 > $2,000 -> premium_cap_exceeded
        d2 = policy(self._combo("SPY", date(2026, 12, 18), D("900")))
        self.assertFalse(d2.allowed)
        self.assertEqual(d2.code, "premium_cap_exceeded")

        # 3. Short-DTE order $700 passes short-DTE ($1,900 <= $2,000) BUT fails 6% all-expiries ($5,400+$700=$6,100 > $6,000)!
        d3 = policy(self._combo("SPY", date(2026, 12, 18), D("700")))
        self.assertFalse(d3.allowed)
        self.assertEqual(d3.code, "leaps_premium_cap_exceeded")

        # 4. Short-DTE order $600 passes BOTH ($1,800 <= $2,000 and $6,000 <= $6,000)
        d4 = policy(self._combo("SPY", date(2026, 12, 18), D("600")))
        self.assertTrue(d4.allowed)

        # 5. LEAPS order $700 exceeds 6% all-expiries ($5,400+$700=$6,100) -> leaps_premium_cap_exceeded
        d5 = policy(self._combo("SPY", date(2028, 1, 21), D("700")))
        self.assertFalse(d5.allowed)
        self.assertEqual(d5.code, "leaps_premium_cap_exceeded")

        # 6. Close order ALWAYS bypasses entry caps
        d6 = policy(self._combo("SPY", date(2026, 12, 18), D("0"), kind="close", close_reason=REASON_LOSER))
        self.assertTrue(d6.allowed)

    def test_unpaired_baseline_short_option_fails_closed(self):
        snap = ibkr_snapshot_dict()
        snap["positions"].append(
            {
                "account_masked": "U***1234",
                "symbol": "SPY",
                "sec_type": "OPT",
                "currency": "USD",
                "quantity": -1,
                "average_cost": 5.0,
                "contract": {
                    "secType": "OPT",
                    "symbol": "SPY",
                    "lastTradeDateOrContractMonth": "20261218",
                    "right": "P",
                    "strike": 560,
                    "multiplier": "100",
                },
                "market_price": 5.0,
                "market_value": -500.0,
            }
        )
        seed = AccountSnapshotSeed.from_mapping(snap)
        policy = ForwardRiskPolicy(
            ForwardRiskConfig(),
            context=RiskContext(D("100000"), date(2026, 11, 12), (), seed),
        )
        decision = policy(self._combo("SPY", date(2026, 12, 18), D("500")))
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.code, "baseline_option_risk_unknown")


class ForwardRunnerIntegrationTests(unittest.TestCase):
    def test_example_yaml_xle_xlf_spy_bounce_cross_and_combined_pnl(self):
        scenario = load_scenario_from_file(EXAMPLE_YAML)
        self.assertEqual([s.symbol for s in scenario.sleeves], ["XLE", "XLF", "SPY"])
        seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())
        expiry = date(2026, 12, 18)

        # Step 1: spots below trigger -> arms cross latch, opens nothing
        t1 = ny(2026, 11, 11, 10, 30)
        s1 = MarketSnapshot(
            as_of=t1,
            spots={"XLE": D("90.00"), "XLF": D("47.00"), "SPY": D("575.00")},
            option_chains={
                "XLE": put_chain("XLE", t1, expiry, "92", "87", long_bid="3.00", long_ask="3.10", short_bid="1.20", short_ask="1.30"),
                "XLF": put_chain("XLF", t1, expiry, "48", "45", long_bid="1.80", long_ask="1.90", short_bid="0.70", short_ask="0.80"),
                "SPY": put_chain("SPY", t1, expiry, "580", "570", long_bid="8.00", long_ask="8.10", short_bid="4.20", short_ask="4.30"),
            },
        )
        # Step 2: bounce above triggers -> opens all 3 put debit spreads!
        t2 = ny(2026, 11, 12, 10, 30)
        s2 = MarketSnapshot(
            as_of=t2,
            spots={"XLE": D("92.50"), "XLF": D("48.20"), "SPY": D("581.00")},
            option_chains={
                "XLE": put_chain("XLE", t2, expiry, "92", "87", long_bid="2.80", long_ask="2.90", short_bid="1.10", short_ask="1.20"),
                "XLF": put_chain("XLF", t2, expiry, "48", "45", long_bid="1.70", long_ask="1.80", short_bid="0.65", short_ask="0.75"),
                "SPY": put_chain("SPY", t2, expiry, "580", "570", long_bid="7.80", long_ask="7.90", short_bid="4.10", short_ask="4.20"),
            },
        )
        # Step 3: market selloff (SPY 580 -> 565, baseline loses $1,500 while put debit hedges gain!)
        t3 = ny(2026, 11, 13, 15, 30)
        s3 = MarketSnapshot(
            as_of=t3,
            spots={"XLE": D("87.00"), "XLF": D("45.50"), "SPY": D("565.00")},
            option_chains={
                "XLE": put_chain("XLE", t3, expiry, "92", "87", long_bid="5.50", long_ask="5.60", short_bid="2.20", short_ask="2.30"),
                "XLF": put_chain("XLF", t3, expiry, "48", "45", long_bid="3.00", long_ask="3.10", short_bid="1.00", short_ask="1.10"),
                "SPY": put_chain("SPY", t3, expiry, "580", "570", long_bid="16.50", long_ask="16.60", short_bid="8.80", short_ask="8.90"),
            },
        )

        with tempfile.TemporaryDirectory() as tmp:
            with PaperLedgerStore(Path(tmp) / "hedges.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=scenario, seed=seed, store=store)
                r1, r2, r3 = runner.run_feed([s1, s2, s3])

                self.assertEqual(len(r1.open_results), 0)
                self.assertEqual([res.outcome for res in r2.open_results], ["opened", "opened", "opened"])
                self.assertEqual(len(runner.path.positions), 3)
                # Baseline SPY dropped from 580 to 565 -> baseline_pnl = -1500
                self.assertEqual(r3.mtm.baseline_pnl, D("-1500.00"))
                # Put debit spreads gained on selloff -> overlay_unrealized_pnl > 0, softening combined drawdown
                self.assertGreater(r3.mtm.overlay_unrealized_pnl, D("0"))
                self.assertEqual(r3.mtm.combined_pnl, r3.mtm.baseline_pnl + r3.mtm.overlay_total_pnl)
                self.assertEqual(r3.mtm.combined_nlv, r3.mtm.baseline_nlv + r3.mtm.overlay_total_pnl)

    def test_3dte_loser_cut_and_1545_et_expiry_winner_exit(self):
        expiry = date(2026, 12, 18)  # Friday; 3 trading days before expiry = Tuesday 2026-12-15
        scenario = single_sleeve_scenario("SPY", trigger_spot="580.00", require_cross=False)
        seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())

        # Case A: Loser closed at 3-DTE cut (2026-12-15 15:46 ET)
        t_open = ny(2026, 11, 12, 10, 0)
        t_cut = ny(2026, 12, 15, 15, 46)
        s_open = MarketSnapshot(
            as_of=t_open,
            spots={"SPY": D("581.00")},
            option_chains={"SPY": put_chain("SPY", t_open, expiry, "580", "570", long_bid="7.80", long_ask="7.90", short_bid="4.10", short_ask="4.20")},
        )
        s_loser = MarketSnapshot(
            as_of=t_cut,
            spots={"SPY": D("595.00")},
            option_chains={"SPY": put_chain("SPY", t_cut, expiry, "580", "570", long_bid="0.80", long_ask="0.90", short_bid="0.30", short_ask="0.40")},
        )
        with tempfile.TemporaryDirectory() as tmp:
            with PaperLedgerStore(Path(tmp) / "loser.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=scenario, seed=seed, store=store)
                r_open = runner.step(s_open)
                self.assertEqual(r_open.open_results[0].outcome, "opened")
                r_exit = runner.step(s_loser)
                self.assertEqual(r_exit.exit_results[0].outcome, "closed")
                self.assertEqual(r_exit.exit_results[0].exit.reason, REASON_LOSER)
                self.assertLess(r_exit.exit_results[0].realized_pnl, D("0"))
                self.assertEqual(len(runner.path.positions), 0)

        # Case B: Winner held at 3-DTE cut, then closed at 15:45 ET on expiry day (never exercises!)
        s_winner_3dte = MarketSnapshot(
            as_of=t_cut,
            spots={"SPY": D("565.00")},
            option_chains={"SPY": put_chain("SPY", t_cut, expiry, "580", "570", long_bid="15.40", long_ask="15.50", short_bid="6.20", short_ask="6.30")},
        )
        t_exp = ny(2026, 12, 18, 15, 46)
        s_winner_exp = MarketSnapshot(
            as_of=t_exp,
            spots={"SPY": D("562.00")},
            option_chains={"SPY": put_chain("SPY", t_exp, expiry, "580", "570", long_bid="18.00", long_ask="18.10", short_bid="8.00", short_ask="8.10")},
        )
        with tempfile.TemporaryDirectory() as tmp:
            with PaperLedgerStore(Path(tmp) / "winner.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=scenario, seed=seed, store=store)
                runner.step(s_open)
                r_hold = runner.step(s_winner_3dte)
                self.assertEqual(r_hold.exit_results[0].outcome, "held")
                self.assertEqual(r_hold.exit_results[0].position.loser_checked_on, date(2026, 12, 15))
                r_exp = runner.step(s_winner_exp)
                self.assertEqual(r_exp.exit_results[0].outcome, "closed")
                self.assertEqual(r_exp.exit_results[0].exit.reason, REASON_WINNER)
                self.assertGreater(r_exp.exit_results[0].realized_pnl, D("0"))
                self.assertEqual(len(runner.path.positions), 0)

    def test_checkpoint_resume_and_replay_determinism_identical_state_hash(self):
        expiry = date(2026, 12, 18)
        scenario = single_sleeve_scenario("SPY", trigger_spot="580.00", require_cross=False)
        seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())

        t1 = ny(2026, 11, 12, 10, 0)
        t2 = ny(2026, 12, 15, 15, 46)
        t3 = ny(2026, 12, 18, 15, 46)
        steps = [
            MarketSnapshot(
                as_of=t1,
                spots={"SPY": D("581.00")},
                option_chains={"SPY": put_chain("SPY", t1, expiry, "580", "570", long_bid="7.80", long_ask="7.90", short_bid="4.10", short_ask="4.20")},
            ),
            MarketSnapshot(
                as_of=t2,
                spots={"SPY": D("566.00")},
                option_chains={"SPY": put_chain("SPY", t2, expiry, "580", "570", long_bid="14.90", long_ask="15.00", short_bid="5.80", short_ask="5.90")},
            ),
            MarketSnapshot(
                as_of=t3,
                spots={"SPY": D("562.00")},
                option_chains={"SPY": put_chain("SPY", t3, expiry, "580", "570", long_bid="18.00", long_ask="18.10", short_bid="8.00", short_ask="8.10")},
            ),
        ]

        with tempfile.TemporaryDirectory() as tmp:
            db_continuous = Path(tmp) / "continuous.sqlite3"
            db_resumed = Path(tmp) / "resumed.sqlite3"

            with PaperLedgerStore(db_continuous) as store_a:
                runner_a = ForwardPaperRunner(scenario=scenario, seed=seed, store=store_a)
                out_a = runner_a.run_feed(steps)
                hash_a = runner_a.state_hash
                mtm_a = [m.to_dict() for m in store_a.list_daily_mtm()]

            # Split across 2 restarts: step 1, resume + step 2, resume + step 3
            with PaperLedgerStore(db_resumed) as store_b1:
                r_b1 = ForwardPaperRunner(scenario=scenario, seed=seed, store=store_b1)
                r_b1.step(steps[0])

            with PaperLedgerStore(db_resumed) as store_b2:
                r_b2 = ForwardPaperRunner.resume(scenario=scenario, store=store_b2, seed=seed)
                r_b2.step(steps[1])

            with PaperLedgerStore(db_resumed) as store_b3:
                r_b3 = ForwardPaperRunner.resume(scenario=scenario, store=store_b3, seed=seed)
                out_b3 = r_b3.step(steps[2])
                hash_b = r_b3.state_hash
                mtm_b = [m.to_dict() for m in store_b3.list_daily_mtm()]

            self.assertEqual(hash_a, hash_b)
            self.assertEqual(mtm_a, mtm_b)
            self.assertEqual(out_a[-1].exit_results[0].fill.submission_key, out_b3.exit_results[0].fill.submission_key)
            self.assertEqual(
                out_a[-1].exit_results[0].fill.simulator_state_hash,
                out_b3.exit_results[0].fill.simulator_state_hash,
            )

            # Resume fails closed on scenario mismatch
            other = single_sleeve_scenario("XLE", trigger_spot="92.00")
            with PaperLedgerStore(db_resumed) as store_bad:
                with self.assertRaises(CheckpointError) as ctx:
                    ForwardPaperRunner.resume(scenario=other, store=store_bad)
                self.assertEqual(ctx.exception.code, "scenario_mismatch")

    def test_yaml_parser_rejects_ambiguous_or_malformed_constructs(self):
        with self.assertRaises(ScenarioError):
            parse_simple_yaml("name: test\n\tbad: 1\n")
        with self.assertRaises(ScenarioError):
            parse_simple_yaml("a: 1\na: 2\n")
        with self.assertRaises(ScenarioError):
            parse_simple_yaml("flag: yes\n")
        with self.assertRaises(ScenarioError):
            parse_simple_yaml("anchor: &a 1\n")

    def test_cli_validate_run_resume_and_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            snap_path = root / "snap.fixture"
            snap_path.write_text(json.dumps(ibkr_snapshot_dict()), encoding="utf-8")

            quotes_path = root / "quotes.fixture"
            quotes_payload = {
                "steps": [
                    {
                        "as_of": "2026-11-11T10:30:00-05:00",
                        "spots": {"XLE": "90.00", "XLF": "47.00", "SPY": "575.00"},
                        "option_chains": {},
                    },
                    {
                        "as_of": "2026-11-12T10:30:00-05:00",
                        "spots": {"XLE": "92.50", "XLF": "48.20", "SPY": "581.00"},
                        "option_chains": {
                            "SPY": [
                                {
                                    "expiry": "2026-12-18",
                                    "right": "put",
                                    "strike": "580",
                                    "bid": "7.80",
                                    "ask": "7.90",
                                    "bid_size": 50,
                                    "ask_size": 50,
                                    "delta": "-0.45",
                                },
                                {
                                    "expiry": "2026-12-18",
                                    "right": "put",
                                    "strike": "570",
                                    "bid": "4.10",
                                    "ask": "4.20",
                                    "bid_size": 50,
                                    "ask_size": 50,
                                    "delta": "-0.25",
                                },
                            ]
                        },
                    },
                ]
            }
            quotes_path.write_text(json.dumps(quotes_payload), encoding="utf-8")
            db_path = root / "paper-ledger.sqlite3"

            out = io.StringIO()
            err = io.StringIO()
            rc_val = cli_main(["validate", "--scenario", str(EXAMPLE_YAML), "--snapshot", str(snap_path)], stdout=out, stderr=err)
            self.assertEqual(rc_val, 0, err.getvalue())
            self.assertTrue(json.loads(out.getvalue())["valid"])

            out = io.StringIO()
            err = io.StringIO()
            rc_run = cli_main(
                [
                    "run",
                    "--scenario",
                    str(EXAMPLE_YAML),
                    "--snapshot",
                    str(snap_path),
                    "--quotes",
                    str(quotes_path),
                    "--checkpoint",
                    str(db_path),
                ],
                stdout=out,
                stderr=err,
            )
            self.assertEqual(rc_run, 0, err.getvalue())
            run_data = json.loads(out.getvalue())
            self.assertEqual(run_data["opened"], 1)
            self.assertEqual(run_data["openPositions"], 1)

            # Re-running without --resume fails closed (exit 2)
            rc_dup = cli_main(
                [
                    "run",
                    "--scenario",
                    str(EXAMPLE_YAML),
                    "--snapshot",
                    str(snap_path),
                    "--quotes",
                    str(quotes_path),
                    "--checkpoint",
                    str(db_path),
                ],
                stdout=io.StringIO(),
                stderr=io.StringIO(),
            )
            self.assertEqual(rc_dup, 2)

            # Status prints daily MTM and open positions
            out = io.StringIO()
            err = io.StringIO()
            rc_status = cli_main(["status", "--checkpoint", str(db_path)], stdout=out, stderr=err)
            self.assertEqual(rc_status, 0, err.getvalue())
            status_data = json.loads(out.getvalue())
            self.assertEqual(len(status_data["openPositions"]), 1)
            self.assertEqual(len(status_data["dailyMtm"]), 2)


    def test_early_close_1245_et_otm_expiry_and_past_expiry_alert(self):
        # Friday 2026-11-27 is the day after Thanksgiving (NYSE early close at 13:00 ET -> exit time 12:45 ET)
        early_exp = date(2026, 11, 27)
        scenario = single_sleeve_scenario("SPY", trigger_spot="580.00", require_cross=False, dte_min=10, dte_target=15, dte_max=30)
        seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())
        t_open = ny(2026, 11, 12, 10, 0)
        s_open = MarketSnapshot(
            as_of=t_open,
            spots={"SPY": D("581.00")},
            option_chains={"SPY": put_chain("SPY", t_open, early_exp, "580", "570", long_bid="4.80", long_ask="4.90", short_bid="2.60", short_ask="2.70")},
        )
        # Both legs OTM at 12:46 ET on early-close day -> expires with zero order
        t_early = ny(2026, 11, 27, 12, 46)
        s_otm = MarketSnapshot(
            as_of=t_early,
            spots={"SPY": D("600.00")},
            option_chains={"SPY": put_chain("SPY", t_early, early_exp, "580", "570", long_bid="0.01", long_ask="0.05", short_bid="0.00", short_ask="0.02")},
        )
        with tempfile.TemporaryDirectory() as tmp:
            with PaperLedgerStore(Path(tmp) / "otm.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=scenario, seed=seed, store=store)
                runner.step(s_open)
                res_otm = runner.step(s_otm)
                self.assertEqual(res_otm.exit_results[0].outcome, "expired")
                self.assertEqual(len(runner.path.positions), 0)

        # Past expiry after 13:00 ET close on early-close day -> alert(past_expiry)
        t_late = ny(2026, 11, 27, 14, 0)
        s_late = MarketSnapshot(as_of=t_late, spots={"SPY": D("575.00")}, option_chains={})
        with tempfile.TemporaryDirectory() as tmp:
            with PaperLedgerStore(Path(tmp) / "late.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=scenario, seed=seed, store=store)
                runner.step(s_open)
                res_late = runner.step(s_late)
                self.assertEqual(res_late.exit_results[0].outcome, "alert")
                self.assertEqual(res_late.exit_results[0].refusal_code, "past_expiry")

    def test_portfolio_10pct_cap_and_venue_refusals(self):
        # Portfolio cap set to 3% total -> second 2% spread on another symbol is refused
        expiry = date(2026, 12, 18)
        scenario = ForwardScenario(
            name="portfolio-cap-test",
            venue_model=venue_model(),
            risk=ForwardRiskConfig(total_open_risk_cap_pct=D("2.5")),
            sleeves=(
                SleeveSpec(
                    request_id="req-xle",
                    strategy_id="strat-xle",
                    symbol="XLE",
                    structure="putDebitVertical",
                    dte_min=30,
                    dte_target=38,
                    dte_max=45,
                    width_unit="price",
                    width_value=D("5.00"),
                    anchor_delta=D("0.45"),
                    budget_pct_of_account=D("1.8"),
                    max_loss_pct_of_account=D("2.0"),
                    max_order_size=10,
                    max_position=10,
                    bounce_entry=BounceEntryRule(trigger_spot=D("90.00"), require_cross=False),
                ),
                SleeveSpec(
                    request_id="req-xlf",
                    strategy_id="strat-xlf",
                    symbol="XLF",
                    structure="putDebitVertical",
                    dte_min=30,
                    dte_target=38,
                    dte_max=45,
                    width_unit="price",
                    width_value=D("3.00"),
                    anchor_delta=D("0.45"),
                    budget_pct_of_account=D("1.8"),
                    max_loss_pct_of_account=D("2.0"),
                    max_order_size=15,
                    max_position=15,
                    bounce_entry=BounceEntryRule(trigger_spot=D("47.00"), require_cross=False),
                ),
            ),
        )
        seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())
        t1 = ny(2026, 11, 12, 10, 30)
        snap_ok = MarketSnapshot(
            as_of=t1,
            spots={"XLE": D("92.00"), "XLF": D("48.00")},
            option_chains={
                "XLE": put_chain("XLE", t1, expiry, "92", "87", long_bid="2.80", long_ask="2.90", short_bid="1.10", short_ask="1.20"),
                "XLF": put_chain("XLF", t1, expiry, "48", "45", long_bid="1.70", long_ask="1.80", short_bid="0.65", short_ask="0.75"),
            },
        )
        with tempfile.TemporaryDirectory() as tmp:
            with PaperLedgerStore(Path(tmp) / "cap.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=scenario, seed=seed, store=store)
                res = runner.step(snap_ok)
                self.assertEqual(res.open_results[0].outcome, "opened")
                self.assertEqual(res.open_results[1].outcome, "refused")
                self.assertEqual(res.open_results[1].refusal_code, "portfolio_risk_cap_exceeded")

        # Venue refusal: insufficient_size and quote_stale
        s_small = MarketSnapshot(
            as_of=t1,
            spots={"XLE": D("92.00")},
            option_chains={
                "XLE": put_chain("XLE", t1, expiry, "92", "87", long_bid="2.80", long_ask="2.90", short_bid="1.10", short_ask="1.20", size=1),
            },
        )
        s_stale = MarketSnapshot(
            as_of=t1,
            spots={"XLE": D("92.00")},
            option_chains={
                "XLE": put_chain("XLE", t1, expiry, "92", "87", long_bid="2.80", long_ask="2.90", short_bid="1.10", short_ask="1.20", age=timedelta(seconds=120)),
            },
        )
        with tempfile.TemporaryDirectory() as tmp:
            with PaperLedgerStore(Path(tmp) / "refuse.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=single_sleeve_scenario("XLE", trigger_spot="90.00", width="5.00"), seed=seed, store=store)
                r_small = runner.step(s_small)
                self.assertEqual(r_small.open_results[0].outcome, "refused")
                self.assertEqual(r_small.open_results[0].refusal_code, "insufficient_size")
                r_stale = runner.step(s_stale)
                self.assertEqual(r_stale.open_results[0].outcome, "refused")
                self.assertEqual(r_stale.open_results[0].refusal_code, "quote_stale")

    def test_toml_scenario_loader_and_cooldown_trading_days(self):
        toml_text = """
name = "toml-spy-bounce"
[venue_model]
tick_size = "0.01"
fee_per_contract = "0.65"
slippage_ticks = 1
[risk]
max_loss_pct_per_spread = "2.0"
[[sleeves]]
request_id = "req-spy-toml"
strategy_id = "strat-spy-toml"
symbol = "SPY"
structure = "putDebitVertical"
dte_min = 30
dte_target = 38
dte_max = 45
width_unit = "price"
width_value = "10.00"
anchor_delta = "0.45"
budget_pct_of_account = "1.5"
max_loss_pct_of_account = "2.0"
max_order_size = 5
max_position = 10
[sleeves.bounce_entry]
trigger_spot = "580.00"
direction = "rebound_to_or_above"
require_cross = false
cooldown_trading_days = 3
max_open_positions = 2
"""
        expiry = date(2026, 12, 18)
        seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())
        with tempfile.TemporaryDirectory() as tmp:
            toml_path = Path(tmp) / "scenario.toml"
            toml_path.write_text(toml_text, encoding="utf-8")
            scenario = load_scenario_from_file(toml_path)
            self.assertEqual(scenario.name, "toml-spy-bounce")
            with PaperLedgerStore(Path(tmp) / "cd.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=scenario, seed=seed, store=store)
                t1 = ny(2026, 11, 12, 10, 0)
                t2 = ny(2026, 11, 13, 10, 0)  # 1 trading day later (< 3 cooldown -> skipped)
                r1 = runner.step(
                    MarketSnapshot(
                        as_of=t1,
                        spots={"SPY": D("581.00")},
                        option_chains={"SPY": put_chain("SPY", t1, expiry, "580", "570")},
                    )
                )
                r2 = runner.step(
                    MarketSnapshot(
                        as_of=t2,
                        spots={"SPY": D("582.00")},
                        option_chains={"SPY": put_chain("SPY", t2, expiry, "580", "570")},
                    )
                )
                self.assertEqual(len(r1.open_results), 1)
                self.assertEqual(r1.open_results[0].outcome, "opened")
                self.assertEqual(len(r2.open_results), 0)

    def test_regression_ibkr_real_stk_contract_zero_strike_and_timestamped_expiry(self):
        snap = ibkr_snapshot_dict()
        snap["positions"][0]["contract"] = {
            "secType": "STK",
            "symbol": "SPY",
            "strike": 0.0,
            "right": "",
            "multiplier": "",
            "lastTradeDateOrContractMonth": "",
        }
        snap["positions"].append(
            {
                "account_masked": "U***1234",
                "symbol": "SPY",
                "sec_type": "OPT",
                "currency": "USD",
                "quantity": 1,
                "average_cost": 5.0,
                "contract": {
                    "secType": "OPT",
                    "symbol": "SPY",
                    "lastTradeDateOrContractMonth": "20261218 15:00:00",
                    "right": "P",
                    "strike": 560.0,
                    "multiplier": "100",
                },
                "market_price": 5.0,
                "market_value": 500.0,
            }
        )
        seed = AccountSnapshotSeed.from_mapping(snap)
        self.assertIsNone(seed.positions[0].strike)
        self.assertEqual(seed.positions[1].expiry, date(2026, 12, 18))
        short_risk, all_risk = seed.baseline_option_risk("SPY", date(2026, 11, 12))
        self.assertEqual((short_risk, all_risk), (D("500.0"), D("500.0")))

        # Case-insensitive unmasked account rejected
        with self.assertRaises(SnapshotError) as ctx:
            AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict(account_masked="du1234567"))
        self.assertEqual(ctx.exception.code, "unmasked_account_id")

        # Mismatched multiplier cannot pair short and long baseline options
        mismatch = ibkr_snapshot_dict()
        mismatch["positions"].extend(
            [
                {
                    "symbol": "SPY",
                    "sec_type": "OPT",
                    "currency": "USD",
                    "quantity": 1,
                    "contract": {"lastTradeDateOrContractMonth": "20261218", "right": "P", "strike": 570, "multiplier": "10"},
                    "market_value": 50.0,
                },
                {
                    "symbol": "SPY",
                    "sec_type": "OPT",
                    "currency": "USD",
                    "quantity": -1,
                    "contract": {"lastTradeDateOrContractMonth": "20261218", "right": "P", "strike": 560, "multiplier": "100"},
                    "market_value": -300.0,
                },
            ]
        )
        seed_mm = AccountSnapshotSeed.from_mapping(mismatch)
        with self.assertRaises(SnapshotError) as mm_ctx:
            seed_mm.baseline_option_risk("SPY", date(2026, 11, 12))
        self.assertEqual(mm_ctx.exception.code, "baseline_option_risk_unknown")

    def test_regression_resume_preserves_baseline_carry_and_venue_sequence_after_refusal(self):
        expiry = date(2026, 12, 18)
        # depth_fraction=0.5 causes size=2 quote to hit post-sequence simulator refusal (not_filled) on step 1
        scenario = ForwardScenario(
            name="seq-and-baseline-resume",
            venue_model=venue_model(depth_fraction=D("0.5")),
            risk=ForwardRiskConfig(),
            sleeves=(
                SleeveSpec(
                    request_id="req-spy-seq",
                    strategy_id="strat-spy-seq",
                    symbol="SPY",
                    structure="putDebitVertical",
                    dte_min=30,
                    dte_target=38,
                    dte_max=45,
                    width_unit="price",
                    width_value=D("10.00"),
                    anchor_delta=D("0.45"),
                    budget_pct_of_account=D("1.5"),
                    max_loss_pct_of_account=D("2.0"),
                    max_order_size=10,
                    max_position=10,
                    bounce_entry=BounceEntryRule(trigger_spot=D("580.00"), require_cross=False),
                ),
            ),
        )
        # Seed holds AAPL baseline shares (not in scenario) + SPY
        snap = ibkr_snapshot_dict()
        snap["positions"].append(
            {
                "symbol": "AAPL",
                "sec_type": "STK",
                "currency": "USD",
                "quantity": 100,
                "average_cost": 200.0,
                "market_price": 200.0,
                "market_value": 20000.0,
            }
        )
        seed = AccountSnapshotSeed.from_mapping(snap)
        t1 = ny(2026, 11, 12, 10, 0)
        t2 = ny(2026, 11, 13, 10, 0)
        # Step 1: AAPL marked at 210 (+$1000 baseline), SPY triggers with size=3 (size>=qty=3, depth_fraction=0.5 -> not_filled AFTER _sequence+=1)
        s1 = MarketSnapshot(
            as_of=t1,
            spots={"SPY": D("581.00")},
            option_chains={"SPY": put_chain("SPY", t1, expiry, "580", "570", long_bid="7.80", long_ask="7.90", short_bid="4.10", short_ask="4.20", size=3)},
            baseline_marks={"aapl": D("210.00")},
        )
        # Step 2: AAPL missing from marks (must stay at 210, not revert to 200!), SPY fills with plenty of size
        s2 = MarketSnapshot(
            as_of=t2,
            spots={"SPY": D("581.00")},
            option_chains={"SPY": put_chain("SPY", t2, expiry, "580", "570", long_bid="7.80", long_ask="7.90", short_bid="4.10", short_ask="4.20", size=50)},
        )

        with tempfile.TemporaryDirectory() as tmp:
            db_a = Path(tmp) / "a.sqlite3"
            db_b = Path(tmp) / "b.sqlite3"
            with PaperLedgerStore(db_a) as sa:
                ra = ForwardPaperRunner(scenario=scenario, seed=seed, store=sa)
                out_a = ra.run_feed([s1, s2])
                hash_a = ra.state_hash

            with PaperLedgerStore(db_b) as sb1:
                rb1 = ForwardPaperRunner(scenario=scenario, seed=seed, store=sb1)
                r1 = rb1.step(s1)
                self.assertEqual(r1.open_results[0].refusal_code, "not_filled")
            with PaperLedgerStore(db_b) as sb2:
                rb2 = ForwardPaperRunner.resume(scenario=scenario, store=sb2, seed=seed)
                r2 = rb2.step(s2)
                hash_b = rb2.state_hash

            self.assertEqual(out_a[1].open_results[0].fill.submission_key, r2.open_results[0].fill.submission_key)
            self.assertEqual(out_a[1].mtm.baseline_nlv, r2.mtm.baseline_nlv)
            self.assertEqual(hash_a, hash_b)

            # Direct init on existing checkpoint fails closed (checkpoint_exists)
            with PaperLedgerStore(db_b) as sb_dup:
                with self.assertRaises(CheckpointError) as dup_ctx:
                    ForwardPaperRunner(scenario=scenario, seed=seed, store=sb_dup)
                self.assertEqual(dup_ctx.exception.code, "checkpoint_exists")

    def test_regression_multi_sleeve_same_symbol_candidate_validation_bound_methods_and_stale_expiry_quote(self):
        import functools

        # 1. Bound method and functools.partial wrapping broker client are caught
        class FakeBroker:
            def placeOrder(self):
                pass

            def allow(self, order):
                return None

        broker = FakeBroker()
        with self.assertRaises(BrokerClientForbiddenError):
            assert_broker_free_object(broker.allow, role="policy")
        with self.assertRaises(BrokerClientForbiddenError):
            assert_broker_free_object(functools.partial(lambda b, o: None, broker), role="policy")

        # 2. Candidate validation rejects negative/bool qty, embedded STK leg, synthetic stock call+put, and mismatched expiries
        self.assertFalse(
            validate_defined_risk_option_candidate(
                RawOrderCandidate("SPY", "BAG", "putDebitVertical", legs=({"action": "BUY", "quantity": 1}, {"action": "SELL", "quantity": -1}))
            ).allowed
        )
        self.assertFalse(
            validate_defined_risk_option_candidate(
                RawOrderCandidate("SPY", "BAG", "putDebitVertical", quantity=True)  # type: ignore[arg-type]
            ).allowed
        )
        stk_combo = validate_defined_risk_option_candidate(
            RawOrderCandidate(
                "SPY",
                "BAG",
                "putDebitVertical",
                legs=({"action": "BUY", "sec_type": "STK", "quantity": 1}, {"action": "SELL", "sec_type": "OPT", "quantity": 1}),
            )
        )
        self.assertEqual((stk_combo.allowed, stk_combo.code), (False, "shares_forbidden"))
        synth = validate_defined_risk_option_candidate(
            RawOrderCandidate(
                "SPY",
                "BAG",
                "putDebitVertical",
                legs=({"action": "BUY", "right": "call", "quantity": 1}, {"action": "SELL", "right": "put", "quantity": 1}),
            )
        )
        self.assertFalse(synth.allowed)
        cal = validate_defined_risk_option_candidate(
            RawOrderCandidate(
                "SPY",
                "BAG",
                "putDebitVertical",
                legs=(
                    {"action": "BUY", "right": "put", "expiry": "2026-12-18", "quantity": 1},
                    {"action": "SELL", "right": "put", "expiry": "2027-01-15", "quantity": 1},
                ),
            )
        )
        self.assertFalse(cal.allowed)

        # 3. Two sleeves on the same symbol have independent cross_armed state
        expiry = date(2026, 12, 18)
        dual = ForwardScenario(
            name="dual-spy",
            venue_model=venue_model(),
            risk=ForwardRiskConfig(),
            sleeves=(
                SleeveSpec(
                    request_id="req-spy-rebound",
                    strategy_id="strat-1",
                    symbol="SPY",
                    structure="putDebitVertical",
                    dte_min=30,
                    dte_target=38,
                    dte_max=45,
                    width_unit="price",
                    width_value=D("10.00"),
                    anchor_delta=D("0.45"),
                    budget_pct_of_account=D("0.8"),
                    max_loss_pct_of_account=D("1.0"),
                    max_order_size=5,
                    max_position=5,
                    bounce_entry=BounceEntryRule(trigger_spot=D("580.00"), direction="rebound_to_or_above", require_cross=True),
                ),
                SleeveSpec(
                    request_id="req-spy-pullback",
                    strategy_id="strat-2",
                    symbol="SPY",
                    structure="putDebitVertical",
                    dte_min=30,
                    dte_target=38,
                    dte_max=45,
                    width_unit="price",
                    width_value=D("10.00"),
                    anchor_delta=D("0.45"),
                    budget_pct_of_account=D("0.8"),
                    max_loss_pct_of_account=D("1.0"),
                    max_order_size=5,
                    max_position=5,
                    bounce_entry=BounceEntryRule(trigger_spot=D("590.00"), direction="pullback_to_or_below", require_cross=True),
                ),
            ),
        )
        seed = AccountSnapshotSeed.from_mapping(ibkr_snapshot_dict())
        t1 = ny(2026, 11, 11, 10, 0)
        t2 = ny(2026, 11, 12, 10, 0)
        with tempfile.TemporaryDirectory() as tmp:
            with PaperLedgerStore(Path(tmp) / "dual.sqlite3") as store:
                runner = ForwardPaperRunner(scenario=dual, seed=seed, store=store)
                # Spot 575 (<580) arms rebound ONLY; pullback (trigger 590) was never >590 so stays unarmed
                runner.step(MarketSnapshot(as_of=t1, spots={"SPY": D("575.00")}, option_chains={}))
                r2 = runner.step(
                    MarketSnapshot(
                        as_of=t2,
                        spots={"SPY": D("582.00")},
                        option_chains={"SPY": put_chain("SPY", t2, expiry, "580", "570")},
                    )
                )
                self.assertEqual([r.order.request_id for r in r2.open_results], ["req-spy-rebound"])

            # 4. Stale option quote on expiry day preserves fresh OTM spot -> expires cleanly (no fail-safe close)
            with PaperLedgerStore(Path(tmp) / "stale-exp.sqlite3") as store2:
                runner2 = ForwardPaperRunner(scenario=single_sleeve_scenario("SPY", trigger_spot="580.00", require_cross=False), seed=seed, store=store2)
                runner2.step(
                    MarketSnapshot(
                        as_of=t2,
                        spots={"SPY": D("581.00")},
                        option_chains={"SPY": put_chain("SPY", t2, expiry, "580", "570")},
                    )
                )
                t_exp = ny(2026, 12, 18, 15, 46)
                r_exp = runner2.step(
                    MarketSnapshot(
                        as_of=t_exp,
                        spots={"SPY": D("610.00")},
                        option_chains={"SPY": put_chain("SPY", t_exp, expiry, "580", "570", age=timedelta(minutes=30))},
                    )
                )
                self.assertEqual(r_exp.exit_results[0].outcome, "expired")

            # 5. Corrupt SQLite file returns exit code 2 cleanly (no unhandled traceback)
            bad_db = Path(tmp) / "corrupt.sqlite3"
            bad_db.write_text("not a sqlite database", encoding="utf-8")
            rc_corrupt = cli_main(["status", "--checkpoint", str(bad_db)], stdout=io.StringIO(), stderr=io.StringIO())
            self.assertEqual(rc_corrupt, 2)

            # 6. Empty initialized SQLite DB raises checkpoint_empty cleanly, and resume(..., seed=None) hydrates seed
            empty_db = Path(tmp) / "empty.sqlite3"
            with PaperLedgerStore(empty_db) as empty_store:
                with self.assertRaises(CheckpointError) as emp_ctx:
                    empty_store.load_state()
                self.assertEqual(emp_ctx.exception.code, "checkpoint_empty")
            with PaperLedgerStore(Path(tmp) / "dual.sqlite3") as resume_store:
                resumed_no_seed = ForwardPaperRunner.resume(scenario=dual, store=resume_store)
                self.assertEqual(resumed_no_seed.state_hash, r2.mtm.state_hash)
                self.assertEqual(resumed_no_seed.high_water_nlv, r2.mtm.high_water_nlv)

if __name__ == "__main__":
    unittest.main()
