# The rig backtest worker follows the live web version

![Before: the worker stays on old code while the live web moves on, and option backtests are refused. After: a timer on the rig compares both versions, checks the new code, lets the running backtest finish, switches the worker, and warns once when the versions still differ.](before-after.svg)

## Problem

Vertex Research is a research website. Its live web app runs on a hosted server named QuantVPS. The backtests run on a different machine, a workstation named "the rig". A program on the rig, the **backtest worker** (`vertex-nautilus-worker.service`, a systemd user service), asks the web API for queued backtests, runs them with the Python engine NautilusTrader and sends the results back. It places no orders.

The worker runs from its own git checkout on the rig (`~/Github/trading/vertex-research-public-runner`). A web release updates the web app only. Nothing updates the worker checkout.

The web API computes each options backtest itself and refuses a worker result that differs. The option pricing changed on both sides on 2026-12-09. On 2026-12-26 the worker was still on `e48c05552` (2026-11-24), so the API refused its options backtest: "The options result does not match the options run of the stored series" (run `dcece0a8-1bb4-400c-ae67-27e706066f37`). A person found it by hand and updated the checkout to `b68d84526`.

## Goal

The worker and the live web app are **in sync**: no **watched path** is different between the worker commit and the live commit. Watched paths are the files that the worker loads, plus the options code of the web app (`packages/api/src/options-engine`), which must give the same results. The two commits can be different.

Requirements:

1. When a web release changes a watched path, update the worker checkout to the released commit. A release that changes no watched path leaves the worker alone.
2. Let a running backtest finish first. Check the new code before the switch. Record the commit to go back to.
3. Send one alert when the worker is not in sync after an update attempt, and one message when it is in sync again.
4. Stay separate from the web release. A failure here never fails or rolls back a web release.

Not in scope: the live trading node, orders, arming, risk settings, the web release scripts, the engine comparison driver (a different research job with its own checkout), and automatic changes to the Python packages of the engine.

## Existing parts that the solution uses

- **Pause file.** `~/.local/state/vertex-nautilus-worker.pause`. While it exists, the worker finishes its batch, logs one line with `paused while`, and asks for no new work. It logs `pause ended` when the file is gone. It ignores a file older than 90 minutes.
- **Web restart script.** `infra/quant-vps/web/restart-when-idle.sh` runs on the rig and restarts the web app on QuantVPS through SSH. It writes the same pause file, so that the worker does not keep the web app busy, and deletes it at the end. It also holds the lock `~/.local/state/vertex-web-restart.lock` for its whole run.
- **Start wait.** The worker unit waits 65 seconds before it starts the program, because the request limit of its API key resets only after 60 seconds without a request.

## Solution

A timer on the rig starts one script every 10 minutes: `follow-web-release.sh`. The script does one pass and exits.

1. **Read the live commit.** Over the existing `quantvps` SSH alias it reads two files: `/opt/vertex-web/current/RELEASE_SHA` (the release that the web app serves) and `/opt/vertex-web/DEPLOYED_SHA` (written after the web health check passed). When the two differ, a release is in progress.
2. **Compare.** `git diff` between the worker commit and the live commit, limited to the watched paths. No difference, or a release in progress: the pass ends.
3. **Dry check.** The script creates a temporary checkout of the live commit, installs the locked JavaScript packages and runs all tests in `scripts/backtest-worker` with the real engine of the rig. The worker keeps running. A failure ends the update.
4. **Wait for the running backtest.** The script creates the pause file and waits for the `paused while` line of the current worker process, for at most 10 minutes. One engine process can take at most 9 minutes. After 10 minutes the script removes the pause file, sends the alert and tries again in the next pass.
5. **Switch.** It records the old commit, stops the worker, checks out the live commit, installs the locked JavaScript packages and starts the worker. The pause file stays, so the new process asks for no work yet.
6. **Confirm or go back.** The new process logs its own `paused while` line when its loop runs. The script then removes the pause file. When the line does not arrive within 3 minutes (10 minutes after an overlap with a web restart, see Risks), the script puts the old commit back and starts the worker again.
7. **Alert.** When the worker is not in sync after a refused or failed update, the script posts one message to the alert channel, with both commits and the reason. It posts one more message when both are in sync again.

### Watched paths

|Path|Source|
|---|---|
|`services/research/nautilus_backtest`, `services/research/strategies` (with `qc_ports`)|Request, and imports of the engine|
|`scripts/backtest-worker`, `scripts/vertex-backtest-worker-nautilus.ts`|Request, and the file that the service starts|
|`packages/api/src/options-engine`|Request: the options code of the web app, which must give the same results|
|`services/research/backtesting`, `gamma`, `indicators`, `quantlab` and `ibkr_history.py`|Imports of the engine|
|Eleven files in `packages/api/src/contracts`, `strategy-dsl.ts`, `backtest-costs.ts` and `backtest-sweep-grid.ts` in `packages/api/src`, `packages/shared/src/universes` and `horizon-drivers`|Imports of the worker program|
|`services/research/requirements-nautilus-linux-py312.lock`|Python packages of the engine|

The list stands at the top of the script. The installed copy uses the list of the live commit, so an old copy does not miss a new path. A test follows all imports of the worker program and of the engine, direct and indirect, and fails when a file is not covered. In the month before 2026-12-26, about 90 merges changed `packages/api/src/contracts`, so the list names files there and not the folder. `pnpm-lock.yaml` is not watched, because most changes to it do not affect the worker. The next switch installs the packages of the new commit.

## Results of a pass

|Case|Worker|Alert|Exit|Counts as a failed attempt|
|---|---|---|---|---|
|In sync|No change|Closes an open alert|0|No|
|Switched|New commit|Closes an open alert|0|No|
|Not in sync, and a web release or web restart is in progress|No change|Only after 90 minutes of waiting|0, then 1|No|
|QuantVPS does not answer (1st and 2nd pass in a row)|No change|None; the next pass tries again|0|No|
|QuantVPS does not answer (3rd pass in a row and later), its release files cannot be read, GitHub does not answer, or the answer is not a commit|No change|None from the script; the failed unit goes to the health check of the rig, which opens a task|1|No|
|The live commit is not on the protected branch `vertex/rebuild-darkfactory-20260921`|No change|Yes|1|No|
|Not in sync, and the worker checkout has local edits, or another `git` command uses it|No change; the edits stay|Yes|1|No|
|Not in sync, and the installed Python packages are not the ones in the lock of the live commit|No change|Yes|1|No|
|A backtest still runs after 10 minutes|No change|Yes|1|No|
|The dry check fails|No change|Yes|1|Yes|
|A step of the switch fails, or the worker does not start on the new commit|Old commit, running|Yes|1|Yes|
|The old commit does not start either|Down; each next pass tries the old commit again|Yes, a separate message|1|Once|
|A person stopped the worker before the switch|New commit, still stopped|As above|As above|As above|
|The pass was killed during a switch|The next pass puts the old commit back, before it uses the network, and starts the worker unless a person had stopped it. It keeps changes in tracked files as `before-repair.patch`, and leaves files that a person added. The pass after it updates|No|0|No|

After 3 failed attempts for the same live commit, the script tries again every 6 hours. `--retry` tries at once. An alert that was not delivered is sent again by the next pass.

While the worker is not in sync, it still takes work, and some backtests can fail with the message of the API. This is the state before this change, now with an alert. Pausing the worker instead would fail all queued backtests: the API fails a queued run after 10 minutes in which the worker claimed no run.

## Alternatives considered

- **Update by hand** (until now): the worker was one month old before a person saw it.
- **Update from the web release script**: every release route and each older copy of that script would need the step, and a fault in it could reach the release. A timer reads only the result of a release, so it also covers rollbacks. The disadvantage is a delay of up to 10 minutes plus the update time.
- **Follow every release**: more restarts than necessary. Each restart stops the requests for work for about 70 seconds.
- **Two checkouts and a symbolic link between them**: a faster rollback, but it needs a change of the installed start script and a cleanup of old checkouts. The package install in one checkout takes seconds, because the dry check already filled the package store.
- **The API refuses a worker with an old version**: this gives a clear message, but the worker stays old. It can be added later.

## Risks

- **Automatic code execution.** The timer runs new code under the user account of the rig, which can read the API key of the worker. The script accepts only commits that are on the protected branch and that the live web app already serves. That code already passed the pull request checks.
- **A running backtest stops before it finishes.** Before a switch, the script stops an active worker only after the `paused while` line of the current process, and only while the pause file is still its own.
- **A queued backtest fails during a switch.** The API fails a queued run when no run was claimed for 10 minutes. A switch adds about 70 seconds without claims to the time of the last batch, so this can happen only when that batch ran for more than about 8 minutes.
- **Rollback and Python packages.** The rollback covers the code and the JavaScript packages. A person installs a new Python lock into the only engine venv, so after such an install the old commit runs with the new packages until the switch, and also after a rollback. The README tells the person to install the old lock again in that case.
- **Two writers of the pause file.** The script creates the file only when none exists, and deletes only its own. When a web restart takes the file over, the pass ends. When a web restart ends during the 65-second start wait and deletes the file, the script creates it again and waits up to 10 minutes for a possible new batch to finish. A new process that is still not confirmed then is stopped, and its batch fails.
- **The log text changes.** A test compares the text that the script reads with the text that the worker writes.
- **The installed copy of the script is older than the live version.** The script is copied to `~/.local/bin`, like the worker start script, so that a switch of the checkout cannot change it while it runs. The script sends one message for each other version, in a pass that ends in sync.
- **Limits.** One rig, one worker, one pass at a time.

## Detailed Implementation Plan

### Files

|File|Change|
|---|---|
|`infra/research-worker/follow-web-release.sh`|New. The script, self-contained bash|
|`infra/research-worker/vertex-nautilus-worker-follow.service`|New. User unit: `Type=oneshot`, `ExecStart=%h/.local/bin/vertex-nautilus-worker-follow`, `PATH` with the mise shims, `TimeoutStartSec=75min`, `NoNewPrivileges=yes`|
|`infra/research-worker/vertex-nautilus-worker-follow.timer`|New. `OnBootSec=5min`, `OnUnitInactiveSec=10min`, `WantedBy=timers.target`|
|`infra/research-worker/follow-web-release.test.ts`|New. Scratch repositories; fake `ssh`, `systemctl`, `journalctl`, `pnpm` and `curl` through `PATH`|
|`scripts/backtest-worker/nautilus-worker.e2e.test.ts`|New case: an options definition gives the ledger that the API computes, so the dry check covers the kind of run that failed|
|`scripts/backtest-worker/nautilus-worker.ts`|Comment only: the follower reads the pause lines|
|`infra/research-worker/README.md`, `infra/quant-vps/web/README.md`|How it works, install, alerts, Python packages, undo; one line after the web deploy steps|

### Phases

Each phase leaves the repository buildable. Check command: `pnpm exec vitest run --config vitest.config.ts --project unit infra/research-worker`.

1. Read, compare, `--check` and the watched-path tests.
2. Refusals, dry check, attempts and alerts.
3. Pause, switch, confirm, rollback and recovery of a killed pass.
4. Units, READMEs and the options case of the real-engine test.

### Commands

- One pass: `follow-web-release.sh`. Compare only: `--check` (exit 0 in sync, 10 not in sync or not on the protected branch; it can fetch the branch). Try a failed commit again: `--retry`.
- Package install: `CI=true HUSKY=0 timeout 600 pnpm install --frozen-lockfile --prefer-offline`.
- Dry check: `VERTEX_NAUTILUS_PYTHON=<python> timeout 600 pnpm exec vitest run --config vitest.config.ts --project operations scripts/backtest-worker`. The Python package check runs before it, so a missing engine Python is a refusal and not a skipped test.
- All `git` commands run with `core.hooksPath=/dev/null`, so the repository hook for new checkouts does not start its own package install.

### State files

In `~/.local/state/vertex-nautilus-worker-follow`:

|File|Content|
|---|---|
|`lock`|Held with `flock` during a pass|
|`rollback`|`old`, `new` and `at` of the last successful switch|
|`switching`|`old`, `new` and `start` (yes or no). Exists from before the stop until the worker is confirmed|
|`attempts`|`commit`, `count` and `at` of the last failed attempt|
|`alert`|`differs` or `down`. Written only after the message was delivered|
|`waiting`|Time of the first pass that waited for a web release or restart|
|`before-repair.patch`|Changes in tracked files that the last repair replaced|
|`script-alert`|Live version of the script that was reported as different|

### Order of one pass

1. Take `lock`. Delete a pause file that starts with `follower`: this pass holds the only lock, so it is left over.
2. `switching` exists: delete a leftover `index.lock` of a killed `git`, keep changes in tracked files as a patch, put its old commit in place with steps 6 to 9 and end the pass. The check for local edits in step 8 does not apply.
3. Read both live commits. Fetch the protected branch when the live commit is not on it. Refuse a commit that is still not on it.
4. Compare the watched paths. Equal: go to step 10. Not equal and the two live commits differ: end the pass.
5. Check attempts, local edits and Python packages. Dry check in a `git worktree` in the state folder, which is removed at the end, or by the next dry check after a kill.
6. End the pass when `/proc/locks` shows a lock on the web restart lock file, or when a pause file younger than 90 minutes exists. Delete an older one. Create the pause file with `noclobber`.
7. While the unit is `active`, wait until the newest pause line of the current process (`InvocationID`) is `paused while`. It also waits while the unit is `deactivating`. In the other states no worker process runs. A worker that crashes again and again is `activating` most of the time.
8. Check for local edits again. Write `switching`, stop, check out, install, start, wait for `active` and `paused while`. A worker that was `inactive` is not started and not confirmed. Write `rollback`.
9. On failure: stop, check out, install and start the old commit. This checkout and the one in step 2 use `--force`, because a checkout that was cut off leaves files of the other commit. After the stop they also delete the new files of the other commit, when their content is the same.
10. Delete the own pause file, and `switching` unless the worker is down. Send or close the alert.

### Rollout

1. Merge the pull request after `ci-gate` is green on the reviewed head.
2. Alert drill on the rig: the transient unit `vertex-worker-follow-drill` runs the script with a scratch checkout, a scratch worker unit, a scratch state folder and a scratch pause file. A local edit in the scratch checkout fires the alert. After the edit is removed, the next pass switches the scratch checkout to the live commit and clears the alert.
3. Install the script and both units on the rig as the README describes. Stop the worker while it is paused, set its checkout to an older commit that differs in a watched path, and start it. Start the service once and check that the worker is on the live commit.
4. Run one options backtest through the live API and check that it succeeds.
5. Enable the timer.

Undo: stop `vertex-nautilus-worker-follow.timer` and its service, then put the old commit back as the README describes.
