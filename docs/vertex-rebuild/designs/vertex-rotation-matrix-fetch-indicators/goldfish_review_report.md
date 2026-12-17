# Goldfish Review Report

**Target:** `docs/vertex-rebuild/designs/vertex-rotation-matrix-fetch-indicators/plan.md` (`lines 1-50`, full file)

## Summary Counts

- **PROPOSE FIX:** 8 (1 Blocker, 5 Major, 2 Nit)
- **CONTEST:** 2 (1 Major, 1 Nit)
- **DECLINE:** 1 (1 Major)
- **ESCALATE:** 0

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-codebase-details` | completed |
| `egm-implementation-readiness` | completed |
| `egm-design` | completed |
| `egm-zoom-out` | completed |
| `egm-structural` | completed |
| `egm-style` | completed |
| `egm-comprehension` | completed |

## Prioritized Findings (Blockers -> Major -> Nits)

### [B1] Regression test specification omits four failure modes for static traversal and Bun loading - Severity: Blocker

- **Classification:** `PROPOSE FIX`
- **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-design`
- **Affected Scope:** `plan.md:31, 37-38, 46` (`Fix` #2 bullet 3, `Risks and Rollback`, `Acceptance Check` #1)
- **Discrepancy Description:** `plan.md:31` specifies a regression test that parses exported paths from `vertex-research-lenses-fetch`, checks transitive *relative* imports from `collect-rotation-matrix.ts` and `collect-deep-value.ts`, and loads both collectors in Bun from a temporary directory outside the repo. Four concrete edge cases are underspecified and can make the test silently miss regressions or fail in Vitest/Bun:
  1. `packages/shared/src/indicators/index.ts` uses `export { ... } from "./trend.ts"` and `export { ... } from "./week52-screen.ts"` (re-exports, not `import` statements). A parser that only matches `import ... from` stops at `index.ts` and never traverses `trend.ts` or `week52-screen.ts`.
  2. Checking only *relative* imports misses bare or workspace package imports (e.g., `"zod"`, `"@darkfactory/..."`), which fail in the isolated runner directory because it has no `node_modules`.
  3. Both collectors call `await runIfMain(import.meta, ...)` at module top level (`scripts/research-lenses/collect-rotation-matrix.ts:273`, `scripts/research-lenses/collect-deep-value.ts:328`). Running `bun <collector.ts>` directly sets `import.meta.main === true` and executes live network calls; passing a relative path to `await import(process.argv[1])` fails in Bun (`Cannot find module`). Verified with Bun 1.4.2: `bun --no-env-file -e 'import { pathToFileURL } from "node:url"; await import(pathToFileURL(process.argv[1]).href);' <abs-temp-path>` with `cwd` set to the temp dir loads both collectors with exit code 0 and zero side effects.
  4. Exporting the temp directory via `git archive HEAD` misses uncommitted local edits when running Vitest before commit; copying the working-tree contents of the parsed exported paths into `mkdtempSync(join(tmpdir(), ...))` tests uncommitted edits locally and HEAD in CI.
- **Rationale & Recommendation:** Tighten `Fix` #2 bullet 3 in `plan.md` to specify: (a) parse `import`, `export ... from`, and dynamic `import()` specifiers starting from `collect-rotation-matrix.ts` and `collect-deep-value.ts`, enforcing that every non-relative specifier starts with `node:` and every relative target resolves inside the parsed exported directories (and never walking `*.test.ts` files directly, which import `vitest`); (b) copy the working-tree files for the parsed exported paths into an isolated temp directory outside the repo (`mkdtempSync(join(tmpdir(), ...))`); and (c) load each collector via `bun --no-env-file -e` + `pathToFileURL(process.argv[1]).href` so `import.meta.main` stays `false` and `PATH` from the test process locates `bun`.

### [M1] Rollback instruction restores the broken runner state without a working recovery path - Severity: Major

- **Classification:** `PROPOSE FIX`
- **Reviewer Lens:** `egm-design`, `egm-zoom-out`, `egm-implementation-readiness`
- **Affected Scope:** `plan.md:42` (`Risks and Rollback`)
- **Discrepancy Description:** `plan.md:42` states: "Revert the PR and reinstall the previous `~/.local/bin/vertex-research-lenses-fetch`." Because commit `e070dc6da` is already merged on `vertex/rebuild-darkfactory-20260921` and `scripts/research-lenses/rotation-matrix.ts:5-9` already imports `../../packages/shared/src/indicators/index.ts`, reverting this PR alone and reinstalling the previous fetch script immediately returns `vertex-rotation-matrix.service` to failing with exit code 1 (`Cannot find module`) and overwrites `$APP` on the next run.
- **Rationale & Recommendation:** Update the `Rollback` bullet to state the actual recovery options: reverting this PR and reinstalling the previous `~/.local/bin/vertex-research-lenses-fetch` returns `vertex-rotation-matrix.service` to the pre-fix failure state unless either (a) the `rotation-matrix.ts` indicator import is also reverted (or `LENSES_BRANCH` is pinned to a pre-`e070dc6da` ref), or (b) `vertex-rotation-matrix.timer` is disabled while QuantVPS retains the last valid `rotation-matrix.json` (`push-research-lenses.sh` only pushes after a valid new `latest.json` is written).

### [M2] Stale single-folder archive documentation in `scripts/research-lenses/lens-io.ts` and fetch script header - Severity: Major

- **Classification:** `PROPOSE FIX`
- **Reviewer Lens:** `egm-codebase-details`, `egm-comprehension`, `egm-zoom-out`
- **Affected Scope:** `plan.md:8-13, 25-27, 32` (`Files touched`, `Fix` #1 and #3)
- **Discrepancy Description:** `plan.md` lists only `infra/quant-vps/research-lenses/README.md` and `docs/vertex-rebuild/research-lenses.md` for documentation sync, missing two directly contradicted source comments:
  1. `scripts/research-lenses/lens-io.ts:2-4` states: ``The rig runs these jobs with Bun from a `git archive <ref> scripts/research-lenses` extract: no node_modules and no workspace packages. Runtime files here import only node:* builtins and sibling files.`` (`scripts/research-lenses/history-bars.ts:4` points readers directly to `lens-io.ts` for this rule.)
  2. `infra/quant-vps/research-lenses/vertex-research-lenses-fetch:3` states: `# Exports scripts/research-lenses from vertex-research-public into the runner directory`.
  Additionally, `docs/vertex-rebuild/research-lenses.md:3` carries `Updated: 2026-12-15` and its `Parts` table (`line 29`) lists only `scripts/research-lenses/`.
- **Rationale & Recommendation:** Add `scripts/research-lenses/lens-io.ts` (comment-only update; zero executable/coverage impact) to `Files touched` and `Fix` #3 so it documents the exact allowed runtime imports (`node:*` builtins, sibling files, and pure leaf modules under `packages/shared/src/indicators/`). Update `vertex-research-lenses-fetch:3` in `Fix` #1, and update `docs/vertex-rebuild/research-lenses.md` (`Updated:` line, `Parts` table, and `Data path` step 1) plus `infra/quant-vps/research-lenses/README.md:7`.

### [M3] `ExecStartPre` failure semantics and affected-service scope are inaccurate - Severity: Major

- **Classification:** `PROPOSE FIX`
- **Reviewer Lens:** `egm-codebase-details`, `egm-comprehension`, `egm-design`
- **Affected Scope:** `plan.md:7, 39-40` (`Host scope`, `Risks and Rollback`)
- **Discrepancy Description:** `vertex-rotation-matrix.service:11` and `vertex-deep-value.service:12` both declare `ExecStartPre=%h/.local/bin/vertex-research-lenses-fetch` (mandatory, without a leading `-`). When `cat-file -e` fails on an older `LENSES_BRANCH`, `vertex-research-lenses-fetch` exits non-zero and systemd aborts `ExecStart`, failing **both** services rather than falling back to the previous `$APP` directory. `plan.md:40` says "so the previous working runner directory stays intact" without stating that the unit still fails, and `plan.md:7` omits `vertex-deep-value.service` from `Host scope`.
- **Rationale & Recommendation:** Include `vertex-deep-value.service` in `plan.md:7` (`Host scope`), and clarify `plan.md:40` to state that `cat-file -e` preserves the existing `$APP` directory on disk (preventing a partial/empty swap) while systemd still fails the service run because `ExecStartPre=` is mandatory.

### [M4] Bash export declaration, `--` pathspec separator, and missing-indicators stderr assertion - Severity: Major

- **Classification:** `PROPOSE FIX`
- **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`
- **Affected Scope:** `plan.md:25-31` (`Fix` #1 and #2)
- **Discrepancy Description:** `plan.md:27` does not specify how `vertex-research-lenses-fetch` structures its `git archive` pathspecs so the regression test in `Fix` #2 can parse them without brittle regexes, nor does it include `--` before pathspecs (`git -C "$REPO" archive "origin/$BRANCH" -- ...`). In addition, `plan.md:30` does not specify asserting that `stderr` names `packages/shared/src/indicators/index.ts` when indicators are missing (matching the existing `collect-rotation-matrix.ts` stderr check at `research-lenses-rig.test.ts:237`; verified `git cat-file -e` exits 128 with `fatal: path '...' does not exist in '...'`).
- **Rationale & Recommendation:** In `Fix` #1, declare a single path list or use `git -C "$REPO" archive "origin/$BRANCH" -- scripts/research-lenses packages/shared/src/indicators | tar -x -C "$APP.new"` so `Fix` #2 has a stable, single-source syntax to parse (and verify `set -euo pipefail` aborts before `rm -rf "$APP"` if either `git archive` or `tar` fails). In `Fix` #2 bullet 2, explicitly assert `run.status !== 0`, `run.stderr` matches the missing path (`collect-rotation-matrix.ts` or `packages/shared/src/indicators/index.ts`), and `stale.ts` remains in `$APP`.

### [M5] Post-merge install command, live-run side effects/duration, and PR merge-condition line omitted - Severity: Major

- **Classification:** `PROPOSE FIX`
- **Reviewer Lens:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-zoom-out`
- **Affected Scope:** `plan.md:33, 41, 48-50` (`Fix` #4, `Risks and Rollback`, `Acceptance Check` #3-#5)
- **Discrepancy Description:** Four operational details are missing from the ship/verify sequence:
  1. `Fix` #4 does not give the `install -D -m 0755 infra/quant-vps/research-lenses/vertex-research-lenses-fetch ~/.local/bin/vertex-research-lenses-fetch` command (from `infra/quant-vps/research-lenses/README.md:17`) or state that it installs from the merged default-branch checkout so mode `0755` and merged bytes are guaranteed.
  2. `plan.md:41` describes the live `vertex-rotation-matrix.service` run as read-only fetches, omitting that a successful run writes `~/.local/share/vertex-research-lenses/data/rotation-matrix/latest.json` (which triggers `vertex-research-lenses-push.path` to push to QuantVPS) and has `TimeoutStartSec=5400` (up to 75 min IBKR budget + 15 min Yahoo when cache is cold).
  3. `Acceptance Check` #5 does not explicitly verify that `~/.local/share/vertex-research-lenses/app/packages/shared/src/indicators/index.ts` is present after running `vertex-research-lenses-fetch` or check that `vertex-deep-value.service` still starts cleanly with the updated fetch script.
  4. `Acceptance Check` #3 omits recording `Agent review: <40-character head SHA>` in the PR body required by `scripts/ci/merge-conditions.ts` before marking the PR ready. (Verified: none of the touched paths match `OWNER_DECISION_PATH_PREFIXES` or `OWNER_DECISION_WORD`, so no `Owner decision:` line is required.)
- **Rationale & Recommendation:** Add the exact `install -D -m 0755` command to `Fix` #4, note the `latest.json` write / QuantVPS push trigger and runtime expectation in `Risks and Rollback`, verify both exported trees on `dev-rig` in `Acceptance Check` #5, and add `Agent review: <40-char head SHA>` to `Acceptance Check` #3.

### [M6] Alternative architecture: duplicate `week52-screen.ts` or bundle collectors with `bun build` - Severity: Major (Contested)

- **Classification:** `CONTEST`
- **Reviewer Lens:** `egm-zoom-out` (contested by `egm-design`)
- **Affected Scope:** `plan.md:17-27` (`Cause`, `Fix`)
- **Discrepancy Description:** Exporting `packages/shared/src/indicators` widens the runner's `git archive` extract beyond `scripts/research-lenses/`, which could alternatively be avoided by duplicating `week52-screen.ts` inside `scripts/research-lenses/` (like `history-bars.ts`) or bundling collectors with `bun build`.
- **Rationale & Recommendation:** Contested and rejected. Commit `e070dc6da` intentionally shared `packages/shared/src/indicators/week52-screen.ts` to eliminate duplicate screen logic (`AGENTS.md` prohibits duplicating code). Unlike server modules that depend on workspace packages and Zod, `packages/shared/src/indicators/` has zero external dependencies (`trend.ts` and `week52-screen.ts` have no imports at all). Adding `bun build` to `ExecStartPre` introduces unnecessary build machinery (`AGENTS.md` forbids speculative infrastructure). Keeping the two-path `git archive` with the CI transitive-import + Bun-load regression test is the smallest complete fix.

### [M7] Do not make `ExecStartPre` non-fatal or edit `.service` unit files for comment-only updates - Severity: Major (Declined)

- **Classification:** `DECLINE`
- **Reviewer Lens:** `egm-codebase-details` (declined on `egm-implementation-readiness` / `egm-design` grounds)
- **Affected Scope:** `infra/quant-vps/research-lenses/vertex-rotation-matrix.service:1-2, 11`, `infra/quant-vps/research-lenses/vertex-deep-value.service:1-2, 12`
- **Discrepancy Description:** Two advisory changes were considered and declined: (1) prefixing `ExecStartPre=-` so a failed `cat-file -e` falls back to running the stale `$APP` directory, and (2) editing header comments in `vertex-rotation-matrix.service` and `vertex-deep-value.service` that mention `exports scripts/research-lenses`.
- **Rationale & Recommendation:** Declined. Making `ExecStartPre` non-fatal hides broken branch/fetch states behind silent stale runs instead of surfacing unit failure. Editing `.service` files for comment-only tweaks expands the host deployment footprint (requiring copying unit files into `~/.config/systemd/user/` and running `systemctl --user daemon-reload`) with no runtime benefit.

### [N1] Clarify runtime modules vs test files in `packages/shared/src/indicators/` and bump `docs/vertex-rebuild/research-lenses.md` date - Severity: Nit

- **Classification:** `PROPOSE FIX`
- **Reviewer Lens:** `egm-codebase-details`, `egm-comprehension`
- **Affected Scope:** `plan.md:19, 21, 32` (`Cause`, `Fix` #3)
- **Discrepancy Description:** `plan.md:21` states "`packages/shared/src/indicators/` contains pure TypeScript modules (`index.ts`, `trend.ts`, `week52-screen.ts`) with no external or cross-package imports", omitting that the directory also holds `trend.test.ts` and `week52-screen.test.ts` (which import `vitest` and are archived with the directory, though unused at runtime). Also, `plan.md:19` simplifies the archive pipeline (`git archive ... | tar -x -C "$APP.new"` then swap).
- **Rationale & Recommendation:** Reword `plan.md:21` to "contains pure TypeScript runtime modules (`index.ts`, `trend.ts`, `week52-screen.ts`, plus co-located `*.test.ts` files unused at runtime)" so implementers do not statically scan `*.test.ts` files in the archive. Note bumping `Updated:` in `docs/vertex-rebuild/research-lenses.md:3` when editing that doc.

### [N2] Public-repo sanitization and markdownlint verification note - Severity: Nit

- **Classification:** `PROPOSE FIX`
- **Reviewer Lens:** `egm-style`, `egm-codebase-details`
- **Affected Scope:** `plan.md:1-50`, `before-after.svg`
- **Discrepancy Description:** Verified clean against `scripts/ci/public-names.ts` rules (no `*.ts.net` tailnet labels, no Discord server IDs, no `/home/<user>` absolute paths; `dev-rig` matches existing public repo convention in `infra/quant-vps/research-lenses/README.md:14` and `docs/vertex-rebuild/research-lenses.md:38`) and `markdownlint-cli2` passes on `plan.md` with 0 issues. `before-after.svg:65` references `Bun v1.4.2`, which matches `package.json` `engines.bun` today.
- **Rationale & Recommendation:** Keep all follow-up edits to `plan.md`, docs, and review artifacts free of real tailnet names, Discord links, and absolute `/home/<user>` paths, and confirm `bun run verify:prepush` (which runs `docs:check` and markdown/Biome checks) stays green.

### [N3] One-page bug-fix template vs full feature specification sections - Severity: Nit (Contested)

- **Classification:** `CONTEST`
- **Reviewer Lens:** `egm-structural`
- **Affected Scope:** `plan.md:1-50` (document structure)
- **Discrepancy Description:** `plan.md` omits `Goals / Non-Goals` and `Alternatives Considered` headings from the full design-doc template.
- **Rationale & Recommendation:** Contested. `plan.md` is explicitly a one-page bug-fix plan (`Requirement class: Implementation fix`), matching repository precedent (`Cause`, `Fix`, `Risks and Rollback`, `Acceptance Check`). Expanding it into a full feature specification adds boilerplate without adding clarity.

## Open Tensions & Disagreements

### Extending `git archive` into `packages/shared/src/` vs preserving single-directory isolation (`plan.md:17-27`)

- **`egm-design` verdict & rationale (verbatim):** `> PROPOSE FIX (keep two-path git archive): Exporting packages/shared/src/indicators alongside scripts/research-lenses reuses the pure leaf kernel from e070dc6da without code duplication or build tooling, and the new transitive-import plus Bun-load test enforces the exact boundary in CI.`
- **`egm-zoom-out` verdict & rationale (verbatim):** `> CAUTION (boundary expansion risk): Crossing from scripts/research-lenses into packages/shared/src breaks the original single-folder archive rule documented in lens-io.ts:2-4 and history-bars.ts:4; without strict enforcement that every transitive non-relative import stays node:* only, future edits to packages/shared/src/indicators/ could silently pull workspace dependencies into the runner.`

### Updating systemd `.service` file comments (`infra/quant-vps/research-lenses/vertex-{rotation-matrix,deep-value}.service:1-2`)

- **`egm-codebase-details` verdict & rationale (verbatim):** `> Flagged as minor doc drift: vertex-rotation-matrix.service:1-2 and vertex-deep-value.service:1-2 state that each run "exports scripts/research-lenses", which omits packages/shared/src/indicators after this fix.`
- **`egm-implementation-readiness` verdict & rationale (verbatim):** `> DECLINE editing .service files: Touching unit files solely for comments creates unnecessary diff against ~/.config/systemd/user/ on dev-rig and would require reinstalling unit files and running systemctl --user daemon-reload for zero behavioral change. Keep host deployment scoped to ~/.local/bin/vertex-research-lenses-fetch.`
