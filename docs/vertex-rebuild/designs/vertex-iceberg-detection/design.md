# Design: Iceberg Detection, Survival Analysis, and Exhaustion Signals for Vertex Live Book Charts

![Before vs After Mock](./before-after-mock.svg)

![Data Flow](./data-flow.svg)

- **Card:** `vertex-iceberg-detection`
- **Status:** Reviewed and Resolved (EGM consolidated Goldfish review of 2026-12-10; 17/18 `PROPOSE FIX` auto-accepted and applied, 1/18 `DECLINE` kept as recorded, 0 `ESCALATE` — see [goldfish_review_report.md](./goldfish_review_report.md))
- **Date:** 2026-12-10
- **Requirement class:** Vertex product **Capability** (`packages/db` type union update only, `packages/api`, `apps/web`).
- **Owner request:** 2026-12-10, owner Discord message (private). Reference material: Instagram reel `Dgwc3gDCJCT` (`thatonequant`, treated as untrusted external reference only).

Research view only. Nothing in this change places, modifies, or cancels an order, arms trading, opens a share position, or changes a risk setting. Iceberg detections, survival estimates, and exhaustion scores describe observed book and tape behavior; they are never an order trigger. Any directional research expression in Vertex remains options-only with defined risk.

---

## 1. Goal and Non-Goals

### Goal

Add L2+tape inferred iceberg detection, conditional survival estimation of remaining hidden liquidity, and 10-second order-flow exhaustion scoring across Vertex's time-aligned futures order-book charts, data models, and flow event pipeline:

1. **Pure detection and survival engine (`packages/api/src/flow/flow-iceberg-rules.ts`):**
   - Detect inferred hidden liquidity (`detectionMethod: "l2_tape_inferred"`) when opposing executed volume at a resting level reaches at least `3.0x` displayed size and meets symbol-calibrated minimum volume (`30` ES, `12` NQ) while price holds and resting depth persists or replenishes.
   - Reuse `normalCdf` / `normalInvCdf` (`packages/api/src/options-engine/metrics.ts`) and `erfc` (`packages/api/src/options-engine/libm.ts`) with a Mill's ratio upper-tail asymptotic ($z > 6$) to compute conditional survival $S(s \mid f) = P(X > s \mid X \ge f)$, conditional median remaining hidden size, and baseline survival run-out probability over the next $H$ contracts (`100` ES, `30` NQ).
   - Compute 10-second rolling opposing aggressive flow rate ($\lambda_t$), 6-branch Cont–Kukanov–Stoikov order flow imbalance ($\text{OFI}_t$), and fill-backed replenishment rate ($\rho_t$), distinguishing real fill replacement from passive stacking and dropping spoofed/pulled levels.
   - Produce a composite heuristic exhaustion score $p_{\text{exhaust}} \in [0, 1]$ classified into `intact` ($< 25\%$), `watch` ($25\%$–$50\%$), `break_risk` ($> 50\%$), or `exhausted` (price broke past the level after resting liquidity collapsed).
2. **Data models and oRPC contracts (`packages/api/src/contracts/flow.ts` + `packages/api/openapi.json`):**
   - Extend `FlowLiquidityHeatmapSchema` (`flow.liquidityHeatmap`) with `icebergs: FlowLiquidityHeatmapIcebergSchema[]` (capped at `20`) and iceberg threshold metadata inside `FlowLiquidityHeatmapRulesSchema`.
   - Extend `FLOW_EVENT_KINDS` (`packages/api/src/contracts/flow.ts`) and `FlowEventKindValue` (`packages/db/src/schema/flow.ts`) with `"iceberg_detected"` and `"iceberg_exhausted"`.
   - Keep `FlowLiveDomSchema` unchanged so live 500 ms SSE frames add zero payload bloat; run Live DOM tracking cleanly on the client from existing `FlowLiveDom` frames via the shared pure tracker in `flow-iceberg-rules.ts`.
3. **Signals and collector pipeline (`packages/api/src/server/flow-collect/`):**
   - Emit deduplicated `iceberg_detected` and `iceberg_exhausted` research events via `storeEvents` (`repository.insertEvents`) during live tape runs (`storeLiveTape` only, never `catchUpTape`), matching raw `signed` prints against overlapping streamed L2 snapshots from `collectDepth`. Events surface automatically in `flow.events` and `flow.snapshot` (`/flow` Events table).
4. **Live book charts (`apps/web`):**
   - **`/flow` Live DOM (`FlowLiveDomPanel` + `live-dom-view-model.ts`):** Stateful client 10-second iceberg tracker across live SSE frames, per-row `ICE` badges (`INTACT`, `WATCH`, `BREAK RISK`, `RAN OUT`), reserved Iceberg Detector summary strip, and detailed keyboard row inspection.
   - **`/flow` Bookmap Heatmap (`FlowLiquidityHeatmapPanel` + `liquidity-heatmap-view-model.ts`):** Accessible `44×44 px` `Icebergs: On` / `Icebergs: Off` toggle, SVG horizontal defense bands clipped to `[priceMin, priceMax]` with `RAN OUT` break markers, and a compact 5-column Detected Icebergs table.
   - **`/lab/flow` Fixtures:** Deterministic ES and NQ fixtures demonstrating `intact`, `break_risk`, and `exhausted` iceberg states for headless Chrome dark-mode verification at `1440 px` and `375 px`.

### Non-Goals

- No speculative CME MBO Order-ID detector or paid CME MBO feed (add MBO only if an MBO feed is later licensed).
- No unaligned `/charts` `OrderBookView` snapshot correlation (independent depth and ~20 s tick fetches on `/charts` are not time-aligned).
- No changes to `/charts` footprint correlation markers (`order-flow-markers.ts` remains scoped to `stacked_imbalance` and `absorption`).
- No changes to QuantVPS `vertex-history` (`1.8.0` already serves `/dom`, `/depth-history`, and `/tape`).
- No new PostgreSQL tables or schema migrations (`flow_events_check` imposes no enum constraint on `kind`, verified in `0112_snapshot.json`).
- No order execution, arming, position sizing, risk cap, or Nautilus engine changes.

---

## 2. Reel Method Verification and Trading KB Consultation

### 2.1 Extracted Methodology (Reel `Dgwc3gDCJCT`, Untrusted Reference)

From the video transcript and frames (`thatonequant`, 72 s):

1. **Hidden liquidity detection:** Tracking repeated replenishments at a price level while displayed size stays small and price fails to break through.
2. **Survival analysis:** $S(s \mid f) = P(X > s \mid X \ge f)$ estimating remaining hidden size and probability of running out within the next `100` contracts.
3. **Real-time flow features ($\Delta = 10\text{ s}$):** Opposing aggressive flow rate $\lambda_t$, order flow imbalance $\text{OFI}_t$, and replenishment rate $\rho_t$.
4. **Exhaustion bands:** Below `25%` signals defense intact; above `50%` signals elevated break-through risk.

### 2.2 Trading Knowledge Base Verification (2026-12-10, `omarchy-rig`)

We consulted `~/Github/knowledge-bases/trading/_master-rules` (`clusters.json`, `indicators.json`) and four `kb-chat` trading agents on `127.0.0.1:8787` with one neutral research question:

| Source | Supported | Unsupported / Gaps | Required Guards Adopted in Design |
| --- | --- | --- | --- |
| `_master-rules` (`C005`, `C179`, `C272`, `indicators.json`) | Absorption = heavy aggression without price progress (`C005`, 8 KBs). Ratio threshold `traded >= 3-4x resting` while price holds (`C272`, Serge Hoffmann). | No empirical survival fit or 25%/50% calibration. | Use `3.0x` traded-to-displayed minimum ratio for L2+tape inference; require price to hold without breaking past the level. |
| `kb-serge-hoffmann-396a5c2d1f61` | Reading depth, absorption, and changing liquidity with counterflow aligns conceptually with $\lambda_t$ and $\text{OFI}_t$. | Specific `3x`, $S(s \mid f)$, $H=100$, `10s`, `25%/50%` cutoffs are not sourced. | Guard against **spoofing/flipping** (drop candidates whose resting size drops below 25% with zero opposing fills). Calibrate ES vs NQ separately. Disclose MBP noise (multiple orders can mimic one iceberg). |
| `kb-quantmarkov-2ae1b9abcdb7` | OFI and depth imbalance are documented microstructure features (`raw/ig-DQq6O4bCFT_`). Data-validation checklist (`raw/ig-DQMKckMiDTh`). | No source validates $S(s \mid f)$ or fixed cutoffs. | Sanitize every numeric input; couple exhaustion score to dropping replenishment rate $\rho_t$; label parametric prior explicitly as `lognormal_prior` (uncalibrated heuristic prior, not an empirical probability). |
| `kb-creator-verrillo-trading-1be5fd284cc2` | Event risk around macro news can overwhelm resting liquidity (`rC02897uiuc`). Keep analysis contract separate from execution contract. | No iceberg formulas in archive. | Label analysis contract (`ES`/`NQ`) explicitly; keep display strictly research-only. |
| `kb-skydweller-07b18e4adfdd` | Absorption (aggressive selling while price fails to make a new low) is valid; level context matters (`checks-for-vertex.md`). | Specific numerical thresholds not sourced. | Document pathway to prove strategy value: out-of-sample calibration on recorded ES/NQ L2+tape history is still missing before any strategy use. |

### 2.3 Pathway to Proving Strategy Value (Missing Evidence)

This change ships **observability, data models, and research signals only**. Graduating iceberg signals to a tested trading rule later requires: (1) out-of-sample Brier/calibration validation of $p_{\text{exhaust}}$ on recorded ES/NQ L2+tape history, (2) regime-conditioned walk-forward evaluation (including negative-gamma and scheduled macro-event filters), (3) options-only defined-risk execution cost modeling, and (4) explicit owner approval before any live strategy use.

---

## 3. Data Availability and Honest Provenance

| Feed | Available in Vertex? | Used For | Honest Disclosure |
| --- | --- | --- | --- |
| IBKR CME L2 (`DepthStream`, 10 levels/side, uncached `/dom`) | Yes (`ES`, `NQ`) | Client Live DOM iceberg tracking, CKS $\text{OFI}_t$, fill-backed refill tracking | `detectionMethod: "l2_tape_inferred"` — MBP aggregates all resting orders at a price; cannot isolate one Order ID. |
| IBKR Streamed Tape (`TapeStream`, 200k-print ring, `/dom` & `/tape`) | Yes (`ES`, `NQ`) | Opposing traded volume per price, $\lambda_t$, live collector `flow_events` | Signed via quote rule then tick rule; unsigned prints excluded from opposing aggression. |
| `flow_book_snapshots` (5 s L2) + `flow_tape_second_bubbles` (1 s) | Yes (Postgres) | Bookmap historical iceberg bands | When `bubbleSource !== "tape_seconds"` (`large_trades` or `none`), `detectHeatmapIcebergs` returns `[]` honestly so single sweeps cannot fabricate icebergs. |

---

## 4. Mathematical Specification (`packages/api/src/flow/flow-iceberg-rules.ts`)

### 4.1 Per-Symbol Constants (`FLOW_ICEBERG_RULES_VERSION = "flow-iceberg-rules.v1"`)

| Parameter | ES | NQ | Source / Rationale |
| --- | --- | --- | --- |
| `minTradedToDisplayedRatio` | `3.0` | `3.0` | Master-rule cluster `C272` (`>= 3-4x` resting size). |
| `minFilledContracts` | `30` | `12` | Suppresses small-lot noise; scaled to ES vs thinner NQ depth. |
| `horizonContracts` ($H$) | `100` | `30` | Reel uses `H = 100` on ES; NQ scaled proportionally to book depth. |
| `windowSeconds` ($\Delta$) | `10` | `10` | Reel frames 13–14 ($\Delta = 10\text{ s}$). |
| `intactMaxProb` | `0.25` | `0.25` | Below `0.25` $\to$ `"intact"`. |
| `breakRiskMinProb` | `0.50` | `0.50` | Above `0.50` $\to$ `"break_risk"`. |
| Log-Normal prior $(\mu, \sigma)$ | `(\ln 500, 0.85)` | `(\ln 150, 0.85)` | Unimodal heavy-tailed heuristic prior (`survivalModel: "lognormal_prior"`). |
| Flow refs $(\text{ref}_\lambda, \text{ref}_{\text{OFI}}, \text{ref}_\rho)$ | `(25, 120, 0.8)` | `(10, 45, 0.6)` | Normalizes $(\lambda_t, \text{OFI}_t, \rho_t)$ to dimensionless $z$-scores clamped to $[-3, 3]$. |

### 4.2 Numerically Stable Conditional Survival and Remaining Size

Reuses `erfc` from `packages/api/src/options-engine/libm.ts` and `normalInvCdf` (Wichura AS241) from `packages/api/src/options-engine/metrics.ts`. All inputs require finite values with `sigma > 0` and `horizon > 0`; non-finite inputs fail closed (skip candidate).

Let $z(x) = \frac{\ln x - \mu}{\sigma}$ for $x > 0$.

1. **Log-survival function $\ln S(z)$ (underflow-free for all $z$):**
   - For $z \le 6$: $S(z) = 0.5 \cdot \operatorname{erfc}(z / \sqrt{2})$ and $\ln S(z) = \ln(\max(S(z), 10^{-300}))$.
   - For $z > 6$: Mill's ratio asymptotic expansion (relative error $< 10^{-6}$):
     $$\ln S(z) = -\frac{z^2}{2} - \ln(z \sqrt{2\pi}) + \ln\!\left(1 - \frac{1}{z^2} + \frac{3}{z^4}\right)$$
2. **Conditional survival $S(s \mid f)$:**
   - If $s \le f$ or $f \le 0$: return $1$ (when $f \le 0$ and $s > 0$, return $S(z(s))$).
   - Otherwise: $S(s \mid f) = \text{clamp}(\exp(\ln S(z(s)) - \ln S(z(f))), 0, 1)$.
   - *Heavy-tail property note:* Past its mode ($\exp(\mu - \sigma^2) \approx 243$ ES / $73$ NQ), the Log-Normal hazard rate decreases with $f$ (Lindy tail). Tests verify monotonicity in $s$ and $H$ (for fixed $f$), not false monotonicity in $f$.
3. **Conditional median remaining hidden contracts (`estimatedRemaining`):**
   - For $f \le 0$: $\exp(\mu)$.
   - For $z(f) \le 6$: $p_{\text{tail}} = \text{clamp}(0.5 \cdot S(z(f)), 10^{-15}, 0.5)$ and $z_{\text{med}} = -\Phi^{-1}(p_{\text{tail}})$ (symmetry avoids `1 - 0.5*S(f)` float64 cancellation).
   - For $z(f) > 6$: asymptotic $z_{\text{med}} = z(f) + \frac{\ln 2}{z(f)}$.
   - `estimatedRemaining = Math.min(1_000_000, Math.max(0, Math.round(Math.exp(mu + sigma * z_med) - f)))`.
4. **Baseline survival run-out probability:**
   $$P_{\text{surv}}(H \mid f) = \text{clamp}(1 - S(f + H \mid f), 0, 1)$$

### 4.3 Six-Branch CKS OFI, Replenishment, and Composite Exhaustion Score

1. **Cont–Kukanov–Stoikov (2014) BBO increment $e_n$ (integer tick comparison):**
   - When either frame's `bookState !== "normal"`, or `prevBestBidTick`, `prevBestAskTick`, `nextBestBidTick`, or `nextBestAskTick` is `null`: $e_n = 0$.
   - Otherwise:
     - Bid term $\Delta V^B$: `+nextBidSize` if `nextBestBidTick > prevBestBidTick`; `nextBidSize - prevBidSize` if equal; `-prevBidSize` if `nextBestBidTick < prevBestBidTick`.
     - Ask term $\Delta V^A$: `-prevAskSize` if `nextBestAskTick > prevBestAskTick`; `nextAskSize - prevAskSize` if equal; `+nextAskSize` if `nextBestAskTick < prevBestAskTick`.
     - $e_n = \Delta V^B - \Delta V^A$.
2. **Fill-backed replenishment vs passive stacking + spoof guard:**
   - Given opposing fill increment $\Delta f_p \ge 0$ at tick $p$ between `prevSize` and `nextSize`:
     - **Spoof/pull guard:** If $\Delta f_p === 0$ and `nextSize < prevSize * 0.25`, drop the candidate immediately (spoofed or pulled liquidity is never emitted).
     - **Replenishment volume:** $\text{replacedVol} = \min(\Delta f_p, \max(0, \text{nextSize} - \max(0, \text{prevSize} - \Delta f_p)))$. Volume added above `prevSize` is passive stacking, not refill replacement.
     - When $\text{replacedVol} > 0$: record refill count increment $\Delta N_{\text{refill}} = \min(20, \max(1, \operatorname{round}(\text{replacedVol} / \max(1, \text{clipSize}))))$ at timestamp $t$.
3. **Composite heuristic exhaustion score $p_{\text{exhaust}}$:**
   - If `status === "exhausted"`: `exhaustionProb = 1`.
   - Else let $p_0 = \text{clamp}(P_{\text{surv}}(H \mid f), 0.01, 0.99)$, $\ell_0 = \ln\frac{p_0}{1 - p_0}$:
     $$z_\lambda = \min\!\left(3, \frac{\max(0, \lambda_t)}{\text{ref}_\lambda}\right), \quad z_{\text{OFI}} = \text{clamp}\!\left(\frac{\text{side} === \text{"bid"} ? -\text{OFI}_t : \text{OFI}_t}{\text{ref}_{\text{OFI}}}, -3, 3\right), \quad z_\rho = \min\!\left(3, \frac{\max(0, \rho_t)}{\text{ref}_\rho}\right)$$
     $$\text{exhaustionProb} = \operatorname{round4}\!\left(\frac{1}{1 + \exp(-(\ell_0 + 0.85 z_\lambda + 0.55 z_{\text{OFI}} - 1.10 z_\rho))}\right)$$
4. **Zone classification (evaluated on rounded `exhaustionProb`):**
   - `status === "exhausted"` $\to$ `"exhausted"`
   - `exhaustionProb < 0.25` $\to$ `"intact"` (displayed badge pct clamped to `<= 24%`)
   - `exhaustionProb > 0.50` $\to$ `"break_risk"` (displayed badge pct clamped to `>= 51%`)
   - else $\to$ `"watch"` (displayed badge pct clamped to `25%..50%`)

### 4.4 Detector Algorithms

1. **Live DOM Client Tracker (`updateLiveDomIcebergTracker`):**
   - Reset predicate `shouldResetIcebergTracker(prev, next)`: returns `true` if `prev === null`, `prev.symbol !== next.symbol`, `prev.contract !== next.contract`, `prev.source !== next.source`, `prev.volumeSource !== next.volumeSource`, `prev.since !== next.since`, `prev.windowSeconds !== next.windowSeconds`, `nextMs < prevMs`, or `nextMs - prevMs > 10_000`.
   - Active gate: runs only when `frame.source === "live_stream" && frame.volumeSource === "streamed_tape" && frame.depthFeed.state === "live" && frame.tapeFeed.state === "live" && frame.bookState !== "crossed" && frame.bookState !== "empty"`.
   - Frame-1 seed: inspects only active-touch resting rows (`bestBidTick - tickIndex <= 1` for bid; `tickIndex - bestAskTick <= 1` for ask) with `filledVolume >= minFilledContracts` and `filledVolume / displayedSize >= 3.0`, scoring with baseline survival prior only (`flowSampled: false`, `lambdaRate: 0, ofi: 0, refillRate: 0`). The seed `filledVolume` is the opposing volume of the whole Live DOM traded window (300–3600 s), so the strip labels unsampled telemetry `window volume · baseline prior`.
   - Subsequent frames ($\ge 2$): prunes rolling 10 s sample ring strictly by `capturedAt` timestamps (`<= 10_000 ms`), computes CKS $e_n$, per-tick $\Delta f_p$, fill-backed refills, spoof drops, and exhaustion transitions (`nextSize === 0` AND integer tick break: `bestBidTick !== null && bestBidTick < tickIndex` for bid; `bestAskTick !== null && bestAskTick > tickIndex` for ask). Retains exhausted levels for `60_000 ms` on matching ladder rows and in the top summary strip.
   - Rolling-window limit: `tradedSell`/`tradedBuy` cover the panel's rolling window, so when old prints leave it the per-tick total can fall. A falling total counts as `0` fills for that frame (an undercount), and that frame cannot mark a level `pulled`.
   - A depleted level that is not broken keeps `lastDisplayedSize = 0` and expires `60_000 ms` after it was last seen with size or fills. When the frame is not eligible, the strip says inference is paused.
   - Same-tick row badge tie-breaker (for locked books): `active` over `exhausted`, then `exhaustionProb` desc, `filledVolume` desc, `"bid"` before `"ask"`.
2. **Historical Bookmap Heatmap (`detectHeatmapIcebergs`):**
   - Inputs: `symbol`, `minTick`, chronological `snapshotsInWindow` (filtered to newest snapshot's `contract` so rollovers cannot trigger false exhaustion), and already-extracted sorted `ActiveTapeSecond[]` (returns `[]` when `bubbleSource !== "tape_seconds"`).
   - Single-pass $O(T + S \cdot L)$ two-pointer traversal advancing tape seconds across consecutive snapshots. Breaks an episode when snapshot gap `> 30 s` or resting size hits `0` (checking integer tick break for `"exhausted"` vs spoof drop).
   - Attributes 1 s bubble `sellContracts` to a resting bid level only when `vwap <= bestBid + 0.5 * minTick` and `|vwapTick - tickIndex| <= 1`; attributes `buyContracts` to a resting ask level only when `vwap >= bestAsk - 0.5 * minTick` and `|vwapTick - tickIndex| <= 1`. Unsigned volume is ignored.
   - Caps tracked active candidates at `256` (pruning levels $> 20$ ticks from touch that have not met `minFilledContracts`). Computes `medianDisplayedSize` from bounded displayed-size samples (even-length = average of two middle values), requires `>= 2` snapshots present, `filledVolume >= minFilledContracts`, and `filledVolume / medianDisplayedSize >= 3.0`.
   - Caps tracked active candidates at `256` (pruning levels $> 20$ ticks from touch that have not met `minFilledContracts`). A level that scrolls past the visible 10-level edge without a break stays tracked while it is within 20 ticks of the touch and was seen within `60 s`; after that it is completed with its last state, so off-ladder levels never fill the cap. Computes `medianDisplayedSize` from bounded displayed-size samples (even-length = average of two middle values), requires `>= 2` snapshots present, `filledVolume >= minFilledContracts`, and `filledVolume / medianDisplayedSize >= 3.0`.
   - Deterministic 5-key sort (`active` before `exhausted`, `filledVolume` desc, `exhaustionProb` desc, `price` desc, `side` asc), capped at `FLOW_ICEBERG_MAX_LEVELS = 20`.
3. **Collector Live Event Builder (`detectLiveTapeIcebergEvents`):**
   - Called ONLY inside `storeLiveTape` (never `catchUpTape`) for `ES`/`NQ` when `state.streamedSnapshots.get(symbol)` has `>= 2` snapshots overlapping `[since, end)` on the same `contract`.
   - Matches raw exact-tick `signed: readonly SignedTrade[]` directly against those overlapping snapshots (same single-pass algorithm, exact tick price matching) to produce `FlowEventRow[]`:
     - `kind`: `"iceberg_detected"` (active) or `"iceberg_exhausted"` (exhausted)
   - Called ONLY inside `storeLiveTape` (never `catchUpTape`) for `ES`/`NQ` when `state.streamedSnapshots.get(symbol)` has `>= 2` snapshots overlapping `[since, end)` on the same `contract` (both sides normalized with the collector's `snapshotContractName` rule: a trimmed local symbol of 1–20 characters, else the root symbol).
   - Matches raw exact-tick `signed: readonly SignedTrade[]` against those overlapping snapshots. Prints are grouped by (second, side, exact price), one tape entry per group, so sells into the bid and buys at the ask in the same second each keep their own tick. The same single-pass algorithm then produces `FlowEventRow[]`:
     - `detail`: concise non-directive text truncated to `<= 200` chars (e.g., `"Bid iceberg inferred @ 6575.00: 140 filled vs 20 shown (7.0x), ~190 hidden, 18% break score (L2+tape)"`)
     - `source: "ibkr"`, `premium: null`, `price: level.price`, `size: level.filledVolume`, `at: new Date(level.lastSeenAt)`
     - `key`: `"iceberg:${kind}:${contract}:${side}:${tickIndex}:${bucket5m}"` (`bucket5m` is the 5-minute bucket of `firstSeenSec` for `iceberg_detected` and of the break second `lastSeenSec` for `iceberg_exhausted`, which every overlapping run sees the same way; guaranteed `<= 160` chars)

---

## 5. Exact Contract Schemas and File Inventory

### 5.1 `FlowLiquidityHeatmapIcebergSchema` (`packages/api/src/contracts/flow.ts`)

Constants:

- `FLOW_ICEBERG_RULES_VERSION = "flow-iceberg-rules.v1" as const`
- `FLOW_ICEBERG_MAX_LEVELS = 20`
- `FLOW_ICEBERG_DETECTION_METHODS = ["l2_tape_inferred"] as const`
- `FLOW_ICEBERG_SURVIVAL_MODELS = ["lognormal_prior"] as const`
- `FLOW_ICEBERG_SIDES = ["bid", "ask"] as const`
- `FLOW_ICEBERG_STATUSES = ["active", "exhausted"] as const`
- `FLOW_ICEBERG_ZONES = ["intact", "watch", "break_risk", "exhausted"] as const`

`FlowLiquidityHeatmapIcebergSchema = z.object({ ... }).strict()`:

| Field | Zod Type | Meaning |
| --- | --- | --- |
| `detectionMethod` | `z.enum(FLOW_ICEBERG_DETECTION_METHODS)` | Always `"l2_tape_inferred"` |
| `displayedSize` | `z.number().nonnegative()` | Last observed resting size (`0` when `exhausted`) |
| `estimatedRemaining` | `z.number().int().nonnegative()` | Conditional median remaining hidden contracts (capped `1_000_000`) |
| `exhaustionProb` | `z.number().min(0).max(1)` | Composite heuristic break score (`1` when `exhausted`) |
| `filledVolume` | `z.number().positive()` | Opposing executed volume absorbed while price held |
| `firstSeenAt` | `timestamp` | ISO UTC timestamp of first snapshot in episode |
| `lambdaRate` | `z.number().nonnegative()` | Opposing aggressive flow rate (contracts/s) |
| `lastSeenAt` | `timestamp` | ISO UTC timestamp of last snapshot or break |
| `medianDisplayedSize` | `z.number().positive()` | Median resting size while active |
| `ofi` | `z.number().finite()` | Rolling CKS Order Flow Imbalance (contracts) |
| `price` | `z.number().positive()` | Canonical tick price |
| `refillCount` | `z.number().int().nonnegative()` | Fill-backed replenishment count |
| `refillRate` | `z.number().nonnegative()` | Replenishment rate $\rho_t$ (refills/s) |
| `side` | `z.enum(FLOW_ICEBERG_SIDES)` | `"bid"` or `"ask"` |
| `status` | `z.enum(FLOW_ICEBERG_STATUSES)` | `"active"` or `"exhausted"` |
| `survivalModel` | `z.enum(FLOW_ICEBERG_SURVIVAL_MODELS)` | Always `"lognormal_prior"` |
| `tickIndex` | `z.number().int().positive()` | Canonical integer tick index |
| `tradedToDisplayedRatio` | `z.number().positive()` | `filledVolume / medianDisplayedSize` |
| `zone` | `z.enum(FLOW_ICEBERG_ZONES)` | `"intact"`, `"watch"`, `"break_risk"`, or `"exhausted"` |

Additive fields on `FlowLiquidityHeatmapRulesSchema`:

- `icebergHorizonContracts: z.number().int().positive()`
- `icebergMinFilled: z.number().int().positive()`
- `icebergMinRatio: z.number().positive()`
- `icebergRulesVersion: z.literal(FLOW_ICEBERG_RULES_VERSION)`

Additive field on `FlowLiquidityHeatmapSchema`:

- `icebergs: z.array(FlowLiquidityHeatmapIcebergSchema).max(FLOW_ICEBERG_MAX_LEVELS)`

### 5.2 UI Specification Table (`apps/web`)

| Surface | Element | Exact Specification |
| --- | --- | --- |
| Bookmap Heatmap | Toggle button | `min-h-11` (`44×44 px`), label `"Icebergs: On"` / `"Icebergs: Off"`, `aria-pressed={showIcebergs}`, `data-flow-heatmap-icebergs-toggle=""` (default `On`; `Off` hides SVG overlay only; table remains visible when non-empty). |
| Bookmap Heatmap | SVG overlay | Rendered inside `<HeatmapSvg>` `<clipPath>` when `showIcebergs && priceMax > priceMin` (in both `depth` and `persistent` views). Filters levels to `price >= priceMin && price <= priceMax`. Dashed horizontal band from `firstSeenAt` to `lastSeenAt` (minimum width `8 px`), stroke token per zone (`intact`: `--vx-viz-bull`, `watch`: `--vx-viz-gold`, `break_risk`: `--vx-viz-orange`, `exhausted`: `--vx-viz-bear`), diamond marker at start, `"RAN OUT"` label clamped inside `plotRight - 48` when exhausted. |
| Bookmap Heatmap | Detected Icebergs table | Full-width section below the 2-column Walls/Trades grid (hidden when `icebergs.length === 0`), `data-flow-heatmap-icebergs-table=""`. Caption includes `"Heuristic Log-Normal prior · L2+tape inferred (no MBO) · research only"`. 5 compact columns: `Price`, `Side`, `Filled / Shown`, `Est. Hidden`, `Zone / Status` (safe at `375 px` inside `TableScroll`). |
| Live DOM | Iceberg summary strip | Reserved block above ladder (`data-live-dom-icebergs=""`). Empty state: `"No active iceberg inferred · Heuristic Log-Normal prior · L2+tape inferred (no MBO) · research only"`. Active state: up to 3 top pills showing side, price, filled/shown, `~R̂ hidden`, exhaustion zone (`INTACT` / `WATCH` / `BREAK RISK` / `RAN OUT`), and 10 s telemetry (`λ`, `OFI`, `ρ`) when `flowSampled === true` (else `"baseline prior"`). |
| Live DOM | Ladder row pill | Compact inline badge beside price (`ICE 18% INTACT`, `ICE 38% WATCH`, `ICE 64% BREAK RISK`, `ICE RAN OUT`) with `--vx-viz-*` tint + border + text (never color alone). |
| Live DOM | Row inspection & ARIA | Appends `"Iceberg (L2+tape inferred, heuristic prior): <Side> filled <F> vs shown <D> (<R>x), est. hidden <H>, break score <P>% (<Zone>)"` to `inspectLiveDomRow` and `ariaLabel` when present. Zero status-language-banned tokens (`-`, `—`, `?`, `…`, `N/A`, `unknown`, `unavailable`). |

### 5.3 File Inventory

- **Modify** `packages/db/src/schema/flow.ts` — add `"iceberg_detected" | "iceberg_exhausted"` to `FlowEventKindValue`.
- **Create** `packages/api/src/flow/flow-iceberg-rules.ts` — pure detection, survival math, CKS OFI, live DOM tracker, heatmap detector, collector event builder.
- **Create** `packages/api/src/flow/flow-iceberg-rules.test.ts` — unit, invariant, property, and mutation-tested suite (100% coverage).
- **Modify** `packages/api/src/contracts/flow.ts` — add event kinds, `FlowLiquidityHeatmapIcebergSchema`, additive `FlowLiquidityHeatmapSchema` / `RulesSchema` fields.
- **Modify** `packages/api/src/flow/flow-liquidity-heatmap-rules.ts` — invoke `detectHeatmapIcebergs` on already-extracted `ActiveTapeSecond[]` + `snapshotsInWindow`.
- **Modify** `packages/api/src/server/flow-collect/shared.ts` — add `streamedSnapshots: Map<FlowTapeSymbol, readonly FlowBookSnapshotRecord[]>` to `RunState`.
- **Modify** `packages/api/src/server/flow/flow-collect.ts` — initialize `streamedSnapshots: new Map()`.
- **Modify** `packages/api/src/server/flow-collect/depth.ts` — populate `state.streamedSnapshots.set(instrument.symbol, rows)` on streamed depth runs.
- **Modify** `packages/api/src/server/flow-collect/tape.ts` — invoke guarded `detectLiveTapeIcebergEvents` + `storeEvents` inside `storeLiveTape` only.
- **Modify** `packages/api/src/index.ts` — export new iceberg types, schemas, constants, and functions.
- **Modify** `packages/api/openapi.json` — regenerate via `bun run openapi:generate`.
- **Modify** `packages/api/src/flow/flow-liquidity-heatmap.contract.test.ts` & `flow-liquidity-heatmap-rules.test.ts` — update strict schema literals & add iceberg assertions.
- **Modify** `apps/web/src/features/flow/view-model.ts` — add `"iceberg_detected"` and `"iceberg_exhausted"` to `EVENT_KIND_LABELS`.
- **Modify** `apps/web/src/features/flow/live-dom-view-model.ts` — integrate `LiveDomIcebergTrackerState`, `shouldResetIcebergTracker`, badge formatting, strip summaries, and inspection text.
- **Modify** `apps/web/src/components/portal/flow/flow-live-dom-panel.tsx` — wire tracker ref across SSE frames, render Iceberg strip and row `ICE` pills.
- **Modify** `apps/web/src/features/flow/liquidity-heatmap-view-model.ts` & `liquidity-heatmap-view-model.test.ts` — build clamped SVG iceberg bands, 5-column table rows, and update strict fixture literals.
- **Modify** `apps/web/src/components/portal/flow/flow-liquidity-heatmap-panel.tsx` — add `Icebergs: On/Off` toggle, SVG iceberg layer, and Detected Icebergs table.
- **Modify** `apps/web/src/lab/fixtures/flow.ts` — enrich ES/NQ lab fixtures with `intact`, `break_risk`, and `exhausted` iceberg levels.
- **Modify** web tests (`live-dom-view-model.test.ts`, `flow-live-dom-panel.test.tsx`, `flow-liquidity-heatmap-panel.test.tsx`, `view-model.test.ts`, `apps/web/src/status-language.test.ts`, `packages/api/src/status-language.test.ts`).

---

## 6. Verification and Rollback Plan

1. **Unit, contract, and property tests (100% coverage on every new and touched file):**
   - `flow-iceberg-rules.test.ts`: survival invariants ($S(f \mid f) = 1$, monotonicity in $s$ and $H$, upper-tail $z > 6$ stability without underflow/`NaN`, finite `estimatedRemaining`), composite exhaustion monotonicity in $(\lambda_t, \text{OFI}_t, \rho_t)$, zone boundary tests (`0.2499`, `0.25`, `0.50`, `0.5001`), all 6 CKS OFI branches + non-normal book guard, stacking vs replenishment separation, spoof/pull drop, live DOM reset predicate (`since`, `windowSeconds`, gap `> 10 s`), locked-book badge tie-breaker, rollover contract partition, 1 s VWAP attribution guard, `large_trades` honest `[]`, and collector event deduplication/caps.
   - **Mutation testing (`skill://mutation-tested-properties`):** inject at least 3 deliberate mutants into `flow-iceberg-rules.ts` (ratio boundary flip, zone cutoff flip, replenishment sign flip), prove each fails `vitest`, revert cleanly, and record killed mutants in evidence.
   - Run `bun run openapi:check`, `packages/api/src/status-language.test.ts`, and `apps/web/src/status-language.test.ts`.
2. **Real/historical data and headless Chrome verification:**
   - Verify `detectHeatmapIcebergs` on realistic ES/NQ book+tape sequences and render `/lab/flow` in headless Chrome (dark mode, scrolled to top) at `1440 px` and `375 px` (labeled `MOCK`), saving screenshots as evidence. Never use JEV on Vertex pages.
3. **Repository gates & review:**
   - `bun run verify:prepush`, per-file 100% coverage check, EGM drift report, fresh-context code review of the full diff at exact HEAD, PR with `pr-visual` dark before/after graphic and `Card: vertex-iceberg-detection`, CI green, and merge via `scripts/merge-pr`.
4. **Rollback:** Pure additive code with zero DB migrations and zero QuantVPS `vertex-history` changes; revert the single merge commit to roll back completely.
