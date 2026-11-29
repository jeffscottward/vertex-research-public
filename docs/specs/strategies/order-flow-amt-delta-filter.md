# Order flow / AMT auction rules with a true-delta confirmation filter: pre-registered study

Status: research only. No live or paper orders. No broker changes. NautilusTrader stays disarmed. This study is the
pre-registered follow-up to [order-flow-amt-auction.md](order-flow-amt-auction.md) (card
`vertex-orderflow-amt-strategy`, 2026-11-16; follow-up card `vertex-orderflow-delta-filter`). Everything above the
"Results" heading is frozen by `SPEC_SHA256` in
`services/research/strategies/order_flow_amt/delta_filter.py`. The study runner refuses to run when that part or the
frozen part of the parent spec (`rules.SPEC_SHA256`) changes. No streaming ES or NQ delta data were inspected before
this freeze.

## Question

The parent study tested Auction Market Theory (AMT) rules A (failed auction) and C (acceptance) on 5-minute SPY and
QQQ bars over 2007-2026 without true order flow and found no edge in either rule. This follow-up tests whether
requiring true futures order-flow delta confirmation (`ES` for `SPY`, `NQ` for `QQQ`) from the streamed tape improves
rule A or rule C enough to justify a full out-of-sample confirmation study.

## Trigger and zero-peeking gate

- Stream start: `2026-11-20` (`strategies.flow_control.stability.FIRST_STREAMED_DAY`), the first full NYSE regular
  session after PR #328 (`vertex-history` 1.5.0 and migration `0083`) deployed on `2026-11-19 22:49 ET`. Earlier
  `flow_minutes` rows (sampled ticks) are excluded.
- Covered minute: a one-minute `flow_minutes` row inside regular trading hours (`09:30` to `15:59` America/New_York,
  390 minutes per full session) with `covered_seconds >= 55` (`strategies.flow_control.control.FUTURES_RULES`).
- Qualifying streamed session (`strategies.flow_control.stability.classify_session_day`):
  - Session date is on or after `2026-11-20`.
  - Not an NYSE closed day (`imom.data.is_closed`).
  - Not an NYSE early-close day (`imom.data.is_early_close`).
  - Both `ES` and `NQ` have at least `370` covered regular-session minutes (`MIN_STREAMED_COVERED_MINUTES`, 94.9% of
    the 390 regular-session minutes).
- Minimum qualifying sessions: `60` (`MIN_SESSIONS = 60`).
- Zero peeking: when fewer than `60` qualifying streamed sessions exist, the runner prints only session readiness
  counts (qualifying days, disqualified reasons, remaining count, earliest ready date) and exits with code `3`
  (`EXIT_TIME_GATED`). It computes no trades, no profit and loss, and no delta-agreement counts. CLI flags may raise
  the session or coverage floor; lowering either floor below `60` sessions or `370` covered minutes exits with code
  `2` and writes nothing.

## Data and underlying rules

- Underlying rules: unchanged from [order-flow-amt-auction.md](order-flow-amt-auction.md) (`rules.SPEC_SHA256`).
  Rule A (failed auction) and rule C (acceptance) run on 5-minute regular-session `SPY` and `QQQ` bars (`78` bars per
  full session) with prior-session volume profiles, ex-dividend exclusions, next-bar-open fills, structural stops and
  targets, and a `15:45` New York time exit.
- Costs and notional: `$100,000` notional per trade; base costs `1.0` basis point per side plus `$0.0035` per share
  per side (`study.trade_net`); stress costs `2.0x`.
- Bar completeness check: every qualifying streamed session must have a complete `78`-bar regular session for both
  `SPY` and `QQQ`. Its immediately preceding NYSE trading day (`rules.previous_trading_day`) must also have a complete
  `78`-bar session unless that preceding day is an NYSE early close (on a day after an early close, the parent rules
  intentionally skip trading). Missing bars abort the run with exit code `2` so IBKR or Yahoo 5-minute bars are
  refreshed first rather than silently dropping sessions.
- Option forms and NautilusTrader replay are omitted from this screen. Underlying net after costs is the parent
  study's first gate (and failed on both rules without delta), and the filtered trades use the exact fill model
  already verified against NautilusTrader in the parent study.

## Delta confirmation filter

- Source map: `SPY -> ES`, `QQQ -> NQ`.
- Pre-signal window: for a signal closing on 5-minute bar `k` (`k` in `0..65`, closing at `09:30 + 5 * (k + 1)` New
  York), take the mapped futures symbol's one-minute rows in `[max(09:30, close - 30 min), close)`. The window length
  is `W = min(30, 5 * (k + 1))` minutes (`5` minutes at `09:35`, `30` minutes from `10:00` onward). Clipping at
  `09:30` keeps regular-session signals independent of overnight futures flow.
- Window coverage gate: at least `ceil(0.90 * W)` minutes in the window must be covered (`covered_seconds >= 55`).
  - Signals below that window coverage bar are marked `unmeasured` and excluded from both arms (their count is
    reported).
  - For each measured signal, `delta` is the sum of `flow_minutes.delta` over the covered minutes in the window.
- Arms:
  - `kept` (confirmed): `delta != 0` and `(delta > 0) == (trade.side > 0)`.
  - `dropped` (unconfirmed): `delta == 0` or `(delta > 0) != (trade.side > 0)`.

## Comparison and multiple testing

- Pooling: `SPY` and `QQQ` measured trades are pooled per rule (`A`, `C`) across the qualifying streamed sessions.
  Per-symbol summaries (`SPY` and `QQQ`) are reported for inspection and are not separate trials.
- Test statistic: `lift = mean(kept base net USD) - mean(dropped base net USD)`.
- One-sided permutation test (`H1: mean(kept) > mean(dropped)`): `20,000` random partitions of the rule's measured
  base-cost trade nets preserving arm sizes `(len(kept), len(dropped))`, deterministic seed `20261128`, with
  `p = (1 + count(perm_lift >= obs_lift - 1e-12)) / (1 + 20,000)`.
- Scheduled looks: up to `3` checkpoints (`60`, `120`, `180` qualifying streamed sessions). If a rule is
  `needs-more-data` at `60`, the unchanged study may rerun at `120` and `180`. Across `2` rules and `3` looks
  (`N = 6` total tests), the Bonferroni significance bar is `alpha = 0.05 / 6` (`0.008333...`).

## Pass/fail rule

Per rule (`A` and `C`), in this order:

1. `needs-more-data`: fewer than `60` qualifying streamed sessions, fewer than `30` `kept` trades, or fewer than `30`
   `dropped` trades.
2. `no-edge`: `kept` base-cost net USD `<= 0` or `kept` stress-cost (`2x`) net USD `<= 0`.
3. `no-edge`: permutation `p` is missing or `p >= 0.05 / 6`.
4. `promising`: otherwise.

`promising` is not `edge`: a 60-to-180-session screen cannot meet the parent spec's `100` out-of-sample trade,
deflated Sharpe, 0DTE option, and NautilusTrader replay bars. A `promising` verdict authorizes only a follow-up
out-of-sample confirmation study; no verdict gives trading authority.

Overall study verdict: `promising` when at least one rule is `promising`, `needs-more-data` when both rules are
`needs-more-data`, else `no-edge`.

## Library row update

The library row `strategies.slug = 'order-flow-amt-auction'` (migration `0080`) stays unchanged until an actual
`>= 60`-session run completes. When that run completes, a new migration updates that row by slug with the empirical
delta-filter result (`promising` keeps the row research-only pending confirmation; `no-edge` records that true delta
did not rescue either AMT rule; `needs-more-data` records the counts and waits for the `120`-session checkpoint).

## Code and tests

- Module: `services/research/strategies/order_flow_amt/delta_filter.py`.
- Runner: `research/backtests/order-flow-amt/run_delta_filter.py`.
- Tests: `services/research/tests/test_order_flow_amt_delta_filter.py` (registered in
  `services/research/tests/ci-suites.txt`).

## Results

### Pre-registration and readiness check (2026-11-28)

- Status: **time-gated (no live data run)**.
- Streamed tape start: `2026-11-20` (PR #328 deployed `2026-11-19 22:49 ET`).
- Full NYSE regular sessions elapsed through `2026-11-28`: at most `4` (`2026-11-20`, `2026-11-23`, `2026-11-24`,
  `2026-11-25`; `2026-11-26` closed for Thanksgiving; `2026-11-27` early close at `13:00`).
- Qualifying sessions required: `60`. Earliest date the 60th full NYSE regular session can finish: `2027-02-22`
  (120th: `2027-05-18`; 180th: `2027-08-13`).
- Library row `order-flow-amt-auction`: unchanged (no migration until the `>= 60`-session run executes).
