# Bearish / Downtrend Defined-Risk Options Sleeve Backtest

Research-only historical backtest comparing pre-registered defined-risk bearish vertical option sleeves on liquid `SPY` and `QQQ` chains (`2007-01-03` through `2026-12-14`), plus an isolated 3-ETF `+GLD` defensive comparison arm (`2009-06-02` through `2026-12-14`).

- **Design document:** [`docs/specs/research/bearish-options-sleeve.md`](../../../docs/specs/research/bearish-options-sleeve.md)
- **Package:** `services/research/strategies/bearish_options_sleeve/`
- **Tests:** `services/research/tests/test_bearish_options_sleeve.py`, `services/research/tests/test_bearish_options_sleeve_nautilus.py`

## Run

```bash
~/.local/share/vertex/nautilus-venv/bin/python research/backtests/bearish-options-sleeve/run.py \
  --data ~/.local/share/vertex/golive-data \
  --capital 100000 \
  --out ~/Documents/reports/web/vertex-bearish-options-sleeve/work/results.json
```

Pass `--no-nautilus` to run only the pure-Python reference ledger without `nautilus-trader==1.227.0`.

## Unit and Parity Tests

```bash
cd services/research
VERTEX_REQUIRE_NAUTILUS=1 ~/.local/share/vertex/nautilus-venv/bin/pytest \
  tests/test_bearish_options_sleeve.py tests/test_bearish_options_sleeve_nautilus.py
```

## Publish Dark Mobile Report

```bash
report-page \
  ~/Documents/reports/web/vertex-bearish-options-sleeve/work/report.md \
  vertex-bearish-options-sleeve
```
