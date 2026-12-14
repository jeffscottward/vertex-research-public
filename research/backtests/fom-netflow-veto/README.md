# Market Net Flow dip-buy veto study (@figuringoutmoney #4)

Card `vertex-fom-netflow-veto-backtest`, 2026-12-14. Claim (Michael Silva, Instagram @figuringoutmoney; knowledge
base `trading/figuringoutmoney`, signal #4): do not buy an SPY dip while cumulative net put premium rises and
cumulative net call premium is below zero. The claim is untrusted research input. The study places no order, writes
nothing to Postgres and gives no trading authority.

Pre-registration, method and EGM review: [design.md](../../../docs/vertex-rebuild/designs/vertex-fom-netflow-veto-backtest/design.md).

## How to run

Use a Python 3.12 venv built from `services/research/requirements-linux-py312.lock`.

```sh
PY=<venv>/bin/python
# Session counts, skip reasons, data hash, primary-cell counts per half. Reads no outcome.
$PY research/backtests/fom-netflow-veto/run.py --dry-run
# The single run: refuses a changed design, an uncommitted tracked file and an existing results.json.
$PY research/backtests/fom-netflow-veto/run.py --out ~/Documents/reports/web/vertex-fom-netflow-veto
# Tests (synthetic data only), from services/research
$PY -m pytest -q tests/test_fom_netflow_veto.py
```

- Data: the QuantData net drift files of the flow control study on the research workstation
  (`~/.local/share/vertex-research-data/flow-control`, or `VERTEX_FLOW_CONTROL_DATA` / `--data`). No new download.
  Vendor data and outputs stay outside the repository.
- Code: `services/research/strategies/fom_netflow_veto/study.py` (standard library plus `DriftMinute`), tests in
  `services/research/tests/test_fom_netflow_veto.py` (100% line and branch coverage).

## Method (summary)

- Sessions: 463 full NYSE sessions, 2025-01-02 to 2026-11-13, where SPY and SPX flow both load.
- Dip: first minute from 10:00 to 15:00 where SPY is at least `d` below the open; `d` = 0.30%, 0.50%, 0.75%, 1.00%.
- Veto (simple rule): cumulative net calls below 0, cumulative net puts above 0 and higher than 30 minutes before.
  Strict rule: the 30-minute rise is also at or above the 80th percentile of the previous 20 sessions.
- Outcome: SPY return from the minute after the dip to 15:55 (gated); 15:55 to the next session's 15:55 (reported).
- Lift: mean return of the other dips minus mean return of the vetoed dips. The claim says lift > 0.
- Primary cell (the only confirmatory test): SPY flow, 0.50% dip, simple rule, to-close; one-sided permutation test,
  20,000 shuffles, seed 20261214. Holm covers the 15 other cells (reported only).

## Results (single run, 2026-12-14)

Commit `8342462b0991770ecb04df381390bd8047f021c3` (local, before the rebase; its study files are identical to the
first commit of this branch, "feat(research): pre-register net flow dip-buy veto study"), design hash `7beacd55b1295bc3…` (before one editorial change after the run; see design section 8), data hash `dbca8dbe5eb2cff1…`.
Report page on the rig: `~/Documents/reports/web/vertex-fom-netflow-veto/index.html`.

**Verdict: not supported.** At the primary cell the vetoed dips did not return less than the other dips. They returned
more: lift -0.158% (95% interval -0.405% to +0.089%), one-sided p 0.886.

| Gate | Result | Value |
| --- | --- | --- |
| G1 events (at least 30 and 30 per half) | pass | half 1: 37 vetoed, 48 other; half 2: 32 vetoed, 40 other |
| G2 lift > 0 in each half | fail | half 1 -0.248%, half 2 -0.052% |
| G3 p < 0.05 | fail | p 0.886 |
| G4 SPX flow lift > 0 | fail | -0.146% (39 vetoed, 118 other) |
| G5 robustness | fail | at most 10 missing minutes: -0.158%; time-scaled: negative |

Primary cell detail: vetoed mean +0.050% (median +0.050%, 57% positive), other mean -0.108% (median -0.020%, 45%
positive); mean dip minute 114 for both groups; no flow minute was missing before any primary dip.

All 16 SPY cells (vetoed/other count, means and lift on the full sample; lift per half; raw and Holm p):

| Cell | Vetoed/other | Vetoed mean | Other mean | Lift (95% interval) | Lift H1 | Lift H2 | p | Holm p |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.30% simple to_close | 92/132 | -0.022% | -0.038% | -0.016% (-0.207% to 0.176%) | -0.064% | 0.035% | 0.558 | 1.000 |
| 0.30% simple next_close | 92/130 | 0.130% | 0.144% | 0.014% (-0.296% to 0.323%) | -0.013% | 0.041% | 0.470 | 1.000 |
| 0.30% strict to_close | 61/151 | -0.009% | -0.043% | -0.034% (-0.242% to 0.173%) | -0.005% | -0.063% | 0.609 | 1.000 |
| 0.30% strict next_close | 61/149 | 0.018% | 0.197% | 0.179% (-0.146% to 0.504%) | 0.216% | 0.144% | 0.180 | 1.000 |
| **0.50% simple to_close (primary)** | 69/88 | 0.050% | -0.108% | -0.158% (-0.405% to 0.089%) | -0.248% | -0.052% | 0.886 | - |
| 0.50% simple next_close | 69/86 | 0.086% | 0.200% | 0.114% (-0.310% to 0.538%) | 0.150% | 0.070% | 0.318 | 1.000 |
| 0.50% strict to_close | 45/104 | 0.045% | -0.075% | -0.121% (-0.393% to 0.151%) | -0.124% | -0.116% | 0.786 | 1.000 |
| 0.50% strict next_close | 45/102 | -0.016% | 0.221% | 0.238% (-0.182% to 0.657%) | 0.376% | 0.103% | 0.181 | 1.000 |
| 0.75% simple to_close | 42/52 | 0.048% | -0.185% | -0.232% (-0.565% to 0.101%) | -0.330% | -0.137% | 0.904 | 1.000 |
| 0.75% simple next_close | 41/52 | -0.054% | 0.548% | 0.602% (-0.013% to 1.217%) | 0.766% | 0.422% | 0.032 | 0.484 |
| 0.75% strict to_close | 30/59 | 0.087% | -0.169% | -0.255% (-0.612% to 0.101%) | -0.379% | -0.217% | 0.905 | 1.000 |
| 0.75% strict next_close | 30/58 | -0.148% | 0.480% | 0.628% (-0.038% to 1.294%) | 0.701% | 0.712% | 0.036 | 0.506 |
| 1.00% simple to_close | 17/41 | 0.025% | -0.228% | -0.253% (-0.690% to 0.185%) | -0.359% | -0.130% | 0.828 | 1.000 |
| 1.00% simple next_close | 17/40 | 0.107% | 0.413% | 0.306% (-0.504% to 1.117%) | 0.499% | 0.034% | 0.296 | 1.000 |
| 1.00% strict to_close | 14/41 | -0.009% | -0.221% | -0.213% (-0.695% to 0.269%) | -0.427% | 0.018% | 0.758 | 1.000 |
| 1.00% strict next_close | 14/40 | -0.030% | 0.430% | 0.460% (-0.393% to 1.313%) | 0.509% | 0.712% | 0.222 | 1.000 |

Other reported rows: SPX flow next-close lift +0.206% (p 0.222); calls-only ablation (calls below 0 alone) to-close
lift -0.050% (p 0.645).

## Reading the result

- Same day (the claim's horizon): every to-close cell has a negative lift. After an intraday dip in the veto state,
  SPY did not fall further to 15:55 more than after other dips; in this sample it recovered slightly more.
- Next day (reported, no gate): the vetoed dips had lower close-to-next-close returns in all 8 cells. The two
  strongest (0.75% dips, raw p 0.032 and 0.036) are not significant after Holm (0.484 and 0.506). This is a lead for a
  separate pre-registered study, not a finding.
- No change follows for Vertex: the study gives no trading authority, and nothing in `/flow` or the order gates
  changes.

## Limits

- 463 sessions (2025-01-02 to 2026-11-13); only large lifts reach significance.
- SPY and SPX options flow stand in for Silva's market-wide flow; QuantData classifies buys and sells.
- 15:55 stands in for the close; SPY price only, no option payoffs or costs.
- Missing-minute counts of the SPX rows count SPX flow minutes; the gated G5 row uses SPY flow.
- `--permutations` has no effect on a dry run; the real run refuses any value other than 20,000.
- The expected-move target of the claim is not tested.
