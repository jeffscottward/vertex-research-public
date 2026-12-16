# Vertex UI Wave 1 (P0 Core & Media) Implementation Plan

Card: `vertex-ui-wave1-p0-core`
Owner approval: Approved all 4 audit waves from the 2026-12-16 61-page Vertex UI audit report (owner Discord message, private, 2026-12-16).
Goldfish review resolutions: All `PlanReadinessAudit` PROPOSE FIX items auto-accepted and folded in below (per owner rule 2026-11-13).

## Goal

Upgrade the five Wave 1 P0 portal surfaces (`/charts`, `/stock/[symbol]`, `/flow`, `/plays`, and `/academy`) to match the approved terminal prototypes and `design-system/darkfactory/MASTER.md`:

- Zero raw native `<select>` elements and zero visible native bright-blue browser checkboxes across the five Wave 1 routes and their mounted sub-panels.
- Chart-first, full-width split-pane layouts with 1 px hairline dividers and docked inspectors/tabs so desktop heights drop sharply and candlestick/flow visuals sit above the fold at 1440x900.
- Fix all five HTTP 404 lesson thumbnails on `/academy` (and avoid 404 poster requests on `/academy/[slug]`) using crisp theme-aware inline SVG payoff/concept previews; remove the rogue Light mode toggle (`AcademyThemeToggle`) so Academy follows portal Appearance across all 12 themes (`light`, `dark`, `system`); unify `/academy` courses under a course switcher + pill bar.
- Convert `/plays` from 500 px prose-stuffed rows into a scannable Master-Detail Playbook Terminal with a docked Play Dossier and truthful defined-risk `<= 2% NLV` gate bar (strictly read-only; no order/approve controls).
- Preserve light, dark, and system modes, 100% test coverage ratchet (and `charts-workspace.tsx` baseline floor), and all existing accessibility and options-only defined-risk invariants.

## Non-Goals

- No backend oRPC contract, database schema, or execution/risk/arming logic changes.
- No Wave 2, 3, or 4 pages (`/instant-backtest`, `/markets`, `/portfolio`, `/settings`, etc.).
- No changes to `packages/ui` public package contract exports; shared Wave 1 terminal controls live in `apps/web/src/components/portal/terminal-controls.tsx`.
- Out-of-scope secondary routes/drawers not mounted on initial Wave 1 page load (`chart-workstation.tsx`, `script-panel.tsx`, `paper-orders.tsx`, `lesson-{backtest,deploy,interactive}.tsx`) remain untouched unless directly mounted on Wave 1 routes.

## Architecture & Shared Primitives

### 1. `apps/web/src/components/portal/terminal-controls.tsx` (+ branch-complete unit tests, 100% coverage)

- `TerminalSelect`: Accessible custom combobox (`role="combobox"`, `aria-expanded`, `aria-controls`, `aria-haspopup="listbox"`, `aria-activedescendant`, `aria-label`/`aria-labelledby`, `id`, `disabled`, `data-*` passthrough). Keyboard support: `ArrowDown`, `ArrowUp`, `Home`, `End`, `Enter`, `Space`, `Escape` (restores focus to trigger), click-outside close. `size="default"` (`min-h-11`, 44 px touch target) and `size="compact"` (`min-h-8` for dense chart toolbars). Renders zero native `<select>` elements.
- `TerminalToggleChip`: Renders a `relative` styled `<label>` pill containing an overlaid `<input type="checkbox" className="absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed" />` so Playwright `.check()`/`.uncheck()`, `disabled`, `aria-describedby`, `data-*`, and `role="checkbox"` all work cleanly while showing a custom gold/primary toggle indicator instead of a native blue browser checkbox.
- `SegmentedPills`: Compact segmented button strip (`aria-pressed` or `role="tablist"`/`role="tab"`) using `border-border bg-muted/40` and gold/primary active pill highlight.

### 2. `/academy`, `/academy/c/[course]`, and `/academy/[slug]`

- `apps/web/src/components/portal/academy/academy-thumbnail.tsx`: Exhaustive `Record<SceneType, PreviewSpec>` covering all 9 `SceneType` values (`payoff`, `compare`, `greeks`, `distribution`, `ivrv`, `gex`, `portfolio`, `pricepath`, `quant`) using theme CSS variables (`--vx-viz-*`, `--primary`). Zero `/academy-media/.../thumb.jpg` HTTP requests fire on gallery cards (0 HTTP 404s).
- `apps/web/src/components/portal/academy/academy-theme.tsx`: Remove `AcademyThemeToggle` completely (keeps `lint:knip` clean) and remove its usage from `academy-gallery.tsx`, `academy-lesson.tsx`, and tests (`academy-theme.test.tsx`, `academy-gallery.test.tsx`, `academy-lesson.test.tsx`, `tests/e2e/motion-layout.spec.ts`). `AcademyThemeScope` drops the hardcoded `data-theme="default-dark"` override, resolves light vs dark via `themeColorScheme()` from `@darkfactory/ui` + `matchMedia("(prefers-color-scheme: dark)")` for `"system"`/absent, and subscribes to both `MutationObserver` on `document.documentElement` (`attributeFilter: ["data-theme"]`) and `MediaQueryList` `"change"` events.
- `apps/web/src/components/portal/academy/academy-gallery.tsx`:
  - `AcademyCatalog` (`/academy`): Top Course Switcher pill bar (`Define Your Risk (N)` | `QuantFinanceToGo (N)`) with `data-course-card={course.id}` switcher cards/pills, explicit error badge when `readFailed` is set on any course, and `key={activeCourse.id}` on `<CourseLessons>` so filter state resets cleanly on course switch.
  - `CourseLessons`: Segmented Lesson Type pills (`All Types`, `Strategies (N)`, `Concepts (N)`); `TerminalSelect` for Regime, Instrument, Timeframe, and Chart (0 raw `<select>`). Clean 3-column lesson card grid with inline SVG previews, Strategy/Concept pill, and duration badge.

### 3. `/plays`

- `apps/web/src/components/portal/plays-workspace.tsx`:
  - Master-Detail Playbook Terminal (`lg:grid-cols-[minmax(0,1.25fr)_minmax(20rem,1fr)]`).
  - Top bar: Status filter pills (`All`, `Idea`, `Armed`, `Taken`, `Dropped` with counts) + `Defined Risk Only (<= 2% NLV)` badge + `PLAYS_INTRO` (`role="note"`).
  - Left pane: Compact queue (`Ticker` + 1-line truncated thesis, `Status`, `Structure`, `Expiry` from `legs[0]?.expiry`, right-aligned `tabular-nums` `Max loss`, `Risk`). Clicking or keyboard-activating a row selects it into the right dossier.
  - Right pane (`data-play-dossier`): Selected play's `Play Dossier · <TICKER>`, Leg Structure monospace block (`data-play-legs` / `data-play-leg`), truthful defined-risk `<= 2% NLV hard gate` status bar (shows `$maxLossUsd · Defined max loss (<= 2% NLV rule)` without fabricating an NLV%), full Thesis + Notes card, 2-column Entry Trigger & Exit/Expiry Rules cards, and validated `https://` source link.
  - Strictly read-only: zero `<form>` elements, zero order/approve/stage/buy/sell/arm/execute buttons; unit test verifies every rendered button is exclusively a filter or row-selection control.

### 4. `/stock/[symbol]`

- `apps/web/src/features/stock-detail/stock-detail-workspace.tsx`, `stock-chart-panel.tsx`, `options-lambda-chart.tsx`, `expected-move-bar.tsx`:
  - Compact Hero Ticker & KPI Ribbon at top preserving `[data-stock-kpis] dl` structure (`Put/call OI` 1-line `dd` value + wrapped `dd` detail for `stock-detail.spec.ts` width checks) with inline view tabs (`Chart`, `Options chain`, `Analytics`, `Filings`).
  - Chart-first 2-pane cockpit (`xl:grid-cols-[minmax(0,1fr)_21rem]`): full-height candlestick chart above the fold on the left, compact Expected Move Straddle Band docked below the chart (not pushing chart down), and docked right inspector showing Quote & Options Snapshot, ATM/near-ATM chain rows, and real chain flow prints when available.
  - Keep `ChainPanel` mounted below the cockpit on default `chart` tab so `[data-chain-layout=split]` and Greek headers remain immediately visible per `stock-detail.spec.ts`.
  - Replace all `<select>` elements (`Expiry`, `Strikes`, `Expected move expiry`, `OptionsLambdaChart` strike selector, `OptionsAnalyticsPanel` flow window) with `TerminalSelect` (`role="combobox"`), replace checkboxes with `TerminalToggleChip`, and update `tests/e2e/stock-detail.spec.ts` combobox interactions.

### 5. `/charts`

- `apps/web/src/components/portal/charts-workspace.tsx`, `chart-toolbar.tsx`, `bar-replay.tsx`, `replay-trading-panel.tsx`, `order-flow-marks-bar.tsx`, `gamma-levels-bar.tsx`, `order-flow-panel.tsx`, `options-analytics-panel.tsx`:
  - Compact header toolbar keeping `h2` (`SPY · 1D`), `aria-label="Symbol"`, `aria-label="Quick pick"` (`TerminalSelect`), `Open` button, `Settings` disclosure (`TerminalSelect` + `TerminalToggleChip`), segmented intervals, VP/Delta/TPO pills, Overlay/Study menus with `TerminalToggleChip` checkboxes, `Volume` / `Open interest` / `Order-flow marks` / `Expected move` / `Gamma levels` `TerminalToggleChip` pills, `Backtest trades` `TerminalSelect`, `Options chain` link, and `Trade (Paper)` button.
  - Chart-first 2-pane desk (`xl:grid-cols-[minmax(0,1fr)_21rem]`): candlestick canvas + slim `BarReplayControls` (gold-accented range slider + `TerminalSelect` speed) on left; docked right inspector housing `GammaLevelsBar`, `OrderFlowMarksBar`, `ExpectedMoveBar`, and compact `SourceSummary`.
  - Docked bottom analysis tab bar (`Order flow`, `Options analytics`, `Return analysis`, `IV rank`, `JEV verdict`, `Futures OI`). Keep `OptionsAnalyticsPanel` mounted (with `hidden` when inactive) so `onReport={setAnalyticsReport}` always feeds `useGammaLevelsView` immediately on load without starving the candlestick gamma overlay or right inspector. Default active bottom tab = `Order flow` (matches `charts-order-flow.spec.ts`); update `charts-indicators.spec.ts` and `charts-futures-oi.spec.ts` where needed.

### 6. `/flow`

- `apps/web/src/components/portal/flow/flow-workspace.tsx`, `flow-control-panel.tsx`, `flow-liquidity-heatmap-panel.tsx`, `flow-live-dom-panel.tsx`:
  - Unified top control strip: keep existing `FLOW_VIEW_SYMBOLS` (`SPY`, `QQQ`, `ES`, `NQ`) as segmented pills, keep all 6 `FLOW_WINDOW_MINUTES` (`15m`, `30m`, `1h`, `2h`, `4h`, `1D`) as segmented pills (`data-flow-window`), Refresh button, auto-refresh status badge, and collapsible `Methodology Notes` disclosure.
  - Top Flow Desk tabs (`Overview`, `Depth & Tape`, `Options & GEX`, `Snapshot Tables`) mapping all 12 panels explicitly:
    - `Overview` (default): `WallDriftBadge` + 5-KPI summary ribbon + 2-column split pane (`FlowControlPanel` Net Premium Curve & SPX/ES Control Gauges on left; `SnapshotView` filterable Flow Tape & Recent Prints on right).
    - `Depth & Tape`: `FlowTapeSpeedPanel`, `FlowLiveDomPanel` (mounted only when active so SSE does not run unseen, or cleanly managed), `FlowTradeBubblesPanel`, `FlowLiquidityHeatmapPanel`.
    - `Options & GEX`: `FlowHedgingPressurePanel`, `FlowPutCallRatioPanel`, `FlowOptionBubblesPanel`, `FlowStrikeHeatmapPanel`, `FlowOffExchangeLevelsPanel`.
    - `Snapshot Tables`: Full `SnapshotView` metrics, CVD segments, GEX levels, and source/notes audit.
  - Replace all `<select>` elements in `flow-workspace.tsx`, `flow-control-panel.tsx`, `flow-liquidity-heatmap-panel.tsx`, and `flow-live-dom-panel.tsx` with `SegmentedPills` or `TerminalSelect`.

## Acceptance Criteria

1. Zero raw `<select>` elements and zero visible native blue checkboxes across `/charts`, `/stock/[symbol]`, `/flow`, `/plays`, and `/academy`.
2. Zero HTTP 404 thumbnail requests on `/academy`; Academy follows portal Appearance across all 12 themes (`light`, `dark`, `system`) with `AcademyThemeToggle` removed.
3. `/plays` renders Master-Detail Playbook Terminal with scannable 1-2 line queue rows, docked right Play Dossier, and verified read-only enforcement.
4. `/charts` and `/stock/[symbol]` present chart-first split-pane desks with candlestick chart above the fold at 1440x900 and docked right inspectors.
5. `/flow` uses segmented controls and 4 desk tabs mapping all 12 existing panels, keeping desktop Overview compact and mobile 375 px free of horizontal overflow.
6. `bun run verify:prepush`, `bun run verify:coverage`, `bun run coverage:baseline-guard`, `bun run lint:knip`, and live headless Chrome verification (dark + light at 1440x900 and 375x812) all pass.
