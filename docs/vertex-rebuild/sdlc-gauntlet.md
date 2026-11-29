# Role-based SDLC and pre-merge gauntlet

![Before and after of this card: markdown lint 12.2 s to 9.6 s, native TypeScript 7 already in use, coverage ratchet list 280 to 223 files](./sdlc-gauntlet-before-after.svg)

![Role-based SDLC and pre-merge gauntlet: roles hand artifacts from plan to merge; four gates stand before every merge; owner decisions stay outside the agent flow](./sdlc-gauntlet-workflow.svg)

> **Date:** 2026-11-29 · **Card:** `vertex-gauntlet-tsgo-coverage-sdlc` (Gauntlet 6/6) · **Measured at:** `vertex/rebuild-darkfactory-20260921` `f038af50`
> **Scope:** how a change moves from request to merge in this repository, the toolchain benchmark behind the current tools, and the coverage ratchet. This page describes the rules that [AGENTS.md](../../AGENTS.md) sets; where the two differ, AGENTS.md wins.

## Roles

Each role is an Agent Skill in [`.agents/skills/`](../../.agents/skills/) (linked from [AGENTS.md](../../AGENTS.md#agent-roles)). One agent can hold several roles in one job, but each role's exit artifact must exist before the next role starts.

| Role | Starts from | Hands on | Exit check |
| --- | --- | --- | --- |
| [pm](../../.agents/skills/pm/SKILL.md) | Request or card | Plan: goal, bricks touched, acceptance test | Acceptance check written before any change |
| [architect](../../.agents/skills/architect/SKILL.md) | Plan | oRPC contract, Zod schema, port, migration or ADR | Contract and its failing test exist |
| [backend](../../.agents/skills/backend/SKILL.md) | Contract | Services, repositories, adapters | Focused Vitest run green |
| [frontend](../../.agents/skills/frontend/SKILL.md) | Contract | Pages, components, view-models | Focused Vitest run green; 375/768/1024/1440 px checked |
| [janitor](../../.agents/skills/janitor/SKILL.md) | Merged or reviewed code | Names, file names, module layout only | Tests green before and after; coverage not lower; own commit or PR |
| [qa](../../.agents/skills/qa/SKILL.md) | Code and tests | Test design, E2E and a11y, gate evidence | `bun run verify:prepush` green |
| [security](../../.agents/skills/security/SKILL.md) | Diff that touches auth, secrets, input, network | Threat review | No open finding |
| [scalability](../../.agents/skills/scalability/SKILL.md) | Diff that touches DB load, request scope, Worker limits | Load review | No open finding |
| [release](../../.agents/skills/release/SKILL.md) | Merged commit | Changelog, exact-SHA full CI, deploy | `head_sha` of the run equals the deploy SHA |

Security and scalability review beside qa when the diff touches their area. The [Gauntlet Council audit](./gauntlet-council-audit.md#4-role-based-sdlc-agent-roles-catalog--gap-analysis) lists the gaps of each skill and six proposed new roles; those are separate work and not part of this page.

## Pre-merge gauntlet

All four gates run on the exact head commit of the pull request. A gate that is skipped, pending or cancelled is not a pass.

| # | Gate | What runs | What it proves | Where it is defined |
| --- | --- | --- | --- | --- |
| 1 | Pre-push | `bun run verify:prepush`: format, lint (Biome, markdownlint, knip), auth schema, OpenAPI, typecheck, docs, gateway, unit, contract and operations tests | The commit builds, types and passes the fast tests on the author's machine | `package.json`, Husky `pre-push` |
| 2 | Hosted CI | `ci.yml`: Changes (lane plan and public-name scan), core lane with the Python and Rust service tests, 14 to 16 coverage shards and their merge (thresholds, then `coverage:baseline-guard`), integration, browser when selected, Merge conditions, then `ci-gate` | The same checks on a clean GitHub-hosted runner, plus 100% coverage of every file not in the ratchet list and the per-file minimums of the listed ones | [ARCHITECTURE.md](../../ARCHITECTURE.md#ci-lanes), [docs/testing.md](../testing.md) |
| 3 | Fresh-context review | A reviewer that did not write the change reads the full diff at the head SHA. The PR body carries `Agent review: <head SHA>`, and `Owner decision: <link>` when an owner-decision path changes | Findings are fixed or answered; owner-decision items have the owner's decision | [AGENTS.md](../../AGENTS.md#code-review-practice), `scripts/ci/merge-conditions.ts` |
| 4 | Merge | `scripts/merge-pr <pr> --card <card> --head <reviewed SHA>` | The base branch was claimed, the required checks passed on the head, and the merge tree equals the PR head tree | [AGENTS.md](../../AGENTS.md#lifecycle-gates) |

Rules that hold at every gate:

- Never weaken a gate to go green: no lower thresholds, no skipped tests, no `--no-verify`, no new coverage exclusion ([AGENTS.md](../../AGENTS.md#golden-rules) rule 9).
- At most three review rounds; after two, review only the new diff, but the exact-head review before merge always covers the whole diff.
- A change to an order, execution, arming, risk, auth, CI or deploy path needs the full review at the head, and the owner decides the items of the owner-decision list. An agent review never authorizes them.
- Release is a separate step: dispatch full CI on the deploy SHA with `browser_tests: on`, check `head_sha`, then deploy ([docs/deploy.md](../deploy.md#release-checklist)).

## Toolchain benchmark

Question of the card: is a native (Go or Rust) TypeScript toolchain faster here, and can it replace what runs today? Measured on a Boat sandbox (8 vCPU, 15 GB, Node 24.22.1, Bun 1.4.2 as pinned in `.bun-version`) at `f038af50`, each tool against the same tree.

### Typecheck

The repository already runs TypeScript 7.0.2, the Go port of the compiler that was previewed as `tsgo`. The `tsc` binary in `node_modules/.bin` is the native compiler.

| Compiler | 26 projects, one after another | Errors |
| --- | ---: | ---: |
| TypeScript 6.0.3 (JavaScript compiler, for comparison) | 272.0 s | 0 |
| TypeScript 7.0.2 (Go, current) | 62.8 s | 0 |
| `@typescript/native-preview` 7.0.0-dev.20260707.2 (`tsgo`) | 61.4 s | 0 |

- The 26 projects are the 22 packages with a `typecheck` script and the four root projects (`tsconfig.json`, `scripts/`, `tests/`, `infra/`) that `bun run typecheck` checks.
- The native compiler is 4.3 times faster than the JavaScript compiler on this repository. It is in use; nothing to adopt.
- The nightly `tsgo` preview is within 2.5% of the release (one run each) and adds a second compiler version. Not adopted.
- `bun run typecheck` runs `turbo run typecheck` (22 packages, 39.0 s and 40.6 s) and then the four root projects one after another (about 20 s). Without the `^typecheck` ordering (`turbo --only`) the packages took 39.0 s and 38.8 s: the step is CPU-bound, not ordering-bound. Not changed.
- Running the three largest root projects (`tsconfig.json`, `scripts/`, `tests/`) at the same time took 12.9 s to 13.3 s instead of 19.3 s to 19.7 s. Not adopted: their error output would interleave, and on the 2- to 4-vCPU CI runners the gain is smaller.

### Lint and format

| Step | Tool | Mean of 3 runs | Result |
| --- | --- | ---: | --- |
| Lint | Biome 2.5.15 (Rust, current) | 6.55 s | Kept |
| Lint | oxlint 1.95.0 (Rust), default rules | 0.22 s | Not adopted |
| Format check | Biome 2.5.15 (current) | 2.23 s | Kept |
| Unused code | knip 6.44.0 (current) | 7.37 s | Kept |
| Markdown, whole tree | markdownlint-cli2 0.24.0 under Bun (before) | 12.18 s | Replaced |
| Markdown, whole tree | markdownlint-cli2 0.24.0 under Node (after) | 9.64 s | **Adopted** |
| Markdown, one file (staged) | markdownlint-cli2 0.24.0 under Bun / Node, mean of 10 | 0.32 s / 0.44 s | Bun kept |

- **Adopted:** `lint:markdown` runs markdownlint-cli2 under Node (`bunx --no-install`, no `--bun`). The 495 files lint in 21% less time with the same output: 0 issues on the tree, and the same four findings on a test file with known errors. `lint:markdown:staged` (the pre-commit hook, a few files) keeps `--bun`, because Bun starts faster.
- A sandbox with Bun 1.3.14 instead of the pinned 1.4.2 took 26.47 s for the same markdown run; use the pinned Bun for every timing.
- oxlint with its default rules is fast because it runs only its default rule set. The Biome configuration enables other rules, including `noImportCycles` (a lint error by repository rule). Replacing Biome would drop rules, and running both adds a second linter. Not adopted.

### Tests

Vitest 5.0.5 runs on Vite 8.3.5, which transforms with Rolldown and Oxc (Rust). No native test runner runs the Vitest projects, fixtures and coverage of this repository, so there is nothing to swap. In CI run `46288789887` (`f038af50`) the longest steps were the core lane's Python service tests (585 s of the 803 s job) and the slowest coverage shard (317 s); `verify:core` took 135 s.

## Coverage ratchet

The ratchet is the one from [AGENTS.md](../../AGENTS.md#golden-rules) rule 4 and ADR-016: files in `scripts/ci/coverage-baseline.json` keep per-file minimums that only rise; every other file stays at 100%. This card tightened it and added a command that does the tightening.

| | Before (`f038af50`) | After |
| --- | ---: | ---: |
| Files in the ratchet list | 280 | 223 |
| Entries removed (file at 100%) | | 57 (40 already at 100%, 17 by new tests) |
| Entries with raised minimums | | 153 |
| `COVERAGE_RATCHET_LIMIT` | 305 | 223 |
| Repository coverage (lines, branches, functions, statements) | 95.92%, 92.38%, 97.54%, 95.45% | |

- **New command:** `bun run coverage:ratchet --summary <coverage-summary.json> [--write]` ([docs/testing.md](../testing.md#tighten-the-ratchet)). It raises minimums to measured values and removes entries at 100%; it never adds an entry or lowers a minimum.
- **Gap tests:** `apps/web/src/app/(portal)/route-wrappers.test.tsx` covers the 17 portal route files that had 0%: ten `page.tsx` wrappers and seven `loading.tsx` states.
- **Limit:** `COVERAGE_RATCHET_LIMIT` in `scripts/ci/test-invariants.test.ts` now equals the list length, and the test requires the two to be equal: a new entry fails, and a removed entry needs the limit lowered in the same change. The audit's 25-entry headroom is gone. A proved pure-move split (ADR-017) sets it to the number of entries after the split; `coverage:split-proof` now accepts that one line of the test file and checks the value.
- **Evidence:** the numbers come from the merged CI shard reports of run `46288789887` at `f038af50`. The merge of run `46284790318` (`546cd9a4`) gave the same counts for every file that did not change between the two commits, so the measurement is stable.

Steps to tighten from CI, with the checkout at the run's head commit:

```bash
gh run download <run id> --repo <owner>/vertex-research-public --pattern 'coverage-blob-*' --dir /tmp/coverage-blobs
mkdir -p .vitest-reports && find /tmp/coverage-blobs -type f -exec cp {} .vitest-reports/ \;
COVERAGE_MERGE_DIR=.vitest-reports bun scripts/coverage-lane.ts pnpm exec vitest run --config vitest.config.ts \
  --project unit --project contract --project operations --project e2e-helpers --project acceptance \
  --project native-evidence-1 --project native-evidence-2 --project debate-five-turn --coverage
bun run coverage:ratchet --summary coverage/coverage-summary.json --write
```

Then set `COVERAGE_RATCHET_LIMIT` to the new list length.

## Related and not done here

- **Base-diff guard:** card `vertex-coverage-baseline-base-diff-guard` (PR #529) added `bun run coverage:baseline-guard` to the merged coverage lane: a baseline that loosens against the base fails unless it is a proved split (audit finding Q1, [docs/testing.md](../testing.md#ci-check-the-baseline-never-loosens)). The guard leaves the `COVERAGE_RATCHET_LIMIT` line to the split proof.
- **Python and Rust coverage ratchets** (audit item P1-8) and the **six proposed roles** (audit item P3-1) are not part of this card.
