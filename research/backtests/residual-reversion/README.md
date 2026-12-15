# Residual reversion (ES / NQ / ZN, reel Dg-TNT-hA3o)

Research only: no orders. Pre-registered design, rules and verdict:
[docs/vertex-rebuild/designs/vertex-reel-residual-reversion/design.md](../../../docs/vertex-rebuild/designs/vertex-reel-residual-reversion/design.md).
Logic: `services/research/strategies/residual_reversion/study.py`; tests:
`services/research/tests/test_residual_reversion.py`.

## Run

1. Fetch the bars (read-only IBKR history service; about 45 paced requests):

   ```bash
   set -a; . ~/.config/vertex/research-lenses.env; set +a
   python3 research/backtests/residual-reversion/fetch_data.py
   ```

2. Check the counts (no P&L): `python3 research/backtests/residual-reversion/run.py --dry-run`
3. Commit everything, then run once: `python3 research/backtests/residual-reversion/run.py`.
   The runner refuses a changed design, uncommitted or untracked files of the study and an existing
   `results.json`.
4. Report page: `report-page ~/Documents/reports/web/vertex-residual-reversion/report.md vertex-residual-reversion`.

Outputs (outside the repository): `~/Documents/reports/web/vertex-residual-reversion/{results.json,report.md,equity.svg}`
and the bars in `data/`.

## Result (2026-12-15)

No edge. The reel's rules (V0) lost $4,428 net last week (38 trades) and $11,910 on train; the best train variant
(V5) and the round-2 variant (V8) lost on validation. Details: design section 12 and the report page
`/reports/vertex-residual-reversion/` on the tailnet. Round 2 (`--round 2`) writes to `<out>/round-2/`.
