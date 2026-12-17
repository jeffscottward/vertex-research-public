# Plan: Export Shared Indicators in `vertex-research-lenses-fetch`

![Before vs after: vertex-research-lenses-fetch exports shared indicators](./before-after.png)

- **Card:** `unit-vertex-rotation-matrix-fix`
- **Requirement class:** Implementation fix (restores intended behavior of `vertex-rotation-matrix.service` without adding a new interface, module, or data format)
- **Host scope:** `dev-rig` user systemd runner (`~/.local/bin/vertex-research-lenses-fetch`, `vertex-rotation-matrix.service`, and `vertex-deep-value.service`)
- **Files touched:**
  - `infra/quant-vps/research-lenses/vertex-research-lenses-fetch`
  - `infra/quant-vps/research-lenses/research-lenses-rig.test.ts`
  - `infra/quant-vps/research-lenses/README.md`
  - `docs/vertex-rebuild/research-lenses.md`
  - `scripts/research-lenses/lens-io.ts` (header comment sync)
  - `docs/vertex-rebuild/designs/vertex-rotation-matrix-fetch-indicators/plan.md` (+ `before-after.svg`, `before-after.png`, `goldfish_review_report.md`)

## Cause

Commit `e070dc6da` added `screen52WeekProximity` to `scripts/research-lenses/rotation-matrix.ts`, importing `../../packages/shared/src/indicators/index.ts` to avoid duplicating the 52-week screen kernel.

`infra/quant-vps/research-lenses/vertex-research-lenses-fetch` runs as mandatory `ExecStartPre=` for both `vertex-rotation-matrix.service` and `vertex-deep-value.service`. It runs `git archive "origin/$BRANCH" scripts/research-lenses` into `~/.local/share/vertex-research-lenses/app`, so `packages/shared/src/indicators/` is missing from the isolated runner directory. Bun exits with code 1 (`Cannot find module '../../packages/shared/src/indicators/index.ts'`).

The runtime modules in `packages/shared/src/indicators/` (`index.ts`, `trend.ts`, `week52-screen.ts`) have no external or cross-package imports (co-located `*.test.ts` files are not imported by collectors).

## Fix

1. Update `infra/quant-vps/research-lenses/vertex-research-lenses-fetch`:
   - Update header comment to name both exported directories (`scripts/research-lenses` and `packages/shared/src/indicators`).
   - Check that `origin/$BRANCH:packages/shared/src/indicators/index.ts` exists with `git cat-file -e` alongside `scripts/research-lenses/collect-rotation-matrix.ts` before replacing `$APP`.
   - Pass `--` before the archive pathspecs: `git -C "$REPO" archive "origin/$BRANCH" -- scripts/research-lenses packages/shared/src/indicators | tar -x -C "$APP.new"`.
2. Update `infra/quant-vps/research-lenses/research-lenses-rig.test.ts`:
   - Verify `vertex-research-lenses-fetch` exports both `scripts/research-lenses/collect-rotation-matrix.ts` and `packages/shared/src/indicators/index.ts` while excluding unrelated paths (`apps`, `stale.ts`).
   - Verify the fetch script fails and keeps the previous runner directory when either `scripts/research-lenses/collect-rotation-matrix.ts` or `packages/shared/src/indicators/index.ts` is missing, asserting `stderr` names the missing path.
   - Add a regression test that parses the pathspecs after `git -C "$REPO" archive "origin/$BRANCH" --` in `vertex-research-lenses-fetch`, traverses from the collector entrypoints (`collect-rotation-matrix.ts`, `collect-deep-value.ts`) only (skipping co-located `*.test.ts`), parses both `import ... from` and `export ... from` specifiers, enforces `node:*`-only non-relative imports and confirms every relative target falls within the archived pathspecs, copies those working-tree directories into `mkdtempSync`, and loads both collectors with `bun --no-env-file -e 'await import(process.argv[1])'` using `pathToFileURL(file).href` so `import.meta.main` stays `false`.
3. Sync documentation and header comments:
   - Update `infra/quant-vps/research-lenses/README.md` (export table row).
   - Update `docs/vertex-rebuild/research-lenses.md` (`Updated:` date, table row, and data-path step 1).
   - Update `scripts/research-lenses/lens-io.ts` header comment (`git archive` scope note).
4. After PR merge, install the merged script on `dev-rig` with `install -D -m 0755 infra/quant-vps/research-lenses/vertex-research-lenses-fetch ~/.local/bin/vertex-research-lenses-fetch`, run `~/.local/bin/vertex-research-lenses-fetch`, verify both `scripts/research-lenses/` and `packages/shared/src/indicators/` exist in `~/.local/share/vertex-research-lenses/app/`, and verify `vertex-rotation-matrix.service` runs cleanly.

## Risks and Rollback

- **Risk:** Future edits to `scripts/research-lenses/` or `packages/shared/src/indicators/` could introduce another import outside the exported paths.
  - **Mitigation:** The new transitive import and Bun runtime load test in `research-lenses-rig.test.ts` fails CI before merge if any collector import leaves the archived pathspecs.
- **Risk:** `LENSES_BRANCH` pointing to an older branch without `packages/shared/src/indicators/index.ts` will fail `cat-file -e`. Because `ExecStartPre=` is mandatory, systemd aborts both `vertex-rotation-matrix.service` and `vertex-deep-value.service`.
  - **Mitigation:** `cat-file -e` runs before `rm -rf "$APP"`, so the previous working runner directory stays intact on disk while surfacing the branch mismatch loudly.
- **Risk:** Starting `vertex-rotation-matrix.service` live triggers read-only Nasdaq/Yahoo/IBKR history fetches, writes `latest.json`, and fires `vertex-research-lenses-push.path` to push the refreshed JSON to QuantVPS; a cold-cache run can take up to 75–90 minutes. No orders, trading arming, or secrets are touched.
- **Rollback:** Reverting this PR alone restores the `e070dc6da` `Cannot find module` error. To roll back cleanly, either (a) revert both this PR and the `rotation-matrix.ts` indicator import, (b) set `LENSES_BRANCH` in `~/.config/vertex/research-lenses.env` to a commit before `e070dc6da` and reinstall the prior fetch script, or (c) disable `vertex-rotation-matrix.timer` while QuantVPS keeps serving the last valid `rotation-matrix.json`.

## Acceptance Check

1. `pnpm exec vitest run infra/quant-vps/research-lenses/research-lenses-rig.test.ts` passes, including both missing-path guards and the real working-tree transitive import + Bun runtime load check.
2. `bun run verify:prepush` passes cleanly on the worktree branch.
3. Fresh-context review at the PR head completes with no open findings, PR body includes `Agent review: <40-char head SHA>`, and hosted PR checks (`ci-gate`) pass.
4. PR merges to `vertex/rebuild-darkfactory-20260921` via `scripts/merge-pr`.
5. On `dev-rig`, installed `~/.local/bin/vertex-research-lenses-fetch` exports both `scripts/research-lenses/` and `packages/shared/src/indicators/` cleanly, and `vertex-rotation-matrix.service` runs without module errors and exits 0.
