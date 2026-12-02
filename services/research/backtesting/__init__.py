"""Immutable research replay, lineage planning and optional event diagnostics.

Importing the package does not create a simulator, contact a provider, open a
store, authorize orders or import numpy/scipy/hftbacktest. Those backends remain optional.
"""
from .fill_models import (
    FILL_REPORT_LABEL,
    FeeSchedule,
    FillModel,
    FillOrderIntent,
    FillSimulationReport,
    FillSimulationRequest,
    LatencyConfig,
    RETAIL_IBKR_CME_LATENCY,
    STRESSED_CME_LATENCY,
    SimulatedFill,
    TopOfBookReferenceFillModel,
    ZERO_LATENCY,
)
from .futures_fills import (
    PairedTradeFill,
    StudyFillEvaluation,
    evaluate_amt_fills,
    evaluate_noise_band_fills,
    intents_from_amt_trades,
    intents_from_noise_band_trades,
)
from .l2_feed import (
    BookEvent,
    CME_FUTURES_SPECS,
    InstrumentSpec,
    L2_CSV_COLUMNS,
    L2_FEED_FORMAT,
    L2DataGapError,
    L2Feed,
    L2FeedQualification,
    describe_l2_data_gap,
    load_l2_csv,
    load_l2_jsonl,
    qualify_l2_feed,
)
from .manifest import (
    ReplayExecutionBinding,
    ReplayHorizon,
    ReplayManifestQualification,
    ReplayOutcomeArtifact,
    ReplayOutcomeObservation,
    ReplaySourceManifest,
    ReplaySourceSnapshot,
)
from .planner import (
    BacktestCompletion,
    BacktestPlan,
    BacktestPlanner,
    BacktestRequest,
    DatasetInput,
    EngineDescriptor,
    SandboxReceipt,
    SimulationEngine,
    SimulationOutput,
    SimulationRequest,
)
from .ports import Artifact, CanonicalCodec, ContractValidator, PublicBoundary, ResourceBudget
from .replay import (
    CandidateRevision,
    CapturedReplayExecution,
    CapturedSource,
    ReplayRequest,
    ReplayResult,
    ReplayRunner,
    SUPPLIED_OUTCOME_REPLAY_LABEL,
)

__all__ = [
    "Artifact", "BacktestCompletion", "BacktestPlan", "BacktestPlanner", "BacktestRequest",
    "BookEvent", "CME_FUTURES_SPECS", "CandidateRevision", "CanonicalCodec", "CapturedReplayExecution",
    "CapturedSource", "ContractValidator", "DatasetInput", "EngineDescriptor", "FILL_REPORT_LABEL",
    "FeeSchedule", "FillModel", "FillOrderIntent", "FillSimulationReport", "FillSimulationRequest",
    "InstrumentSpec", "L2DataGapError", "L2Feed", "L2FeedQualification", "L2_CSV_COLUMNS",
    "L2_FEED_FORMAT", "LatencyConfig", "PairedTradeFill", "PublicBoundary", "RETAIL_IBKR_CME_LATENCY",
    "ReplayExecutionBinding", "ReplayHorizon", "ReplayManifestQualification", "ReplayOutcomeArtifact",
    "ReplayOutcomeObservation", "ReplayRequest", "ReplayResult", "ReplayRunner", "ReplaySourceManifest",
    "ReplaySourceSnapshot", "ResourceBudget", "STRESSED_CME_LATENCY", "SUPPLIED_OUTCOME_REPLAY_LABEL",
    "SandboxReceipt", "SimulatedFill", "SimulationEngine", "SimulationOutput", "SimulationRequest",
    "StudyFillEvaluation", "TopOfBookReferenceFillModel", "ZERO_LATENCY", "describe_l2_data_gap",
    "evaluate_amt_fills", "evaluate_noise_band_fills", "intents_from_amt_trades",
    "intents_from_noise_band_trades", "load_l2_csv", "load_l2_jsonl", "qualify_l2_feed",
]
