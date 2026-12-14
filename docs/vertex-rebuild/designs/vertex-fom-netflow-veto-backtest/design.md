# Pre-registered study: Market Net Flow dip-buy veto (@figuringoutmoney signal #4)

Card `vertex-fom-netflow-veto-backtest`, 2026-12-14. Base `origin/vertex/rebuild-darkfactory-20260921` at `b76608684`.
EGM review reports are in this folder ([consolidated](consolidated_review_report.md),
[resolution](goldfish_review_report.md)).

## Infographics

![Before: the dip-buy veto is an untested claim. After: vetoed and other SPY dips are compared on SPY returns, with a verdict](before-after.svg)

![Data flow: stored SPY and SPX net drift files, read_ticker, cumulative premium, first dip per day with a veto label, permutation test, report page on the research workstation; no orders and no Postgres writes](data-flow.svg)

## 1. Problem, goals and non-goals

### Problem

Michael Silva (Instagram @figuringoutmoney) reads the Market Net Flow chart: cumulative net call premium and
cumulative net put premium, plotted with the SPY price during the day. His rule: when cumulative net put premium rises
sharply while cumulative net call premium is below zero, do not buy the dip; expect the fall to continue toward the
daily expected move. Source: knowledge base `trading/figuringoutmoney` (repository `knowledge-bases`), file
`concepts/signals.md` row 4, posts [C_I2bOIvdcb](https://www.instagram.com/p/C_I2bOIvdcb/) (2024-08-26) and
[DfXyt7zBgzl](https://www.instagram.com/p/DfXyt7zBgzl/) (2026-11-05). The gap analysis of card
`vertex-figuringoutmoney-gap-analysis` (file docs/specs/research/figuringoutmoney-gap-analysis.md on branch
`ws/figuringoutmoney-gaps`) lists the net flow chart as present on the `/flow` page and this veto as not coded.

Related code that this study does not test or change: the final order gate (`packages/api/src/server/final-order-gate.ts`,
PR #609) denies an opening order when the 15-minute net drift direction opposes the order
(`gexDriftDirection` in `packages/api/src/gex-wall-drift-rules.ts`). That rule uses a different window and a share of
gross premium, so a result here does not measure it.

Prior use of the same data: the flow control continuation study (`docs/specs/strategies/flow-control-continuation.md`)
used these files and found no edge (verdict `no-edge`). That study traded trend continuation; it did not label dips.

### Terms

- **Net call premium (one minute)**: QuantData's field `netCallPremium` for one minute. The vendor classifies each
  trade as bought or sold and reports bought premium minus sold premium. **Net put premium** is `netPutPremium`.
- **Cumulative** net premium at minute `m`: the sum of the one-minute values from 09:30 New York through minute `m`.
- **Dip**: a fall of the SPY price below the session open by a fixed percent.
- **Veto state**: the flow condition that, by Silva's rule, says "do not buy this dip".
- **Lift**: mean SPY return of the other dips minus mean SPY return of the vetoed dips. The claim says lift > 0.
- **Rig**: the owner's research workstation (`omarchy-rig`), where the vendor files are stored on local disk.

### Goals

- Test on stored history whether SPY dips that occur in the veto state are followed by lower SPY returns to the close
  than dips that do not.
- Freeze every definition, the test and the pass rule in this document before any outcome is computed. The runner
  refuses to run when the text above `## 8. Results` differs from the hash stored in the code.
- Give one verdict: **supported**, **not supported** or **inconclusive**.

### Non-goals

- No live signal, no UI change, no alert, no change to `/flow` or to the final order gate. A positive result goes to a
  separate card.
- No order, sizing or risk-setting change. A verdict gives no trading authority.
- No new data purchase and no download. The study reads only files that are already on the rig.
- No option payoff model and no costs. The veto removes trades; both groups would pay the same costs.
- The second half of Silva's claim (the fall reaches the daily expected move) is not tested. The study measures only
  whether vetoed dips return less to the close than the other dips.

## 2. Data

- **Net drift files**: QuantData one-minute net drift, downloaded by the flow control study
  (`research/backtests/flow-control-continuation/`), stored on the rig at
  `~/.local/share/vertex-research-data/flow-control/net-drift/<TICKER>/<part>/<YYYY-MM-DD>.json`
  (`VERTEX_FLOW_CONTROL_DATA` or `--data` override the folder). Each file maps the epoch millisecond of a minute to
  `netCallPremium`, `netPutPremium`, `netCallVolume`, `netPutVolume` and `stockPrice`. On the rig the parts are
  `zero_dte` and `longer`; SPY and SPX files span 2024-12-24 to 2026-11-13.
- **Loader**: `read_ticker` in `services/research/strategies/flow_control/data.py`. It reads the part `total` when it
  exists; otherwise it sums `zero_dte` and `longer` for the minutes that both parts have (a minute in only one part is
  dropped). It returns a `TickerSession`: `minutes` (`DriftMinute(minute, net_call_premium, net_put_premium)` for
  session minutes 0..389, minute 0 = 09:30) and `price` (386 values, 09:30 to 15:55, from `stockPrice`, a missing price
  carried forward for at most 5 minutes). It rejects a session with fewer than 300 minutes (`thin`), no opening price
  (`no_open_price`), a price gap over 5 minutes (`missing_price`), or no file (`missing`, `empty`).
- **Sessions used**: days from `candidate_days` (weekdays from 2025-01-02 that are not NYSE holidays), without early
  closes, where `read_ticker` succeeds for both SPY and SPX. Counts (no outcomes read): 469 candidate days, 3 early
  closes, 466 full sessions, 463 sessions where both SPY and SPX load (3 days fail with `missing_price` for each).
  "Loaded session" below means one of these 463.
- The vendor files stay outside the repository (vendor terms). The outputs (`results.json`, `index.html`) hold only
  aggregate numbers and are written outside the repository.

## 3. Architecture

- Existing code reused: `strategies/flow_control/data.py` (`candidate_days`, `read_ticker`, `data_manifest`,
  `data_hash`), `strategies/flow_control/download.py` (`outside_repository`), `strategies/imom/data.py`
  (`is_closed`, `is_early_close`) and the `DriftMinute` dataclass of `strategies/flow_control/control.py`.
- `strategies/fom_netflow_veto/study.py` (new, standard library plus `DriftMinute`): cumulative premium, dip finder,
  veto rules, events, permutation test, Holm, summaries, verdict, and the design hash.
- `research/backtests/fom-netflow-veto/run.py` (new): builds the sessions, checks the design hash and a clean tree,
  runs the study once and writes `results.json` and `index.html` to the rig report folder.
- No Postgres, no oRPC, no app change. The test file is listed in `services/research/tests/ci-suites.txt` so CI runs it.

## 4. Knowledge base decision record

Owner rule 2026-11-14 (owner Discord message (private)): trading research method questions go to the trading
knowledge bases. Four kb-chat agents (question-answering agents over each knowledge base) were asked on 2026-12-14;
answers are saved in `~/Documents/reports/vertex-fom-netflow-veto/kb/` on the rig.

| Knowledge base | Answer | Used as |
| --- | --- | --- |
| figuringoutmoney | Tape is "market/SPY options"; calls must be below zero; horizon is the same day toward the daily expected move; surge size and dip size are not stated. | SPY tape primary; to-close is the gated horizon. |
| probably-profitable | Freeze definitions first; one event per day; pre-register a small grid and correct for it; at least 30 vetoed and 30 other dips per half, else inconclusive; same sign in both halves. | G1 floor; G2 halves; Holm on the grid. |
| quantstackai | Permutation of veto labels within dip events; check each half; confirm with SPX flow; about 100 vetoed dips would be better. | Permutation test; G4. |
| vince-quant | Report to-close and close-to-next-close separately; set the surge cutoff from earlier data only; Holm over the grid; check neighbouring thresholds. | Strict rule uses a trailing percentile; next-close reported; neighbouring dip sizes reported. |

Advice not adopted, with the reason:

| Advice | Reason |
| --- | --- |
| About 100 vetoed dips (quantstackai) | The stored history gives 69 at the primary cell. A positive lift that is not significant is reported as inconclusive, not as a rejection. |
| Holm on the primary cell together with the grid (probably-profitable, vince-quant) | The primary cell is fixed in advance and is the only confirmatory test (alpha 0.05). Holm is applied to the 15 other cells, which carry no gate. This keeps the error rate of the verdict at 0.05 and keeps the primary test's power. |
| Significance in each half (vince-quant) | About 35 vetoed dips per half give too little power; each half must have the right sign (G2). |
| Next-close in the gate (probably-profitable) | Silva's claim is about the same day. Next-close is reported without a gate. |
| Effect after costs (probably-profitable, vince-quant) | The veto is a filter on one trade; both groups would pay the same costs. |
| Block permutation by day (probably-profitable) | There is one event per session, so a label shuffle is already a session-level shuffle. Next-close returns are not gated. |

## 5. Definitions (pre-registered)

All times are New York. Minute `m` counts from 09:30 (`m = 0`). The veto state at minute `m` uses only buckets `0..m`
of the same session and, for the strict rule, earlier loaded sessions. The entry price is the price of the next
minute, `price(m + 1)`, so the return never uses the minute that triggered the dip.

- **Cumulative premium** of ticker `T`: `C_T(m) = sum of netCallPremium_T(k) for k = 0..m`;
  `P_T(m) = sum of netPutPremium_T(k) for k = 0..m`. A minute without a bucket adds 0. Minutes after 385 are ignored.
- **30-minute rise**: `dP_T(m) = P_T(m) - P_T(m - 30)` for `m >= 30`.
- **Dip of size d**: the first minute `m` in `30..330` (10:00 to 15:00) with `price(m) <= price(0) * (1 - d)`.
  A price already below the level before 10:00 gives a dip at `m = 30`; the report counts these. At most one dip per
  session and size. Sizes `d`: 0.30%, 0.50%, 0.75%, 1.00%.
- **Veto, simple rule**: `C_T(m) < 0` and `P_T(m) > 0` and `dP_T(m) > 0`. `P > 0` is the put line above zero on
  Silva's chart, the mirror of the call line below zero; `dP > 0` is the put line rising.
- **Veto, strict rule**: `C_T(m) < 0` and `P_T(m) > 0` and `dP_T(m) > 0` and `dP_T(m) >= Q80`. `Q80` is the
  nearest-rank 80th percentile, `sorted(values)[ceil(0.8 * n) - 1]`, of all `dP_T(k)`, `k = 30..385`, over the 20
  loaded sessions before this one. The first 20 loaded sessions have no strict events.
- **Calls-only ablation** (reported, no gate): `C_T(m) < 0` alone. It shows what the put condition adds.
- **To-close return**: `price(385) / price(m + 1) - 1` (entry to 15:55).
- **Time-scaled to-close return**: the to-close return divided by `sqrt(385 - (m + 1))`, the square root of the
  minutes from entry to 15:55. A late dip has a shorter window and a smaller typical move; this return removes that
  effect from the comparison.
- **Next-close return**: `price_next(385) / price(385) - 1`, where `price_next` is the next NYSE trading day by the
  calendar (weekday, not a holiday). If that day is not a loaded session (an early close, or a load failure), the event
  has no next-close return. Day `t`'s next-close window contains day `t + 1`'s to-close window, so the two horizons are
  not independent.
- **Missing flow minutes**: the number of minutes `0..m` with no SPY flow bucket. Reported per group, with a
  sensitivity row that drops events with more than 10.
- **Primary cell**: SPY flow, dip 0.50%, simple rule, to-close horizon. The simple rule is primary because the strict
  rule gives 45 vetoed dips at 0.50% over the full sample (about 22 per half, below the G1 floor of 30); the strict
  rule is reported. A "not supported" verdict on the simple rule therefore does not test "rises sharply" alone.

## 6. Test and pass rule (pre-registered)

- **Grid**: SPY flow x 4 dip sizes x 2 rules (simple, strict) x 2 horizons = 16 cells, one of them the primary cell.
- **Statistic**: `lift = mean(return of other dips) - mean(return of vetoed dips)`.
- **p-value**: one-sided permutation test, the algorithm of `permutation_test` in
  `services/research/strategies/order_flow_amt/delta_filter.py`, copied into `study.py`: `rng = random.Random(20261214)`
  for each cell; `pool = other + vetoed`; 20,000 times draw `rng.sample(pool, len(vetoed))` as the vetoed group and the
  rest as the other group; count a hit when the shuffled lift is at least the observed lift minus 1e-15;
  `p = (1 + hits) / (1 + 20,000)`. `p` is empty (`None`) when a group is empty.
- **Confirmatory test**: the primary cell's raw `p`, alpha 0.05.
- **Grid correction**: Holm over the 15 other cells; `m` = the number of those cells with a `p`. Reported only.
- **Halves**: the loaded sessions in date order, split at the middle (first `floor(n / 2)` sessions are half 1).
- **SPX confirmation**: the primary cell with the veto state taken from SPX flow (`C_SPX`, `P_SPX`) at the same SPY dip
  minute.

| Gate | Pass when |
| --- | --- |
| G1 events | At least 30 vetoed and 30 other dips in each half, primary cell. |
| G2 direction | `lift > 0` in each half, primary cell. An empty lift fails. |
| G3 significance | Primary cell raw `p` below 0.05. |
| G4 SPX | `lift > 0` in the full sample of the SPX primary cell. An empty lift fails. |
| G5 robustness | `lift > 0` in the full sample of the primary cell (a) without events that have more than 10 missing flow minutes and (b) on time-scaled to-close returns. Direction only; no p-value. |

- **supported**: G1, G2, G3, G4 and G5 pass.
- **not supported**: G1 passes and the full-sample lift of the primary cell is 0 or below.
- **inconclusive**: any other result (too few events, or a positive lift that fails G2, G3, G4 or G5).
- **Deviation rule**: if a defect is found after the run, the first `results.json` is kept, the fix is committed, a
  second run writes to a new folder, and section 8 reports both, the second marked as a deviation.

Reported without a gate: every cell with counts, means, medians, share of positive returns, lift with a 95% normal
interval (Welch standard error), raw and Holm `p`; the mean dip minute of each group; the number of dips at `m = 30`;
the calls-only ablation and the missing-minutes sensitivity row at the primary cell; the SPX cell on next-close.

## 7. Risks, limits and alternatives

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Small sample: 463 sessions (2025-01-02 to 2026-11-13); 69 vetoed and 88 other dips at the primary cell | Only a large lift reaches p < 0.05 | One confirmatory test (no grid penalty); a positive lift that fails is inconclusive, not a rejection |
| Proxy tape: SPY and SPX flow stand in for Silva's market flow; QuantData's buy and sell classification | The veto state can differ from Silva's chart | SPX confirmation (G4) |
| Derived totals: every session sums two parts on shared minutes only; a session may have 90 missing minutes | Signs of `C` and `P` can be wrong | G5(a): the lift must stay positive without events with more than 10 missing minutes; mean missing minutes reported per group |
| Groups differ in dip time and volatility regime | A lift can come from timing | G5(b): the lift must stay positive on time-scaled returns; mean dip minute and medians reported (regime: disclosed only) |
| Look-ahead | Inflated lift | Entry at `m + 1`; strict threshold from earlier sessions only |
| Changed definitions after seeing results | Invalid study | Design hash checked by the runner; clean tree required; one run (the runner refuses an existing `results.json`); commit and data hash recorded |
| Vendor data in the repository | Breach of vendor terms | Runner refuses data or output folders inside the repository |

Alternatives considered:

- **Random non-dip baseline** (event study): rejected; the claim compares dips with dips.
- **Fitted surge threshold**: rejected; look-ahead. The strict rule uses a trailing percentile.
- **Expected-move touch as the outcome**: rejected for this card; it needs a daily expected move per session from
  another data set. A follow-up can add it.
- **Regression or strata by dip minute**: rejected; strata of this sample are too small. Dip minutes are reported.
- **SPX flow as the primary tape**: rejected; the knowledge base names SPY, and SPX has fewer vetoed dips (39).
- **Postgres table `flow_net_drift`** (migration 0077): rejected; it lives on the trading server and is filled by the
  live collector, while the files on the rig hold 22 months and are the inputs the flow control study already hashed.
- **Extend the `flow_control` package**: rejected; that study is frozen by its own spec hash.
- **Import `permutation_test`**: rejected; it pulls the `order_flow_amt` import chain into a standard-library study.
  The algorithm is copied (section 6).

## 8. Results

Filled after the single run; the text above this heading does not change after it.

Single run on 2026-12-14, commit `8342462b0991770ecb04df381390bd8047f021c3` (local; same study files as the first commit
of this branch after the rebase), design hash `7beacd55b1295bc3…`,
463 sessions, second half from 2025-12-10. Full tables: [README](../../../../research/backtests/fom-netflow-veto/README.md#results-single-run-2026-12-14).

**Verdict: not supported.** Primary cell: 69 vetoed and 88 other dips; vetoed mean +0.050%, other mean -0.108%;
lift -0.158% (95% interval -0.405% to +0.089%); p 0.886. G1 passed (37/48 and 32/40 per half); G2, G3, G4 and G5
failed. All eight to-close cells have a negative lift. The eight next-close cells (no gate) all have a positive lift;
none is significant after Holm. No deviation from this design occurred.

Editorial change after the run: in section 1 the gap analysis path lost its code formatting, because that file exists
only on another branch and `bun run docs:check` requires backticked paths to exist. No definition changed. The design
hash moved from `7beacd55b1295bc3eabf75bb539804e32f2729229aa4cc38773ff045ed59e6d0` (recorded in `results.json`) to the
value in `DESIGN_SHA256`.

## Detailed Implementation Plan

### Files

| File | Change |
| --- | --- |
| `services/research/strategies/fom_netflow_veto/__init__.py` | Create. Empty package marker. |
| `services/research/strategies/fom_netflow_veto/study.py` | Create. The functions of the contract below. |
| `services/research/tests/test_fom_netflow_veto.py` | Create. Synthetic sessions only. |
| `services/research/tests/ci-suites.txt` | Add the line tests/test_fom_netflow_veto.py (paths in that file are relative to `services/research`) after the line for the flow control nautilus suite. |
| `research/backtests/fom-netflow-veto/run.py` | Create. Runner (algorithm below). |
| `research/backtests/fom-netflow-veto/README.md` | Create. How to run, data, method, limits, results tables. |
| `docs/vertex-rebuild/designs/vertex-fom-netflow-veto-backtest/design.md` | Create. This pre-registration. |
| `docs/vertex-rebuild/designs/vertex-fom-netflow-veto-backtest/before-after.svg`, `data-flow.svg` | Create. Infographics. |
| `docs/vertex-rebuild/designs/vertex-fom-netflow-veto-backtest/zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`, `implementation_readiness_report.md`, `intermediate_zoom_out_report.md`, `goldfish_review_report.md`, `consolidated_review_report.md` | Create. EGM review reports. |

### Data contract of `study.py`

If this contract differs from sections 5 and 6, sections 5 and 6 apply. `study.py` imports only the standard library
and `DriftMinute` from `strategies.flow_control.control`.

- `Session(day: str, price: tuple[float, ...], spy: tuple[DriftMinute, ...], spx: tuple[DriftMinute, ...])`, frozen
  dataclass; `price` is the SPY `TickerSession.price`, `spy` and `spx` the `TickerSession.minutes`.
  `Session.flow(ticker)` returns `spy` or `spx` and raises `ValueError` for another ticker.
- `Event(day: str, half: 1 | 2, size: float, rule: "simple" | "strict" | "calls_only", flow: "SPY" | "SPX",
  vetoed: bool, minute: int, gaps: int, to_close: float, next_close: float | None)`, frozen dataclass.
  `Event.outcome(horizon)` with `horizon` in `"to_close"`, `"next_close"`, `"to_close_scaled"`; another value raises
  `ValueError`.
- `cumulative(minutes, bars=386) -> (C, P)`; `find_dip(price, size) -> int | None`; `rises(P) -> list[float]`;
  `q80(values) -> float` (raises `ValueError` on an empty list); `gaps(minutes, m) -> int`.
- `veto(C, P, m, threshold: float | None = None) -> bool`: `None` is the simple rule; a number is the strict rule.
  `calls_only(C, m) -> bool` is the ablation (`C[m] < 0`).
- `events(sessions, next_day: Mapping[str, str]) -> list[Event]`: one event per (loaded session, dip size, rule, flow
  ticker) where the session has a dip of that size; no strict event for the first 20 sessions; `next_close` is `None`
  when `next_day[day]` is not a loaded session.
- `permutation(other, vetoed, n=20000, seed=20261214) -> float | None`; `holm(pvalues) -> list[float | None]`.
- `summary(events, horizon) -> {other, vetoed, otherMean, vetoedMean, otherMedian, vetoedMedian, otherShareUp,
  vetoedShareUp, lift, liftLow, liftHigh, otherMeanMinute, vetoedMeanMinute, otherMeanGaps, vetoedMeanGaps}`.
- `cell(events, flow, size, rule, horizon) -> {flow, size, rule, horizon, full, half1, half2, p, holm}`.
- `verdict(primary: cell, spx: cell, sensitivity: cell, scaled: cell) -> {G1, G2, G3, G4, G5: bool, verdict:
  "supported" | "not supported" | "inconclusive"}`.
- `study(sessions, next_day) -> {sessions, firstDay, lastDay, halfSplitDay, events, dipsAtTen, grid, primary, spx,
  ablation, sensitivity, scaled, verdict}`; `events` is a count. The result holds no per-event rows.
- `design_sha256(path: Path = DESIGN) -> str` over the text above `## 8. Results`; constant `DESIGN_SHA256`.

### `run.py` algorithm

1. `ROOT = Path(__file__).resolve().parents[3]`; put `services/research` on `sys.path`; import
   `strategies.flow_control.data`, `strategies.flow_control.download.outside_repository`,
   `strategies.fom_netflow_veto.study` and `strategies.imom.data.is_closed`, `is_early_close`.
2. `root = outside_repository(data.data_root(args.data), ROOT)`.
3. Refuse when `study.design_sha256() != study.DESIGN_SHA256`.
4. For each day of `data.candidate_days(root)`: skip early closes; call `data.read_ticker` for SPY and SPX; keep the
   day only when both return a `TickerSession`; count the skip reasons.
5. `next_day[day]` = the next weekday after `day` that `is_closed` does not mark closed.
6. Data hash = `data.data_hash(data.data_manifest(files))` over the SPY and SPX part files (`TickerSession.files`) of
   the loaded sessions.
7. `--dry-run`: print the session counts, the skip reasons, the data hash and the vetoed and other counts per half of
   the primary cell; exit non-zero when the session count is not 463. The real run also refuses another count.
8. Real run: refuse any uncommitted change to a tracked file (`git status --porcelain --untracked-files=no`); refuse
   when `<out>/results.json` exists; run `study`; add `commit`, `designSha256`, `dataHash`, `generatedAt`, `skipped`,
   `earlyCloses`, `derivedTotalSessions`, `permutations`, `seed`; write `results.json` and `index.html` (values
   escaped with `html.escape`) to `--out` (default `~/Documents/reports/web/vertex-fom-netflow-veto/`, through
   `outside_repository`).

### Steps

1. Write tests for each function on small synthetic sessions: window edges (minute 30, 330, 331), entry at `m + 1`, a
   strict threshold from earlier sessions only, an odd session count for the halves, the SPX veto at the SPY dip
   minute, missing and out-of-range minutes, a permutation with clearly separated groups (p below 0.05), a fixed Holm
   vector with an empty `p`, each verdict value and each gate, and the design hash.
2. Implement `study.py` until the tests pass. From `services/research`, with a Python 3.12 venv built from
   `requirements-linux-py312.lock`: `python -m pytest -q tests/test_fom_netflow_veto.py`. Branch coverage of
   `strategies/fom_netflow_veto/` must be 100%, measured with `coverage` installed only in that local venv (no lock
   change): `python -m coverage run --branch --include='strategies/fom_netflow_veto/*' -m pytest -q
   tests/test_fom_netflow_veto.py && python -m coverage report -m`.
3. Run `run.py --dry-run` on the rig (algorithm step 7).
4. Set `DESIGN_SHA256`, commit, run once; copy the verdict, the gate table and the 16-cell grid into the README and
   section 8.
5. `VERTEX_RESEARCH_PYTHON="$(uv python find 3.12)" bash scripts/ci/research-python.sh` must pass (it checks the
   `ci-suites.txt` listing); then push (the hook runs `bun run verify:prepush`) and open the PR.
