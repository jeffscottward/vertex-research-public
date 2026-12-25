# Infrastructure & Host Units (`infra/`)

Every deployment unit, systemd template, Docker Compose file, and host runbook lives here, organized by service or host.

## Directory map & target hosts

| Path | Target host | Purpose |
| --- | --- | --- |
| `infra/quant-vps/` | QuantVPS | Canonical execution-host directory: `web/` (`vertex-web.service`, Caddy proxy, idle-aware deploy/restart and ledger-backfill scripts, `engine-status/`), `lib/` (shared `deploy-blackout.sh` and `market-hours-guard.sh`, and the `install-node-collector.sh` helper used by the Node-bundled QuantVPS collectors), `exec-node/` (Docker Compose for IBKR Gateway + Nautilus Trader), `status/`, `history/`, `odte-quotes/`, `portfolio/`, `recovery/`, `research-lenses/`, `systemd/` |
| `infra/quant-vps/margin-alert/` | QuantVPS | Read-only margin use / stale margin data alert timer (installs to `/opt/vertex-margin-alert`) |
| `infra/openbb/rig/` | Rig | Scheduled OpenBB research data collector (`vertex-openbb.service`, `tick-runner`) |
| `infra/openbb/freshness/` | QuantVPS | OpenBB daily price / 1d bar freshness alert timer (installs to `/opt/vertex-openbb-freshness`) |
| `infra/openbb/overdue/` | QuantVPS | OpenBB & Smart Money source-overdue alert timer (installs to `/opt/vertex-openbb-overdue`) |
| `infra/flow/quant-vps/` | QuantVPS | SPY/ES sampled flow collector timer (installs to `/opt/vertex-flow`) |
| `infra/research-screen/quant-vps/` | QuantVPS | Scheduled research screen tick (installs to `/opt/vertex-research-screen`) |
| `infra/valuation-scan/quant-vps/` | QuantVPS | Weekday whole-market valuation scan collector (installs to `/opt/vertex-valuation-scan`) |
| `infra/sector-rotation/quant-vps/` | QuantVPS | Live sector rotation collector timer (installs to `/opt/vertex-sector-rotation`) |
| `infra/sector-rotation/` | Rig (inactive) | Legacy rig user-unit template (disabled; QuantVPS `quant-vps/` is live) |
| `infra/autopilot/` | QuantVPS / Rig | Autopilot tick timer aligned to `:00` with `vertex-flow.timer` |
| `infra/breadth-90/` | Rig | Breadth-90 collector user unit |
| `infra/engine-comparison-driver/` | Rig | Daily TypeScript-vs-Nautilus comparison driver user unit |
| `infra/golive-drafts/` | Rig | Go-live draft queue user unit (protected path) |
| `infra/leveraged-etf-spreads/` | Rig | Leveraged ETF spreads collector user unit |
| `infra/market-notes/` | Rig | Vertex market-note CLI helper & tests |
| `infra/option-chain/` | Rig | Option chain collector user units (leaders, forms-etfs, full) |
| `infra/paper-forward/` | Rig | Paper-forward tick user unit |
| `infra/price-alerts/` | Rig | Price & signal alert user units |
| `infra/quant-lab/` | Rig | SSRN paper search timer (`vertex-quantlab-ssrn.service`) |
| `infra/research-worker/` | Rig | Nautilus backtest worker service & venv setup |
| `infra/santa-checklist/` | Rig | FlexTiger Santa checklist monitor user unit (six signs, alerts to `#trading-alerts`; [spec](../docs/specs/research/flextiger-santa-checklist.md)) |
| `infra/rig/` | Rig | Rig engine-status & market-context push service |
| `infra/docker/` | Local dev / CI | PostgreSQL Docker Compose stack & deployment image policy |

## Host-pinned systemd unit paths

Do not move or rename these paths without coordinating a live host unit update:

- **`infra/quant-lab/ssrn-search.sh`** — referenced directly by `ExecStart=%h/Github/trading/vertex-research-platform/infra/quant-lab/ssrn-search.sh 10` in `infra/quant-lab/vertex-quantlab-ssrn.service`.
- **`infra/quant-vps/web/run-server.mjs`** — referenced by `ExecStart=/opt/vertex-web/bin/node /opt/vertex-web/current/infra/quant-vps/web/run-server.mjs` in `infra/quant-vps/web/vertex-web.service` (update installed unit via `infra/quant-vps/web/install-web-unit.sh`).
- **`infra/quant-vps/exec-node/`** and **`infra/golive-drafts/`** — owner-decision trading/execution paths; never reorganize in structure-only sweeps.
