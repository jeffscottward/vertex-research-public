# Drift Report: vertex-gate-profiles-v2

- Date: 2026-12-18
- Plan: `docs/vertex-rebuild/designs/vertex-gate-profiles-v2/plan.md`
- Reviewer: `DiffAndDriftReviewV2` (fresh-context `reviewer`)
- Initial Verdict: MINOR DRIFT (6 findings: 0 CRITICAL, 2 HIGH, 3 MEDIUM, 1 LOW)
- Final Verdict after fixes: **PASS (0 open findings)**

## Resolutions Applied

1. **[HIGH] `quant-multiple-testing.ts` (`scopeTrialsToFamily` / `perFamilyEffectiveTrials`):** Normalized both target and trial `strategyFamily` tags through `LEGACY_STRATEGY_FAMILY_ALIASES` so historical v1-aliased trials stay included in their family's DSR pool (matching Python `qc_ports/allocation.py`).
2. **[HIGH] `autopilot-gate.ts` option-family dispatch:** Included `"neighbours"` in the multiple-testing `pickFamilyCheck` bucket so `swing-options-short-medium` neighbour failures surface accurately on `GateReport.checks`.
3. **[MEDIUM] `flow_control/study.py` (`evaluate_family_gate`):** Overwrote `oos_returns` and `trades_total` with date-clustered `N_events` when `event_observations` is supplied (forwarding `seed` and `bootstrap_resamples`) instead of `setdefault`.
4. **[MEDIUM] `server/autopilot.ts` (`sendToPaper`):** Fail-closed rejected invalid `row.gate` records and any verified candidate whose resolved `strategyFamily` requires Stage-2 Option-Twin (`stage2OptionTwinRequired: true`) without `stage2OptionTwinStatus === "passed"`.
5. **[MEDIUM] `qc_ports/allocation.py` (`per_family_dsr`):** Validated that `entries[target_key]` belongs to `canonical_family` (or is untagged), raising `ValueError` on mismatch.
6. **[LOW] `autopilot-gate.ts` (`dsrCheckDetail`):** Passed family-scoped `testing.ledger.trials` instead of unscoped `ledger.total`.
