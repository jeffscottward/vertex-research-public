# EGM Implementation Drift Report — `horizon-driver-alignment`

- **Date**: 2026-12-05
- **Design Doc**: [design.md](design.md)
- **Goldfish Review**: [goldfish_review_report.md](goldfish_review_report.md)
- **Card**: `vertex-horizon-driver-alignment`
- **Overall Drift Verdict**: **ZERO UNDOCUMENTED DRIFT** — implementation matches `design.md` and all 10 Goldfish review resolutions (`F1`–`F10`).

## Component-by-Component Verification

| Design Requirement | Implemented Artifact | Drift Status | Evidence |
| --- | --- | --- | --- |
| §3.1 Zero-import canonical primitives & weight matrix | `packages/shared/src/horizon-drivers/index.ts`, `packages/shared/package.json` | Aligned | 100% Stmts/Branches/Funcs/Lines (13 unit tests); zero-import leaf test passes. |
| §3.1 Disjoint DTE intervals + owner exit rule verbatim | `horizonBucketForDte`, `evaluateOptionDteAlignment`, `OWNER_EXIT_RULE_SUMMARY` | Aligned | Disjoint bands `(0,14]`, `(14,30]`, `(30,89]`, `(89,364]`, `[365,inf)`; `1–6 DTE` marked `borderline` (`dte-near-loser-cut`); zero carve-outs to `-3` trading days rule. |
| §3.2.1 Zod contract schemas (readonly arrays, knip clean) | `packages/api/src/contracts/horizon-drivers.ts` | Aligned | `HorizonAlignmentSummarySchema` exported; sub-schemas module-private (knip passes). |
| §3.2.2 Strategy Library integration | `packages/api/src/contracts/strategy-library.ts`, `strategy-library.ts`, `server/strategy-library.ts` | Aligned | Optional `horizonAlignment` on `StrategySummarySchema`, populated on read (`list`/`get`); no DB migration (`F10`). |
| §3.2.3 Strategy DSL validation integration | `packages/api/src/strategy-horizon-alignment.ts`, `contracts/strategy-definitions.ts`, `server/strategy-definitions.ts` | Aligned | 100% coverage on `strategy-horizon-alignment.ts`; `StrategyOptionsSchema` unchanged (`F9`); valid daily-bar mismatches covered (`F2`). |
| §3.2.4 Research Lenses integration | `packages/api/src/contracts/research-lenses.ts`, `deep-value-score.ts`, `server/research-lenses.ts` | Aligned | Per-row + doc `1y+` LEAPS alignment on TRUE SLAP; period alignment on Rotation Matrix; `scripts/research-lenses/*` untouched for `git archive` safety (`F1`). |
| §3.2.5 Pick-List Proposals & Research Screen | `packages/api/src/contracts/pick-lists.ts`, `pick-list-proposal.ts`, `contracts/research-screen.ts`, `research-screen.ts`, `server/research-screen.ts` | Aligned | `PROPOSAL_RULES` derived from `OPTION_HORIZON_PROFILES["1q"]`; `RESEARCH_SCREEN_HORIZON_ALIGNMENT` (`1m`, technical/sentiment note); strict tests updated (`F6`). |
| OpenAPI & Gates | `packages/api/openapi.json` | Aligned | `openapi:check`, `format:check`, `lint`, `lint:markdown`, `lint:knip`, `boundaries:check`, `typecheck`, `docs:check`, `public-names`, `test:json-data` all green. |

## Minor Deliberate Adjustments During Implementation

- Kept intermediate Zod sub-schemas (`PriceDriverIdSchema`, `OptionHorizonBucketSchema`, etc.) module-private inside `packages/api/src/contracts/horizon-drivers.ts` and skipped re-exporting them from `packages/api/src/index.ts` so `bun run lint:knip` reports zero unused exports (`F7`).
- Added `<title>` elements to `before-after.svg` and `horizon-matrix.svg` to satisfy Biome `lint/a11y/noSvgWithoutTitle`.
- Added `seasonal` expression handling in `packages/api/src/strategy-horizon-alignment.ts` (`StrategyExpr` discriminated union completeness caught by strict `tsc`).
