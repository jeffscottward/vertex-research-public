# Vertex Charts: Orderflow Profiles, Full-Bleed Layout, and Compact Controls

![Before vs After: Vertex ticker chart orderflow overlays (Volume Profile, Delta Profile, TPO Market Profile), full-bleed layout, and compact controls](../pr-images/vertex-chart-overlays-fullbleed-before-after.png)

Display-only chart visualization plan for card `vertex-chart-overlays-fullbleed`. None of these overlays authorize trades, change order routing, or alter risk settings.

## Source Reel Transcript (`DggAGUdBYqS`)

- **Source:** [Instagram reel `DggAGUdBYqS`](https://www.instagram.com/reel/DggAGUdBYqS/) by `dariusfxtrading` (`55.5s`, `1080x1920`)
- **Caption:** `Orderflow + VP` ("comment 'bootcamp' for my free 21 day Orderflow course")
- **Media note:** Motion-graphics instructional reel (`uses_original_audio: false`, `should_mute_audio: true`); all teaching copy is burned into the video frames. Frame-by-frame 1 fps transcript:

| Time | On-screen copy | Visual overlay content |
| --- | --- | --- |
| 00-04s | `MOST READ 1 OF 3` | Candlesticks with Volume Profile only (VAH, POC, VAL) on the left |
| 05-06s | `WHY LEVELS FAIL` | Volume column beside two `?` columns (`DELTA`, `TPO`) |
| 07-10s | `WHERE · WHO · HOW LONG` | Three-pill legend: `WHERE`, `WHO`, `TIME` |
| 11-14s | `VOLUME = WHERE` / `FAT BARS = BUSINESS` | Volume Profile histogram by price bucket; orange inside Value Area, muted teal outside; magenta `POC` bar |
| 15-19s | `DELTA = WHO` / `BUYERS LIFT THE OFFER` / `SELLERS HIT THE BID` | Diverging Delta Profile centered on zero; green bars right (positive buyer delta), violet bars left (negative seller delta) |
| 20-24s | `TPO = TIME` / `FAT = ACCEPTED` / `THIN = REJECTED` | Horizontal TPO / Market Profile block histogram by price bucket; wide accepted balance vs thin rejected waist |
| 25-30s | `THE TRAP` / `HEAVY VOLUME...` / `...NO TIME` / `SIZE PASSING THROUGH` | High-volume node paired with thin TPO time |
| 31-35s | `SINGLE PRINTS` / `REJECT FAST` | Consecutive 1-period TPO buckets boxed as `SINGLE PRINTS` |
| 36-40s | `NOW STACK THEM` / `LVN` / `+ SINGLE PRINTS` / `+ DELTA OUTLIER` / `ONE PRICE` | All three profiles aligned on one shared price axis highlighting one confluence price line |
| 41-50s | `PRICE COMES BACK` / `SELLERS LEAN IN` / `ABSORBED` / `BUYERS TAKE CONTROL` / `ENTRY: THE RECLAIM` / `TARGET: NEXT HVN` | Price retests the confluence level and targets the next High Volume Node |
| 51-53s | `VOLUME = WHERE` / `DELTA = WHO` / `TPO = HOW LONG` | Final summary of all three aligned overlays |

## Design & Architecture

### 1. Three Toggleable Price-Aligned Overlays (`vxOrderflowProfiles`)

- **Pure computation module:** `apps/web/src/features/charts/orderflow-profiles-overlay.ts` (zero circular imports, 100% unit-test coverage).
- **Shared price bins:** Adaptive clean bin count (`12..32` bins over loaded candles `[minLow, maxHigh]`) so all three profiles stay pixel-aligned to the live KLineCharts price scale across zoom, pan, and every timeframe (`1m` to `1M`).
  - **Volume Profile (`VP` — WHERE):** Distributes candle volume across touched price bins `[low, high]`; computes `POC`, `70%` Value Area (`VAH`/`VAL`), `HVN` peaks, and interior `LVN` troughs. Degrades cleanly when `volumeCoverage === "none"`.
  - **Delta Profile (`Delta` — WHO):** Computes bar-estimated signed delta from OHLCV (`buyRatio = (close - low) / (high - low)`, `delta = volume * (2 * buyRatio - 1)`), rendered as a center-spine diverging histogram (green right for buyers, purple left for sellers) with delta outlier flags. Clearly marked as an OHLCV display proxy.
  - **TPO Profile (`TPO` — HOW LONG):** Counts bars touching each price bin; computes TPO `POC`, `70%` accepted zone, and `Single Prints` / thin rejection levels (works even on volume-less instruments).
  - **3-Way Confluence (`ONE PRICE`):** When all three profiles are active and volume is present, highlights price levels where `LVN + Delta Outlier + Single Prints` align with a horizontal reference line and compact pill.
- **Per-ticker persistence:** Toggle state defaults to all three ON (`{ volumeProfile: true, deltaProfile: true, tpoProfile: true }`) and persists per symbol in `localStorage`.

### 2. Full-Bleed Chart Layout Unification

- Preserves PR `#547` (`vertex-chart-full-bleed-width`, `data-chart-layout="full-bleed"` in `ChartWorkstation` with Data window and Object tree stacked below).
- Unifies both ticker chart surfaces (`/charts` in `ChartsWorkspace` and `/stock/[symbol]` in `StockChartPanel`) inside `<Panel flush>` so the chart canvas spans edge-to-edge across the full panel width with zero side padding squeeze on desktop (`1440px`) and mobile (`375px`).

### 3. Compact, Normal-Sized Chart Controls

- Inspired by TradingView, Koyfin, and Webull compact charting headers:
  - Joined segmented interval bar (`1m`..`1M`, `24px` buttons inside a `28px` segmented strip instead of giant `44x44px` squares).
  - Grouped one-click `VP` / `Delta` / `TPO` segmented profile toggles with semantic color dots (`WHERE · WHO · HOW LONG`).
  - Compact `28px` `Overlay` and `Study` disclosure menus (preserving `data-chart-menu` attributes and accessible `<fieldset>` markup).
  - Compact `28px` toggle chips for `Volume`, `Open interest`, `Order-flow marks`, `Expected move`, and `Gamma levels`, plus compact `Chart tools` and `Bar replay` controls so the chart sits above the fold on both desktop and `375px` mobile.

## Acceptance Checks

1. Reel transcript saved and all 3 overlays (`VP`, `Delta`, `TPO`) rendered and independently toggleable on `/charts` and `/stock/[symbol]`.
2. Chart canvas spans full available panel width on desktop (`1440px`) and mobile (`375px`) with zero horizontal scroll overflow.
3. Toolbar and workstation controls are compact (`<= 32px` button height) on desktop and `375px` mobile, bringing the chart above the fold.
4. `bun run verify:prepush`, unit + coverage checks (`100%` on new files, no baseline regressions), and headless Chrome dark-mode screenshots (desktop + `375px` mobile) pass cleanly.
