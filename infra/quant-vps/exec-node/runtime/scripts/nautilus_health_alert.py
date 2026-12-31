#!/usr/bin/env python3
"""Alert #omp-alerts when the Nautilus node is down.

Run once per minute by ``vertex-nautilus-health-alert.timer`` on QuantVPS.

* One check = container running + Docker health "healthy" + a fresh
  heartbeat in ``data/nautilus/health.json``.
* After 3 consecutive failed checks, post one alert for the incident.
* When a check passes again after an alert, post one recovery message.
* If a post fails, the next run tries it again. Nothing else is retried.

The script only reads Docker state (``docker inspect``/``docker ps``), the
health file, the watchdog's ``/status`` (through ``docker exec``) and the state of
``vertex-portfolio.service`` (``systemctl is-active`` and its SQLite file). It never
starts, stops or arms the node or the gateway. Standard library only.

It also alerts when synthetic stops are enabled but the node is disarmed (the
health file has no positions, so this alerts whether or not any are open):
the node stays healthy while disarmed, but nothing protects an open position.

It also alerts when the IB Gateway API stays unreachable for 5 checks in a row
(card ibkr-drop-1845). Each Sunday the 23:45 UTC IBC auto-restart
needs a full login with 2FA, and the gateway then waits at the login dialog
until the owner asks for a 2FA push. Before this alert, nobody was told.

It also alerts when the gateway answers its API handshake but has lost IBKR (card
vertex-gateway-alert-lost-ibkr, incident of 2026-12-30). The gateway answers the
handshake locally, so the watchdog cannot see this. The portfolio monitor can: it is
live only while IBKR sends account data, and it records the start of each outage.
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone

UTC = timezone.utc  # host python3 on QuantVPS is 3.10 (no datetime.UTC)
from pathlib import Path
from typing import Any, Callable

DOCKER = "/usr/bin/docker"
SYSTEMCTL = "/usr/bin/systemctl"
COMPOSE_PROJECT = "ibkr-nautilus-exec-node"
SERVICE = "nautilus-trader"
DEFAULT_HEALTH_FILE = "/opt/vertex-exec-node/data/nautilus/health.json"
DEFAULT_STATE_FILE = "/var/lib/vertex-nautilus-health-alert/state.json"
DEFAULT_POST_URL = "http://127.0.0.1:47821/post"
DEFAULT_CHANNEL = "omp-alerts"
FAILURE_THRESHOLD = 3
HEARTBEAT_MAX_AGE_SECONDS = 180


@dataclass(frozen=True)
class Check:
    ok: bool
    detail: str
    # The arm text for the messages: the node's arm state, or why it is not known.
    arm: str
    # The arm state when the node reported one; None when ``arm`` names a cause instead.
    arm_state: str | None = None
    # "down", or "cannot-verify" when the check cannot decide (Docker not readable, more than one
    # container, or no Docker health status).
    kind: str = "down"


def _parse_time(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


# docker_state() answers these strings when it has no container state to give.
DOCKER_UNREADABLE = "unreadable"  # a docker command failed, timed out or printed no JSON object
DOCKER_AMBIGUOUS = "ambiguous"  # more than one nautilus-trader container matches


def docker_state(run: Callable[..., Any] = subprocess.run) -> dict[str, Any] | str | None:
    """-> the container State object, None when Docker lists no container, or DOCKER_UNREADABLE /
    DOCKER_AMBIGUOUS."""
    try:
        listed = run(
            [
                DOCKER,
                "ps",
                "-a",
                "-q",
                "--filter",
                f"label=com.docker.compose.project={COMPOSE_PROJECT}",
                "--filter",
                f"label=com.docker.compose.service={SERVICE}",
                # Skip one-off `compose run` containers (the 2FA readiness snapshot).
                "--filter",
                "label=com.docker.compose.oneoff=False",
            ],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        if listed.returncode != 0:
            return DOCKER_UNREADABLE
        ids = [line for line in (listed.stdout or "").split() if line]
        if not ids:
            return None
        if len(ids) != 1:
            return DOCKER_AMBIGUOUS
        inspected = run(
            [DOCKER, "inspect", "--format", "{{json .State}}", ids[0]],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return DOCKER_UNREADABLE
    if inspected.returncode != 0:
        return DOCKER_UNREADABLE
    try:
        state = json.loads(inspected.stdout)
    except ValueError:
        return DOCKER_UNREADABLE
    return state if isinstance(state, dict) else DOCKER_UNREADABLE


def read_health(path: Path) -> dict[str, Any] | None:
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def arm_of(health: dict[str, Any] | None) -> tuple[str, str | None]:
    """-> (arm text, definite arm state or None). Names the cause when the state is missing."""
    if health is None:
        return "not readable (health file unreadable)", None
    arm = health.get("arm")
    if not isinstance(arm, dict):
        return "not reported by the node (no arm block in the health file)", None
    state = arm.get("state")
    if not isinstance(state, str) or not state:
        return "missing in the health file (arm block has no state)", None
    return state, state


def evaluate(
    state: dict[str, Any] | str | None,
    health: dict[str, Any] | None,
    now: datetime,
) -> Check:
    arm, arm_state = arm_of(health)

    def fail(detail: str, kind: str = "down") -> Check:
        return Check(False, detail, arm, arm_state, kind)

    if state is None:
        return fail("container missing (docker lists no nautilus-trader container)")
    if state == DOCKER_UNREADABLE:
        return fail("docker not readable (docker ps or inspect failed)", "cannot-verify")
    if state == DOCKER_AMBIGUOUS:
        return fail("more than one nautilus-trader container", "cannot-verify")
    if not isinstance(state, dict):
        return fail("docker not readable (docker ps or inspect failed)", "cannot-verify")
    if not state.get("Running"):
        return fail(f"container {state.get('Status') or 'not running'}")
    docker_health = (state.get("Health") or {}).get("Status")
    if not docker_health:
        return fail("docker reports no health status for the container", "cannot-verify")
    if docker_health != "healthy":
        return fail(f"docker health {docker_health}")
    if health is None:
        return fail("health file unreadable")
    beat = _parse_time(health.get("last_heartbeat_at"))
    if beat is None or (now - beat).total_seconds() > HEARTBEAT_MAX_AGE_SECONDS:
        return fail("heartbeat stale")
    if health.get("status") != "ok":
        return fail(f"health {health.get('status')}")
    return Check(True, "healthy", arm, arm_state)


def arm_line(check: Check, state: dict[str, Any]) -> str:
    """Arm text for a message. A missing arm state names its cause, the last known state and the
    last healthy check from the alert state file."""
    if check.arm_state is not None:
        return check.arm
    known = state.get("last_known_arm")
    if known:
        last = f"last known: {known} at {state.get('last_known_arm_at')}"
    else:
        last = "no earlier arm state recorded"
    ok_at = state.get("last_ok_at")
    healthy = f"last healthy check: {ok_at}" if ok_at else "no healthy check recorded"
    return f"{check.arm}; {last}; {healthy}"


def post_message(url: str, channel: str, text: str) -> bool:
    body = json.dumps({"channel": channel, "text": text}).encode("utf-8")
    request = urllib.request.Request(
        url, data=body, method="POST", headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return 200 <= response.status < 300
    except OSError:
        return False


def load_state(path: Path) -> dict[str, Any]:
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {"consecutive_failures": 0, "alert_open": False}
    if not isinstance(data, dict):
        return {"consecutive_failures": 0, "alert_open": False}
    return data


def save_state(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".state.", dir=path.parent)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(data, handle, sort_keys=True)
    os.replace(temporary, path)


def step(
    previous: dict[str, Any],
    check: Check,
    now: datetime,
    post: Callable[[str], bool],
    threshold: int = FAILURE_THRESHOLD,
) -> dict[str, Any]:
    """Pure state transition. ``post`` returns True when Discord accepted it."""

    state = dict(previous)
    stamp = now.isoformat().replace("+00:00", "Z")
    # Built from the previous state, so "last known" and "last healthy check" are earlier values.
    arm = arm_line(check, previous)
    state["last_checked_at"] = stamp
    state["last_detail"] = check.detail
    state["arm"] = check.arm
    if check.arm_state is not None:
        state["last_known_arm"] = check.arm_state
        state["last_known_arm_at"] = stamp
    if check.ok:
        state["consecutive_failures"] = 0
        state["last_ok_at"] = stamp
        if state.get("alert_open"):
            text = (
                "✅ Nautilus node (QuantVPS) recovered: healthy, "
                f"arm state {arm}. Incident started {state.get('incident_started_at')}."
            )
            if post(text):
                state["alert_open"] = False
                state.pop("incident_started_at", None)
        return state
    failures = int(state.get("consecutive_failures") or 0) + 1
    state["consecutive_failures"] = failures
    if failures == 1:
        state["incident_started_at"] = stamp
    if failures >= threshold and not state.get("alert_open"):
        headline = "cannot be verified" if check.kind == "cannot-verify" else "is down"
        text = (
            f"⚠️ Nautilus node (QuantVPS) {headline}: {check.detail}; "
            f"{failures} failed checks in a row. Arm state: {arm}. "
            "Check: ssh quantvps docker ps -a --filter "
            "label=com.docker.compose.service=nautilus-trader"
        )
        if post(text):
            state["alert_open"] = True
    return state


def protection_check(health: dict[str, Any] | None) -> tuple[bool, str] | None:
    """-> (ok, detail) for the synthetic stops, or None when the health file cannot tell.

    Not ok when they are enabled and the node is disarmed (neither armed nor close-only), or when
    they did not start because the node was disarmed at start (detail "disarmed"; arm, then
    restart the node). The health file lists no positions, so any open position counts as
    unprotected.
    """
    if health is None:
        return None
    stops = health.get("synthetic_stops")
    if not isinstance(stops, dict):
        return None
    if stops.get("enabled") is not True:
        return True, "synthetic stops not enabled"
    arm = health.get("arm") if isinstance(health.get("arm"), dict) else {}
    state = arm.get("state") if isinstance(arm.get("state"), str) and arm.get("state") else "not reported"
    detail = arm.get("detail") if isinstance(arm.get("detail"), str) and arm.get("detail") else "no detail"
    disarmed = arm.get("armed") is not True and arm.get("close_only") is not True
    if disarmed:
        return False, f"synthetic stops enabled, node disarmed (arm state {state}, {detail})"
    if stops.get("detail") == "disarmed":
        return False, f"synthetic stops enabled but not started: the node was disarmed at start (arm state {state})"
    return True, f"synthetic stops enabled, node {state}"


PROTECTION_OWNER_STEP = (
    "Open positions, if any, have no synthetic stop. Owner step: arm the node in Vertex Mission control, "
    "then restart it so the stops start; or close the positions."
)


def protection_step(
    previous: dict[str, Any],
    ok: bool,
    detail: str,
    now: datetime,
    post: Callable[[str], bool],
    threshold: int = FAILURE_THRESHOLD,
) -> dict[str, Any]:
    """Pure state transition for the synthetic-stop alert: one alert per incident, one recovery."""
    state = dict(previous)
    stamp = now.isoformat().replace("+00:00", "Z")
    state["last_checked_at"] = stamp
    state["last_detail"] = detail
    if ok:
        state["consecutive_failures"] = 0
        if state.get("alert_open"):
            text = (
                f"✅ Nautilus node (QuantVPS) synthetic stops: {detail}. "
                f"Unprotected since {state.get('incident_started_at')}."
            )
            if post(text):
                state["alert_open"] = False
                state.pop("incident_started_at", None)
        return state
    failures = int(state.get("consecutive_failures") or 0) + 1
    state["consecutive_failures"] = failures
    if failures == 1:
        state["incident_started_at"] = stamp
    if failures >= threshold and not state.get("alert_open"):
        text = (
            f"⚠️ Nautilus node (QuantVPS) unprotected: {detail}; {failures} checks in a row since "
            f"{state.get('incident_started_at')}. {PROTECTION_OWNER_STEP}"
        )
        if post(text):
            state["alert_open"] = True
    return state


WATCHDOG_SERVICE = "watchdog"
GATEWAY_FAILURE_THRESHOLD = 5  # checks, one per minute
GATEWAY_CHECK_MAX_AGE_SECONDS = 180  # an older watchdog check means a stuck watchdog loop
# Runs inside the watchdog container; prints the watchdog's own ib_gateway check as JSON.
WATCHDOG_STATUS_PROBE = (
    "import json,os,urllib.request;"
    "p=os.getenv('WATCHDOG_HEALTH_PORT','8081');"
    "d=json.load(urllib.request.urlopen(f'http://127.0.0.1:{p}/status',timeout=10));"
    "print(json.dumps(d.get('checks',{}).get('ib_gateway')))"
)
PORTFOLIO_SERVICE = "vertex-portfolio"
# Written by ../../../portfolio/vertex_portfolio.py (SqliteModeStore, MODE_KEYS). ``downSince`` is the
# start of the current outage in epoch seconds; the row is absent while the monitor is live.
PORTFOLIO_STATE_DB = "/var/lib/vertex-portfolio/account-mode.sqlite"
LINK_FAILURE_THRESHOLD = 3  # checks in a row that find the IBKR connection lost
# A lost connection counts only after this time. It covers the IBKR night reset (112 s at most in
# December 2026) and, with the 3 checks, the monitor's reconnect after a gateway restart (320 s after the
# last failed handshake check when its first new session fails quickly).
LINK_GRACE_SECONDS = 240

# Kinds of a gateway result.
OK = "ok"
WAITING = "waiting"  # the monitor is down, but not long enough to decide: no counter changes
API = "api"  # the watchdog's socket or API handshake check failed
LINK = "link"  # the handshake passes, but IBKR sends no account data
UNVERIFIED = "unverified"  # the watchdog or the portfolio monitor cannot be read

NOT_REQUIRED = "not required by the watchdog"
GATEWAY_OWNER_STEP = (
    "Owner step: on Vertex Mission control, account card, use the IBKR 2FA request button, "
    "then approve the IBKR push on your phone."
)
LINK_OWNER_STEP = (
    'Owner step: on Vertex Mission control, account card, use "Send IBKR 2FA request" (it restarts the '
    "gateway), then approve the IBKR push on your phone."
)
WATCHDOG_CHECK = "ssh quantvps docker ps --filter label=com.docker.compose.service=watchdog"
PORTFOLIO_CHECK = "ssh quantvps journalctl -u vertex-portfolio -n 20"


@dataclass(frozen=True)
class GatewayResult:
    kind: str
    detail: str
    # LINK: start of the outage, from the portfolio monitor. UNVERIFIED: the command that shows why.
    since: str | None = None
    check: str = WATCHDOG_CHECK


def gateway_check(
    now: datetime, run: Callable[..., Any] = subprocess.run
) -> tuple[bool, str]:
    """-> (ok, detail) from the watchdog's ib_gateway check. A watchdog that cannot be read is
    not ok: the gateway state cannot be verified."""
    unreadable = (False, "cannot verify: watchdog status not readable")
    try:
        listed = run(
            [
                DOCKER,
                "ps",
                "-q",
                "--filter",
                f"label=com.docker.compose.project={COMPOSE_PROJECT}",
                "--filter",
                f"label=com.docker.compose.service={WATCHDOG_SERVICE}",
                "--filter",
                "label=com.docker.compose.oneoff=False",
            ],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        ids = [line for line in (listed.stdout or "").split() if line]
        if listed.returncode != 0 or len(ids) != 1:
            return unreadable
        probed = run(
            [DOCKER, "exec", ids[0], "python", "-c", WATCHDOG_STATUS_PROBE],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return unreadable
    if probed.returncode != 0:
        return unreadable
    try:
        check = json.loads(probed.stdout)
    except ValueError:
        return unreadable
    if not isinstance(check, dict):
        return unreadable
    detail = str(check.get("detail") or "no detail")
    if not check.get("required"):
        return True, f"{NOT_REQUIRED} ({detail})"
    checked = _parse_time(check.get("checked_at"))
    if checked is None or (now - checked).total_seconds() > GATEWAY_CHECK_MAX_AGE_SECONDS:
        return False, f"cannot verify: watchdog gateway check stale ({check.get('checked_at')})"
    return bool(check.get("ok")), detail


def _stamp(moment: datetime) -> str:
    return moment.isoformat(timespec="seconds").replace("+00:00", "Z")


def ibkr_link_check(
    now: datetime,
    api_failed_at: datetime | None,
    run: Callable[..., Any] = subprocess.run,
    db_path: str | None = None,
) -> GatewayResult:
    """Does IBKR send account data through the gateway? Read from the portfolio monitor.

    The first rule that matches decides: monitor not running, state not readable, account type
    mismatch (the monitor is then down for another reason), outage, live.
    """

    def unverified(cause: str) -> GatewayResult:
        return GatewayResult(UNVERIFIED, f"cannot verify the IBKR connection: {cause}", check=PORTFOLIO_CHECK)

    try:
        # Exit code 3 also means "activating", so only the printed word counts.
        answered = run(
            [SYSTEMCTL, "is-active", PORTFOLIO_SERVICE],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return unverified("systemctl not readable")
    service = (answered.stdout or "").strip() or "not readable"
    # The monitor restarts itself in a long outage, so "activating" is normal while it is down.
    if service not in ("active", "activating", "reloading"):
        return unverified(f"{PORTFOLIO_SERVICE} is {service}")
    try:
        db = sqlite3.connect(f"file:{db_path or PORTFOLIO_STATE_DB}?mode=ro", uri=True, timeout=2)
        try:
            rows = dict(db.execute("SELECT k, v FROM account_mode").fetchall())
        finally:
            db.close()
        down = datetime.fromtimestamp(float(rows["downSince"]), UTC) if "downSince" in rows else None
    except (sqlite3.Error, ValueError, OverflowError, OSError):
        return unverified(f"{PORTFOLIO_SERVICE} state not readable")
    if "mismatch" in rows:
        return unverified(f"{PORTFOLIO_SERVICE} reports the wrong account type")
    if down is None:
        if service != "active":
            return unverified(f"{PORTFOLIO_SERVICE} is {service}")
        return GatewayResult(OK, "portfolio_monitor_live")
    since = _stamp(down)
    # After a gateway restart the monitor needs time to reconnect.
    start = max(down, api_failed_at) if api_failed_at else down
    if (now - start).total_seconds() < LINK_GRACE_SECONDS:
        return GatewayResult(WAITING, f"no IBKR account data since {since}; waiting", since)
    return GatewayResult(LINK, f"no IBKR account data since {since}", since)


def gateway_result(
    now: datetime,
    previous: dict[str, Any],
    run: Callable[..., Any] = subprocess.run,
    db_path: str | None = None,
) -> GatewayResult:
    """The watchdog's gateway check and, when it passes, the IBKR connection behind the gateway."""
    ok, detail = gateway_check(now, run)
    if not ok:
        return GatewayResult(UNVERIFIED if detail.startswith("cannot verify") else API, detail)
    if detail.startswith(NOT_REQUIRED):
        return GatewayResult(OK, detail)
    link = ibkr_link_check(now, _parse_time(previous.get("api_failed_at")), run, db_path)
    return GatewayResult(link.kind, f"{detail}; {link.detail}", link.since, link.check)


def gateway_alert_text(result: GatewayResult, state: dict[str, Any]) -> str:
    failures = state["consecutive_failures"]
    since = state.get("incident_started_at")
    last_ok = state.get("last_ok_at") or "none recorded"
    if result.kind == LINK:
        return (
            f"⚠️ IBKR gateway (QuantVPS) lost its connection to IBKR: no account data since {result.since}, "
            f"although the gateway API still answers; {state['kind_failures']} failed checks in a row. "
            f"Source: the portfolio monitor ({PORTFOLIO_CHECK}). {LINK_OWNER_STEP}"
        )
    if result.kind == UNVERIFIED:
        return (
            f"⚠️ IBKR gateway API (QuantVPS) cannot be verified since {since}: {result.detail}; "
            f"{failures} failed checks since the last good check ({last_ok}). Check: {result.check}"
        )
    return (
        f"⚠️ IBKR gateway API (QuantVPS) not reachable since {since}: "
        f"{result.detail}; {failures} failed checks since the last good check ({last_ok}). "
        "Likely cause: an IBC restart (Sunday 17:00 UTC, daily 23:45 UTC) needs a full login; "
        f"IBKR requires one each week. {GATEWAY_OWNER_STEP}"
    )


def gateway_step(
    previous: dict[str, Any],
    result: GatewayResult,
    now: datetime,
    post: Callable[[str], bool],
) -> dict[str, Any]:
    """Pure state transition for the gateway alert: one alert per incident, one recovery.

    A lost IBKR connection needs LINK_FAILURE_THRESHOLD checks of the same outage; the other kinds need
    GATEWAY_FAILURE_THRESHOLD failed checks of any kind since the last good check. An incident that opened as "cannot be
    verified" gets one more message when the cause becomes definite.
    """
    state = dict(previous)
    stamp = now.isoformat().replace("+00:00", "Z")
    state["last_checked_at"] = stamp
    state["last_detail"] = result.detail
    if result.kind == WAITING:
        return state
    if result.kind == OK:
        state["consecutive_failures"] = 0
        state["kind_failures"] = 0
        state["last_ok_at"] = stamp
        if state.get("alert_open"):
            text = (
                f"✅ IBKR gateway API (QuantVPS) check passes again: {result.detail}. "
                f"Failing since {state.get('incident_started_at')}."
            )
            if post(text):
                state["alert_open"] = False
                state.pop("incident_started_at", None)
                state.pop("alert_kind", None)
        return state
    if result.kind == API:
        state["api_failed_at"] = stamp
    failures = int(state.get("consecutive_failures") or 0) + 1
    state["consecutive_failures"] = failures
    # A second outage that starts between two checks has a new start time and a new count.
    same = (state.get("failure_kind"), state.get("failure_since")) == (result.kind, result.since)
    kind_failures = (int(state.get("kind_failures") or 0) if same else 0) + 1
    state["failure_kind"] = result.kind
    state["failure_since"] = result.since
    state["kind_failures"] = kind_failures
    if failures == 1 and not state.get("alert_open"):
        state["incident_started_at"] = result.since or stamp
    if state.get("alert_open"):
        # Only an open "cannot be verified" alert can get a second, definite message.
        if state.get("alert_kind") != UNVERIFIED or result.kind == UNVERIFIED:
            return state
        failures = kind_failures
    due = (
        kind_failures >= LINK_FAILURE_THRESHOLD
        if result.kind == LINK
        else failures >= GATEWAY_FAILURE_THRESHOLD
    )
    if due and post(gateway_alert_text(result, state)):
        if result.kind == LINK and not state.get("alert_open"):
            state["incident_started_at"] = result.since  # earlier failures were another outage
        state["alert_open"] = True
        state["alert_kind"] = result.kind
    return state


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--health-file", default=DEFAULT_HEALTH_FILE)
    parser.add_argument("--state-file", default=DEFAULT_STATE_FILE)
    parser.add_argument("--post-url", default=DEFAULT_POST_URL)
    parser.add_argument("--channel", default=DEFAULT_CHANNEL)
    parser.add_argument("--dry-run", action="store_true", help="print, do not post")
    args = parser.parse_args(argv)

    now = datetime.now(UTC)
    health = read_health(Path(args.health_file))
    check = evaluate(docker_state(), health, now)

    def post(text: str) -> bool:
        if args.dry_run:
            print(f"would post to #{args.channel}: {text}")
            return True
        return post_message(args.post_url, args.channel, text)

    state_path = Path(args.state_file)
    state = step(load_state(state_path), check, now, post)
    protection = protection_check(health)
    if protection is not None:
        state["protection"] = protection_step(state.get("protection") or {}, *protection, now, post)
    if not args.dry_run:
        # Saved first, so a slow gateway probe cannot cost the Nautilus alert its state.
        save_state(state_path, state)
    previous = state.get("gateway") or {}
    try:
        gateway = gateway_result(now, previous, subprocess.run)
    except Exception as exc:  # noqa: BLE001 - never let the gateway check stop the run
        gateway = GatewayResult(UNVERIFIED, f"cannot verify: gateway check error {type(exc).__name__}")
    state["gateway"] = gateway_step(previous, gateway, now, post)
    if not args.dry_run:
        save_state(state_path, state)
    print(
        json.dumps(
            {
                "ok": check.ok,
                "detail": check.detail,
                "arm": check.arm,
                "consecutive_failures": state["consecutive_failures"],
                "alert_open": bool(state.get("alert_open")),
                # null while the result waits (see LINK_GRACE_SECONDS)
                "gateway_ok": None if gateway.kind == WAITING else gateway.kind == OK,
                "gateway_detail": gateway.detail,
                "gateway_alert_open": bool(state["gateway"].get("alert_open")),
                "protection_ok": None if protection is None else protection[0],
                "protection_alert_open": bool((state.get("protection") or {}).get("alert_open")),
            },
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
