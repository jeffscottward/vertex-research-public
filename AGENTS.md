# AGENTS.md

The index for every agent and contributor. `CLAUDE.md` is a symlink to this file. It takes precedence over every other Markdown file; [ARCHITECTURE.md](ARCHITECTURE.md) (boundaries) and [CONVENTIONS.md](CONVENTIONS.md) (code rules) add detail.<!-- init:start --> `docs/archive/` is history, not instructions.<!-- init:end -->

## Mission

Keep DarkFactory a small, truthful, swappable product template. Build features as bricks behind contracts, prove them with tests, and leave the docs matching the code.

## Repo map

| Path | What lives there |
| --- | --- |
| `apps/web` | Product app: pages, route handlers, request scope (`src/server/request-scope.ts`) |
| `apps/operator` | Opt-in agent-SDLC app ([docs/operator.md](docs/operator.md)) |
| `apps/desktop` | Electron shell for the live site ([docs/desktop.md](docs/desktop.md)) |
| `packages/api` | oRPC contracts (`src/contracts/`), services (`src/server/`), `openapi.json` |
| `packages/db` | Drizzle schema, migrations, repositories, seeds, request database scope |
| `packages/auth` | Better Auth server and client, generated auth schema |
| `packages/config` | Zod env schema (`src/server.ts`), database profiles, `capabilities.yaml` loader |
| `packages/observability` | Event and telemetry ports, evlog and OTel adapters, redaction, `[module:op]` logger, telemetry recorder, chat tracer |
| `packages/ui`, `packages/state` | Presentational components; XState machines and Zustand stores |
| `packages/email`, `analytics`, `ai` | Capability bricks: a port, adapters, an adapter registry (`./adapters`) and `./test` fakes |
| `packages/jobs`, `packages/operator` | Agent-SDLC workflow runtime, schema and API |
| `packages/testkit` | Isolated Postgres test databases |
| `scripts/` | Bun scripts behind every root `bun run` command |
| `tests/` | Integration, generator and Playwright E2E suites |
| `.agents/skills/<role>/SKILL.md` | Role playbooks (see below); `.claude/skills` links here |
| `capabilities.yaml` | What is enabled, and which adapter provides it |
| [`docs/generated/package-graph.md`](docs/generated/package-graph.md) | Live package graph, generated from each `package.json` `brick` role |

## Golden rules

1. **Contracts first.** Change the oRPC contract or Zod schema and its failing test before the implementation.
2. **Ports and adapters.** Vendor SDKs are imported only in adapter files. Features and services depend on ports.
3. **TypeScript strict.** No `any`, no `@ts-ignore`, no non-null assertions on untrusted data. Validate input with Zod at boundaries.
4. **Tests and the 100% gate.** Every source file is measured. Cover new code with tests, not with coverage exclusions. Coverage ratchet (owner decision, 2026-10-11, reconfirmed 2026-10-16; ADR-016): files listed in `scripts/ci/coverage-baseline.json` were below 100% after the TypeScript port and keep recorded per-file minimums that may only rise; every other file must reach 100%. The list may only shrink. Never add a file to it or lower a minimum. One exception (owner decision, 2026-11-11; ADR-017): a proved pure-move split. A listed file may be split into new files when `bun run coverage:split-proof` prints `Result: PROVED`: only side-effect-free declarations moved, token for token, into new files in the same folder, every name, import and export of the original file resolves to the same declaration, the other modules load in the same order, and the covered and total lines, branches, functions and statements are the same in sum. The PR then sets the entries of the files after the split to the values the command prints: the original file's minimums may fall only to the values the command prints, new files are added only with those values, and everything else in the baseline list is unchanged (the command checks this). The PR shows the command output, and the reviewer reruns the command ([docs/testing.md](docs/testing.md#pure-move-split-of-a-listed-file)).
5. **No secrets.** Never commit, log or print secrets, `.env` values, tokens or personal data. Seeded accounts are dev-only.
6. **Drizzle only.** All Postgres access goes through `packages/db` repositories and generated migrations. When a base merge stops on `packages/db/migrations/meta/_journal.json` or `meta/NNNN_snapshot.json` (another branch took the same migration number), run `pnpm db:renumber`, check that `pnpm db:generate` reports no schema changes, then commit ([CONVENTIONS.md](CONVENTIONS.md#migration-numbers)).
7. **oRPC only.** No ad hoc REST routes, server actions or direct database calls from pages.
8. **Small, focused commits.** One change per commit, with its tests, generated artifacts and docs. Use Conventional Commits.
9. **Never weaken a gate.** Do not lower thresholds, skip tests, add `.only`, widen allowlists or disable hooks to go green.
10. **Keep docs live.** If you change a command, contract, port or boundary, update the doc that describes it in the same commit. A new package needs a `brick` role; run `bun run docs:generate`.
11. **Keep the manifest truthful.** `capabilities.yaml` lists only what is installed and wired.
12. **No speculative infrastructure.** Postgres first. Add a service, dependency or abstraction only for a current requirement.
13. **No JSON data files** (owner rule, 2026-11-07). The app never reads or stores data in JSON files, on the server or in the repo. Data lives in Postgres (rule 6) and is served through oRPC (rule 7); collectors and CLIs write through an endpoint or a repository, not into a file that the app reads. JSON is allowed only for build and tool config, test fixtures, generated artifacts and vendored code. `bun run test:json-data` (`scripts/ci/json-data.test.ts`) enforces this. Mark a false match on its line with `json-data-ignore: <why this is not data>`. The lists in `scripts/ci/json-data-allowlist.ts` only shrink: remove an entry when its data moves to Postgres, and never add one (rule 9). A new kind of tool config extends the classifier in `scripts/ci/json-data.ts`, not the lists.

## Workflow

```text
plan → contract → failing test → implement → bun run verify:prepush → PR (effective checks for the target repository and branch pass)
```

- **Plan:** state the goal, the bricks touched and the acceptance test. The `pm` and `architect` skills own this.
- **Contract:** oRPC contract, Zod schema, port interface or migration.
- **Failing test:** at the lowest level that proves the behavior (unit, contract, integration or E2E).
- **Implement:** the smallest complete vertical change. Iterate with `bun run check` and focused `pnpm exec vitest run <file>` runs.
- **Pre-push:** `bun run verify:prepush` runs automatically on `git push`. Fix the cause instead of bypassing the hook.
- **PR:** merge only when every effective required check for the target repository and branch passes. [docs/deploy.md](docs/deploy.md#branch-protection) documents Vertex's single required check (`ci-gate`, strict, verified 2026-11-21 on `vertex/rebuild-darkfactory-20260921`, with no branch rulesets) separately from the upstream DarkFactory `main` eight-check template. Inspect live rules before each merge.
- **Exact-SHA evidence** is required only for a release or deploy. Dispatch `ci.yml` on the exact commit and confirm the run's `head_sha` before deploying ([docs/deploy.md](docs/deploy.md#release-checklist)).

Graphify is optional: `bun run graph:build` builds a local graph for navigation. It is never committed or required. The wrapper always runs the Graphify pinned in `scripts/graph/requirements.lock` from a hash-locked venv in `${XDG_CACHE_HOME:-~/.cache}/darkfactory/graphify/`, never a `graphify` on `PATH`; it builds the venv with `uv` on first use, which needs network access for Python 3.12 and the locked wheels (one venv per lock, shared by all worktrees; delete it to force a rebuild). A relative `XDG_CACHE_HOME` is ignored.

## Agent roles

Each role is a harness-agnostic Agent Skill in `.agents/skills/` (Claude Code finds the same files through `.claude/skills`). Load the one that matches the task.

| Role | Use it for | Skill |
| --- | --- | --- |
| PM | Turn a request into a scoped plan with acceptance tests | [pm](.agents/skills/pm/SKILL.md) |
| Architect | Brick boundaries, contracts, ports, ADRs | [architect](.agents/skills/architect/SKILL.md) |
| Backend | Services, repositories, migrations, adapters | [backend](.agents/skills/backend/SKILL.md) |
| Frontend | Pages, components, view-models, accessibility | [frontend](.agents/skills/frontend/SKILL.md) |
| Janitor | Structure-only cleanup pass: names, file names, module layout | [janitor](.agents/skills/janitor/SKILL.md) |
| QA | Test design, E2E and a11y, flake triage, gates | [qa](.agents/skills/qa/SKILL.md) |
| Security | Threat review, secrets, auth, dependency alerts | [security](.agents/skills/security/SKILL.md) |
| Scalability | Database load, request scope, Worker limits | [scalability](.agents/skills/scalability/SKILL.md) |
| Release | Versioning, changelog, exact-SHA CI, deploy | [release](.agents/skills/release/SKILL.md) |

The hand-offs between roles are drawn in [ARCHITECTURE.md](ARCHITECTURE.md#sdlc-agent-graph).

## Vertex Research project

> 2026-10-04: migrated from Civet to strict TypeScript to match DarkFactory d449f29 at the user's request.

This repository is Vertex Research, a downstream of [DarkFactory](https://github.com/jeffscottward/darkfactory) (remote `darkfactory-upstream`). Upstream changes arrive by a real `git merge` of `darkfactory-upstream/main`; Vertex migrations `0000`-`0022` are applied locally and stay byte-identical, so upstream migrations are appended after the Vertex head. Project-only subsystems: the governed `vertex_*` schema and app migrations, Vertex oRPC contracts and services (research chat, agent operations, backtests, strategies, optimizations, deployment requests, assistant, MCP), the portal pages, `packages/shared`, `packages/storage`, `packages/notifications`, `scripts/vertex-*`, `infra/quant-vps` and the native Python/Rust services under `services/` (exempt from the TypeScript rule). The sections below are the Vertex constitution; they add to the template rules above. Where they name Civet-era mechanisms that upstream has since replaced (five CI lanes including graph, the security preflight, `.env.schema`), the upstream sections above describe the current mechanism and the policy intent still applies.

Development repository (owner 2026-11-04): open PRs on the public repository `vertex-research-public` and read CI there; every job runs on GitHub-hosted runners, never on self-hosted or rig runners. The private `vertex-research` is a read-only backup with unrelated history. Sanitize and scan every change before it reaches the public repository ([ci-cutover.md](docs/vertex-rebuild/ci-cutover.md)).

No links to the owner's Discord server in tracked files (owner decision 2026-11-16, card vertex-public-scan-hits-1109): cite an owner decision by date and the words "owner Discord message (private)". `scripts/ci/public-names.ts` fails CI on a `discord.com/channels/<server id>` link with a real 17-20 digit server ID.

### Vertex Research specialization — 2026-09-21

This isolated project specializes the inherited DarkFactory foundation for Vertex Research. The current authority is the implementation plan and traceability ledger under `docs/vertex-rebuild/`; the original consolidation report remains evidence, not permission to reinstate its superseded Next.js stack or copy another application shell. Keep this file and `CLAUDE.md` byte-identical.

- Preserve the inherited contract-first, test-first, modularity, security, exact coverage, CI, review, generated-artifact and deployment rules below. Domain-neutral restrictions apply to reusable foundation packages; Vertex feature verticals may implement the explicitly requested trading domain and five decision-oriented destinations. Branding is the existing gray/gold/white Vertex identity; preserve accessibility and light/dark/system support.
- First-party web and control-plane source is strict TypeScript (see "TypeScript strict" above): Vite/Vinext, persistent Node HTTP runtime (`vinext/server/prod-server`, `infra/quant-vps/web/run-server.mjs`), oRPC, Better Auth, Drizzle and PostgreSQL (`pg.Pool`). Do not reuse Gamma's frontend or the legacy BFF.
- The sole native-language exception is separately deployable Python domain/research/data and engine-adapter services, including the Agno model bridge, plus a Rust latency-sensitive kernel on the Quant VPS. These are product services, not the local DarkFactory operator. Native service-local tests and necessary packaging are included in the exception. This does not authorize Python/Rust web routes, a second control API, or arbitrary TypeScript/Go rewrites. Use versioned public contracts, generated interoperability artifacts and compatibility fixtures; never import package internals across the boundary.
- QuantVPS owns both the production web/control plane (`vertex-web.service` running a persistent Node.js HTTP server behind Tailnet Caddy `:3451`, backed by local `vertex-postgres` via `pg.Pool` and atomic `/opt/vertex-web/current` symlink releases) and the isolated execution authority (`ibkr-nautilus-exec-node` for execution, risk, local durable submission/reservation state and reconciliation). No synchronous web, model, or control-plane PostgreSQL operation belongs in the tick/callback loop. Local `vertex-postgres` (`vertex_research_development`) stores control/research records and explicit asynchronous execution projections; it must not become a second order writer or independently spend the same collateral. Native persistence ownership and the scoped latency exception are defined in `ARCHITECTURE.md`.
- Default to research/read-only. A model, document, confidence score or completed backtest cannot authorize a trade. Paper and live identities remain isolated. Unknown broker acceptance blocks retry until reconciliation; an unready position feed is unknown, not zero. Pause-new-risk, cancel and liquidation are distinct permissions.
- No shares ever (owner decision 2026-12-10, owner Discord message (private)): Vertex never opens or adds to a share position, long or short, on any engine, draft, order screen, strategy, allocation, autopilot candidate, or copier path. Only an explicit owner exception for a named case allows shares; an agent, model, knowledge base, or research result never grants one. Express a stock view with a defined-risk option structure or skip it. Closing or reducing existing shares stays allowed.
- Preserve the explicit human IBKR recovery trigger. Never auto-login, clear a challenge, unlock a vault, approve a provider safety check, or restart trading because a watcher reports a problem. JEV must never observe financial-services pages, account data or secrets. The identity of the existing JEV watcher remains unverified.
- Restart the QuantVPS web app (`vertex-web.service`) only through `infra/quant-vps/web/restart-when-idle.sh` ([infra/quant-vps/web/README.md](infra/quant-vps/web/README.md)). It waits until the app is idle, restarts only `vertex-web`, checks health and rolls back a failed build. No QuantVPS install, upgrade, deploy or web restart from Monday to Friday 07:00 to 10:00 or 16:00 to 19:00 New York time, nor from 13:00 to 16:00 on Fed decision days ([deploy blackout](infra/quant-vps/web/README.md#deploy-blackout)). Never restart Nautilus, the IB gateway, the exec node, the recovery bridge or a trading container as part of a web deploy.
- Restart a Vertex exec engine (the Nautilus node `nautilus-trader`, the order bridge `vertex-order-bridge.service`) only through `bun run vertex:exec:safe-restart -- --engine <nautilus|order-bridge>` (`scripts/vertex-exec-restart.ts`, [docs/exec-safe-restart.md](docs/exec-safe-restart.md)). It restarts only outside 07:00-19:00 New York time on NYSE trading days and only when the engine ledger, the order journal and the broker open orders (GTC and outside regular hours included) show no order in flight; otherwise it waits, then exits non-zero with the reasons. Its checks only read orders. Never restart the IB gateway with it.
- Retain originals, worktrees, private journals and corpus provenance. Fincept source is no-copy pending exact-revision license clearance. A software project or brand is not legal fund establishment, regulated status, or a returns claim.
- During the parallel rebuild foundation phase, only the integration owner runs builds, tests, formatters, dependency installation, Graphify and repository gates after siblings settle. This scoped scheduling restriction does not waive any gate; results remain pending, and inherited checkpoints/graphs do not verify this branch.

### Adapter precedence

Tool adapters such as `Makefile` and the devcontainer are entry points, not competing policy. When repository guidance differs, follow `AGENTS.md` for executable policy, then `ARCHITECTURE.md` for boundaries and decisions, then `CONVENTIONS.md` for implementation rules. An adapter may add only tool-specific bootstrap or evidence mechanics and must not weaken the canonical documents or higher-priority task instructions.

### Requirement language

Classify every requirement before implementing it:

- **Core** — present in every DarkFactory project.
- **Capability** — optional, explicitly enabled, and removable through its manifest and adapter boundary.
- **Convention** — a rule contributors and agents must follow.
- **Implementation** — the current replaceable mechanism; never mistake it for an architectural invariant.

Do not promote an Implementation to Core or add a Capability implicitly.

### Work sequence

1. Read the relevant contracts, feature boundary, tests, and architecture docs.
2. Before broad exploration, use the repository Graphify wrapper: `bun run graph:check`, then `bun run graph:verify` when `graphify-out/graph.json` exists. Do not invoke Graphify directly; the wrapper enforces the repository's workspace-alias, environment-isolation, metadata, and verification policy.
3. If the graph is missing, run `bun run graph:build`; do not reconstruct the repository from repeated broad searches.
4. Define or update the observable contract and its failing test before implementation. Documentation-only and non-behavioral changes do not need artificial tests.
5. Implement the smallest complete vertical change. Reuse existing code; never create a second convention beside an existing one.
6. Run the narrowest relevant check while iterating, then the repository lifecycle gates required for the change.
7. Run `bun run graph:update`, `bun run graph:check`, and `bun run graph:verify` after adding a feature, moving public symbols, changing contracts or database relationships, or materially changing architecture. When an explicitly scoped documentation task defers Graphify, record the deferral and make no freshness or query claim.
8. Update architecture, capability truth, generated OpenAPI, enabled internal documentation, and operator guides when their source contracts change. Keep evidence records pending until the referenced command, browser flow, graph query, CI run, or deployment is actually observed at the exact revision.
9. Commit only the focused change. Follow every eligible PR and separately triggered security workflow to a terminal state; investigate and fix repository-owned failures before asking the user. Every eligible PR revision must pass the required PR checks on its reviewed head. CI defines four verification checks: core, coverage, integration, and browser. The change planner always runs core, selects core-only for docs-only changes and pull requests GitHub confirms are still drafts when lanes are planned, and selects full verification for code changes on pushes or non-draft pull requests. Failed, unknown, or empty changed-file discovery defaults to code/full unless GitHub confirms the pull request remains a draft; if GitHub cannot confirm draft status, the planner treats it as non-draft. Nightly and manual runs always select the full lane. When the planner selects the full lane, every selected verification job and coverage shard, including the coverage merge, must pass. A skipped job is not evidence that a full-lane run passed. Ordinary pushes to the live branch trigger CI, but they are batched and do not replace exact-head PR or deployment evidence. Do not manufacture a second run merely for merge closeout or call an intentional skip a green, missing, or failed check. Required checks must succeed, or an exact external blocker must name its owner, evidence, rerun trigger, and stop condition.

For long-running work, create or update the root `.omp-status.md` after meaningful edits or verification and before handoff, pause, or context reset. Keep it concise: timestamp, thread, goal, branch, changed files, completed work, last verification, next action, and stop condition.

### Source and module rules

- Author application, feature, UI, service, schema, adapter, script, and test source in **strict TypeScript** (`.ts`, and `.tsx` only for real JSX), following the upstream "TypeScript strict" golden rule: no `any`, no `@ts-ignore`/`@ts-expect-error`, no non-null assertions on untrusted data, Zod at boundaries, Biome clean.
- Never manually edit generated TypeScript.
- Build tiny, independently composable functions and components. Group very small related units in a local `index.ts`; split files only when reuse, independent testing, a meaningful boundary, or growth makes the split clearer.
- Keep business behavior out of route handlers, CLI handlers, framework entrypoints, and adapters.
- Organize application work as feature-vertical slices. A feature owns its UI, state, contract use, orchestration, feature-local server code, and tests. Move code to a shared package only after it is genuinely cross-feature.
- Use named exports and explicit local public surfaces. Do not deep-import another feature's internals or create broad barrels that conceal dependencies.
- Use an existing feature generator when present. A generated feature must update names, contracts, route registration, database objects, tests, and Graphify without leaving the generic stub's identity behind.

### Contracts, data, and providers

- Define the oRPC contract, input/output schemas, authorization expectations, and typed errors before implementing a handler.
- All application API access crosses oRPC. Do not create a parallel ad hoc REST, server-action, or direct database path. OpenAPI is generated from the same contracts when enabled.
- Access PostgreSQL through Drizzle stores/repositories and migrations. Do not bypass Drizzle with feature-local SQL unless a measured need is documented and the database package owns the exception.
- Use this decision order for data-related needs: PostgreSQL core feature → proven PostgreSQL extension/pattern → external infrastructure only with a compelling measured reason.
- Do not add Redis, RabbitMQ, or another data system as a default or speculative fallback. New infrastructure must justify another source of truth, failure mode, credential, deployment, monitoring surface, and agent context.
- Define small ports at external boundaries; keep provider names in adapters. Domain and application code must not import Cloudflare, PlanetScale, PostHog, Groq, Resend, R2/S3, Celery, or another vendor SDK.
- Keep framework dependencies pointing inward: framework → application → domain; adapters implement application ports.
- Use Effect only for infrastructure/service boundaries with meaningful resource, concurrency, retry, timeout, cancellation, configuration, or typed-failure complexity. Use XState for explicit lifecycles and persist durable transitions in PostgreSQL. Use Zustand only for ephemeral local UI state, never server data, URL state, or durable preferences.
- Treat `.env.schema` as the public environment contract, keep real values in ignored/managed secret stores, and expose client variables only through an explicit reviewed allowlist. Production must reject development secrets, seeds, local origins, and preview-only assumptions.
- Keep `capabilities.yaml`, installed dependencies, configuration, runtime availability, and documentation truthful. Disabled, unknown, and incompatible are distinct states; none may be presented as available.
- Production `vertex-web` deploys to QuantVPS as an immutable atomic release (`/opt/vertex-web/releases/<sha>-<ts>` -> `/opt/vertex-web/current`) via `infra/quant-vps/web/stage-release.sh` and `infra/quant-vps/web/restart-when-idle.sh --deploy <sha>`. If a future Cloudflare deployment is explicitly enabled, deploy only through official `@vinext/cloudflare`; Alchemy may own only a real explicitly enabled ancillary Cloudflare resource (never add an empty `alchemy.run.ts`).

### Events, observability, and errors

- Emit stable, meaningful application events through evlog. Do not scatter provider calls or unstructured console output through features.
- Send product analytics through the analytics port and PostHog adapter. Use OpenTelemetry for traces, metrics, and technical logs. Core code imports neither provider directly.
- Preserve causal and request context, but never log secrets, credentials, session tokens, raw sensitive profile fields, or full provider payloads.
- Model expected failures as typed domain/application errors and map them once at contract boundaries. Never swallow errors or expose internal stack details to clients.

### Lifecycle gates

The canonical lifecycle is:

`develop → focused verification and artifact updates → focused commit → deterministic pre-push → four-lane PR CI as selected by the change planner → exact-head technical review and merge/tree verification → explicit exact-SHA full CI before authorized deployment`

Root `bun run` scripts and Turborepo tasks are the source of truth. `verify:core` runs format, lint, auth-schema and OpenAPI checks, typecheck, documentation checks, and gateway tests. Local pre-push runs `verify:prepush`: `verify:core` plus unit, contract, and operations tests. Full `verify` runs `verify:core`, `verify:coverage`, `verify:integration`, and `verify:browser`; there is no separate `ci` alias. The four CI verification checks use these same root scripts.

The `ci-changes.sh` planner always selects core. It selects the full lane for nightly and manual runs and for code changes on pushes or non-draft pull requests. Docs-only changes and pull requests that GitHub confirms are still drafts when lanes are planned can use core-only. Failed, unknown, or empty changed-file discovery defaults to code/full verification unless the planner confirms the pull request remains a draft. If GitHub cannot confirm draft status, the planner treats the run as non-draft.

Full coverage runs baseline shards and adds the acceptance and debate-five-turn shards only when selected by the event and changed paths. The coverage lane merges sharded reports and checks the coverage thresholds once, preserving the per-file minima in `scripts/ci/coverage-baseline.json`. The browser lane builds; it runs in a full lane when `BROWSER_TESTS` is `on` or a manual dispatch sets `browser_tests: on`.

Do not turn pre-push into a full four-lane verification run. Pre-commit stays staged and focused. Every source push must bind Git's actual destination and every non-deletion ref to clean, unchanged current HEAD, require both executing and PATH-resolved Bun to match `.bun-version`, then pass destination-scoped security preflight before core. Failures or source mutation block the push. Environment-heavy verification remains explicit in full verification and mandatory hosted CI, not a per-push hook prerequisite. Never bypass a failing gate, disable a test, or skip hooks to make a change pass. A badge, prior run, generated file, or agent self-report is not evidence for the current revision; pending, skipped, cancelled, timed-out, blocked, or unobserved work is not green.

`.github/workflows/ci.yml` runs on pull requests (`opened`, `synchronize`, `reopened`, and `ready_for_review`), pushes to `vertex/rebuild-darkfactory-20260921`, a daily schedule at 07:23 UTC, and manual dispatch.

The planner always runs core. Docs-only changes and pull requests that GitHub confirms are still drafts when lanes are planned can use core-only. Code changes on pushes or non-draft pull requests select the full lane; nightly and manual runs always select full. Failed, unknown, or empty changed-file discovery defaults to code/full verification unless GitHub confirms the pull request remains a draft. If GitHub cannot confirm draft status, the planner treats the run as non-draft.

Live branch protection on `vertex/rebuild-darkfactory-20260921` requires strict `ci-gate` as its only status check, with no branch rulesets (verified 2026-11-21; see [docs/deploy.md](docs/deploy.md#branch-protection), which keeps the upstream DarkFactory `main` eight-check template separate). Inspect effective rules before every merge.

In full runs, browser verification is selected when repository variable `BROWSER_TESTS` is `on` or manual input `browser_tests` is set to `on`. Required PR checks remain strict and unchanged. CodeQL, Scorecard, and Dependency Review retain their independent events, guards, and uploads, including applicable default-branch security scans. Merge acceptance records successful latest reviewed PR checks and exact identity between that PR head's Git tree and the merged tree; this is not evidence that CI ran on the merge SHA. Unexpected direct changes to the protected Vertex branch require explicit full manual validation at their exact SHA, not automatic acceptance.

Before actual deployment, dispatch full CI on a branch or tag that resolves to the intended deployment SHA, verify that the run's `head_sha` equals that SHA, and require all four verification checks—core, coverage, integration, and browser—to succeed. Set manual input `browser_tests: on` when repository variable `BROWSER_TESTS` is off so the run includes browser verification. Use the manual run's lane results as evidence; `ci-gate (manual)` is not the required pull-request `ci-gate`. A same-tree PR receipt does not replace this deployment evidence. This is an operator acceptance policy, not an automated gate in the current deploy CLI; preserve authorization, environment approval, least privilege, runtime probes, and rollback evidence.

Private licensed security capabilities require explicit operator activation and positive capability evidence; an unconfigured scan must report **not configured / not run**, never “analysis passed.” Public security analysis remains enabled. A configured but unavailable capability is a blocking error, not a successful skip. Do not change billing or repository visibility to make CI pass. Local checks cannot guarantee hosted service availability or token permissions, so follow every triggered workflow to a terminal result after pushing. See [security preflight](docs/security-preflight.txt).

Before merging, inspect effective repository and organization rules and require successful current required checks, preserving every required check name/app identity, strict up-to-date checks, and other protections. Independent GitHub approval is mandatory only when those effective rules require it; documented exact-head technical review and real verification remain mandatory in every case. The approved solo-maintainer policy permits `required_approving_review_count: 0` and `require_last_push_approval: false`, but documentation is not evidence that live protection has changed. Unknown or incompatible rules block acceptance. Never invent approval, use an admin bypass, grant access, or change settings merely to obtain a merge.

Merge only through `scripts/merge-pr <pr> --card <card> --head <reviewed-sha> [--repo <owner/name>] [--wait <minutes>]`, never with a plain `gh pr merge` (owner 2026-11-12, card vertex-base-merge-serialization). The base requires a strict up-to-date `ci-gate`, and GitHub's merge queue is not available for this user-owned repository, so parallel merges race and the loser must update and rerun CI. The script claims `branch:vertex-research-public:<base>` through `fm claim` (exit 4 while another card holds it; `--wait` retries), stops if the PR head is not the reviewed SHA, merges the base into the PR when it is behind (accepting only that exact update merge), reads the required checks from branch protection and rulesets and waits until each passed on that exact head from its required app, renews the claim, merges with a merge commit pinned to that head, checks that the merge tree equals the PR head tree, and releases the claim. The script names its repository on every GitHub call and never uses the `gh` default of the working folder or `GH_REPO`: `--repo` if given, else the repository of the checkout's Git remotes, and with remotes on more than one repository the one whose PR is at the reviewed head on GitHub; if that is not exactly one repository, it stops (exit 1) before any claim and asks for `--repo`. It never bypasses checks, force-pushes or reruns CI; on a conflict, merge the base locally, push, review the new head, and rerun it.

Run `scripts/merge-pr` only after the PR's required checks passed once on the reviewed head: from its first claim to the merge it holds the base for everyone, including any update and CI rerun, so a PR that is still failing would block other merges for a whole CI run. Exit codes: 0 merged and verified; 1 stopped before merging (the message says why); 4 another card or run holds the base (wait with `--wait <minutes>` or talk to that card); 5 merged or possibly merged but the check after it failed (inspect the PR by hand); 6 the claim was lost before merging. A card that already held the base claim keeps it after the script and must release it with `fm release`.

Record the final head, full reviewed scope, findings and resolutions, actual verification results, and remaining limitations. Security-bootstrap review covers the entire helper/generator/generated-artifact trust boundary and hosted consumers, not only the corrective diff. Successor publication remains held until the public follow-up is accepted; local integration of trusted-base consumers is not verified publication. A successful merge or generated bootstrap bytes prove neither analyzer execution nor SARIF ingestion. When effective rules require independent approval, it must qualify for the final head; owner/admin exemptions, local agent review, earlier-head approval, or a successful merge response cannot substitute for it. Invitations and access changes require a separate deliberate owner decision and are not approval.

Use Bun as the primary script and TypeScript runtime, and use `bunx --bun --no-install` only for compatible local CLIs. Do not force Bun onto child-launching tools such as Turborepo when `BUN_BE_BUN` would leak into package-manager children; use `bunx --no-install turbo` for the task graph. Do not force Bun onto a run that is measurably slower under it: `lint:markdown` lints the whole tree with `markdownlint-cli2` under Node (`bunx --no-install`), in 21% less time with the same findings, while `lint:markdown:staged` keeps `--bun`, which starts faster for a few files ([docs/vertex-rebuild/sdlc-gauntlet.md](docs/vertex-rebuild/sdlc-gauntlet.md#toolchain-benchmark)). Use pnpm for packages, workspaces, explicit package-local Vitest execution under Node, and the sole lockfile; never use Bun as a second package manager.

Do not use `pnpm run` for lifecycle commands or bare `pnpm ci` as a gate; pnpm is reserved for frozen installation, package/workspace resolution, explicit package-local execution, and the sole lockfile.

### UI constitution

- Maintain two domain-neutral surfaces: a refined public site and a practical authenticated portal. References are continual pattern libraries, not a fixed information architecture. Derive navigation and page structure from current product requirements; do not invent a business-specific sitemap, entities, metrics, or workflow.
- Treat `design-system/darkfactory/MASTER.md` as the authoritative UI specification and `.impeccable.md` as persistent design context. Read both before designing or implementing an interface; page-specific design files may narrow but not silently replace the Master.
- Use <https://www.squarespace.com/> as continual public-side inspiration for editorial restraint, hierarchy, spacing, imagery, and polished responsive composition. It inspires patterns; do not copy layouts, copy, branding, assets, or trade dress.
- Use <https://ui.shadcn.com/blocks> as a continual authenticated-portal reference for proven shells, navigation, forms, tables, settings, account, and administration patterns. It inspires composition; do not copy a block wholesale or let examples define the product domain or information architecture.
- All typography is sans serif. The default direction is Manrope for display/headings and Public Sans for body/UI; never introduce serif typography, Inter, Roboto, Arial, or Open Sans.
- Build with Tailwind and shadcn tokens. Support light, dark, and system modes plus the ten defined color palettes; reject dark-only design and generic purple/cyan glowing “AI” aesthetics.
- Preserve visible keyboard focus, semantic structure, labels, contrast, and minimum 44×44 px interactive targets. Verify responsive behavior at 375, 768, 1024, and 1440 px.
- Keep loading and interaction states stable: reserve dimensions and never use jump, bounce, scale, or hover translation that shifts layout.
- Use meaningful icons from one coherent outline family. Do not use emoji or decorative icons as structural interface controls.
- Do not expose a reduced-motion preference in the user profile. Still honor CSS `prefers-reduced-motion` and avoid motion that blocks comprehension.
- Placeholder and fake content must remain visibly non-production. Generic multi-page placeholders may use <https://placehold.co/>, fictional avatars, a fake favicon, neutral fictional identities, and `.test` email addresses. Never use a real person's data, realistic credentials, production-like personal data, or content that implies a business vertical.

### Security and repository hygiene

- Never commit or print secrets, default production passwords, private certificate keys, tokens, `.env` values, provider payloads, or personal data.
- Seeded identities and credentials are development-only. Production must reject development seeds and defaults.
- Keep generated local HTTPS private keys ignored; commit only safe setup instructions and public examples.
- Live security exploitation is post-build work requiring explicit written authorization, an isolated non-production source and target, scoped test credentials and rules of engagement, human stop authority, remediation, and a scoped rerun. Shannon is white-box source-guided testing only; never use it for black-box scanning or against production.
- Do not add dependencies, infrastructure, flags, abstractions, aliases, compatibility shims, or “future-proofing” without an active requirement.
- Do not duplicate code, suppress failures, edit unrelated files, or bundle cleanup into a functional commit.
- Focused commits contain one coherent change and its contract, tests, generated artifacts, Graphify update, and directly affected documentation.

## Code stewardship

Owner decision, 2026-11-11: the agents that work here own the quality of this code.

- Leave the code you touch cleaner than you found it. A small refactor in files that your change already touches is welcome in any PR: a clearer name, an extracted function, deleted dead code, a helper moved to the module that owns it. Give it its own commit; the "Security and repository hygiene" rules stay (no cleanup inside a functional commit, no unrelated files).
- A structure-only change keeps behavior: the tests are green before and after, coverage does not go down, and public contracts (oRPC, Zod, database schema, package `exports`) stay the same.
- A behavior change needs its own PR. A bug found during a cleanup also gets its own PR.
- A change to an order, execution, arming or risk path is never cleanup. It gets its own PR and the full review that "Code review practice" requires for these paths.
- For an optimization, measure first. Put the number before and the number after in the PR.
- Runtime import cycles are a lint error (`suspicious/noImportCycles` in `biome.jsonc`). Fix a cycle by moving the shared code into a leaf module, not with a lazy import. The override list for this rule only shrinks.

## Code review practice

This repository follows the Claude Code team's review practice ([How the Claude Code team does code review](https://claude.dev/blog/solving-code-review-at-anthropic/), 2026-10-15), with one change: only agents review code here. The owner does not read code (owner decision, 2026-11-10, owner Discord message (private)). The agent that opens a PR owns its outcome: tests, review findings, CI, merge and follow-up.

- Verify before review: run the tests, build or browser check, and put the command and its output (or a screenshot) in the PR.
- Before opening a PR, have a fresh-context reviewer (subagent or `/code-review`) read the diff. Fix each finding or answer it with a reason.
- When the same finding appears twice, fix it at the source: a lint rule, a test, or a line in this file.
- Cap review rounds at three, then reconsider the approach. After two rounds, review only the new diff. Flag the whole class of a bug once, so the author fixes every instance. This cap does not narrow the exact-head merge review or any full-scope review this file requires (security bootstrap, order or risk paths), and it never waives a required check or finding.
- What the change touches, not who wrote it, decides how much review it needs. A change to an order, execution, arming, risk, auth, CI or deploy path merges only when all of these are true:
  - The required checks passed on the exact head commit.
  - A fresh-context agent reviewed the full diff at that head, not only the newest review round.
  - No review finding is open.
  - If the change alters what an item in the owner-decision list below allows (for example a risk gate, cap, size limit or kill switch), the owner decided it before the merge, and the PR body links that decision.
- No merge waits for a person to read code. A job never asks the owner to review code or a diff. Ask the owner only for a decision that only the owner can make. Ask it as one plain-English question about the effect (what changes for trading, money, risk, security or access), without implementation details.
- Owner-decision list. The owner decides these, whatever the review result:
  - Arming trading.
  - Placing or changing live orders.
  - Risk settings (sizes, caps, gates, kill switches), including a code change that changes what one of them allows.
  - Starting, stopping or reconfiguring live trading units.
  - Trading-engine deploys.
  - Money movement.
  - Security and access changes.
- An agent review never authorizes an item in the owner-decision list. A PR that changes one of them, or changes what one of them allows, does not merge before the owner decides. Link the owner's decision (message or issue, with its date) in the PR body. A reviewer treats a missing link as an open finding.
- CI checks the PR-body evidence (card vertex-agent-review-enforcement): the `Merge conditions` job of `ci.yml` fails a ready PR without the line `Agent review: <40-character head SHA>`, and a PR that changes an owner-decision path without `Owner decision: <Discord message or GitHub issue/PR link>` or `Owner decision: not needed (<reason of 20+ characters>)`. Up to 20 clean merges of the base on top of the reviewed SHA keep the review valid; a push or a conflict-resolved merge needs a new review. Order: push, review the full diff at the head, add the lines, mark the PR ready (or, after a body edit, rerun the failed jobs). The rules and the owner-decision path map live in `scripts/ci/merge-conditions.ts`. The job checks that the lines exist; the merge review still checks that they are true.
- Approvals that branch protection or rulesets require still apply ("Lifecycle gates").
- Keep changes small, and state in the PR how to test and how to revert them.

## Deeper docs

- [ARCHITECTURE.md](ARCHITECTURE.md): brick map, request flow, SDLC graph, CI lanes, decisions log
- [CONVENTIONS.md](CONVENTIONS.md): modules, naming, errors, logging, tests, feature slices
- [docs/getting-started.md](docs/getting-started.md), [docs/testing.md](docs/testing.md), [docs/capabilities.md](docs/capabilities.md), [docs/deploy.md](docs/deploy.md), [docs/debugging.md](docs/debugging.md), [docs/operator.md](docs/operator.md), [docs/security.md](docs/security.md)
- [design-system/darkfactory/MASTER.md](design-system/darkfactory/MASTER.md): UI specification
- [SECURITY.md](SECURITY.md): reporting vulnerabilities
