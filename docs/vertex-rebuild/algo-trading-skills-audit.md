# Algo-Trading-Skills audit

Card `vertex-quants-md-algo-infra-audit`, 2026-12-23. Research and read-only reports only. Nothing in this work places, changes or cancels an order, and no arming state or risk setting changes.

![Before: a warning text only. After: the Risk tab lists each option that can turn into shares, with status, reason and share count. Of 103 modules, 17 are covered, 3 are built here, 21 are partial, 4 are gaps and 58 do not apply.](designs/algo-trading-skills-audit/before-after.svg)

## Result

[Algo-Trading-Skills](https://github.com/HimanshuJ16/Algo-Trading-Skills) (Apache-2.0, read at commit `925e831b`) has 501 free reference modules. This audit compares the 103 modules on options, execution quality and market microstructure with the Vertex code.

|Verdict|Modules|Meaning|
|---|---|---|
|COVERED|17|Vertex has an equal or stronger path|
|BUILT|3|Missing before this card; built here|
|PARTIAL|21|A part exists; the note names the missing part|
|GAP|4|Nothing exists and Vertex can use it|
|NOT_APPLICABLE|58|The owner rules or the product exclude it|

### Built and fixed in this change

- **Options that can turn into shares.** The owner rule is "no shares ever", but every vertical and calendar has a short American option. The [Risk tab](portfolio-risk-report.md#options-that-can-turn-into-shares) now shows each held option that exercise or assignment can turn into shares, and why.
- **Time to expiry on early-close days.** `expiryCloseMs` used 16:00 New York on days when the NYSE closes at 13:00. Chain Greeks and the expected-move cone had 3 hours too much on 24 December, 3 July and the day after Thanksgiving.
- **Slippage in dollars.** `researchRigor.evaluatePostTradeReview` counted an option contract as one share, so `totalSlippageDollars` was 100 times too small. A fill can now state its `multiplier`; the default is 100.

### Most valuable open gaps

|Card|What is missing|Modules it closes|
|---|---|---|
|`vertex-order-quote-capture-tca`|Bid, ask and mid at order submit, joined to IBKR fills. Without them nobody can compute the effective spread or the real slippage of an order|7|
|`vertex-order-ticket-market-checks`|A warning for a halted underlying, limits on the contract price increment, limit proposals from the live quote|3|
|`vertex-iv-surface-arbitrage-flags`|Butterfly and calendar arbitrage checks, so that a bad quote does not look like skew. Closed after the audit by PR #696|1|
|`vertex-margin-use-alert`|A read-only alert on margin use; today the page shows the number only|2|

The first two change the order ticket or the submit path, so each needs its own change and full review. The other partial rows have low value today; their next step is in the table.

## Method

1. Scope: all modules of the upstream domains `execution-algorithms`, `multi-asset-derivatives` and `market-microstructure-latency`, and 19 modules on options, margin and transaction costs from other domains.
2. Each module was read and compared with the Vertex function body, not only with names. A script checked that all 103 modules have one verdict, that every cited file exists and that every cited function is in that file.
3. Upstream quality: the 4,120 tests of the 103 modules pass. They ran in a sandbox without network, credentials or write access. No upstream code runs in Vertex.
4. Adapted: the early-exercise and expiry rules of `early-exercise-assignment-risk-management` and `options-pin-risk-management-at-expiry` (see `NOTICE`). Vertex adds the estimate of the next ex-dividend date, the net shares per expiry and the rule that missing data is never clear.
5. Dividend estimate: a replay of 2,009 real ex-dates of 61 US-listed names (Yahoo, 10 years). The earliest date was too late for 18 of them (0.9%), and the dividend was larger than the limit of the check for 16 (0.8%). Nearly all are special dividends or a changed schedule.

Limits: a verdict is a reading of the code on 2026-12-23, at `e4eea8ea`; later changes are not in the counts. The other 398 modules were not read; the list is at the end.

## Coverage tables

### Execution algorithms (32)

|Module|Verdict|Vertex path|Notes|
|---|---|---|---|
|`algo-parameter-defaults-by-instrument-liquidity-tier`|PARTIAL|`apps/web/src/components/portal/position-actions-model.ts` → `defaultLimit`; `apps/web/src/components/portal/position-actions-model.ts` → `comboLimit`; `packages/api/src/options-engine/pricing.ts` → `halfSpread`|VWAP and TWAP defaults do not apply. Missing: a limit default that follows liquidity. The "marketable" option limit is always 5% from the mark. halfSpread has measured half-spreads per ETF (SPY 0.45%, USO 5.5%), but the ticket does not use them. Next: Card `vertex-order-ticket-market-checks`.|
|`conditional-order-logic-for-execution-triggers`|PARTIAL|`packages/api/src/contracts/attached-exit-plan.ts` → `validateAttachedExitPlan`; `services/execution/vertex_execution/paper_deploy/exit_rule.py` → `decide_exit`; `infra/quant-vps/exec-node/runtime/nautilus/run_live.py` → `build_synthetic_stop_daemon`|Vertex checks target and stop prices. Paper exits have a timed rule. The engine can start a staged-protection daemon. Missing in this repo: a trigger evaluator that turns the attached target and stop into one-cancels-other exits, each released once. Next: Write a paper-only design for target/stop triggers with one-cancels-other. Any live order path needs an owner decision.|
|`execution-algorithm-kill-switch-integration`|PARTIAL|`infra/quant-vps/exec-node/runtime/watchdog/watchdog.py` → `create_kill_switch_file`; `infra/quant-vps/exec-node/runtime/nautilus/run_live.py` → `activate_synthetic_stop_kill_switch`; `packages/api/src/server/vertex-orders-rules.ts` → `evaluateOrder`|A latched stop file voids arming and blocks opening orders. Closes stay allowed. Missing: after the stop, no step lists or cancels resting opening orders and confirms each cancel. Cancel is a separate permission by policy. Next: Show resting opening orders when the kill switch is on. Any cancel-all action needs an owner decision.|
|`execution-cost-model-recalibration-cadence`|PARTIAL|`research/backtests/option-chain/calibrate.py` → `calibrate`; `packages/api/src/options-engine/pricing.ts` → `halfSpread`; `packages/api/src/quant-lab/quant-paper-readiness.ts` → `evaluatePaperToLiveReadiness`|A script proposes half-spreads from 20 days of quoted chains. A readiness check compares typed-in slippage with the assumption. Missing: a scheduled check of model cost against real fills, with bias per symbol. Constants are fixed in code. Next: Part of card `vertex-order-quote-capture-tca`.|
|`execution-slippage-attribution-timing-vs-sizing`|PARTIAL|`packages/api/src/quant-lab/quant-microstructure.ts` → `decomposeImplementationShortfall`|The function splits delay cost (decision to arrival) from trading cost (arrival to fill). Missing: stored decision and arrival mids for real orders, so the caller must type the inputs. Size impact is small at 1-20 contracts. Next: Part of card `vertex-order-quote-capture-tca`.|
|`post-only-limit-repricing-under-fast-markets`|PARTIAL|`services/execution/vertex_execution/paper_deploy/forward_runner.py` → `_round_to_tick`; `apps/web/src/components/portal/position-actions-model.ts` → `defaultLimit`; `packages/api/src/server/golive-drafts-sizing.ts` → `limitFromQuote`|Post-only repricing does not apply. The useful part is a tick-aligned price. Paper code rounds to the tick. Missing: live limits round to one cent and never read the option price increment, so IBKR can reject some single-leg orders. Next: Card `vertex-order-ticket-market-checks`.|
|`post-trade-execution-quality-scorecard`|PARTIAL|`packages/api/src/quant-lab/quant-paper-readiness.ts` → `evaluatePostTradeReview`; `apps/web/src/components/portal/trade-journal-model.ts` → `mergeJournalPlansWithFills`; `apps/web/src/components/portal/trade-journal-model.ts` → `journalKpis`|The review computes slippage from typed-in fills. It counted an option contract as one share, so the dollar slippage was 100 times too small (fixed in this change). Missing: stored fills with bid, ask and mid at submit, then effective spread, fill rate and slippage per symbol and structure. Next: Card `vertex-order-quote-capture-tca`.|
|`execution-algo-behavior-under-halted-instrument`|GAP|None|No order check reads a trading halt or LULD state. "halted" in the code means a stopped data feed or deployment. The go-live quote age limit helps only indirectly. Resting orders on a halted name get no warning. Parent-schedule handling does not apply. Next: Card `vertex-order-ticket-market-checks`.|
|`execution-algorithm-regression-testing-suite`|COVERED|`scripts/research/nautilus-golden.ts` → `buildGolden`; `services/execution/tests/test_failure_matrix.py` → `FailureMatrixTests`|Vertex has no slicing algorithm to replay. Golden fixtures compare Python backtest signals and costs with the TypeScript reference. A failure matrix tests duplicates, partial fills, cancel races and stale account observations in the paper execution path.|
|`iceberg-order-simulation-and-detection`|COVERED|`packages/api/src/flow/flow-iceberg-rules.ts` → `detectHeatmapIcebergs`; `packages/api/src/flow/flow-iceberg-rules.ts` → `updateLiveDomIcebergTracker`; `packages/api/src/flow/flow-iceberg-rules.ts` → `estimateRemainingHidden`|Vertex detects icebergs from depth snapshots and trade prints, both live and historical. It also estimates remaining hidden size. This is stronger than a simple traded-over-displayed screen. It is research data only.|
|`implementation-shortfall-minimization`|COVERED|`packages/api/src/quant-lab/quant-microstructure.ts` → `decomposeImplementationShortfall`; `packages/api/src/quant-lab/quant-microstructure.ts` → `squareRootMarketImpact`|The measurement half exists: Perold shortfall against the decision price, with delay, trading, opportunity and fee parts, plus square-root impact. The scheduling half (Almgren-Chriss) does not apply to 1-20 contract orders.|
|`minimum-fill-size-and-lot-rounding-logic`|COVERED|`packages/api/src/server/golive-drafts-sizing.ts` → `sizeDrafts`; `services/execution/vertex_execution/simulator.py` → `_floor`; `infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py` → `_check_combo_order_fields`|Draft size is rounded down to whole contracts in integer cents, and a zero size is refused. The paper simulator uses exact lot steps. The engine refuses fractional combo quantities. Board lots and crypto steps do not apply.|
|`queue-position-modeling-for-passive-orders`|COVERED|`services/research/backtesting/hftbacktest_backend.py` → `_configure_queue_model`; `services/research/backtesting/hftbacktest_backend.py` → `HftBacktestFillModel`; `services/research/backtesting/fill_models.py` → `TopOfBookReferenceFillModel`|The optional hftbacktest adapter has five queue models with latency for ES/NQ research. It needs qualified L2 data and returns a data gap without it. Queue value for live orders is not needed.|

Not applicable (19):

- `adaptive-execution-under-volatility-spikes`: Product reason: it adapts child orders of a TWAP, VWAP or POV schedule. Vertex sends one limit order of 1-20 contracts, with no child schedule. A volatility stop for new entries would be a risk gate, which the owner decides.
- `algo-wheel-broker-execution-quality-comparison`: Product reason: one IBKR account and no broker choice. There is nothing to rank or allocate between brokers.
- `auction-only-order-types-for-illiquid-names`: Owner rule: no share positions are opened. The module sends large equity blocks to closing auctions. Vertex accepts only LMT orders for options.
- `close-auction-participation-strategy`: Owner rule: no share positions are opened. The module trades equities in the closing cross from an imbalance feed. Vertex has no such feed and no option use for it.
- `cross-asset-hedge-execution-synchronization`: Owner rule: no shares, so no delta hedge in stock, and no convertible or ETF basis book. Spread legs go to IBKR as one combo order, not as a primary leg and a later hedge.
- `cross-venue-latency-arbitrage-defensive-design`: Product reason: no market making, no passive quotes on several venues and no co-location. The lead-venue pick-off problem does not occur.
- `dark-pool-routing-logic`: Product reason: no venue routing and no share blocks. Listed US options do not trade in equity dark pools. Orders are 1-20 contracts through IBKR SMART.
- `execution-algo-parameter-optimization-via-backtest`: Product reason: Vertex has no participation ceiling, risk aversion or peg offset to tune. Orders are single small limits. Strategy parameter studies exist, but they are a different job.
- `execution-algo-twap-vwap-slicing`: Product reason: orders are 1-20 contracts, so there is no large parent order to slice. Slicing would also add a new order path.
- `execution-venue-fee-tier-optimization`: Product reason: IBKR SMART chooses the venue. A retail account with 1-20 contract orders has no venue volume tiers to optimize.
- `iceberg-order-native-broker-support-vs-simulation`: Product reason: orders of 1-20 contracts do not need hidden reserve quantity. An iceberg would be a new order type and order path.
- `liquidity-seeking-algorithm-across-lit-and-dark-venues`: Product reason: no venue routing and no large parent orders. IBKR SMART handles the venue choice for small option orders.
- `multi-day-execution-schedules-for-very-large-orders`: Product reason: orders are 1-20 contracts and finish in one session. No order needs a multi-day participation schedule.
- `multi-order-netting-before-routing`: Product reason: one retail account with a few owner-confirmed orders cannot cross interest between desks internally. The order rules already refuse a second order on a contract with a resting order.
- `opening-auction-imbalance-based-execution`: Owner rule: no share positions are opened. The module trades equities in the opening cross from an imbalance feed. This is not an options workflow.
- `participation-of-volume-pov-execution`: Product reason: orders are 1-20 contracts, so pacing against market volume has no use. It would add a child-order algorithm and a new order path.
- `peg-order-types-for-passive-execution`: Owner-controlled order path: single and combo orders must be plain limit orders. Pegged types are refused by design. Automatic price following would be a new order path.
- `smart-order-router-failover-on-venue-outage`: Product reason: Vertex has one broker connection and no own router. IBKR SMART handles venue outages. An unknown broker acceptance blocks retry until reconciliation.
- `smart-order-routing-across-venues`: Product reason: no venue routing. IBKR SMART splits and routes the small option orders. Vertex sends no orders directly to exchanges.

### Options and other derivatives (28)

|Module|Verdict|Vertex path|Notes|
|---|---|---|---|
|`early-exercise-assignment-risk-management`|BUILT|`packages/api/src/portfolio-risk/share-risk.ts` → `buildShareRisk`; `packages/api/src/portfolio-risk/underlying-quote.ts` → `nextDividend`|Before: only research code (`early_exercise_review`) and settlement code that only tests call. Now the Risk tab checks every short stock or fund option that is held: time value, next dividend, and the age of prices and positions.|
|`options-pin-risk-management-at-expiry`|BUILT|`packages/api/src/portfolio-risk/share-risk.ts` → `buildShareRisk`; `services/execution/vertex_execution/paper_deploy/exit_rule.py` → `decide_exit`|Before: a rule for paper spreads only. Now the Risk tab warns for long and short options in the money or at most 5% out of the money in the three sessions before expiry, for every option on expiry day, and after the close.|
|`physical-vs-cash-settlement-handling`|BUILT|`packages/api/src/portfolio-risk/share-risk.ts` → `buildShareRisk`; `services/execution/vertex_execution/settlement.py` → `settle_option`|Now the Risk tab shows the shares that each option creates and the net shares per expiry, and leaves out index options that settle in cash. Delivery notices of futures do not apply.|
|`american-vs-european-style-option-exercise-handling`|PARTIAL|`services/execution/vertex_execution/settlement.py` → `settle_option`; `services/research/strategies/wheel.py` → `early_exercise_review`; `apps/web/src/features/quant-lab/roadmap-pricing.ts` → `binomialOptionTree`|Exercise style and dividend economics exist, but settle_option has no caller outside tests. Missing: for held long options, compare intrinsic value with the executable bid. The owner rule is sell, never exercise, so the check only warns. Next: Show bid versus intrinsic value for long in-the-money options in the read-only risk report.|
|`cross-asset-correlation-regime-shifts`|PARTIAL|`packages/api/src/portfolio-risk/portfolio-risk-report.ts` → `correlationPairs`; `packages/api/src/cross-asset-readouts.ts` → `usoScanReadout`|Pair correlations exist for held names (one window, up to 250 days) and for fixed cross-asset readouts. Missing: comparison of a recent correlation matrix with a baseline, and a shift alert. The book is options only, not risk parity. Next: Add recent versus one-year average pair correlation to the read-only risk report.|
|`variance-swap-and-volatility-derivative-pricing`|PARTIAL|`packages/api/src/market-readouts.ts` → `qqqIvHvReadout`; `packages/api/src/strategy-dsl-compile/indicators.ts` → `realizedVolatility`|Variance swaps are OTC and not traded. Realized volatility and implied versus realized for QQQ (VXN) exist. Missing: a model-free implied variance from an option strip for names without a Cboe volatility index. Next: Optional research metric: model-free implied variance from the stored chain, compared with realized volatility.|
|`vix-and-volatility-index-derivative-strategies`|PARTIAL|`packages/api/src/server/openbb.ts` → `readOpenbbVolContext`; `apps/web/src/features/openbb/view-model.ts` → `vxCurveRows`; `apps/web/src/features/quant-lab/options-desk.ts` → `vixTailHedgeComparison`|The VX futures curve is stored and shown with its change. The regime label uses VIX/VIX3M, not futures. Missing: front-two VX contango percent and annualized basis. Futures position sizing does not apply. Next: Add front-two VX contango percent and annualized basis to the volatility context panel.|
|`calendar-spread-and-multi-leg-order-atomicity`|COVERED|`infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py` → `_evaluate_combo`; `services/execution/vertex_execution/paper_deploy/policy.py` → `ibkr_shapes`|Spreads use one native IBKR BAG limit order, so there is no app-side legging. The live engine accepts verticals only and refuses calendars, diagonals and three or more legs. The module itself says a native spread makes its legging engine unnecessary.|
|`multi-leg-strategy-margin-optimization`|COVERED|`packages/api/src/server/golive-drafts-sizing.ts` → `maxLoss`; `infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py` → `_vertical_max_loss`; `packages/api/src/server/portfolio-monitor.ts` → `toSummary`|Go-live sizing uses the full maximum loss: debit paid, or width minus credit. The gate computes the same for verticals. The portfolio monitor shows initial and maintenance margin from IBKR. A second margin model would add little.|
|`options-greeks-real-time-portfolio-aggregation`|COVERED|`packages/api/src/portfolio-risk/portfolio-risk-report.ts` → `buildPortfolioRiskReport`|Sums dollar delta, dollar gamma per 1%, daily theta and vega over option rows, using the contract multiplier. It also adds SPY-beta weighted delta and stress. Greeks are computed per report from the position snapshot, not streamed.|

Not applicable (18):

- `binary-options-regulatory-and-risk-considerations`: The product trades listed US options with defined risk only. The Kalshi provider only reads market data for research. No binary option or event contract is traded.
- `commodity-futures-storage-and-carry-cost-modeling`: No commodity futures are traded; ES and NQ are research data without storage cost. The Quant Lab already has a simple forward and carry calculator (forwardPricingAnalysis).
- `convertible-bond-arbitrage-data-requirements`: Needs convertible bonds and a short share hedge. The account trades US options only and never opens shares.
- `credit-default-swap-basics-for-algo-context`: Credit default swaps are OTC products. OTC and swaps are outside the product, and no CDS data source is connected.
- `cross-margining-across-asset-classes`: One retail IBKR account with options only. There are no positions at different clearing houses, so no cross-margin offset exists.
- `dividend-futures-and-forward-modeling`: Dividend futures are not traded. A dividend estimate for option assignment is a separate need; see early-exercise-assignment-risk-management.
- `exchange-for-physical-efp-transactions`: EFP deals are privately negotiated futures and physical trades. The account trades neither, and orders go only through IBKR SMART.
- `futures-contract-roll-automation`: No futures position exists, so there is nothing to roll. For research data, load_nq in noise_band_futures_run.py picks the front contract by volume and back-adjusts prices at each roll.
- `futures-expiry-week-liquidity-and-volatility-handling`: The module cuts futures order size near expiry and demands a roll. No futures are traded. The strategy DSL already has an equity option expiry-week filter.
- `fx-forward-and-swap-position-tracking`: FX, forwards and swaps are excluded. The account is a US options account.
- `interest-rate-swap-exposure-in-multi-asset-portfolios`: Interest rate swaps are OTC products and are excluded. No bond or swap book exists.
- `options-margin-span-calculation-global`: SPAN margin is for futures, futures options and some foreign exchanges. The account holds US options with defined risk, and IBKR gives the real margin.
- `perpetual-futures-funding-rate-handling`: Perpetual futures are crypto products. Crypto trading is excluded.
- `quanto-options-and-cross-currency-derivative-structures`: All options are US listed and settle in USD. There is no FX exposure or quanto product.
- `single-stock-futures-where-available`: No futures are traded, and the cash-and-carry trade needs shares. The owner rule forbids opening shares.
- `total-return-swap-synthetic-exposure`: Total return swaps are OTC products and are excluded. Stock views use defined-risk options.
- `warrants-and-structured-product-integration`: Covered warrants, Turbos and CBBCs trade on foreign exchanges. The account trades US listed options only.
- `weather-derivatives-and-niche-instrument-handling`: Weather derivatives are niche futures or OTC products. They are outside the US options product.

### Market microstructure and latency (24)

|Module|Verdict|Vertex path|Notes|
|---|---|---|---|
|`clock-drift-monitoring-alerting-thresholds`|PARTIAL|`infra/quant-vps/exec-node/runtime/nautilus/arm_record_common.py` → `read_void_mark`|The arm record check rejects times over 2 seconds in the future. No code measures or alerts on the host clock offset (chrony, NTP, timesync). MiFID limits do not apply. Next: Add host time-sync state and offset to the read-only QuantVPS status collector.|
|`order-book-microstructure-signal-research`|PARTIAL|`packages/api/src/flow/flow-iceberg-rules.ts` → `computeCksOfiDelta`; `packages/api/src/quant-lab/quant-microstructure.ts` → `orderBookImbalance`; `packages/api/src/quant-lab/quant-microstructure.ts` → `microprice`|Six-branch order flow imbalance exists for ES and NQ. Missing: a test that relates imbalance or microprice to later mid moves (correlation, hit rate, out-of-sample). Iceberg scores use it without this proof. Next: Run a read-only study of stored ES/NQ depth: imbalance against forward mid returns, with an out-of-sample split.|
|`adverse-selection-measurement-for-passive-orders`|GAP|None|No markout after fills exists. IBKR executions carry price, commission and realized P&L, but no quote at fill or later mids. Few orders give a small sample, so results are only descriptive. Next: Part of card `vertex-order-quote-capture-tca`.|
|`market-maker-vs-taker-strategy-classification`|GAP|None|Vertex does not store whether a fill added or removed liquidity. IBKR can send this flag with an execution. Rebates do not matter, but the flag would support fill-quality reports. Next: Part of card `vertex-order-quote-capture-tca`.|
|`latency-monitoring-percentile-based-slas`|COVERED|`packages/observability/src/telemetry-hooks.ts` → `createTelemetryRecorder`; `packages/api/src/agent-production-alerts.ts` → `evaluateAgentAlertRule`|Operations record p50 and p95 with nearest rank. Agent alert rules check p95 latency and need a minimum sample count. Tail limits beyond p95 are not needed here.|
|`matching-engine-throttle-and-message-gapping-detection`|COVERED|`infra/quant-vps/history/vertex_history.py` → `MessageLimiter.wait`; `infra/quant-vps/history/vertex_history.py` → `Pacer.wait_for`|The data gateway limits message and request rates and handles lost-data code 1101. TWS API clients have no exchange sequence session to manage. Order volume is far below any limit.|
|`microstructure-noise-filtering-for-hf-signals`|COVERED|`packages/api/src/quant-lab/quant-microstructure.ts` → `microprice`; `apps/web/src/features/quant-lab/timeseries.ts` → `kalmanFilter`|Size-weighted mid and a Kalman filter both exist as research calculations. They are not joined into one signal, and no high-frequency strategy needs that.|

Not applicable (17):

- `clock-synchronization-ptp-for-trading-hosts`: Vertex sends a few limit orders through IBKR SMART from one VPS. PTP and NIC timestamps have no use. NTP is enough.
- `co-location-provider-selection-and-network-topology`: Vertex sends a few limit orders through IBKR SMART from one VPS. Co-location is excluded.
- `colocation-latency-budget-accounting`: Vertex sends a few limit orders through IBKR SMART from one VPS. There is no co-located hot path to profile in nanoseconds.
- `exchange-fee-tier-and-rebate-structure-analysis`: A retail SMART-routed account with 1-20 contracts does not choose venues or chase volume tiers. IBKR commissions are already in the cost profiles.
- `exchange-gateway-redundancy-and-failover-testing`: There is one IBKR gateway and no direct exchange session. Login recovery needs a human by owner rule, so automatic failover is excluded.
- `exchange-matching-engine-behavior-under-load`: Vertex does not quote or make markets. Matching-engine queue delay does not change its few limit orders.
- `exchange-self-match-prevention-configuration`: One account sends few orders through IBKR. There are no parallel quoting processes and no direct iLink or FIX session.
- `fpga-based-market-data-processing-evaluation`: Vertex sends a few limit orders through IBKR SMART from one VPS. FPGA hardware is excluded.
- `hardware-timestamping-vs-software-timestamping-accuracy`: Market data arrives through the IBKR and vendor APIs. NIC capture timestamps are not available and not needed.
- `latency-arbitrage-defensive-order-sizing`: The module sizes passive quotes across venues. Vertex does not make markets and does not choose venues.
- `message-rate-limit-vs-latency-tradeoff-tuning`: The module tunes a quote reprice interval. Vertex does not run a quoting strategy.
- `microwave-vs-fiber-network-links-for-cross-market-latency`: Vertex sends a few limit orders through IBKR SMART from one VPS. Network link choice is excluded.
- `network-jitter-impact-on-strategy-performance`: Vertex sends a few limit orders through IBKR SMART from one VPS. No strategy depends on packet delay variation.
- `order-to-trade-ratio-fee-penalty-avoidance`: Venue order-to-trade limits apply to direct members with heavy message traffic. Vertex sends a few orders through IBKR.
- `strategy-latency-budget-decomposition`: Vertex sends a few limit orders through IBKR SMART from one VPS. No strategy has a tick-to-trade budget to split.
- `tick-size-pilot-program-impact-assessment`: The module studies a market-rule change on a desk with much flow. Vertex has too few fills and no shares book.
- `tick-to-trade-latency-measurement`: Vertex sends a few limit orders through IBKR SMART from one VPS. Wire-level tick-to-trade time does not matter.

### Options, margin and transaction-cost modules of other domains (19)

|Module|Verdict|Vertex path|Notes|
|---|---|---|---|
|`backtest-vs-live-performance-divergence-tracking`|PARTIAL|`packages/api/src/forward-drift.ts` → `evaluateDrift`; `packages/api/src/quant-lab/quant-drift-stats.ts` → `evaluateStatisticalDrift`; `packages/api/src/server/paper-forward-runner.ts` → `tickPaperForward`|Paper runs are compared with the backtest on Sharpe, win rate, profit factor and drawdown. Missing: real IBKR fills as input, and a split of the gap into slippage, fees and signal. Next: Part of card `vertex-order-quote-capture-tca`.|
|`broker-account-margin-call-handling`|PARTIAL|`apps/web/src/components/portal/portfolio-monitor-model.ts` → `summaryStats`; `packages/api/src/server/portfolio-monitor.ts` → `toSummary`|The monitor shows margin use, excess liquidity and cushion. Missing: tiered warnings. Automatic de-leveraging is owner-controlled. Defined-risk trades make a margin call unlikely, but early assignment can cause one. Next: Card `vertex-margin-use-alert`.|
|`margin-utilization-circuit-breaker`|PARTIAL|`apps/web/src/components/portal/portfolio-monitor-model.ts` → `summaryStats`|Maintenance margin divided by equity is calculated for display only. Missing: thresholds, an alert and a latched state. Order policy caps max loss, not margin use. A halt needs an owner decision. Next: Card `vertex-margin-use-alert`.|
|`options-backtesting-with-realistic-iv-surface`|PARTIAL|`packages/api/src/options-engine/pricing.ts` → `smileIv`; `services/research/strategies/qc_ports/options.py` → `term_atm_iv`; `services/research/strategies/stoploss_premium/real_quotes.py` → `open_real_trade`|Each leg uses a calibrated put or call skew. Calendars also use a term structure, and one study uses real quotes. Missing: verticals use one IV index level for every expiry length. Next: Measure the vertical pricing error by days to expiry against stored chain snapshots before any model change.|
|`options-chain-expiry-cycle-conventions-by-exchange`|PARTIAL|`packages/api/src/options-engine/calendar.ts` → `monthlyExpiration`; `packages/api/src/options/options-chain-greeks.ts` → `expiryCloseMs`; `packages/api/src/nyse-calendar.ts` → `nyseCloseMinute`|Monthly expiry handles holidays. The shared time to expiry always used 16:00 New York; it now uses 13:00 on an NYSE early close (fixed in this change). Missing: SPX and NDX monthly options that settle on the opening price. Next: Add the settlement class to the chain contract, then end these options at the open.|
|`options-implied-volatility-surface-construction`|PARTIAL|`packages/api/src/server/options-analytics-engine.ts` → `ivSurface`; `packages/api/src/server/options-analytics-engine.ts` → `skew`; `packages/api/src/portfolio-risk/portfolio-risk-math.ts` → `impliedVolatility`|The surface picks the nearest vendor IV on a moneyness grid. Missing: a fitted smile per expiry, and butterfly and calendar arbitrage checks. Bad quotes can therefore show as real skew. Next: Card `vertex-iv-surface-arbitrage-flags`.|
|`tail-risk-hedging-with-options`|PARTIAL|`apps/web/src/features/quant-lab/options-desk.ts` → `vixTailHedgeComparison`|The calculator prices one purchase: it compares SPY and VIX tail hedges from a premium budget and limits the budget to the 2% loss rule. Paper put-spread hedge examples also exist. Missing: the cost of rolling the hedge over a year. Next: Add the yearly cost of rolling the hedge to the calculator.|
|`transaction-cost-analysis-tca-integration`|PARTIAL|`packages/api/src/quant-lab/quant-microstructure.ts` → `decomposeImplementationShortfall`; `packages/api/src/quant-lab/quant-microstructure.ts` → `squareRootMarketImpact`; `packages/api/src/quant-lab/quant-paper-readiness.ts` → `evaluatePostTradeReview`|Shortfall, impact and slippage formulas exist, but the caller must supply all prices. Missing: stored decision and arrival mids per order, joined to IBKR fills, and estimated against realized cost. Next: Card `vertex-order-quote-capture-tca`.|
|`section-1256-contract-tax-treatment-us-futures`|GAP|None|The trade journal has a wash-sale check but no Section 1256 split. Futures are not traded. Broad-index options such as SPX can qualify, ETF options do not. The broker tax form remains the authority. Next: If real SPX or XSP trades start, add a 60/40 label in the journal as information only.|
|`broker-api-idempotent-cancel-requests`|COVERED|`infra/quant-vps/exec-node/runtime/nautilus/ibkr_account.py` → `cancel`; `infra/quant-vps/exec-node/runtime/nautilus/ibkr_account.py` → `_assert_cancel_expected_order`; `infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py` → `cancel_order`; `infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py` → `_reservation_resolved`|Cancel first reads open orders, rejects final orders and waits for a cancelled status. A timeout is an error, not success. The close reservation stays until a final status or the position proves the result.|
|`execution-realistic-simulation`|COVERED|`packages/api/src/backtest-costs.ts` → `fillCosts`; `packages/api/src/option-combo-stress.ts` → `evaluateComboSpreadStress`; `services/research/backtesting/fill_models.py` → `TopOfBookReferenceFillModel.simulate_fills`; `services/execution/vertex_execution/paper_deploy/venue.py` → `SimulatedPaperVenue.fill`|Fills include half spread, slippage, commission and fees. Option combos get a spread stress. Futures studies also support latency, book walk and a queue model.|
|`options-chain-data-normalization-across-vendors`|COVERED|`packages/api/src/options/options-chain-merge.ts` → `mergeOptionsChain`; `packages/api/src/options/options-chain-greeks.ts` → `optionMarkPrice`; `services/openbb/vertex_openbb/options_math.py` → `parse_contracts`|Quant Data, IBKR, Yahoo and Nasdaq merge into one typed chain with a source per value. OCC symbols are parsed, bad rows counted and mark prices built from bid and ask.|
|`options-flow-unusual-activity-detection`|COVERED|`packages/api/src/flow/flow-options.ts` → `parseOptionPrints`; `packages/api/src/flow/flow-options.ts` → `oiFlags`; `packages/api/src/server/smart-money.ts` → `unusualActivity`|Prints carry aggressor side, sweep or block type, premium and volume against open interest. A screener ranks unusual contracts. Open interest of zero is treated as not reported.|
|`paper-to-live-promotion-checklist`|COVERED|`packages/api/src/quant-lab/quant-paper-readiness.ts` → `evaluatePaperToLiveReadiness`|Read-only checks cover paper days or trades, signal match, slippage against the assumption, return gap, error-free sessions and a kill-switch drill. Inputs come from the caller. The owner still decides arming.|
|`real-time-greeks-recalculation-on-market-moves`|COVERED|`packages/api/src/portfolio-risk/portfolio-risk-report.ts` → `buildPortfolioRiskReport`; `packages/api/src/options/options-chain-greeks.ts` → `blackScholes`|The risk report fully reprices every option and sums net Greeks on each load. The book is small, so a delta-gamma shortcut to save CPU is not needed.|

Not applicable (4):

- `best-execution-record-keeping-global`: MiFID Article 27 and FINRA Rule 5310 bind firms that handle client orders. Vertex is one retail account. Fill quality belongs to the cost-analysis gap.
- `broker-order-type-capability-matrix`: There is one broker. Spread orders must be limit orders. Emulated order types would add new order paths, which are owner-controlled.
- `cboe-options-exchange-api-integration`: Orders go through IBKR SMART as one combo order. A retail account has no direct Cboe FIX session or auction access.
- `greeks-based-portfolio-hedging-automation`: Automatic hedge orders are a new order path, which the owner controls. The analysis part exists as a read-only calculator with defined-risk hedge spreads.

## Not read (398)

These domains are outside the card. The count is without the 19 modules that the audit took from them.

|Upstream domain|Modules|
|---|---|
|`backtesting-methodology`|27|
|`broker-integration`|33|
|`crypto-custody-security`|29|
|`data-management-global`|34|
|`deployment-ops`|29|
|`financial-ml`|38|
|`global-market-integration`|43|
|`portfolio-multi-strategy`|28|
|`quant-research-alt-data`|19|
|`real-time-architecture`|31|
|`regulatory-compliance-global`|37|
|`risk-management`|35|
|`tax-accounting-reporting-global`|15|
