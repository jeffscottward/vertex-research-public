# Whale flow history test

Research only. Nothing here places, changes or cancels an order, and no strategy reads the result.

The test asks one question: after a whale contract (the rules of
`packages/api/src/flow/flow-whale-rules.ts`), does the underlying move in the direction of the
sweeps more than after the other large option prints of the same day?

## Method, fixed before the first run

- **Case:** one option contract on one New York trade day.
- **Whale group:** sweeps of $1,000,000 or more in total, 30 to 365 days to expiration, and a
  sweep size above the reported open interest.
- **Control 1, all other large prints:** every other contract day with prints of $1,000,000 or more
  in total, of any kind and any expiration.
- **Control 2, missed the open interest rule only:** sweeps of $1,000,000 or more, 30 to 365 days,
  but a sweep size at or below the reported open interest.
- **Direction:** the sign of bullish minus bearish premium (Quant Data sentiment) of the prints up to
  the signal print. Whales and control 2 use the sweeps; control 1 uses all prints of the contract. A
  case with a net of zero has no direction and leaves the test.
- **Entry:** the last stored underlying price at or before the print that completed the rules. Later
  prints and the next-day result are not used.
- **Exit:** the last stored underlying price up to 16:00 New York time on the trading day 1, 5 and
  20 days later.
- **Drift:** the mean return of the ticker, from the signal to the exit of the control 1 cases and one
  mean per day, is subtracted before the sign is applied. Without this step a rising market favors the
  group with more bullish cases. The step has a cost: if nearly all whales of a ticker have the same
  direction, a true edge looks like drift and is partly removed.
- **Comparison:** the mean return in the trade direction of the whales minus the mean of the control
  on the same ticker and the same day. Ticker days are averaged per date, because the six tickers move
  together.
- **Interval:** 95% bootstrap over dates (10,000 draws, fixed seed). Windows of 5 and 20 days
  overlap, so those intervals are too narrow.
- **Next-day result:** the same return, measured from the close of the next day, split by still
  open, partly open, gone and no data. This is a description; the groups are too small for a test.
- **Groups use the whole day.** A contract is in a group by its totals of the full day. The price and
  the direction use only the prints up to the signal.
- **Verdict:** "edge" needs at least 100 dates and an interval of the day 1 or day 5 difference to
  control 1 above zero; otherwise it is "no edge found", which does not prove that there is none. With
  fewer dates the verdict is "too few cases", whatever the numbers say.
- **Sessions:** the run stops when an NYSE session is missing between the first and the last day, or
  when a ticker has no prints on a day or its prints end long before the close.

### Changes after the first run

Two reviews on 2027-01-01 found four faults in the first version. All are fixed, and `results.md` is
the run after the fixes. The verdict did not change.

- The direction used all prints of the day, also those after the signal. It now stops at the signal.
- The chain was used when it only differed from the base. It must now also hold the base on the trade
  day, which removes values that are two days old.
- The comparison did not remove the market drift: with made-up prices that rise 1% a day, whales that
  are all bullish showed an edge. The drift of the ticker is now subtracted. A control with the same
  direction was also tried. It gave -0.09% after 1 day (interval -0.16% to -0.02%), but cases of the
  same ticker, day and direction have the same exit price, so it only measures the time of entry.
- Control 1 used only the sweeps for some contracts. It now uses all prints of every contract.

## Data

Saved data only; the test sends no vendor request. The live table keeps 14 days of option prints,
so older days come from saved database backups. Both hold `flow_option_prints`; rows are joined by
print ID. Next-day open interest comes from the prints first, then from
`option_chain_snapshot_quotes`, with the same rules as the page.

The raw rows are vendor data and stay out of this repository.

```bash
uv run --no-project --python 3.12 --with duckdb==1.4.1 --with numpy==2.3.4 --with pytz==2025.2 \
  python research/backtests/whale-flow/run.py --prints '<folder>/prints-*.csv.gz' \
  --chain <folder>/chain.csv.gz --out research/backtests/whale-flow/results.md
```

`test_run.py` checks the drift step, the direction and the session checks with made-up prices. It needs
no data: run it with the same `uv` line and `research/backtests/whale-flow/test_run.py`.

Add `--history <folder>/whales.csv` when the stored daily open interest of the whale contracts is
available (`flow_whale_contracts`, card `vertex-whale-oi-store`). It fills the next-day result after
the prints and before the chain, with the same rule as the page: its trade-day count must equal the
base. The report then also says how often the history agrees with the prints. The committed
`results.md` is a run without it. Export it with:

```sql
\copy (select ticker, trade_day, expiry, strike, "right", history_open_interest, history_next_open_interest from flow_whale_contracts) to 'whales.csv' csv header
```

`--prints` files have the column names of `flow_option_prints`. `chain.csv.gz` has the columns
`underlying, trading_day, snapshot_at, expiry, strike, right, open_interest`.
