# KB Decision Record — Leveraged ETF Spread Collector Cboe 403 Fallback

![Before and after flow, verified Yahoo vs Nasdaq band open-interest parity (7 of 7 exact match), and NYSE session pacing timeline.](plan-overview.png)

- **Card:** `vertex-leveraged-etf-spreads-cboe-403`
- **Date:** 2026-12-01
- **Host:** `omarchy-rig`
- **Scope:** Research data only. This change touches no order, execution, arming, or risk path, and adds no paid source or new cost.

## Method Question

When Cboe's free delayed option-chain endpoint (`cdn.cboe.com`) returns HTTP 403 (Cloudflare), is falling back to Yahoo Finance (`yfinance==0.2.66`) for both candidate discovery (expiry listing and ±10% band open interest) and intraday spread quotes — while keeping Cboe primary whenever available and marking provenance explicitly — methodologically sound for completing the 10-session leveraged ETF option gate v2 review? Should a fallback-only run that passes all fallback checks be marked complete (with `chainSource: "yahoo"` and `cboeControlError` recorded), or incomplete?

## Consultation Pathway (Standing Trading-Research Rule, Owner 2026-11-14)

1. **kb-chat agents at `127.0.0.1:8787`** — one neutral question each (options, quant, macro), no account data (saved in `kb-answers.md`):
   - `kb-inthemoneyadam-3d362f21c3bd` (options) — error: `"The model usage limit has been reached. Try again after your access resets. No fallback was attempted."`
   - `kb-quantfinancetogo-bdac178174f6` (quant) — same usage-limit error.
   - `kb-kobeissi-letter-f0cc2f88e7ca` (macro) — same usage-limit error.
2. **`~/Github/knowledge-bases/trading/_master-rules/rules.jsonl`** — read directly (the second named source in the standing rule). Relevant verbatim rules:

| Rule ID | Statement (verbatim) | Bearing on the decision |
| --- | --- | --- |
| `inthemoneyadam:risk:5` | "Trade only options with open interest above about 1,000, good volume and a tight bid-ask spread, including at deeper strikes." | Preserves the 1,000-contract band open-interest threshold and tight bid-ask requirement across both primary and fallback sources. |
| `damien-wursten:risk:26` | "Cross-check fundamental data across multiple sources; production figures are often delayed or revised and can mislead short-term forecasts." | Supports explicit provenance marking and cross-checking Yahoo band open interest against a second independent feed (Nasdaq API: 7 of 7 exact contract match on 2026-12-01). |
| `worldclassedge:wisdom:1` | "Validate that your data is real executed-order data (not CFD tick data) before trusting any model." | Yahoo aggregates exchange-listed OCC option contracts with standard OCC roots, real exchange open interest, and `regularMarketTime` timestamps; adjusted non-standard OCC roots are filtered out identically to Cboe. |
| `kish-quant-video-list:wisdom:66` | "Model transaction costs using bid/ask quotes and order book size, not a flat assumption." | Keeps actual two-sided bid/ask spread measurement rather than falling back to flat estimates during the Cboe outage. |
| `trading-verrillo-aleks:indicator:8` | "Pick GEX data by product: CBOE-tagged data has real signs but covers only SPX and VIX; consolidated multi-exchange data covers QQQ, NDX and stocks but with assumed signs and more noise." | Reinforces keeping Cboe primary whenever available and marking consolidated/aggregated fallback data explicitly so readers never mistake fallback provenance for primary Cboe provenance. |
| `inthemoneyadam:entry:5` | "Prefer monthly expirations over weeklies for better option liquidity." | Confirms the existing Stage 2 separation of monthly vs weekly labels stays unchanged; fallback preserves both expiry types cleanly. |

## Empirical Cross-Check (2026-12-01, `omarchy-rig`)

Measured band open interest (±10% of spot, standard OCC contracts only) on 7 leveraged ETFs across Yahoo (`yfinance==0.2.66`) and Nasdaq (`api.nasdaq.com/api/quote/<SYM>/option-chain?assetclass=etf`):

| Symbol | Expiry | Spot | Yahoo Band OI | Nasdaq Band OI | Delta |
| --- | --- | ---: | ---: | ---: | ---: |
| `TQQQ` | `2026-12-04` | 53.13 | 56,813 | 56,813 | 0 |
| `SQQQ` | `2026-12-04` | 41.87 | 15,801 | 15,801 | 0 |
| `NVDL` | `2026-12-04` | 14.90 | 15,452 | 15,452 | 0 |
| `BOIL` | `2026-12-04` | 17.26 | 5,808 | 5,808 | 0 |
| `AAPU` | `2026-12-18` | 48.14 | 2,090 | 2,090 | 0 |
| `MSTX` | `2026-12-04` | 4.78 | 667 | 667 | 0 |
| `MRAL` | `2026-12-18` | 8.64 | 25 | 25 | 0 |

Nasdaq returned `asOf: null` and date-only `lastTrade` strings, whereas Yahoo returned epoch-second `regularMarketTime` and per-contract `lastTradeDate` using the already-pinned `yfinance==0.2.66` client.

## Decision

1. **Keep Cboe primary; activate Yahoo Finance (`yfinance==0.2.66`) fallback only when the Cboe SPY control check fails.** Do not bypass Cloudflare or add browser impersonation or proxies (consistent with the rig rule in `vertex-openbb-option-iv-fallback`).
2. **Use Yahoo for both candidate discovery (expiry listing + standard-OCC ±10% band open interest) and spread quotes during fallback runs**, reusing the already-fetched Yahoo chain for candidates so each candidate is fetched once per run instead of twice.
3. **Mark provenance explicitly across all layers (`run.json`, `gate-v2.json`, `gate-v2.md`):**
   - `run.json` records `"chainSource": "cboe" | "yahoo"` and `"cboeControlError": "<error>" | null`.
   - `complete` is `true` when the active source finishes within its failure threshold (<= 20%), rate-limit guard, market-check guard, and time budget; any fallback failure still marks `complete: false` with explicit `incompleteReasons`.
   - `gate-v2.json` and `gate-v2.md` report runs by `chainSource` and carry `"source"` on `facts` so the 10-session review explicitly distinguishes Cboe-backed sessions (sessions 1–4) from Yahoo-fallback sessions (sessions 5–10) and notes the absence of Cboe dual-source cross-checks on fallback sessions.
4. **Do not add Nasdaq as a third runtime host.** Nasdaq lacks intraday quote timestamps (`asOf: null`), adds another external scraping dependency, and gave identical band open interest (0 contract difference across 7 funds).

## Pathway to Proving the Strategy (Gate Checks and Missing Evidence)

- **Gate checks met by this change:** Unit tests for `spread_reads.py`, `spread_gate.py`, and `gate_v2.py` (primary Cboe mode unchanged, Yahoo fallback mode, backward compatibility with existing store runs, rate-limit/time-budget/error handling); one live `--outside-session` collector smoke test into a temporary store; full repo `verify:prepush` and hosted GitHub CI green on the PR head; updated runner worktree on `omarchy-rig`.
- **Evidence still missing before Stage 3:** 6 more complete NYSE trading sessions collected in `~/.local/share/vertex/leveraged-etf-spreads` (reaching 10 total sessions), followed by `vertex-leveraged-etf-gate-v2-session-review` (`gate_v2.py` build, `worstReadPct`/`readRangePct` evaluation, and timer decision). This change never authorizes orders, arming, or risk-setting changes.
