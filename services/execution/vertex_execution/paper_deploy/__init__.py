"""Paper deployment path and forward paper runner for defined-risk vertical spreads.

Simulation only. Importing starts nothing. No module here talks to a broker or
opens a network connection. The core path (request -> strategy -> policy ->
simulated venue -> exit rule) stays pure and in-memory; the forward runner adds
fail-closed zero-broker guards, read-only real-account snapshot seeding,
durable SQLite ledger checkpoints, optional Nautilus sandbox cash reconciliation,
and a CLI.
"""
from .broker_guard import (
    BrokerClientForbiddenError,
    assert_broker_free_object,
    assert_broker_free_venue,
    assert_nautilus_sandbox_only,
    assert_no_broker_modules_loaded,
)
from .calendar import NYSE, NyseCalendar
from .checkpoint import (
    CheckpointError,
    DailyMtmRecord,
    LoadedLedgerState,
    PaperLedgerStore,
    compute_state_hash,
)
from .exit_rule import (
    REASON_LOSER,
    REASON_ROLL,
    REASON_WINNER,
    ExitDecision,
    HeldSpread,
    SpreadMark,
    decide_exit,
)
from .forward_runner import (
    ForwardPaperRunner,
    ForwardRiskPolicy,
    MarketSnapshot,
    OptionChainQuote,
    QuoteLoadError,
    RawOrderCandidate,
    RiskContext,
    StepSummary,
    load_market_snapshots,
    select_spread_from_chain,
    validate_defined_risk_option_candidate,
)
from .nautilus_ledger import (
    NautilusLedgerMismatchError,
    NautilusReconciliation,
    NautilusSandboxLedger,
    NautilusSandboxUnavailable,
)
from .policy import ArmGatePolicy, PolicyDecision, PolicyPort, allow_all, refuse_all
from .request import OptionsBlock, PaperRequest, RequestError, RequestLimits
from .runner import PaperPath, PaperPosition, PathResult
from .scenario import (
    BounceEntryRule,
    ForwardRiskConfig,
    ForwardScenario,
    ScenarioError,
    SleeveSpec,
    load_scenario_from_file,
    parse_simple_yaml,
)
from .snapshot import (
    AccountSnapshotSeed,
    BaselinePosition,
    BaselineValuation,
    SnapshotError,
    load_snapshot_from_file,
    option_mark_key,
)
from .strategy import ComboOrder, OrderLeg, PaperSpreadStrategy, SpreadIntent, StrategyRefusal
from .venue import (
    LegQuote,
    PaperFill,
    PaperVenueModel,
    SimulatedPaperVenue,
    SpreadQuote,
    VenueRefusal,
    estimate_leg_fee,
)

__all__ = [
    "NYSE",
    "REASON_LOSER",
    "REASON_ROLL",
    "REASON_WINNER",
    "AccountSnapshotSeed",
    "ArmGatePolicy",
    "BaselinePosition",
    "BaselineValuation",
    "BounceEntryRule",
    "BrokerClientForbiddenError",
    "CheckpointError",
    "ComboOrder",
    "DailyMtmRecord",
    "ExitDecision",
    "ForwardPaperRunner",
    "ForwardRiskConfig",
    "ForwardRiskPolicy",
    "ForwardScenario",
    "HeldSpread",
    "LegQuote",
    "LoadedLedgerState",
    "MarketSnapshot",
    "NautilusLedgerMismatchError",
    "NautilusReconciliation",
    "NautilusSandboxLedger",
    "NautilusSandboxUnavailable",
    "NyseCalendar",
    "OptionChainQuote",
    "OptionsBlock",
    "OrderLeg",
    "PaperFill",
    "PaperLedgerStore",
    "PaperPath",
    "PaperPosition",
    "PaperRequest",
    "PaperSpreadStrategy",
    "PaperVenueModel",
    "PathResult",
    "PolicyDecision",
    "PolicyPort",
    "QuoteLoadError",
    "RawOrderCandidate",
    "RequestError",
    "RequestLimits",
    "RiskContext",
    "ScenarioError",
    "SimulatedPaperVenue",
    "SleeveSpec",
    "SnapshotError",
    "SpreadIntent",
    "SpreadMark",
    "SpreadQuote",
    "StepSummary",
    "StrategyRefusal",
    "VenueRefusal",
    "allow_all",
    "assert_broker_free_object",
    "assert_broker_free_venue",
    "assert_nautilus_sandbox_only",
    "assert_no_broker_modules_loaded",
    "compute_state_hash",
    "decide_exit",
    "estimate_leg_fee",
    "load_market_snapshots",
    "load_scenario_from_file",
    "load_snapshot_from_file",
    "option_mark_key",
    "parse_simple_yaml",
    "refuse_all",
    "select_spread_from_chain",
    "validate_defined_risk_option_candidate",
]
