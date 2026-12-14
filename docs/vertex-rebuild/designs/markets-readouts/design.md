# /markets seasonal and volatility readouts (design)

Card `vertex-fom-markets-readouts`, 2026-12-14. Source: the @figuringoutmoney gap analysis
(docs/specs/research/figuringoutmoney-gap-analysis.md, signals #5, #23, #24, #25, #27) and its
historical checks (research/backtests/fom-signals/README.md,
services/research/strategies/fom_signals/signals.py). These are pending merge with the
`ws/figuringoutmoney-gaps` branch (card `vertex-figuringoutmoney-gap-analysis`); this document
copies every value it needs, so it does not depend on that merge.

![Before and after](before-after.svg)

## Goal

Show five research readouts on `/markets`, each with one definite state, the date of the data it
used, and the evidence grade of the historical check. The readouts use only data that Vertex
already stores. They are research context. They never create, size or route an order.

## Before and after

| | Before | After |
| --- | --- | --- |
| #5 QQQ IV/HV | VXN and QQQ closes stored; no ratio | VXN / QQQ 21-day realized volatility vs 0.65 |
| #23 Santa Claus rally | research check only | window dates, state (upcoming, open, closed), return |
| #24 Post-midterm window | 12-month cycle study only | state (active, inactive), return since Sep 30 |
| #25 Nasdaq-100 10% corrections | zigzag detector in Python research only | count of 10% corrections this year |
| #27 5-day MA slope + gamma flip | gamma flip shown; no slope | SPY 5-day MA slope next to SPY spot vs flip |

## Data

| Readout | Input | Store |
| --- | --- | --- |
| #5 | `VXN` close, `QQQ` closes | `market_daily_points` via `marketDailySeries.loadSeries` |
| #23, #24 | `SPY` closes (S&P 500 proxy) | same |
| #25 | `QQQ` closes (Nasdaq-100 proxy) | same |
| #27 | `SPY` closes; SPY row of `gex.index` | same; `markets.json` via `fetchMarketContext` |

- One `loadSeries(["VXN", "QQQ", "SPY"], { from })` call, `from` = four calendar years before
  today (New York date). The zigzag needs history before 1 January to know its direction.
- Closes: the `close` column (price return, as the index studies use). SPY and QQQ had no split in
  this range.
- Proxies: SPY stands in for ^GSPC and QQQ for ^NDX. The UI names the proxy.
- No new data system, no external fetch per page view, no Yahoo call.

## Readout rules

All rules are pure functions in `packages/api/src/market-readouts.ts`. `today` is the New York date.

1. **#5 QQQ IV/HV.** Take the newest date where both VXN and QQQ have a close, with at least 22
   QQQ closes up to it. Realized volatility = sample standard deviation of the last 21 log returns
   x sqrt(252) x 100. Ratio = VXN / realized. State `below_threshold` when ratio < 0.65, else
   `at_or_above`. Same formula as `fom_signals.signals.realized_vol`.
2. **#23 Santa Claus rally.** Season year Y = this year in December, else last year. Window, from
   the NYSE calendar (`isNyseTradingDay`): anchor = the session before the last five December
   sessions of Y; end = the second January session of Y+1. For the 2026 season: anchor
   2026-12-23, first window day 2026-12-24, end 2027-01-05. State: `upcoming` while the newest
   SPY close is before the first window day; `open` until the end day (return = newest close /
   anchor close - 1); `closed` after it (return = end close / anchor close - 1, `rally` when above
   0, else `no_rally`).
3. **#24 Post-midterm window.** Midterm years are those with year mod 4 = 2. The window runs from
   30 September of a midterm year to 30 June of the next year. State `active` when the newest SPY
   close (today when there is none) is inside it: return = newest close / close on or before 30
   September - 1. Else `inactive` with the next start date and no return; `inactive` needs no
   close, so it stays `inactive` without data and its reason says why there is no data date.
4. **#25 Nasdaq-100 10% corrections.** 10% zigzag tops on QQQ closes (rule B2 of
   `services/research/strategies/regime_flags/analog.py`: a top is confirmed by a 10% fall from it,
   a new top needs a 10% rise from the low first). Count the tops confirmed in the year of the
   newest close. State `three_or_more` or `fewer_than_three`. List each top date, top close and
   confirmation date. When the first QQQ close is after 31 January of the previous year, the
   state stays valid and the reason says an early top may be missing.
5. **#27 SPY 5-day MA slope + gamma flip.** SMA5 of the newest close and of the session before.
   Slope = SMA5 now / SMA5 before - 1. Direction `rising` (> 0), `falling` (< 0) or `flat`. Next to
   it: SPY spot, flip and spot vs flip from the newest `markets.json` (`above`, `below`, `at`, or
   null with a reason). No combined signal: the claim has no historical check yet.

A readout is `unavailable` with a reason when its closes are missing or too short, except an
`inactive` #24 (reason only) and #25, which counts what history it has and notes the limit in
`reason`. #27 stays valid when `markets.json` is missing; `gammaFlip.reason` says why. A store
fault replaces every non-null top-level reason with the fault reason. `stale` is
true when its newest close is older than `previousNyseTradingDay(today)` (`nyse-calendar.ts`): the
inputs are daily closes, so freshness is counted in sessions, not seconds. #23 and #24 decide their
state from the newest close (the data clock); a lagging feed shows its own date and `stale`.

Decisions from the goldfish review (2026-12-14):

- #5 uses QQQ's own last 21 sessions (`realizedVol` of `@darkfactory/academy`, x 100), not QQQ
  aligned to VXN dates; a zero realized volatility or a non-positive close in the window is
  `unavailable`.
- #23: the end day counts as `closed`; a missing anchor or end close is `unavailable`. From
  February to November the card shows last season's closed result. `warningGrade` carries the
  separate grade of "a missing rally is a warning" (not supported).
- #24: both 30 September and 30 June are inside the window; the anchor close may lie at most 7
  days before 30 September (as `fom_signals.anchor`).
- #27: SMA5 from `simpleMovingAverage`, at least 6 closes; `flat` when |slope| < 0.01%. Spot vs
  flip reuses `normalizeSpotVsFlip`; the markets.json `stale` flag is passed through; reasons:
  not configured, read failed, no gamma section, no SPY row, spot or flip missing.
- Grades are literals in each readout function of `packages/api/src/market-readouts.ts`; the run
  date is `MARKET_READOUT_GRADES_AS_OF` in `packages/api/src/contracts/market-readouts.ts`. The
  output carries it as `gradesAsOf` and the card shows it.
- Why show #5 and #27 at all: #5 answers "are options pricing QQQ risk below what is realized?",
  which is volatility context even though its timing claim failed; #27 answers "is the short trend
  with or against dealer gamma?". The card shows each grade next to the state, so a not-supported
  or not-tested readout is not read as a signal. Both are in the card's scope as filed.

## Evidence grades (from research/backtests/fom-signals/README.md, run of 2026-12-14)

| # | Grade | Events | Holm p | Note |
| --- | --- | --- | --- | --- |
| 5 | not supported | 12 | 1.000 | direction mixed |
| 23 | strong | 56 | 0.002 | 73.2% of windows positive |
| 23 (missing rally as a warning) | not supported | 14 | 1.000 | contradicted; shown as `warningGrade` |
| 24 | weak | 19 | 0.004 | fewer than 20 events |
| 25 | descriptive | 11 years | no test | next-year outcome bimodal |
| 27 | not tested | - | - | no historical check yet |

## Interface

- Contract `packages/api/src/contracts/market-readouts.ts` (the output schema; field names and
  enums live there): `marketReadouts.get`, `GET /market-readouts`, empty input. Errors: `UNAUTHORIZED`, `FORBIDDEN`. Storage faults do not throw:
  each readout becomes `unavailable` with a fixed reason (no raw upstream text).
- Server `packages/api/src/server/market-readouts.ts`: `requireOperator`; added to
  `AGENT_API_KEY_READ_PROCEDURES` (`server/operator-access.ts`); agent viewers get it as a GET route.
  No cache: one indexed read of about 3,000 rows per page view (as `marketRegime.get`).
- A separate procedure from `marketRegime.get` on purpose: these are research readouts with
  evidence grades, not regime pillars, and they must not feed the regime classification.
- Web `apps/web/src/components/portal/market-readouts-card.tsx`: one card after the Breadth-90
  card in the `belowHeader` slot of `/markets`, loaded once through the oRPC client (no periodic
  refresh: daily data), with loading, "Operator access required." (FORBIDDEN) and error-with-retry
  states. Five rows, each with state text, numbers (2 decimals; returns as signed percent), data
  date, stale note and grade. Footer: "Research readouts only. Not a trade signal."

## Non-goals

No alerts, no stored history of the readouts, no combined signal, no order or sizing input.

## Alternatives

- Compute in Python (`fom_signals`) and publish a file: rejected; the app reads no JSON data files
  (AGENTS rule 13) and a second runtime path would need its own collector and deploy.
- ^GSPC/^NDX from Yahoo on each request: rejected; Vertex does not store them, and a page view
  should not depend on an outside rate limit. Stored SPY/QQQ are close proxies (see Risks).
- A `readouts` block in `marketRegime.get`: rejected; it would mix graded research readouts into
  the regime classification payload.

## Files

Create:

- `packages/api/src/contracts/market-readouts.ts` (output schema, constants)
- `packages/api/src/market-readouts.ts` and `packages/api/src/market-readouts.test.ts`
- `packages/api/src/server/market-readouts.ts` and `packages/api/src/market-readouts-server.test.ts`
- `apps/web/src/components/portal/market-readouts-card.tsx` and its `.test.tsx`
- `docs/vertex-rebuild/market-readouts.md`

Modify:

- `packages/api/src/contract.ts`, `packages/api/src/index.ts`, `packages/api/src/server/router.ts`
- `packages/api/src/server/operator-access.ts` (`AGENT_API_KEY_READ_PROCEDURES`) and
  `packages/api/src/server/handler.ts` (API key allowlist), with `agent-viewer.test.ts` and
  `agent-api-keys.test.ts`
- `packages/api/src/market-regime-rules.ts` (export `normalizeSpotVsFlip`)
- `packages/api/openapi.json` (generated)
- `apps/web/src/app/(portal)/markets/page.tsx` and `route-files.test.tsx`
- `CHANGELOG.md`

## Risks

- SPY/QQQ proxies differ slightly from the indices: SPY's price drops on its ex-dividend dates,
  about three in a Sep 30-Jun 30 window, so the gap to ^GSPC can reach about 0.3-0.4%. The UI
  names the proxy.
- The stored series may lag (collector outage). `stale` and the data date make this visible.
- A zigzag started four years back could differ from one started in 1985. Checked on the study's
  data (Yahoo, to 2026-12-11; not committed, provider terms): for every year 2003-2026 the count
  from a four-year start equals the full-history count, on both ^NDX and QQQ, and 2026 has three
  tops on both.
- Hosts: the Vertex web app only. No order,
  execution, arming or risk path is touched.
