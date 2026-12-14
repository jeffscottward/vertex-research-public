# Stage 9: Implementation Readiness

EGM review of `design.md` (first version, 181 lines), card `vertex-fom-netflow-veto-backtest`, 2026-12-14. Goldfish reviewers ran as fresh-context subagents (direct dispatch).

## Reviewer: egm-implementation-readiness

Next action: before writing any more code, update `design.md` lines 151–166 so the `study.py` contract fixes the `veto`, `verdict`, `permutation`, `holm` and `next_day` decisions in finding IR-1.

**Verdict:** the plan does **not** pass the Zero-Decision Rule yet. There are 0 🔴 Blockers, 9 🟡 Majors and 4 🟢 Nits. The phasing in steps 1–6 is sound.

The untracked `services/research/strategies/fom_netflow_veto/study.py` already shows the gaps:

- It uses `veto(..., threshold: float | None = None)`.
- It uses `verdict(primary, spx_to_close)` where the doc has `verdict(cells)`.
- It adds `summary`, `cell` and `study`, which the doc never mentions.
- It picks `rng.sample` with a `1e-15` tolerance for the permutation test.
- It leaves out `None` values when counting Holm's number of tests.

Those are design choices the implementer made because the doc didn't make them.

---

### IR-1 🟡 Major: the `study.py` contract leaves key signatures open (L151–166)

- **Discrepancy:**
  - L159–160: `veto(C, P, m, threshold)` cannot tell the simple rule (`> 0`) from the strict rule (`>= Q80`). A threshold value alone doesn't say which comparison to use.
  - L166: `verdict(cells) -> dict` never defines what "cells" is.
  - L144 lists a "cells" function, but the contract has no signature for it.
  - No function computes `lift` or the per-half and full summaries.
  - L161: the `Event` field types are missing.
  - L161: `events(sessions, next_day)` doesn't give a type for `next_day` (mapping? callable? list?).
- **Rationale:** each of these is an API decision, and the existing WIP already diverged from the doc on them.
- **Fix:**
  - Write the exact signatures into the doc: `veto(C, P, m, threshold: float | None)`, where `None` means simple with `> 0` and a float means strict with `> 0 and >= threshold`.
  - `Event(day: str, half: Literal[1,2], size: float, rule: Literal["simple","strict"], flow: Literal["SPY","SPX"], vetoed: bool, to_close: float, next_close: float | None)`.
  - `summary(group, horizon) -> {kept, vetoed, keptMean, vetoedMean, keptShareUp, vetoedShareUp, lift}`.
  - `cell(events, flow, size, rule, horizon) -> {flow,size,rule,horizon,full,half1,half2,p,holm}`.
  - `verdict(primary: {horizon: cell}, spx_to_close: cell) -> {G1..G4: bool, verdict: str}`.
  - `next_day: Mapping[str, str]`.

#### IR-2 🟡 Major: the permutation algorithm is not pinned down (L94–95, L163–164)

- **Discrepancy:** the doc fixes the seed and the count, but not the RNG call or the tie handling.
- **Rationale:** this is a pre-registered study with an exact seed, so the algorithm determines the p-value. `rng.shuffle(pool)` and `rng.sample(pool, k)` give different p-values from the same seed. A float `>=` comparison with or without a tolerance changes the tie count. Whether each cell reseeds is also unstated.
- **Fix:** state it exactly:
  - `rng = random.Random(20261214)`, reseeded per cell.
  - `pool = kept + vetoed`. Each iteration draws `rng.sample(pool, len(vetoed))` as the vetoed group and the rest as kept.
  - Count a hit when `shuffled_lift >= observed_lift - 1e-15`.

##### IR-3 🟡 Major: Holm with missing p-values is undefined (L97, L165)

- **Discrepancy:** "Holm over the 16 SPY tests" contradicts "`None` stays `None`". Holm's multiplier `m` comes out different depending on whether a `None` cell counts.
- **Rationale:** G3 uses the Holm-adjusted p, so this choice can flip the verdict.
- **Fix:** add one sentence choosing one: either "`None` cells are left out and `m` = number of non-`None` p-values", or "`m` = 16 always". The rule must go in §5 (pre-registered), not only in the contract.

##### IR-4 🟡 Major: building the sessions and `next_day` in `run.py` is unspecified (L147, L51, L85–86)

- **Discrepancy:**
  - `flow_control.data.load_all` needs all four tickers (SPX, SPY, QQQ, NDX), but §2 asks for SPY and SPX only. So `run.py` must write its own loop, and the doc doesn't describe it.
  - "Next candidate NYSE session" (L85) doesn't say whether early-close days stay in the candidate list. Nor does it say whether "did not load" means SPY only or SPY and SPX.
  - If `run.py` maps each day to the next *loaded* day instead, the pre-registered definition changes without anyone noticing.
- **Fix:** specify the steps:
  1. `days = data.candidate_days(root)`. This includes early closes.
  2. For each day: skip it if `imom.data.is_early_close`; otherwise call `read_ticker` for SPY and SPX. Keep the day only if both return a `TickerSession`.
  3. `Session(day, spy.price, spy.minutes, spx.minutes)`.
  4. `next_day[days[i]] = days[i+1]` over the full candidate list. `events` returns `None` when that day is not among the loaded sessions.

##### IR-5 🟡 Major: the `run.py` CLI, `results.json`/`index.html` contents and the pre-registration guard are undefined (L147, L175, L181)

- **Discrepancy:**
  - Only `--out` and `--dry-run` are named. `--data` appears only in §2, and no default for `--out` is given.
  - The schema of `results.json` is missing.
  - The content of `index.html` (from L115–116) has no stated renderer location and no HTML-escaping rule.
  - Nothing makes "single run" (L181) hold: no git commit or data hash is recorded, there is no dirty-tree refusal, and nothing refuses a second run. The sibling `flow-control-continuation/run.py` has all of these (`SPEC_SHA256`, `git_state`, `data_manifest`/`data_hash`, `--allow-dirty`).
- **Fix:**
  - CLI: `--data` (default `data.data_root()`), `--out` (default `~/Documents/reports/web/vertex-fom-netflow-veto/`), `--dry-run`.
  - Guard both paths with `strategies.flow_control.download.outside_repository`.
  - Refuse to run on a dirty tree. Refuse if `<out>/results.json` already exists.
  - `results.json` = `study()` output plus `{commit, dataHash, generatedAt, skipped}`.
  - `index.html` is rendered inside `run.py` with `html.escape`, containing the sections listed at L115–116.

##### IR-6 🟡 Major: the dry-run acceptance check is ambiguous (L174, L52, L120–121)

- **Discrepancy:**
  - "Check that the counts match section 2 and 6", but 463 is a SPY-only count, while the study's sessions need SPY *and* SPX.
  - The dry-run output isn't defined: per half? vetoed and non-vetoed per cell?
  - There is no tolerance, and no stop rule for a mismatch.
- **Fix:** list the exact printed lines:
  - candidate days
  - SPY-loaded days
  - SPY and SPX loaded days
  - per half, the vetoed and non-vetoed counts at 0.50% simple, SPY flow

  Then state the expected values and: "any difference → stop, do not run step 4, record the reason in the README".

##### IR-7 🟡 Major: no coverage tool is available (L173)

- **Discrepancy:** "Run pytest … with line and branch coverage". Neither `pytest-cov` nor `coverage` is in `services/research/requirements-linux-py312.lock`.
- **Rationale:** the implementer would have to add a dependency (which the write allowlist forbids) or drop the check.
- **Fix:** either drop the coverage requirement and say "every branch has a named test", or name the tool, its version, the lock-file edit and the exact command. Also name the interpreter, for example `<research venv>/bin/python -m pytest tests/test_fom_netflow_veto.py` run from `services/research`.

##### IR-8 🟡 Major: the final gate doesn't run the new Python suite (L177)

- **Discrepancy:** `bun run verify:prepush` (in `package.json`: verify:core, unit, contract, operations) does not call `scripts/ci/research-python.sh`. So neither the ci-suites completeness check nor the new tests run before push.
- **Fix:** add a step before step 6: `bash scripts/ci/research-python.sh` (core lane), or at least the pytest command from IR-7 with the research venv. State that this must pass.

##### IR-9 🟡 Major: the test plan misses the cases that protect pre-registration (L170–172)

- **Missing cases:**
  - Strict Q80 uses only the 20 *earlier* sessions (no look-ahead), and session 20 is the first to get a strict event.
  - The half split with an odd `n` (`floor(n/2)`).
  - The SPX veto is taken at the *SPY* dip minute.
  - `cumulative` with missing minutes and with minutes ≥ 386.
  - A permutation with a known p (for example, fully separated groups give `p = 1/(n+1)`).
  - A fixed Holm vector, for example `[0.01, 0.04, 0.03] → [0.03, 0.06, 0.06]`, plus a `None` case.
  - `verdict` with `lift=None` in a half.
- **Fix:** add these as named cases with expected values.

##### IR-10 🟢 Nit: when an event exists is unclear (L161)

"One `Event` per session, dip size, rule and flow", but a session with no dip, or a strict rule with fewer than 20 earlier sessions, produces none. Fix: "…per session **with a dip** of size d; strict events only from the 21st loaded session".

##### IR-11 🟢 Nit: the nearest-rank formula isn't written out (L81, L158)

Fix: state `sorted(values)[ceil(0.8 * n) - 1]`.

##### IR-12 🟢 Nit: the loader description is inaccurate (L46–48, L154)

The loader reads the part `total` first and sums `zero_dte` + `longer` only as a fallback, and only for minutes both have. "Drift tuples come from `read_ticker`" should say `TickerSession.minutes`. Fix: correct both lines.

##### IR-13 🟢 Nit: placement and file paths are loose (L146, L149)

- Say where the `ci-suites.txt` entry goes, for example after `services/research/tests/test_flow_control_nautilus.py` (L182 of that file).
- Row 149 uses a directory glob. List `design.md`, `before-after.svg` and `data-flow.svg` explicitly, and keep the glob only for the EGM report files.

---

Fixing IR-1 to IR-4 takes about 30–45 minutes of doc edits. They are the ones that can change the study's numbers. IR-5 to IR-9 take another 30 minutes or so.

Next: edit `design.md` lines 159–166 to the signatures in IR-1 (they match the WIP `study.py`), then add the IR-3 Holm sentence to §5.

## Reviewer: egm-codebase-details

**Next action:** fix F1–F4 first. They are the gaps that leave design choices open in `run.py` and the `study.py` contract, which the Zero-Decision Rule forbids. Allow about 30–45 minutes of doc edits.

Result: the plan does **not yet pass** the Implementation Readiness Standard. I found 8 🟡 Major and 4 🟢 Nit findings, and no 🔴 Blocker. Every existing path, symbol and table the doc cites exists: `read_ticker`, `DriftMinute`, `VERTEX_FLOW_CONTROL_DATA`, the `net-drift/<TICKER>/<part>/` layout, `ci-suites.txt` and `flow_net_drift` (migration 0077). The loader facts in lines 48–50 match the code.

I re-ran the feasibility counts on the rig, reading only:

| Count | Value |
| --- | --- |
| `candidate_days` | 469 |
| Early closes among them | 3 |
| Full sessions | 466 |
| SPY loads | 463 |
| SPX loads | 463 |
| Both load | 463 |
| Failures | 3 per ticker, all `missing_price` |

Separately: `services/research/strategies/fom_netflow_veto/study.py` and `services/research/tests/test_fom_netflow_veto.py` already exist untracked in the worktree. Code is being written before this plan is approved.

---

### F1 🟡 Major: lines 147, 174 — `run.py` loading path is not specified

- **Discrepancy:** the row only says "Loads sessions with `flow_control.data.read_ticker`".
  - The real module path is `strategies.flow_control.data`. It only imports after `sys.path.insert(0, ROOT/"services/research")`, which is the pattern in `research/backtests/flow-control-continuation/run.py:27-28`.
  - `read_ticker(root: Path, ticker, day)` needs a resolved root. Without `data.data_root(args.data)`, the `VERTEX_FLOW_CONTROL_DATA` / `--data` override claimed in §2 does not happen.
  - Session enumeration is not stated. The existing `data.load_all` cannot be reused: it drops a day unless all four tickers (SPX, SPY, QQQ, NDX) load. The runner must call `candidate_days(root)`, drop `is_early_close(...)` days, then call `read_ticker` for SPY and SPX.
  - The interpreter is not stated. Importing `data.py` pulls `strategies.imom.data`, then `qc_ports`, then `backtesting`, which needs `pydantic`. System `python3` fails with `ModuleNotFoundError: pydantic`; the services/research .venv Python (`.venv/bin/python` in that folder) works.
- **Rationale:** the implementer has to choose the enumeration, the tickers that must load, the root resolution and the interpreter.
- **Fix:** add a "`run.py` algorithm" subsection with these steps:
  1. Set `ROOT = Path(__file__).resolve().parents[3]` and run `sys.path.insert`.
  2. Set `root = outside_repository(data.data_root(args.data), ROOT)`.
  3. Set `days = [d for d in data.candidate_days(root) if not is_early_close(date.fromisoformat(d))]`.
  4. Keep a day only if `read_ticker` returns a `TickerSession` for both SPY and SPX.
  5. Record skip reasons.
  6. Run with the services/research .venv Python (`.venv/bin/python` in that folder), or any Python 3.12 environment built from `requirements-linux-py312.lock`.

#### F2 🟡 Major: lines 159–160 — `veto` signature cannot do what the text says

- **Discrepancy:** `veto(C, P, m, threshold)` is defined as `> threshold`, then "the strict rule passes `Q80` and uses `>=`". With only `threshold` as input, the function cannot know which comparison to use.
- **Rationale:** this is a design choice handed to the implementer, and it touches a pre-registered rule.
- **Fix:** pick one and write it down:
  - Option A: `veto(C, P, m, threshold, inclusive: bool)`, with simple = `(0, False)` and strict = `(Q80, True)`.
  - Option B: two functions, `veto_simple(C, P, m)` and `veto_strict(C, P, m, q80)`.

##### F3 🟡 Major: lines 144, 166, 147, 175 — `cells`, `verdict` input and `results.json` have no contract

- **Discrepancy:**
  - Line 144 lists a "cells" function, but the data contract (151–166) has no `cells(...)` signature.
  - `verdict(cells) -> dict` does not define its input or output. The input needs per-cell n_vetoed, n_kept, means, lift, raw p, Holm p, and per-half lifts for both horizons. The output needs gate names and keys, and the verdict word.
  - The schemas of `results.json` and `index.html` (line 147) are not given.
  - G2 needs per-half lifts on the next-close horizon. The doc does not say what happens when a half's next-close group is empty (lift is `None`), so it is unclear whether G2 then fails.
- **Rationale:** the test file in step 1 cannot be written without these shapes. The README table in step 5 depends on `results.json` keys.
- **Fix:**
  1. Add `cells(events) -> dict[key, Cell]` with the key tuple `(flow, d, rule, horizon)`.
  2. Define `Cell` fields: `n_vetoed`, `n_kept`, `mean_vetoed`, `mean_kept`, `share_positive`, `lift`, `p`, `holm`, `halves: [lift_h1, lift_h2]`.
  3. Write a literal `verdict` dict, for example `{"G1": bool, "G2": bool, "G3": bool, "G4": bool, "word": "supported" | "not supported" | "inconclusive"}`.
  4. State that a `None` lift fails G2.
  5. Give the top-level keys of `results.json`.

##### F4 🟡 Major: lines 161–162 (with §4 lines 80–85, §5 line 98) — `events()` semantics are open

- **Discrepancy:**
  - The type of `next_day` is undefined: a mapping from day to `Session | None`, or a callable?
  - "Next candidate NYSE session" can be an early-close day, such as the Friday after Thanksgiving. Those days are in `candidate_days` but are excluded as sessions. With about 210 minutes, `read_ticker` returns `"thin"`, so the event silently loses its next-close return. Is that intended?
  - "Loaded" is undefined for the halves split, the 20-session Q80 history and the next session: SPY-only or SPY+SPX? On today's data both give 463, but the code path differs.
  - For sessions with fewer than 20 earlier sessions, the doc does not say whether `events` emits no strict Event or emits one with `vetoed=None`.
  - The nearest-rank formula is not written out.
- **Fix:**
  - Define `next_day: Mapping[str, Session | None]`, built by `run.py` from the full `candidate_days` list, including early closes.
  - State that an early-close or unloaded next day gives `next_close=None`.
  - Define "loaded" as "SPY and SPX both load".
  - State "no strict Event when history < 20".
  - Write `q80 = sorted(v)[ceil(0.8*len(v)) - 1]`.

##### F5 🟡 Major: lines 163–165, §5 lines 94–96 — permutation algorithm not fixed; existing helper not cited

- **Discrepancy:**
  - The p-value is pre-registered with a seed, but the RNG procedure is not given (`random.Random(seed).shuffle` versus `.sample`, and per-iteration order). Different procedures give different p-values with the same seed.
  - The repo already has the same test: `services/research/strategies/order_flow_amt/delta_filter.py:283` `permutation_test`. It tests the same hypothesis (mean(kept) > mean(dropped)), returns `None` on an empty group, uses `random.Random(seed)`, and runs `rng.sample(pool, n_kept)` per iteration. Importing it would pull the same `imom` and `qc_ports` chain that needs pydantic, which conflicts with "Standard library only".
  - `holm` with `None` entries does not say whether the number of tests `m` counts only non-`None` p-values.
- **Fix:**
  1. State: "copy the algorithm of `delta_filter.permutation_test` (`random.Random(seed)`, `rng.sample(pool, len(kept))` per iteration, `>=` counts) into `study.py`; do not import it, to stay stdlib-only."
  2. State: "Holm `m` = number of non-`None` p-values."

##### F6 🟡 Major: line 173 — coverage tool does not exist in the environment

- **Discrepancy:** "run `pytest ... with line and branch coverage`", but neither `pytest-cov` nor `coverage` is in `services/research/requirements-linux-py312.lock`, and both imports fail in the services/research virtual env (.venv). `scripts/ci/research-python.sh` runs plain `pytest -q`.
- **Rationale:** the implementer must either add a dependency, which the standard bans as opportunistic, or drop the check.
- **Fix:** choose one:
  - Drop the coverage claim and keep "every branch" as a list of named test cases.
  - Name a one-off command, `uvx --with pytest-cov pytest --cov=strategies.fom_netflow_veto --cov-branch tests/test_fom_netflow_veto.py`, run from `services/research` (`pyproject.toml` sets `pythonpath = ["."]`), with no lock change.

##### F7 🟡 Major: line 177 — `verify:prepush` does not run the new Python test

- **Discrepancy:** `verify:prepush` = `verify:core && test:unit && test:contract && test:operations` (`package.json:63`). Python research suites only run in CI through `bash scripts/ci/research-python.sh` (`.github/workflows/ci.yml:339`). That script is also what enforces the `ci-suites.txt` listing.
- **Fix:** add a step before step 6: `VERTEX_RESEARCH_PYTHON="$(uv python find 3.12)" bash scripts/ci/research-python.sh`. The usage is documented in the script at line 80.

##### F8 🟡 Major: lines 147, 175, 181, §2 line 54 — pre-registration freeze and output guard not specified

- **Discrepancy:**
  - §8 says definitions do not change after the run, but nothing enforces it. The sibling runner already has a pattern for this:
    - `spec_status()` refuses to run when the spec hash differs from `rules.SPEC_SHA256`.
    - `git_state()` records the commit and dirty files.
    - `data.data_manifest` / `data.data_hash` record input files.
  - §2 says the runner refuses an output folder inside the repo, but the `run.py` row never mentions it. The existing helper is `strategies.flow_control.download.outside_repository(path, repo)`.
  - No default `--out` is given. Step 4 uses `~/Documents/reports/web/vertex-fom-netflow-veto/`.
- **Fix:** add to the `run.py` row:
  - `--out` (default `~/Documents/reports/web/vertex-fom-netflow-veto/`), passed through `outside_repository`, which is also applied to the data root.
  - A pinned SHA-256 of `design.md` §1–§7 (the text above `## Detailed Implementation Plan`); refuse to run on mismatch.
  - Record `git rev-parse HEAD`, dirty paths and `data_hash` in `results.json`.

##### F9 🟢 Nit: lines 48–50 — loader description is incomplete

- **Discrepancy:** `read_ticker` reads part `total` first when it exists. Only when `total` is absent does it sum `zero_dte` + `longer`, and then only over minutes present in **both** parts. A minute present in one part is dropped, which is why "a minute without a bucket adds 0" matters. Price comes from `zero_dte`, else `longer`. The returned failure reasons are not listed: `missing`, `empty`, `thin` (<300 minutes, `MIN_TOTAL_MINUTES`), `no_open_price`, `missing_price`. No `total` folder exists on the rig today, so the summary is accurate for now, but it is not complete.
- **Fix:** add one sentence covering these behaviors and constants.

##### F10 🟢 Nit: lines 47, 52–53, 174 — span and counts need labels

- **Discrepancy:**
  - SPY and SPX files start on 2024-12-24; only QQQ starts on 2024-12-23.
  - "469 candidate days" counts the 3 early closes that the "Sessions used" bullet excludes.
  - Step 3's "counts match section 2" has no explicit target.
- **Fix:** write "469 candidate days, 3 early closes, 466 full sessions, 463 SPY, 463 SPX, 463 both (3 `missing_price` per ticker)". Use that line as the step 3 check.

##### F11 🟢 Nit: line 149 — file boundary uses a directory

- **Discrepancy:** the standard wants exact paths and allows globs only for generated names.
- **Fix:** list `design.md`, `before-after.svg` and `data-flow.svg` (all marked Create), plus a glob for the EGM review reports.

##### F12 🟢 Nit: lines 153–154 — source fields and type homes not named

- **Discrepancy:** `read_ticker` returns `TickerSession | str`. The drift tuple is `.minutes` (minutes 0..389) and the price is `.price` (386 values). The doc also does not say where `Session` and `Event` are defined.
- **Fix:**
  - Write `spy = TickerSession.minutes`, `price = SPY TickerSession.price`.
  - State that `Session` and `Event` are frozen dataclasses in `study.py`.
  - State that `DriftMinute` is imported from `strategies.flow_control.control`, which uses only the standard library, so stdlib-only still holds.

---

**Next:** in `design.md` lines 159–160, change the `veto` signature to take an `inclusive: bool` argument (F2). It is a 2-minute edit and unblocks the test file.
