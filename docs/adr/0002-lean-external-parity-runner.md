# ADR 0002: QuantConnect Lean external-process boundary for research engine parity

- Status: Accepted
- Decision date: 2026-12-02
- Scope: `services/research/strategies/qc_ports/` offline backtest engine-parity verification (research only)
- Related Vertex decision: [ADR-V13](../vertex-rebuild/architecture-decisions.md#adr-v13--quantconnect-lean-is-an-external-process-research-parity-runner-only)
- Upstream reference: [QuantConnect/Lean](https://github.com/QuantConnect/Lean) (Apache-2.0, C# / .NET)
- Evaluation source: [Best-of algorithmic trading shortlist](../vertex-rebuild/data-sources/best-of-algorithmic-trading.md)

## Context

Vertex Research maintains strict language and runtime boundaries:

- **ADR-V03** restricts first-party native domain services to Python (research, data, engine adapters) and Rust (the latency-sensitive execution kernel). C# and the .NET runtime are outside this native-language exception.
- **ADR-V12** establishes NautilusTrader (`nautilus-trader==1.227.0`) as the backtest engine of record.
- `services/research/strategies/qc_ports/` prices defined-risk option spreads (`book.py`) and validates ledger accounting by comparing a pure-Python reference ledger (`ledger.py`) against `nautilus_runner.py` (parity tolerance `1e-6` relative on equity and exact trade/contract agreement).

Having an independent second external backtest engine cross-check the same priced-spread books strengthens confidence in ledger and Nautilus accounting (fill ordering, cash-account rounding, per-contract fee booking, contract sizing, and end-of-day marking) and produces verifiable parity evidence that can be sealed through `backtesting.ports.PublicBoundary`.

QuantConnect Lean (Apache-2.0) is an established, open-source backtesting engine, but it introduces two constraints that prevent direct integration into Vertex's build or runtime:

1. Lean is written in C# / .NET, outside ADR-V03's Python/Rust exception.
2. QuantConnect's historical options datasets carry their own commercial/proprietary license terms and must not be fetched, bundled, or assumed by Vertex.

## Decision

1. **External-process-only boundary.** QuantConnect Lean is never embedded, compiled, or linked into Vertex. No `.csproj`, C# source, `.NET` SDK pin, NuGet lockfile, or Lean runtime binary is committed to this repository or required by CI. Python communicates with an operator-supplied Lean installation strictly by spawning an isolated external OS process (`subprocess.Popen` with an explicit argv tuple, `shell=False`, and `os.setsid()`).
2. **NautilusTrader remains the engine of record.** ADR-V12 is unchanged. Lean runs strictly as an optional research-only parity runner beside `services/research/strategies/qc_ports/nautilus_runner.py`. It has no access to execution, order routing, arming, live units, broker connections, or risk/sizing policy overrides.
3. **Matching `qc_ports` contract.** `services/research/strategies/qc_ports/lean_runner.py` exposes the same runner surface as `nautilus_runner.py`:
   - `run_lean(trades, capital=DEFAULT_CAPITAL, dates=None, *, config=None) -> LedgerResult`
   - `require(config=None) -> str` (verifies the external executable exists, responds to `--version`, and matches the configured version pin; otherwise raises `LeanUnavailable`)
   - `compare_results(reference, candidate, *, rel_tol=1e-6) -> ParityComparison`
   - `check_parity(...)` for two-way (Ledger vs. Lean) and optional three-way (Ledger vs. Nautilus vs. Lean) parity verification
   - `build_parity_artifact_payload(...)` and `seal_parity_artifact(boundary, ...)` to emit canonical, SHA-256-verified `backtesting.ports.Artifact` records through `PublicBoundary`
4. **Vertex-owned local data only (no QuantConnect data license dependency).** `lean_runner.py` exports only Vertex's own already-priced `PricedTrade` spread marks into an ephemeral temporary workspace using non-overlapping instrument slots (`nautilus_runner.instrument_slots`) plus a `CLOCK` series covering every run bar. Data is serialized as plain local CSV files (`timeline.csv`, `schedule.csv`, `CLOCK.csv`, and per-slot `S1.csv`, `S2.csv`, ...) with a constant positive price basis offset (`+$1000.00` per contract, reversed identically in cash and fill accounting so worthless `0.00` expirations never trigger Lean's `SecurityPriceZero` order rejection) alongside a generated offline `QCAlgorithm` Python script (`qc_ports_parity_algo.py`), minimal offline `market-hours` / `symbol-properties` reference files (or an operator-supplied `VERTEX_LEAN_DATA_FOLDER`), and an ephemeral Lean launcher config containing the standard offline backtesting handlers. No QuantConnect Cloud API, brokerage adapter, or licensed dataset is used.
5. **Two-flag external process protocol.** Any operator-provided Lean command (`LeanConfig.command` or `VERTEX_LEAN_CMD`, e.g. `dotnet /opt/lean/QuantConnect.Lean.Launcher.dll` or an offline container wrapper such as `docker run --rm --network=none ...`) satisfies a minimal two-flag contract:
   - `<cmd> --version`: exits `0` and prints the Lean version string (verified against `LeanConfig.expected_version`, default `2.5.0`, overridable via `VERTEX_LEAN_VERSION`).
   - `<cmd> --config <launcher-config-path>`: runs Lean in offline backtesting mode (`environment: "backtesting"`, `live-mode: false`) against the isolated workspace and writes `results/meta.csv`, `results/equity.csv`, `results/trades.csv`, and `results/skipped.csv`.
6. **Fail-closed isolation and resource budgets.** Every invocation requires a `backtesting.ports.ResourceBudget` with `network_allowed=False` and `execution_allowed=False`, enforces input byte and event ceilings before spawning, refuses live/broker/cloud/config-override flags in the configured command, passes a minimal allowlisted environment (`PATH`, `LANG`, `LC_ALL`, `TZ=UTC`, `HOME`, `TMPDIR`, `DOTNET_CLI_HOME`, `DOTNET_CLI_TELEMETRY_OPTOUT=1`, `DOTNET_NOLOGO=1`, `DOTNET_GCHeapHardLimit`, and workspace paths—never broker, database, or cloud secrets), spawns the child in its own session (`os.setsid()`) with POSIX `RLIMIT_CPU` and `RLIMIT_FSIZE` limits, redirects stdout/stderr to anonymous unlinked file descriptors (`tempfile.TemporaryFile`), terminates the whole process group (`SIGKILL`) on timeout, enforces a cumulative output byte cap across stdio and result CSVs, opens results with `O_NOFOLLOW | O_NONBLOCK` and `S_ISREG` checks confined to the workspace root, and deletes the temporary workspace in a `finally` block. Full kernel network-namespace isolation is provided by the operator's container wrapper (`--network=none`) when running a real Lean binary.
7. **No tracked JSON data files.** All persisted repository artifacts remain code and Markdown; workspace data exchange uses CSV tables in ephemeral temporary directories, and ephemeral Lean launcher/market-hours configs are generated at runtime and deleted when the run finishes.

## Consequences

- **ADR-V03 preserved:** the repository stays strict TypeScript plus the existing Python/Rust native exception; CI gains zero C#/.NET build overhead or third-party binary downloads.
- **ADR-V12 preserved:** NautilusTrader stays the sole engine of record for backtests; Lean is an opt-in cross-check.
- **Deterministic CI coverage:** the base Python suite (`services/research/tests/ci-suites.txt`) verifies the full adapter, slot export, generated `QCAlgorithm` execution against a faithful stub Lean runtime, process isolation, environment scrubbing, version pinning, timeout/error handling, `PublicBoundary` artifact sealing, and parity agreement against a deterministic external subprocess harness (real OS process boundary via `subprocess.Popen`). Live Lean execution is opt-in on hosts with Lean installed (`VERTEX_REQUIRE_LEAN=1`), mirroring `VERTEX_REQUIRE_NAUTILUS=1`.
- **Clear error boundary:** request-content errors (`Nothing to run: no dates`, invalid `timeline` dates) raise `InputError` in exact parity with `nautilus_runner.py`; missing binaries or version mismatches raise `LeanUnavailable`; process crashes, timeouts, partial fills, unclosed trades, and malformed outputs raise `LeanExecutionError` (a `RuntimeError`), never masked as an input error.
- **Limitation acknowledged:** because `lean_runner.py` replays Vertex's pre-priced spread marks (`PricedTrade`) rather than raw QuantConnect option chains, it verifies portfolio accounting, order-execution sequencing, fee booking, cash-account rounding, and sizing parity—not raw option-chain pricing from QuantConnect's proprietary dataset.

## Update 2026-12-31: real LEAN run and a second local use

- `research/backtests/quantconnect-compare/lean-offline` is a container wrapper for the two-flag protocol. It pins the official image by digest (build 18387) and runs it without network. The image prints an empty number for `--version`, so the wrapper reads the version from the engine library. The opt-in live tests passed on it.
- `research/backtests/quantconnect-compare/` also runs one complete strategy (Triple RSI on daily SPY) in LEAN, not only finished trades. It reads local files only: a Vertex price file, and the SPY sample file and reference files of the LEAN source repository. No price file is committed. The QuantConnect website, its API and its paid datasets stay excluded.

## Rejected alternatives

### Commit a C# Lean harness project inside `services/`

Rejected because ADR-V03 explicitly limits native services to Python and Rust. Adding a `.NET` toolchain, NuGet restore, and C# compilation step to CI for an optional research cross-check would widen the build, security, and dependency surface without product need.

### Host Lean in-process via Python.NET (`pythonnet` / CLR)

Rejected because loading the .NET CLR inside the Python research process breaks process isolation, complicates `requirements-linux-py312.lock` hash pinning, and exposes Python memory and environment variables directly to the external runtime.

### Replace NautilusTrader with Lean as the primary backtest engine

Rejected by ADR-V12. NautilusTrader is pinned, hash-locked, tested in CI, and aligned with Vertex's execution architecture.

### Pull historical options data from QuantConnect Cloud or Lean Data Market

Rejected because QuantConnect data carries separate licensing terms and requires network access and external credentials, violating Vertex's offline research boundary and `ResourceBudget(network_allowed=False)`.

## Related documents

- [Vertex architecture decisions](../vertex-rebuild/architecture-decisions.md)
- [Best-of algorithmic trading shortlist](../vertex-rebuild/data-sources/best-of-algorithmic-trading.md)
- [Architecture](../../ARCHITECTURE.md)
- [Testing](../testing.md)
