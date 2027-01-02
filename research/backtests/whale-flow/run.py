"""History test of the whale flow rules. Method: README.md in this folder. Research only.

The rules repeat packages/api/src/flow/flow-whale-rules.ts; change both together.
"""

from __future__ import annotations

import argparse
import datetime as dt
from pathlib import Path

import duckdb
import numpy as np

MIN_PREMIUM = 1_000_000
MIN_DTE = 30
MAX_DTE = 365
HORIZONS = (1, 5, 20)
DRAWS = 10_000
SEED = 20270101
RULES_VERSION = "flow-whale-rules.v1"
MIN_DATES_FOR_VERDICT = 100
TICKERS = ("SPY", "SPX", "QQQ", "NDX", "IWM", "NVDA")
# Days on which NYSE closes at 13:00.
EARLY_CLOSES = ("2026-11-27", "2026-12-24", "2027-11-26")
KEY = "ticker, day, expiry, strike, opt"
# Weekday NYSE holidays of the years that the data can cover; a missing session stops the run.
HOLIDAYS = (
    "2026-11-26", "2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
    "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
)


def load(prints: str, chain: str, history: str | None = None) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.execute("set timezone = 'America/New_York'")
    con.execute(
        """
        create table raw as
        select id, any_value(ticker) ticker, any_value(expiry)::date expiry,
          any_value(strike)::double strike, any_value("right") opt,
          any_value(premium)::double premium, any_value(size)::bigint size,
          nullif(any_value(open_interest)::double, 0) oi,
          bool_or(consolidation = 'sweep' or golden_sweep in ('t', 'true')) sweep,
          any_value(sentiment) sentiment, any_value(underlying_price)::double spot,
          any_value(traded_at)::timestamptz ts
        from read_csv(?, header = true, all_varchar = true, union_by_name = true)
        group by id
        """,
        [prints],
    )
    con.execute(
        """
        create table prints as
        select *, ts::date as day, date_diff('day', ts::date, expiry) dte,
          premium * case sentiment when 'bullish' then 1 when 'bearish' then -1 else 0 end signed
        from raw
        """
    )
    con.execute(
        """
        create table chain as
        select underlying ticker, trading_day::date as day, expiry::date expiry,
          strike::double strike, "right" opt,
          arg_max(nullif(open_interest::double, 0), snapshot_at::timestamptz) oi
        from read_csv(?, header = true, all_varchar = true) group by all
        """,
        [chain],
    )
    con.execute(
        "create table history (ticker varchar, day date, expiry date, strike double, opt varchar,"
        " base_oi double, next_oi double)"
    )
    if history is not None:
        con.execute(
            """
            insert into history
            select ticker, trade_day::date, expiry::date, strike::double, "right",
              nullif(history_open_interest::double, 0), nullif(history_next_open_interest::double, 0)
            from read_csv(?, header = true, all_varchar = true)
            """,
            [history],
        )
    return con


def sessions(con: duckdb.DuckDBPyConnection) -> list[dt.date]:
    """Complete sessions. Holidays and early days that hold SPY and SPX only are left out; a gap stops the run."""
    days = [
        row[0]
        for row in con.execute(
            "select day from prints group by day having count(distinct ticker) >= 5 and count(*) > 1000 order by day"
        ).fetchall()
    ]
    expected = int(np.busday_count(days[0], days[-1] + dt.timedelta(days=1), holidays=list(HOLIDAYS)))
    if expected != len(days):
        raise SystemExit(f"{len(days)} sessions stored, {expected} expected from {days[0]} to {days[-1]}")
    last = con.execute(
        "select ticker, day, strftime(max(ts), '%H:%M') from prints where day >= ? group by ticker, day order by day", [days[0]]
    ).fetchall()
    stored = {(ticker, day) for ticker, day, _ in last}
    for ticker, day in ((ticker, day) for day in days for ticker in TICKERS):
        if (ticker, day) not in stored:
            raise SystemExit(f"{ticker} has no prints on {day}; the session is not complete")
    for ticker, day, time in last:
        if day in days and time < ("12:30" if str(day) in EARLY_CLOSES else "15:30"):
            raise SystemExit(f"{ticker} prints of {day} end at {time}; the session is not complete")
    return days


def build_cases(con: duckdb.DuckDBPyConnection, days: list[dt.date]) -> None:
    con.execute("create table days (day date, n integer)")
    con.executemany("insert into days values (?, ?)", [(d, i) for i, d in enumerate(days)])
    con.execute(
        f"""
        create table running as
        select p.*, d.n,
          sum(case when sweep then premium else 0 end) over w sweep_premium,
          sum(case when sweep then size else 0 end) over w sweep_size,
          sum(premium) over w all_premium,
          sum(case when sweep then signed else 0 end) over w sweep_signed,
          sum(signed) over w all_signed,
          max(oi) over (partition by {KEY}) base
        from prints p join days d using (day)
        window w as (partition by {KEY} order by ts, id rows unbounded preceding)
        """
    )
    con.execute(
        f"""
        create table cases as
        with sums as (
          select {KEY}, any_value(n) n, any_value(dte) dte, max(base) base,
            max(sweep_premium) sweep_premium, max(sweep_size) sweep_size, max(all_premium) all_premium,
            -- The print that completes the rules, with the direction of the prints up to it.
            arg_min({{'at': ts, 'signed': sweep_signed}}, (ts, id))
              filter (where sweep_premium >= {MIN_PREMIUM} and sweep_size > base) whale_signal,
            arg_min({{'at': ts, 'signed': sweep_signed}}, (ts, id))
              filter (where sweep_premium >= {MIN_PREMIUM}) sweep_signal,
            arg_min({{'at': ts, 'signed': all_signed}}, (ts, id))
              filter (where all_premium >= {MIN_PREMIUM}) large_signal
          from running group by {KEY}
        ), graded as (
          select *, dte between {MIN_DTE} and {MAX_DTE} and sweep_premium >= {MIN_PREMIUM} fits
          from sums where all_premium >= {MIN_PREMIUM}
        )
        , labelled as (
          select *, case
              when fits and base is null then 'unknown'
              when fits and sweep_size > base then 'whale'
              when fits then 'within'
              else 'large' end kind
          from graded
        )
        select * from labelled
        """
    )
    con.execute(
        """
        create table closes as
        select ticker, d.n, arg_max(spot, ts) as px from prints join days d using (day)
        where spot > 0 and (ts at time zone 'America/New_York')::time <= time '16:00:00' group by all
        """
    )


def next_day(con: duckdb.DuckDBPyConnection) -> None:
    """Next-day open interest: prints, then the stored daily history when it held the base on the trade day,
    then the chain when it held the base on the trade day and moved."""
    con.execute(
        f"""
        create table results as
        with own as (select {KEY}, max(oi) oi from prints group by {KEY}),
        joined as (
          select c.*, own.oi print_oi,
            case when history.base_oi = c.base then history.next_oi end history_oi,
            case when before.oi = c.base and chain.oi <> c.base then chain.oi end chain_oi
          from cases c left join days d on d.n = c.n + 1
          left join own on own.ticker = c.ticker and own.day = d.day and own.expiry = c.expiry
            and own.strike = c.strike and own.opt = c.opt
          left join chain on chain.ticker = c.ticker and chain.day = d.day and chain.expiry = c.expiry
            and chain.strike = c.strike and chain.opt = c.opt
          left join chain before on before.ticker = c.ticker and before.day = c.day and before.expiry = c.expiry
            and before.strike = c.strike and before.opt = c.opt
          left join history on history.ticker = c.ticker and history.day = c.day and history.expiry = c.expiry
            and history.strike = c.strike and history.opt = c.opt
          where c.kind = 'whale'
        ), found as (select *, coalesce(print_oi, history_oi, chain_oi) next_oi from joined)
        select *, case
          when n = (select max(n) from days) then 'waiting'
          when next_oi is null then 'no data'
          when next_oi >= base + sweep_size then 'still open'
          when next_oi <= base then 'gone'
          else 'partly open' end state
        from found
        """
    )


def returns(con: duckdb.DuckDBPyConnection, horizon: int) -> dict[tuple[str, int, str], list[float]]:
    """Signed percent returns per (ticker, session, group), from the signal print to the exit, without drift.

    Groups: `whale` and `within` use the sweeps; `other` is every case that is no whale, with all prints.
    Drift is the plain mean return of the ticker over the sample (the `other` cases, one mean per day). Without
    this step a rising market favors the group with more bullish cases.
    """
    rows = con.execute(
        """
        with signals as (
          select ticker, n, 'whale' kind, whale_signal signal from cases where kind = 'whale'
          union all select ticker, n, 'within', sweep_signal from cases where kind = 'within'
          union all select ticker, n, 'other', large_signal from cases where kind <> 'whale'
        ), priced as (
          select s.ticker, s.n, s.kind, sign(s.signal['signed']) direction, p.spot entry
          from (select *, signal['at'] signal_at from signals) s
          asof join (select ticker, ts, spot from prints where spot > 0) p
            on p.ticker = s.ticker and p.ts <= s.signal_at
        )
        select s.ticker, s.n, s.kind, s.direction, 100 * (c.px / s.entry - 1)
        from priced s join closes c on c.ticker = s.ticker and c.n = s.n + ?
        """,
        [horizon],
    ).fetchall()
    plain: dict[str, dict[int, list[float]]] = {}
    for ticker, n, kind, _, move in rows:
        if kind == "other":
            plain.setdefault(ticker, {}).setdefault(n, []).append(move)
    drift = {t: float(np.mean([np.mean(v) for v in by_day.values()])) for t, by_day in plain.items()}
    grouped: dict[tuple[str, int, str], list[float]] = {}
    for ticker, n, kind, direction, move in rows:
        if direction != 0:
            grouped.setdefault((ticker, n, kind), []).append(direction * (move - drift[ticker]))
    return grouped


def interval(values: list[float]) -> tuple[float, float]:
    rng = np.random.default_rng(SEED)
    data = np.array(values)
    means = data[rng.integers(0, len(data), (DRAWS, len(data)))].mean(axis=1)
    return float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


def compare(grouped: dict, control: str) -> dict:
    """Whale minus control on the same ticker and day, averaged per date."""
    by_date: dict[int, list[float]] = {}
    whales, others, control_cases = [], [], 0
    for (ticker, n, kind), values in grouped.items():
        pool = grouped.get((ticker, n, control), [])
        if kind != "whale" or not pool:
            continue
        whales.extend(values)
        others.append(float(np.mean(pool)))
        control_cases += len(pool)
        by_date.setdefault(n, []).append(float(np.mean(values) - np.mean(pool)))
    # Sorted, so the bootstrap draws the same dates on every run.
    dates = [float(np.mean(by_date[n])) for n in sorted(by_date)]
    if not dates:
        return {"cases": 0, "dates": 0}
    low, high = interval(dates)
    return {
        "cases": len(whales), "control_cases": control_cases, "dates": len(dates),
        "whale": float(np.mean(whales)), "hit": 100 * float(np.mean(np.array(whales) > 0)),
        "control": float(np.mean(others)), "diff": float(np.mean(dates)), "low": low, "high": high,
    }


def after_result(con: duckdb.DuckDBPyConnection, horizon: int) -> list[tuple]:
    return con.execute(
        """
        select state, count(*), count(distinct r.n),
          avg(100 * sign(r.whale_signal['signed']) * (b.px / a.px - 1))
        from results r join closes a on a.ticker = r.ticker and a.n = r.n + 1
        join closes b on b.ticker = r.ticker and b.n = r.n + 1 + ?
        where r.whale_signal['signed'] <> 0 and state in ('still open', 'partly open', 'gone', 'no data')
        group by state order by count(*) desc
        """,
        [horizon],
    ).fetchall()


def data_checks(con: duckdb.DuckDBPyConnection) -> str:
    """How often open interest moves from day to day, and how often the chain holds an old value."""
    con.execute(
        f"""
        create table pairs as
        with own as (select {KEY}, any_value(d.n) n, max(oi) oi, sum(size) size
          from prints join days d using (day) group by {KEY})
        select a.ticker, b.day, a.oi base_oi, b.oi as next_oi, a.size, chain.oi chain_oi
        from own a join own b on b.ticker = a.ticker and b.expiry = a.expiry and b.strike = a.strike
          and b.opt = a.opt and b.n = a.n + 1
        left join chain on chain.ticker = b.ticker and chain.day = b.day and chain.expiry = b.expiry
          and chain.strike = b.strike and chain.opt = b.opt
        where a.oi > 0 and b.oi > 0
        """
    )
    same, total = con.execute(
        "select count(*) filter (where base_oi = next_oi), count(*) from pairs where size > 100"
    ).fetchone()
    worst = con.execute(
        "select day, count(*) filter (where chain_oi = base_oi) stale, count(*) total from pairs"
        " where chain_oi is not null and base_oi <> next_oi group by day order by stale desc limit 1"
    ).fetchone()
    old, moved = con.execute(
        "select count(*) filter (where chain_oi = base_oi), count(*) from pairs"
        " where chain_oi is not null and base_oi <> next_oi"
    ).fetchone()
    return (
        f"- Prints: open interest stayed the same on the next day for {same:,} of {total:,} contract days with more"
        f" than 100 stored contracts traded.\n"
        f"- Chain: of {moved:,} contract days on which the prints show a change, the chain still held the old value"
        f" on {old:,}. Worst day: {worst[0]}, {worst[1]:,} of {worst[2]:,}."
    )


def history_check(con: duckdb.DuckDBPyConnection) -> str:
    """How often the stored history agrees with the prints where both have a count."""
    both, same = con.execute(
        "select count(*), count(*) filter (where print_oi = history_oi) from results"
        " where print_oi is not null and history_oi is not null"
    ).fetchone()
    stored, other = con.execute(
        "select count(*), count(*) filter (where history.base_oi <> c.base) from cases c"
        " join history using (ticker, day, expiry, strike, opt) where c.kind = 'whale'"
    ).fetchone()
    return (
        f"- Daily history: stored for {stored:,} whales; its trade-day count differs from the prints on {other:,}."
        f" Where prints and history both have a next-day count, {same:,} of {both:,} are equal."
    )


def table(header: list[str], rows: list[list[str]]) -> str:
    lines = ["| " + " | ".join(header) + " |", "| " + " | ".join("---" for _ in header) + " |"]
    return "\n".join(lines + ["| " + " | ".join(row) + " |" for row in rows])


def number(value: float) -> str:
    return f"{value:+.2f}%"


def report(con: duckdb.DuckDBPyConnection, days: list[dt.date]) -> str:
    kinds = con.execute("select ticker, kind, count(*) from cases group by all").fetchall()
    count = {(t, k): c for t, k, c in kinds}
    states = con.execute("select ticker, state, count(*) from results group by all").fetchall()
    state = {(t, s): c for t, s, c in states}
    names = ("still open", "partly open", "gone", "no data", "waiting")
    from_prints, from_history, from_chain = con.execute(
        "select count(*) filter (where print_oi is not null),"
        " count(*) filter (where print_oi is null and history_oi is not null),"
        " count(*) filter (where print_oi is null and history_oi is null and chain_oi is not null) from results"
    ).fetchone()
    has_history = con.execute("select count(*) > 0 from history").fetchone()[0]
    history_source = f"daily history {from_history}, " if has_history else ""
    parts = [
        f"Rules: `{RULES_VERSION}`. Sessions: {len(days)}, {days[0]} to {days[-1]}. Prints: "
        f"{con.execute('select count(*) from prints join days using (day)').fetchone()[0]:,}.",
        "## Cases",
        table(
            ["Ticker", "Whales", "Open interest not reported", "Size within open interest (control 2)", "Other large prints"],
            [[t, *(str(count.get((t, k), 0)) for k in ("whale", "unknown", "within", "large"))] for t in TICKERS]
            + [["**All**", *(str(sum(count.get((t, k), 0) for t in TICKERS)) for k in ("whale", "unknown", "within", "large"))]],
        ),
        "## Next-day result of the whales",
        table(
            ["Ticker", *(n.capitalize() for n in names)],
            [[t, *(str(state.get((t, s), 0)) for s in names)] for t in TICKERS]
            + [["**All**", *(str(sum(state.get((t, s), 0) for t in TICKERS)) for s in names)]],
        ),
        f"Source of the next-day open interest: option prints {from_prints}, {history_source}chain snapshots {from_chain}.",
        "## Move of the underlying in the trade direction, without the drift of the ticker",
    ]
    rows = []
    enough, edge = False, False
    for horizon in HORIZONS:
        grouped = returns(con, horizon)
        for label, control in (("all other large prints", "other"), ("size within open interest", "within")):
            r = compare(grouped, control)
            if r["cases"] == 0:
                rows.append([f"{horizon} d", label, "0", "0", "0", "-", "-", "-", "-", "-"])
                continue
            if horizon < 20 and control == "other" and r["dates"] >= MIN_DATES_FOR_VERDICT:
                enough, edge = True, edge or r["low"] > 0
            rows.append([
                f"{horizon} d", label, str(r["cases"]), f"{r['control_cases']:,}", str(r["dates"]), number(r["whale"]),
                f"{r['hit']:.0f}%", number(r["control"]), number(r["diff"]), f"{number(r['low'])} to {number(r['high'])}",
            ])
    parts.append(table(
        ["Horizon", "Control", "Whale cases", "Control cases", "Dates", "Whale mean", "Whale hit rate", "Control mean",
         "Difference per date", "95% interval"], rows))
    parts.append("Control 1 (all other large prints) joins the last three columns of the table of cases.")
    parts.append("## After the next-day result (drift included)")
    parts.append(table(
        ["Result", "Horizon", "Cases", "Dates", "Mean move in trade direction"],
        [[s.capitalize(), f"{h} d", str(c), str(d), number(v)] for h in (1, 5) for s, c, d, v in after_result(con, h)]))
    parts.append("## Checks of the open interest data")
    parts.append(data_checks(con) + (f"\n{history_check(con)}" if has_history else ""))
    verdict = "too few cases" if not enough else "edge" if edge else "no edge found"
    parts.append(f"Verdict by the rule of the README: **{verdict}**.")
    return "\n\n".join(parts) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--prints", required=True)
    parser.add_argument("--chain", required=True)
    parser.add_argument("--history", help="CSV of the table flow_whale_contracts")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    con = load(args.prints, args.chain, args.history)
    days = sessions(con)
    build_cases(con, days)
    next_day(con)
    text = report(con, days)
    print(text)
    if args.out:
        args.out.write_text("# Whale flow history test: results\n\nGenerated by `run.py`; method in [README.md](README.md).\n\n" + text)


if __name__ == "__main__":
    main()
