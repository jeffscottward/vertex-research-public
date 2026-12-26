-- Card vertex-sleeve-live-correlation, step 1: which paper or live sleeves have stored returns?
-- Read-only. Run it from the rig on the production database:
--   ssh quantvps 'docker exec -i vertex-postgres psql -U postgres -d vertex_research_development -X -v ON_ERROR_STOP=1' < inventory.sql
--
-- What each stored source can and cannot give (from the schema after migration 0129 and the code):
--   forward_drift_monitors.points   dated paper equity per monitor. The only table with a return series.
--   vertex_portfolio_positions      market value per snapshot; sleeve_id is optional. Purchases and sales
--                                   move the value, so it is not a return series without the fills.
--   vertex_sleeve_observations      allocated amount only. It has no value or profit column.
--   vertex_paper_fills              fills per user account. It has no sleeve key.
--   golive_drafts                   sleeve_key, but only proposals and decisions. It has no fills.
-- Not in Postgres, check on the rig: SQLite checkpoints of vertex_execution.paper_deploy
-- (table daily_mtm; one file per scenario or 0DTE variant). A backtest replay is not a paper record.
--
-- Result 3 is the correlation table. A return counts as shared when both series have the same end day
-- and the same start day. Days are UTC. Below 60 shared returns the cell is "too few returns (N)".

begin transaction read only;

\echo '1. Rows per source'
select 'forward_drift_monitors' as source, count(*) as row_count,
       coalesce(sum(jsonb_array_length(points)), 0) as dated_values from forward_drift_monitors
union all select 'vertex_portfolio_positions with sleeve_id', count(*), count(market_value)
  from vertex_portfolio_positions where sleeve_id is not null
union all select 'vertex_sleeve_observations', count(*), 0 from vertex_sleeve_observations
union all select 'vertex_paper_fills', count(*), count(realized_pnl) from vertex_paper_fills
union all select 'golive_drafts', count(*), 0 from golive_drafts
order by source;

-- A read-only transaction cannot create a view, so psql keeps the shared query text in a variable.
select $cte$
with daily as (
  select distinct on (m.id, d.day) m.id, d.day, d.equity
  from forward_drift_monitors m
  cross join lateral jsonb_to_recordset(m.points) as p(t double precision, equity double precision)
  cross join lateral (
    select (to_timestamp(p.t / 1000) at time zone 'UTC')::date as day, p.t, p.equity
  ) d
  order by m.id, d.day, d.t desc
), steps as (
  select id, day, equity,
         lag(day) over w as from_day, lag(equity) over w as from_equity
  from daily window w as (partition by id order by day)
), sleeve_returns as (
  select id, from_day, day, equity / from_equity - 1 as ret
  from steps where from_equity > 0
)
$cte$ as sleeve_returns_cte \gset

\echo '2. Rows per sleeve'
:sleeve_returns_cte
select 'forward_drift_monitors' as source, m.label as sleeve, m.paper_status as status,
       jsonb_array_length(m.points) as points, jsonb_array_length(m.trades) as closed_trades,
       count(r.day) as daily_returns, min(r.from_day) as first_day, max(r.day) as last_day
from forward_drift_monitors m left join sleeve_returns r on r.id = m.id
group by m.id
union all
select 'golive_drafts (' || state || ')', sleeve_key, null, null, null, 0, min(trading_day), max(trading_day)
from golive_drafts group by sleeve_key, state
union all
select 'vertex_portfolio_positions (' || environment || ')', sleeve_id, null,
       count(distinct snapshot_id), null, 0, null, null
from vertex_portfolio_positions where sleeve_id is not null group by environment, sleeve_id
union all
select 'vertex_sleeve_observations (' || environment || ')', sleeve_id, null, count(*), null, 0, null, null
from vertex_sleeve_observations group by environment, sleeve_id
order by source, sleeve;

\echo '3. Correlation of daily returns per pair'
:sleeve_returns_cte
select a.label as sleeve_a, b.label as sleeve_b, count(rb.day) as shared_returns,
       case
         when count(rb.day) < 60 then 'too few returns (' || count(rb.day) || ')'
         else coalesce(round(corr(ra.ret, rb.ret)::numeric, 2)::text, 'no variation')
       end as correlation
from forward_drift_monitors a
join forward_drift_monitors b on (a.label, a.id) < (b.label, b.id)
left join sleeve_returns ra on ra.id = a.id
left join sleeve_returns rb on rb.id = b.id and rb.day = ra.day and rb.from_day = ra.from_day
group by a.id, b.id
order by a.label, b.label;

rollback;
