# Consolidated EGM Goldfish Review Report — `horizon-driver-alignment`

- **Review Mode**: Consolidated report with all review rubrics (standing owner rule)
- **Reviewed Document**: `docs/vertex-rebuild/designs/horizon-driver-alignment/design.md`
- **Reviewer**: Fresh-context Goldfish subagent (`egm-goldfish-consolidated-review`)
- **Date**: 2026-12-05

## Resolution Summary (`egm-resolve`)

- **PROPOSE FIX**: 7 findings (`F1`, `F2`, `F4`, `F5`, `F6`, `F7`, `F8`) — **7/7 auto-accepted and applied to `design.md` and infographics**.
- **ESCALATE**: 1 finding (`F3`) — **resolved without altering any owner rule** by removing the unapproved `<= 3 DTE` carve-out completely, preserving the owner's `-3 trading days` loser exit rule verbatim, and setting `1d`'s aligned defined-risk DTE window to `7–14 DTE` (`targetDte: 7`, with `1–6 DTE` flagged `borderline` due to proximity to `-3 trading days`).
- **CONTEST**: 1 finding (`F9`) — **recorded & upheld** (`StrategyOptionsSchema` is not widened).
- **DECLINE**: 1 finding (`F10`) — **recorded & upheld** (no Postgres migration for computed `horizonAlignment`).

## Findings & Dispositions

| ID | Disposition | Severity | Summary | Resolution Applied |
| --- | --- | --- | --- | --- |
| F1 | `PROPOSE FIX` | Critical | `scripts/research-lenses/*` runs from `git archive` with no `node_modules` or workspace packages; cannot import `@darkfactory/shared/horizon-drivers`. | Keep `scripts/research-lenses/*` zero-workspace-import; attach `horizonAlignment` in `packages/api/src/deep-value-score.ts` and `packages/api/src/server/research-lenses.ts`. |
| F2 | `PROPOSE FIX` | Critical | `StrategyDefinitionSchema` forbids `intraday` + `options` together, caps `options.dte` at `[1..400]` (`target: [7..400]`), and only allows 4 verticals. | Replaced invalid examples with valid daily-bar DSL mismatches (`rvol`/`rsi(2)` + `365 DTE`, `sma(200)`/macro + `7 DTE`); separated advisory `HorizonOptionForm` labels from executable `STRATEGY_OPTION_STRUCTURES`. |
| F3 | `ESCALATE` | High | `1d` (`1–7 DTE`, target `3`) introduced an unapproved `<= 3 DTE` carve-out to the owner's `-3 trading days` loser exit rule. | Removed carve-out completely; preserved owner rule verbatim; set `1d` aligned DTE window to `7–14 DTE` (`targetDte: 7`) with `1–6 DTE` classified `borderline`. |
| F4 | `PROPOSE FIX` | High | Overlapping `30 DTE`, uncovered DTE gaps, invalid-DTE contract, `< 0.10` warning conflict with `0.05` matrix weights, and omitted `scoreHorizonSignals` formula. | Defined disjoint DTE intervals (`null` for `<= 0`/non-finite), explicit `aligned`/`borderline`/`mismatched` rules, `weight === 0` mismatch rule (no false warnings on positive `0.05` weights), bucket-index map `[0,1,2,3,4,4,4,4]`, and exact renormalization formula. |
| F5 | `PROPOSE FIX` | High | TRUE SLAP per-row weighted scoring not wired in §3.2; proxy copy overstated ROIC/insider ownership and `substance` mapping. | Wired `evaluateDeepValueHorizonAlignment` into `scoreDeepValueTicker` with optional per-row `horizonAlignment` on `DeepValueRowSchema`; corrected proxy descriptions (`substance` -> `growth_valuation`, no ROIC claim). |
| F6 | `PROPOSE FIX` | Medium | Missing `packages/shared/package.json` and `packages/api/src/contracts/research-screen.ts`; strict `.toEqual`/`.toStrictEqual` tests in `strategy-definitions.test.ts` and `research-screen-server.test.ts`; 100% coverage on non-baseline files. | Added both files to §3, documented updating the two strict assertions alongside backwards-compatibility parse tests, and noted 100% coverage on all non-baseline touched files. |
| F7 | `PROPOSE FIX` | Medium | Classifier precedence/fallback unspecified; `ResearchScreen` (`1m`) is technical/sentiment not macro; knip unused-export discipline. | Defined deterministic precedence + fallback in `classifyStrategyHorizon`; documented `RESEARCH_SCREEN_HORIZON_ALIGNMENT` signal composition explicitly; required production callers for every runtime export. |
| F8 | `PROPOSE FIX` | Low | Tag count is 137 (not 134); unreferenced `horizon-matrix.png`; two overstated phrases in `before-after.svg`. | Updated tag count to 137, removed unreferenced `horizon-matrix.png`, and tightened SVG copy in `before-after.svg` and `horizon-matrix.svg`. |
| F9 | `CONTEST` | Guard | Do not widen `StrategyOptionsSchema` DTE bounds or structures in this card. | Upheld: kept `StrategyOptionsSchema` unchanged. |
| F10 | `DECLINE` | Guard | Do not add a Postgres migration for computed `horizonAlignment`. | Upheld: computed deterministically on read. |
