# Leveraged ETF option gate version 2: 10-session rule review and KB decision record

![10-session monthly vs weekly spreads, Rule A/B/C counterfactual pass counts across 5 two-day blocks, intraday spread range stability, and 8-KB votes with the 2027-01-05 bounded cutoff.](leveraged-etf-option-gate-v2-session-review.png)

- **Status:** Decided after 10 complete NYSE sessions and 8-KB consultation (card `vertex-leveraged-etf-gate-v2-session-review`)
- **Date:** 2026-12-17 (New York close)
- **Host:** `omarchy-rig`
- **Scope:** Research only. This review places no order, arms no trading engine, changes no risk limit, and modifies no live trading unit.
- **Builds on:** [leveraged-etf-option-gate-v2.md](leveraged-etf-option-gate-v2.md) (stage 1), [leveraged-etf-option-gate-v2-stage2.md](leveraged-etf-option-gate-v2-stage2.md) (stage 2), and [leveraged-etf-spreads-cboe-fallback/plan.md](../../vertex-rebuild/designs/leveraged-etf-spreads-cboe-fallback/plan.md) (PR #546 Yahoo fallback).
- **Artifacts on `omarchy-rig`:** `~/Documents/reports/web/vertex-leveraged-etf-gate-v2/session-review/` (`build-20261217/gate-v2.json`, `build-20261217/gate-v2.md`, `kb-consult/*.json`, `charts.py`, `decision-record.png`).

## Summary of Decisions

All 8 trading knowledge-base agents on `omarchy-rig` (`127.0.0.1:8787`) answered one neutral three-part question under the standing trading-research consultation rule (owner decision 2026-11-14, owner Discord message (private)).

| ID | Question | Decision | KB Votes | Code / Operation Action |
| --- | --- | --- | --- | --- |
| Q1 | Session aggregation rule (deferred Stage 2 Q2) | **A:** Keep median of `>= 2` counted reads `<= 4.0%`, keep diagnostics (`worstReadPct`, `readRangePct`, `medianWidthUsd`), keep cheap-band flag | 8 of 8 | No rule change in `spread_gate.py` or `gate_v2.py` |
| Q2 | Holiday-week weekly expiry split | **A:** Keep two expiry types (`monthly`, `weekly`); record caveat that all 4 collected weekly sessions were holiday weeks; leave holiday status derivable from `(day, expiry)` | 8 of 8 | No schema or expiry-type change |
| Q3 | Collector timer fate and Stage 3 Postgres | **B:** Keep `vertex-leveraged-etf-spreads.timer` running through `2027-01-05` (11 more NYSE sessions) to capture 1 ordinary weekly cycle (`2027-01-08`), then stop automatically unless a reader exists; keep Stage 3 Postgres parked | 7 of 8 (`A`: 1) | Add optional `LEVERAGED_ETF_SPREADS_STOP_AFTER` guard to wrapper and set `2027-01-05` on `omarchy-rig` |

## 10-Session Empirical Dataset (`build-20261217`)

Build command: `gate_v2.py --store ~/.local/share/vertex/leveraged-etf-spreads --universe ~/.local/share/vertex/leveraged-etf-spreads-universe.json --as-of 2026-12-17`.

- **Universe:** 793 funds total; 458 with listed options (`leveraged-etf-spreads-universe.json`, generated `2026-11-12`, 35 days old).
- **Runs in 25-session lookback (`2026-11-12`..`2026-12-17`):** 69 runs used (`cboe`: 51, `yahoo`: 18), 0 skipped.
  - **10 complete NYSE sessions (30 complete runs):**
    - Sessions 1–2 (`2026-11-16`, `2026-11-17`): monthly expiry `2026-11-20` (Cboe primary + Yahoo candidate reads).
    - Sessions 3–4 (`2026-11-18`, `2026-11-19`): holiday weekly expiry `2026-11-27` (Thanksgiving week; Cboe primary + Yahoo candidate reads).
    - Sessions 5–8 (`2026-12-10`, `2026-12-11`, `2026-12-14`, `2026-12-15`): monthly expiry `2026-12-18` (Triple Witching; Yahoo fallback after PR #546 and env fix).
    - Sessions 9–10 (`2026-12-16`, `2026-12-17`): holiday weekly expiry `2026-12-24` (Christmas week; Yahoo fallback).
  - **13 incomplete sessions (39 failed runs, `2026-11-20`..`2026-12-09`):** Cboe returned Cloudflare HTTP 403 (`cboe-control-failed`). Because this outage spanned the non-holiday weekly blocks, zero ordinary (non-holiday) weekly sessions exist in the store yet.
- **Judged fund-sessions:** 472 total across 98 unique funds (`monthly`: 395 across 98 funds; `weekly`: 77 across 25 funds; source `cboe`: 48, `yahoo`: 424).
  - Outcomes: `inside-limit` 24, `spread-above-maximum` 436, `too-few-two-sided-quotes` 11, `no-two-sided-quote` 1.
- **Current type labels (`--as-of 2026-12-17`):**
  - `monthly`: `pass` 2 (`SOXL`, `TQQQ`), `fail` 786, `spread-not-measured` 5 (`no-recent-chain` 3, `fewer-than-2-judged-sessions` 2); `cheapBand` 2 (`NVDL`, `TSLL`).
  - `weekly`: `pass` 1 (`SOXL`), `fail` 787, `spread-not-measured` 5 (`no-recent-chain` 3, `fewer-than-2-judged-sessions` 2); `cheapBand` 2 (`NVDL`, `TSLL`).

### Session-by-Session Summary

| Session Day | Expiry | Type | Source | Judged | Med Half-Spread | Med Range | Med Width | Rule A Pass | Rule B Pass (`>=3`) | Rule C Pass (`worst<=4%`) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| `2026-11-16` | `2026-11-20` | monthly | Cboe+Yahoo | 72 | 15.82% | 3.98 pp | $0.362 | NVDL, SOXL, TQQQ, TSLL | NVDL, SOXL, TQQQ, TSLL | NVDL, SOXL, TQQQ |
| `2026-11-17` | `2026-11-20` | monthly | Cboe+Yahoo | 73 | 19.34% | 4.93 pp | $0.450 | NVDL, SOXL, TQQQ, TSLL | NVDL, SOXL, TQQQ, TSLL | NVDL, SOXL, TQQQ |
| `2026-11-18` | `2026-11-27` | weekly* | Cboe+Yahoo | 20 | 15.55% | 3.17 pp | $0.438 | TSLL | TSLL | none |
| `2026-11-19` | `2026-11-27` | weekly* | Cboe+Yahoo | 23 | 17.73% | 4.73 pp | $0.490 | none | none | none |
| `2026-12-10` | `2026-12-18` | monthly | Yahoo | 65 | 17.33% | 5.12 pp | $0.500 | SOXL, TQQQ | SOXL, TQQQ | TQQQ |
| `2026-12-11` | `2026-12-18` | monthly | Yahoo | 60 | 16.07% | 5.20 pp | $0.425 | NVDL, SOXL, SQQQ, TQQQ | NVDL, SOXL, SQQQ, TQQQ | SOXL, SQQQ |
| `2026-12-14` | `2026-12-18` | monthly | Yahoo | 62 | 18.49% | 6.71 pp | $0.450 | NVDL, SOXL, TQQQ, TSLL | NVDL, SOXL, TQQQ, TSLL | SOXL, TQQQ |
| `2026-12-15` | `2026-12-18` | monthly | Yahoo | 63 | 19.71% | 5.38 pp | $0.400 | SOXL, TQQQ | SOXL, TQQQ | SOXL, TQQQ |
| `2026-12-16` | `2026-12-24` | weekly* | Yahoo | 15 | 11.81% | 4.04 pp | $0.275 | SOXL | SOXL | none |
| `2026-12-17` | `2026-12-24` | weekly* | Yahoo | 19 | 10.08% | 4.21 pp | $0.140 | SOXL, TQQQ | SOXL, TQQQ | SOXL, TQQQ |

`weekly*` denotes holiday-week expiries (`2026-11-27` Thanksgiving, `2026-12-24` Christmas). `2026-12-10` includes 1 `no-two-sided-quote` session (`SPXL`).

### Why Rule A Beat Rules B and C

1. **Rule B (`minReadsPerSession = 3`) adds brittleness for zero benefit:**
   - Across all 472 judged fund-sessions, 440 (93.2%) had 3 counted reads and 32 (6.8%) had 2 reads.
   - Across all 24 `inside-limit` (`<= 4.0%`) fund-sessions, **24 of 24 (100%)** had 3 counted reads.
   - Raising the minimum from 2 to 3 produces **0 pass/fail changes** on any day or 2-day block, while shifting 2 illiquid failing funds (`PTIR`, `YCL`) from `fail` to `spread-not-measured` (`fewer-than-2-judged-sessions` increases from 2 to 4 on monthly; `BITX` keeps 2 judged sessions via its 3 counted Yahoo reads on `2026-11-17`).
2. **Rule C (`worstReadPct <= 4.0%`) over-penalizes single-snapshot noise:**
   - Across all 460 judged sessions with spreads (`472` judged minus `11 too-few-two-sided-quotes` and `1 no-two-sided-quote`), `readRangePct` has median 4.84 pp (p90 13.20 pp). That dispersion comes from illiquid `> 8%` names.
   - Among `inside-limit` (`<= 4.0%`) sessions (`n = 24`), `readRangePct` has median **0.71 pp** (p90 2.74 pp) and `worstReadPct - valuePct` has median **0.24 pp** (p90 1.72 pp).
   - Switching to `worstReadPct <= 4.0%` flips **9 of 24 (37.5%)** `inside-limit` sessions to `fail`:
     - `SOXL` `2026-12-10` monthly (`med = 3.85%`, `worst = 4.01%`, range 0.24 pp — fails by 1 bp)
     - `SOXL` `2026-12-16` weekly (`med = 3.83%`, `worst = 4.34%` — reduces weekly passes as of `2026-12-17` from 1 to 0)
     - `TQQQ` `2026-12-11` monthly (`med = 2.69%`, `worst = 4.55%` — leaves Dec early monthly `12-10..11` with 0 passes)
     - `TSLL` (`11-16`, `11-17`, `11-18`, `12-14`) and `NVDL` (`12-11`, `12-14`)
3. **Monthly vs weekly separation remains confirmed:**
   - Across the 25 funds judged on both expiry types, weekly half-spreads were wider on **19 of 25 funds** (median ratio **1.32x**; `SOXL` 2.43x, `SQQQ` 1.89x, `NVDL` 1.78x, `TQQQ` 1.73x, `TSLL` 1.23x).
   - Cheap-band funds (`TSLL` mid `$0.38`–`$0.61`, width `$0.030`–`$0.052`; `NVDL` Dec mid `$0.50`–`$0.86`, width `$0.040`–`$0.095`) fail `> 4%` due to tick discretization on sub-dollar contracts and stay flagged with `inCheapBand: true`.

## Active Vertex Market Notes (Context Inputs)

Read via `vertex-market-note list` on `2026-12-17` (17 active notes; research context only — no note sets a gate, cap, or size). Three notes provide market-structure context for the December sessions:

- **`2026-12-12` Triple Witching (`2026-12-18`) volatility flush and OpEx positioning reset** (`stance: neutral`, `confidence: medium`; verification: 1 supported, 0 contradicted, 0 cannot check, 2 unverified — not fully checked). Relevant because sessions 5–8 (`2026-12-10`..`15`) measured the `2026-12-18` quarterly Triple Witching monthly chain.
- **`2026-12-12` FlexTiger 6-signal checklist and year-end liquidity stress** (`stance: risk-off`, `confidence: medium`; verification: 9 supported, 2 contradicted, 1 cannot check, 0 unverified — all claims checked) and **`2026-12-13` Fed hike / AI infrastructure risk-off** (`stance: risk-off`, `confidence: medium`; verification: 0 supported, 12 unverified — not fully checked). Relevant because elevated December volatility coincided with tighter `SOXL` spreads (`1.78%` monthly median) while sub-dollar `NVDL` mid prices fell from `$1.57`–`$1.66` in November to `$0.50`–`$0.86` in December.

## Trading Knowledge-Base Consultation (`2026-12-17`)

### 1. `kb-chat` Agents (`127.0.0.1:8787`, 8 of 8 Answered)

No trading knowledge base holds direct rules on leveraged-ETF intraday option quote aggregation or collector timers; every agent separated KB citations from its own quantitative reasoning. Full transcripts are saved in `~/Documents/reports/web/vertex-leveraged-etf-gate-v2/session-review/kb-consult/<kb>.json`.

| Knowledge Base Agent | Q1 (Rule) | Q2 (Holiday Split) | Q3 (Timer & Stage 3) | Sources Cited (General Principles) / Notes |
| --- | :---: | :---: | :---: | --- |
| `define-your-risk-instagram` | A | A | B | `normalized/De4151GNHfD.md` (own reasoning for Q1–Q3) |
| `deltatrendtrading` | A | A | B | YouTube `PxPhfgNKbHc` (test on held-out conditions matching real use); own reasoning for Q1–Q3 |
| `inthemoneyadam` | A | A | A | `raw/6sAgqRWTQyQ.md`, `raw/Z52QYuPkWa8.md`; sole A vote on Q3 citing zero readers and Core-7 shared-IP risk |
| `josholdmixon-instagram` | A | A | B | `raw/ig-DcmnIeauWgw.md`; urged hard end-date cutoff and Yahoo rate-limit guard |
| `kobeissi-letter` | A | A | B | `website/sample-mpw-2026-04-04.md` (own reasoning for Q1–Q3) |
| `retired-macro-kb` | A | A | B | `website/emails/2026-06-08-19ea6afb60918a52.md`, FOMC letter `2026-04-27` (fixed-expiry bounded run analogy) |
| `quantfinancetogo` | A | A | B | Instagram `DeCw2yPRF6M` (sample-size variance reduction supports median over single worst draw) |
| `quantstackai` | A | A | B | Instagram `DdupKB0R4kb`, `DestZf5xeyF` (time-window bias lesson; stop immediately on any Yahoo 429 affecting Core-7) |

### 2. Trading Master Rules (`~/Github/knowledge-bases/trading/_master-rules/rules.jsonl`)

- `inthemoneyadam:risk:5`: *"Trade only options with open interest above about 1,000, good volume and a tight bid-ask spread, including at deeper strikes."* (Supports keeping the 1,000-contract band OI floor and 4.0% half-spread ceiling.)
- `inthemoneyadam:entry:5`: *"Prefer monthly expirations over weeklies for better option liquidity."* (Confirmed empirically: weekly half-spreads were wider on 19 of 25 funds, median 1.32x.)
- `kish-quant-video-list:wisdom:66`: *"Model transaction costs using bid/ask quotes and order book size, not a flat assumption."* (Supports preserving measured `valuePct`, `worstReadPct`, and `medianWidthUsd` diagnostics for any future option-pricing reader.)
- `andrea-cimitan:time_filter:1`: *"Around NFP/CPI/FOMC, market makers pull liquidity; expect wide spreads and erratic first-second moves driven by thin books."* (Explains single-snapshot spread spikes such as `TQQQ` 12-11 `4.55%` and supports using the 3-read median over a single worst read.)

## Operational Guardrails and Caveats

1. **Hard automatic cutoff after `2027-01-05`:** `infra/leveraged-etf-spreads/vertex-leveraged-etf-spreads-run` now supports optional `LEVERAGED_ETF_SPREADS_STOP_AFTER` (`YYYY-MM-DD`, inclusive in `America/New_York`). On `omarchy-rig`, `~/.config/vertex/leveraged-etf-spreads.env` sets `LEVERAGED_ETF_SPREADS_STOP_AFTER=2027-01-05`. Starting `2027-01-06`, the wrapper logs a skip line and exits `0` without starting `uv` or contacting Cboe/Yahoo. This captures the `2027-01-08` ordinary weekly cycle (`2026-12-29`..`2027-01-05`) and prevents unbounded background collection.
2. **Core-7 Yahoo IP protection (unchanged Stage 1 rollback trigger):** If `vertex-option-chain.service` fails on any day that a leveraged-ETF spread run sees a Yahoo rate limit (`429` / `yahoo-rate-limited`), disable `vertex-leveraged-etf-spreads.timer` immediately.
3. **Universe file age caveat (35 days):** Renewing `~/.local/share/vertex/leveraged-etf-spreads-universe.json` via `universe.py` is currently blocked by the same Cboe Cloudflare HTTP 403 (`cdn.cboe.com`). Because `spread_reads.py` reads only symbol names and `optionsListed` flags from the universe file, keeping the 2026-11-12 universe (793 funds / 458 optionable) is safe for the 11-session bounded window.
4. **Source provenance caveat:** Sessions 5–10 (`2026-12-10`..`17`) ran under Yahoo fallback (`chainSource: "yahoo"`) with no Cboe dual-source cross-check (sessions 1–4 paired median absolute gap was 1.13 pp, median signed `yahoo - cboe` was `-0.11` pp across 77 paired sessions).
5. **Stage 3 Postgres disposition (`vertex-leveraged-etf-gate-v2-stage3`):** The session-rule review entry criterion is now **met**. Stage 3 remains **parked** because zero code readers of `typeLabels` exist in the repository (the follow-up share test PR #400 passed 0 of 32 rows; `AGENTS.md` Golden Rule 12 forbids speculative Postgres infrastructure).

## Pathway to Proving the Strategy

- **Gate checks met:**
  - 10 complete NYSE sessions (30 complete runs, 472 judged fund-sessions) collected and rebuilt offline with `gate_v2.py --as-of 2026-12-17`.
  - Stage 2 rule (`median <= 4.0%`, `>= 2` reads, two expiry types, diagnostics and cheap band) validated unanimously (`8/8` KBs) with zero rule churn required.
  - Bounded ordinary-weekly extension (`2027-01-05`) enforced in code (`LEVERAGED_ETF_SPREADS_STOP_AFTER`) and unit-tested (`infra/leveraged-etf-spreads/units.test.ts`).
- **Evidence still missing before live or Postgres promotion:**
  - One ordinary (non-holiday) weekly cycle (`2027-01-08`, traded `2026-12-29`..`2027-01-05`) to confirm weekly pass rates outside Thanksgiving/Christmas weeks.
  - A real research or portal reader of `typeLabels` (for example, a passing leveraged-ETF signal study charging measured half-spread and dollar width instead of a flat 4% assumption) before starting Stage 3 Postgres storage.
  - Owner authorization for any live trading use. This record is research input only and authorizes no order, arming, or risk change.
