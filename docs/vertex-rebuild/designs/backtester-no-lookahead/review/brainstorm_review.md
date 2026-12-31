# Brainstorm review: sealed backtests

**Target:** `docs/vertex-rebuild/designs/backtester-no-lookahead/concepts_brief.md` ("the brief")
**Mode:** BRAINSTORM
**Date:** 2026-12-30

**Verdict:** keep the core idea (send bar N+1 only after the decision for bar N is stored). Change the seal, the scope and the validation plan before you draft the design. Count: 4 Blockers, 11 Majors, 3 Nits.

**First change to make:** split the brief into two features. Feature 1 is sealed decisions for daily rules that read bars only. Feature 2 is the validation command.

## Reviewer status

The harness refused to start the `egm-*` agents, twice ("Cannot spawn another agent at task depth 1; maximum depth is 1"). As a substitute, each lens ran once as a stateless model call with the plugin's persona text and numbered extracts of the named files. These calls could not open the repository or run code.

| Reviewer | Registered agent | Substitute model call |
| --- | --- | --- |
| `egm-design` | not run | completed |
| `egm-codebase-details` | not run | completed |
| `egm-zoom-out` | not run | completed |
| `egm-comprehension` | not run | completed |
| `egm-implementation-readiness` | not run | completed |
| `egm-structural` | not run | completed |
| `egm-inventive-catalyst` | not run | completed |

The synthesizer then checked claims against the repository and ran small probes. "Measured" below means one of those probes. "Synthesizer" as a source means that no lens raised the point.

Short paths used below:

- `main.py` = `services/research/nautilus_backtest/__main__.py`
- `engine.py`, `signals.py` = same folder
- `optimizer.py` = `services/research/backtesting/optimizer.py`
- `engine doc` = `docs/vertex-rebuild/nautilus-backtest-engine.md`

## Blockers

### 1. The file-descriptor limit alone does not deliver "no channel to fetch them"

- **Source:** all 7 lenses; probes by the synthesizer.
- **Where:** Overview part 1 (line 12), Alternatives (line 31).
- **Problem:** the limit stops new descriptors only. These routes stay open:

| Route | Result |
| --- | --- |
| Child made by `fork` | Measured: the child read the parent's future bars from its own memory, with the limit at 0. A `spawn` child found nothing. The worker uses Python 3.12, where `multiprocessing` uses `fork` by default on Linux. |
| Limit set to 3 (the three standard descriptors) | Measured: the code closed descriptor 2, then opened a file in the free slot. A limit of 0 blocked this. |
| Raise the limit again | Measured: refused for a normal user when the hard limit is also lowered. A lower soft limit alone can be raised again. A process with `CAP_SYS_RESOURCE` can raise the hard limit. |
| `process_vm_readv` on the parent | Measured: refused on this host, where `ptrace_scope` is 1. It needs no descriptor, so the result depends on host policy. |
| System V shared memory and `fork` inside the child | Measured: both allowed with the limit at 3. Neither needs a descriptor. |
| Inherited standard input | Reasoning only: if the request file is redirected to standard input, a child that inherits it can seek to the start and read all bars. |
| Strategy code that runs at import, before the limit | Reasoning only: it can read any file. |

- **Change:** write the seal as an ordered list in the design:
  1. Start a fresh interpreter by `exec`, with a clean environment and no bars in its arguments.
  2. Give it two new pipes only. Do not pass standard input.
  3. Import all permitted modules.
  4. Set the soft and hard limits to 0 (not 3).
  5. Install a system-call filter (see finding 5).
  6. Load the strategy code, then send bar 0.
- **Change:** add one cheating test per row above. Fail the run if a seal step fails.
- **Change:** state the threat model in one sentence: accidental look-ahead, or hostile code. Claim only what the tests prove.

### 2. Bars are not the only input that holds the future

- **Source:** design, codebase-details, zoom-out, implementation-readiness, structural, inventive-catalyst.
- **Where:** Overview part 1 (line 12).
- **Problem:** rules can also read daily series, sector quadrants and a calendar. These go to the compiler whole. Series rows are cut at the end of the run, not at bar N. A process that gets them at the start holds the future while the report says "sealed".
- **Evidence:** `main.py:87-91,116-123`; `signals.py:3187-3194`.
- **Change:** version 1 accepts bars only. It refuses, with a named error, any sealed rule that needs `context`, `sectorQuadrants` or `calendar`. A later version sends each row with bar N when its availability time has passed.

### 3. A sealed request can run unsealed, and nothing shows it

- **Source:** all 7 lenses (inventive-catalyst rated it Major).
- **Where:** Key Decision 1 (line 35).
- **Problem:** `plan_run` reads known keys and does not reject others. An older worker ignores `dataAccess` and returns a normal result. Academy and options rules leave before `run_spec`.
- **Evidence:** `signals.py:3169-3207`; `main.py:77-86`. The engine doc says "Nothing in the API checks `modelVersion` yet" (line 123).
- **Change:** check `dataAccess` before dispatch. Refuse unknown values and unsupported rule kinds. Return a `seal` block (mode, protocol version, number of decisions, hash of the decisions). The caller rejects a sealed request whose result has no `seal` block. Deploy the worker first.

### 4. "Decision" has no definition, and Python strategies have no interface

- **Source:** design, codebase-details, comprehension, implementation-readiness, structural, inventive-catalyst.
- **Where:** Overview part 1 (line 12), Key Decision 3 (line 37).
- **Problem:** the engine needs more than buy or sell. It reads the signal, exit mask, stop distance, target distance, trailing ATR, close mask and leverage. The brief also does not say if a strategy sees its position, fills or cash. The current engine gets all signals before the simulation starts, so it cannot.
- **Evidence:** `signals.py:3043-3056`; `engine.py:705-708`.
- **Change:** define one versioned decision record per bar with these fields and the rule for missing values. Collect the records into `Compiled` and leave `run_signal_backtest` as it is. State that version 1 strategies get market data only. Add a 10-line example strategy, or move Python strategies to a later stage.
- **Change:** state that the engine reads the low or high of the coming bar as an execution rule (`engine.py:488-500`), outside the seal.

## Majors

### 5. The repository already has a sandbox, and the brief does not mention it

- **Source:** synthesizer.
- **Where:** Alternatives (line 31).
- **Problem:** the brief rejects a container or bubblewrap because CI may not have them. A `seccomp` system-call filter needs neither. `services/host/vertex_host/sandbox_worker.py:68-136` installs one through `ctypes`, without root rights.
- **Limits:** that filter supports x86_64 only and allows read-only `open`. Its module needs a provisioned runtime, so it cannot be imported as it is.
- **Change:** add this file to Alternatives. Move the filter installer to a small shared module, or copy its method, with `open`, `socket`, `fork`, `process_vm_readv` and shared memory denied. If the filter cannot be installed, the sealed run fails.

### 6. Sealing costs too much where it is least needed

- **Source:** all 7 lenses on cost; the DSL and Python split is by the synthesizer.
- **Where:** Analysis, Cost (line 18).
- **Problem:** the brief's estimate is right: 53 seconds of compile time for 8,537 bars (estimated from a measured 12.3 ms compile at full length). The brief does not multiply it:

| Work | Compile time on one core |
| --- | --- |
| One parameter set | about 1 minute |
| The 270-set grid of the existing Triple RSI study | about 4 hours |
| 1,000 full-length Monte Carlo paths, one parameter set | about 15 hours |

- The worker stops an engine process after 9 minutes (`scripts/backtest-worker/nautilus-worker.ts:55`). A batch of 50 sealed runs on 8 processes puts up to 7 runs in one process: about 6 minutes of compile time before engine time.
- The cost comes from compiling a rule definition again for each bar. A rule definition is data, and our own compiler reads it. A Python strategy that keeps its own state does not need this.
- **Change:** use two methods. For rule definitions, search on the fast path, then replay the selected parameter sets bar by bar and require equal decisions. For Python strategies, use the sealed process with incremental state.
- **Change:** store the decisions of each parameter set once and use them for all folds, costs and overfitting checks. This is valid only when each fold starts from the same first bar.
- **Change:** run validation outside the web worker. Print the planned run count and CPU time before it starts.

### 7. Triple RSI is already tested and failed, on the same data

- **Source:** synthesizer.
- **Where:** In-Scope Goals (line 23).
- **Problem:** `docs/specs/strategies/triple-rsi.md:204-223` already reports a 270-variant grid, walk-forward, Monte Carlo and a Deflated Sharpe with N = 360. Its verdict is "NO EDGE in the Vertex form". All SPY history has been seen, so a new walk-forward is not a clean out-of-sample test. If the new command counts only its own trials, its Deflated Sharpe will look better than the honest one.
- **Change:** use Triple RSI as a known answer, not as a discovery. The command passes when it gives the known result: no edge after correction. Add an input for earlier trials and set it to 360 or more. Add two controls: a random rule that must fail, and a rule that looks ahead and must be refused.

### 8. The brief says the parts have no production caller. This is only partly true

- **Source:** codebase-details, zoom-out, comprehension, structural; callers checked by the synthesizer.
- **Where:** Overview part 2 (line 13).
- **Evidence:**
  - `deflated_sharpe_ratio` is imported by 8 non-test modules, for example `strategies/qc_ports/metrics.py:24` and `strategies/flow_control/study.py:18`.
  - `optimize` and `probability_of_backtest_overfitting` have no Python caller outside tests.
  - TypeScript has its own overfitting code (`packages/api/src/quant-lab/quant-pbo.ts`), a gate that reads it (`gate-profiles.ts:1246-1254`) and a contract for optimizer results (`contracts/optimizations.ts`).
  - The Triple RSI study has its own walk-forward (`strategies/triple_rsi/metrics.py:154`).
- **Change:** correct the sentence. Add a table with one row per check: existing code, gap, owner. Build only the gaps. Send results through the existing optimizer contract and gate, not a new report format.

### 9. The brief joins two features, and the larger one has no user yet

- **Source:** zoom-out; staging also proposed by implementation-readiness and structural.
- **Where:** Overview, Key Decision 3.
- **Problem:** `plan_run` accepts rule definitions and fixed rules only. No Python strategy can enter through it today. The seal protects against code that Vertex does not accept yet.
- **Change:** use three stages, each useful alone:
  1. Bar-by-bar replay of rule definitions, with equal decisions required.
  2. The validation command for the missing checks.
  3. The sealed process, together with the first Python strategy.
- See Open Tensions: the lenses do not agree on this order.

### 10. The Monte Carlo play-forward has no model and no decision attached to it

- **Source:** design, zoom-out, comprehension, implementation-readiness, inventive-catalyst.
- **Where:** Overview part 2 (line 13).
- **Problem:** the method that makes the paths decides the result. Independent draws remove the short-term reversals that an RSI rule trades. The brief names no method. It does not say which result would stop a strategy.
- **Change:** write the question first, for example: "How often does this rule lose more than X% in one year?" Then fix the method (for example, a block bootstrap of whole daily bars), block length, horizon, seed, data window and path count. If there is no question, remove this part. Call it "strategy re-run Monte Carlo", because a trade-level Monte Carlo already exists.

### 11. The optimizer defaults can hide a cheat and give weak statistics

- **Source:** all 7 lenses on the statistics; design, codebase-details, implementation-readiness, structural and inventive-catalyst on hidden failures.
- **Where:** Overview part 2.
- **Evidence in `optimizer.py`:**
  - `catch_errors` is on by default. A blocked cheat becomes an ordinary failed trial (lines 485, 1430-1435).
  - Skew and kurtosis default to normal returns (lines 491-492).
  - An annualized Sharpe is converted only if `sharpe_periods_per_year` is set (line 490). The engine returns an annualized Sharpe.
  - The overall walk-forward Deflated Sharpe uses the last fold's training window, not the joined out-of-sample returns. There is no overall overfitting probability (lines 1709-1713).
- **Change:** a seal or protocol failure stops the command with its own exit code. Set all four values above explicitly. Report the statistic on the joined out-of-sample returns. Print the trial count and the reason for each missing number.

### 12. Equal results are impossible for intraday rules, and the brief does not refuse them

- **Source:** design, codebase-details, zoom-out, implementation-readiness, structural, inventive-catalyst; measured by the synthesizer.
- **Where:** Key Decision 2 (line 36).
- **Problem:** the compiler marks the last bar it sees as the last bar of the session. On a cut history, that is every bar.
- **Evidence:** `signals.py:1872-1873,1898`. Measured on 778 synthetic 5-minute bars: 670 entries and 10 session closes on the full history, 0 entries and 778 session closes on cut histories. For daily Triple RSI, 85 sampled cuts gave 0 differences.
- **Change:** refuse intraday bars and `intraday` blocks in sealed mode with a named error. List the rule types for which equality is promised.

### 13. "A difference is a finding" does not say what happens next

- **Source:** codebase-details, comprehension, implementation-readiness, inventive-catalyst.
- **Where:** Key Decision 2.
- **Problem:** final results can be equal while decisions differ. The brief gives no tolerance, owner or exit status.
- **Change:** compare decision records exactly, bar by bar. Then compare equity and trades within the existing parity tolerances. Report the first different bar, the field and both values, and exit with an error.

### 14. A strategy process can remember an earlier run

- **Source:** synthesizer (reasoning only).
- **Where:** Overview part 1.
- **Problem:** if one process serves several parameter sets, folds or paths, the strategy keeps the full history from the first run in its memory. It can then "predict" the second run without any file or socket. Process reuse is a natural speed-up, so someone will add it.
- **Change:** state the rule "one new process per run, never reused". Add a cheating test that stores prices in a module variable and reads them in a second run.

### 15. The validation command and its failures have no contract

- **Source:** comprehension, implementation-readiness, codebase-details, design.
- **Where:** Overview part 2, In-Scope Goals.
- **Problem:** the brief gives no command name, inputs, outputs, exit status, fold lengths or pass rule. "Regime checks" has no definition. A strategy that hangs, crashes or prints to the reply channel has no defined result. A 200-day average also needs 200 bars of warm-up before each test window, and the optimizer passes only a window (`optimizer.py:1430-1431`).
- **Change:** add one example command and one sample report. For each check, say if it passes, fails or only informs. Give fold lengths and the warm-up rule.
- **Change:** add a time limit per decision and separate codes for setup failure, violation, timeout, exit and bad reply. Each code names the case and the bar. Keep strategy output off the reply channel.
- **Change:** store the commit, data hash, rule hash, seeds and path numbers with each report.

## Nits

### 16. Late imports fail after the limit is set

- **Source:** codebase-details, comprehension, implementation-readiness; measured by the synthesizer.
- **Evidence:** with the limit at 0, Python 3.14 failed inside `ctypes` with "Too many open files", because it loads a helper module on first use.
- **Change:** import and use each permitted module once before the limit is set. Show the user "sealed strategies cannot open files" for this error.

### 17. CPU time of the strategy process will be missing

- **Source:** synthesizer.
- **Evidence:** `_usage` reads `RUSAGE_SELF` only (`main.py:206-209`).
- **Change:** add `RUSAGE_CHILDREN` for sealed runs, after the child has ended.

### 18. The brief has claims without links

- **Source:** comprehension.
- **Change:** link the 2026-12-30 audit and the test that gave 3,359.6x. Define "arming" and "QuantVPS" in one line each.

## Key decisions: keep or change

| Decision | Recommendation |
| --- | --- |
| Send bar N+1 after decision N is stored | Keep. No lens objected. |
| Separate process | Keep for Python strategies. For rule definitions, see Open Tensions. |
| 1. Opt-in `"dataAccess": "sealed"` | Keep, but refuse unknown values and prove the mode in the result. |
| 2. Sealed result equals existing result | Keep for a listed set of daily rules. Compare decisions first. |
| 3. Python only in sealed mode | Keep the rule. Build it in a later stage. |
| File-descriptor limit as the only control | Change. Add `exec`, limit 0 and a system-call filter. |
| Prefix-cut test (Freqtrade's method) | Keep as a regression test. Run it on every bar for selected parameter sets. |

## Open Tensions & Disagreements

### Build the sealed process now, or replay in the same process first

- **`egm-zoom-out` (verbatim):**
  > first ship an in-process replay that compiles bars `[0..N]` for every N and keeps only the last decision. The compiler is trusted code, so this needs no sandbox. Checking every bar also answers the brief's objection to Freqtrade's method. Defer Python strategies and the sandbox until someone needs them.
- **`egm-implementation-readiness` (verbatim):**
  > **Separate process and prefix-only delivery: keep.** This is the right control. Keep the truncation test for regression.

### Python strategies: defer, or keep because they need the seal most

- **`egm-zoom-out` (verbatim):**
  > **Decision 3: defer.** It creates the need for the sandbox and has no stated user.
- **`egm-inventive-catalyst` (verbatim):**
  > **Decision 3: keep, conditional on finding 1.** Arbitrary Python is where sealing matters most.

### Always seal validation, or search on the fast path

- **`egm-comprehension` (verbatim):**
  > **Always sealing validation: keep.** Users shouldn't have to remember a safety flag.
- **`egm-zoom-out` (verbatim):**
  > search on the fast path, then replay only the selected parameter sets and require equality.

### Monte Carlo play-forward: remove, or specify

- **`egm-zoom-out` (verbatim):**
  > remove it from this feature. Reconsider it once there is a named decision it would change.
- **`egm-design` (verbatim):**
  > Specify the generator, block length, seed, horizon and OHLC construction. Present results as conditional scenarios, not forecasts.

### How serious is the weak seal

- **`egm-implementation-readiness` (verbatim):**
  > **Blocker: Alternatives, file-descriptor limit.**
- **`egm-codebase-details` (verbatim):**
  > **3. Major: the seal is asserted, not proven (Alternatives, file-descriptor limit)**

## What was not checked

- The audit and the 3,359.6x result were not reproduced.
- Nautilus engine time was not measured. The research environment in this worktree has no `nautilus-trader`. All cost figures above are compile time only.
- The probes ran on this host with Python 3.14 (compile probes: the worktree's research environment). They did not run on the worker's Python 3.12 or on a CI runner. `ptrace_scope` and user rights there are unknown.
- The intraday and compile probes used synthetic prices, not SPY.
- No system-call filter was built or tested for this use.
