export * from "./agent-production-alerts.ts";
export * from "./agent-rollouts.ts";
export {
  COST_PROFILE_PRESET_IDS,
  COST_PROFILE_PRESETS,
  type CostProfile,
  type CostProfilePresetId,
  isZeroCostProfile,
  scaleCostProfile,
  ZERO_COST_PROFILE,
} from "./backtest-costs.ts";
export * from "./backtest-report-depth.ts";
export {
  applySweepParams,
  assessSweepRobustness,
  BACKTEST_SWEEP_PARAMS,
  type BacktestSweepParam,
  type SweepRobustness,
  sweepCoordinates,
  sweepIndex,
  sweepParamApplies,
} from "./backtest-sweep-grid.ts";
export { redactClickRoute, redactClickText } from "./click-log-redaction.ts";
export * from "./contracts/economic-dashboard.ts";
export * from "./economic-dashboard.ts";
export * from "./gate-profiles.ts";
export * from "./option-combo-stress.ts";
export {
  type FamilyTrialSeriesEntry,
  type PerFamilyEffectiveTrialsResult,
  perFamilyEffectiveTrials,
  scopeTrialsToFamily,
} from "./quant-lab/quant-multiple-testing.ts";
export type { ApiClient, ApiClientOptions } from "./client.ts";
export { createApiClient } from "./client.ts";
export {
  alertableConnectivityIssues,
  CONNECTIVITY_ALERT_MONITOR,
  CONNECTIVITY_FLOW_REPEAT_THRESHOLD,
  CONNECTIVITY_IN_FLIGHT_LEASE_MS,
  type ConnectivityAlertDiff,
  type ConnectivityAlertPersistedState,
  type ConnectivityFlowSampleInput,
  type ConnectivityMessageClassification,
  type ConnectivityOpenbbRunInput,
  type ConnectivityRuntimeConfigSummary,
  classifyConnectivityMessage,
  diffConnectivityAlerts,
  evaluateConnectivityHealth,
  formatConnectivityAlert,
  formatConnectivityRecovery,
} from "./connectivity-health.ts";
export {
  type IbkrClock,
  latestExecutions,
  parseIbkrClock,
} from "./ibkr-executions.ts";
export { assessMargin } from "./margin-alert.ts";
export type {
  AccountProfileOutput,
  AddressCreateInput,
  AddressOutput,
  AddressUpdateInput,
  AdminFeatureItemListInput,
  AdminUserSummaryOutput,
  AdminUsersListInput,
  AdminUsersListOutput,
  CapabilityProjection,
  ContactSubmitInput,
  ContactSubmitOutput,
  Density,
  FeatureItemListInput,
  FeatureItemOutput,
  FeatureItemStatus,
  FontSize,
  PreferencesOutput,
  PreferencesUpdateInput,
  ProfileOutput,
  ProfileUpdateInput,
  Radius,
  ThemeName,
  ThemePreferenceOutput,
  UpdateThemePreferenceInput,
  VertexModulesListInput,
} from "./contract.ts";
export {
  ACCOUNT_ERRORS,
  AccountProfileSchema,
  ADDRESS_TYPES,
  ADMIN_USERS_ERRORS,
  AddressCreateSchema,
  AddressIdSchema,
  AddressSchema,
  AddressUpdateSchema,
  AdminFeatureItemListInputSchema,
  AdminUserSummarySchema,
  AdminUsersListInputSchema,
  AdminUsersListOutputSchema,
  AppearanceFieldsSchema,
  appContract,
  CapabilityProjectionSchema,
  CONTACT_ERRORS,
  CONTACT_LIMIT_CHECK_FAILED_MESSAGE,
  ContactSubmitInputSchema,
  ContactSubmitOutputSchema,
  DENSITIES,
  DensitySchema,
  EXPECTED_API_ERRORS,
  FEATURE_ITEM_STATUSES,
  FeatureItemListInputSchema,
  FeatureItemMetadataSchema,
  FeatureItemSchema,
  FeatureItemStatusSchema,
  FONT_SIZES,
  FontSizeSchema,
  PROFILE_VISIBILITIES,
  PreferenceFieldsSchema,
  PreferencesSchema,
  PreferencesUpdateSchema,
  ProfileFieldsSchema,
  ProfileSchema,
  ProfileUpdateSchema,
  RADII,
  RadiusSchema,
  THEME_NAMES,
  THEME_PREFERENCE_ERRORS,
  ThemeNameSchema,
  ThemePreferenceSchema,
  UpdateThemePreferenceSchema,
  VERTEX_READ_ERRORS,
  VertexModulesListInputSchema,
  VertexModulesListOutputSchema,
} from "./contract.ts";
export * from "./contracts/academy.ts";
export * from "./contracts/agent-api-keys.ts";
export * from "./contracts/agent-model-runs.ts";
export * from "./contracts/agent-ops.ts";
export * from "./contracts/agent-production.ts";
export * from "./contracts/assistant.ts";
export {
  type AttachedExitPlan,
  AttachedExitPlanSchema,
  type AttachedExitValidationInput,
  type AttachedExitValidationResult,
  validateAttachedExitPlan,
} from "./contracts/attached-exit-plan.ts";
export * from "./contracts/autopilot.ts";
export * from "./contracts/backtest-cost-profiles.ts";
export * from "./contracts/backtest-runs.ts";
export * from "./contracts/backtest-sweep.ts";
export * from "./contracts/strategy-validations.ts";
export * from "./contracts/baskets.ts";
export * from "./contracts/breadth-90.ts";
export * from "./contracts/click-log.ts";
export * from "./contracts/congress-trades.ts";
export {
  CONNECTIVITY_ALERT_ACTIONS,
  CONNECTIVITY_ESCALATIONS,
  CONNECTIVITY_ISSUE_CATEGORIES,
  CONNECTIVITY_OVERALL_STATUSES,
  CONNECTIVITY_PROVIDER_STATUSES,
  type ConnectivityCheckAlertsOutput,
  type ConnectivityEscalation,
  type ConnectivityHealthOutput,
  type ConnectivityIssue,
  type ConnectivityIssueCategory,
  type ConnectivityOverallStatus,
  type ConnectivityPendingChatAlert,
  type ConnectivityPlannedAlert,
  type ConnectivityProviderStatus,
} from "./contracts/connectivity.ts";
export * from "./contracts/cross-asset.ts";
export * from "./contracts/day-trading.ts";
export * from "./contracts/deployment-requests.ts";
export * from "./contracts/engine-comparison.ts";
export * from "./contracts/engines.ts";
export * from "./contracts/flow.ts";
export * from "./contracts/flow-failed-breaks.ts";
export * from "./contracts/forward-drift.ts";
export * from "./contracts/gate-profiles.ts";
export * from "./contracts/golive-drafts.ts";
export * from "./contracts/ibkr-monitor.ts";
export * from "./contracts/ibkr-scanner.ts";
export * from "./contracts/ibkr-recovery.ts";
export * from "./contracts/instant-backtest.ts";
export * from "./contracts/jev-verdict.ts";
export * from "./contracts/macro-reentry.ts";
export * from "./contracts/macro-sentiment.ts";
export {
  computeYieldCurveTiming,
  YIELD_CURVE_INVERSION_MIN_RUN,
} from "./macro-sentiment-readouts.ts";
export * from "./contracts/market-context.ts";
export * from "./contracts/intraday-planner.ts";
export * from "./contracts/market-data.ts";
export * from "./contracts/market-edge.ts";
export * from "./contracts/market-health.ts";
export * from "./contracts/market-news.ts";
export * from "./contracts/market-notes.ts";
export * from "./contracts/market-readouts.ts";
export * from "./contracts/market-regime.ts";
export * from "./contracts/monkey-test.ts";
export * from "./contracts/nautilus-arm.ts";
export * from "./contracts/observability.ts";
export * from "./contracts/observability-durable.ts";
export * from "./contracts/openbb.ts";
export * from "./contracts/openbb-catalysts.ts";
export * from "./openbb-catalysts.ts";
export * from "./contracts/openbb-overdue.ts";
export * from "./contracts/optimizations.ts";
export * from "./contracts/options-analytics.ts";
export * from "./contracts/options-chain.ts";
export * from "./contracts/order-costs.ts";
export * from "./contracts/paper-orders.ts";
export * from "./contracts/pick-lists.ts";
export * from "./contracts/plays.ts";
export * from "./contracts/portfolio-monitor.ts";
export * from "./contracts/portfolio-risk.ts";
export * from "./contracts/price-alerts.ts";
export * from "./contracts/quant-lab.ts";
export * from "./contracts/redeployment-overlap.ts";
export {
  studentTCdf,
  studentTQuantile,
} from "./quant-lab/quant-distributions.ts";
export {
  computeQuantRoadmapRiskReport,
  projectCappedSimplex,
  QuantRoadmapReportError,
} from "./quant-lab/quant-roadmap-report.ts";
export * from "./contracts/research-lenses.ts";
export * from "./contracts/research-reports.ts";
export * from "./contracts/research-screen.ts";
export * from "./contracts/research-studies.ts";
export * from "./contracts/risk-allocator.ts";
export * from "./contracts/daily-redeployment.ts";
export * from "./contracts/sector-breadth.ts";
export * from "./contracts/sector-rotation.ts";
export { SEMANTIC_GRAIN_LABELS } from "./contracts/semantic-terms.ts";
export * from "./contracts/setup-replay.ts";
export * from "./contracts/signal-alerts.ts";
export * from "./contracts/smart-money.ts";
export * from "./contracts/strategy-definitions.ts";
export * from "./contracts/strategy-library.ts";
export * from "./contracts/stress-audit.ts";
export * from "./contracts/research-rigor.ts";
// The System Status page (apps/web) derives its types from the output type; its lab fixture test
// parses with the schema, and it refreshes at the contract interval. Nothing else of the feature
// is read outside this package.
export {
  SYSTEM_STATUS_REFRESH_SECONDS,
  type SystemStatusOverviewOutput,
  SystemStatusOverviewOutputSchema,
} from "./contracts/system-status.ts";
export * from "./contracts/todos.ts";
export * from "./contracts/top-down-thesis.ts";
export * from "./contracts/finviz.ts";
export * from "./contracts/finviz-lists.ts";
export * from "./finviz/finviz-sections.ts";
export * from "./contracts/valuation-scan.ts";
export * from "./contracts/valuation-screen.ts";
export * from "./contracts/vertex-chart-read.ts";
export * from "./contracts/vertex-experience.ts";
export * from "./contracts/vertex-notification-read.ts";
export * from "./contracts/order-market.ts";
export * from "./contracts/vertex-orders.ts";
export * from "./contracts/vertex-research-chat.ts";
export * from "./contracts/vertex-research-chat-conversation.ts";
export * from "./contracts/vertex-research-chat-debate.ts";
export * from "./contracts/vertex-research-chat-response.ts";
export {
  type ConfiguredAgentViewerOutput,
  VERTEX_VIEWER_GRANTS_ERRORS,
  type VertexViewerGrantIssueInput,
  type VertexViewerGrantIssueOutput,
  type VertexViewerGrantRevokeInput,
  type VertexViewerGrantRevokeOutput,
  type VertexViewerGrantsListOutput,
  VIEWER_GRANT_DEFAULT_TTL_HOURS,
  VIEWER_GRANT_ENVIRONMENTS,
  VIEWER_GRANT_MAX_TTL_HOURS,
  VIEWER_GRANT_MIN_TTL_HOURS,
  VIEWER_GRANT_REASON_MAX_LENGTH,
  VIEWER_GRANT_REASON_MIN_LENGTH,
  VIEWER_GRANT_RESOURCES,
  type ViewerCandidateScopeOutput,
  type ViewerEligibilityReason,
  type ViewerGrantEnvironment,
  type ViewerGrantGroupOutput,
  type ViewerGrantGroupState,
  type ViewerGrantResource,
} from "./contracts/vertex-viewer-grants.ts";
export * from "./contracts/vertex-worker-rpc.ts";
export * from "./contracts/watchlist.ts";
export * from "./flow/flow-control-rules.ts";
export * from "./flow/flow-exhaustion.ts";
export {
  ABSORPTION_DELTA_RATIO,
  ABSORPTION_MIN_TRADES,
  type AbsorptionSide,
  absorptionOf,
  countStacks,
  FLOW_GROUPS,
  FLOW_INSTRUMENTS,
  FLOW_OPTION_STREAMS,
  type FlowGroup,
  type FlowInstrument,
  type FlowOptionParity,
  type FlowOptionStream,
  findStacks,
  flowOptionStreamForSymbol,
  flowOptionSymbolForTicker,
  flowSymbolForTicker,
  IMBALANCE_RATIO,
  isFlowSymbol,
  type LevelCell,
  STACK_LEVELS,
  type StackedImbalanceRun,
} from "./flow/flow-features.ts";
export * from "./flow/flow-hedging-pressure-rules.ts";
export * from "./flow/flow-iceberg-rules.ts";
export * from "./flow/flow-liquidity-heatmap-rules.ts";
export * from "./flow/flow-live-dom-rules.ts";
export * from "./flow/flow-microstructure-rules.ts";
export * from "./flow/flow-off-exchange-levels-rules.ts";
export * from "./flow/flow-option-bubbles-rules.ts";
export * from "./flow/flow-put-call-ratio-rules.ts";
export * from "./flow/flow-strike-heatmap-rules.ts";
export * from "./flow/flow-tape-speed-rules.ts";
export * from "./flow/flow-trade-bubbles-rules.ts";
export * from "./flow/flow-trade-signing.ts";
export * from "./flow/flow-whale-rules.ts";
export * from "./generated/public-registry.ts";
export * from "./gex-wall-drift-rules.ts";
export {
  MARKET_NOTE_CONTEXT_HEADER,
  MARKET_NOTE_CONTEXT_MAX_NOTES,
  marketNoteContextLines,
  marketNoteSourceKey,
  marketNoteStatus,
  marketNoteVerification,
} from "./market-notes.ts";
export {
  buildOpenApiDocument,
  OPENAPI_INFO,
  serializeOpenApiDocument,
} from "./openapi.ts";
export {
  computeOptimizationAnalytics,
  OPTIMIZATION_ANALYTICS_VERSION,
  PROFILE_BINS,
} from "./optimization-analytics.ts";
export { crrParams, priceCrr } from "./options/binomial-tree.ts";
export {
  type BlackScholesInput,
  type BlackScholesResult,
  blackScholes,
  blackScholesHigherOrder,
  daysToExpiry,
  expiryCloseMs,
  type HigherOrderGreeks,
  type OptionRight,
  optionLambda,
  optionMarkPrice,
  yearsToExpiry,
} from "./options/options-chain-greeks.ts";
export {
  type AtmPairRow,
  computeOptionsExpectedMove,
  findAtmPairRow,
  STRADDLE_TO_ONE_SIGMA,
} from "./options/options-expected-move.ts";
export * from "./paper-replay.ts";
export * from "./pick-lists/ibkr-scanner-list.ts";
export * from "./pick-lists/pick-list-sources.ts";
export * from "./order-market-prices.ts";
export * from "./position-option-contract.ts";
export {
  auditNonEmptyTradeConcentration,
  auditTradeConcentration,
  type ConcentrationTradeInput,
} from "./quant-lab/quant-concentration.ts";
export {
  extractMonkeyMetric,
  type InstantRuleMonkeyTestInput,
  type MonkeyTestInput,
  runInstantRuleMonkeyTest,
  runMonkeyTest,
  runStrategyMonkeyTest,
  type StrategyMonkeyTestInput,
} from "./quant-lab/quant-monkey-test.ts";
export {
  type AlignedTrialReturns,
  alignTrialReturns,
  assessPbo,
  computePbo,
  DEFAULT_PBO_PARTITIONS,
  MAX_PBO_PARTITIONS,
  MAX_PBO_RETURN_MAGNITUDE,
  MAX_PBO_WORK,
  MIN_PBO_PARTITIONS,
  MIN_PBO_TRIALS,
  MIN_PERIODS_PER_PARTITION,
  type OptimizationPbo,
  OptimizationPboSchema,
  PBO_METRICS,
  PBO_VERSION,
  type PboAssessment,
  PboAssessmentSchema,
  type PboDegradation,
  PboDegradationSchema,
  type PboInput,
  PboInputError,
  PboInputSchema,
  type PboLogitSummary,
  PboLogitSummarySchema,
  type PboMetric,
  PboMetricSchema,
  type PboResult,
  PboResultSchema,
  type PboStochasticDominance,
  PboStochasticDominanceSchema,
  pboCombinationCount,
  type TrialEquityPoint,
  TrialEquityPointSchema,
  type TrialEquitySeries,
  TrialEquitySeriesSchema,
  toOptimizationPbo,
} from "./quant-lab/quant-pbo.ts";
export {
  evaluateStressScorecard,
  type InstantRuleStressAuditInput,
  runInstantRuleStressAudit,
  runStrategyStressAudit,
  runStressAudit,
  type StrategyStressAuditInput,
  type StressAuditInput,
} from "./quant-lab/quant-stress-audit.ts";
export {
  auditStrategySpec,
  evaluateBacktestSkeptic,
  scanBacktestSourceForLookahead,
} from "./quant-lab/quant-backtest-skeptic.ts";
export {
  appendDecisionLedgerEntry,
  DECISION_LEDGER_GENESIS_HASH,
  type NewDecisionLedgerInput,
  verifyDecisionLedger,
} from "./quant-lab/quant-decision-ledger.ts";
export {
  type AdwinResult,
  type DistributionDriftResult,
  evaluateStatisticalDrift,
  type PageHinkleyResult,
  type StatisticalDriftDiagnostics,
} from "./quant-lab/quant-drift-stats.ts";
export { inspectFinancialTextForInjection } from "./quant-lab/quant-info-injection-guard.ts";
export {
  analyzeMicrostructure,
  decomposeImplementationShortfall,
  estimateKyleLambda,
  type ImplementationShortfallResult,
  type KyleLambdaResult,
  type MeanReversionHalfLifeResult,
  MicrostructureInputError,
  meanReversionHalfLife,
  microprice,
  orderBookImbalance,
  type SquareRootImpactResult,
  squareRootMarketImpact,
  validateMicrostructureInput,
} from "./quant-lab/quant-microstructure.ts";
export {
  evaluatePaperToLiveReadiness,
  evaluatePostTradeReview,
} from "./quant-lab/quant-paper-readiness.ts";
export {
  type BayesianReturnUncertainty,
  type ConformalReturnIntervals,
  type UncertaintyDiagnostics,
  uncertaintyDiagnostics,
} from "./quant-lab/quant-uncertainty.ts";
export { OWNER_RISK_CAPS, suggestAllocation } from "./risk-allocator.ts";
export {
  type AggregateGreeks,
  CONTRACT_MULTIPLIER,
  computeOptionPayoffProfile,
  DAILY_REDEPLOYMENT_SHORT_OPTION_STRUCTURES,
  DAILY_REDEPLOYMENT_STRUCTURES,
  type DailyRedeploymentStructure,
  type EvaluatedPositionRisk,
  evaluateRedeploymentGates,
  type GateEvaluationPositionInput,
  LEVERAGED_3X_ETF_DENYLIST,
  type LegGeometryValidation,
  type OptionPayoffLegInput,
  type OptionPayoffPoint,
  type OptionPayoffProfile,
  type RedeploymentGateVerdict,
  summarizeRedeploymentGates,
  validateOptionStructureLegs,
} from "./daily-redeployment-math.ts";
export * from "./contracts/collector-jobs.ts";
export * from "./service-health.ts";
export * from "./signal-alerts.ts";
export * from "./strategy-deployment-eligibility.ts";
export * from "./strategy-dsl.ts";
export * from "./strategy-study-tags.ts";
export * from "./tight-base-scanner.ts";
