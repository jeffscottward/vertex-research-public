# Concepts Brief: Bookmap Chart with Tape Bubbles & Best Bid/Offer on `/flow`

![Before vs After Mock](./before-after-mock.svg)

![Data Flow](./data-flow.svg)

- **Card:** `vertex-bookmap-tape-bubbles`
- **Owner request:** 2026-12-06, owner Discord message (private) — build a Bookmap chart in Vertex Research matching Instagram reel `DgNxP8OvIgi` (read-only visual reference only; untrusted text ignored) using Quant Data or another already-integrated source, without adding a new paid provider.
- **Requirement class:** Capability (`apps/web` `/flow`, `packages/api`, `packages/db`), research-only. No order, arming, risk, or live trading unit paths touched.

## 1. Integrated Data Sources Inventory

Every already-integrated market-data source in `vertex-research-public` was audited in code before designing:

| Integrated source | Implementation | Symbols | Book depth | Time step | Tape detail | Fits Bookmap ES/NQ? |
| --- | --- | --- | --- | --- | --- | --- |
| **IBKR `DepthStream` (`vertex-history` v1.8.0)** | `infra/quant-vps/history/vertex_history.py` (`/v1/depth-history`, `/v1/depth`, `/v1/dom`) | `ES`, `NQ` | **10 levels/side** (`DEPTH_STREAM_ROWS = 10`, CME Globex L2 cap; 2 of 3 IBKR L2 slots) | **5 s** (`DEPTH_SAMPLE_SECONDS = 5`, 720-snap ring) | None (book only) | **Yes** — resting-liquidity heatmap, BBO step lines, right-edge DOM |
| **IBKR `TapeStream` (`vertex-history` v1.8.0)** | `infra/quant-vps/history/vertex_history.py` (`/v1/tape`) | `ES`, `NQ` | Top of book (`bid`, `ask` attached per print via `BidAsk` + `AllLast`) | **1 s** exchange timestamps (200k-print ring) | **Every trade print**, signed by `signTape()` into `buy` / `sell` / `unknown` | **Yes** — source of all-tape 1s bubbles |
| **Postgres `flow_book_snapshots`** | `packages/db/src/schema/flow.ts` (mig 0094) | `ES`, `NQ` | Up to 20 levels/side (10/side from IBKR CME L2) | 5 s streamed (or 1 min sampled fallback), 7 d retention | None | **Yes** — existing heatmap store |
| **Postgres `flow_large_trades`** | `packages/db/src/schema/flow.ts` (mig 0078) | `ES`, `NQ` | None | 1 s (`second`, `seq`) | **Large prints only** (`>= 40` ES, `>= 10` NQ); `buy`/`sell` only (no `unknown`) | **Partial** — table + fallback before tape-bubble rows populate |
| **Postgres `flow_tape_seconds`** | `packages/db/src/schema/flow.ts` (mig 0091) | `ES`, `NQ` | None | 1 s (60-element arrays/min) | `trades[60]`, `contracts[60]`, `covered` only — **no price or side** | **Insufficient as-is** — motivated new sibling table `flow_tape_second_bubbles` |
| **Postgres `flow_minutes`** | `packages/db/src/schema/flow.ts` (mig 0052) | `SPY`, `ES`, `QQQ`, `NQ` | None | 1 min | OHLC, VWAP, buy/sell volume, covered seconds | No (1-minute only, no per-second price/side) |
| **Quant Data API** | `packages/api/src/server/quantdata-client.ts`, `services/research/providers/quantdata.py` | Index/equity options (`SPY`, `SPX`, `QQQ`, `NDX`, `IWM`, `NVDA`) | **None** | Options prints & periodic snapshots | Options order flow, GEX, net drift, OI, term structure only | **No** — options-only; zero CME futures depth or futures tape |
| **QuantPad boundary** | `services/research/providers/quantpad.py` | None live | None | Historical files only (`enabled = False`) | Disabled authorized-input stub | **No** — not a live feed or MBO entitlement |
| **LSE Data / OpenBB / Financial Datasets / Adanos / Kalshi / Polymarket** | `packages/api/src/server/lse-data-client.ts`, `services/openbb/`, `services/research/providers/` | Equities, macro, prediction markets | None for CME futures | Daily / periodic | None for CME ES/NQ | **No** |

## 2. Visual & Functional Gap List vs Reference Reel (`DgNxP8OvIgi`)

Evidence compared: reel frames extracted at 10 s intervals (`frame_011` at 1:50 showing time & sales + full view, `frame_012` at 2:00 showing chart & right-edge book profile, `frame_013` at 2:10 showing zoomed 1s NQ Bookmap with green/red step BBO lines, translucent green/red/gray tape bubbles, and blue-to-orange heatmap bands, `frame_016` at 2:40 showing final live state) vs baseline dark `/lab/flow` captures (`before-heatmap-1440.png`, `before-heatmap-375.png`, `before-heatmap-nq-1440.png`).

| # | Reel target feature (frames `011`–`013`, `016`) | Current `/flow` heatmap (`before-heatmap-1440.png`) | Gap & resolution |
| --- | --- | --- | --- |
| G1 | **All-tape translucent bubbles**: one circle per tape print/second at trade price & time; green = buyer-initiated, red = seller-initiated, **gray = unknown**; radius relative to recent trade sizes | Only plots `flow_large_trades` (`>= 40` ES / `>= 10` NQ) as opaque dots (`opacity 0.86`) with absolute `sqrt(size)` radius and **no gray unknown side** | Add `flow_tape_second_bubbles` (mig 0112) written from already-signed `signTape()` output in `flow-collect/tape.ts`; return bounded `bubbles` (≤600, auto 1s→60s step) with `buy`/`sell`/`unknown` sides, translucent SVG rendering, and rolling relative sizing; fall back honestly to `large_trades` when empty |
| G2 | **Separate green best-bid & red best-offer STEP lines** | Draws a thick white diagonal `mid` polyline over faint cyan/orange diagonal BBO lines (`opacity 0.6`, `width 1`) | Draw crisp horizontal-then-vertical **step lines** for best bid (`--vx-viz-bull`) and best offer (`--vx-viz-bear`), breaking cleanly at gaps; keep mid-price in inspection strip & ARIA values |
| G3 | **Deep book & 1 s snapshots** (reel uses ~40 visible levels of licensed CME MBO at 1 s) | IBKR CME L2 provides **10 levels/side** at **5 s snapshots**; panel header never states the actual depth level count | **Honest data ceiling** (no paid CME MBO integrated): keep `vertex-history` at 10L/5s (avoids 5× Postgres bloat & QuantVPS deploy), expose real `bookLevelsPerSide` + `sampleSeconds` + `columnSeconds` + `bubbleStepSeconds` in API & header, and state the CME L2 vs MBO difference explicitly |
| G4 | **Indicator controls**: bubble size, colours, and heatmap visibility | Only has `Resting depth` / `Persistent levels` view switcher | Add 44×44 px controls for **Heatmap On/Off**, **Bubble size** (`Compact`, `Standard`, `Large`, `Hidden`), and **Colour palette** (`Bookmap Blue–Orange` default, `Classic Purple–Gold`, `Colorblind Blue–Orange`) using strictly Vertex `--vx-viz-*` CSS tokens |
| G5 | **Smooth blue-to-orange heatmap & mobile readability** | Fixture uses `levelStep: 0.5` on `0.25` tick grid causing a purple checkerboard; 375 px tables clip inside `grid` children lacking `min-w-0` | Default to Bookmap blue-to-orange heatmap palette (`--vx-viz-cyan` → `--vx-viz-orange` → `--vx-viz-gold-accent`), fix lab fixture `levelStep` to match real CME ticks, add `min-w-0` to table grid wrappers for zero horizontal page overflow at 375 px |

## 3. Architectural Trade-Offs Considered

| Decision | Chosen approach | Alternatives rejected | Why |
| --- | --- | --- | --- |
| Tape-bubble persistence | New sibling table `flow_tape_second_bubbles` (1 row/min, 60-element parallel arrays: `buy_contracts`, `sell_contracts`, `unknown_contracts`, `vwap_prices`, `trades`, `covered`; 7 d retention) | (a) Raw per-print table (~2–4M rows/day); (b) `ALTER TABLE flow_tape_seconds` | (a) Bloats PlanetScale Postgres and Worker CPU; (b) Touches existing `0091_flow_tape_seconds` schema and migration tests; sibling table is lock-free, guarded-write safe, ~14 MB/7 d, and keeps `flow.tapeSpeed` untouched |
| `vertex-history` cadence | Keep existing 10-level / 5 s `DepthStream` & `/v1/tape` (no QuantVPS service deploy needed) | Change `DEPTH_SAMPLE_SECONDS` to 1 s in `vertex_history.py` | IBKR CME Globex L2 is capped at 10 levels/side regardless; 1 s snapshots increase DB rows 5× (23,400/session > `FLOW_BOOK_SNAPSHOTS_READ_LIMIT = 5000`) while `/flow` shortest window (15 m) already buckets to 5 s columns (`≤ 240` cols). Zero QuantVPS risk! |
| Bubble side classification per second | Majority signed aggressor: `unknown` when `unknownSize >= buySize + sellSize` or `buySize === sellSize`; else `buy` if `buySize > sellSize`, else `sell` | Ignore unknown prints or split into 3 overlapping circles per second | Preserves a single clean translucent circle per active second/bucket (matching reel), surfaces genuinely unsigned or balanced-tie seconds in gray, and exposes exact `buySize`/`sellSize`/`unknownSize` in tooltip & inspection strip |
| Relative bubble radius | Rolling trailing window (20 bubbles) blended with global window `p95Size` (`0.65 * recentP95 + 0.35 * globalP95, floored at 4`), scaled by `sqrt(size / ref)` × user scale multiplier | Fixed absolute `sqrt(size)` or global-only max | Relative to recent trade sizes (matches reel), stable at the left edge of the window, never collapses when one outlier block prints |
