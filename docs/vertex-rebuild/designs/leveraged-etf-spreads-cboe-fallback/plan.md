# Plan: Leveraged ETF Spread Collector Cboe 403 Fallback

![Before and after flow, verified Yahoo vs Nasdaq band open-interest parity (7 of 7 exact match), and NYSE session pacing timeline.](plan-overview.png)

- **Card:** `vertex-leveraged-etf-spreads-cboe-403`
- **Date:** 2026-12-01
- **Baseline:** `origin/vertex/rebuild-darkfactory-20260921` (`cad8149e3`)
- **Scope:** Research data collection and gate v2 offline build only. No order, execution, arming, risk-setting, Postgres, or live trading-unit path changes. No paid API or new dependency is added. Consistent with [openbb-option-iv-second-source/plan.md](../openbb-option-iv-second-source/plan.md), this plan does not bypass Cloudflare via proxies, Tailscale exit nodes, or browser impersonation; it falls back to Yahoo Finance through the pinned `yfinance==0.2.66` package.
- **Method Decision:** [kb-decision-record.md](kb-decision-record.md) (trading master rules and 7-ETF Yahoo vs Nasdaq cross-check).
- **Review:** Eight EGM Goldfish reviewers (consolidated full flow). Findings and resolutions are recorded in [consolidated_review_report.md](consolidated_review_report.md) and [goldfish_review_report.md](goldfish_review_report.md); this revision applies every `PROPOSE FIX`.

## Problem Statement

Every scheduled run of `research/backtests/leveraged-etf/spread_reads.py` since `2026-11-20` (7 NYSE sessions, 21 runs through `2026-12-01`) aborted at the Cboe `SPY` control check with:

```text
cboe-control-failed: HTTPError: HTTP Error 403: Forbidden
```

Root cause (verified `2026-12-01` from `omarchy-rig`, the dedicated Linux research host): `https://cdn.cboe.com/api/global/delayed_quotes/options/SPY.json` returns HTTP 403 behind Cloudflare (`server=cloudflare`). The Yahoo market check (`SPY`) remained `"state": "live"` on every session, and Yahoo (`yfinance==0.2.66`) returned option chains with OCC `contractSymbol`, `openInterest`, `bid`, `ask`, `lastTradeDate`, `regularMarketPrice`, and `regularMarketTime`.

Because `spread_reads.py` exits without reading any fund when Cboe control fails, `~/.local/share/vertex/leveraged-etf-spreads` remains at 4 complete sessions (`2026-11-16` through `2026-11-19`), blocking the 10-session rule review (`vertex-leveraged-etf-gate-v2-session-review`). In addition, `research/backtests/leveraged-etf/gate_v2.py` currently reads `FundFacts` only from Cboe fields and opens `cboe/<SYMBOL>.json.gz` for every candidate, so a collector fallback alone would cause `gate_v2.py` to skip every fallback run as unreadable.

## Terms

- **Primary source (Cboe):** `https://cdn.cboe.com/api/global/delayed_quotes/options/<SYMBOL>.json`. Remains first whenever `SPY` control succeeds.
- **Fallback chain source (Yahoo):** Yahoo Finance option chains via pinned `yfinance==0.2.66`. Activates only when Cboe `SPY` control fails and Yahoo is open.
- **`sessionExpiry`:** The option expiry date targeted for a given NYSE session day (`spread_gate.session_expiry(session_day)`): the first Friday after `session_day` with at least 3 NYSE sessions up to and including it (or the prior open trading day if Friday is a holiday).
- **Candidate:** A fund in the universe whose chain lists `sessionExpiry` and has at least 1,000 contracts of open interest (`GATE_V2["minBandOpenInterest"]`) across standard OCC contracts within ±10% of spot (`GATE_V2["bandPct"]`).
- **Scan of the day (`cboeScope: "all"`):** The first valid run of a session day that scans every `optionsListed` fund (458 funds) to discover candidates. Later runs of the same day (`cboeScope: "candidates"`) read only those candidates. The JSON key stays `cboeScope` in both Cboe and Yahoo-fallback runs for schema backward compatibility with existing readers.
- **Standard OCC contract:** A contract whose OCC symbol matches `^([A-Z0-9]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$` with root equal to `symbol.replace(".", "")`, excluding split-adjusted contracts (such as `SQQQ1`). Parsed via `services/research/strategies/leveraged_etf/liquidity.py` (`parse_occ`).
- **`UNREADABLE`:** The tuple of exception types `(OSError, EOFError, zlib.error, ValueError, KeyError, TypeError, AttributeError)` in `gate_v2.py` that causes `read_store` to skip a corrupt or invalid run folder with `skipReason: "unreadable"`.
- **`vertex-option-chain.timer`:** Separate Core-7 ETF option-chain collector on `omarchy-rig` that reads Yahoo at `12:30` and `15:30` ET to feed go-live calibration data.
- **Stage 3:** The planned future Postgres integration stage of option gate v2, gated on completing the 10-session review ([leveraged-etf-option-gate-v2-stage2.md](../../../specs/research/leveraged-etf-option-gate-v2-stage2.md)).

## Goals

1. Keep Cboe as primary source so runs return to dual-source Cboe + Yahoo collection automatically whenever Cboe stops returning 403.
2. When Cboe `SPY` control fails and Yahoo is open, scan funds via Yahoo (`yfinance==0.2.66`) to compute `hasExpiry`, standard-OCC `bandOpenInterest`, `spot`, `fileTimestamp` (`regularMarketTime`), and `noStandardContract`, and write `yahoo/<SYMBOL>.json` for candidates in the same pass without duplicate Yahoo requests.
3. Extend `scan_of_the_day` to accept valid Yahoo-fallback `"all"` scans so runs 2 and 3 of the same session day read only the 20–75 candidates (~1–2 minutes).
4. Remain backward-compatible with all 33 existing run folders (`2026-11-16` through `2026-12-01`) while making fallback provenance (`chainSource`, `cboeControlError`, `facts.source`, `usedRunsByChainSource`) explicit across `run.json`, `gate-v2.json`, and `gate-v2.md`.
5. Update `~/Github/trading/vertex-research-public-spreads-runner` on `omarchy-rig` to the merged commit after CI passes (research timer only).

## Non-Goals

- Changing gate v2 spread thresholds, `minBandOpenInterest` (1,000), `maxHalfSpreadPct` (4%), lookback (25 sessions), or `minSessions` (2).
- Adding Postgres writes (Stage 3) or modifying the `vertex-leveraged-etf-spreads.timer` schedule (`10:45`, `12:45`, `14:45` ET).
- Bypassing Cloudflare via TLS impersonation, proxies, or Tailscale exit nodes.
- Adding Nasdaq as a third runtime host.
- Changing `universe.py`.

## Design

### 1. Collector (`research/backtests/leveraged-etf/spread_reads.py`)

#### Control Check and Fallback Trigger

1. Clock check, universe file read, and Yahoo `SPY` market check (skipped on `--outside-session`) remain unchanged.
2. Cboe `SPY` control check runs first (`universe.has_options(fetch_cboe(...))`).
   - If Cboe control succeeds: `chainSource = "cboe"`, `cboeControlError = None`. The Cboe phase and Yahoo candidate phase run as before, except `read_yahoo` passes `symbol=symbol` to `spread_gate.yahoo_observation` so adjusted OCC contracts are filtered uniformly in both modes.
   - If Cboe control fails: set `record["cboeControlError"] = error_text(error)`.
     - If `not yahoo_open` (market check was unreadable): append `f"cboe-control-failed: {error_text(error)}"`, keep `chainSource = "cboe"`, and finish incomplete (0 funds read).
     - If `outside_session` (market check was skipped): keep `probe["state"] = "skipped"` and run a single Yahoo `SPY` control check via `fetch_yahoo_initial(ticker_for(CONTROL))` requiring non-empty expirations and non-empty chain rows. If it raises or returns empty, append `f"cboe-control-failed: {cboe_error}"` and `f"yahoo-control-failed: {error_text(err)}"`, set `yahoo_limited = True` if `rate_limited(err)` (letting `finish()` append `"yahoo-rate-limited"` once), keep `chainSource = "cboe"`, and finish incomplete (0 funds read).
     - Otherwise (market check was `"live"`, or `--outside-session` Yahoo control passed): switch to fallback mode (`chainSource = "yahoo"`), rebuild `record["funds"]` with `cboe.status = "not-requested"` (`error: None`) and 7-field `yahoo` placeholders, write `run.json` immediately before starting the scan (so a killed run leaves accurate fallback provenance), do not create `out / "cboe"`, and emit log message `Cboe SPY control failed (<err>); falling back to Yahoo option chains`.

#### Narrow Yahoo Adapter and Single-Pass Scan (`fetch_yahoo_initial`, `read_yahoo_chain`)

1. **Adapter (`fetch_yahoo_initial(ticker)`):** Isolates all `yfinance==0.2.66` quirks in one helper returning `(first_chain, expirations, underlying)`:
   - Calls `first = ticker.option_chain()`.
   - When `not empty_chain(first)`: reads `expirations = sorted(getattr(ticker, "options", None) or ())` (in `yfinance`, `ticker.options` returns the cached expirations populated by `option_chain()` with zero extra HTTP calls) and `underlying = getattr(first, "underlying", None) or {}`.
   - When `empty_chain(first)`: reads `expirations = []` and `underlying = getattr(first, "underlying", None) or getattr(ticker, "_underlying", None) or {}` (sole private-attribute fallback, needed because `yfinance` omits `underlying` on `Options` when `options == []` even when the ETF quote succeeded).
2. **`read_yahoo_chain` control flow** (returns `(fact, stored, candidate, rate_limited, out_of_time)`):
   - Uses up to `ATTEMPTS` (3) tries; stops immediately without retry on `rate_limited(error)` (`rate_limited=True`), permanent `"no-file"`, or `past_budget()` (`out_of_time=True`). Before sleeping `RETRY_WAIT * (attempt + 1)`, checks `past_budget()`.
   - **Case A (`not expirations`):** If `underlying` has a finite positive non-bool `regularMarketPrice`, return `"no-file"` with `hasExpiry=None`, `bandOpenInterest=None`, `spot=None`, `fileTimestamp=None`, `error=None`, `candidate=False` (matching Cboe `"no-file"`). Otherwise (empty `underlying` or non-positive price), raise `RuntimeError("Yahoo returned an empty response")` so transient failures retry and fail rather than masquerading as `"no-file"`.
   - **Case B (`expiry_text` not in `expirations`):** If `empty_chain(first)`, raise `RuntimeError("Yahoo sent an empty chain")` (retryable). Otherwise validate positive finite non-bool `spot` and positive finite non-bool `regularMarketTime` (`price_time` UTC datetime; missing raises `ValueError`). Check standard OCC contracts in `first` expiring on or after `price_time.astimezone(NEW_YORK).date()`. Do not issue a second HTTP request. If at least one standard contract exists, return status `"no-expiry"`, `hasExpiry=False`, `bandOpenInterest=None`, `spot=spot`, `fileTimestamp=utc_text(price_time)`, `candidate=False`. Otherwise return status `"no-standard-contract"` with the same fields.
   - **Case C (`expiry_text` in `expirations`):**
     - Reuse `first` (0 extra HTTP requests) only when `not empty_chain(first)` and `first` contains at least one OCC contract whose parsed expiry equals `expiry_text` (or `first` has no `contractSymbol` column and `expirations[0] == expiry_text`, for unit fakes).
     - Otherwise, check `past_budget()`, sleep `yahoo_delay`, check `past_budget()`, and call `chain = ticker.option_chain(expiry_text)`. If `past_budget()` fires before or after the sleep, return `("failed", ..., TIME_BUDGET)` with `out_of_time=True`. If `empty_chain(chain)`, raise `RuntimeError(f"Yahoo sent an empty chain for {expiry_text}")`.
     - Merge `underlying` per key (`chain.underlying` preferred, `first.underlying` fallback) and validate positive finite non-bool `spot` and `price_time`.
     - Build `stored = yahoo_snapshot(chain, expiry_text, fetched_at, underlying=merged_underlying)` first, then call `std_contracts = spread_gate.yahoo_contracts(stored, symbol)` (2 arguments) filtered to `contract.expiry == expiry`.
     - If `not std_contracts`: if `chain is not first` and `first` has any standard contract expiring `>= price_time` NY date, return status `"no-expiry"`, `hasExpiry=False`, `bandOpenInterest=None`, `spot=spot`, `fileTimestamp=utc_text(price_time)`, `candidate=False`; else return `"no-standard-contract"` with the same fields.
     - Otherwise compute `measure = liquidity.expiry_measure(std_contracts, spot, expiry)`, `band_oi = measure.band_open_interest`, and `candidate = band_oi >= spread_gate.GATE_V2["minBandOpenInterest"]`.
     - Determine `status = "ok"` if `spread_gate.yahoo_observation(stored, run_id, symbol=symbol) is not None` else `"no-quotes"` (meaning every standard contract had `bid <= 0` and `ask <= 0`).
     - Return fact (`status`, `fetchedAt`, `fileTimestamp=utc_text(price_time)`, `hasExpiry=True`, `bandOpenInterest=band_oi`, `spot=spot`, `error=None`), `stored` if `candidate` else `None`, `candidate`, `False`, `False`.
3. **Pacing, Sleep Decoupling, and Wall-Clock Cutoff:**
   - Yahoo requests run sequentially (1 worker, `yahoo_delay = 1.0` s between symbols, no sleep before `symbols[0]`).
   - `main()` passes a plain `yahoo_sleep = clock.sleep` separate from Cboe's `pace.wait`, so an HTTP 429 on Cboe `SPY` control never stalls Yahoo fallback sleeps.
   - **Wall-clock cutoff (non-`outside_session` Yahoo fallback):** Stop starting new Yahoo requests 15 minutes before the next `vertex-option-chain.timer` slot (`12:15` ET if the run starts before `12:30` ET; `15:15` ET if the run starts before `15:30` ET) or after `RUN_BUDGET_SECONDS` (2,400 s), whichever comes first. This prevents a degraded `14:45` ET full scan from colliding with the `15:30` ET Core-7 option-chain snapshot.
   - First `rate_limited(error)` sets `yahoo_limited = True` and breaks the loop immediately; `finish()` appends `"yahoo-rate-limited"` once.
   - Budget cutoff sets `out_of_time = True`, appends `"yahoo-time-budget"`, and leaves remaining symbols `"not-requested"`.
   - If `counts["yahooFailed"] > MAX_FAILED_SHARE * len(symbols)`, appends `"yahoo-failed-above-20-percent"`.

#### `run.json` and `yahoo/<SYMBOL>.json` Contracts

- Top-level `run.json` additions (defaulting to `"cboe"` and `None` when absent in legacy files):
  - `"chainSource"`: `"cboe"` or `"yahoo"`
  - `"cboeControlError"`: `null` or error string
- `cboe.status` gains `"not-requested"` (with `"error": null`) for Yahoo-fallback runs.
- `counts_of(funds, yahoo_rate_limited, chain_source="cboe")` always emits the same 10 keys in both modes (adding `"yahooNoFile"` — always `0` in Cboe mode): `cboeOk`, `cboeNoFile`, `cboeFailed`, `yahooOk` (`"ok"` + `"no-standard-contract"` in Yahoo mode; `"ok"` in Cboe mode), `yahooNoExpiry`, `yahooNoFile`, `yahooNoQuotes`, `yahooFailed`, `yahooNotRequested`, `yahooRateLimited`. In Cboe mode, `yahoo*` counts over candidates; in Yahoo mode, `yahoo*` counts over all `funds`.
- `scan_of_the_day(store, session_day, listed)` requires `record["schema"] == SCHEMA`, `outsideSession is False`, `cboeScope == "all"`, `finishedAt is not None`, `record["funds"]` non-empty, and `chain_source = record.get("chainSource", "cboe")` in `("cboe", "yahoo")`:
  - For `"cboe"`: `counts["cboeFailed"] <= MAX_FAILED_SHARE * len(funds)`.
  - For `"yahoo"`: `counts["yahooRateLimited"] is False`, `counts["yahooNotRequested"] == 0`, `"yahoo-time-budget" not in record.get("incompleteReasons", [])`, and `counts["yahooFailed"] <= MAX_FAILED_SHARE * len(funds)`.
  - When `scan_of_the_day` returns an empty candidate list (`len(candidates) == 0`), the run scans 0 funds and completes cleanly.
- `yahoo_snapshot(chain, expiry_text, fetched_at, underlying=None)` preserves existing row keys (`strike`, `call`, `bid`, `ask`, `lastTradeAt`) and appends `"contractSymbol"` (when present on the source row) and `"openInterest"` (raw whole integer when numeric and whole, including negative integers so `yahoo_contracts` rejects them; `None` for null/NaN) when present on the source row.
- Summary log line in `finish()` prints `run <run_id> (chain source <chain_source>, scope <scope>): ...`.

### 2. Gate Rule (`services/research/strategies/leveraged_etf/liquidity.py` and `spread_gate.py`)

#### Public OCC Parser (`liquidity.py`)

- Expose `parse_occ(text: str) -> tuple[str, date, bool, float] | None` returning `(root, expiry, is_call, strike)` using `_OCC`. Both `liquidity.contracts_of` and `spread_gate.yahoo_contracts` call `parse_occ` so OCC parsing lives in one module.

#### Yahoo Contracts and Observation (`spread_gate.py`)

- Add `source: str = "cboe"` to `FundFacts` (default `"cboe"` preserves backward compatibility for existing callers and tests).
- Add `yahoo_contracts(snapshot: Mapping, symbol: str | None = None) -> list[liquidity.Contract]`:
  - Evaluates snapshot-wide OCC presence: `has_occ = symbol is not None and any(isinstance(row.get("contractSymbol"), str) and row.get("contractSymbol") for row in rows)`.
  - When `has_occ`: parses each row's `contractSymbol` with `liquidity.parse_occ`, skips rows whose root does not equal `symbol.replace(".", "")`, validates `openInterest` (rejects `bool`, non-finite, or `< 0` with `ValueError`, matching `liquidity.contracts_of`; `None` becomes `0`), and takes `(expiry, strike, call)` from the parsed OCC symbol.
  - When `not has_occ` (legacy stored files without `contractSymbol`): keeps all rows using `snapshot["expiry"]`, `row["strike"]`, `row["call"]`, and `open_interest=0`.
- Update `yahoo_observation(snapshot: Mapping, run_id: str, symbol: str | None = None) -> YahooObservation | None`:
  - Uses `yahoo_contracts(snapshot, symbol)` filtered to `contract.expiry == expiry`.
  - Returns `None` when no contract has `bid > 0` or `ask > 0` (the `"no-quotes"` condition).
  - Computes `measure = liquidity.expiry_measure(contracts, spot, expiry)` (populating `band_open_interest` on OCC-bearing snapshots and `0` on legacy files).

#### Gate Freshness and Provenance Semantics

- `counted_reads`, `session_result`, and `fund_label` keep all numeric thresholds unchanged.
- For `source == "yahoo"`, `FundFacts.file_timestamp` holds Yahoo's `regularMarketTime` (last underlying equity trade time, not Cboe option-file generation time). An ETF with no share trade for more than `maxChainAgeDays` (4 NY calendar days) fails `stale-chain`, which is documented under Risks & Mitigations.

### 3. Offline Build (`research/backtests/leveraged-etf/gate_v2.py`)

#### Reading Fallback Runs (`read_store`, `read_run`)

- Add `chain_source: str = "cboe"` to `Run`.
- In `read_store`: inspect `chain_source = record.get("chainSource", "cboe")` for recognized `RUN_SCHEMA` runs. If `chain_source not in ("cboe", "yahoo")`, mark `entry["skipReason"] = "unreadable"` and `entry["chainSource"] = None`. For skipped runs (`outside-session`, `not-a-session-day`), keep the validated `entry["chainSource"]`. If `read_run` raises `UNREADABLE`, set `entry["skipReason"] = "unreadable"` and reset `entry["chainSource"] = None`.
- In `read_run`:
  - When `chain_source == "cboe"`: preserve existing logic, setting `FundFacts(..., source="cboe")` and passing `symbol=symbol` to `spread_gate.yahoo_observation`.
  - When `chain_source == "yahoo"`:
    - If `fund["candidate"]`: require `yahoo["status"] in ("ok", "no-quotes")`, load `folder / "yahoo" / f"{symbol}.json"`, validate `utc(stored["fetchedAt"])`, `utc(stored["fundPriceTime"])`, and finite positive non-bool `stored["fundPrice"]`. Parse `std_contracts = spread_gate.yahoo_contracts(stored, symbol)`. Raise `ValueError` (`UNREADABLE`) if `not std_contracts`. Set `has_expiry = (stored["expiry"] == expiry.isoformat())`, `band_open_interest = liquidity.expiry_measure(std_contracts, spot, expiry).band_open_interest if has_expiry else None` (preserving the `FundFacts` invariant), `FundFacts(..., source="yahoo")`, and populate `run.yahoo[symbol]` from `spread_gate.yahoo_observation(stored, run.run_id, symbol=symbol)` when non-None and `has_expiry`. Note: because `yahoo/<SYM>.json` stores one expiry, re-measurement under a changed `minBandOpenInterest` or `bandPct` re-evaluates stored candidates, while an expiry-rule change marks mismatches `has_expiry=False` rather than reading another expiry.
    - Else if `yahoo["status"] in ("ok", "no-quotes", "no-expiry", "no-standard-contract")`: require `isinstance(yahoo["hasExpiry"], bool)`, `bandOpenInterest` is `None` or non-negative `int` (not `bool`), `spot` is `None` or finite positive number (not `bool`), and valid UTC `fileTimestamp` and `fetchedAt`; populate `FundFacts(..., no_standard_contract=(yahoo["status"] == "no-standard-contract"), source="yahoo")`.

#### Deduplication and Provenance Outputs

- In `fund_sessions`, build `seen` (Cboe file timestamps from prior days used to ignore unchanged Cboe files across sessions) using only `run.facts[symbol].source == "cboe"` so a Yahoo `regularMarketTime` does not suppress a Cboe file timestamp on a later day.
- Update `counts_of(funds: list[dict], used_runs: list[Run]) -> dict` (called from `build`) to add `"usedRunsByChainSource": {"cboe": ..., "yahoo": ...}`.
- Keep `SCHEMA_REVISION = 2` (additive provenance fields only).
- Add `"source": facts.source` to `facts_entry` and `"chainSource"` to each `runs[]` entry.
- In `gate-v2.md`, keep the 4-column `## Runs` table and add one summary bullet: `Used runs by chain source: cboe <N>, yahoo <M>`.

## Target Files

1. `services/research/strategies/leveraged_etf/liquidity.py` (Modify) — export `parse_occ` and reuse in `contracts_of`.
2. `services/research/strategies/leveraged_etf/spread_gate.py` (Modify) — add `FundFacts.source`, `yahoo_contracts`, and optional `symbol` OCC filtering in `yahoo_observation`.
3. `research/backtests/leveraged-etf/spread_reads.py` (Modify) — add `fetch_yahoo_initial`, `read_yahoo_chain`, Cboe-403 fallback flow, wall-clock cutoff, decoupled Yahoo sleep, `scan_of_the_day` Yahoo support, uniform 10-key `counts_of`, `chainSource`/`cboeControlError`, and `yahoo_snapshot` OCC/OI fields.
4. `research/backtests/leveraged-etf/gate_v2.py` (Modify) — support `chainSource == "yahoo"` in `read_store`/`read_run`, Cboe-only `seen` filter, `counts_of(funds, used_runs)`, and provenance in JSON and Markdown.
5. `services/research/tests/test_leveraged_etf_spread_gate.py` (Modify) — add tests for `parse_occ`, `yahoo_contracts`, negative OI rejection, and `FundFacts.source`.
6. `services/research/tests/test_leveraged_etf_spread_reads.py` (Modify) — update exact-dict assertions for `"yahooNoFile"` and `yahoo_snapshot` fields, update `FakeTicker` for no-arg `option_chain()`, keep dual-source failure test asserting 0 funds read, and add full fallback, rate-limit, wall-clock cutoff, `scan_of_the_day`, `no-file`, `no-standard-contract`, and Cboe-recovery tests.
7. `services/research/tests/test_leveraged_etf_gate_v2.py` (Modify) — update exact-dict assertions for additive provenance fields and add tests for Yahoo-fallback builds, mixed Cboe + Yahoo stores, candidate OI re-measurement, invalid `chainSource`/`fundPrice`/`bandOpenInterest`, and legacy store backward compatibility.
8. `docs/specs/research/leveraged-etf-option-gate-v2.md` (Modify) — document the Cboe 403 Yahoo fallback and provenance fields.
9. `research/backtests/leveraged-etf/README.md` (Modify) — document fallback provenance and runner behavior.
10. `CHANGELOG.md` (Modify) — add entry for this change.
11. `~/Github/trading/vertex-research-public-spreads-runner` on `omarchy-rig` (Modify, post-merge) — detach at exact merged commit SHA.

## Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Yahoo HTTP 429 during a 458-fund `"all"` scan or a failed Run 1 causing Run 3 (`14:45` ET) to collide with `vertex-option-chain.timer` (`15:30` ET) | Sequential 1-worker scan (1.0 s delay, ~9 min at 10:45 ET), immediate stop on first 429 (`exit 0`), no retries on permanent `"no-file"`, and a hard wall-clock cutoff 15 min before `12:30`/`15:30` ET (`12:15`/`15:15` ET). |
| Yahoo returns a transient empty response and looks like `"no-file"` | Classify `"no-file"` only when `expirations` is empty and `underlying` carries a positive finite `regularMarketPrice`; empty `underlying` retries 3 times and fails. |
| Yahoo `regularMarketTime` reflects last ETF share print rather than option-file generation time | Documented explicitly. An ETF with no share print for >4 NY days fails `stale-chain` under fallback, which is conservative for a 24–48 h liquidity gate; Cboe-sourced sessions are unaffected. |
| Split-adjusted contracts (`SQQQ1`) pollute open interest or spreads | `liquidity.parse_occ` filters to standard OCC roots in both Cboe-primary and Yahoo-fallback paths. |
| Fallback silently blends into Cboe-sourced sessions | `run.json` records `chainSource` and `cboeControlError`; `gate-v2.json` records `runs[].chainSource`, `facts.source`, and `counts.usedRunsByChainSource`; `gate-v2.md` prints the run breakdown by chain source. |
| Single-expiry Yahoo snapshots cannot re-measure a different expiry if the expiry rule changes | `gate_v2.py` marks mismatched stored expiry `has_expiry=False` with `band_open_interest=None`, preserving `FundFacts` invariants; documented as a fallback limitation. |

## Alternatives Considered

1. **Nasdaq public option-chain API (`api.nasdaq.com`):** Verified 7/7 exact band OI parity with Yahoo, but returns `asOf: null` (date-only `lastTrade`), requires browser User-Agent headers, and adds a third host. Rejected as runtime fallback; kept as cross-check evidence.
2. **Cloudflare bypass (TLS impersonation, proxy, or Tailscale exit node):** Prohibited by standing rig policy. Rejected.
3. **QuantVPS broker option-chain endpoint (`vertex_history.py`):** Off and not deployed; modifying the live trading host requires an owner decision outside this research card. Rejected.
4. **Marking clean fallback runs `complete: false`:** Would report 0 complete runs across every fallback session even when all 458 funds succeeded. Rejected in favor of `complete: true` when fallback checks pass, paired with mandatory `chainSource` and `cboeControlError` provenance.

## Acceptance Criteria

1. Unit tests pass: `pytest` on `test_leveraged_etf_spread_gate.py`, `test_leveraged_etf_spread_reads.py`, `test_leveraged_etf_gate_v2.py`, `test_leveraged_etf_spread_gate_parity.py`, and `infra/leveraged-etf-spreads/units.test.ts`.
2. `gate_v2.py --as-of 2026-12-01` exits 0 against the real rig store (`~/.local/share/vertex/leveraged-etf-spreads`, 33 historical runs) and preserves all existing labels and counts (plus additive provenance fields).
3. Live verification on `omarchy-rig` using a temporary subset universe (~8 ETFs covering candidates, low-OI funds, and no-expiry funds) into a temporary store:
   - Running `spread_reads.py --outside-session` triggers Cboe 403 -> Yahoo fallback and writes `run.json` with `chainSource: "yahoo"`, `complete: true`, non-null `cboeControlError`, and `yahoo/<SYM>.json` with `contractSymbol` and `openInterest`.
   - Running `gate_v2.py` on a temporary copy of that run with `outsideSession: false` produces non-empty `facts` (`source: "yahoo"`) and valid `counts.usedRunsByChainSource.yahoo == 1`.
   - Unit tests verify `scan_of_the_day` candidate reuse (`cboeScope: "candidates"`) on a second in-session Yahoo-fallback run.
4. Post-implementation `egm-drift-report` and fresh-context code review of the exact PR head complete with 0 open findings.
5. `bun run verify:prepush` passes, hosted CI passes on the PR head, the PR merges via `scripts/merge-pr`, and `~/Github/trading/vertex-research-public-spreads-runner` is updated to the exact merged commit SHA and verified with `LEVERAGED_ETF_SPREADS_UNIVERSE=<temp-subset> LEVERAGED_ETF_SPREADS_STORE=<temp-store> ~/.local/bin/vertex-leveraged-etf-spreads-run --outside-session`.
