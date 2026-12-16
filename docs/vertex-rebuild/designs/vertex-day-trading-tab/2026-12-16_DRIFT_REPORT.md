# Drift Report 2026-12-16

Fresh-context EGM drift check (`egm-codebase-details`) comparing
`docs/vertex-rebuild/designs/vertex-day-trading-tab/design.md` against the implemented code on
branch `ws/day-trading-tab`.

## Recorded Divergences and Resolutions

- **Status language compliance (`packages/api/src/contracts/day-trading.ts`, `day-trading-rules.ts`, `apps/web/src/features/day-trading/view-model.ts`):**
  Replaced vague `"unavailable"` / `"Unknown"` / `"—"` strings with definite states (`"offline"`,
  `"not_connected"`, `"Feed offline"`, `"no value"`, `"Unlabelled"`) and renamed
  `summary.unavailablePillars` to `summary.offlinePillars` so both API and Web status-language
  guards pass with zero allowlist entries.
- **UI Lab entry (`apps/web/src/lab/entries/research.tsx`):** Added fictional lab fixture and
  `/day-trading` entry to satisfy `apps/web/src/lab/entries/index.test.ts`, and added
  `prefetch={false}` on portal `<Link>` elements to satisfy `src/portal-link-prefetch.test.ts`.
- **Pillar 2 `ok` condition (`packages/api/src/day-trading-rules.ts`):** `FlowSnapshotSchema`
  guarantees `optionsFlow` is always non-null whenever `symbolSnapshot` is present. Because `gex`
  is read from `symbolSnapshot.gex`, `gex !== null` already implies `optionsFlow !== null`, so the
  rule checks `gex !== null && hedgingOk` without an unreachable dead branch.
- **`StatusBadge` tone (`apps/web/src/features/day-trading/view-model.ts`):** Uses `"destructive"`
  instead of `"danger"` to match `@darkfactory/ui` `statusBadgeVariants`.
- **`PORTAL_ROTATION` visibility (`apps/web/src/lib/navigation.ts`):** Kept module-private (`const
  PORTAL_ROTATION`), matching `PORTAL_STOCK_SCREENS` and satisfying `knip`.
- **Deep links placement (`apps/web/src/components/portal/day-trading/day-trading-workspace.tsx`):**
  `/flow` and `/markets` `<Button asChild>` links sit in `PageHeader` `actions` beside `Refresh`
  so the controls bar stays focused on Symbol and Window selection.
- **Additional `view-model.ts` helpers:** Exported `DAY_TRADING_SYMBOL_LIST`,
  `DAY_TRADING_WINDOW_LIST`, `formatTokenLabel`, `subfeedStatusBadge`, `formatPercent`,
  `formatSignedPercent`, and `formatFreshnessLine` to keep formatting logic out of JSX.
- **Stricter Zod bounds (`packages/api/src/contracts/day-trading.ts`):** Added `.min(1)` on
  non-empty notes/labels, `.nonnegative()` on Breadth-90 counts/volumes, and `.finite()` on numeric
  fields.
- **Exact upstream APIs:** `symbolSnapshot.optionsFlow` (not `.options`) and 2-argument
  `fetchMarketContext(base, { ...options, now: () => now })`.
- **Route loading skeleton (`apps/web/src/app/(portal)/day-trading/loading.tsx`):** Renders 2
  `h-72` cards above the fold while `day-trading-workspace.tsx` renders all 4 `h-72` cards during
  initial client fetch.
- **Round-1 review refinements (`packages/api/src/day-trading-rules.ts`,
  `packages/api/src/server/day-trading.ts`,
  `apps/web/src/components/portal/day-trading/day-trading-pillar-panels.tsx`,
  `apps/web/src/features/day-trading/view-model.ts`):** Derived Pillar 1 `book` directly from
  futures `heatmap.currentDom` so `SPY` IEX book never renders under an `ES L2` badge; anchored
  `SPY` `off_exchange_print` queries to `SPY`'s own `newestDataAt` instead of `ES`'s Globex
  window; classified Pillar 2 as `"partial"` when `symbolSnapshot` is null but `etfZeroDte` or
  `hedgingPressure` succeeded; added explicit `{levels.ticker} session` label in Pillar 3; and
  surfaced `"Refresh failed"` when a manual refresh errors while retaining prior snapshot data.

All contract routes, schemas, error maps, canonical group/symbol pairings, window alignment
(`windowEnd`), server loaders, route registrations, and 100% file coverage match `design.md`.
