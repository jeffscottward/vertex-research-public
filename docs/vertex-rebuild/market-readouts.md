# Seasonal and volatility readouts (/markets)

Updated: 2026-12-14. Research only. The card "Seasonal and volatility readouts" on `/markets` shows
five readouts from data Vertex already stores. Each row has one state, the date of its data, a
stale note when the data lags, and the evidence grade of its historical check. Nothing here
creates, sizes or routes an order. Ideas: Michael Silva (@figuringoutmoney) #5, #23, #24, #25, #27.
Design and review decisions: [designs/markets-readouts/design.md](designs/markets-readouts/design.md).

## API

`marketReadouts.get` (`GET /market-readouts`, empty input). Operators, agent viewers and read API
keys may call it. Code: rules in `packages/api/src/market-readouts.ts`, handler in
`packages/api/src/server/market-readouts.ts`, contract in
`packages/api/src/contracts/market-readouts.ts`, card in
`apps/web/src/components/portal/market-readouts-card.tsx`.

Inputs: one read of the stored daily series `VXN`, `QQQ` and `SPY` (four years) and the SPY row of
the newest `markets.json` gamma section. A failed read makes only the readouts that need it
`unavailable`, with a fixed reason.

## Readouts

| # | Readout | States | Rule | Grade |
| --- | --- | --- | --- | --- |
| 5 | QQQ implied / realized volatility | `below_threshold`, `at_or_above` | VXN / QQQ 21-day realized volatility vs 0.65 | not supported |
| 23 | Santa Claus rally (SPY) | `upcoming`, `open`, `closed` (`rally`, `no_rally`) | close before the last 5 December sessions to the 2nd January session | strong |
| 24 | Post-midterm window (SPY) | `active`, `inactive` | 30 September of a midterm year to 30 June of the next year | weak |
| 25 | Nasdaq-100 10% corrections (QQQ) | `three_or_more`, `fewer_than_three` | 10% zigzag tops confirmed this year | descriptive |
| 27 | SPY 5-day MA slope + gamma flip | `rising`, `falling`, `flat` | SMA5 now vs one session before; SPY spot vs flip beside it | not tested |

Every readout can also be `unavailable`. `stale` is true when the newest close is older than the
previous NYSE session before today. "A missing Santa Claus rally is a warning" is graded
separately (not supported) and shown under a `no_rally` result.

Grades come from the historical check research/backtests/fom-signals/README.md (run of
2026-12-14, card `vertex-figuringoutmoney-gap-analysis`). When that study is rerun, update
`MARKET_READOUT_GRADES_AS_OF` in `packages/api/src/contracts/market-readouts.ts` and the grade
literals in `packages/api/src/market-readouts.ts`.

## Limits

- SPY stands in for the S&P 500 and QQQ for the Nasdaq-100. SPY's price drops on its ex-dividend
  dates, so a Sep 30-Jun 30 return can differ from ^GSPC by about 0.3-0.4%.
- The readouts are as fresh as the stored series. The OpenBB tick writes them after the close.
