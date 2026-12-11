# Drift Report: Iceberg Detection (`vertex-iceberg-detection`)

- **Date:** 2026-12-10
- **Card:** `vertex-iceberg-detection`
- **Design spec:** [design.md](design.md)
- **Review record:** [goldfish_review_report.md](goldfish_review_report.md)
- **Requirement class:** Vertex product capability (research visualization and flow event instrumentation only; no order, arming, share, risk, or QuantVPS deploy changes).

## Summary

Implementation matches the resolved `design.md` contract, mathematical formulation, collector boundaries, UI accessibility rules, and 100% test coverage gate with zero unapproved scope creep and four small, intentional refinements recorded below.

## Spec-to-Code Comparison

| Spec Area (`design.md`) | Implementation | Drift Status | Notes |
| --- | --- | --- | --- |
| §1/§3 Honest L2+tape disclosure (`l2_tape_inferred`, `lognormal_prior`, no speculative MBO) | `packages/api/src/contracts/flow.ts`, `packages/api/src/flow/flow-iceberg-rules.ts` | Aligned | Only `"l2_tape_inferred"` and `"lognormal_prior"` emitted; no speculative MBO detector or `mbo` enum value. |
| §4.1–4.3 Log-Normal conditional survival, Mill's ratio tail ($z > 6$), Wichura AS241 $\Phi^{-1}$, queue-conservation replenishment, spoof pull guard, 6-branch CKS OFI, composite exhaustion probability & `<25%` / `25–50%` / `>50%` / `exhausted` zones | `packages/api/src/flow/flow-iceberg-rules.ts` (reuses `erfc` from `options-engine/libm.ts` and `normalInvCdf` from `options-engine/metrics.ts`) | Aligned | Exact math and monotonicity verified with unit/property tests and 4/4 killed mutants. |
| §4.4 Live DOM client tracker (no `FlowLiveDomSchema` SSE bloat) | `updateLiveDomIcebergTracker` in `flow-iceberg-rules.ts`, wired via `icebergTrackerRef` in `apps/web/src/components/portal/flow/flow-live-dom-panel.tsx` and `live-dom-view-model.ts` | Aligned (minor refinement) | Refined `compareSameStatusRowBadge` after 100% branch coverage proved `capped` is already sorted active-first, removing a dead branch. Initialized React `icebergSnapshot` to a non-null empty snapshot to remove a dead nullish branch. |
| §4.4 Historical Bookmap detector & additive `FlowLiquidityHeatmapSchema` | `detectHeatmapIcebergs` in `flow-iceberg-rules.ts`, wired into `packages/api/src/flow/flow-liquidity-heatmap-rules.ts`, `packages/api/openapi.json` regenerated | Aligned (minor refinement) | Exhausted table row copy simplified from `"RAN OUT (Ran out)"` to `"RAN OUT"` to avoid repetition. |
| §5.2 Live collector `flow_events` (`iceberg_detected`, `iceberg_exhausted`) | `packages/db/src/schema/flow.ts`, `packages/api/src/server/flow-collect/{shared,depth,tape}.ts`, `packages/api/src/server/flow/flow-collect.ts` | Aligned | Uses `storeEvents` (`repository.insertEvents`), runs strictly in `storeLiveTape` (never `catchUpTape`), isolates write errors into `; iceberg events not stored (<cause>)`, deterministic `key` includes contract, side, tick, and 5-minute bucket. |
| §5.3 `/flow` Live DOM & Bookmap UI + `/lab/flow` fixture | `flow-live-dom-panel.tsx`, `flow-liquidity-heatmap-panel.tsx`, `view-model.ts`, `live-dom-view-model.ts`, `liquidity-heatmap-view-model.ts`, `apps/web/src/lab/fixtures/flow.ts` | Aligned | 44×44 px `Icebergs: On/Off` toggle, clamped SVG bands & `RAN OUT` markers, 5-column `Detected icebergs` table, reserved `IcebergStrip`, row `ICE` pills, verified in dark mode at 1440×900 and 375×812 with `overflowX: 0`. |

## Verification Summary (Pre-Review)

- **Coverage:** 100% Statements, Branches, Functions, and Lines across all 9 touched `packages/api` files (1583/1583 stmts, 1040/1040 branches) and all 5 touched `apps/web` files (1066/1066 stmts, 824/824 branches).
- **Mutation Testing (`flow-iceberg-rules.ts`):** 4/4 deliberate mutants killed (zone cutoff boundary, exhaustion refill sign, CKS OFI sign, multi-reload queue conservation); reverted byte-identical (`3d2d9936fb65`).
- **Headless Dark-Mode Browser Verification (`/lab/flow`, MOCK fixture):** Verified in Chromium at `1440×900` and `375×812` (`isDark: true`, `overflowX: 0`, Live DOM iceberg strip + 1 row badge, Bookmap 12 bands + 12 table rows, toggle Off->0 / On->12, zero `pageerror`).
