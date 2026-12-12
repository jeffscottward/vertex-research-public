# Nautilus-Only Forward Paper Runner Seeded From Real Account Snapshot

![Before and after architecture showing the stateless PaperPath upgraded into a fail-closed broker-free ForwardPaperRunner with real-account snapshot seeding, standing risk and exit gates, SimulatedPaperVenue, optional Nautilus sandbox ledger mirror, and SQLite checkpoints](./before-after.svg)

Tracker card: `nautilus-forward-paper-runner`
Target branch: `origin/vertex/rebuild-darkfactory-20260921`
Existing paper path doc: [paper-deploy-path.md](../../paper-deploy-path.md)
Claimed code area: `services/execution/vertex_execution/paper_deploy/**`

## 1. Problem and Goal

`services/execution/vertex_execution/paper_deploy/` already provides a pure, in-memory vertical-spread paper path: `PaperRequest` (`request.py`) -> `PaperSpreadStrategy` (`strategy.py`) -> `PolicyPort` (`policy.py`) -> `SimulatedPaperVenue` (`venue.py`) -> `PaperPath` (`runner.py`) -> `decide_exit` (`exit_rule.py`, using `NyseCalendar` in `calendar.py`). It has four gaps that prevent forward paper trading of defined-risk option hedges against externally supplied live-market or daily read-only quote snapshots:

1. No read-only real-account snapshot seeder exists to track how simulated option hedges interact with actual baseline holdings, cash, NLV, and portfolio drawdown.
2. No durable checkpoint or daily mark-to-market ledger exists (`PaperPath` keeps open positions only in a process-local dict and has no public restore hook).
3. No forward scenario loop or CLI exists to evaluate bounce-entry trigger levels (starting with `XLE`, `XLF`, and `SPY` 30–45 DTE put debit spreads) against read-only quote snapshots.
4. Per-name option risk/premium caps (`2%` NLV for `< 365` DTE and `6%` NLV across all expiries including LEAPS `>= 365` DTE, plus `10%` portfolio-wide open option risk), explicit share/naked-short boundary checks on raw order candidates, and an explicit fail-closed zero-broker guard covering venue, policy, quote feed, and optional Nautilus sandbox mirroring are not yet wired into a forward runner.

**Goal:** Extend `services/execution/vertex_execution/paper_deploy/` with a broker-free forward paper runner (`ForwardPaperRunner`) wired on top of `SimulatedPaperVenue` and optional `nautilus_trader` (`SandboxExecutionClientConfig` guard + offline `BacktestEngine` ledger mirror). "Nautilus-only" means strictly local simulation (never an IBKR broker or IBKR paper gateway). Default backend (`simulated-paper`) runs with zero external packages in the base Python 3.12 lock; `--ledger nautilus-sandbox` adds live `nautilus_trader==1.227.0` cash-ledger reconciliation.

## 2. Scope and Non-Goals

### In Scope

- Minimal, backward-compatible serialization/restore hooks on existing pure modules (`PaperRequest.to_record()`, `PaperPath.restore_position()` / `restore_opened_intent()`, `SimulatedPaperVenue.sequence` / `restore_sequence()`). Existing pure modules stay signal-free and file-I/O-free.
- Fail-closed zero-broker guard (`broker_guard.py`) checking venue, policy, quote feed, loaded broker modules, and Nautilus sandbox-only config/client types.
- Read-only real-account snapshot seeder (`snapshot.py`) accepting `IbkrAccountSnapshot.to_dict()` (`infra/quant-vps/exec-node/runtime/nautilus/ibkr_account.py`) and canonical flat snapshot dicts, with three-layer portfolio valuation.
- Scenario loader (`scenario.py`) supporting stdlib TOML (`tomllib`) and a strict bounded YAML subset, plus an example YAML (`examples/put_debit_hedges.yaml`) for `XLE`, `XLF`, and `SPY` 30–45 DTE put debit spreads with bounce-entry triggers.
- Standing risk and options policy (`ForwardRiskPolicy` + `validate_defined_risk_option_candidate`) matching `arm_gate.py` v3 caps and `AGENTS.md` standing rules.
- Durable SQLite checkpoint and daily mark-to-market store (`checkpoint.py`) complying with `AGENTS.md` rule 13 (no tracked or app-stored JSON data files).
- Optional Nautilus offline ledger mirror (`nautilus_ledger.py`) verified against `nautilus_trader==1.227.0` in `services/research/tests/ci-suites-nautilus.txt`.
- Forward runner, read-only quote-feed loader, and CLI (`forward_runner.py`, `cli.py`, `__main__.py`).

### Non-Goals

- No deployment to QuantVPS (the trading VPS hosting the live exec node) and no edits under `infra/quant-vps/exec-node/`.
- No live IBKR order routing, no IBKR paper account login, and no broker socket connections.
- No TypeScript, web app, Drizzle migration, or oRPC contract changes.
- No auto-merging the PR: after fresh-context agent code review (`Agent review: <40-char SHA>`) and green CI, stop at green PR and post an owner-approval ask menu per the 2026-11-12 execution/paper-path merge gate (`vertex-pr182-owner-review`).

## 3. Architecture and Boundaries

### 3.1 Fail-Closed Zero-Broker Guard (`broker_guard.py`)

Called at construction and every runtime step (`ForwardPaperRunner.__init__`, `step`, `run_feed`, `NautilusSandboxLedger.__init__`, CLI startup). Raises `BrokerClientForbiddenError(code, detail)` with exact codes:

- `broker_venue_forbidden`: `type(venue) is not SimulatedPaperVenue` or venue exposes forbidden broker attributes.
- `broker_object_forbidden`: any injected `policy`, `quote_feed`, or `ledger` exposes forbidden broker attributes (`placeOrder`, `place_order`, `cancelOrder`, `cancel_order`, `reqIds`, `reqOpenOrders`, `ib_client`, `broker_client`, `execution_client`) inspected via `inspect.getattr_static` (never triggering side-effecting `__getattr__`), or whose `__class__.__module__` matches a forbidden prefix.
- `broker_module_loaded`: `assert_no_broker_modules_loaded(modules=None)` checks `modules` (default `sys.modules`), ignoring `None` tombstone entries, and fails if any key equals or starts with `<prefix>.` for `FORBIDDEN_MODULE_PREFIXES = ("ibapi", "ib_insync", "ib_async", "nautilus_trader.adapters.interactive_brokers", "nautilus_trader.live.node", "ib_gateway", "vertex_gateway", "vertex_execution.live", "run_live")`. No runtime bypass flag exists; unit tests pass an explicit `modules` dict to test rejection without polluting global `sys.modules`.
- `nautilus_client_not_sandbox`: `assert_nautilus_sandbox_only(obj)` requires `(type(obj).__module__, type(obj).__qualname__)` in `{("nautilus_trader.adapters.sandbox.config", "SandboxExecutionClientConfig"), ("nautilus_trader.adapters.sandbox.execution", "SandboxExecutionClient")}`.

### 3.2 Real-Account Snapshot Seeder & Three-Layer Accounting (`snapshot.py`)

`AccountSnapshotSeed.from_mapping(raw)` reads either `IbkrAccountSnapshot.to_dict()` (`summary.NetLiquidation.USD`, `summary.TotalCashValue.USD` or `CashBalance.USD`, `positions[]`, `captured_at_epoch`, `market_values_status`, `account_masked`) or canonical flat dicts (`nlv`, `cash`, `as_of`, `positions[]`, `market_values_status`, `account_masked`).

**Fail-closed validation:**

- Finite `Decimal` values only; `seed_nlv > 0`; maximum input size `8 MiB`.
- Rejects unmasked IBKR account IDs matching `^(?:[UDFIQ]|D[UFI])[0-9]{4,12}$` recursively across top-level `account`/`account_masked` and every position row's `account`/`account_masked`.
- When `positions` is non-empty, requires `market_values_status == "complete"` (rejects `"partial"` and `"unavailable"`), `currency == "USD"`, and finite `market_value` (or computable `quantity * market_price * multiplier`) on every position.

**Baseline valuation & option mark keys:**

- Stock/ETF (`STK`) mark key: `"SYMBOL"` (falls back to `MarketSnapshot.spots[symbol]`).
- Option (`OPT`) mark key: `"SYMBOL:YYYYMMDD:C|P:STRIKE"` (normalised plain strike string, e.g., `"SPY:20261218:P:690"`, falls back to matching `OptionChainQuote` mid `(bid + ask) / 2`).
- Holdings without a fresh mark in a narrow quote feed (or non-`STK`/`OPT` instruments such as `CASH`/`BOND`) carry forward their last known value (initialised to `seed_value`) and record their keys in `BaselineValuation.stale_keys` so baseline NLV never drops falsely to zero.

**Closed-form three-layer accounting equations (all `Decimal`):**

- `baseline_pnl = sum(current_value - seed_value for pos in baseline_positions)`
- `baseline_nlv = seed_nlv + baseline_pnl`
- `overlay_cash` starts at `Decimal("0")` (incremental overlay cash flow; never double-counts `seed_cash`).
  - On open fill: `overlay_cash += open_fill.net_cash` (`net_cash = gross_cash - fees`, already net of fees); `overlay_fees += open_fill.fees`.
  - On close fill: `overlay_cash += close_fill.net_cash`; `overlay_fees += close_fill.fees`; `overlay_realized_pnl += close_fill.net_cash - held.entry_cost`.
  - On OTM expiry: `overlay_realized_pnl += -held.entry_cost` (cash flow is `0`).
  - `overlay_fees` is informational (already deducted inside `net_cash`, `entry_cost`, and `realized_pnl`; never subtracted twice).
- Open spread mark (`SpreadMark.close_value`, liquidation value net of estimated closing fees):
  - `gross_close = (long_leg.bid - short_leg.ask) * multiplier * quantity` (works identically for debit spreads `> 0` and credit spreads `< 0`, matching `exit_rule.py`).
  - `est_close_fees = estimate_leg_fee(long_leg.bid, qty) + estimate_leg_fee(short_leg.ask, qty)` using `PaperVenueModel`.
  - `close_value = gross_close - est_close_fees`.
  - `overlay_unrealized_pnl = sum(last_close_value - held.entry_cost for open_pos)` (when quotes for an open spread are missing on a step, carries forward the last known `close_value`, initialised to `held.entry_cost`).
- `overlay_total_pnl = overlay_realized_pnl + overlay_unrealized_pnl`
- `combined_nlv = baseline_nlv + overlay_total_pnl`
- `combined_pnl = baseline_pnl + overlay_total_pnl`
- `high_water_nlv` starts at `seed_nlv`; updated each step to `max(high_water_nlv, combined_nlv)`.
- `drawdown_usd = max(Decimal("0"), high_water_nlv - combined_nlv)` (non-negative).
- `drawdown_pct = (drawdown_usd / high_water_nlv * Decimal("100"))` if `high_water_nlv > 0` else `Decimal("0")`.
- `current_nlv` supplied to risk gates and `PaperPath.open` is `combined_nlv` computed **after** same-step exits settle.

### 3.3 Standing Risk and Options Policy (`forward_runner.py`)

Two clean boundaries keep `PolicyPort = Callable[[ComboOrder], PolicyDecision]` pure:

1. **Pre-strategy candidate validator (`validate_defined_risk_option_candidate`):**
   - Accepts `RawOrderCandidate` (symbol, sec_type, structure, legs, quantity).
   - Rejects share orders (`sec_type` in `{"STK", "STOCK", "EQUITY"}` or `structure` in `{"shares", "stock", "longStock", "shortStock"}`) with `PolicyDecision(False, "shares_forbidden", ...)`.
   - Rejects single short option legs, spreads lacking a protective long leg, or `short_quantity > long_quantity` with `PolicyDecision(False, "naked_short_forbidden", ...)`.
   - Rejects any structure outside `STRUCTURES` with `PolicyDecision(False, "structure_not_defined_risk", ...)`.
2. **`ForwardRiskPolicy(PolicyPort)` with immutable per-step `RiskContext`:**
   - Bound per step via `policy.for_context(RiskContext(current_nlv, as_of_date, open_positions, baseline_seed))` and optionally delegates to an inner `PolicyPort` (e.g., `ArmGatePolicy`).
   - Close orders (`order.kind == "close"`) bypass entry caps (only risk-reducing) and still run the inner policy.
   - **Hard `2%` per-spread max-loss gate:** refuses (`max_loss_exceeded`) if `order.max_loss_total > current_nlv * Decimal("0.02")` (exact `Fraction` math, matching `strategy.py`).
   - **Per-name caps matching `arm_gate.py`:**
     - Measure every simulated open spread's risk using positive `position.max_loss_total` (never signed `entry_cost`, so credit spreads are measured accurately).
     - Measure baseline `OPT` positions in `symbol`: long option risk = `abs(seed_or_current_market_value)`; paired baseline vertical short = `abs(short_strike - long_strike) * multiplier * qty`; unpaired baseline short option or missing expiry/strike metadata fails closed (`baseline_option_risk_unknown`).
     - Classify DTE dynamically at `(expiry - as_of_date).days` (`>= 365` = LEAPS, `< 365` = short-dated).
     - Short-dated open order (`< 365` DTE) must pass BOTH `symbol_short_dte_risk + order_risk <= short_dte_cap_pct% * current_nlv` (`premium_cap_exceeded`, cap `<= 2%`) AND `symbol_all_expiries_risk + order_risk <= leaps_cap_pct% * current_nlv` (`leaps_premium_cap_exceeded`, cap `<= 6%`).
     - LEAPS open order (`>= 365` DTE) must pass `symbol_all_expiries_risk + order_risk <= leaps_cap_pct% * current_nlv` (`leaps_premium_cap_exceeded`, cap `<= 6%`).
   - **Portfolio-wide open risk cap:** total simulated + baseline option risk across all symbols + `order.max_loss_total <= total_open_risk_cap_pct% * current_nlv` (default `10%`, ceiling `10%`; refusal code `portfolio_risk_cap_exceeded`).
3. **Automated exit-rule enforcement:**
   - On every `step(market_snapshot)`, evaluates exits on ALL open positions FIRST via `PaperPath.evaluate_exit(..., roll_due=...)` (`decide_exit` using built-in `NyseCalendar`):
     - Loser cut: 3 NYSE trading sessions before expiry session at exit time (15:45 ET, or 12:45 ET on early-close days) when `close_value - entry_cost < 0`.
     - Expiry day winner close: at exit time on expiry session, close any ITM/ATM spread (or missing spot, fail-safe); expire OTM spreads with zero cost.
     - Past expiry: emit `alert` (`past_expiry`).
   - Exits settle synchronously in `step()` and immediately free `max_position` and per-name cap capacity before bounce entries are evaluated.

### 3.4 Bounce-Entry Triggers, Option Selection & `--quotes` Schema (`scenario.py`, `forward_runner.py`)

- **Scenario config (`scenario.py`):** Loads TOML (`tomllib`) or strict bounded YAML (`parse_simple_yaml`, max `256 KiB`, rejects duplicate keys, tabs, anchors, and unsupported tokens with line numbers). Each `SleeveSpec` converts cleanly into an approved `PaperRequest(mode="paper", status="approved")` with `limits` (`max_order_size`, `max_position`, `max_orders_per_minute`, `daily_loss_limit`).
- **Bounce-entry trigger (`BounceEntryRule`):**
  - `trigger_spot: Decimal`, `direction: Literal["rebound_to_or_above", "pullback_to_or_below"]`, `require_cross: bool = False`, `cooldown_trading_days: int = 1`, `max_open_positions: int = 1`.
  - When `require_cross=True`: fires only after observing a prior spot on the opposite side of `trigger_spot` (`< trigger_spot` for rebound; `> trigger_spot` for pullback), resets `cross_armed = False` after a fill, and re-arms once spot moves back to the opposite side.
  - Cooldown counts NYSE trading sessions since `last_entry_date` (updated only on actual `opened` fill, not on refusals).
- **Deterministic strike selection:**
  - Filters `option_chains[symbol]` by `right`, `dte_min <= dte <= dte_max`, `ask > bid >= 0`, `ask_size > 0`, `bid_size > 0`.
  - Expiry: closest to `dte_target` (tie -> earlier expiry).
  - Anchor strike: closest to `abs(quote.delta) - anchor_delta` when `delta` is present (accepts signed `-0.45` or unsigned `0.45`), else closest to `spot` (tie -> higher strike for puts, lower for calls).
  - Wing strike: target distance is `width_value` when `width_unit == "price"`, or `spot * implied_vol * sqrt(dte / 365) * width_value` when `width_unit == "sigma"` (refuses selection if `implied_vol` missing). Must satisfy `strikes_fit(structure, long_strike, short_strike)`. Closest to target distance (tie -> narrower width, then higher strike).
  - Net limit:
    - Debit spreads: `raw = (long.ask - short.bid) + (2 * slippage_ticks * tick_size) + (long.ask + short.bid) * slippage_bps / 10000`, rounded up to `tick_size`; skip if `raw <= 0` or `raw > width * max_net_debit_pct_of_width` (default `0.75`).
    - Credit spreads: `raw = (short.bid - long.ask) - (2 * slippage_ticks * tick_size) - (long.ask + short.bid) * slippage_bps / 10000`, rounded down to `tick_size`; skip if `raw <= 0` or `raw < width * min_net_credit_pct_of_width` (default `0.15`).
  - Deterministic `intent_id`: `f"{sleeve.request_id}:{ny_date.isoformat()}:{expiry.isoformat()}:{long_strike}:{short_strike}"`.
- **`--quotes <path>` schema (`load_market_snapshots`):**
  - Accepts UTF-8 JSON (`{"steps": [...]}` or `[...]`) or TOML (`[[steps]]`), max `32 MiB`, without hardcoding `.json` filenames in runtime code (CLI user-supplied input, not repo-tracked app data; complies with `AGENTS.md` rule 13 and `scripts/ci/json-data.ts`).
  - Each `MarketSnapshot`: `as_of` (ISO-8601 TZ datetime), `spots: dict[str, Decimal]`, `option_chains: dict[str, tuple[OptionChainQuote, ...]]`, `baseline_marks: dict[str, Decimal]`, `roll_due_positions: frozenset[str]`.
  - Each `OptionChainQuote`: `symbol`, `expiry` (ISO date), `right` (`"call"|"put"`), `strike`, `bid`, `ask`, `bid_size`, `ask_size`, `observed_at` (optional ISO datetime, defaults to `as_of`), `delta` (optional `Decimal`), `implied_vol` (optional `Decimal`).

### 3.5 Durable SQLite Checkpoints and Daily MTM (`checkpoint.py`)

Single SQLite database (WAL mode, `PRAGMA foreign_keys = ON`, explicit `transaction()` context manager and `close()` method). All monetary `Decimal` amounts stored as exact `TEXT` strings (never `REAL`). Five tables:

- `runner_meta` (`id INTEGER PRIMARY KEY CHECK (id = 1)`, `run_id`, `schema_version`, `venue_id`, `ledger_backend`, `scenario_name`, `snapshot_sha256`, `created_at`, `updated_at`, `last_step_seq`, `venue_sequence`, `overlay_cash`, `overlay_realized_pnl`, `overlay_fees`, `high_water_nlv`, `prior_spots_payload`, `sleeve_state_payload`, `last_marks_payload`, `state_hash`).
- `account_seed` (`id INTEGER PRIMARY KEY CHECK (id = 1)`, `seed_nlv`, `seed_cash`, `captured_at`, `snapshot_sha256`, `account_masked`, `positions_payload`).
- `positions` (`position_id PRIMARY KEY`, `request_id`, `symbol`, `strategy_id`, `structure`, `status`, `expiry`, `long_strike`, `short_strike`, `quantity`, `entry_cost`, `entered_on`, `opened_at`, `loser_checked_on`, `close_attempts`, `max_loss_total`, `realized_pnl`, `open_order_payload`, `open_fill_payload`, `close_fill_payload`, `request_payload`).
- `events` (`seq INTEGER PRIMARY KEY AUTOINCREMENT`, `as_of`, `operation`, `outcome`, `reached`, `refusal_stage`, `refusal_code`, `refusal_detail`, `symbol`, `position_id`, `realized_pnl`, `payload`).
- `daily_mtm` (`trading_date PRIMARY KEY`, `as_of`, `baseline_nlv`, `baseline_pnl`, `overlay_cash`, `overlay_realized_pnl`, `overlay_unrealized_pnl`, `overlay_fees`, `overlay_total_pnl`, `combined_nlv`, `combined_pnl`, `high_water_nlv`, `drawdown_usd`, `drawdown_pct`, `open_positions_count`, `state_hash`).

**Resume & Determinism:**

- `ForwardPaperRunner.resume()` checks `scenario_name` and `snapshot_sha256` against `runner_meta` (fails closed on mismatch), restores `SimulatedPaperVenue` sequence, restores all `positions` (`status == 'open'` into `PaperPath.restore_position(...)` and ALL `position_id`s into `PaperPath.restore_opened_intent(...)`), restores `overlay_cash`, `overlay_realized_pnl`, `overlay_fees`, `high_water_nlv`, `prior_spots`, `sleeve_state`, and `last_marks`.
- `compute_state_hash(...)` hashes a canonical sorted JSON object of `(snapshot_sha256, scenario_name, venue_sequence, overlay_cash, overlay_realized_pnl, overlay_fees, high_water_nlv, sorted open/closed positions, latest daily_mtm)` — excluding wall-clock `created_at`/`updated_at` — guaranteeing identical `state_hash` across replays and restarts.

### 3.6 Optional Nautilus Sandbox Ledger Mirror (`nautilus_ledger.py`)

- Lazily imports `nautilus_trader` only when `ledger_backend == "nautilus-sandbox"`.
- Verifies sandbox-only client configuration by instantiating and checking `SandboxExecutionClientConfig(venue="SIMPAPER", starting_balances=[f"{starting_cash} USD"], oms_type="NETTING", account_type="CASH")` through `assert_nautilus_sandbox_only` (zero live or IBKR adapters).
- Mirrors all persisted `PaperFill` legs deterministically inside an offline `nautilus_trader.backtest.engine.BacktestEngine` (`Venue("SIMPAPER")`, `OmsType.NETTING`, `AccountType.CASH`, `allow_cash_borrowing=True`, 9-decimal `USDX` ledger currency matching `services/research/nautilus_backtest/academy/engine.py`, `starting_cash = seed_nlv`, and a custom `FeeModel` returning each `LegFill.fee` verbatim).
- OTM `expired` positions have no `PaperFill` (zero cash flow) and are skipped in fill replay.
- `reconcile_cash(expected_overlay_cash)` replays all recorded fills (making `resume()` deterministic) and asserts `abs((ending_cash - starting_cash) - expected_overlay_cash) <= Decimal("0.01")`, raising `NautilusLedgerMismatchError` on divergence.

## 4. Alternatives Considered

1. **Single-engine `SimulatedPaperVenue` vs. optional Nautilus mirror vs. Nautilus-only `BacktestEngine`:**
   - *SimulatedPaperVenue alone:* simplest, zero deps, but omits Nautilus `SandboxExecutionClient` / offline ledger parity requested by the task.
   - *Nautilus `BacktestEngine` alone:* requires `nautilus_trader` in the base Python 3.12 CI lock (`ci-suites.txt`), breaking base offline execution tests.
   - *Chosen (dual-backend with `simulated-paper` default + `nautilus-sandbox` mirror):* preserves zero-dep base CI while verifying real `nautilus_trader==1.227.0` sandbox guard and cash-ledger parity in `ci-suites-nautilus.txt`.
2. **Reuse `ArmGatePolicy` exclusively vs. self-contained `ForwardRiskPolicy` + optional inner `ArmGatePolicy`:**
   - *`ArmGatePolicy` alone:* depends on `infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py` reading snapshot JSON files from disk and fails when `services/execution` runs standalone.
   - *Chosen:* `ForwardRiskPolicy` replicates exact `arm_gate.py` caps in pure memory with zero disk JSON coupling while wrapping any optional inner `PolicyPort` (including `ArmGatePolicy`).
3. **Local SQLite checkpoints vs. PostgreSQL (`AGENTS.md` rule 6):**
   - *PostgreSQL:* requires a live database server and Drizzle migrations for an offline research/paper CLI tool.
   - *Chosen:* stdlib `sqlite3` fits a standalone offline CLI under `services/execution/` while obeying rule 13 (zero JSON data files on disk).
4. **TOML-only vs. TOML + strict bounded YAML:**
   - *TOML-only:* simpler, but the task explicitly asks for an example scenario YAML.
   - *Chosen:* support stdlib `tomllib` plus a small fail-closed YAML subset parser (rejecting anchors/tabs/duplicate keys) with a `256 KiB` cap.
5. **Offline simulated venue vs. IBKR paper gateway:**
   - *IBKR paper gateway:* requires a second gateway login and touches broker infrastructure (explicitly forbidden by task hard constraint).
   - *Chosen:* strictly broker-free offline simulation.

## 5. Risks, Limits, and Mitigations

- **Simulation fidelity limits:** `SimulatedPaperVenue` does not model queue position, partial fills, combo-book midpoint matching, broker margin, early assignment, or pin risk (`docs/vertex-rebuild/paper-deploy-path.md`). Mitigation: documented explicitly in reports and CLI output; 15:45 ET expiry-day close avoids exercise.
- **Crash consistency between SQLite and Nautilus mirror:** SQLite commits each step atomically inside `with store.transaction():`; `NautilusSandboxLedger` derives its state by replaying persisted fills from SQLite, so a crash never leaves divergent ledgers.
- **Unmasked account data leak:** Public repo (`jeffscottward/vertex-research-public`) forbids real account numbers. Mitigation: recursive regex rejection in `snapshot.py`, synthetic fixtures only in tests, verified by `public-names` CI check.
- **Missing baseline marks / corporate actions:** Narrow ETF quote feeds (`XLE`/`XLF`/`SPY`) may omit unrelated holdings in a seeded account; corporate actions are not modeled. Mitigation: carry forward last mark and surface `stale_baseline_keys` explicitly on every step.
- **JSON-data CI gate (`scripts/ci/json-data.ts`):** Any `.json`/`.jsonl` filename literal in runtime `.py` or `.yaml` under `services/` fails `bun run test:json-data`. Mitigation: zero `.json` literals in runtime code, docstrings, CLI help text, and `examples/put_debit_hedges.yaml`; SQLite for persistence.
- **Intraday `daily_mtm` upsert:** Upserting `daily_mtm` by `trading_date` preserves end-of-day marks while `high_water_nlv` tracks peak intraday combined NLV (so `high_water_nlv` may exceed any persisted EOD row).

## Detailed Implementation Plan

### Target Scope & File Boundary

| Action | Repo-Relative Path | Purpose |
| --- | --- | --- |
| Modify | `services/execution/vertex_execution/paper_deploy/request.py` | Add `PaperRequest.to_record()` |
| Modify | `services/execution/vertex_execution/paper_deploy/venue.py` | Add `SimulatedPaperVenue.sequence`, `restore_sequence()`, `estimate_leg_fee()` |
| Modify | `services/execution/vertex_execution/paper_deploy/runner.py` | Add `PaperPath.restore_position()`, `restore_opened_intent()` |
| Create | `services/execution/vertex_execution/paper_deploy/broker_guard.py` | Fail-closed zero-broker guard |
| Create | `services/execution/vertex_execution/paper_deploy/snapshot.py` | Read-only account snapshot seeder & baseline valuation |
| Create | `services/execution/vertex_execution/paper_deploy/scenario.py` | Scenario schema, bounded YAML/TOML loader, `SleeveSpec -> PaperRequest` |
| Create | `services/execution/vertex_execution/paper_deploy/examples/put_debit_hedges.yaml` | Example `XLE`/`XLF`/`SPY` 30–45 DTE put debit spread bounce scenario |
| Create | `services/execution/vertex_execution/paper_deploy/checkpoint.py` | SQLite checkpoint & daily MTM ledger store + `compute_state_hash` |
| Create | `services/execution/vertex_execution/paper_deploy/nautilus_ledger.py` | Optional `nautilus_trader` sandbox guard + offline `BacktestEngine` cash reconciliation |
| Create | `services/execution/vertex_execution/paper_deploy/forward_runner.py` | `ForwardRiskPolicy`, candidate validator, `ForwardPaperRunner`, quote loader |
| Create | `services/execution/vertex_execution/paper_deploy/cli.py` | CLI (`run`, `status`, `validate`) |
| Create | `services/execution/vertex_execution/paper_deploy/__main__.py` | `python -m vertex_execution.paper_deploy` entrypoint |
| Modify | `services/execution/vertex_execution/paper_deploy/__init__.py` | Export public forward-runner symbols and update docstring |
| Modify | `docs/vertex-rebuild/paper-deploy-path.md` | Document forward runner, snapshot seeder, SQLite checkpoints, and CLI |
| Create | `services/execution/tests/test_forward_paper_runner.py` | Unit + integration suite (base lock, zero external deps) |
| Create | `services/research/tests/test_forward_paper_runner_nautilus.py` | Nautilus 1.227.0 sandbox guard & ledger parity suite |
| Modify | `services/research/tests/ci-suites.txt` | Register both new test suites |
| Modify | `services/research/tests/ci-suites-nautilus.txt` | Register `test_forward_paper_runner_nautilus.py` |

### Phasing & Checkpoints

- **Phase A (Core hooks, guard, snapshot, scenario):**
  - Update `request.py`, `venue.py`, `runner.py` (minimal pure hooks).
  - Implement `broker_guard.py`, `snapshot.py`, `scenario.py`, `examples/put_debit_hedges.yaml`.
  - *Checkpoint A:* Existing 110 paper_deploy tests still pass with `PYTHONDONTWRITEBYTECODE=1 pytest`.
- **Phase B (SQLite ledger, Nautilus mirror, forward runner, CLI):**
  - Implement `checkpoint.py`, `nautilus_ledger.py`, `forward_runner.py`, `cli.py`, `__main__.py`, `__init__.py`, and update `docs/vertex-rebuild/paper-deploy-path.md`.
  - *Checkpoint B:* CLI `validate` succeeds on `examples/put_debit_hedges.yaml`; `bun run test:json-data` reports 0 violations.
- **Phase C (Comprehensive tests & CI verification):**
  - Implement `services/execution/tests/test_forward_paper_runner.py` (all unit + integration cases: zero-broker guard, 2-leg spread fills/refusals, snapshot seeding & unmasked/partial rejection, share & naked-short refusal, 2% max-loss + 2%/6% per-name + 10% total risk caps, close-bypasses-entry-caps, 3-DTE loser & 15:45/12:45 ET expiry exit rules, `XLE`/`XLF`/`SPY` bounce triggers & cooldown/cross latch, SQLite checkpoint resume & `state_hash` determinism, CLI `validate`/`run`/`status` exit codes).
  - Implement `services/research/tests/test_forward_paper_runner_nautilus.py` (Nautilus `SandboxExecutionClientConfig` guard, non-sandbox rejection, `BacktestEngine` fill/cash reconciliation, base-venv missing-engine error path).
  - Register suites in `ci-suites.txt` and `ci-suites-nautilus.txt`.
  - *Checkpoint C:* Run:
    - `PYTHONDONTWRITEBYTECODE=1` pytest on `services/execution/tests/test_paper_deploy_*.py`, `services/execution/tests/test_forward_paper_runner.py`, and `services/research/tests/test_forward_paper_runner_nautilus.py` (with `VERTEX_REQUIRE_NAUTILUS=1` in `nautilus-venv`).
    - `bun run test:json-data`
    - `bun run verify:core` (and `public-names` / `directory-hygiene`).

### CLI Contract (`cli.py`)

- Invocation: `python -m vertex_execution.paper_deploy <subcommand>`
- Subcommands:
  - `validate --scenario <path> [--snapshot <path>]`: validates scenario (and optional snapshot); exit `0` on valid, `2` on validation error.
  - `run --scenario <path> --snapshot <path> --quotes <path> --checkpoint <sqlite3> [--ledger simulated-paper|nautilus-sandbox] [--resume]`: runs forward steps and prints JSON summary to stdout (`runId`, `steps`, `opened`, `closed`, `expired`, `refused`, `alerts`, `combinedNlv`, `combinedPnl`, `drawdownPct`, `stateHash`). Fails closed (exit `2`) if `--checkpoint` already exists without `--resume`, if `--resume` is passed for a missing checkpoint, or if `scenario_name`/`snapshot_sha256` mismatches on `--resume`. Exit `0` on clean run (refusals are normal risk-gate outcomes recorded in events), `1` on runtime/guard error, `2` on usage/validation error.
  - `status --checkpoint <sqlite3>`: prints JSON summary of latest checkpoint metadata, open positions, and daily MTM rows (handles 0 MTM rows gracefully); exit `0` on success, `2` if checkpoint missing/invalid.
