"""Rules-first options strategy selection from QuantData option chains."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from gamma.schemas import (
    OptionLeg,
    OptionsStrategyIntent,
    QuoteProvenance,
    RejectedTrade,
    SchemaModel,
    TradeSetup,
    artifact_hash,
)
from gamma.engines.bridgingcycles_short_strangle import (
    BridgingCyclesShortStrangleDefinition,
)
from gamma.engines.calls_vs_spreads import (
    SHORT_LEG_STRATEGY_TYPES,
    CallSelectionContext,
    CallStructureDecision,
    CallVsSpreadConfig,
    check_options_selling_exclusions,
    check_owner_nlv_caps,
    check_stock_replacement_exclusions,
    compute_expected_move,
    debit_ratio_within_cap,
    decide_bullish_call_structure,
    evaluate_conviction,
    valid_overhead_resistance,
)
from gamma.schemas.options import StrategyType

OptionRight = Literal["call", "put"]
PROVIDER_BACKED_QUOTE_SOURCES = {
    "provider_nbbo",
    "nbbo",
    "quantdata",
    "quantdata_option_chain",
}
SYNTHETIC_QUOTE_SOURCES = {"last_trade_synthetic_spread"}
OFFLINE_QUOTE_SOURCES = {
    "offline_replay",
    "offline_replay_quote",
    "offline_fixture",
    "offline_fixtures",
}
MISSING_QUOTE_PROVENANCE = "missing_quote_provenance"
QUOTE_MAX_AGE = timedelta(minutes=20)
QUOTE_MAX_FUTURE_SKEW = timedelta(minutes=2)
OBSERVED_QUOTE_TIMESTAMP_KEYS = (
    "quote_observed_at",
    "observed_at",
    "as_of",
    "timestamp",
)
FETCHED_QUOTE_TIMESTAMP_KEYS = ("quote_fetched_at", "fetched_at")
QUOTE_ENDPOINT_KEYS = (
    "provider_endpoint",
    "quote_provider_endpoint",
    "endpoint",
)
QUOTE_TRACE_KEYS = ("trace_id", "provider_trace_id", "quote_trace_id")



@dataclass(frozen=True)
class StrategySelectionConstraints:
    """Contract selection limits for rules-first strategy construction."""

    min_dte: int = 21
    max_dte: int = 75
    call_delta_target: float = 0.45
    put_delta_target: float = -0.45
    max_delta_deviation: float = 0.25
    max_bid_ask_spread_pct: float = 0.20
    min_open_interest: int = 100
    min_volume: int = 10
    max_premium: float = 500.0
    max_loss: float = 500.0


def option_lambda(
    delta: float | None,
    spot: float | None,
    option_price: float | None,
) -> float | None:
    """Options Lambda (elasticity / omega): delta * (spot / option_price).

    Returns None when any input is missing/non-finite or when spot <= 0 or option_price <= 0.
    """
    if (
        delta is None
        or spot is None
        or option_price is None
        or not math.isfinite(delta)
        or not math.isfinite(spot)
        or not math.isfinite(option_price)
        or spot <= 0
        or option_price <= 0
    ):
        return None
    value = (delta * spot) / option_price
    return value if math.isfinite(value) else None


@dataclass(frozen=True)
class OptionChainContract:
    """Normalized option-chain row sourced from QuantData."""

    expiry: date
    strike: float
    right: OptionRight
    bid: float
    ask: float
    volume: int
    open_interest: int
    delta: float
    gamma: float | None = None
    theta: float | None = None
    vega: float | None = None
    option_lambda: float | None = None
    implied_volatility: float | None = None
    raw: dict[str, Any] | None = None

    @property
    def mid(self) -> float:
        return (self.bid + self.ask) / 2

    @property
    def spread_pct(self) -> float:
        return (self.ask - self.bid) / self.mid if self.mid else 1.0

    def lambda_at(self, spot: float | None) -> float | None:
        return option_lambda(self.delta, spot, self.mid)
class StrategySelectionResult(SchemaModel):
    """Selected strategy intent plus deterministic rejection trail."""

    setup: TradeSetup
    strategy_intent: OptionsStrategyIntent | None = None
    rejected_trades: list[RejectedTrade]
    selected_strategy_type: StrategyType | None = None
    financial_datasets_context_used: bool = False


class OptionsStrategySelector:
    """Select an options expression from a setup and real option chain."""

    def __init__(
        self,
        *,
        constraints: StrategySelectionConstraints | None = None,
        short_strangle_definition: BridgingCyclesShortStrangleDefinition | None = None,
        calls_vs_spreads_config: CallVsSpreadConfig | None = None,
    ) -> None:
        self._constraints = constraints or StrategySelectionConstraints()
        self._short_strangle_definition = short_strangle_definition
        self._calls_vs_spreads_config = calls_vs_spreads_config

    def select(
        self,
        *,
        setup: TradeSetup,
        option_chain: Sequence[Mapping[str, Any]],
        as_of: datetime | None = None,
        financial_datasets_context: Mapping[str, Any] | None = None,
        selection_context: CallSelectionContext | None = None,
    ) -> StrategySelectionResult:
        """Return a selected intent or a rejection trail without fabricating legs."""

        rejected: list[RejectedTrade] = []
        selection_time = _selection_time(setup, as_of)
        if setup.rejection_reasons:
            return self._result(
                setup=setup,
                rejected_trades=[
                    _rejected(
                        setup,
                        "setup rejected before strategy selection",
                        {"setup_rejection_reasons": setup.rejection_reasons},
                    )
                ],
                financial_datasets_context=financial_datasets_context,
            )
        if not option_chain:
            return self._result(
                setup=setup,
                rejected_trades=[_rejected(setup, "missing option chain")],
                financial_datasets_context=financial_datasets_context,
            )

        contracts, parse_rejections = _normalize_contracts(option_chain, setup)
        rejected.extend(parse_rejections)
        cfg = self._calls_vs_spreads_config or CallVsSpreadConfig()

        if (
            setup.direction == "bullish"
            and selection_context is not None
            and selection_context.intent_mode == "stock_replacement"
        ):
            return self._select_stock_replacement(
                setup=setup,
                contracts=contracts,
                as_of=selection_time,
                rejected=rejected,
                context=selection_context,
                config=cfg,
                financial_datasets_context=financial_datasets_context,
            )

        eligible, constraint_rejections = _eligible_contracts(
            contracts,
            as_of=selection_time,
            constraints=self._constraints,
            setup=setup,
        )
        rejected.extend(constraint_rejections)
        if not eligible:
            rejected.append(
                _rejected(
                    setup,
                    "no contracts satisfied constraints",
                    {"constraints": asdict(self._constraints)},
                )
            )
            return self._result(
                setup=setup,
                rejected_trades=rejected,
                financial_datasets_context=financial_datasets_context,
            )

        use_multi_signal = setup.direction == "bullish" and (
            selection_context is not None
            or self._calls_vs_spreads_config is not None
        )
        if use_multi_signal:
            return self._select_bullish_calls_vs_spreads(
                setup=setup,
                all_contracts=contracts,
                eligible=eligible,
                as_of=selection_time,
                rejected=rejected,
                context=selection_context or CallSelectionContext(),
                config=cfg,
                financial_datasets_context=financial_datasets_context,
            )

        event_risk = setup.volatility.event_risk if setup.volatility is not None else ()
        selling_exclusions = check_options_selling_exclusions(
            setup.ticker,
            event_risk=event_risk,
            context=selection_context,
        )
        order = list(_strategy_order(setup))
        if (
            selling_exclusions
            and setup.direction == "bullish"
            and "long_call" not in order
        ):
            order.append("long_call")

        for strategy_type in order:
            if selling_exclusions and strategy_type in SHORT_LEG_STRATEGY_TYPES:
                rejected.append(
                    _rejected(
                        setup,
                        f"{strategy_type} rejected by options-selling exclusions",
                        {
                            "strategy_type": strategy_type,
                            "exclusion_codes": selling_exclusions,
                        },
                    )
                )
                continue
            intent = _build_strategy_intent(
                setup=setup,
                strategy_type=strategy_type,
                contracts=eligible,
                as_of=selection_time,
                constraints=self._constraints,
                short_strangle_definition=self._short_strangle_definition,
                max_debit_to_width_ratio=cfg.max_debit_to_width_ratio,
            )
            if intent is not None:
                return self._result(
                    setup=setup,
                    strategy_intent=intent,
                    selected_strategy_type=strategy_type,
                    rejected_trades=rejected,
                    financial_datasets_context=financial_datasets_context,
                )
            rejected.append(
                _rejected(
                    setup,
                    f"{strategy_type} rejected by deterministic constraints",
                    {"strategy_type": strategy_type},
                )
            )

        return self._result(
            setup=setup,
            rejected_trades=rejected,
            financial_datasets_context=financial_datasets_context,
        )

    def _select_stock_replacement(
        self,
        *,
        setup: TradeSetup,
        contracts: Sequence[OptionChainContract],
        as_of: datetime,
        rejected: list[RejectedTrade],
        context: CallSelectionContext,
        config: CallVsSpreadConfig,
        financial_datasets_context: Mapping[str, Any] | None,
    ) -> StrategySelectionResult:
        exclusions = check_stock_replacement_exclusions(setup.ticker, context=context)
        if exclusions:
            rejected.append(
                _rejected(
                    setup,
                    "stock replacement blocked by underlying exclusions",
                    {"exclusion_codes": exclusions},
                )
            )
            return self._result(
                setup=setup,
                rejected_trades=rejected,
                financial_datasets_context=financial_datasets_context,
            )

        eligible_calls: list[OptionChainContract] = []
        for contract in contracts:
            if contract.right != "call":
                continue
            dte = _dte(contract, as_of)
            if dte < config.stock_replacement_min_dte:
                rejected.append(
                    _rejected(
                        setup,
                        "stock_replacement_dte_below_90",
                        {"expiry": contract.expiry.isoformat(), "strike": contract.strike, "dte": dte},
                    )
                )
                continue
            if contract.spread_pct > self._constraints.max_bid_ask_spread_pct:
                rejected.append(
                    _rejected(
                        setup,
                        "contract bid/ask spread too wide",
                        {"expiry": contract.expiry.isoformat(), "strike": contract.strike},
                    )
                )
                continue
            if contract.open_interest < self._constraints.min_open_interest:
                rejected.append(
                    _rejected(
                        setup,
                        "contract open interest below minimum",
                        {"expiry": contract.expiry.isoformat(), "strike": contract.strike},
                    )
                )
                continue
            if contract.volume < config.stock_replacement_min_volume:
                rejected.append(
                    _rejected(
                        setup,
                        "contract volume below minimum",
                        {"expiry": contract.expiry.isoformat(), "strike": contract.strike},
                    )
                )
                continue
            if not (
                config.stock_replacement_min_delta
                <= contract.delta
                <= config.stock_replacement_max_delta
            ):
                rejected.append(
                    _rejected(
                        setup,
                        "stock_replacement_delta_out_of_range",
                        {
                            "expiry": contract.expiry.isoformat(),
                            "strike": contract.strike,
                            "delta": contract.delta,
                        },
                    )
                )
                continue
            eligible_calls.append(contract)

        if not eligible_calls:
            rejected.append(
                _rejected(
                    setup,
                    "no deep ITM calls satisfied stock replacement constraints",
                    {"min_dte": config.stock_replacement_min_dte},
                )
            )
            return self._result(
                setup=setup,
                rejected_trades=rejected,
                financial_datasets_context=financial_datasets_context,
            )

        chosen = min(
            eligible_calls,
            key=lambda c: (
                abs(c.delta - config.stock_replacement_delta_target),
                c.spread_pct,
                c.strike,
            ),
        )
        max_loss = round(chosen.ask * 100.0, 2)
        dte = _dte(chosen, as_of)
        if context.nlv is None and config.stock_replacement_max_loss is not None:
            if max_loss > config.stock_replacement_max_loss:
                rejected.append(
                    _rejected(
                        setup,
                        "stock_replacement_max_loss_exceeded",
                        {"max_loss": max_loss, "limit": config.stock_replacement_max_loss},
                    )
                )
                return self._result(
                    setup=setup,
                    rejected_trades=rejected,
                    financial_datasets_context=financial_datasets_context,
                )

        same_expiry = [c for c in contracts if c.expiry == chosen.expiry]
        spot = _underlying_spot(setup, same_expiry) or _underlying_spot(setup, contracts)
        atm_iv = (
            _atm_implied_volatility(setup, same_expiry, spot)
            if spot is not None
            else (
                float(setup.volatility.front_iv)
                if setup.volatility is not None and setup.volatility.front_iv
                else chosen.implied_volatility
            )
        )
        em_val, em_basis = compute_expected_move(
            spot=spot,
            contracts_same_expiry=same_expiry,
            atm_iv=atm_iv,
            dte=dte,
        )
        breakeven = round(chosen.strike + chosen.ask, 4)
        raw_ivr = _raw_iv_rank(setup)
        decision = decide_bullish_call_structure(
            ticker=setup.ticker,
            iv_rank=raw_ivr,
            atm_iv=atm_iv,
            skew_label=setup.volatility.skew_label if setup.volatility else "unknown",
            term_structure_label=(
                setup.volatility.term_structure_label if setup.volatility else "unknown"
            ),
            resistance_target=None,
            otm_call_iv_spread=None,
            event_risk=setup.volatility.event_risk if setup.volatility else (),
            context=context,
            config=config,
        )
        conviction = evaluate_conviction(
            structure="deep_itm_call",
            spot=spot,
            dte=dte,
            entry_debit_per_share=chosen.ask,
            breakeven=breakeven,
            long_leg=chosen,
            short_leg=None,
            iv_rank=raw_ivr,
            atm_iv=atm_iv,
            expected_move_val=em_val,
            expected_move_basis=em_basis,
            context=context,
            config=config,
        )
        cap_failures = check_owner_nlv_caps(
            entry_debit_usd=max_loss,
            max_loss_usd=max_loss,
            dte=dte,
            context=context,
            config=config,
        )
        enforce = (
            context.enforce_conviction_gate
            if context.enforce_conviction_gate is not None
            else config.enforce_conviction_gate
        )
        if cap_failures or (enforce and not conviction.passed):
            rejected.append(
                _rejected(
                    setup,
                    "deep_itm_call rejected by owner or conviction gate",
                    {
                        "selection_mode": "deep_itm_call",
                        "failure_codes": list(conviction.failure_codes),
                        "conviction_analysis": conviction.to_dict(),
                    },
                )
            )
            return self._result(
                setup=setup,
                rejected_trades=rejected,
                financial_datasets_context=financial_datasets_context,
            )

        intent = _intent(
            setup=setup,
            strategy_type="long_call",
            legs=[_leg("buy", chosen)],
            contracts=[chosen],
            max_loss=max_loss,
            max_profit=None,
            net_debit_or_credit=-max_loss,
            breakevens=[breakeven],
            dte=dte,
            as_of=as_of,
            constraints=self._constraints,
            extra_checks={
                "selection_mode": "deep_itm_call",
                "structure_decision": decision.to_dict(),
                "conviction_analysis": conviction.to_dict(),
                "extrinsic_value": conviction.metrics["extrinsic_value"],
            },
        )
        return self._result(
            setup=setup,
            strategy_intent=intent,
            selected_strategy_type="long_call",
            rejected_trades=rejected,
            financial_datasets_context=financial_datasets_context,
        )

    def _select_bullish_calls_vs_spreads(
        self,
        *,
        setup: TradeSetup,
        all_contracts: Sequence[OptionChainContract],
        eligible: Sequence[OptionChainContract],
        as_of: datetime,
        rejected: list[RejectedTrade],
        context: CallSelectionContext,
        config: CallVsSpreadConfig,
        financial_datasets_context: Mapping[str, Any] | None,
    ) -> StrategySelectionResult:
        eligible_calls = [c for c in eligible if c.right == "call"]
        ref_call = _best_contract(
            eligible_calls,
            target_delta=self._constraints.call_delta_target,
        )
        spot = _underlying_spot(setup, all_contracts)
        ref_expiry = ref_call.expiry if ref_call is not None else (
            eligible[0].expiry if eligible else None
        )
        same_expiry_all = (
            [c for c in all_contracts if c.expiry == ref_expiry]
            if ref_expiry is not None
            else list(all_contracts)
        )
        ref_dte = _dte(ref_call, as_of) if ref_call is not None else _dte(eligible[0], as_of)
        atm_iv = (
            _atm_implied_volatility(setup, same_expiry_all, spot)
            if spot is not None
            else (
                float(setup.volatility.front_iv)
                if setup.volatility is not None and setup.volatility.front_iv
                else (ref_call.implied_volatility if ref_call is not None else None)
            )
        )
        em_val, em_basis = compute_expected_move(
            spot=spot,
            contracts_same_expiry=same_expiry_all,
            atm_iv=atm_iv,
            dte=ref_dte,
        )
        resistance_levels = (
            setup.market_structure.resistance_levels
            if setup.market_structure is not None
            else ()
        )
        resistance_target = (
            valid_overhead_resistance(
                spot=spot,
                long_strike=ref_call.strike,
                resistance_levels=resistance_levels,
                expected_move_val=em_val,
            )
            if ref_call is not None
            else None
        )

        # Build candidate call debit spread pairs from full parsed same-expiry contracts
        # (short leg allows delta >= short_leg_min_delta) before routing so call skew has zero circularity.
        short_candidates = _eligible_short_call_legs(
            all_contracts,
            as_of=as_of,
            constraints=self._constraints,
            min_delta=config.short_leg_min_delta,
        )
        ranked_pairs = _ranked_call_debit_pairs(
            long_calls=eligible_calls,
            short_calls=short_candidates,
            constraints=self._constraints,
            resistance_target=resistance_target,
        )
        otm_iv_spread: float | None = None
        if ranked_pairs:
            top_buy, top_sell = ranked_pairs[0]
            buy_iv = top_buy.implied_volatility
            sell_iv = top_sell.implied_volatility
            if (
                buy_iv is not None
                and sell_iv is not None
                and math.isfinite(buy_iv)
                and math.isfinite(sell_iv)
                and buy_iv > 0.0
                and sell_iv > 0.0
            ):
                otm_iv_spread = round(sell_iv - buy_iv, 6)

        raw_ivr = _raw_iv_rank(setup)
        event_risk = setup.volatility.event_risk if setup.volatility is not None else ()
        decision = decide_bullish_call_structure(
            ticker=setup.ticker,
            iv_rank=raw_ivr,
            atm_iv=atm_iv,
            skew_label=setup.volatility.skew_label if setup.volatility else "unknown",
            term_structure_label=(
                setup.volatility.term_structure_label if setup.volatility else "unknown"
            ),
            resistance_target=resistance_target,
            otm_call_iv_spread=otm_iv_spread,
            event_risk=event_risk,
            context=context,
            config=config,
        )
        if decision.short_leg_exclusions:
            rejected.append(
                _rejected(
                    setup,
                    "call_debit_spread rejected by options-selling exclusions",
                    {
                        "strategy_type": "call_debit_spread",
                        "exclusion_codes": list(decision.short_leg_exclusions),
                    },
                )
            )

        long_call_be_ref = (
            round(ref_call.strike + ref_call.ask, 4) if ref_call is not None else None
        )
        enforce = (
            context.enforce_conviction_gate
            if context.enforce_conviction_gate is not None
            else config.enforce_conviction_gate
        )

        for strategy_name in decision.strategy_order:
            strategy_type: StrategyType = (
                "call_debit_spread"
                if strategy_name == "call_debit_spread"
                else "long_call"
            )
            intent, candidate_legs, fail_reason = _build_bullish_candidate(
                setup=setup,
                strategy_type=strategy_type,
                eligible_calls=eligible_calls,
                ranked_pairs=ranked_pairs,
                as_of=as_of,
                constraints=self._constraints,
                config=config,
            )
            if intent is None or candidate_legs is None:
                rejected.append(
                    _rejected(
                        setup,
                        fail_reason
                        or f"{strategy_type} rejected by deterministic constraints",
                        {
                            "strategy_type": strategy_type,
                            "structure_decision": decision.to_dict(),
                        },
                    )
                )
                continue

            long_leg, short_leg = candidate_legs
            expiry_contracts = [c for c in all_contracts if c.expiry == long_leg.expiry]
            cand_atm_iv = (
                _atm_implied_volatility(setup, expiry_contracts, spot)
                if spot is not None
                else atm_iv
            )
            cand_em, cand_em_basis = compute_expected_move(
                spot=spot,
                contracts_same_expiry=expiry_contracts,
                atm_iv=cand_atm_iv,
                dte=intent.dte,
            )
            entry_debit_per_share = round(abs(intent.net_debit_or_credit) / 100.0, 4)
            conviction = evaluate_conviction(
                structure=strategy_type,
                spot=spot,
                dte=intent.dte,
                entry_debit_per_share=entry_debit_per_share,
                breakeven=intent.breakevens[0],
                long_leg=long_leg,
                short_leg=short_leg,
                iv_rank=raw_ivr,
                atm_iv=cand_atm_iv,
                expected_move_val=cand_em,
                expected_move_basis=cand_em_basis,
                context=context,
                config=config,
                short_leg_exclusions=decision.short_leg_exclusions,
                long_call_breakeven_ref=long_call_be_ref,
            )
            cap_failures = check_owner_nlv_caps(
                entry_debit_usd=intent.max_loss,
                max_loss_usd=intent.max_loss,
                dte=intent.dte,
                context=context,
                config=config,
            )
            if cap_failures or (enforce and not conviction.passed):
                rejected.append(
                    _rejected(
                        setup,
                        f"{strategy_type} rejected by owner or conviction gate",
                        {
                            "strategy_type": strategy_type,
                            "failure_codes": list(conviction.failure_codes),
                            "conviction_analysis": conviction.to_dict(),
                            "structure_decision": decision.to_dict(),
                        },
                    )
                )
                continue

            intent.liquidity_checks.update(
                {
                    "selection_mode": strategy_type,
                    "structure_decision": decision.to_dict(),
                    "conviction_analysis": conviction.to_dict(),
                    "resistance_target": resistance_target,
                }
            )
            return self._result(
                setup=setup,
                strategy_intent=intent,
                selected_strategy_type=strategy_type,
                rejected_trades=rejected,
                financial_datasets_context=financial_datasets_context,
            )

        return self._result(
            setup=setup,
            rejected_trades=rejected,
            financial_datasets_context=financial_datasets_context,
        )

    def _result(
        self,
        *,
        setup: TradeSetup,
        rejected_trades: list[RejectedTrade],
        financial_datasets_context: Mapping[str, Any] | None,
        strategy_intent: OptionsStrategyIntent | None = None,
        selected_strategy_type: StrategyType | None = None,
    ) -> StrategySelectionResult:
        return StrategySelectionResult(
            setup=setup,
            strategy_intent=strategy_intent,
            rejected_trades=rejected_trades,
            selected_strategy_type=selected_strategy_type,
            financial_datasets_context_used=bool(financial_datasets_context),
        )


def _normalize_contracts(
    option_chain: Sequence[Mapping[str, Any]],
    setup: TradeSetup,
) -> tuple[list[OptionChainContract], list[RejectedTrade]]:
    contracts: list[OptionChainContract] = []
    rejected: list[RejectedTrade] = []
    for index, row in enumerate(option_chain):
        try:
            contracts.append(_contract_from_row(row))
        except ValueError as exc:
            rejected.append(
                _rejected(
                    setup,
                    "invalid option-chain row",
                    {"row_index": index, "error": str(exc)},
                )
            )
    return contracts, rejected


def _contract_from_row(row: Mapping[str, Any]) -> OptionChainContract:
    expiry = _date_value(row, "expiry", "expiration", "expirationDate", "expiryDate")
    strike = _float_value(row, "strike", "strikePrice", "strike_price")
    right = _right_value(row, "right", "contractType", "optionType", "putCall")
    bid = _float_value(row, "bid", "bidPrice", "bid_price")
    ask = _float_value(row, "ask", "askPrice", "ask_price")
    delta = _float_value(row, "delta")
    if bid < 0 or ask <= 0 or ask < bid:
        raise ValueError("bid/ask values are invalid")
    mid = (bid + ask) / 2
    explicit_lambda = _optional_float_value(row, "lambda", "option_lambda")
    row_spot = _optional_float_value(row, "underlying_price", "underlyingPrice", "spot", "stock_price")
    return OptionChainContract(
        expiry=expiry,
        strike=strike,
        right=right,
        bid=bid,
        ask=ask,
        volume=_int_value(row, "volume", "option_volume", default=0),
        open_interest=_int_value(row, "open_interest", "openInterest", "oi", default=0),
        delta=delta,
        gamma=_optional_float_value(row, "gamma"),
        theta=_optional_float_value(row, "theta"),
        vega=_optional_float_value(row, "vega"),
        option_lambda=(
            explicit_lambda
            if explicit_lambda is not None
            else option_lambda(delta, row_spot, mid)
        ),
        implied_volatility=_optional_float_value(
            row,
            "implied_volatility",
            "impliedVolatility",
            "iv",
        ),
        raw=dict(row),
    )


def _eligible_contracts(
    contracts: Sequence[OptionChainContract],
    *,
    as_of: datetime,
    constraints: StrategySelectionConstraints,
    setup: TradeSetup,
) -> tuple[list[OptionChainContract], list[RejectedTrade]]:
    eligible: list[OptionChainContract] = []
    rejected: list[RejectedTrade] = []
    for contract in contracts:
        reason = _contract_rejection_reason(contract, as_of, constraints)
        if reason is None:
            eligible.append(contract)
        else:
            rejected.append(
                _rejected(
                    setup,
                    reason,
                    {
                        "expiry": contract.expiry.isoformat(),
                        "strike": contract.strike,
                        "right": contract.right,
                    },
                )
            )
    return eligible, rejected


def _contract_rejection_reason(
    contract: OptionChainContract,
    as_of: datetime,
    constraints: StrategySelectionConstraints,
) -> str | None:
    dte = (contract.expiry - as_of.date()).days
    if dte < constraints.min_dte or dte > constraints.max_dte:
        return "contract outside DTE bounds"
    if contract.spread_pct > constraints.max_bid_ask_spread_pct:
        return "contract bid/ask spread too wide"
    target_delta = (
        constraints.call_delta_target
        if contract.right == "call"
        else constraints.put_delta_target
    )
    if _delta_distance(contract, target_delta) > constraints.max_delta_deviation:
        return "contract delta outside target range"
    if contract.open_interest < constraints.min_open_interest:
        return "contract open interest below minimum"
    if contract.volume < constraints.min_volume:
        return "contract volume below minimum"
    if contract.ask * 100 > constraints.max_premium:
        return "contract premium above maximum"
    return None


def _strategy_order(setup: TradeSetup) -> list[StrategyType]:
    iv_rank = _iv_rank(setup)
    high_iv = iv_rank is not None and iv_rank >= 0.60
    if setup.direction == "bullish":
        return ["call_debit_spread", "put_credit_spread"] if high_iv else [
            "long_call",
            "call_debit_spread",
        ]
    if setup.direction == "bearish":
        return ["put_debit_spread", "call_credit_spread"] if high_iv else [
            "long_put",
            "put_debit_spread",
        ]
    if setup.direction == "vol_expansion":
        return ["straddle", "strangle"]
    if setup.direction == "vol_contraction":
        order: list[StrategyType] = [
            "put_credit_spread",
            "call_credit_spread",
            "iron_condor",
        ]
        # Opt-in only: short_strangle is tried solely when the setup names it,
        # so existing vol_contraction selection is unchanged.
        if "short_strangle" in setup.preferred_strategy_types:
            order.append("short_strangle")
        return order
    return list(setup.preferred_strategy_types) or ["calendar", "iron_condor"]


def _build_strategy_intent(
    *,
    setup: TradeSetup,
    strategy_type: StrategyType,
    contracts: Sequence[OptionChainContract],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
    short_strangle_definition: BridgingCyclesShortStrangleDefinition | None = None,
    max_debit_to_width_ratio: float = 0.50,
) -> OptionsStrategyIntent | None:
    if strategy_type == "long_call":
        return _build_long_strategy(setup, "call", contracts, as_of, constraints)
    if strategy_type == "long_put":
        return _build_long_strategy(setup, "put", contracts, as_of, constraints)
    if strategy_type == "call_debit_spread":
        return _build_debit_spread(
            setup,
            "call",
            contracts,
            as_of,
            constraints,
            max_debit_to_width_ratio=max_debit_to_width_ratio,
        )
    if strategy_type == "put_debit_spread":
        return _build_debit_spread(
            setup,
            "put",
            contracts,
            as_of,
            constraints,
            max_debit_to_width_ratio=max_debit_to_width_ratio,
        )
    if strategy_type == "put_credit_spread":
        return _build_credit_spread(setup, "put", contracts, as_of, constraints)
    if strategy_type == "call_credit_spread":
        return _build_credit_spread(setup, "call", contracts, as_of, constraints)
    if strategy_type == "straddle":
        return _build_straddle(setup, contracts, as_of, constraints)
    if strategy_type == "strangle":
        return _build_strangle(setup, contracts, as_of, constraints)
    if strategy_type == "short_strangle":
        return _build_short_strangle(
            setup,
            contracts,
            as_of,
            constraints,
            short_strangle_definition or BridgingCyclesShortStrangleDefinition(),
        )
    return None


def _build_long_strategy(
    setup: TradeSetup,
    right: OptionRight,
    contracts: Sequence[OptionChainContract],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
) -> OptionsStrategyIntent | None:
    target_delta = (
        constraints.call_delta_target
        if right == "call"
        else constraints.put_delta_target
    )
    contract = _best_contract(
        [contract for contract in contracts if contract.right == right],
        target_delta=target_delta,
    )
    if contract is None:
        return None
    max_loss = round(contract.ask * 100, 2)
    if max_loss > constraints.max_loss:
        return None
    leg = OptionLeg(
        side="buy",
        right=right,
        expiry=contract.expiry,
        strike=contract.strike,
        quantity=1,
        limit_price=contract.ask,
    )
    strategy_type: StrategyType = "long_call" if right == "call" else "long_put"
    breakeven = (
        contract.strike + contract.ask
        if right == "call"
        else contract.strike - contract.ask
    )
    return _intent(
        setup=setup,
        strategy_type=strategy_type,
        legs=[leg],
        contracts=[contract],
        max_loss=max_loss,
        max_profit=None,
        net_debit_or_credit=-max_loss,
        breakevens=[round(breakeven, 4)],
        dte=_dte(contract, as_of),
        as_of=as_of,
        constraints=constraints,
    )


def _build_debit_spread(
    setup: TradeSetup,
    right: OptionRight,
    contracts: Sequence[OptionChainContract],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
    *,
    max_debit_to_width_ratio: float = 0.50,
) -> OptionsStrategyIntent | None:
    pairs = _same_expiry_pairs(
        [contract for contract in contracts if contract.right == right],
        right=right,
        spread_kind="debit",
        constraints=constraints,
    )
    if not pairs:
        return None
    for buy, sell in pairs:
        debit = buy.ask - sell.bid
        max_loss = round(debit * 100, 2)
        width = abs(sell.strike - buy.strike)
        max_profit = round(width * 100 - max_loss, 2)
        if (
            debit <= 0
            or max_loss <= 0
            or max_loss > constraints.max_loss
            or max_profit <= 0
            or not debit_ratio_within_cap(
                debit,
                width,
                max_debit_to_width_ratio=max_debit_to_width_ratio,
            )
        ):
            continue
        strategy_type: StrategyType = (
            "call_debit_spread" if right == "call" else "put_debit_spread"
        )
        breakeven = buy.strike + debit if right == "call" else buy.strike - debit
        return _intent(
            setup=setup,
            strategy_type=strategy_type,
            legs=[
                _leg("buy", buy),
                _leg("sell", sell),
            ],
            contracts=[buy, sell],
            max_loss=max_loss,
            max_profit=max_profit,
            net_debit_or_credit=-max_loss,
            breakevens=[round(breakeven, 4)],
            dte=_dte(buy, as_of),
            as_of=as_of,
            constraints=constraints,
        )
    return None


def _eligible_short_call_legs(
    contracts: Sequence[OptionChainContract],
    *,
    as_of: datetime,
    constraints: StrategySelectionConstraints,
    min_delta: float,
) -> list[OptionChainContract]:
    out: list[OptionChainContract] = []
    for contract in contracts:
        if contract.right != "call":
            continue
        dte = _dte(contract, as_of)
        if dte < constraints.min_dte or dte > constraints.max_dte:
            continue
        if contract.bid <= 0 or contract.spread_pct > constraints.max_bid_ask_spread_pct:
            continue
        if contract.open_interest < constraints.min_open_interest:
            continue
        if contract.volume < constraints.min_volume:
            continue
        if contract.delta < min_delta:
            continue
        out.append(contract)
    return out


def _ranked_call_debit_pairs(
    *,
    long_calls: Sequence[OptionChainContract],
    short_calls: Sequence[OptionChainContract],
    constraints: StrategySelectionConstraints,
    resistance_target: float | None,
) -> list[tuple[OptionChainContract, OptionChainContract]]:
    pairs: list[tuple[OptionChainContract, OptionChainContract]] = []
    for buy in long_calls:
        if buy.ask * 100 > constraints.max_premium:
            continue
        for sell in short_calls:
            if sell.expiry != buy.expiry or sell.strike <= buy.strike:
                continue
            if buy.ask - sell.bid <= 0:
                continue
            pairs.append((buy, sell))
    if resistance_target is not None:
        return sorted(
            pairs,
            key=lambda pair: (
                _delta_distance(pair[0], constraints.call_delta_target),
                abs(pair[1].strike - resistance_target),
                pair[1].strike,
                pair[0].strike,
            ),
        )
    return sorted(
        pairs,
        key=lambda pair: (
            _delta_distance(pair[0], constraints.call_delta_target),
            pair[1].strike - pair[0].strike,
            pair[0].strike,
        ),
    )


def _build_bullish_candidate(
    *,
    setup: TradeSetup,
    strategy_type: StrategyType,
    eligible_calls: Sequence[OptionChainContract],
    ranked_pairs: Sequence[tuple[OptionChainContract, OptionChainContract]],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
    config: CallVsSpreadConfig,
) -> tuple[
    OptionsStrategyIntent | None,
    tuple[OptionChainContract, OptionChainContract | None] | None,
    str | None,
]:
    if strategy_type == "long_call":
        chosen = _best_contract(eligible_calls, target_delta=constraints.call_delta_target)
        if chosen is None:
            return None, None, "long_call rejected: no eligible call contract"
        max_loss = round(chosen.ask * 100.0, 2)
        if max_loss > constraints.max_loss:
            return None, None, "long_call rejected: max_loss above constraint"
        breakeven = round(chosen.strike + chosen.ask, 4)
        intent = _intent(
            setup=setup,
            strategy_type="long_call",
            legs=[_leg("buy", chosen)],
            contracts=[chosen],
            max_loss=max_loss,
            max_profit=None,
            net_debit_or_credit=-max_loss,
            breakevens=[breakeven],
            dte=_dte(chosen, as_of),
            as_of=as_of,
            constraints=constraints,
        )
        return intent, (chosen, None), None

    if not ranked_pairs:
        return None, None, "call_debit_spread rejected: no valid same-expiry call pair"
    saw_debit_cap_breach = False
    for buy, sell in ranked_pairs:
        debit = buy.ask - sell.bid
        width = sell.strike - buy.strike
        max_loss = round(debit * 100.0, 2)
        max_profit = round(width * 100.0 - max_loss, 2)
        if debit <= 0 or max_loss <= 0 or max_profit <= 0:
            continue
        if not debit_ratio_within_cap(
            debit,
            width,
            max_debit_to_width_ratio=config.max_debit_to_width_ratio,
        ):
            saw_debit_cap_breach = True
            continue
        if max_loss > constraints.max_loss:
            continue
        breakeven = round(buy.strike + debit, 4)
        intent = _intent(
            setup=setup,
            strategy_type="call_debit_spread",
            legs=[_leg("buy", buy), _leg("sell", sell)],
            contracts=[buy, sell],
            max_loss=max_loss,
            max_profit=max_profit,
            net_debit_or_credit=-max_loss,
            breakevens=[breakeven],
            dte=_dte(buy, as_of),
            as_of=as_of,
            constraints=constraints,
        )
        return intent, (buy, sell), None

    if saw_debit_cap_breach:
        return None, None, "debit_to_width_exceeds_50pct"
    return None, None, "call_debit_spread rejected by deterministic constraints"


def _build_credit_spread(
    setup: TradeSetup,
    right: OptionRight,
    contracts: Sequence[OptionChainContract],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
) -> OptionsStrategyIntent | None:
    pairs = _same_expiry_pairs(
        [contract for contract in contracts if contract.right == right],
        right=right,
        spread_kind="credit",
        constraints=constraints,
    )
    if not pairs:
        return None
    buy, sell = pairs[0]
    credit = sell.bid - buy.ask
    width = abs(sell.strike - buy.strike)
    max_profit = round(credit * 100, 2)
    max_loss = round(width * 100 - max_profit, 2)
    if credit <= 0 or max_loss <= 0 or max_loss > constraints.max_loss:
        return None
    strategy_type: StrategyType = (
        "call_credit_spread" if right == "call" else "put_credit_spread"
    )
    return _intent(
        setup=setup,
        strategy_type=strategy_type,
        legs=[
            _leg("buy", buy),
            _leg("sell", sell),
        ],
        contracts=[buy, sell],
        max_loss=max_loss,
        max_profit=max_profit,
        net_debit_or_credit=max_profit,
        breakevens=[_credit_breakeven(right, buy, sell, credit)],
        dte=_dte(buy, as_of),
        as_of=as_of,
        constraints=constraints,
    )


def _same_expiry_pairs(
    contracts: Sequence[OptionChainContract],
    *,
    right: OptionRight,
    spread_kind: Literal["debit", "credit"],
    constraints: StrategySelectionConstraints,
) -> list[tuple[OptionChainContract, OptionChainContract]]:
    pairs: list[tuple[OptionChainContract, OptionChainContract]] = []
    ordered = sorted(contracts, key=lambda contract: (contract.expiry, contract.strike))
    for first in ordered:
        for second in ordered:
            if first.expiry != second.expiry or first.strike == second.strike:
                continue
            buy, sell = _spread_buy_sell(first, second, right, spread_kind)
            if buy is None or sell is None:
                continue
            if buy.ask * 100 > constraints.max_premium:
                continue
            pairs.append((buy, sell))
    return sorted(
        pairs,
        key=lambda pair: (
            _delta_distance(
                pair[0],
                constraints.call_delta_target
                if right == "call"
                else constraints.put_delta_target,
            ),
            abs(pair[1].strike - pair[0].strike),
        ),
    )


def _spread_buy_sell(
    first: OptionChainContract,
    second: OptionChainContract,
    right: OptionRight,
    spread_kind: Literal["debit", "credit"],
) -> tuple[OptionChainContract | None, OptionChainContract | None]:
    lower, higher = sorted((first, second), key=lambda contract: contract.strike)
    if spread_kind == "debit" and right == "call":
        return lower, higher
    if spread_kind == "debit" and right == "put":
        return higher, lower
    if spread_kind == "credit" and right == "call":
        return higher, lower
    if spread_kind == "credit" and right == "put":
        return lower, higher
    return None, None


def _build_straddle(
    setup: TradeSetup,
    contracts: Sequence[OptionChainContract],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
) -> OptionsStrategyIntent | None:
    calls = [contract for contract in contracts if contract.right == "call"]
    puts = [contract for contract in contracts if contract.right == "put"]
    pairs = [
        (call, put)
        for call in calls
        for put in puts
        if call.expiry == put.expiry and call.strike == put.strike
    ]
    return _build_long_volatility_intent(
        setup,
        "straddle",
        pairs,
        as_of,
        constraints,
    )


def _build_strangle(
    setup: TradeSetup,
    contracts: Sequence[OptionChainContract],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
) -> OptionsStrategyIntent | None:
    calls = [contract for contract in contracts if contract.right == "call"]
    puts = [contract for contract in contracts if contract.right == "put"]
    pairs = [
        (call, put)
        for call in calls
        for put in puts
        if call.expiry == put.expiry and call.strike != put.strike
    ]
    return _build_long_volatility_intent(
        setup,
        "strangle",
        pairs,
        as_of,
        constraints,
    )


def _build_long_volatility_intent(
    setup: TradeSetup,
    strategy_type: StrategyType,
    pairs: Sequence[tuple[OptionChainContract, OptionChainContract]],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
) -> OptionsStrategyIntent | None:
    if not pairs:
        return None
    call, put = min(pairs, key=lambda pair: pair[0].ask + pair[1].ask)
    max_loss = round((call.ask + put.ask) * 100, 2)
    if max_loss > constraints.max_loss:
        return None
    strikes = sorted([call.strike, put.strike])
    return _intent(
        setup=setup,
        strategy_type=strategy_type,
        legs=[_leg("buy", call), _leg("buy", put)],
        contracts=[call, put],
        max_loss=max_loss,
        max_profit=None,
        net_debit_or_credit=-max_loss,
        breakevens=[round(strikes[0] - put.ask, 4), round(strikes[1] + call.ask, 4)],
        dte=_dte(call, as_of),
        as_of=as_of,
        constraints=constraints,
    )


def _build_short_strangle(
    setup: TradeSetup,
    contracts: Sequence[OptionChainContract],
    as_of: datetime,
    constraints: StrategySelectionConstraints,
    definition: BridgingCyclesShortStrangleDefinition,
) -> OptionsStrategyIntent | None:
    """Sell a put and a call just outside the expected move (spec rules 1, 6-7a).

    Builds legs only. The VRP entry filter (rules 4-5a, 12) needs a time series
    and lives in ``bridgingcycles_short_strangle``; it is not applied here.
    Requires an underlying spot price on the chain rows or setup snapshots and
    an ATM implied volatility; without them no legs are fabricated. Strikes are
    chosen among the contracts that already passed the selector's generic
    eligibility constraints (DTE, spread, delta, open interest, volume).
    """

    spot = _underlying_spot(setup, contracts)
    if spot is None:
        return None
    params = definition.params
    expiry = definition.select_expiry(
        as_of.date(), sorted({contract.expiry for contract in contracts})
    )
    if expiry is None:
        return None
    at_expiry = [contract for contract in contracts if contract.expiry == expiry]
    atm_iv = _atm_implied_volatility(setup, at_expiry, spot)
    if atm_iv is None:
        return None
    dte = (expiry - as_of.date()).days
    move = definition.expected_move(spot, atm_iv, dte)
    puts = [c for c in at_expiry if c.right == "put" and c.strike <= spot - move]
    calls = [c for c in at_expiry if c.right == "call" and c.strike >= spot + move]
    if not puts or not calls:
        return None
    put = max(puts, key=lambda contract: contract.strike)
    call = min(calls, key=lambda contract: contract.strike)
    if not put.strike < call.strike:
        return None
    credit = put.bid + call.bid
    if credit <= 0:
        return None
    quantity = params.contracts
    max_profit = round(credit * 100 * quantity, 2)
    # Undefined-risk structure: max_loss carries the planned stop loss of
    # (stop_loss_multiple - 1) x credit (spec rule 10, assumption), not a bound.
    max_loss = round((params.stop_loss_multiple - 1.0) * max_profit, 2)
    if max_loss <= 0 or max_loss > constraints.max_loss:
        return None
    legs = [_leg("sell", put), _leg("sell", call)]
    if quantity != 1:
        legs = [leg.model_copy(update={"quantity": quantity}) for leg in legs]
    return _intent(
        setup=setup,
        strategy_type="short_strangle",
        legs=legs,
        contracts=[put, call],
        max_loss=max_loss,
        max_profit=max_profit,
        net_debit_or_credit=max_profit,
        breakevens=[round(put.strike - credit, 4), round(call.strike + credit, 4)],
        dte=dte,
        as_of=as_of,
        constraints=constraints,
        target_profit_pct=params.profit_target_fraction,
        stop_loss_pct=round(params.stop_loss_multiple - 1.0, 4),
        extra_checks={
            "risk_profile": "undefined_risk",
            "max_loss_basis": "planned_stop_loss_spec_rule_10_assumption",
            "strategy_definition": definition.strategy_id,
            "underlying_spot": round(spot, 4),
            "atm_implied_volatility": round(atm_iv, 6),
            "expected_move": round(move, 4),
        },
    )


UNDERLYING_SPOT_KEYS = (
    "underlying_price",
    "underlyingPrice",
    "spot",
    "underlying_last",
    "underlyingLast",
)


def _underlying_spot(
    setup: TradeSetup,
    contracts: Sequence[OptionChainContract],
) -> float | None:
    raws: list[Mapping[str, Any]] = [contract.raw or {} for contract in contracts]
    raws.extend(
        snapshot.raw or {}
        for snapshot in (setup.market_structure, setup.volatility)
        if snapshot is not None
    )
    for raw in raws:
        for key in UNDERLYING_SPOT_KEYS:
            try:
                value = float(raw[key])
            except (KeyError, TypeError, ValueError):
                continue
            if value > 0:
                return value
    return None


def _atm_implied_volatility(
    setup: TradeSetup,
    contracts: Sequence[OptionChainContract],
    spot: float,
) -> float | None:
    """Mean IV of the strike(s) nearest spot in the expiry (spec rule 5b, A)."""

    with_iv = [
        contract
        for contract in contracts
        if contract.implied_volatility is not None and contract.implied_volatility > 0
    ]
    if with_iv:
        nearest = min(abs(contract.strike - spot) for contract in with_iv)
        values = [
            float(contract.implied_volatility)
            for contract in with_iv
            if abs(contract.strike - spot) == nearest
            and contract.implied_volatility is not None
        ]
        return sum(values) / len(values)
    if setup.volatility is not None and setup.volatility.front_iv:
        return float(setup.volatility.front_iv)
    return None



def _intent(
    *,
    setup: TradeSetup,
    strategy_type: StrategyType,
    legs: list[OptionLeg],
    contracts: Sequence[OptionChainContract],
    max_loss: float,
    max_profit: float | None,
    net_debit_or_credit: float,
    breakevens: list[float],
    dte: int,
    as_of: datetime,
    constraints: StrategySelectionConstraints,
    target_profit_pct: float = 0.50,
    stop_loss_pct: float = 0.35,
    extra_checks: Mapping[str, Any] | None = None,
) -> OptionsStrategyIntent:
    liquidity_checks = _liquidity_checks(contracts, constraints, as_of)
    if extra_checks:
        liquidity_checks.update(extra_checks)
    return OptionsStrategyIntent(
        intent_id=_intent_id(setup, strategy_type, legs, max_loss),
        ticker=setup.ticker,
        strategy_type=strategy_type,
        direction=setup.direction,
        legs=legs,
        max_loss=round(max_loss, 2),
        max_profit=round(max_profit, 2) if max_profit is not None else None,
        net_debit_or_credit=round(net_debit_or_credit, 2),
        breakevens=breakevens,
        target_profit_pct=target_profit_pct,
        stop_loss_pct=stop_loss_pct,
        dte=dte,
        greeks=_aggregate_greeks(
            legs,
            contracts,
            spot=_underlying_spot(setup, contracts),
        ),
        liquidity_checks=liquidity_checks,
        thesis=setup.thesis,
        invalidation=setup.invalidation,
        confidence=setup.confidence,
    )


def _intent_id(
    setup: TradeSetup,
    strategy_type: StrategyType,
    legs: list[OptionLeg],
    max_loss: float,
) -> str:
    payload = {
        "setup_id": setup.setup_id,
        "strategy_type": strategy_type,
        "legs": [leg.to_json_dict() for leg in legs],
        "max_loss": round(max_loss, 2),
    }
    return f"intent-{setup.ticker.lower()}-{artifact_hash(payload)[:12]}"


def _leg(side: Literal["buy", "sell"], contract: OptionChainContract) -> OptionLeg:
    return OptionLeg(
        side=side,
        right=contract.right,
        expiry=contract.expiry,
        strike=contract.strike,
        quantity=1,
        limit_price=contract.ask if side == "buy" else contract.bid,
    )


def _best_contract(
    contracts: Sequence[OptionChainContract],
    *,
    target_delta: float,
) -> OptionChainContract | None:
    if not contracts:
        return None
    return min(contracts, key=lambda contract: _delta_distance(contract, target_delta))


def _delta_distance(contract: OptionChainContract, target_delta: float) -> float:
    return abs(contract.delta - target_delta)


def _credit_breakeven(
    right: OptionRight,
    buy: OptionChainContract,
    sell: OptionChainContract,
    credit: float,
) -> float:
    if right == "call":
        return round(sell.strike + credit, 4)
    return round(sell.strike - credit, 4)


def _dte(contract: OptionChainContract, as_of: datetime) -> int:
    return (contract.expiry - as_of.date()).days


def _aggregate_greeks(
    legs: Sequence[OptionLeg],
    contracts: Sequence[OptionChainContract],
    *,
    spot: float | None = None,
) -> dict[str, float | None]:
    totals = {"delta": 0.0, "gamma": 0.0, "theta": 0.0, "vega": 0.0}
    net_mid = 0.0
    for leg, contract in zip(legs, contracts, strict=True):
        sign = 1.0 if leg.side == "buy" else -1.0
        totals["delta"] += sign * contract.delta
        totals["gamma"] += sign * (contract.gamma or 0.0)
        totals["theta"] += sign * (contract.theta or 0.0)
        totals["vega"] += sign * (contract.vega or 0.0)
        net_mid += sign * contract.mid
    result: dict[str, float | None] = {
        key: round(value, 4) for key, value in totals.items()
    }
    lam = option_lambda(totals["delta"], spot, net_mid)
    result["lambda"] = round(lam, 4) if lam is not None else None
    return result


def _liquidity_checks(
    contracts: Sequence[OptionChainContract],
    constraints: StrategySelectionConstraints,
    as_of: datetime,
) -> dict[str, Any]:
    checks = {
        "source": "quantdata_option_chain",
        "price_sources": _price_sources(contracts),
        "bid_ask_spread_ok": all(
            contract.spread_pct <= constraints.max_bid_ask_spread_pct
            for contract in contracts
        ),
        "open_interest": [contract.open_interest for contract in contracts],
        "volume": [contract.volume for contract in contracts],
        "spread_pct": [round(contract.spread_pct, 4) for contract in contracts],
    }
    checks.update(_quote_timestamp_checks(contracts))
    checks.update(_quote_provenance_checks(contracts, as_of))
    return checks



def _quote_provenance_checks(
    contracts: Sequence[OptionChainContract],
    as_of: datetime,
) -> dict[str, Any]:
    provenance = [
        _contract_quote_provenance(contract, as_of).to_json_dict()
        for contract in contracts
    ]
    return {
        "quote_provenance": provenance,
        "quote_readiness": (
            "review_ready"
            if provenance
            and all(item["readiness"] == "review_ready" for item in provenance)
            else "not_ready"
        ),
        "quote_trust_classes": _dedupe_strings(
            str(item["trust_class"]) for item in provenance
        ),
    }


def _contract_quote_provenance(
    contract: OptionChainContract,
    as_of: datetime,
) -> QuoteProvenance:
    raw = contract.raw or {}
    source = _contract_price_source(contract) or MISSING_QUOTE_PROVENANCE
    observed_at = _raw_datetime_value(raw, OBSERVED_QUOTE_TIMESTAMP_KEYS)
    fetched_at = _raw_datetime_value(raw, FETCHED_QUOTE_TIMESTAMP_KEYS)
    timestamp = observed_at or fetched_at
    age_seconds = _quote_age_seconds(timestamp, as_of) if timestamp else None
    provider_endpoint = _optional_string_value(raw, QUOTE_ENDPOINT_KEYS)
    trace_id = _optional_string_value(raw, QUOTE_TRACE_KEYS)
    trust_class = _quote_trust_class(source)
    readiness = _quote_readiness(
        trust_class,
        timestamp,
        as_of,
        provider_endpoint=provider_endpoint,
        trace_id=trace_id,
    )
    return QuoteProvenance(
        source=source,
        observed_at=observed_at,
        fetched_at=fetched_at,
        age_seconds=age_seconds,
        provider_endpoint=provider_endpoint,
        trace_id=trace_id,
        trust_class=trust_class,
        readiness=readiness,
    )


def _quote_trust_class(source: str) -> str:
    normalized = source.strip().lower()
    if not normalized or normalized in {"missing", MISSING_QUOTE_PROVENANCE}:
        return "missing"
    if normalized in SYNTHETIC_QUOTE_SOURCES:
        return "synthetic"
    if normalized in OFFLINE_QUOTE_SOURCES:
        return "offline"
    if normalized in PROVIDER_BACKED_QUOTE_SOURCES:
        return "provider_backed"
    return "untrusted"


def _quote_readiness(
    trust_class: str,
    timestamp: datetime | None,
    as_of: datetime,
    *,
    provider_endpoint: str | None,
    trace_id: str | None,
) -> str:
    if (
        trust_class != "provider_backed"
        or timestamp is None
        or not provider_endpoint
        or not trace_id
    ):
        return "not_ready"
    observed = _as_utc(timestamp)
    reference = _as_utc(as_of)
    if observed > reference + QUOTE_MAX_FUTURE_SKEW:
        return "not_ready"
    if reference - observed > QUOTE_MAX_AGE:
        return "not_ready"
    return "review_ready"


def _quote_age_seconds(timestamp: datetime, as_of: datetime) -> float:
    return round((_as_utc(as_of) - _as_utc(timestamp)).total_seconds(), 3)


def _raw_datetime_value(
    raw: Mapping[str, Any],
    keys: Sequence[str],
) -> datetime | None:
    for key in keys:
        parsed = _datetime_value(raw.get(key))
        if parsed is not None:
            return parsed
    return None


def _datetime_value(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    return None


def _optional_string_value(raw: Mapping[str, Any], keys: Sequence[str]) -> str | None:
    for key in keys:
        value = raw.get(key)
        if value:
            return str(value)
    return None


def _dedupe_strings(values: Sequence[str] | Any) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for value in values:
        normalized = str(value)
        if normalized not in seen:
            seen.add(normalized)
            out.append(normalized)
    return out


def _as_utc(value: datetime) -> datetime:
    return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)

def _quote_timestamp_checks(
    contracts: Sequence[OptionChainContract],
) -> dict[str, list[str]]:
    checks: dict[str, list[str]] = {}
    for contract in contracts:
        raw = contract.raw or {}
        for key in (
            "quote_observed_at",
            "quote_fetched_at",
            "observed_at",
            "fetched_at",
            "as_of",
            "timestamp",
        ):
            value = raw.get(key)
            if value:
                checks.setdefault(key, []).append(str(value))
    return checks


def _price_sources(contracts: Sequence[OptionChainContract]) -> list[str]:
    sources: list[str] = []
    seen: set[str] = set()
    for contract in contracts:
        source = _contract_price_source(contract)
        if source and source not in seen:
            seen.add(source)
            sources.append(source)
    return sources


def _contract_price_source(contract: OptionChainContract) -> str | None:
    raw = contract.raw or {}
    for key in (
        "price_source",
        "quote_source",
        "bid_ask_source",
        "nbbo_source",
    ):
        source = raw.get(key)
        if source:
            return str(source)
    return None


def _selection_time(setup: TradeSetup, as_of: datetime | None) -> datetime:
    if as_of is not None:
        return as_of if as_of.tzinfo else as_of.replace(tzinfo=UTC)
    timestamps = [
        snapshot.as_of
        for snapshot in (
            setup.flow_snapshot,
            setup.market_structure,
            setup.volatility,
        )
        if snapshot is not None
    ]
    if not timestamps:
        raise ValueError(
            "strategy selection requires as_of or timestamped setup inputs"
        )
    return max(
        value if value.tzinfo else value.replace(tzinfo=UTC)
        for value in timestamps
    )


def _raw_iv_rank(setup: TradeSetup) -> float | None:
    if setup.volatility is None:
        return None
    value = (
        setup.volatility.iv_rank
        if setup.volatility.iv_rank is not None
        else setup.volatility.iv_percentile
    )
    return None if value is None else float(value)


def _iv_rank(setup: TradeSetup) -> float | None:
    value = _raw_iv_rank(setup)
    if value is None:
        return None
    normalized = float(value)
    if normalized > 1:
        normalized = normalized / 100
    return max(0.0, min(normalized, 1.0))


def _rejected(
    setup: TradeSetup,
    reason: str,
    details: dict[str, Any] | None = None,
) -> RejectedTrade:
    return RejectedTrade(
        ticker=setup.ticker,
        reason=reason,
        stage="strategy_selection",
        setup=setup,
        strategy_intent=None,
        details=details,
    )


def _date_value(row: Mapping[str, Any], *keys: str) -> date:
    value = _value(row, *keys)
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            return date.fromisoformat(value[:10])
        except ValueError as exc:
            raise ValueError(f"invalid date field {keys[0]}") from exc
    raise ValueError(f"missing date field {keys[0]}")


def _right_value(row: Mapping[str, Any], *keys: str) -> OptionRight:
    value = str(_value(row, *keys)).strip().lower()
    if value in {"call", "c"}:
        return "call"
    if value in {"put", "p"}:
        return "put"
    raise ValueError("option right must be call or put")


def _float_value(row: Mapping[str, Any], *keys: str) -> float:
    value = _value(row, *keys)
    try:
        return float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"invalid numeric field {keys[0]}") from exc


def _optional_float_value(row: Mapping[str, Any], *keys: str) -> float | None:
    try:
        return _float_value(row, *keys)
    except ValueError:
        return None


def _int_value(row: Mapping[str, Any], *keys: str, default: int) -> int:
    try:
        return max(int(float(_value(row, *keys))), 0)
    except ValueError:
        return default


def _value(row: Mapping[str, Any], *keys: str) -> Any:
    for key in keys:
        value = row.get(key)
        if value not in (None, ""):
            return value
    raise ValueError(f"missing field {keys[0]}")


__all__ = [
    "OptionChainContract",
    "OptionsStrategySelector",
    "StrategySelectionConstraints",
    "StrategySelectionResult",
]
