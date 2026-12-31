# Options chain: ask again for contracts that IBKR did not answer

![Before and after: which strikes near the price get a quote](before-after.png)

- Card: `vertex-history-first-wave-timeout-retry`, 2026-12-31. Follow-up of
  [Options chain: ask only for listed strikes](../vertex-options-chain-unlisted-strikes/plan.md).
- Kind: bug fix. No new endpoint, field, module or data format in the answer.
- Baseline: commit `b1c6f3854`, `vertex-history` 1.14.0. The deployed service has the same version.
- Read-only market data for research display. No order, arming, sizing or risk path, and no change to access, credentials
  or public input.
- Review: [goldfish_review_report.md](goldfish_review_report.md).

## Terms

- **`vertex-history`**: the service on QuantVPS (the production server) that reads IBKR. `/option-chain` is its endpoint
  for the bid and ask of one option expiry. The same service streams the trades and the order book of the ES and NQ futures.
- **Contract**: one call or one put at one strike.
- **Wave**: one group of quote requests, at most 12 strikes (24 contracts). Waves run one after the other, the strikes
  nearest the stock price first. The first wave waits at most 5 s, each later one at most 3 s. A request for 12 strikes or
  fewer has one wave, which waits up to 12 s. A wave ends early when all its contracts have an answer.
- **Silent contract**: IBKR sent no usable quote before its wave ended. Its row says `error: timeout`.
- **Data type**: IBKR's label for a contract, `live` or `frozen` (the last quote recorded at the close). It can arrive
  without a price. A silent contract can therefore have a data type or none.
- **Budget**: one request may take 14 s. A wave starts only if at least 3 s are left. Strikes without a wave have no row.

## Problem

On 2026-12-31 at 08:31 New York time the first load of AAPL 2027-01-15 asked for 36 strikes (72 contracts). The 12 strikes
nearest the price (325 to 352.5) were all silent. The next 24 strikes all had quotes. The page showed "no quote" for the
strikes nearest the price. A second load 74 s later had quotes for all 120 contracts (60 strikes).

`fetch_option_chain` never asks a silent contract again. It uses the rest of the budget for strikes further from the price.

Goal: the strikes nearest the price have a quote when IBKR recovers within the request. Not a goal: to find the cause inside
IBKR, or to change the limits.

## Measured

Sources: the service log from 2026-12-28 22:48 (start of 1.14.0) to 2026-12-31 12:05, the answers saved by the
service, and requests to the running service on 2026-12-31 from 12:09 on. All times are New York time.

| Fact | Number |
| --- | ---: |
| Answers with more than one wave, for `dataType=live` (the market session) | 905 |
| of these, with at least one silent contract | 255 |
| of these 255, with 1 or 2 silent contracts | 188 |
| of these 255, with 10 or more | 12 |
| Answers that ended before all strikes were asked | 40 |
| of these 40, with a silent contract | 36 |

- **A second request a few seconds later works.** On 2026-12-31 from 12:17 to 12:24, 36 chains were asked. 12 of them had
  45 silent contracts in all, and these chains were asked again at once. All 45 contracts had a quote in the second answer,
  which was there 5 to 10 s later. This was in the market session; before the open it is not measured.
- **One silent contract delays its whole wave.** The wave waits the full 5 s or 3 s. Requests with five waves and no silent
  contract took 7 to 10 s in total, with all lookups.
- **Some chains have no quote at all.** KO 2027-01-15 before the open on 2026-12-29: 72 contracts asked, all `frozen`
  without a price, twice in 2 minutes. The page still uses these rows as a list of contracts.

Not known:

- why IBKR was silent. In the case of 2026-12-31 the service had opened its connection for closing quotes less than 1 s
  before;
- the data type of the 24 silent AAPL contracts (the service kept only the later answer);
- whether a contract also answers in the next wave of the same request, which can take less than 2 s. Check 8 measures this.

## Change

One rule in `fetch_option_chain`:

> The service asks for a silent contract once more, before strikes further from the price, as soon as IBKR has quoted
> another contract of the same request.

- The next wave takes the 12 nearest strikes that still need a request: strikes never asked, and strikes with a silent
  contract. So second requests and new strikes share a wave.
- Only the silent contract of a strike is asked again. A call that has a quote keeps it.
- Each contract is asked at most two times per request.
- **A few contracts do not hold up the others.** When fewer contracts are asked again than new ones, and more strikes wait
  for a wave, only the new contracts hold the wave open. The repeated ones are sent first, so they have at least as much time
  as the new ones. In every other wave the service waits for all contracts, up to 3 s.
- **Without any quote in the request nothing is asked again.** This is the KO case: the budget goes to new strikes, as today.
- **A `frozen` contract without a price is an answer**, as in the service today: nobody quoted it at the close. It is not
  asked again once IBKR has quoted another contract of the request. Before the first quote the whole wave can have failed, so
  such a contract is asked again later. This exception is there because the data type of the silent AAPL contracts is not
  known.
- When the second request brings no quote, the first row stays. The second one counts when the first had no data type, or
  when the second is `frozen` (an answer).
- The log line `ib_option_chain` gets two counts: `repeated` (contracts asked two times) and `recovered` (of these, with a
  quote after the second request). `snapshots` counts the requests of all waves that ended, the second ones too.

In the case of 2026-12-31 the order is then: wave 1 (12 nearest, silent), wave 2 (next 12, quoted), wave 3 (the 12 nearest
again). The answer has 24 strikes in place of 36, and they include the 12 nearest.

The limits do not change: 14 s per request, 24 open quote requests, 40 messages per second, one request at a time. A request
that needs one wave (12 strikes or fewer) works as today: the wave leaves at most 2 s, too little for a second one.

### What it costs

- **Far strikes, only when the budget ends early.** Each strike that is asked again takes one of the 12 places of a wave. A
  60-strike request with one contract that stays silent has 59 strikes in place of 60 (2 s of lookups, 1.2 s per quoted
  wave). With 12 silent strikes it has 12 fewer, and up to 36 fewer if they stay silent. An answer to `dataType=frozen` that
  misses strikes is not `complete`, so the web app keeps it for 60 s in place of 15 minutes.
- **Time, inside the same budget.** A wave that waits for silent contracts again can take up to 3 s. The budget stays 14 s,
  and the web app waits 15 s.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Ask the first wave again at once when it is silent | Same result as the rule when IBKR recovers. In the KO case it costs 24 of 72 contracts and gives nothing |
| Ask again only at the end, after all strikes | The case of 2026-12-31 had no time left at the end: the nearest strikes would stay empty |
| Let repeated contracts hold the wave open for 3 s | One contract that stays silent would then cost up to 25 far strikes (three reviewers calculated 13 to 25) |
| Wait longer in the first wave | It already waits 5 s, and a wave without a silent contract needs under 2 s. More answers could lose far strikes |
| Shorter first wave | Possible now that silent contracts are asked again, and it would save time. Not in this change: the log does not show when late answers arrive |
| Ask again only when a whole wave is silent | At least 243 of the 255 answers would keep their holes: they had fewer than 10 silent contracts |
| Let the web app ask a second time | It waits for the 30 s cache and the 5 s spacing, and loads all strikes again |

## Risks

| Risk | Answer |
| --- | --- |
| Far strikes are missing more often | See "What it costs". The page still lists such a strike when another source knows it, without a quote (205 to 275 in the case of 2026-12-31, from Nasdaq's open interest) |
| IBKR is silent again on the second request | The row stays `timeout`, as today |
| The order ticket's market check waits for the same lock and can answer "busy" more often | The check is advice in the ticket; no order depends on it. The lock is held longer in some answers, inside the same 14 s budget |
| The restart at install stops the ES and NQ trade and depth streams for some seconds | Install while the futures market is closed (from 2026-12-31 17:00 over the holiday and the weekend), not before 19:00 because of the [deploy blackout](../../../../infra/quant-vps/web/README.md#deploy-blackout) |

Rollback: `/opt/vertex-history/rollback-history.sh <timestamp>` puts the previous version back. The install prints the
timestamp (`rollback=...`).

## Acceptance check

1. Test with the case of 2026-12-31 (first wave silent, later waves quoted, budget for three waves), once for each possible
   data type of the silent contracts: the 12 nearest strikes have quotes. The same test fails on the baseline.
2. Test: a silent contract is asked at most two times, and a contract with a quote is never asked again. One contract that
   stays silent costs one place and no time while more strikes wait. The last wave, and a wave with mostly repeated
   contracts, wait for all.
3. Test: without any quote in the request, no contract is asked again, and the number of strikes is the same as today.
4. Test: a second row without a quote does not remove what IBKR said before. `frozen` contracts without a price are not asked
   again after a quote, also not a whole wave of them, and the answer stays `complete`.
5. Test: never more than 24 open quote requests, and no wave with less than 3 s left.
6. All service tests, and the full CI lane, pass on the reviewed head.
7. After the install: the file hash on QuantVPS equals the merged commit, `/health` shows version 1.14.1 and `connected`
   true, and `/option-chain?symbol=AAPL&expiry=20270115&strikes=60&dataType=frozen` answers 200 with quotes for the 12
   nearest strikes, in one of two loads.
8. After the next full session (2027-01-04), from the log, for `dataType=live` and more than 12 strikes: at least half of the
   `repeated` contracts are `recovered`, and at most 6% of the answers miss 12 or more strikes (30 of 905, or 3%, before).
   Missing strikes = `strikes - (snapshots - 1 - repeated) / 2`. If a limit is not met, roll back or correct the rule. If no
   contract was silent, look again after the next session.

## Detailed Implementation Plan

| File | Change |
| --- | --- |
| `infra/quant-vps/history/vertex_history.py` | new functions `next_option_wave` and `is_frozen_answer`; wave loop and docstring of `fetch_option_chain`; `_snapshots` gets `spare`; log counts; `VERSION` 1.14.1 and its entry in the file header |
| `infra/quant-vps/history/test_vertex_history.py` | the tests below; the version in three existing assertions |
| `docs/vertex-rebuild/quantvps-status-endpoint.md`, `CHANGELOG.md` | the rule, the version, the number of requests per call, the log counts |

### Phase 1: the wave loop

1. `next_option_wave(near, rows, missed)` returns the contracts of the next wave in two lists, asked again and new, and
   `spare`. `rows` maps `(strike, right)` to its row. `missed` is the set of contracts that may be asked once more. They count
   only when a row of the request has an ask. The function takes the first 12 strikes, nearest first, that have a contract
   without a row or a contract that counts. `spare` is the number of repeated contracts when it is below the number of new
   ones and more strikes wait, else 0.
2. `_snapshots(..., spare=0)`: the wave does not wait for the first `spare` requests. The loop sends the repeated contracts
   first.
3. After a wave: remove its repeated contracts from `missed` and add them to the set `repeated`. Add a first-time contract to
   `missed` when its row says `timeout`, except a `frozen` one when a row of the request has an ask, and except in the only
   wave of a small expiry (window `None`).
4. A second row replaces the first when it has an ask, when it is `frozen` without an error other than `timeout`, or when the
   first has no data type. The new function `is_frozen_answer(row)` holds the `frozen` test, also for `complete`.
5. Windows: 5 s for the first wave and 3 s for a later one; the whole budget when there are 12 strikes or fewer and no
   contract waits for a second request. Stop conditions (unchanged): no strike needs a request, less than 3 s left, a later
   wave that raises an error, a wave in which every row says `not_subscribed`.
6. Log: `snapshots = 1 + len(rows) + len(repeated)`. `ib_option_wave_failed` still counts strikes in `asked`.

### Phase 2: tests

New class `SecondRequestTest`. Its helper answers each contract from a list of scripts (one per request) and takes the time
of each wave from the budget, so no test waits:

- `test_a_silent_first_wave_is_asked_again_before_strikes_further_away` (checks 1 and 5, and the log counts)
- `test_only_a_silent_contract_is_asked_again_and_only_once`,
  `test_a_wave_waits_for_repeated_contracts_when_no_other_strikes_need_the_time` and
  `test_spare_requests_get_no_waiting_time_of_their_own` (check 2)
- `test_nothing_is_asked_again_while_ib_quotes_nothing` and `test_only_silence_is_asked_again_and_only_an_ask_is_a_quote`
  (check 3)
- `test_a_frozen_row_without_a_price_is_an_answer_once_ib_quotes_the_chain` and
  `test_a_second_row_without_a_quote_keeps_what_ib_said_before` (check 4)
- `test_only_a_wave_that_ib_refuses_as_a_whole_stops_the_request`,
  `test_a_strike_list_that_arrives_after_the_first_wave` and `test_an_expiry_that_fits_into_one_wave_is_asked_once`
  (step 5, and strikes that leave the answer)

Run `python3 infra/quant-vps/history/test_vertex_history.py`. For the baseline, copy the new test file and the old
`vertex_history.py` into one folder and run the first test there: it must fail.

### Phase 3: release

1. Pull request, fresh-context review, CI on the reviewed head, merge with `scripts/merge-pr`.
2. Install the merged commit from the rig, not before 19:00 New York time:
   `VERTEX_INFRA_DIR=<clean checkout of the merged commit>/infra/quant-vps node ~/.local/state/vertex-vps-status/deploy-history-from-dir.mjs`.
   It runs `install-history.sh` on QuantVPS: tests with the new file, restart, checks, and a rollback on a failure.
3. Do acceptance check 7, then 8.
