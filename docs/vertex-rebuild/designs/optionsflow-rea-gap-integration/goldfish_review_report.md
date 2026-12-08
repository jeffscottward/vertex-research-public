# EGM Goldfish Review Report — OptionsFlow REA Gap Integration

- **Target:** `docs/vertex-rebuild/designs/optionsflow-rea-gap-integration/design.md`
- **Review mode:** Consolidated report across 4 fresh-context Claude Opus 5.5 Goldfish personas (`egm-codebase-details`, `egm-design`, `egm-zoom-out`, `egm-implementation-readiness`), selected automatically per standing owner policy.
- **Resolution mode:** Auto-accept (`PROPOSE FIX` findings applied directly to `design.md`).

## Consolidated Counts

| Resolution Tag | Unique Findings | Status |
| --- | --- | --- |
| `PROPOSE FIX` | 15 (4 Blockers, 6 Majors, 5 Nits) | All 15 applied to `design.md` |
| `CONTEST` | 2 (`expectedMoveHigh/Low` and `distanceFromSpotPct` wire duplication) | Accepted: moved to client view model instead of duplicating on wire |
| `ESCALATE` | 2 (Regime wording policy; ToS provenance) | Resolved without owner ask: regime wording aligned verbatim with existing `gex-context.ts` caveat policy; owner explicitly authorized authenticated passive REA inspection for clean-room Vertex features (zero copied code/assets) |
| `DECLINE` | 0 | — |

## Key Blockers Resolved

1. **Option Tape 50-print slice vs window summary:** Raised panel limit to `200` (`FLOW_OPTION_PRINTS_MAX_LIMIT`), separated Full Window Totals (`data.summary`) from Loaded Tape Slice metrics (`newest N prints`), and defined `Matched` as `filtered / prints.length`.
2. **Heatmap expiry scope leaking all-expiry flip:** Changed signature to `filterGreekHeatmapByScope(data: GreekHeatmapOutput, scope): GreekHeatmapOutput`, applied once before both single-metric and `Compare all` views, and nulled `marks.flip` on all 5 metrics on narrowed scopes so `buildHeatmapGridView`'s reference-flip fallback never fires.
3. **Heatmap narrowed-scope marks from 25-strike subset:** Kept `all` as an exact identity pass-through, reused `betterTie` tie-breaking on narrowed scopes, and added an explicit UI scope note stating that narrowed totals/marks cover the displayed strikes only.
4. **Call/Put GEX nullity & `-0` normalization:** Defined all-or-nothing nullity (`callGex`, `putGex`, `gex`, `shareOfGrossGammaPct` all null when either IV or spot is missing), normalized `-0` to `0`, switched gamma concentration denominator to gross gamma `|callGex| + |putGex|` over all in-range strikes (`shareOfGrossGammaPct`), made new contract fields required `.nullable()` (not `.optional()`), and pinned Call Wall, Put Wall, and King Node strikes into `displayStrikes`.
5. **Accessibility, naming & feature placement:** Renamed cumulative scopes to `0DTE`, `≤7D`, `≤35D`; defined exact tape filter predicates including `split`, `other`, `not_classified`, and `leaps (>= 365d)`; used `role="group"` + `aria-pressed` instead of nested `tablist`; moved `gex-strike-profile-model.ts` to `apps/web/src/features/options-analytics/`.
