# Design Plan: 0DTE Gate Fitness Upgrades (Layer 2 Strategy-Family Profiles & Combo Spread Stress)

![Before vs After: Single Universal Gate to Two-Layer Strategy-Family Validation Profiles](./before-after.svg)

## Goal

Implement the research and backtest validation upgrades recommended by the `vertex-0dte-gate-fitness-audit` report without altering live execution, live order validation, arming, or owner risk limits:

1. Define an immutable **Layer 1 Universal Hard Owner Safety Floor** alongside **Layer 2 Strategy-Family Validation Profiles** for six strategy classes in TypeScript (`packages/api`) and Python (`services/research`).
2. Replace equity basis-point cost stress for options families with **cents-per-leg NBBO combo spread stress** (`1.5x` mandatory pass, `2x` non-blocking diagnostic, plus exchange/OCC fees and exit widening).
3. Remove the mathematically misaligned binary `DSR >= 0.95` gate for rare-event options studies (`rare-event-options`: `dsrMode = "exempt"`, `M <= 3`, `maxEventsPerYear = 24`, matched-control alpha CI) and make DSR diagnostic when `skew < -1.5` for `daily-0dte-options` with hard replacement floors (`M <= 5`, `PBO <= 0.25`, `CVaR95 >= -0.02`, matched-control CI `> 0`).
4. Add block-bootstrap expectancy CI, block-bootstrap drawdown, and `CVaR95` evaluation helpers (reusing `backtest-analytics.ts` and `quant-arrays.ts`), wire optional `strategyFamily` enforcement into `autopilot-gate.ts`, and cover every profile and stress path with deterministic unit tests at 100% coverage.

## Requirement Classification

- **Capability (Vertex research domain):** Strategy-family backtest validation profiles, cents/leg NBBO combo spread stress, and rare-event DSR exemption.
- **Convention:** Layer 1 hard safety rules are immutable; research validation always returns `executionAuthority: "none"` and never authorizes orders, arming, or risk-limit changes.
- **Implementation:** Zod contracts + pure TypeScript modules under `packages/api/src/` mirrored by stdlib-only frozen Python dataclasses under `services/research/strategies/gate_profiles.py`.

## Safety & Non-Goals (Hard Rules)

- **Layer 1 Universal Hard Owner Safety Rules are untouched and immutable:** options-only (no shares ever), defined risk always (`<= 2%` NLV max loss per trade; policy documents the low-priced CSP `<= 2%` NLV exception while live `final-order-gate.ts:143` currently enforces stricter rejection of all 1-leg `SELL` orders), short-option exclusions (3x leveraged ETFs, earnings week, unacceptable 30% drawdown underlyings), 3-trading-day loser exit and `15:45 ET` expiry-day winner close (never exercise), fail-closed JEV + net-drift/GEX gate, `ZERO_DTE_GATES` (`Z01-Z08`), and explicit human owner approval before arming or live orders.
- **Research scope split:** Bar-based families (`macro-regime`, `trend-following`, `intraday-momentum`) are tagged `researchScope: "underlying-signal-only"` (underlying bar research only; any live expression must use a defined-risk option structure under Layer 1, never shares). Option families (`swing-options`, `daily-0dte-options`, `rare-event-options`) are tagged `researchScope: "defined-risk-options"` and enforce trade-level Layer 1 invariants (`optionsOnly`, `definedRiskOnly`, `<= 2%` NLV max loss, no excluded short-option underlyings).
- **Live order validation is untouched:** `packages/api/src/server/final-order-gate.ts` (including line 143 1-leg `SELL`/CSP rejection and line 192 `legs.length !== 2` 4-leg combo rejection) is NOT modified. Adding 4-leg defined-risk combos (`iron-condor`, `iron-butterfly`) or CSPs to live order validation remains a separate owner decision.
- **Operational readiness (`ZERO_DTE_GATES` `Z01-Z08`) is strictly separated from research fitness:** `evaluateStrategyFamilyGate` returns `researchValidationPassed` separately from `operationalReadiness` (`liveDeploymentBlocked: true`, `paperReady: false`, `liveAllowed: false`, `missingReadinessGates: ["Z01".."Z08"]` immutable with zero caller override), honoring `services/research/strategies/zero_dte.py`.
- **No owner-decision paths are modified:** Every created or modified file classifies as `"none"` under `scripts/ci/merge-conditions.ts` `classifyPath()`.
- **Backward compatibility:** Existing callers of `evaluateGate` in `packages/api/src/autopilot-gate.ts` that omit `strategyFamily` retain exact `autopilot-gate-v1` behavior.

## Architecture & Exact File Map

| Action | File | Responsibility |
| --- | --- | --- |
| Create | `packages/api/src/contracts/gate-profiles.ts` | `.strict()` Zod schemas and deeply frozen (`deepFreeze`) constants for `LAYER1_UNIVERSAL_SAFETY_RULES`, `STRATEGY_FAMILY_IDS`, `StrategyFamilySchema`, `GateProfileSchema`, `STRATEGY_FAMILY_GATE_PROFILES`, `OptionComboCostModelSchema`, `OptionComboTradeSchema`, and `GATE_PROFILE_VERSION`. |
| Create | `packages/api/src/option-combo-stress.ts` | Pure cents/leg NBBO combo spread cost and `0x / 1x / 1.5x / 2x` stress evaluator (`comboSpreadCostDollars`, `evaluateComboSpreadStress`) with Layer 1 `<= 2%` NLV max-risk + entry-cost and realized-loss checks, `1.5x` pass + `2x` diagnostic, arithmetic `meanNetRomr`, and capital-weighted `aggregateNetRomr`. |
| Create | `packages/api/src/gate-profiles.ts` | Pure strategy-family validation evaluator (`getGateProfile`, `cvar95`, `blockBootstrapMeanCi`, `blockBootstrapDrawdown`, `evaluateStrategyFamilyGate`) reusing `blockResample`, `createRandom`, `seedFrom` (`backtest-analytics.ts`) and `quant-arrays.ts` primitives. |
| Modify | `packages/api/src/contracts/autopilot.ts` | Additive optional `strategyFamily` field on `AutopilotGateSchema` so `evaluateGate` reports with a `strategyFamily` stay Zod-valid without breaking existing callers or the 8-check enum. |
| Modify | `packages/api/src/autopilot-gate.ts` | Optional `strategyFamily?: StrategyFamily` on `evaluateGate` and `neighbourCheck`: refuses option families (`swing-options`, `daily-0dte-options`, `rare-event-options`) with `InstantBacktestInputError`; for bar-based families (`macro-regime`, `trend-following`, `intraday-momentum`), applies profile thresholds, `>= minProfitableFolds`, clamped block-bootstrap Monte Carlo (`{ drawdownP5, finalP5, finalP50, probabilityOfProfit }`), `maxDrawdown === 0 && cagr > 0` Calmar handling, and family-aware `neighbourCheck`. |
| Modify | `packages/api/src/index.ts` | Re-export every public value, schema, and type from `contracts/gate-profiles.ts`, `option-combo-stress.ts`, and `gate-profiles.ts` so `bun run lint:knip` passes cleanly. Internal helpers stay module-private. |
| Create | `services/research/strategies/gate_profiles.py` | Pure Python stdlib-only (no `numpy`/`scipy`) frozen dataclass (`tuple`-only collections) mirror of Layer 1, all 6 Layer 2 `GateProfile` presets, FNV-1a + mulberry32 PRNG, `combo_spread_cost_dollars`, `evaluate_combo_spread_stress`, `cvar95`, `block_bootstrap_mean_ci`, `block_bootstrap_drawdown`, `evaluate_strategy_family_gate`, `experiment_gate_criterion_hints`, and `--dump-json` CLI serializer (`export_gate_profiles_json`). `services/research/strategies/__init__.py` remains untouched. |
| Create | `packages/api/src/option-combo-stress.test.ts` | 100%-coverage unit tests for `option-combo-stress.ts`. |
| Create | `packages/api/src/gate-profiles.test.ts` | 100%-coverage unit tests for `contracts/gate-profiles.ts` and `gate-profiles.ts`, nested deep-freeze immutability tests, all 6 families, and live TS-vs-Python parity via `spawnSync("python3", ["-B", "-I", ".../gate_profiles.py", "--dump-json"])`. |
| Modify | `packages/api/src/autopilot-gate.test.ts` | Unit tests for `evaluateGate` and `neighbourCheck` with `strategyFamily` (bar-based families + option-family refusal), keeping `autopilot-gate.ts` at 100% coverage. |
| Create | `services/research/tests/test_gate_profiles.py` | Offline pytest suite covering all 6 Python profiles, cents/leg combo stress, rare-event DSR exemption, Layer 1 enforcement, `cvar95`, block bootstrap, and `experiment_gate_criterion_hints` compatibility with `AcceptanceCriterion` / `PROMOTION_GATES`. |
| Modify | `services/research/tests/ci-suites.txt` | Register `services/research/tests/test_gate_profiles.py` (as its relative entry inside `services/research/`) to satisfy `scripts/ci/research-python.sh` completeness check. |

## Layer 1 Universal Safety Floor Contract (`LAYER1_UNIVERSAL_SAFETY_RULES`)

Deeply frozen object validated by `Layer1SafetyRulesSchema` (`.strict()`, literal values cannot be relaxed):

- `version`: `"layer1-safety-v1"`
- `executionAuthority`: `"none"`
- `optionsOnlyNoSharesEver`: `true`
- `definedRiskAlways`: `true`
- `maxLossPctNlv`: `0.02`
- `shortDatedPremiumCapPctNlv`: `0.02`
- `leapsPremiumCapPctNlv`: `0.06`
- `lowPricedCspPolicyMaxLossPctNlv`: `0.02` (policy cap; live `final-order-gate.ts:143` currently rejects all 1-leg `SELL` orders)
- `loserExitTradingDaysBeforeExpiry`: `3`
- `winnerExpiryCloseEt`: `"15:45"`
- `neverExercise`: `true`
- `shortOptionExclusions`: `["3x-leveraged-etfs", "earnings-week", "unacceptable-30pct-drawdown-underlyings"]`
- `failClosedLiveGates`: `["jev", "net-drift-gex"]`
- `zeroDteLiveReadinessGates`: `["Z01", "Z02", "Z03", "Z04", "Z05", "Z06", "Z07", "Z08"]`
- `requiresHumanApprovalForLive`: `true`

## Layer 2 Strategy-Family Threshold Matrix

All drawdown thresholds (`maxOosDrawdownMin`, `drawdownP5Min`) and `cvar95MinPctNlv` are **signed non-positive fractions in `[-1, 0]`** (matching `backtest-analytics.ts`). A realized drawdown or CVaR passes when `observed >= threshold` (e.g., `-0.08 >= -0.10` passes; `-0.12 >= -0.10` fails). Positive (`> 0`) or non-finite drawdown inputs throw `RangeError`/`ValueError`.

| Field | `macro-regime` | `trend-following` | `swing-options` | `intraday-momentum` | `daily-0dte-options` | `rare-event-options` |
| --- | --- | --- | --- | --- | --- | --- |
| `researchScope` | `"underlying-signal-only"` | `"underlying-signal-only"` | `"defined-risk-options"` | `"underlying-signal-only"` | `"defined-risk-options"` | `"defined-risk-options"` |
| `sample.minTradesTotal` | `30` | `50` | `60` | `200` | `150` | `20` |
| `sample.minTradesOos` | `10` | `15` | `20` | `60` | `50` | `8` |
| `sample.minBars` | `500` | `500` | `500` (underlying daily history) | `500` | `null` | `null` |
| `sample.minRegimes` | `3` | `3` | `2` | `2` | `2` | `1` |
| `sample.minControlSessions` | `null` | `null` | `null` | `null` | `50` | `100` |
| `sample.lowPowerPilotThreshold` | `null` | `null` | `null` | `null` | `null` | `40` |
| `sample.maxEventsPerYear` | `null` | `null` | `null` | `null` | `null` | `24` |
| `oosAndWalkForward.inSampleFraction` | `0.6` | `0.6` | `0.6` | `0.6` | `0.6` | `0.6` |
| `oosAndWalkForward.forwardFolds` | `3` | `3` | `3` | `3` | `0` | `0` |
| `oosAndWalkForward.minProfitableFolds` | `2` | `2` | `2` | `2` | `0` | `0` |
| `oosAndWalkForward.requireRegimeSplit` | `true` | `true` | `false` | `false` | `true` | `false` |
| `oosAndWalkForward.requireMatchedControl` | `false` | `false` | `false` | `false` | `true` | `true` |
| `metrics.oosSharpeMin` | `null` | `null` | `0.5` | `0.75` | `null` | `null` |
| `metrics.calmarMin` | `0.5` | `0.5` | `null` | `null` | `null` | `null` |
| `metrics.profitFactorMin` | `null` | `1.25` | `null` | `1.2` | `null` | `null` |
| `metrics.requirePositiveExpectancyCi` | `false` | `false` | `false` | `false` | `true` | `true` |
| `metrics.maxOosDrawdownMin` | `-0.20` | `-0.25` | `-0.20` | `-0.15` | `-0.10` | `-0.15` |
| `metrics.maxSingleTradeLossPctNlv` | `0.02` | `0.02` | `0.02` | `0.02` | `0.02` | `0.02` |
| `metrics.cvar95MinPctNlv` | `null` | `null` | `null` | `null` | `-0.02` | `-0.02` |
| `multipleTesting.dsrMode` | `"gate"` | `"gate"` | `"gate"` | `"gate"` | `"diagnostic-when-skewed"` | `"exempt"` |
| `multipleTesting.deflatedSharpeMin` | `0.90` | `0.95` | `0.95` | `0.95` | `0.95` | `null` |
| `multipleTesting.dsrSkewDiagnosticThreshold` | `null` | `null` | `null` | `null` | `-1.5` | `null` |
| `multipleTesting.maxPreRegisteredHypotheses` | `null` | `null` | `null` | `null` | `5` | `3` |
| `multipleTesting.pboMax` | `null` | `0.25` | `null` | `0.20` | `0.25` | `null` |
| `multipleTesting.fdrAlpha` | `0.05` | `0.05` | `0.05` | `0.05` | `null` | `null` |
| `multipleTesting.neighbourShareMin` | `0.75` | `null` | `0.75` | `0.75` | `null` | `null` |
| `bootstrapAndStress.bootstrapMethod` | `"block"` | `"block"` | `"block"` | `"block"` | `"block"` | `"leave-one-out-shock"` |
| `bootstrapAndStress.defaultBlockLength` | `20` | `5` | `5` | `5` | `5` | `1` |
| `bootstrapAndStress.drawdownP5Min` | `-0.20` | `-0.25` | `-0.25` | `-0.20` | `-0.15` | `null` |
| `bootstrapAndStress.probabilityOfProfitMin` | `0.80` | `0.80` | `0.80` | `0.80` | `0.80` | `0.50` |
| `bootstrapAndStress.consecutiveMaxLossShockCount` | `null` | `null` | `null` | `null` | `null` | `2` |
| `costModel.kind` | `"equity-bps"` | `"equity-bps"` | `"option-combo-cents-per-leg"` | `"equity-bps"` | `"option-combo-cents-per-leg"` | `"option-combo-cents-per-leg"` |
| `costModel.passStressMultiple` | `2.0` | `2.0` | `1.5` | `2.0` | `1.5` | `1.5` |
| `costModel.diagnosticStressMultiple` | `null` | `null` | `2.0` | `null` | `2.0` | `2.0` |
| `costModel.requireExitWidening` | `false` | `false` | `false` | `false` | `true` | `true` |
| `costModel.requirePinAudit` | `false` | `false` | `false` | `false` | `true` | `true` |
| `operational.zeroDteReadinessRequired` | `false` | `false` | `false` | `false` | `true` | `true` |
| `operational.preferCashSettledIndex` | `false` | `false` | `false` | `false` | `true` | `true` |

## Exact Mathematical & Runtime Specifications

### 1. Cents/Leg NBBO Combo Spread Stress (`option-combo-stress.ts` & `gate_profiles.py`)

- **Validation (throws `RangeError` in TS / `ValueError` in Python):** reject any non-finite number (`NaN`/`±Infinity`), non-integer or `< 1` `legs`/`contracts`, `multiplier <= 0`, `nbboHalfSpreadCentsPerLeg <= 0` (even at `spreadMultiplier === 0`), `exitWideningCentsPerLeg < 0`, `commissionPerContract < 0`, `exchangeAndOccFeePerContract < 0`, `commissionPerContract + exchangeAndOccFeePerContract <= 0`, `spreadMultiplier < 0`, `roundTripSides` not in `{1, 2}`, `maxRiskDollars <= 0`, or `nlvDollars <= 0`.
- **Formula (`comboSpreadCostDollars`):**
  - At `spreadMultiplier === 0`: `{ spreadDollars: 0, feeDollars: 0, totalCostDollars: 0 }`.
  - At `spreadMultiplier > 0`:
    - `entryHalfDollarsPerLeg = nbboHalfSpreadCentsPerLeg / 100`
    - `exitHalfDollarsPerLeg = roundTripSides === 2 ? (nbboHalfSpreadCentsPerLeg + exitWideningCentsPerLeg) / 100 : 0`
    - `spreadDollars = spreadMultiplier * (entryHalfDollarsPerLeg + exitHalfDollarsPerLeg) * legs * contracts * multiplier`
    - `feeDollars = (commissionPerContract + exchangeAndOccFeePerContract) * legs * contracts * roundTripSides`
    - `totalCostDollars = spreadDollars + feeDollars`
- **Stress evaluation (`evaluateComboSpreadStress`):**
  - Empty `trades` returns fail-closed `{ passed: false, failureReasons: ["empty_trades"], tiers: null, ... }` (never divides by zero).
  - Evaluates four tiers: `0x`, `1x`, `1.5x` (`passStressMultiple`, default `1.5`), and `2x` (`diagnosticStressMultiple`, default `2.0`).
  - Per tier: `netPnl_i = grossPnlDollars_i - totalCostDollars_i`, `meanNetPnlDollars = mean(netPnl)`, `totalNetPnlDollars = sum(netPnl)`, `meanNetRomr = mean(netPnl_i / maxRiskDollars_i)` (arithmetic), `aggregateNetRomr = sum(netPnl_i) / sum(maxRiskDollars_i)` (capital-weighted), `positiveExpectancy = meanNetPnlDollars > 0 && meanNetRomr > 0 && aggregateNetRomr > 0`.
  - `requireExitWidening: true` enforces `roundTripSides === 2 && exitWideningCentsPerLeg > 0` for every trade (else fails with `"exit_widening_required"`).
  - **Layer 1 `<= 2%` NLV check:** resolves `nlv = trade.nlvDollars ?? input.accountNlvDollars`. When `requireNlvCheck` is true (default for option families) and `nlv === undefined`, records Layer 1 violation `"missing_nlv"`. When `nlv` is present, checks BOTH `(maxRiskDollars + entryCostAt1xDollars) / nlv <= 0.02 + 1e-6` and `Math.max(0, -netPnlAt1xDollars) / nlv <= 0.02 + 1e-6`; any violation records `"layer1_max_risk_exceeds_2pct_nlv"` and forces `passed = false`.
  - `1.5x` tier governs `passed`; `2x` tier sets `diagnosticSurvived` and emits non-blocking warning `"diagnostic_2x_spread_stress_negative"` when `passed && !diagnosticSurvived`.

### 2. `cvar95`, Block Bootstrap, and LOO + 2-Shock Stress (`gate-profiles.ts` & `gate_profiles.py`)

- **`cvar95(values)`:** reject non-finite values with `RangeError`/`ValueError`; return `null` on empty array. Sort ascending `s[0] <= ... <= s[n - 1]`; compute `k = Math.max(1, Math.ceil(0.05 * n))`; return arithmetic mean of `s.slice(0, k)`.
- **Deterministic PRNG & Block Bootstrap:**
  - Both TS (`seedFrom` + `createRandom` from `backtest-analytics.ts`) and Python (exact FNV-1a 32-bit + mulberry32 mirror) produce bit-for-bit identical resamples for the same inputs and seed.
  - Circular fixed-length block bootstrap (`blockResample` from `backtest-analytics.ts`) with clamped effective block length: `effectiveBlockLength = Math.max(1, Math.min(blockLength, Math.floor(n / 3)))` so blocks never collapse to zero variance when `blockLength >= n`.
  - Defaults: `resamples = 1000`, two-sided 95% CI `[q(0.025), q(0.975)]` using type-7 linear interpolation (`quantile` in `quant-arrays.ts`). Rejects `blockLength < 1` (or non-integer), `resamples < 1` (or non-integer), or non-finite values; returns `null` when `n < 3`.
  - `blockBootstrapDrawdown`: multiplicative equity starting at `1.0`, `equity = Math.max(0, equity * (1 + r))`, tracking running peak and signed drawdown `equity / peak - 1`, returning `{ effectiveBlockLength, probabilityOfProfit, drawdownP5, finalP5, finalP50, worstDrawdown }`.
- **Leave-one-out + 2-Consecutive-Max-Loss Shock (`rare-event-options`):**
  - Requires `oosReturns.length >= 2`.
  - **LOO:** drop one occurrence of `max(oosReturns)`; require `looMean > 0`.
  - **2-shock:** compute `shockLoss = -profile.metrics.maxSingleTradeLossPctNlv` (`-0.02`), append `k = 2` consecutive losses of `shockLoss` at the end of the realized OOS equity path (multiplicative equity clamped at `>= 0`), compute `shockedCumulativeReturn = finalEquity - 1` and `shockedMaxDrawdown`, and require `shockedCumulativeReturn > 0 && shockedMaxDrawdown >= profile.metrics.maxOosDrawdownMin`.
  - **IID Profit Probability:** computed via `blockBootstrapDrawdown` with `blockLength = 1` and checked against `>= 0.50`.

### 3. `evaluateStrategyFamilyGate` Semantics

- **Fail-closed required metrics:** Any non-null threshold in the active profile (`oosSharpeMin`, `calmarMin`, `profitFactorMin`, `cvar95MinPctNlv`, `pboMax`, `fdrAlpha`, `neighbourShareMin`, `maxPreRegisteredHypotheses`, `minRegimes`, `minControlSessions`, `maxEventsPerYear`, `deflatedSharpeMin` when gating) fails closed (`passed: false`) when its metric input is missing or `null`.
- **`dsrMode`:**
  - `"gate"`: requires `deflatedSharpeProbability >= profile.multipleTesting.deflatedSharpeMin`.
  - `"diagnostic-when-skewed"` (`daily-0dte-options`): diagnostic (non-blocking warning, check marked `diagnostic: true`, `passed: true`) ONLY when `oosReturnSkew !== null && Number.isFinite(oosReturnSkew) && oosReturnSkew < -1.5`. Otherwise (`oosReturnSkew === null` or `>= -1.5`), DSR acts as a hard gate (`>= 0.95`). Regardless of skew, `trialsTotal <= 5`, `pbo !== null && pbo <= 0.25`, `cvar95 >= -0.02`, and `matchedControlAlpha.ciLower > 0` are always hard blocking gates.
  - `"exempt"` (`rare-event-options`): DSR check is always non-blocking (`diagnostic: true`, `passed: true`), while `trialsTotal <= 3`, `eventsPerYear <= 24`, `matchedControlAlpha.ciLower > 0`, `controlSessions >= 100`, `cvar95 >= -0.02`, and LOO + 2-shock stress are hard blocking gates.
- **`pilotStatus` & `status`:**
  - If any blocking check fails -> `researchValidationPassed = false`, `status = "fail"`, `pilotStatus = "standard"`.
  - If all blocking checks pass and `lowPowerPilotThreshold !== null && tradesTotal < lowPowerPilotThreshold` -> `researchValidationPassed = true`, `status = "pilot-only"`, `pilotStatus = "low-power-pilot"`, emits warning `"low_power_pilot"`.
  - Otherwise -> `researchValidationPassed = true`, `status = "pass"`, `pilotStatus = "standard"`.
- **Pin audit & cash-settled preference:** `requirePinAudit: true` fails closed unless `pinRiskAudited === true`. `preferCashSettledIndex: true` emits non-blocking warning `"prefer_cash_settled_index"` when `settlementType === "physical"`.
- **Operational readiness block:** always returns `executionAuthority: "none"`, `requiresOwnerApproval: true`, and `operationalReadiness: { liveDeploymentBlocked: true, paperReady: false, liveAllowed: false, zeroDteReadinessRequired: profile.operational.zeroDteReadinessRequired, missingReadinessGates: profile.operational.zeroDteReadinessRequired ? ["Z01", "Z02", "Z03", "Z04", "Z05", "Z06", "Z07", "Z08"] : [] }`.

### 4. `autopilot-gate.ts` Integration

- Default `evaluateGate` (when `strategyFamily` is omitted) is 100% unchanged (`version: "autopilot-gate-v1"`).
- When `strategyFamily` is provided:
  - Option families (`costModel.kind === "option-combo-cents-per-leg"`) throw `InstantBacktestInputError` explaining that equity `costBps` cannot validate option strategies and callers must use `evaluateStrategyFamilyGate` with cents/leg NBBO combo spread stress.
  - Bar-based families (`macro-regime`, `trend-following`, `intraday-momentum`) keep the 8 `AUTOPILOT_GATE_CHECK_IDS` compatible with `AutopilotGateSchema`, set `strategyFamily` on `GateReport`, apply `profile.sample.minTradesTotal` / `minTradesOos`, `profitableFolds >= profile.oosAndWalkForward.minProfitableFolds`, clamped block-bootstrap Monte Carlo (`{ drawdownP5, finalP5, finalP50, probabilityOfProfit }`, checking `drawdownP5 >= profile.bootstrapAndStress.drawdownP5Min`), `deflatedSharpeMin` (`0.90` for macro, `0.95` for trend/intraday), and for `oosSharpe` check: use `oosSharpeMin` when non-null (`intraday-momentum`), or evaluate `calmarMin` (treating `maxDrawdown === 0 && cagr > 0` as passing) + `profitFactorMin` (treating `grossLoss === 0 && grossProfit > 0` as passing) + `oos.maxDrawdown >= profile.metrics.maxOosDrawdownMin` when `oosSharpeMin === null` (`macro-regime`, `trend-following`).
  - `neighbourCheck(candidateSharpe, neighbours, strategyFamily?)`: when `strategyFamily` has `neighbourShareMin === null` (`trend-following`), marks the neighbour check as diagnostic/not-required (`passed: true`) while still reporting the observed share.

### 5. Python `experiment_gate_criterion_hints(family)`

- Returns `tuple[CriterionHint, ...]` covering all six `PROMOTION_GATES` (`reproducible-backtest`, `out-of-sample`, `walk-forward`, `stress`, `cost-sensitivity`, `forward-paper`).
- Every `operator` is in `{"lt", "lte", "eq", "gte", "gt"}` and every `threshold` is a canonical exact-decimal string with no trailing zeros (matching `AcceptanceCriterion` in `services/research/backtesting/lineage.py`).
- On 0-fold families (`daily-0dte-options`, `rare-event-options`), the `"walk-forward"` gate maps to the matched-control alpha CI lower bound (`metric_id="matched_control_alpha_ci_lower"`, `operator="gt"`, `threshold="0"`).
- Strictly advisory (`advisory=True`): never creates a `GatePolicy` or introduces hidden defaults into `experiment_gates.py`.

## Verification & Acceptance Plan

1. Focused Vitest: `pnpm --filter @darkfactory/api exec vitest run src/option-combo-stress.test.ts src/gate-profiles.test.ts src/autopilot-gate.test.ts`.
2. Python pytest suite: `VERTEX_RESEARCH_PYTHON="$(uv python find 3.12)" bash scripts/ci/research-python.sh` (runs `services/research/tests/test_gate_profiles.py` and checks `ci-suites.txt` completeness).
3. Cross-language parity: `packages/api/src/gate-profiles.test.ts` runs `spawnSync("python3", ["-B", "-I", "<repo>/services/research/strategies/gate_profiles.py", "--dump-json"])` and asserts exact deep equality on Layer 1, all 6 Layer 2 profiles, and golden numeric vectors (`comboSpreadCostDollars`, `evaluateComboSpreadStress`, `cvar95`, `blockBootstrapMeanCi`, `blockBootstrapDrawdown`).
4. Repo gates: `bun run verify:prepush`, `bun run verify:coverage` (100% coverage on all new files and `autopilot-gate.ts`), `bun run test:json-data`, and `node scripts/public-names.ts`.
5. Post-implementation drift report (`docs/vertex-rebuild/designs/vertex-0dte-gate-fitness-upgrades/2026-12-17_DRIFT_REPORT.md`) via fresh-context `egm-drift-report` check, followed by fresh-context full-diff code review at final HEAD before opening/readying PR and merging via `scripts/merge-pr`.
