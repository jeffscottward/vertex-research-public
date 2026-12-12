"""NautilusTrader sandbox ledger reconciliation tests for the forward paper runner.

In the base Python 3.12 run (without nautilus_trader), error-path and guard tests
always run while live Nautilus replay tests skip unless VERTEX_REQUIRE_NAUTILUS=1
(enforced in ci-suites-nautilus.txt with nautilus-trader 1.227.0).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal
import importlib.util
import os
from pathlib import Path
import tempfile
from unittest import mock

import pytest

from vertex_execution.paper_deploy import (
    AccountSnapshotSeed,
    BounceEntryRule,
    BrokerClientForbiddenError,
    ForwardPaperRunner,
    ForwardRiskConfig,
    ForwardScenario,
    MarketSnapshot,
    NautilusSandboxLedger,
    NautilusSandboxUnavailable,
    OptionChainQuote,
    PaperLedgerStore,
    PaperVenueModel,
    SleeveSpec,
    assert_nautilus_sandbox_only,
)
from vertex_execution.paper_deploy.calendar import NEW_YORK

D = Decimal
HAS_NAUTILUS = importlib.util.find_spec("nautilus_trader") is not None
REQUIRE_NAUTILUS = os.environ.get("VERTEX_REQUIRE_NAUTILUS") == "1"


def _ny(year: int, month: int, day: int, hour: int, minute: int) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=NEW_YORK)


def _require_nautilus_or_skip() -> None:
    if HAS_NAUTILUS:
        return
    if REQUIRE_NAUTILUS:
        pytest.fail("VERTEX_REQUIRE_NAUTILUS=1 but nautilus_trader is not installed")
    pytest.skip("nautilus_trader not installed in base venv")


def test_missing_nautilus_raises_unavailable_cleanly() -> None:
    with mock.patch("importlib.import_module", side_effect=ModuleNotFoundError("no nautilus")):
        with pytest.raises(NautilusSandboxUnavailable):
            NautilusSandboxLedger(D("100000"))


def test_sandbox_guard_rejects_non_sandbox_client_class() -> None:
    class MockLiveClient:
        pass

    MockLiveClient.__module__ = "nautilus_trader.live.execution_client"
    with pytest.raises(BrokerClientForbiddenError) as exc:
        assert_nautilus_sandbox_only(MockLiveClient())
    assert exc.value.code == "nautilus_client_not_sandbox"


def test_nautilus_sandbox_ledger_reconciles_open_close_and_resume() -> None:
    _require_nautilus_or_skip()

    from nautilus_trader.adapters.sandbox.config import SandboxExecutionClientConfig

    cfg = SandboxExecutionClientConfig(
        venue="SIMPAPER",
        starting_balances=["100000.00 USD"],
        oms_type="NETTING",
        account_type="CASH",
    )
    assert_nautilus_sandbox_only(cfg)

    expiry = date(2026, 12, 18)
    scenario = ForwardScenario(
        name="nautilus-sandbox-parity",
        venue_model=PaperVenueModel(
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
        ),
        risk=ForwardRiskConfig(),
        sleeves=(
            SleeveSpec(
                request_id="req-spy-nt",
                strategy_id="strat-spy-nt",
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
                bounce_entry=BounceEntryRule(
                    trigger_spot=D("580.00"),
                    direction="rebound_to_or_above",
                    require_cross=False,
                    cooldown_trading_days=1,
                ),
            ),
        ),
    )
    seed = AccountSnapshotSeed.from_mapping(
        {
            "account_masked": "U***9999",
            "nlv": "100000.00",
            "cash": "100000.00",
            "as_of": "2026-11-11T16:00:00Z",
            "positions": [],
        }
    )

    t_open = _ny(2026, 11, 12, 10, 0)
    t_close = _ny(2026, 12, 15, 15, 46)  # 3-DTE loser cut
    step_open = MarketSnapshot(
        as_of=t_open,
        spots={"SPY": D("581.00")},
        option_chains={
            "SPY": (
                OptionChainQuote("SPY", expiry, "put", D("580"), D("7.80"), D("7.90"), 50, 50, t_open - timedelta(seconds=1), D("-0.45")),
                OptionChainQuote("SPY", expiry, "put", D("570"), D("4.10"), D("4.20"), 50, 50, t_open - timedelta(seconds=1), D("-0.25")),
            )
        },
    )
    step_close = MarketSnapshot(
        as_of=t_close,
        spots={"SPY": D("595.00")},
        option_chains={
            "SPY": (
                OptionChainQuote("SPY", expiry, "put", D("580"), D("0.80"), D("0.90"), 50, 50, t_close - timedelta(seconds=1), D("-0.10")),
                OptionChainQuote("SPY", expiry, "put", D("570"), D("0.30"), D("0.40"), 50, 50, t_close - timedelta(seconds=1), D("-0.05")),
            )
        },
    )

    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "nt-paper.sqlite3"
        with PaperLedgerStore(db) as store:
            runner = ForwardPaperRunner(
                scenario=scenario,
                seed=seed,
                store=store,
                ledger_backend="nautilus-sandbox",
            )
            r1 = runner.step(step_open)
            assert r1.open_results[0].outcome == "opened"
            assert r1.nautilus_reconciliation is not None
            assert r1.nautilus_reconciliation.fills_replayed == 1
            assert r1.nautilus_reconciliation.delta <= D("0.01")

        # Resume and close via 3-DTE loser cut -> Nautilus replays both fills and matches cash
        with PaperLedgerStore(db) as store2:
            resumed = ForwardPaperRunner.resume(
                scenario=scenario,
                store=store2,
                seed=seed,
                ledger_backend="nautilus-sandbox",
            )
            r2 = resumed.step(step_close)
            assert r2.exit_results[0].outcome == "closed"
            assert r2.nautilus_reconciliation is not None
            assert r2.nautilus_reconciliation.fills_replayed == 2
            assert r2.nautilus_reconciliation.delta <= D("0.01")
            assert r2.nautilus_reconciliation.nautilus_overlay_cash == pytest.approx(resumed.overlay_cash, abs=D("0.01"))
