# Testing

## Layers

| Layer | Where | Runs with | Needs |
| --- | --- | --- | --- |
| Unit | `**/*.test.ts(x)` next to the code, `tests/generator/` | Vitest project `unit` | nothing |
| Contract | `**/*contract.test.ts` | Vitest project `contract` | nothing |
| Operations | `scripts/**/*.test.ts` | Vitest project `operations` | nothing |
| Acceptance | `scripts/**/*.acceptance.test.ts` (clone, init, install) | Vitest project `acceptance`; CI coverage lane, nightly and for changes to the init scripts (scripts/init) | a pnpm store or network |
| E2E helpers | `tests/e2e/helpers/*.test.ts` | Vitest project `e2e-helpers` | nothing |
| Integration | `tests/integration/**/*.test.ts` | Vitest project `integration` | Postgres |
| E2E | `tests/e2e/*.spec.ts` | Playwright project `e2e` | Postgres, build |
| Accessibility | `tests/e2e/*.a11y.spec.ts` | Playwright project `a11y` (axe) | Postgres, build |
| Portal input guard | `tests/e2e/portal-inputs.spec.ts` | Playwright project `inputs`, runs after `e2e` and `a11y` | Postgres, build |

Pick the lowest layer that proves the behavior. A rule in a service is a unit test. A contract's input, output and error codes are a contract test. SQL and migrations are an integration test. Only full user journeys (sign-in, cookies, navigation) need E2E.

## Commands

```sh
bun run test                 # every layer
bun run test:unit
bun run test:contract
bun run test:acceptance      # clone + init + install; CI runs it nightly and for changes to scripts/init
bun run test:integration     # needs the local test Postgres (below)
bun run test:e2e             # playwright test --project e2e
bun run test:a11y            # playwright test --project a11y
bun run verify:coverage      # unit + contract + operations + E2E helpers + acceptance, 100% gate
pnpm exec vitest run packages/api/src/contact.contract.test.ts
bun scripts/with-test-env.ts pnpm exec playwright test --ui
```

## The coverage gate

`vitest.config.ts` measures `apps/*/src`, `packages/*/src` and `scripts/` and fails below 100% on lines, branches, functions or statements. Tests, `.d.ts` files, `generated/` paths and `apps/web/src/features/generated-navigation.ts` are excluded.

Thresholds alone can be bypassed by excluding a file. `scripts/ci/test-invariants.test.ts` prevents that: it pins the coverage `include` and `exclude` lists, fails when a tracked non-test source file falls outside them, and checks that every test file runs in exactly one Vitest project. There are no committed coverage totals to update.

If coverage drops, write the missing test. Do not add ignore pragmas or exclusions.

Vitest always runs under Node through `pnpm exec`, even when Bun orchestrates the script: Bun does not implement the `node:inspector` coverage APIs that `@vitest/coverage-v8` needs. The raw report goes to the ignored `coverage/` directory.

### Tighten the ratchet

`bun run coverage:ratchet --summary <coverage-summary.json>` reads the merged summary of a full coverage run and prints, for every file in `scripts/ci/coverage-baseline.json`, which minimums can rise and which entries can go because the file is at 100%. Add `--write` to update the baseline. It never adds an entry and never lowers a minimum, and it keeps the entry of a file that the summary does not measure. The summary of a full run (`bun run verify:coverage`, or the CI shard reports of an exact commit merged with `COVERAGE_MERGE_DIR`) tightens the most. A run of a few test files is safe too: its numbers are never higher than those of the full run, so it only removes or raises what it proves. After a write, set `COVERAGE_RATCHET_LIMIT` in `scripts/ci/test-invariants.test.ts` to the new number of entries; the test requires the two to be equal. [docs/vertex-rebuild/sdlc-gauntlet.md](vertex-rebuild/sdlc-gauntlet.md#coverage-ratchet) shows the steps with the CI shard reports.

### Pure-move split of a listed file

A file in `scripts/ci/coverage-baseline.json` may be split into new files without raising its coverage first (owner decision 2026-11-11, ADR-017). The split must only move code. Commit it, then prove it with `bun run coverage:split-proof`:

```sh
bun run coverage:split-proof --from <listed file> --to <new file> [--to <new file>...] \
  --coverage-before <coverage-summary.json at the base> --coverage-after <coverage-summary.json at HEAD> [--base <commit>]
```

The base is the merge base of HEAD and the target branch (`git merge-base HEAD origin/vertex/rebuild-darkfactory-20260921`). `--base` names another commit, which must be an ancestor of HEAD; the command prints the base it used and, beside `--base`, the merge base. It reads the files after the split from HEAD, not from the working tree. `bun run verify:coverage` writes `coverage/coverage-summary.json`; run it once on the base and once on HEAD. The command finds each file in a summary by its exact repo-relative path; without one, it takes the one key that ends with `/<path>` and stops when more than one key ends that way. It stops when a percentage does not match its covered and total counts. It prints `Result: PROVED` only when all of these hold:

1. Diff: `git diff --name-only <base>..HEAD` lists only the original file, the new files, the baseline and `scripts/ci/test-invariants.test.ts`. The new files are in the folder of the original file and are plain `.ts` or `.tsx` files: no test (`.test.`, `.spec.`), declaration (`.d.ts`) or Next.js route or metadata file name (`page`, `layout`, `route` and the like). No file or folder at the base has a new file's name, even without its extension. So only the original file imports the new files.
2. Statements: every top-level statement of the original file is in exactly one file after the split, token for token, with the same syntax tree and in its original order. Comments and layout are not compared. An `export` may be added to a declaration; imports and the original file's re-exports of the new files are checked by rules 4 and 5. The command fails closed: it refuses, naming the statement, `export *`, destructuring declarations, exported expressions (`export default <expression>`, `export =`), `import defer` and a `var` declared inside a top-level block or loop (module-scoped, yet no top-level name) in any file of the split.
3. What moves: only code that runs nothing at load time. That is function declarations, interfaces and type aliases, and `const` or `let` declarations whose initializers are literals, functions, or arrays and objects of those (`as const` and `satisfies` allowed). Everything else stays in the original file: classes, `var`, ambient `declare` declarations, enums, namespaces, expressions and other statements. All declarations of one name stay in one file. Moved code may not name its own file (`import.meta` other than `import.meta.dirname`, `__filename`, `module`, `exports`); the same folder keeps `__dirname` and relative `require` and `import()` correct. The directives (such as `"use client"`) stay the first statements of the original file. A `"use server"` module, a file with a JSX pragma or a triple-slash reference, and code that calls `eval` do not split, and a new file may not contain `@ts-nocheck`.
4. Names and imports: every identifier that named an import or a top-level declaration of the original file names the same one after the split, never a global. A type-only import is not used as a value or exported without `type`, and no code assigns to an import; `@ts-ignore`, `@ts-expect-error` and `@ts-nocheck` do not hide these errors from the command. Not checked: code that stays and reads a moved `const` or `let` at load time above its declaration. The original throws a ReferenceError at load (temporal dead zone); after the split the import is already initialized, so such a split only turns a failing load into a successful one. Each imported name is imported under the same name, from the same module (relative specifiers resolve from each file's folder) and not as a value where the original imported it as a type. Or it is a declaration that the file of the split it comes from declares and exports, imported under its name, with `type` when it has no value. Aliases (`as`), new modules, and default and namespace imports of a file of the split are refused. The other modules load in the same order as before: a module may not stop loading, start loading or move. The import of the automatic JSX runtime (`react/jsx-runtime`) is not counted.
5. Exports: the original file exports the same names, each resolves to the same declaration, import or re-export, and each name is exported once (merged declarations of one name, such as `type X` and `const X`, aside). Re-exports of the new files name each name, do not rename, and carry `type` exactly for names without a value (interfaces, type aliases, `declare`).
6. Coverage: the covered and total lines, branches, functions and statements of the original file equal the sums over the files after the split.
7. Baseline: the entries of the files after the split are the values the command prints (a file at 100% has no entry), and everything else in the baseline is unchanged.
8. Limit: in `scripts/ci/test-invariants.test.ts` only the line `const COVERAGE_RATCHET_LIMIT = <n>;` changes, and `<n>` is the number of baseline entries after the split.

So the original file's minimums may fall only to the values the command prints, new files are listed only with those values, and nothing else in the baseline list changes. Commit the baseline entries the command prints, then run it again.

In the PR, put the command and its output in the description, and set `COVERAGE_RATCHET_LIMIT` in `scripts/ci/test-invariants.test.ts` to the number of entries after the split. The coverage summaries are supplied by the author, so the reviewer reruns the command on the PR head with summaries from their own `bun run verify:coverage` runs on the base and on HEAD. Comments are not compared, and stack traces name the file that runs, so the reviewer also checks stack-trace use and moved comments that tools read (bundler hints such as `@vite-ignore`), and that no code finds a new file by a name built at run time (a computed `import()`, a folder read).

Any other change to the moved code (a rename, a new parameter, a fix) goes in its own PR under the normal rule.

### CI check: the baseline never loosens

The merged coverage lane runs `bun run coverage:baseline-guard` after the thresholds pass (card vertex-coverage-baseline-base-diff-guard). It compares `scripts/ci/coverage-baseline.json` at the base with HEAD. A pull request runs on its test merge commit, whose first parent is the base; a push compares with the commit before the push; scheduled and manual runs, and a pull request without a merge commit, use the merge base with the target branch (the default without `--base`). Removing an entry or raising a minimum always passes. A new entry, a lower minimum, or a minimum that is not a number from 0 to 100 fails, unless all of these hold:

1. Shape: besides the baseline and the `COVERAGE_RATCHET_LIMIT` line of `scripts/ci/test-invariants.test.ts` (rule 8 of the split proof checks that line), the change modifies exactly one file, which the base baseline lists (the original file), and only adds new files.
2. Bound: in the merged `coverage/coverage-summary.json`, the files of the split together still meet each minimum that the original file had at the base.
3. Proof: `coverage:split-proof` prints `Result: PROVED` for that split, with the merged summary as the coverage after the split.

CI has no coverage run of the base, so the guard gives the proof the sums over the files after the split as the coverage before it. The proof's totals check therefore always holds in CI; the bound in step 2 replaces it. The reviewer still reruns the proof with real summaries from the base and from HEAD, as described above. Run the guard locally with `bun run coverage:baseline-guard --coverage-summary coverage/coverage-summary.json` after `bun run verify:coverage`.

## Generated artifacts

Generated files are checked against their sources in `verify:prepush` and the core lane. Regenerate instead of editing them:

| Source changed | Regenerate | Check |
| --- | --- | --- |
| oRPC contract | `bun run openapi:generate` | `bun run openapi:check` |
| Better Auth config | `pnpm --filter @darkfactory/auth exec bun run auth:schema:generate` | `bun run auth:schema:check` |
| Drizzle schema | `bun run db:generate` | `bun run db:check` |
| A workspace `package.json` | `bun run docs:generate` | `bun run docs:check` |
| The instant backtest engine, the chart indicator math, or the golden fixtures | `bun run vertex:golden-battery -- write` (see [golden-battery/README.md](golden-battery/README.md)) | the operations test `scripts/golden-battery/battery.test.ts` |
| The Python indicator library or the pandas reference | nothing to regenerate; to change the reference, run `services/research/tests/golden/make_golden_reference.py` | local only: `python -m pytest tests/test_golden_battery.py tests/test_golden_pandas_reference.py` in `services/research` (CI does not run the Python research suite) |

## How E2E runs

One `playwright test` run covers both projects. Everything uses Playwright built-ins:

- **Environment:** `playwright.config.ts` generates a run id, secrets, ports and a per-run database URL once. Workers inherit them. Remote provider credentials are blanked and `APP_ENV=test`.
- **webServer:** Playwright starts two servers and stops them afterwards. The first is a private portless HTTPS proxy with its own state directory and port. The second is the production build of the web app behind that proxy.
- **globalSetup:** creates the run database, migrates, resets and seeds it (exactly three identities), and starts the email preview capture server. Its teardown drops the database and removes the previews.
- **Per-file isolation:** each database-backed spec calls `resetDatabase` in `test.beforeAll`.
- **TLS:** there is no `ignoreHTTPSErrors`. Chromium trusts only the portless CA, through an SPKI pin (`--ignore-certificate-errors-spki-list`), and Node-side requests trust it through `NODE_EXTRA_CA_CERTS`.
- **CI policy:** `forbidOnly`, `retries: 1` and `failOnFlakyTests`. A test that passes only on retry fails the run. Traces are recorded on the first retry.
- **Evidence screenshots:** E2E screenshots show mock data. Take them with `captureMockEvidence` (`tests/e2e/helpers/evidence.ts`): dark mode, scrolled to the top first (a full-page shot of a scrolled page draws the fixed sidebar and the sticky tab bar in the middle of the image), and a "MOCK DATA" banner. Evidence for the owner of a live page comes from the live app (headless Chrome on the rig), not from E2E. `findLayoutProblems` in the same file lists elements cut off on the right.

Local runs need Postgres and a production build: `bun run verify:browser` builds first. Use `bun scripts/with-test-env.ts pnpm exec playwright test --ui` for an interactive loop with the trace viewer.

## Integration tests

Integration tests use `@darkfactory/testkit/postgres` to create an isolated database per file on the maintenance server in `DATABASE_URL`. The testkit refuses a non-local or non-test maintenance database. Start Postgres with `bun run setup` or `bun run db:test:up`, then run `bun run test:integration`. Like the browser lane, it runs through `scripts/with-test-env.ts`, which sets `APP_ENV=test` and points `DATABASE_URL` at `TEST_DATABASE_URL`, or at the compose test role when that is empty, so the app database in `.env` is never used.

The browser lane (`bun run verify:browser`) needs the same two variables.

Roles come from the init SQL in `infra/docker/postgres.compose.yml`, which runs only when the server is created. After a change to that file, recreate the server: `bun run db:test:down`, then `bun run db:test:up`. A change to `command` alone also makes `db:test:up` recreate it. Both ways drop every test database on that server, so first check that no other job runs integration tests or the pre-push gate on it. The server sets `max_locks_per_transaction=256` because parallel per-file migrations on a many-core host fill the default shared lock table ("out of shared memory", SQLSTATE 53200). `scripts/ci/rig-postgres.sh` sets the same `max_prepared_transactions` and `max_locks_per_transaction`.

## CI lanes

| Lane | Script | What it proves |
| --- | --- | --- |
| core | `verify:core` | format, lint, generated artifacts (OpenAPI, auth schema, docs), typecheck; in CI also the Python research, execution and native service suites (`scripts/ci/research-python.sh`) and the Rust native service suites (`scripts/ci/native-rust.sh`) |
| coverage | `verify:coverage` | unit, contract, operations and E2E-helper tests at 100% coverage |
| integration | `verify:integration` | repositories, migrations, auth and API against real Postgres |
| browser | `verify:browser` | production build, Playwright `e2e` and `a11y` |

In CI the coverage lane does not run the tests itself. A 2-vCPU runner cannot finish them within the 30-minute job limit, so `Coverage shard` jobs run them first: twelve Vitest shards of the unit, contract, operations and E2E-helper projects, two named shards for the native-evidence suite (`native-evidence-1` and `native-evidence-2`, listed in `NATIVE_EVIDENCE_SHARDS` in `scripts/lib/coverage-shards.ts`; the suite is split into four files whose tests are bound by the JavaScript main thread, so each named shard runs its two files in parallel workers on the 4-vCPU hosted runner), and one job for the acceptance project. The acceptance job is the longest CI job (its fresh-clone test reruns the whole unit suite; 50-minute limit), so it is not part of every run (owner decision 2026-11-11): it runs on the nightly run of the live line (07:23 UTC), on a manual run, and on a pull request or push that changes scripts/init.ts, a file under scripts/init/ or `scripts/lib/git-env.ts`, or whose changed files cannot be listed (`scripts/ci/ci-changes.sh`). When it runs, the coverage lane requires its report, so it is a required check for those pull requests. The five-turn debate test (`vertex-research-chat-debate-five-turn.test.ts`, one test of 10 to 15 minutes on a hosted runner) has its own named shard, `debate-five-turn` (`DEBATE_FIVE_TURN_SHARDS` in `scripts/lib/coverage-shards.ts`), with the same rule (owner decision 2026-11-15): it runs on the nightly run, on a manual run (this includes the exact-SHA run before a deploy), and on a pull request or push that changes a debate file (the `touches_debate` paths in `scripts/ci/ci-changes.sh`) or whose changed files cannot be listed. The pre-push hook still selects it on each push through the `packages/api` `test:unit` script. As before the split, the test runs there only with a parity interpreter (`VERTEX_TEST_PYTHON`, or the git-ignored `private/tools/research-py312`) and skips without one (`researchParityPythonSkip` in `packages/api/src/server/research-python.test-support.ts`); a checkout without that interpreter gets this test only from CI. The operations test `scripts/ci/debate-path-closure.test.ts` keeps the Python part of the debate paths complete: it imports the native consumer of the five-turn test (`DEBATE_BRIDGE_SCRIPT` in `packages/api/src/server/vertex-research-chat-debate-bridge.test-support.ts`) in the same interpreter, with the same search path, and fails, naming each file, when a first-party Python file that the consumer loads at start is not a debate path. It also fails when the consumer itself has an import statement inside a function, because the import does not run `main()`. It does not see imports inside a function of another module or dynamic imports (`importlib.import_module`). Unlike the five-turn test, it never skips in GitHub Actions. The changes job counts the planned shards (`shard_reports`), and the coverage lane requires that number of reports. Each shard uploads a Vitest blob report as a run artifact (`coverage-blob-<n>`) and checks no threshold. Only the coverage lane (its own job, `verification-coverage`) waits for the shards; the core, integration and browser lanes start at once and run beside them. The coverage lane then merges the reports (`COVERAGE_MERGE_DIR`) and enforces the 100% thresholds on the combined coverage. `scripts/coverage-lane.ts` selects the mode from `COVERAGE_SHARD` or `COVERAGE_MERGE_DIR`; with neither set it runs the whole lane in one process. Blob reports hold absolute paths, and the rig runners check out into different directories. So each shard replaces its checkout root with `<coverage-lane-root>` in its report, and the merge replaces that token with its own checkout root.

Coverage ratchet: every measured file must reach 100% lines, branches, functions and statements, except the files listed in `scripts/ci/coverage-baseline.json`. Those files were below 100% when Vertex moved to TypeScript (2026-10-11). Each has its own recorded minimums, which may only rise. Raise a file's numbers when its tests improve, and remove the file when it reaches 100%. `scripts/ci/test-invariants.test.ts` fails if the number of entries differs from its limit (`COVERAGE_RATCHET_LIMIT`; lower the limit when an entry goes), if a listed file is already at 100%, or if the Vitest thresholds stop matching the list. The one exception is a [proved pure-move split](#pure-move-split-of-a-listed-file). The coverage lane also fails a baseline that loosens against the base ([CI check](#ci-check-the-baseline-never-loosens)).

`bun run verify` runs all four locally. `bun run verify:prepush` runs the fast subset on every push: everything except the tests that need Postgres, a build, or a fresh install (integration, browser, acceptance).<!-- init:start --> One check of the acceptance test also runs on every push: the leftovers test of the init scripts (scripts/init, operations project) plans the init in memory on the tracked files and fails when a file would keep the name of the upstream template or of its owner account afterwards. Reword the line that the failure names ("the owner", "the public repository", "the upstream template"); add an entry to the `ALLOWED_LEFTOVERS` list next to that test only for a recorded provenance file that must not change.<!-- init:end --> When the browser lane fails, CI uploads the Playwright report and traces as the run artifact `playwright-failure-<run>-<attempt>`. In CI the browser lane runs through `scripts/ci/browser-lane.sh`: it runs `verify:browser` and its own PostgreSQL in a private network namespace with only loopback. Chromium fails in-flight requests with `net::ERR_NETWORK_CHANGED` when a host network interface changes (a Wi-Fi drop, or a Docker network of another job on the shared rig), so the namespace keeps those changes away from the browser. Where unprivileged user namespaces are not available (GitHub-hosted Ubuntu), the script warns and uses the host network.

On pull requests the browser lane can run fewer specs. The CI step `Choose browser specs` runs `scripts/browser-specs.ts` on the change of the merge commit against the base branch tip. When every changed path is outside the web build, the app and the browser suite (`.agents/`, `.claude/`, `.vscode/`, `docs/`, `infra/`, `research/`, `services/`, `tests/generator/`, `tests/integration/`, root Markdown files and `LICENSE`), the lane runs `tests/e2e/smoke.spec.ts` and every changed spec file. Any other changed path, a git error, and every push or manual run use the full suite. Add a folder to `NO_BROWSER_INPUT` in `scripts/lib/browser-specs.ts` only when no import or file read of the app, the build or the suite reaches it.

The core lane also runs `scripts/ci/research-python.sh`. It makes a temporary virtual environment with CPython 3.12 from the hash-pinned lock `services/research/requirements-linux-py312.lock` and runs pytest on the suites in `services/research/tests/ci-suites.txt`. That file lists every `test_*.py` file in a `tests` folder under `services/research` and in `services/execution/tests`. The script stops when a test file is not listed, so add every new test file to it. In CI the job definitions that run this script or `scripts/ci/test-python.sh` install CPython 3.12 first, with the step "Set up Python" (`actions/setup-python`); the scripts do not use the system Python of the runner image. Local run: `VERTEX_RESEARCH_PYTHON="$(uv python find 3.12)" bash scripts/ci/research-python.sh`.

One of these suites, `services/research/tests/test_tradetrap_eval.py`, replays a recorded model eval: how the research-chat agent answers when its evidence, its messages or its persona contain hostile or false text. It fails with a list of stale trials when the system instruction, the response schema, the prompt builder or a scenario changes. [tradetrap-eval.md](vertex-rebuild/tradetrap-eval.md) has the results and the command that records again.

Three more runs in the same script use their own temporary virtual environments. The numeric run installs `services/research/requirements-numeric-linux-py312.lock` (the base pins plus `numpy==2.4.6` and `scipy==1.18.1`) and runs the suites in `services/research/tests/ci-suites-numeric.txt` with `VERTEX_REQUIRE_NUMERIC=1`. The Nautilus run installs `services/research/requirements-nautilus-linux-py312.lock` (the base pins plus `nautilus-trader==1.227.0` and pandas; glibc 2.35 or later) and runs the suites in `services/research/tests/ci-suites-nautilus.txt` with `VERTEX_REQUIRE_NAUTILUS=1`. The gs-quant run installs `services/research/requirements-gsquant-linux-py312.lock` (the base pins plus `gs-quant==2.2.4`, pandas 3.1.1, SciPy and statsmodels) and runs the suites in `services/research/tests/ci-suites-gsquant.txt` with `VERTEX_REQUIRE_GSQUANT=1`; those tests block network sockets and use no Goldman Sachs Marquee session (see [gs-quant](vertex-rebuild/gs-quant.md)). In these runs a missing numeric backend or engine fails instead of skipping. The pandas suites use `importorskip`; pandas is pinned in the Nautilus lock. In the base run the tests that need numpy, scipy, pandas or nautilus-trader skip.

A fifth run installs `services/research/requirements-services-linux-py312.lock` (the base pins plus `ada-url==4.0.0` and `cryptography==46.0.3`) and runs the native service suites in `services/research/tests/ci-suites-services.txt`: every `test_*.py` file in `services/contracts/python`, `control-client`, `gateway`, `host`, `kernel-bridge`, `market-data` and `vibe-trading`. The script stops when one of those files is not listed.

Additional optional-backend runs in the same script use their own temporary virtual environments: the OpenBB run (`services/openbb/requirements-openbb-linux-py312.lock`, `services/research/tests/ci-suites-openbb.txt`), the prediction-market run (`services/research/requirements-prediction-linux-py312.lock`, `services/research/tests/ci-suites-prediction.txt`, `VERTEX_REQUIRE_PREDICTION=1`), the ML4T stats run (`services/research/requirements-ml4t-linux-py312.lock` with `empyrical-reloaded==0.7.3` and `alphalens-reloaded==0.5.1`, `services/research/tests/ci-suites-ml4t.txt`, `VERTEX_REQUIRE_ML4T=1`; offline with network sockets blocked, see [ml4t-stats](vertex-rebuild/ml4t-stats.md)), and the `hftbacktest` queue/latency fill-model run (`services/research/requirements-hftbacktest-linux-py312.lock` with `hftbacktest==2.4.4`, `services/research/tests/ci-suites-hftbacktest.txt`, `VERTEX_REQUIRE_HFTBACKTEST=1`; offline on synthetic L2 feeds with network sockets blocked, see [hftbacktest-fills](vertex-rebuild/hftbacktest-fills.md)).

The core lane also runs `scripts/ci/native-rust.sh`. It runs `cargo test --locked` from `services/kernel-bridge` (the only `Cargo.lock`) for `vertex-contracts`, `vertex-execution-kernel` and `vertex-kernel-bridge`. The kernel-bridge build script needs a reviewed build identity, so the script computes the kernel source digest with the algorithm of `build.rs`, uses the build ID `ci-unreviewed-test`, and generates the contract bundle for the parity test with `scripts/vertex-contracts.ts generate`. The test binary is never a release artifact. `services/ibkr-history` has no `Cargo.lock` and is not tested.

TS-side Python tests: every `packages/api` test that starts a Python child uses one interpreter, `VERTEX_TEST_PYTHON` (`packages/api/src/server/research-python.test-support.ts`). Each coverage shard makes it with `scripts/ci/test-python.sh` from `services/research/requirements-sdk-linux-py312.lock` (the services lock plus the research SDK stack: `agno==1.7.12`, `openai==1.93.0`, `httpx==0.28.1` and their closure). In GitHub Actions (`GITHUB_ACTIONS=true`) the interpreter-only suites (`vertex-runtime-composite`, `-hmm` and `-jump`) fail when the variable is missing; locally they skip. `turbo.json` passes `VERTEX_TEST_PYTHON` through to `test:unit`. Local run: `export VERTEX_TEST_PYTHON="$(bash scripts/ci/test-python.sh /tmp/vertex-test-python | tail -1)"`.

Pre-push does not set `VERTEX_TEST_PYTHON` (decision of 2026-11-20, card `vertex-prepush-parity-python-skip`). Without it and without `private/tools/research-py312`, pre-push skips the five-turn debate test (see the coverage lane paragraph above), the other parity tests (`vertex-research-chat-inputs`, `-execution-runtime`), the interpreter-only suites (`vertex-runtime-composite`, `-hmm`, `-jump`) and the tests that need the research SDK packages (native evidence, rendezvous, worker rights). Reason: the five-turn test alone took 552 to 804 s in pre-push runs on the rig (2026-11-15), and the one variable turns on all of these tests. CI runs them in the coverage shards (the five-turn test only nightly, on manual runs and on pull requests that change a debate path). To run them before a push, set `VERTEX_TEST_PYTHON` with the local run command above.

Pre-push never runs the four native-evidence files at the same time as the `unit` project of `packages/api`: the `test:unit` script of `packages/api` also selects the two native-evidence shard projects, and these have `sequence.groupOrder: 1`. Vitest runs the groups one after the other; the native-evidence files start after the `unit` and `debate-five-turn` projects when the run has more than one worker. One of these tests took 47 s alone and 180 s when it ran at the same time as the 32 workers of the `unit` project (measured on the rig, 2026-11-15, one test). The script also selects the `debate-five-turn` project. That project keeps group 0 (the default), so the five-turn debate file runs at the same time as the `unit` project, as it did before it had its own project.

## Status language guards

A status that a person reads is a definite state with its reason (owner rule 2026-11-11). A vague placeholder is not a status: "unknown", "N/A", "unavailable", "not available", "not known", "not set", "unspecified", a bare dash, "?" or "…". Two guards enforce this with one scanner, `scripts/lib/status-language.ts`:

| Guard | Scans | Allow list |
| --- | --- | --- |
| `apps/web/src/status-language.test.ts` | every displayed text of `apps/web/src` | `apps/web/src/status-language-allowlist.ts` |
| `packages/api/src/status-language.test.ts` | every text and wire value of `packages/api/src` (contracts, services and the modules next to them) | `packages/api/src/status-language-allowlist.ts` |

- The scanner reads JSX text, string literals and template literals, so the values of a contract enum count too. A wire value that holds a vague word counts in every spelling: `unknown`, `source_unavailable`, `outcome-unknown`, `SERVICE_UNAVAILABLE`. A word inside a camelCase name (`unknownCount`) does not count.
- The scanner does not read types, operands of a comparison, `case` labels, `data-*` attributes, module paths, and the first argument of `split`, `replace`, `replaceAll`, `startsWith`, `endsWith`, `includes` and `indexOf`. It skips tests (`*.test.*`, `*.spec.*`, `test/`), `*.test-support.ts`, `*.d.ts`, fixtures, generated and built code (`generated/`, `dist/`, `node_modules/`) and lab pages.
- A guard fails on a vague text that has no entry in its allow list, on a text that occurs more often than its entry says, on an entry whose text is gone or occurs less often, and on an entry without a reason.
- For a new text, name the state (cause, since when, next step) and add no entry. For a new wire value, name the state too (`not_classified`, `not_reported`, `no_term_data`). When stored rows keep an old word, map it where the response is built (`contractValue` in `packages/api/src/server/flow/flow-snapshot.ts`).
- An entry with `open: true` is a known ambiguous text, or a wire value that the app prints as it arrives. `MAX_OPEN` in each guard is the number of open entries; it only goes down.
- After a deliberate change, run the guard with `UPDATE_STATUS_LANGUAGE=1`, write the reason of each `REASON REQUIRED` entry, then run `biome format --write` on the list.

## Workerd outbound adapter runtime checks

Node accepts `fetch` options that Cloudflare `workerd` rejects with a `TypeError` before sending any request (for example `redirect: "error"` and unsupported `cache` modes such as `"default"` or `"force-cache"`). Two operations tests cover this boundary on every push (`verify:prepush`) and in the CI coverage shards:

- `scripts/ci/fetch-redirect.test.ts`: static source guard against literal `redirect: "error"` in non-test code under `packages/` and `apps/`.
- `scripts/ci/workerd-adapter-fetch.test.ts` (powered by `scripts/ci/workerd-replay.ts`): boots the repository's pinned `workerd` binary (resolved from `apps/web` through `wrangler` and `miniflare`) with the exact `compatibility_date` and `compatibility_flags` from `apps/web/wrangler.jsonc` and loopback-only outbound networking (`allow = ["local"]`). It replays all 31 workerd-reachable fetch-based and fetch-SDK (`Resend`, `groq-sdk`) outbound adapters across `packages/` and `apps/web/` against a loopback `200`/`302` server, asserting zero `workerd` errors and confirming first-party manual-redirect adapters never follow `302` responses. A TypeScript AST inventory check (`sourceHasOutboundFetch`) fails when a new tracked `fetch`/`fetcher`/`fetchImpl`/`fetchRequest` or `Resend`/`Groq` file is added without either a replay case or a documented non-workerd exclusion. Note: `packages/observability/src/server/otel.ts` uses `@opentelemetry/exporter-*-otlp-http`, which selects Node's `node:http` transport under Node/Vitest rather than `fetch`, so it is outside this `fetch` replay harness.

## Test deadlines under load

The default deadlines (5 s per test, 10 s per hook) scale with the CPU shortage of the host: `scripts/lib/test-timeout-scale.ts` computes a scale from 1 to 8 as the one-minute load average divided by the number of CPUs, times a factor for a CPU quota. A hung test still fails after at most 40 s, a hung hook after at most 80 s.

- Before the run, `vitest.config.ts` measures the load. A plugin hook then adds the run's own worker count (`maxWorkers`) to that load and publishes the sum as the load floor (`VITEST_TIMEOUT_LOAD_FLOOR`). It prints the scale when it is above 1, for example `[vitest] timeouts x2.2: load 36.0 + 32 workers on 32 CPUs ...`.
- Before each test file, `scripts/lib/test-timeout-setup.ts` measures again and uses the larger of the current load and the floor. Early in a run the one-minute average does not yet show the run's own workers; later in a run it shows the load of other processes on the host (card `vertex-timeout-scale-stale-under-load`, 2026-11-20).
- A test or suite with its own budget uses `scaledTimeout(ms)`, which multiplies the budget by the scale of the current file.
- `VITEST_TIMEOUT_SCALE=<n>` (a number of at least 1; values above 8 count as 8) pins the scale for a run: no floor and no per-file measurement. Nested Vitest runs inherit the value. A `--testTimeout` or `--hookTimeout` option on the command line that differs from the scaled default also turns off the floor and the per-file measurement.

## jsdom fetch guard

Vitest registers `scripts/lib/jsdom-fetch-guard-setup.ts` in root `test.setupFiles` (card `vertex-web-unit-fetch-guard`). Before each `// @vitest-environment jsdom` test file runs, `scripts/lib/jsdom-fetch-guard.ts` assigns a guard directly to `globalThis.fetch` that rejects immediately with an `Error` naming the target URL instead of opening a real socket to `localhost`.

- Node-environment test files (`window === undefined`) are left untouched.
- Because the guard is assigned directly rather than installed with `vi.stubGlobal`, `vi.stubGlobal("fetch", ...)` + `vi.unstubAllGlobals()` and `vi.spyOn(globalThis, "fetch")` + `vi.restoreAllMocks()` restore `globalThis.fetch` back to the guard.
- In Vitest 5, `jsdom.teardown` does not restore `globalThis.fetch`; keeping Node-environment tests unaffected relies on Vitest's default `isolate: true` (fresh worker per file). If worker reuse (`--no-isolate`) is ever enabled, the guard must save and restore the original `fetch` during jsdom teardown.

## Writing good tests

- Use fakes from each brick's `./test` export instead of mocking SDKs.
- Assert on stable error codes, not message text.
- Keep one behavior per test and name the test after it.
- Do not add sleeps in E2E. Wait on locators and responses.
- Never add `.only` or `.skip` to get green. `forbidOnly` fails CI.
- Run web tests that show browser-local time (`sinceClock`, `localClock`, `toLocaleTimeString`, `toLocaleDateString`) under `TZ=UTC` before you push. GitHub runners use UTC and CI does not set `TZ`, so a test that passes in the rig's zone (America/New_York) can fail in CI (PR #305). Run the changed files once with `TZ=UTC` and once with another zone, for example `TZ=UTC pnpm exec vitest run apps/web/src/components/portal/nautilus-arm-control.test.tsx` and the same command with `TZ=Asia/Tokyo`. Build the expected strings with the same helper and the same zone as the code, or give the page model a fixed zone; never hard-code a local hour.
