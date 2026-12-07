# Goldfish Review Report — `vertex-bookmap-tape-bubbles`

- **Date:** 2026-12-07
- **Review mode:** Consolidated report with all review rubrics (Zoom-Out, Comprehension, Design Critique, Codebase Details, Implementation Readiness) — standing owner policy (2026-11-15 / 2026-11-18).
- **Reviewers:** Two fresh-context Goldfish subagents (`goldfish-design-critic`, `goldfish-impl-readiness`) with zero conversation/card history, reading only the design artifacts and repository source files.
- **Resolution mode:** Auto-accept all `PROPOSE FIX` findings — standing owner policy (2026-11-13).

## Resolution Summary

| Outcome | Count | IDs |
| --- | --- | --- |
| **PROPOSE FIX (Auto-accepted & applied)** | **20** | `F1`–`F11`, `R1`–`R9` (note `F1`/`R3`, `F3`/`R4`, `F7`/`R7`, `F8`/`R6`, `F10`/`R9` overlap across independent rubrics and are all resolved cleanly) |
| **CONTEST** | **0** | — |
| **DECLINE** | **0** | — |
| **ESCALATE** | **0** | — |

## Findings & Applied Resolutions

### Design Critique, Zoom-Out & Comprehension (`goldfish-design-critic`)

| ID | Severity | Rubric | Summary | Applied resolution |
| --- | --- | --- | --- | --- |
| **F1** | HIGH | Design Critique | Rolling deploy before migration `0112` would crash unguarded `prune()` and `readTapeSecondBubbles()` with Postgres `42P01`. | Narrowly guard SQLSTATE `42P01` (`undefined_table`) in `readTapeSecondBubbles` (returns `[]` → honest `large_trades` fallback) and around `flow_tape_second_bubbles` delete in `prune()` (returns `[]`). Documented in `design.md` §3.1, §6.1, §9. |
| **F2** | HIGH | Design Critique | Colorblind resting-depth ramp collided with cyan/orange bubbles & BBO steps; BBO step lines lost contrast over Tier 4/5 walls; light-mode Tier 5 `--vx-viz-gold` is olive-brown instead of `--vx-viz-gold-accent`. | Switched all Tier 5 fills to `--vx-viz-gold-accent`; changed Colorblind resting-depth ramp to `--vx-viz-muted` → `--vx-viz-violet` → `--vx-viz-purple` → `--vx-viz-magenta` → `--vx-viz-gold-accent`; added `var(--vx-viz-canvas)` casing underlay (`strokeWidth={3.2}`, `strokeOpacity={0.72}`) beneath BBO step polylines. |
| **F3** | HIGH | Design Critique | `persistent-liquidity-view-model.ts` `PERSISTENCE_TIER_STOPS` and `heatmapLayer()` were not synced with palette, heatmap toggle, or L2/bubble disclosure in `persistenceRuleLine`. | Added optional `palette: HeatmapPalette = "bookmap"` to `heatmapLayer(...)`, dynamically mapped persistent legend stops to active palette, specified `showHeatmap` hides cells in both views while preserving controls, and added L2/bubble disclosure to `persistenceRuleLine`. |
| **F4** | HIGH | Design Critique | Unclipped SVG bubbles (`r <= 18px`) could bleed over axes/DOM bars; dense 600-bubble windows could saturate into opaque blobs. | Added plot-area `<clipPath>` around heatmap/step/bubble layers; tightened relative radius (`1.8 + sqrt(ratio) * 5.2`, clamped `[2.0, 12]` Standard / `[2.0, 16]` Large, ref floor ≥ 4); lowered fill opacity to `0.34` when `bubbles.length > 200` (`0.44` otherwise). |
| **F5** | MEDIUM | Zoom-Out | Partial-window rollout of `flow_tape_second_bubbles` could hide earlier `flow_large_trades` without disclosing partial coverage. | Kept single unit type per `bubbleSource` for truthful relative sizing and disclosed partial tape-bubble coverage (earliest bubble minute vs window start) in the status line when `tape_seconds` only covers part of the recorded snapshot span. |
| **F6** | MEDIUM | Design Critique | Left-edge bucket timestamp (`axisStartSec + bucket * step`) lagged BBO steps and misaligned column inspection. | Set bucket bubble timestamp `t` to volume-weighted mean second clamped inside `[bucketStart, bucketEnd - 1]`; matched column bubble inspection by overlap with `[colStart, colEnd)`. |
| **F7** | MEDIUM | Design Critique | `countTapeSecondBubbles` needed `Number.isFinite(trade.t)`, trimmed contract names, zero-sum rounding guard, and 1D array CHECK. | Required `Number.isInteger(trade.t)` / `Number.isFinite`, `input.contract.trim().slice(0, 20) \|\| input.symbol`, `vwapPrices[s] = 0` whenever rounded `buy + sell + unknown === 0`, and `coalesce(array_ndims(...), 0) = 1` on all 5 arrays. |
| **F8** | MEDIUM | Comprehension | `<Table>` already had `overflow-x-auto` / `overflow-auto`; 375 px clipping was caused by missing `min-w-0` on grid children. | Updated §2.2 & §7.4 to add `min-w-0` to table grid wrappers under `grid gap-4 lg:grid-cols-2`. |
| **F9** | MEDIUM | Design Critique | `aria-valuetext` and `heatmapAriaLabel` lacked bubble summary/source; select labels and `midSegments`/`midDots` removal from SVG were unspecified. | Specified updating `aria-valuetext` & `heatmapAriaLabel`, explicit `<label htmlFor={useId()}>` + `h-11` (`FLOW_SELECT_CLASS`), `min-h-11 min-w-11` on toggle button, and removing white `midSegments`/`midDots` from `<HeatmapSvg>` while retaining mid in `InspectionStrip` and `LiquidityHeatmapPlot`. |
| **F10** | MEDIUM | Zoom-Out / Comprehension | Premature "Verified" claim in `data-flow.svg`; blend-weight mismatch (`0.6/0.4` vs `0.65/0.35`); `flow_minutes` symbols list included `IWM`/`NVDA`; minor SVG label mismatches. | Updated `data-flow.svg` to `"Target: 1440px & 375px dark + light"`, unified blend weights to `0.65 / 0.35`, fixed `flow_minutes` symbols to `SPY, ES, QQQ, NQ`, aligned `before-after-mock.svg` labels and standardized `"Unknown / balanced"`. |
| **F11** | LOW | Zoom-Out | Additive required fields under `flow-liquidity-heatmap.v1`. | Verified `flow.liquidityHeatmap` has only monorepo web + regenerated `openapi.json` consumers; documented explicitly in §5 and listed all fixture updates in §8. |

### Codebase Details & Implementation Readiness (`goldfish-impl-readiness`)

| ID | Severity | Summary | Applied resolution |
| --- | --- | --- | --- |
| **R1** | HIGH | Missing `meta/0112_snapshot.json` (`migration-journal.test.ts`) and `flow_tape_second_bubbles: "symbol,minute"` in `tests/integration/database/database.test.ts` (`VERTEX_PRIMARY_KEYS`). | Added `pnpm db:generate` snapshot commitment in §3 and `database.test.ts` + `migration-journal.test.ts` in §8. |
| **R2** | HIGH | Omitted 4 TypeScript wiring sites (`flow-collect.ts` `pruneIfDue`, `tape-and-book.ts` `Pick`, `packages/db/src/server/index.ts` type export, `flow-liquidity-heatmap.ts` `Pick` + local `floorMinuteDate`). | Listed all 4 wiring sites explicitly in §3.1 and §6.1. |
| **R3** | HIGH | `pruneIfDue` / `prune` unguarded before migration `0112`. | Resolved together with F1 via narrow SQLSTATE `42P01` guard. |
| **R4** | HIGH | `persistent-liquidity-view-model.ts` palette & `heatmapLayer` compatibility. | Resolved together with F3; added `persistent-liquidity-view-model.test.ts` to §8. |
| **R5** | HIGH | 8 existing tests/fixtures requiring updates were omitted from §8. | Listed all 8 files (`flow.test.ts` in api & db, `flow-collect.test.ts`, `flow-liquidity-heatmap.test.ts`, `lab/fixtures/flow.ts`, `liquidity-heatmap-view-model.test.ts`, `flow-liquidity-heatmap-panel.test.tsx`, `persistent-liquidity-view-model.test.ts`) in §8. |
| **R6** | MEDIUM | CSS Grid `min-w-0` diagnosis on 375 px tables. | Resolved together with F8. |
| **R7** | MEDIUM | `coalesce(array_ndims(...), 0) = 1` before `array_position`. | Resolved together with F7 in §3.1. |
| **R8** | MEDIUM | `covered` tuple-array type (`read.covered`), reuse of `tapeFailureNote`, and `catchUpTape` coverage via `storeTapeRange`. | Specified explicitly in §4. |
| **R9** | LOW | `FLOW_SELECT_CLASS` uses `h-11`, blend weights alignment, contract type exports, `bun run openapi:generate`. | Applied across §5, §7.2, §7.4, and `concepts_brief.md`. |
