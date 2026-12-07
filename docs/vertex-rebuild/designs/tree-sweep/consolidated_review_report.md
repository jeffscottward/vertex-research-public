# Consolidated EGM Review Report: Directory-Tree & Modularization Sweep

- **Document reviewed:** `docs/vertex-rebuild/designs/tree-sweep/plan.md`
- **Review mode:** Consolidated report with all review rubrics (auto-selected per standing rule)
- **Resolution mode:** Auto-accept all `PROPOSE FIX` items (4 PROPOSE FIX applied, 1 CONTEST recorded and documented in `infra/README.md`, 0 DECLINE, 0 ESCALATE)

## Findings & Resolutions

1. **`PROPOSE FIX` (Applied)** — Three missed depth-dependent relative paths inside *infra/quantvps/*:
   - *infra/quantvps/restart-when-idle.sh:776* (`$SCRIPT_DIR/../../scripts/db-migrations-check.ts` -> `$SCRIPT_DIR/../../../scripts/db-migrations-check.ts`)
   - *infra/quantvps/recreate-tailnet-proxies.test.ts:464* (`here("../quant-vps/status/install-tailnet.sh")` -> `here("../status/install-tailnet.sh")`)
   - `infra/quantvps/README.md:77,79` (`../research-worker/README.md#web-restarts` -> `../../research-worker/README.md#web-restarts`; `../../docs/vertex-rebuild/nautilus-backtest-engine.md#dual-run-engine-comparison` -> `../../../docs/vertex-rebuild/nautilus-backtest-engine.md#dual-run-engine-comparison`)
2. **`PROPOSE FIX` (Applied)** — Protected subtree `infra/quant-vps/exec-node/README.md:66` retains a doc reference to *infra/quantvps/README.md*; explicitly noted in Section 1 as intentionally untouched to keep `infra/quant-vps/exec-node/` byte-identical.
3. **`PROPOSE FIX` (Applied)** — Explicitly state in Section 2 that `infra/README.md` is created as a new file documenting every `infra/` directory's target host and host-pinned unit paths.
4. **`PROPOSE FIX` (Applied)** — Replace the inline normalization snippet in Section 4 with the exact guarded logic (`base.length > 2 && base.endsWith("s") && !base.endsWith("ss")`).
5. **`CONTEST` (Recorded)** — `infra/openbb/` mixes host-role (`rig/`) and job-name (`freshness/`, `overdue/`) siblings. Kept intentional since `freshness` and `overdue` are QuantVPS-only monitors installing to `/opt/vertex-openbb-{freshness,overdue}`; target host for every `infra/openbb/*` subfolder is documented in `infra/README.md`.
