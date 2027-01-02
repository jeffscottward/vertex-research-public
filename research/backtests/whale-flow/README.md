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
- **Direction:** the sign of bullish minus bearish premium (Quant Data sentiment). Whales and
  control 2 use the sweeps; control 1 uses all prints of the contract. A case with a net of zero has
  no direction and leaves the test.
- **Entry:** the last stored underlying price at or before the print that completed the rules. Later
  prints and the next-day result are not used.
- **Exit:** the last stored underlying price up to 16:00 New York time on the trading day 1, 5 and
  20 days later.
- **Comparison:** the mean return in the trade direction of the whales minus the mean of the control
  on the same ticker and the same day. This removes the move of the market on that day. Ticker days
  are averaged per date, because the six tickers move together.
- **Interval:** 95% bootstrap over dates (10,000 draws, fixed seed). Windows of 5 and 20 days
  overlap, so those intervals are too narrow.
- **Next-day result:** the same return, measured from the close of the next day, split by still
  open, partly open and gone. This is a description; the groups are too small for a test.
- **Verdict:** "edge" needs at least 100 dates and an interval of the day 1 or day 5 difference
  above zero. With fewer dates the verdict is "too few cases", whatever the numbers say.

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

`--prints` files have the column names of `flow_option_prints`. `chain.csv.gz` has the columns
`underlying, trading_day, snapshot_at, expiry, strike, right, open_interest`.
