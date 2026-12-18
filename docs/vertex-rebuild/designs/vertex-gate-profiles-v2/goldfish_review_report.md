# Goldfish Review Report: vertex-gate-profiles-v2

- Date: 2026-12-18
- Review mode: Consolidated report (standing rule 2026-11-18)
- Reviewers: `egm-design` (`EgmDesignV2`), `egm-implementation-readiness` (`EgmImplReadinessV2`)
- Resolution mode: Auto-accept all PROPOSE FIX findings (standing rule 2026-11-13)
- Counts: 12 findings reviewed (5 CRITICAL, 4 HIGH, 2 MEDIUM, 1 LOW); 12 PROPOSE FIX accepted, 0 CONTEST, 0 DECLINE, 0 ESCALATE.

## Resolved Findings Summary

1. **[CRITICAL] Stage-2 Option-Twin fail-closed enforcement:** `evaluateStrategyFamilyGate` fails closed when `stage2OptionTwinRequired: true` and `optionTwin` is omitted. `evaluateGate` (Autopilot Stage-1 bar screening) records `stage2OptionTwinStatus: "not-evaluated"` when omitted, and `server/autopilot.ts` `sendToPaper` refuses candidates whose `stage2OptionTwinStatus` is `"not-evaluated"` or `"failed"`.
2. **[CRITICAL] Layer 1 2% max-loss vs LEAPS 6% premium separation:** `maxLossPctNlv = 0.02` stays immutable across all 10 profiles; `leaps-options` enforces `leapsPremiumCapPctNlv = 0.06` only as a separate premium-outlay cap (`leapsPremiumPctNlv <= 0.06`).
3. **[CRITICAL] Option-family Autopilot breeding guard:** `server/autopilot.ts` `create` rejects non-`underlying-signal-only` families (`VALIDATION_ERROR`); `autopilot-gate.ts` `evaluateGate` dispatches option families to `evaluateStrategyFamilyGate` (fail-closed when `comboStress` or `layer1Audit` is missing) instead of throwing.
4. **[CRITICAL] Renamed v1 family IDs backward compatibility:** `StrategyFamilyInputSchema` accepts canonical v2 IDs and `LEGACY_STRATEGY_FAMILY_ALIASES` (`intraday-momentum`, `swing-options`, `rare-event-options`) and transforms them to canonical v2 IDs; used on `AutopilotGateSchema`, `AutopilotCampaignConfigSchema`, `AutopilotCampaignCreateInputSchema`, and `getGateProfile`.
5. **[CRITICAL] Autopilot DB ledger scoping:** DB schema/migrations stay untouched; per-family scoping is handled cleanly in `quant-multiple-testing.ts` on `TrialLedger` and `perFamilyEffectiveTrials`, while `autopilot-runner.ts` forwards `config.strategyFamily` to `evaluateGate` and `neighbourCheck`.
6. **[HIGH] Per-family DSR `total`/unseen math & fail-closed untagged trials:** `multipleTesting` keeps untagged legacy trials fail-closed, excludes explicitly different-family trials, adjusts `scopedTotal = Math.max(matched + 1, total - excluded)`, discards unscoped `effectiveTrials` when `excluded > 0`, and emits `strategyFamily`/`excludedOtherFamilyTrials` only when scoped.
7. **[HIGH] `autopilot-gate.ts` null/exemption bugs:** Explicit branching on `profile === null` vs `profile.multipleTesting.dsrMode === "exempt-low-frequency"` (fail-closed `ledger.total <= maxPreRegisteredHypotheses`) and null-guarded `profitFactorMin` / `fdrAlpha`.
8. **[HIGH] Stage-2 spread-share formula locked:** `spreadDragShare = base1x.totalCostDollars / grossEdgeDollars <= maxOptionSpreadShareOfGrossEdge`, failing closed (`non_positive_gross_edge`) when `grossEdgeDollars <= 0`.
9. **[HIGH] Date-clustering & bearish hedge exact math:** `clusterEventReturnsByDate` aggregates equal-weight mean per unique sorted ISO `eventDate`, pairs controls per date before bootstrap (`blockLength = 1`), and drives `N_events` for `minTrades` / `lowPowerPilotThreshold`; `bearish-hedge-sleeve` measures Sharpe delta >= +0.25 vs always-on put baseline and active/bear-regime `+EV CI`.
10. **[MEDIUM] Backward compatibility of `config.strategyFamily === undefined`:** `autopilot-runner.ts` passes `config.strategyFamily` when declared; omitted campaigns keep legacy `autopilot-gate-v1` untouched so existing `autopilot.test.ts` suites remain green.
11. **[MEDIUM] Python runner family mapping & legacy constants:** `qc_ports/allocation.py` maps per-sleeve families (`SLEEVE_STRATEGY_FAMILIES`); `flow_control/study.py` maps to `intraday-non-0dte` with `cluster_event_returns_by_date` support; legacy `GATE`/`MIN_TRADES`/`verdict*` exports stay backward-compatible.
12. **[LOW] CI merge-conditions & parity tests:** No new filenames contain `risk`/`cap`/`sizing`; `--dump-json` parity tests assert all 10 profiles, 3 legacy aliases, Stage-2 option-twin, and date-clustering outputs.
