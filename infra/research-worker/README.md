# Nautilus backtest worker

The worker runs backtest runs on NautilusTrader for the Vertex API. It runs on the research host (the rig or a research container) as a user systemd service. Never install it on the live trading node: it is research only and has no order, broker or deployment path.

How it works: the API stores a new backtest run with the engine `nautilus-trader-1.227.0` when `VERTEX_BACKTEST_RUNS_ENGINE=nautilus`, and Nautilus repeats of instant backtests, sweep cells, Autopilot gate runs, setup replays, paper forward ticks and Academy backtests when `VERTEX_ENGINE_COMPARISON=on` ([dual run](../../docs/vertex-rebuild/nautilus-backtest-engine.md#dual-run-engine-comparison)). The worker claims a batch (`backtestRuns.engine.claim` with `max` 50: the oldest run and more runs of its comparison group), runs it in `VERTEX_WORKER_PROCESSES` processes of `python -m nautilus_backtest batch - -`, and posts every result or error with `backtestRuns.engine.completeMany` (in requests under 900 KB each), with where and how long each run took (`engineRun`: host, engine time, process wall and CPU time, processes; no GPU). The API checks every result against the stored bars and builds the report. The worker calls the API over HTTPS with an operator agent write key in `x-api-key`. Details: [docs/vertex-rebuild/nautilus-backtest-engine.md](../../docs/vertex-rebuild/nautilus-backtest-engine.md).

## Files

| File | Use |
| --- | --- |
| `setup-nautilus-venv.sh` | Idempotent setup/repair script for the Python 3.12 NautilusTrader venv (default `~/.local/share/vertex/nautilus-venv`). Installs strictly from `services/research/requirements-nautilus-linux-py312.lock` with hash verification (`uv` preferred, `python3.12 -m venv` fallback) and verifies `nautilus_trader` and `nautilus_backtest` import cleanly. |
| `vertex-nautilus-worker.service` | User unit, `Restart=always` with `RestartPreventExitStatus=64` (static setup/missing-venv errors fail the unit immediately instead of spinning every 75 s). Every start waits 65 s first (`ExecStartPre`), so with its own key the limiter count of the previous process has reset (with a shared key use 125 s; see the unit comment). `SIGTERM` stops the worker; a running engine process is killed and its run fails. |
| `follow-web-release.sh` | Brings the worker checkout to the commit of the live web app. See [Follow the live web app](#follow-the-live-web-app). |
| `vertex-nautilus-worker-follow.service`, `vertex-nautilus-worker-follow.timer` | User units: one pass of `follow-web-release.sh` every 10 minutes. |
| `vertex-nautilus-worker-run.sh` | Start script template. It reads the write key from its own `0600` file, checks that `VERTEX_NAUTILUS_PYTHON` is an executable file (exiting 64 if missing), and starts the worker from a runner checkout. Contains placeholders only. |

## Install

1. Create or repair the Python 3.12 venv from the hash-pinned Nautilus lock: `infra/research-worker/setup-nautilus-venv.sh` (default target `~/.local/share/vertex/nautilus-venv`; pass `--venv <dir>` for another path). Manual equivalent: `python3.12 -m venv <venv> && <venv>/bin/python -m pip install --no-deps --require-hashes --only-binary=:all: -r services/research/requirements-nautilus-linux-py312.lock`.
2. Create an operator agent key with write access in the portal (Agent keys). Save only the key in a file with mode `0600`, for example `~/.config/vertex/agent-write-key`.
3. Copy `vertex-nautilus-worker-run.sh` to `~/.local/bin/vertex-nautilus-worker-run`, set mode `0700` and replace every `__PLACEHOLDER__`.
4. Check one cycle by hand: `~/.local/bin/vertex-nautilus-worker-run --once` (exit 0; it prints `run <id>: succeeded` when it found a run). When `VERTEX_NAUTILUS_PYTHON` is missing or not executable, the launcher exits `64` (failing the unit cleanly), `--once` exits `1`, and daemon mode skips claiming queued runs, alerts with `missing python` after 3 failed cycles, and recovers automatically once the venv is restored.
5. Copy `vertex-nautilus-worker.service` to `~/.config/systemd/user/` and run `systemctl --user daemon-reload && systemctl --user enable --now vertex-nautilus-worker.service` (it returns after the 65 s start wait; `--no-block` returns at once). Run `loginctl enable-linger` once so the service runs without a login session.
6. Set `VERTEX_BACKTEST_RUNS_ENGINE=nautilus` in the web app environment and restart the web app only through `infra/quant-vps/web/restart-when-idle.sh` ([infra/quant-vps/web/README.md](../quant-vps/web/README.md)). Without this setting the API runs backtests itself and the worker finds no runs. To switch back, set `typescript` (or remove the line) and restart the same way; queued Nautilus runs still go to the worker.

Logs: `journalctl --user -u vertex-nautilus-worker.service`. The worker never prints the key.

## Settings

| Variable | Use |
| --- | --- |
| `VERTEX_ORIGIN` | Portal origin (https). |
| `VERTEX_AGENT_API_KEY` | Operator agent write key (read from the key file by the start script). |
| `VERTEX_NAUTILUS_PYTHON` | Executable Python binary of the Nautilus venv. Checked at startup and before every claim. |
| `VERTEX_WORKER_IDLE_MS` | First wait after an empty claim. Default 3000. Each further empty claim doubles the wait; a claim that returns work resets it. |
| `VERTEX_WORKER_IDLE_MAX_MS` | Longest wait between empty claims. Default 45000 (not below `VERTEX_WORKER_IDLE_MS`). The web restart pauses the worker with the pause file, so a short cap (3000 with its own key) does not block restarts: see [Web restarts](#web-restarts). |
| `VERTEX_WORKER_REQUEST_BUDGET` | Requests before a quiet pause. Default 150 (shared key); 1 to 580. With its own key: 550. See [Request budget](#request-budget). |
| `VERTEX_WORKER_QUIET_PAUSE_MS` | Length of the quiet pause and of the wait after a 429. Default 125000 (shared key); at least 61000, refused below. With its own key use at least 65000. |
| `VERTEX_WORKER_PAUSE_FILE` | Pause file. Default `${XDG_STATE_HOME:-$HOME/.local/state}/vertex-nautilus-worker.pause`. While it exists and is younger than 90 min the worker claims nothing. |
| `VERTEX_WORKER_RESTART_LOCK` | Restart lock of `infra/quant-vps/web/restart-when-idle.sh`. Default `${XDG_STATE_HOME:-$HOME/.local/state}/vertex-web-restart.lock`. While another process holds it the worker claims nothing. |
| `VERTEX_WORKER_PROCESSES` | Engine processes per claimed batch. Default 8, at most 16. A batch (up to 50 runs of one comparison group on one bar series) is split over them; on the rig 184 sweep cells took 73.9 s in 1 process, 11.8 s in 8 and 7.7 s in 24. |
| `VERTEX_ALERT_POST_URL` | Optional. Loopback chat endpoint that takes `{channel, text}` (the same route as the sector rotation alerts, for example `http://127.0.0.1:47821/post`). |
| `VERTEX_ALERT_CHANNEL` | Optional. Channel for the alert lines, for example `trading-alerts`. Without both settings the worker posts no alerts. |

Alerts: a failed cycle is a claim or fail call that got an error (HTTP 401, 429, 5xx, network), a result that could not be delivered or was rejected, an engine process failure, timeout or version mismatch, or a crashed case of a batch (class `case crash`: exit 4, the run fails with `Nautilus engine crashed: <class name>: <message>`, the other runs of that process are stored and the engine stderr tail is logged; the class names the cycle only when nothing else failed in it; the exit statuses and entry keys of `batch` are in the module docstring of `services/research/nautilus_backtest/__main__.py`). An input error of a run (the run fails with its message) and an empty claim are normal cycles. After 3 failed cycles in a row the worker posts one alert line with the count and the last error class; it posts no more lines for that incident. On the next normal cycle it posts one recovery line. The lines never contain the key or a payload. A failed alert post is logged and the worker goes on.

One engine process (one part of a batch) may take at most 9 minutes; the worker then kills it and fails its runs. The API fails a queued run after 10 minutes only when no worker claimed any Nautilus run in that time ("Nautilus backtest worker did not pick up the run"); a busy worker never fails its backlog.

A claim moves the run to `running` before the response reaches the worker. When that response is lost (network drop, worker restart during the request), no worker knows the run: it stays `running` until the API's stale check fails it 10 minutes after the claim ("Backtest stopped before it finished", on the next read of the run). Submit it again after that.

When `completeMany` fails with a network error or a 5xx answer, the worker tries again 3 times (waits of 1, 2 and 4 seconds) and then fails the run with "Could not deliver the Nautilus result". A 429 answer is tried again once, after the limiter wait (see below). On SIGTERM during a retry wait, the remaining tries run at once (without waits) before the run fails.

## Sealed validations

When no backtest waits, the worker also claims one sealed strategy validation of the Optimizations page and runs `python -m backtesting.validation` for it (`scripts/backtest-worker/validation-job.ts`). It takes about 15 minutes, at most 60, and uses `VERTEX_WORKER_PROCESSES` processes. The worker keeps claiming backtests during this time, and asks for a new validation at most once a minute. A pause does not stop a running validation; a stop of the worker does, and the run goes back to the queue. `VERTEX_WORKER_VALIDATIONS=off` turns validations off. More: [backtest-validation.md](../../docs/vertex-rebuild/backtest-validation.md#validation-from-the-portal).

## Request budget

The agent key limiter (better-auth api-key plugin, `rate_limit_max` 600 and `rate_limit_time_window` 60000 on the key row) counts accepted requests per key. It resets the count only when more than 60 s passed since the last accepted request on that key; a gap of exactly 60 s does not reset it. It is not 600 per minute: clients that call the key at least once every 60 s never reset it, so the key refuses every request after 600 accepted ones until more than 60 s pass without an accepted request. On 2026-11-05 the worker (3 s polling) and the QuantVPS Autopilot tick (1/min) shared one key: after 600 requests (30 min) the next 19 requests of the worker and the tick got HTTP 429. A unit test of the plugin with these settings shows the same numbers (`packages/auth/src/agent-key-rate-limit.test.ts`).

MCP (`/api/mcp`): a forwarded tool call costs one unit; any other MCP request costs one unit (a batch that holds both kinds pays one unit for each forwarded tool call and one more for the rest).

The worker therefore:

- Backs off when idle: 3 s after an empty claim, then 6, 12 and 24 s up to `VERTEX_WORKER_IDLE_MAX_MS` (45 s). A claim that returns work resets the wait to 3 s.
- Sends at most 150 requests (a quarter of the limit; `VERTEX_WORKER_REQUEST_BUDGET`) and then nothing for 125 s (two limiter windows plus 5 s; `VERTEX_WORKER_QUIET_PAUSE_MS`). A worker restart starts a new budget but not a new limiter count, so the unit waits 65 s before it starts the worker (`ExecStartPre=/usr/bin/sleep 65`; enough with its own key, a shared key needs the 125 s quiet pause). With its own key see [Own key](#own-key-fast-polling).
- On a 429 answer to a claim, waits the quiet pause (125 s by default), or the `Retry-After` time when the answer has a longer one, and then starts again with the 3 s idle wait.
- On a 429 answer while it delivers a result, waits once (125 s, or less when the run would pass the API's 10-minute stale limit; it stops 30 s before it) and tries once more. With less than 1 s left it does not try again. A second 429 fails the run with "Could not deliver the Nautilus result". Without this cut a 9-minute run plus the wait would pass the stale limit, and the API would refuse the finished result with 409.

What the quiet pause depends on: the count resets only after a gap of more than 60 s with no accepted request on the key. The worker is silent for 125 s; the other every-minute clients of the shared key on QuantVPS are `vertex-autopilot.timer` and `vertex-flow.timer`, which both align on `OnCalendar=*-*-* *:*:00` with `AccuracySec=1s` (so they share the `:00` tick and leave a >35 s quiet window for `restart-when-idle.sh`). Because calendar ticks at `:00` with `AccuracySec=1s` fire about 60 s apart (and can be slightly under 60 s on jitter), a shared key may not always clear the 60 s limiter window during a quiet pause; a separate worker key remains the robust fix (the owner chose to reuse the Autopilot key on 2026-11-05).

### Own key (fast polling)

With a write key that no other client uses, one quiet gap of more than 60 s resets the count. The intended settings (commented in the start script template) are `VERTEX_WORKER_IDLE_MS=3000`, `VERTEX_WORKER_IDLE_MAX_MS=3000`, `VERTEX_WORKER_REQUEST_BUDGET=550` and `VERTEX_WORKER_QUIET_PAUSE_MS=65000`. The worker then claims every 3 s (a run waits about 1.5 s in the queue on average, at most about 3 s plus the claim), sends 20 requests a minute, and takes one 65 s pause about every 27 minutes (550 requests). During that pause a new run waits up to 65 s.

Trade-off: a larger budget means fewer pauses but less room under the 600 limit for hand-made requests with the same key and for deliveries (each delivery chunk is one request); 580 is the largest accepted value (the budget is checked after each cycle, so one cycle may add a claim and several delivery requests). A shorter pause means less waiting, but it must stay above 60 s with a margin: below 61000 the worker refuses to start, and 65000 leaves 5 s for clock and request timing. Never use these settings on a shared key: the other client's requests can fill the 65 s gap, and the key then refuses everyone after 600 requests. A shared key keeps the defaults (150, 125000).

## Web restarts

`infra/quant-vps/web/restart-when-idle.sh` waits for 30 s without a `vertex-web` journal line or TCP traffic, seen on two polls 5 s apart, and a polling worker would never let that happen. The script runs on the rig as the same user, so right before its idle wait it writes its PID and the time to the pause file (`VERTEX_WORKER_PAUSE_FILE`, same default path) and removes it on every exit. While the file exists the worker claims nothing; it looks every second and logs one line when it pauses and one when it goes on. A run in progress finishes and delivers first; that only delays the idle decision. A pause file older than 90 min is ignored with one log line, so a script killed with SIGKILL cannot stop the worker for good (the restart script gives up after 60 min). A pause of 65 s or more also starts a new request budget. `--dry-run` of the script never touches the file.

Older copies of the script (in other checkouts) never write the pause file, but every copy holds the restart lock (`VERTEX_WORKER_RESTART_LOCK`, default `${XDG_STATE_HOME:-$HOME/.local/state}/vertex-web-restart.lock`) for its whole run. So the worker also pauses while another process holds that lock, with the same 1 s checks and the same two log lines. It checks without taking the lock in the normal case: the script takes the lock with `flock -n` and exits 8 ("another waiter") when it is held, so a worker that took it even briefly could stop a restart. The worker reads `/proc/locks` first; no lock on the lock file's inode means free. Only when there is one (or `/proc/locks` cannot be read) does it run `flock -n <lock> true`, which holds the lock for that instant only; exit 1 means held. The inode alone is matched because `/proc/locks` shows the file system's device, which differs from the device `stat` reports on btrfs (the rig). A missing lock file means free. A missing `flock` binary or another failure does not pause the worker; it is logged once. `infra/quant-vps/web/prune-releases.sh --apply` (the retention rule for old atomic releases) also holds the restart lock, for one rename call of about one second; the worker pauses for that time with the same two log lines.

## Follow the live web app

The API computes each options run itself and refuses a worker result that differs. So the worker must run the same shared code as the live web app. `follow-web-release.sh` does this on the rig: every 10 minutes it compares the worker checkout with the live release on QuantVPS. When a watched path (the `WATCHED` list in the script) differs, it tests the live commit in a temporary checkout, lets the running backtest finish, switches the checkout and restarts the worker. When the worker does not start, it puts the old commit back. It is separate from the web release: it only reads from QuantVPS. Design: [plan.md](../../docs/vertex-rebuild/designs/backtest-worker-follows-web/plan.md).

Install or update it (from a clean checkout of the live commit):

```sh
install -m 0700 infra/research-worker/follow-web-release.sh ~/.local/bin/vertex-nautilus-worker-follow
install -m 0644 infra/research-worker/vertex-nautilus-worker-follow.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now vertex-nautilus-worker-follow.timer
```

| Command | Use |
| --- | --- |
| `vertex-nautilus-worker-follow --check` | Print both commits and the watched changes. Exit 0 equal, 10 different or not on the protected branch. |
| `systemctl --user start vertex-nautilus-worker-follow.service` | Do one pass now. |
| `vertex-nautilus-worker-follow --retry` | Do one pass now, also after 3 failed attempts for the same commit (without it the next attempt comes after 6 hours). |
| `journalctl --user -u vertex-nautilus-worker-follow.service` | Log of the passes. |

Alerts go to `omp-alerts` (`VERTEX_ALERT_POST_URL` and `VERTEX_ALERT_CHANNEL`, both empty for none): one when the worker still differs after a pass, with the reason, and one when both match again. A separate message says that the worker is down, or that the installed copy of the script is another version than the live one. A web release or restart in progress has priority: the pass ends and the next one tries again. After 90 minutes of waiting the script sends the alert.

**Python packages.** The script never changes the engine venv. When the lock of the live commit has other versions than the venv, it sends the alert and leaves the worker alone. Install the packages of the live commit; the next pass then switches the worker:

```sh
cd ~/Github/trading/vertex-research-public-runner
live="$(ssh quantvps cat /opt/vertex-web/DEPLOYED_SHA)" && git fetch origin
lock="$(mktemp)" && git show "$live:services/research/requirements-nautilus-linux-py312.lock" >"$lock"
infra/research-worker/setup-nautilus-venv.sh --lock "$lock"
```

Until the switch, the old code runs with the new packages. When the switch fails and the old commit stays, run the same command with the lock of the old commit.

**Undo.** Stop the timer first, else the next pass brings the live commit back. The old commit is in `~/.local/state/vertex-nautilus-worker-follow/rollback`. If a file `switching` exists there, a pass was cut off: take its `old` commit, skip the wait (the worker can be stopped already), use `checkout --force --detach` because the files can be half switched, and delete `switching` at the end.

```sh
systemctl --user disable --now vertex-nautilus-worker-follow.timer
systemctl --user stop vertex-nautilus-worker-follow.service   # a pass that runs now
touch ~/.local/state/vertex-nautilus-worker.pause   # wait for "paused while" in the worker log
systemctl --user stop vertex-nautilus-worker.service
git -C ~/Github/trading/vertex-research-public-runner checkout --detach <old commit>
(cd ~/Github/trading/vertex-research-public-runner && pnpm install --frozen-lockfile)
rm ~/.local/state/vertex-nautilus-worker.pause
systemctl --user start vertex-nautilus-worker.service
```

If the Python lock changed between the two commits, also run `setup-nautilus-venv.sh` from the old checkout before the last command.
