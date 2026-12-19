"""Unit tests for Calls vs Call Spreads selector and 5-factor conviction gate."""

from __future__ import annotations

import math
from dataclasses import fields
from datetime import UTC, date, datetime

import pytest

from gamma.engines import (
    CallSelectionContext,
    CallVsSpreadConfig,
    OptionsStrategySelector,
    SetupEngine,
    StrategySelectionConstraints,
)
from gamma.engines.calls_vs_spreads import (
    breakeven_pop_proxy,
    check_options_selling_exclusions,
    check_owner_nlv_caps,
    compute_expected_move,
    debit_ratio_within_cap,
    normalize_iv_rank,
    valid_overhead_resistance,
)
from gamma.features.liquidity_features import LiquidityFeatureSnapshot
from gamma.schemas import (
    CandidateCompany,
    MarketStructureSnapshot,
    OptionContractFlow,
    OptionFlowSnapshot,
    ResearchBrief,
    SourceRef,
    VolatilitySnapshot,
)

NOW = datetime(2026, 6, 8, 12, 0, tzinfo=UTC)
EXPIRY_45D = date(2026, 7, 23)  # 45 DTE
EXPIRY_25D = date(2026, 7, 3)  # 25 DTE (< 30 theta cliff)
EXPIRY_120D = date(2026, 10, 6)  # 120 DTE (stock replacement >= 90)
EXPIRY_400D = date(2027, 7, 13)  # 400 DTE (LEAPS >= 365)


def _setup(
    *,
    ticker: str = "MSFT",
    iv_rank: float | None = 0.30,
    front_iv: float | None = 0.25,
    skew_label: str = "balanced",
    term_structure_label: str = "contango",
    resistance_levels: list[float] | None = None,
    event_risk: list[str] | None = None,
):
    return SetupEngine().identify_setup(
        candidate=CandidateCompany(
            ticker=ticker,
            company_name=f"{ticker} Corp",
            theme_ids=["core"],
            why_it_fits="Liquid large-cap test fixture.",
            discovery_score=0.80,
            liquidity_score=0.85,
            options_available=True,
            options_volume=25_000,
            options_open_interest=100_000,
        ),
        research_brief=ResearchBrief(
            ticker=ticker,
            themes=["core"],
            bull_case="Earnings growth supports trend.",
            bear_case="Multiple compression.",
            key_catalysts=["product cycle"],
            key_risks=["macro slowdown"],
            what_would_change_our_mind=["guidance cut"],
            confidence=0.75,
            source_refs=[
                SourceRef(
                    source_type="fixture",
                    title="Research note",
                    timestamp=NOW,
                    confidence=0.8,
                )
            ],
        ),
        flow_snapshot=OptionFlowSnapshot(
            ticker=ticker,
            as_of=NOW,
            total_call_premium=2_000,
            total_put_premium=400,
            notable_contracts=[
                OptionContractFlow(
                    underlying=ticker,
                    expiry=EXPIRY_45D,
                    strike=100,
                    right="call",
                    side="ask",
                    premium=2_000,
                    volume=500,
                    open_interest=2_500,
                )
            ],
            raw={"provider": "quantdata"},
        ),
        market_structure=MarketStructureSnapshot(
            ticker=ticker,
            as_of=NOW,
            timeframe="1d",
            trend_label="uptrend",
            vwap_relation="above_vwap",
            value_area_relation="accepting_above",
            breakout_status="breakout",
            relative_volume=1.3,
            atr_percent=0.02,
            support_levels=[95.0],
            resistance_levels=resistance_levels if resistance_levels is not None else [],
            raw={"spot": 100.0},
        ),
        volatility=VolatilitySnapshot(
            ticker=ticker,
            as_of=NOW,
            iv_rank=iv_rank,
            iv_percentile=iv_rank,
            front_iv=front_iv,
            back_iv=0.27,
            term_structure_label=term_structure_label,  # type: ignore[arg-type]
            skew_label=skew_label,  # type: ignore[arg-type]
            event_risk=event_risk if event_risk is not None else [],
            raw={"provider": "quantdata"},
        ),
        liquidity=LiquidityFeatureSnapshot(
            ticker=ticker,
            as_of=NOW,
            stock_avg_volume=5_000_000,
            stock_relative_volume=1.3,
            option_contract_count=40,
            option_total_open_interest=100_000,
            option_total_volume=25_000,
            median_bid_ask_spread_pct=0.05,
            minimum_viable_contract_count=8,
            passes_minimum_contract_filters=True,
            raw={"provider": "quantdata"},
        ),
        as_of=NOW,
    )


def _contract(
    right: str,
    strike: float,
    *,
    delta: float,
    bid: float,
    ask: float,
    expiry: date = EXPIRY_45D,
    iv: float | None = 0.25,
    theta: float | None = -0.04,
    spot: float | None = 100.0,
    volume: int = 200,
    open_interest: int = 1000,
) -> dict[str, object]:
    row: dict[str, object] = {
        "expiry": expiry.isoformat(),
        "strike": strike,
        "right": right,
        "bid": bid,
        "ask": ask,
        "delta": delta,
        "volume": volume,
        "open_interest": open_interest,
        "implied_volatility": iv,
        "theta": theta,
    }
    if spot is not None:
        row["spot"] = spot
    return row


def _standard_chain(
    *,
    expiry: date = EXPIRY_45D,
    long_bid: float = 3.00,
    long_ask: float = 3.10,
    short_105_bid: float = 1.40,
    short_105_ask: float = 1.50,
    short_110_bid: float = 0.55,
    short_110_ask: float = 0.60,
    long_iv: float = 0.25,
    short_iv: float = 0.25,
    long_theta: float | None = -0.04,
    short_theta: float | None = -0.025,
) -> list[dict[str, object]]:
    return [
        _contract(
            "call",
            100.0,
            delta=0.52,
            bid=long_bid,
            ask=long_ask,
            expiry=expiry,
            iv=long_iv,
            theta=long_theta,
        ),
        _contract(
            "put",
            100.0,
            delta=-0.48,
            bid=2.90,
            ask=3.00,
            expiry=expiry,
            iv=long_iv,
            theta=long_theta,
        ),
        _contract(
            "call",
            105.0,
            delta=0.32,
            bid=short_105_bid,
            ask=short_105_ask,
            expiry=expiry,
            iv=short_iv,
            theta=short_theta,
        ),
        _contract(
            "call",
            110.0,
            delta=0.16,
            bid=short_110_bid,
            ask=short_110_ask,
            expiry=expiry,
            iv=short_iv,
            theta=short_theta,
        ),
    ]


def test_strategy_selection_constraints_remains_ten_fields() -> None:
    """Keep StrategySelectionConstraints unchanged for GammaDecisionAdapter compatibility."""

    assert len(fields(StrategySelectionConstraints)) == 10


def test_low_iv_rv_above_iv_and_fast_move_selects_long_call_with_strong_conviction() -> None:
    setup = _setup(iv_rank=0.22, front_iv=0.24)
    ctx = CallSelectionContext(
        move_pace="fast",
        realized_vol=0.32,
        nlv=50_000.0,
        enforce_conviction_gate=True,
    )
    result = OptionsStrategySelector().select(
        setup=setup,
        option_chain=_standard_chain(long_iv=0.24, long_theta=-0.035),
        as_of=NOW,
        selection_context=ctx,
    )

    assert result.strategy_intent is not None
    assert result.selected_strategy_type == "long_call"
    checks = result.strategy_intent.liquidity_checks
    decision = checks["structure_decision"]
    conviction = checks["conviction_analysis"]
    assert decision["preferred_structure"] == "long_call"
    assert set(decision["long_call_triggers"]) == {
        "rv_above_iv",
        "low_iv_rank",
        "fast_short_move",
    }
    assert conviction["passed"] is True
    assert conviction["conviction_tier"] == "strong"
    assert conviction["factors"]["iv_rank_rv_iv"] == "strong"
    assert conviction["factors"]["expected_move"] == "strong"
    assert conviction["factors"]["theta_drag"] == "strong"
    assert conviction["metrics"]["expected_move_basis"] == "atm_straddle_mid"


def test_high_iv_rank_routes_to_call_debit_spread_at_50_boundary() -> None:
    setup = _setup(iv_rank=0.50, front_iv=0.30)
    result = OptionsStrategySelector().select(
        setup=setup,
        option_chain=_standard_chain(long_iv=0.30, short_iv=0.30),
        as_of=NOW,
        selection_context=CallSelectionContext(enforce_conviction_gate=True),
    )

    assert result.strategy_intent is not None
    assert result.selected_strategy_type == "call_debit_spread"
    decision = result.strategy_intent.liquidity_checks["structure_decision"]
    conviction = result.strategy_intent.liquidity_checks["conviction_analysis"]
    assert "high_iv_rank" in decision["spread_triggers"]
    assert decision["allow_long_call_fallback"] is False
    assert conviction["passed"] is True
    assert conviction["metrics"]["debit_to_width_ratio"] == pytest.approx(0.34)
    assert conviction["metrics"]["spread_vs_call_breakeven_savings"] == pytest.approx(1.4)


def test_slow_move_routes_to_call_debit_spread_and_rv_above_iv_overrides_slow_move() -> None:
    setup = _setup(iv_rank=0.30, front_iv=0.25)
    slow_result = OptionsStrategySelector().select(
        setup=setup,
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(move_pace="slow"),
    )
    assert slow_result.selected_strategy_type == "call_debit_spread"
    assert "slow_gradual_move" in (
        slow_result.strategy_intent.liquidity_checks["structure_decision"]["spread_triggers"]
    )

    rv_override = OptionsStrategySelector().select(
        setup=setup,
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(move_pace="slow", realized_vol=0.34),
    )
    assert rv_override.selected_strategy_type == "long_call"
    assert "warning_rv_above_iv_overrode_slow_move" in (
        rv_override.strategy_intent.liquidity_checks["structure_decision"]["warnings"]
    )


def test_overhead_resistance_anchors_short_call_strike_including_below_20_delta() -> None:
    # Resistance at 110 selects the 110 short call (delta 0.16, above 0.05 floor) instead of 105.
    setup = _setup(iv_rank=0.30, resistance_levels=[110.0, 125.0])
    result = OptionsStrategySelector().select(
        setup=setup,
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(),
    )

    assert result.strategy_intent is not None
    assert result.selected_strategy_type == "call_debit_spread"
    sell_leg = next(leg for leg in result.strategy_intent.legs if leg.side == "sell")
    assert sell_leg.strike == 110.0
    assert result.strategy_intent.liquidity_checks["resistance_target"] == 110.0


def test_rich_otm_call_skew_and_vix_backwardation_trigger_call_debit_spread() -> None:
    # Fair ATM IV 0.25 vs rich OTM call IV 0.30 (+0.05 >= 0.03).
    setup = _setup(iv_rank=0.30, skew_label="balanced")
    skew_res = OptionsStrategySelector().select(
        setup=setup,
        option_chain=_standard_chain(long_iv=0.25, short_iv=0.30),
        as_of=NOW,
        selection_context=CallSelectionContext(),
    )
    assert skew_res.selected_strategy_type == "call_debit_spread"
    assert "rich_otm_call_skew" in (
        skew_res.strategy_intent.liquidity_checks["structure_decision"]["spread_triggers"]
    )

    back_setup = _setup(iv_rank=0.30, term_structure_label="backwardation")
    back_res = OptionsStrategySelector().select(
        setup=back_setup,
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(),
    )
    assert back_res.selected_strategy_type == "call_debit_spread"
    assert "vix_backwardation" in (
        back_res.strategy_intent.liquidity_checks["structure_decision"]["spread_triggers"]
    )


def test_debit_to_width_rejects_exact_50pct_and_iterates_to_valid_wider_pair() -> None:
    assert debit_ratio_within_cap(2.499, 5.0) is True
    assert debit_ratio_within_cap(2.50, 5.0) is False
    assert debit_ratio_within_cap(2.60, 5.0) is False

    # 100/105 pair has debit = 3.10 - 0.60 = 2.50 (exact 50% -> rejected).
    # 100/110 pair has debit = 3.10 - 0.20 = 2.90 on $10 width = 29% (< 50% -> selected!).
    setup = _setup(iv_rank=0.65)
    chain = _standard_chain(
        long_bid=3.00,
        long_ask=3.10,
        short_105_bid=0.60,
        short_105_ask=0.65,
        short_110_bid=0.20,
        short_110_ask=0.22,
    )
    result = OptionsStrategySelector().select(
        setup=setup,
        option_chain=chain,
        as_of=NOW,
        selection_context=CallSelectionContext(),
    )
    assert result.strategy_intent is not None
    assert result.selected_strategy_type == "call_debit_spread"
    sell_leg = next(leg for leg in result.strategy_intent.legs if leg.side == "sell")
    assert sell_leg.strike == 110.0


def test_vol_rich_spread_never_falls_back_to_naked_long_call_when_all_spreads_breach_50pct() -> None:
    # High IVR with only a 54% debit/width pair: must reject cleanly, never fall back to long_call.
    setup = _setup(iv_rank=0.70)
    chain = [
        _contract("call", 100.0, delta=0.52, bid=3.00, ask=3.10),
        _contract("put", 100.0, delta=-0.48, bid=2.90, ask=3.00),
        _contract("call", 105.0, delta=0.32, bid=0.40, ask=0.44),  # debit 2.70 / 5 = 54%
    ]
    result = OptionsStrategySelector().select(
        setup=setup,
        option_chain=chain,
        as_of=NOW,
        selection_context=CallSelectionContext(),
    )
    assert result.strategy_intent is None
    assert any(trade.reason == "debit_to_width_exceeds_50pct" for trade in result.rejected_trades)


def test_options_selling_exclusions_block_short_legs_on_3x_etf_earnings_and_non_holdable() -> None:
    # 1. Exact token matching: "no_earnings" must NOT false-trigger.
    assert check_options_selling_exclusions("MSFT", event_risk=["no_earnings"]) == []
    assert check_options_selling_exclusions("MSFT", event_risk=["earnings_in_3d"]) == [
        "selling_exclusion_earnings_week"
    ]
    assert check_options_selling_exclusions("soxl") == ["selling_exclusion_leveraged_etf"]

    # 2. 3x leveraged ETF (TQQQ) with high IV blocks call_debit_spread and falls back to long_call
    #    (advisory mode), or rejects under strict conviction gate due to IV mismatch.
    tqqq_setup = _setup(ticker="TQQQ", iv_rank=0.68)
    advisory = OptionsStrategySelector().select(
        setup=tqqq_setup,
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(enforce_conviction_gate=False),
    )
    assert advisory.selected_strategy_type == "long_call"
    assert any(
        "selling_exclusion_leveraged_etf" in (t.details or {}).get("exclusion_codes", [])
        for t in advisory.rejected_trades
    )

    # 3. Earnings week blocks short legs and flags earnings_week_iv_crush_risk (blocks when enforced).
    earn_setup = _setup(ticker="AAPL", iv_rank=0.30, event_risk=["earnings_week"])
    earn_strict = OptionsStrategySelector().select(
        setup=earn_setup,
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(enforce_conviction_gate=True),
    )
    assert earn_strict.strategy_intent is None
    assert any(
        "earnings_week_iv_crush_risk" in (t.details or {}).get("failure_codes", [])
        for t in earn_strict.rejected_trades
    )

    # 4. Non-holdable underlying blocks short legs.
    non_hold = OptionsStrategySelector().select(
        setup=_setup(ticker="MEME", iv_rank=0.65),
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(hold_through_30pct_drawdown=False),
    )
    assert non_hold.selected_strategy_type == "long_call"
    assert any(
        "selling_exclusion_drawdown_quality" in (t.details or {}).get("exclusion_codes", [])
        for t in non_hold.rejected_trades
    )


def test_deep_itm_stock_replacement_selects_95_delta_enforces_dte_exclusions_and_2pct_nlv() -> None:
    setup = _setup(ticker="MSFT", iv_rank=0.35, front_iv=0.25)
    chain = [
        # < 90 DTE rejected explicitly
        _contract("call", 70.0, delta=0.95, bid=30.0, ask=30.5, expiry=EXPIRY_45D, volume=0),
        # 120 DTE 0.95 delta deep ITM call (cost $3,100 -> 1.55% of $200k NLV)
        _contract(
            "call",
            70.0,
            delta=0.95,
            bid=30.8,
            ask=31.0,
            expiry=EXPIRY_120D,
            theta=-0.015,
            volume=0,
            open_interest=500,
        ),
        _contract(
            "call",
            80.0,
            delta=0.87,
            bid=21.8,
            ask=22.0,
            expiry=EXPIRY_120D,
            theta=-0.02,
            volume=0,
            open_interest=500,
        ),
    ]
    res = OptionsStrategySelector().select(
        setup=setup,
        option_chain=chain,
        as_of=NOW,
        selection_context=CallSelectionContext(
            intent_mode="stock_replacement",
            nlv=200_000.0,
            enforce_conviction_gate=True,
        ),
    )
    assert res.strategy_intent is not None
    assert res.selected_strategy_type == "long_call"
    assert res.strategy_intent.legs[0].strike == 70.0
    assert res.strategy_intent.dte == 120
    assert res.strategy_intent.max_loss == 3100.0
    checks = res.strategy_intent.liquidity_checks
    assert checks["selection_mode"] == "deep_itm_call"
    assert checks["extrinsic_value"] == pytest.approx(1.0)
    assert checks["conviction_analysis"]["passed"] is True
    assert res.strategy_intent.greeks["lambda"] is not None

    # Fails 2% NLV max-loss gate on smaller $100k account ($3,100 > $2,000).
    small_nlv = OptionsStrategySelector().select(
        setup=setup,
        option_chain=chain,
        as_of=NOW,
        selection_context=CallSelectionContext(
            intent_mode="stock_replacement",
            nlv=100_000.0,
        ),
    )
    assert small_nlv.strategy_intent is None
    assert any(
        "owner_max_loss_2pct_nlv" in (t.details or {}).get("failure_codes", [])
        for t in small_nlv.rejected_trades
    )

    # Blocked on 3x leveraged ETFs and non-holdable names.
    soxl_rep = OptionsStrategySelector().select(
        setup=_setup(ticker="SOXL"),
        option_chain=chain,
        as_of=NOW,
        selection_context=CallSelectionContext(intent_mode="stock_replacement", nlv=200_000.0),
    )
    assert soxl_rep.strategy_intent is None
    assert any(
        "stock_replacement_excluded_leveraged_etf"
        in (t.details or {}).get("exclusion_codes", [])
        for t in soxl_rep.rejected_trades
    )


def test_conviction_gate_handles_missing_theta_positive_theta_dte_warning_and_pop_failure() -> None:
    setup = _setup(iv_rank=0.25, front_iv=0.25)

    # 1. Missing theta -> unavailable (never false Strong); rejects when enforced.
    missing_theta = OptionsStrategySelector().select(
        setup=setup,
        option_chain=_standard_chain(long_theta=None),
        as_of=NOW,
        selection_context=CallSelectionContext(enforce_conviction_gate=True),
    )
    assert missing_theta.strategy_intent is None
    assert any(
        "conviction_missing_theta" in (t.details or {}).get("failure_codes", [])
        for t in missing_theta.rejected_trades
    )

    # 2. Positive net theta on debit spread -> daily_theta_pct == 0.0 ("strong").
    pos_theta = OptionsStrategySelector().select(
        setup=_setup(iv_rank=0.65, front_iv=0.25),
        option_chain=_standard_chain(long_theta=-0.02, short_theta=-0.03),
        as_of=NOW,
        selection_context=CallSelectionContext(enforce_conviction_gate=True),
    )
    assert pos_theta.strategy_intent is not None
    conv = pos_theta.strategy_intent.liquidity_checks["conviction_analysis"]
    assert conv["metrics"]["daily_theta_pct_of_debit"] == 0.0
    assert conv["factors"]["theta_drag"] == "strong"

    # 3. DTE < 30 triggers non-blocking theta_cliff_dte_below_30 warning (does not reject).
    short_dte = OptionsStrategySelector().select(
        setup=setup,
        option_chain=_standard_chain(expiry=EXPIRY_25D, long_theta=-0.05),
        as_of=NOW,
        selection_context=CallSelectionContext(move_pace="fast", enforce_conviction_gate=True),
    )
    assert short_dte.strategy_intent is not None
    conv_short = short_dte.strategy_intent.liquidity_checks["conviction_analysis"]
    assert conv_short["passed"] is True
    assert "theta_cliff_dte_below_30" in conv_short["warning_codes"]
    assert conv_short["conviction_tier"] == "warn"

    # 4. Breakeven outside 1-sigma expected move + low POP rejected when enforced.
    far_chain = [
        _contract("call", 100.0, delta=0.50, bid=1.00, ask=1.05, iv=0.10, theta=-0.01),
        _contract("put", 100.0, delta=-0.50, bid=1.00, ask=1.05, iv=0.10, theta=-0.01),
        _contract("call", 104.0, delta=0.41, bid=2.95, ask=3.05, iv=0.10, theta=-0.01),
    ]
    # Pick 104 call (closer to 0.45 delta target): breakeven = 107.05 vs spot 100, EM ~ 2.57 -> > 2.7 sigma!
    bad_be = OptionsStrategySelector().select(
        setup=_setup(iv_rank=0.25, front_iv=0.10),
        option_chain=far_chain,
        as_of=NOW,
        selection_context=CallSelectionContext(enforce_conviction_gate=True),
    )
    assert bad_be.strategy_intent is None
    long_call_rejections = [
        t for t in bad_be.rejected_trades if (t.details or {}).get("strategy_type") == "long_call"
    ]
    assert long_call_rejections
    failures = long_call_rejections[0].details["failure_codes"]
    assert "conviction_breakeven_exceeds_expected_move" in failures
    assert "conviction_pop_too_low" in failures


def test_helper_edge_cases_and_owner_nlv_cap_fail_closed() -> None:
    assert normalize_iv_rank(None) is None
    assert normalize_iv_rank(math.nan) is None
    assert normalize_iv_rank(-1.0) is None
    assert normalize_iv_rank(101.0) is None
    assert normalize_iv_rank(55.0) == pytest.approx(0.55)
    assert normalize_iv_rank(0.45) == pytest.approx(0.45)

    cfg = CallVsSpreadConfig()
    assert check_owner_nlv_caps(
        entry_debit_usd=100.0,
        max_loss_usd=100.0,
        dte=45,
        context=CallSelectionContext(nlv=0.0),
        config=cfg,
    ) == ["owner_invalid_nlv"]
    assert check_owner_nlv_caps(
        entry_debit_usd=100.0,
        max_loss_usd=100.0,
        dte=45,
        context=CallSelectionContext(nlv=math.nan),
        config=cfg,
    ) == ["owner_invalid_nlv"]
    # Short-DTE 2% per-name premium cap with existing exposure: 1500 + 600 = 2100 > 2000 (2% of 100k)
    assert check_owner_nlv_caps(
        entry_debit_usd=600.0,
        max_loss_usd=600.0,
        dte=45,
        context=CallSelectionContext(nlv=100_000.0, existing_short_dte_premium=1500.0),
        config=cfg,
    ) == ["owner_premium_cap_exceeded"]
    # LEAPS 6% cap allows 3 tranches of <= 2% each (existing 4000 + new 2000 = 6000 <= 6000)
    assert (
        check_owner_nlv_caps(
            entry_debit_usd=2000.0,
            max_loss_usd=2000.0,
            dte=400,
            context=CallSelectionContext(nlv=100_000.0, existing_leaps_premium=4000.0),
            config=cfg,
        )
        == []
    )
    # 6001 exceeds 6% LEAPS cap
    assert check_owner_nlv_caps(
        entry_debit_usd=2000.0,
        max_loss_usd=2000.0,
        dte=400,
        context=CallSelectionContext(nlv=100_000.0, existing_leaps_premium=4001.0),
        config=cfg,
    ) == ["owner_premium_cap_exceeded"]

    # Non-finite resistance ignored; valid lowest resistance above long_strike picked.
    assert (
        valid_overhead_resistance(
            spot=100.0,
            long_strike=100.0,
            resistance_levels=[math.nan, -5.0, 99.0, 100.0, 112.0, 108.0],
            expected_move_val=8.0,
        )
        == 108.0
    )
    assert breakeven_pop_proxy(spot=100.0, breakeven=100.0, sigma=0.25, dte=45) is not None
    assert breakeven_pop_proxy(spot=None, breakeven=100.0, sigma=0.25, dte=45) is None
    em_none, basis = compute_expected_move(
        spot=None, contracts_same_expiry=(), atm_iv=0.25, dte=45
    )
    assert (em_none, basis) == (None, "unavailable")


def test_review_regressions_nan_ivr_nan_theta_zero_buy_iv_and_rv_iv_boundary() -> None:
    # 1. Invalid/NaN/out-of-range iv_rank must not be clamped to 0.0/1.0 before normalize_iv_rank.
    nan_ivr_setup = _setup(iv_rank=math.nan, front_iv=0.25)
    nan_res = OptionsStrategySelector().select(
        setup=nan_ivr_setup,
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(),
    )
    assert nan_res.strategy_intent is not None
    assert nan_res.selected_strategy_type == "long_call"
    conv = nan_res.strategy_intent.liquidity_checks["conviction_analysis"]
    assert conv["metrics"]["iv_rank"] is None
    assert conv["factors"]["iv_rank_rv_iv"] == "unavailable"

    base_setup = _setup(iv_rank=0.30, front_iv=0.25)
    assert base_setup.volatility is not None
    high_oob_setup = base_setup.model_copy(
        update={
            "volatility": base_setup.volatility.model_copy(
                update={"iv_rank": 150.0, "iv_percentile": 150.0}
            )
        }
    )
    oob_res = OptionsStrategySelector().select(
        setup=high_oob_setup,
        option_chain=_standard_chain(),
        as_of=NOW,
        selection_context=CallSelectionContext(),
    )
    assert oob_res.strategy_intent is not None
    assert oob_res.selected_strategy_type == "long_call"
    assert oob_res.strategy_intent.liquidity_checks["conviction_analysis"]["metrics"]["iv_rank"] is None

    # 2. NaN and +inf leg theta must route to unavailable / conviction_missing_theta (never pass/strong).
    for bad_theta in (math.nan, math.inf):
        res_theta = OptionsStrategySelector().select(
            setup=_setup(iv_rank=0.25, front_iv=0.25),
            option_chain=_standard_chain(long_theta=bad_theta),
            as_of=NOW,
            selection_context=CallSelectionContext(enforce_conviction_gate=True),
        )
        assert res_theta.strategy_intent is None
        long_rejs = [
            t
            for t in res_theta.rejected_trades
            if (t.details or {}).get("strategy_type") == "long_call"
        ]
        assert long_rejs
        assert "conviction_missing_theta" in long_rejs[0].details["failure_codes"]

    # 3. Zero/missing sentinel IV (0.0) on long call must NOT trigger rich_otm_call_skew.
    zero_iv_res = OptionsStrategySelector().select(
        setup=_setup(iv_rank=0.30, front_iv=0.25, skew_label="balanced"),
        option_chain=_standard_chain(long_iv=0.0, short_iv=0.25),
        as_of=NOW,
        selection_context=CallSelectionContext(),
    )
    assert zero_iv_res.strategy_intent is not None
    assert zero_iv_res.selected_strategy_type == "long_call"
    assert "rich_otm_call_skew" not in (
        zero_iv_res.strategy_intent.liquidity_checks["structure_decision"]["spread_triggers"]
    )

    # 4. Unrounded RV/IV boundary parity: RV=0.20001, IV=0.25 -> IV/RV = 1.24993 < 1.25;
    #    both router and Factor 1 must agree (long_call passes, no conviction_iv_mismatch).
    boundary_res = OptionsStrategySelector().select(
        setup=_setup(iv_rank=0.35, front_iv=0.25),
        option_chain=_standard_chain(long_iv=0.25, long_theta=-0.03),
        as_of=NOW,
        selection_context=CallSelectionContext(
            realized_vol=0.20001,
            enforce_conviction_gate=True,
        ),
    )
    assert boundary_res.strategy_intent is not None
    assert boundary_res.selected_strategy_type == "long_call"
    b_conv = boundary_res.strategy_intent.liquidity_checks["conviction_analysis"]
    assert b_conv["passed"] is True
    assert "conviction_iv_mismatch" not in b_conv["failure_codes"]
