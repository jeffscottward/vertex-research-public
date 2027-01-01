# The same backtest on Vertex and on QuantConnect's engine

Research only. The [design](../../../docs/vertex-rebuild/designs/quantconnect-compare/design.md) has the rule set and the reason for each case.

## Result (2026-12-31)

Vertex (NautilusTrader) and LEAN (build 18387, QuantConnect's engine, run locally) made the same trades in every case: the same entry dates, exit dates and prices.

| Case | Equal trades | Yearly return Vertex / LEAN | Sharpe Vertex / LEAN | Largest loss Vertex / LEAN |
| --- | --- | --- | --- | --- |
| `engine` (1993-2026) | 90 of 90 | 2.7663% / 2.7664% | 0.550073 / 0.550085 | -13.48% / -13.48% |
| `engine-same-cost` | 90 of 90 | 2.7663% / 2.7663% | 0.550073 / 0.550073 | -13.48% / -13.48% |
| `usual-order` (1998-2026) | 75 of 75 | 2.120% / 2.118% | 0.4349 / 0.4356 | -13.48% / -13.35% |
| `qc-sample` (1998-2021) | 58 of 58 | 2.124% / 2.248% | 0.4193 / 0.4438 | -13.46% / -13.12% |
| `frozen-window` (1998-2021) | 59 of 59 | 2.467% / 2.465% | 0.4896 / 0.4908 | -13.48% / -13.35% |

Every difference and its cause:

- **`engine` is just outside one limit.** The Sharpe gap is 0.000012 and the limit was 0.00001. Vertex takes the 5 basis points of a buy from all the money spent, and the LEAN algorithm takes them from the value of the shares. `engine-same-cost` uses the Vertex formula in LEAN, and the gap falls below 0.000000001.
- **`usual-order`:** LEAN buys whole shares and sizes them at the close before. When the open is higher, LEAN lends the missing cash without interest. The largest loan was 1.4% of the position.
- **`qc-sample`:** LEAN pays SPY dividends of 37,171 dollars in cash. Vertex does not count dividends. The order effect of `usual-order` is also in these numbers.
- **Prices:** Vertex on the frozen prices and Vertex on QuantConnect's sample prices share 53 entry dates. 6 trades are only on the frozen prices, 5 are only on the sample, and 2 have another exit date. The median close differs by 2.5 basis points and the largest close by 2.8%. Some early opens differ much more (2000-12-18: 132.06 and 111.00). These differences move the RSI across a limit. The price source changes the result more than the engine does.
- **Printed Sharpe ratio:** LEAN prints -0.098 for `engine`, because it subtracts a risk-free interest rate. In this case it also counts weekends and holidays as days without return, but scales with 252 days. Vertex prints 0.550. The trades are the same.

The sealed Vertex run of `engine`, which hides later days from the strategy, gave the same trades and equity as the normal run.

The 63 tests of `test_qc_ports_lean.py` also passed on the real LEAN, with none skipped.

Limits: one daily strategy on one instrument. This says nothing about option chains, minute bars or stop orders inside a bar. The QuantConnect website was not tested (owner decision, 2026-12-31).

## Run it

You need podman, NautilusTrader (`services/research` environment) and the LEAN source of tag `18387` for its `Data` folder. Keep the work folder outside the repository.

```bash
podman pull docker.io/quantconnect/lean@sha256:e62eb4c78502b99cf2979b93067080abb7c8c6e95adae510089aaff70c342299
python run.py freeze  --work "$WORK" --source SPY.csv --lean-data Lean/Data
python run.py vertex  --work "$WORK" --sealed   # the sealed run takes some minutes
python run.py lean    --work "$WORK"
python run.py compare --work "$WORK"
```

`freeze` prints the SHA-256 of both price files. This result used:

- frozen: `3efe1854cf8228c095a9b69e5426f71ba6963dba4d677a167fba0cf7383b487a`
- sample: `2e96bf23cc02d349b39e457b66be008086c10b04d7e7e3b34a5e8c8b70ec87e2`

`compare` exits with 0 when `engine-same-cost` is within the limits. It reports `engine` but does not use it for the exit code.

The live test of the older LEAN runner, in `services/research`:

```bash
VERTEX_REQUIRE_LEAN=1 VERTEX_LEAN_CMD=/path/to/quantconnect-compare/lean-offline python -m pytest tests/test_qc_ports_lean.py
```
