"""The Nautilus health alert names each state it cannot decide (card vertex-status-b1-quantvps).

Owner rule 2026-11-11 (card vertex-no-unknown-status): a status shows a definite state, its cause,
since when, and the last known value. ``scripts/nautilus_health_alert.py`` posted "Arm state:
unknown" and "docker health unknown"; it now names the cause, the last known arm state and the
last healthy check from its state file. Standard library only; no Docker, no network.
"""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "runtime" / "scripts" / "nautilus_health_alert.py"
_spec = importlib.util.spec_from_file_location("nautilus_health_alert", SCRIPT)
assert _spec is not None and _spec.loader is not None
alert = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = alert  # dataclasses look the module up by name
_spec.loader.exec_module(alert)

# The portfolio monitor's own code writes the state file in these tests, so a change of its rows fails here.
_portfolio_spec = importlib.util.spec_from_file_location(
    "vertex_portfolio", HERE.parent / "portfolio" / "vertex_portfolio.py"
)
assert _portfolio_spec is not None and _portfolio_spec.loader is not None
portfolio = importlib.util.module_from_spec(_portfolio_spec)
sys.modules[_portfolio_spec.name] = portfolio
_portfolio_spec.loader.exec_module(portfolio)

NOW = datetime(2026, 11, 15, 12, 0, tzinfo=timezone.utc)
RUNNING = {"Running": True, "Status": "running", "Health": {"Status": "healthy"}}


def health(arm: object = None, *, beat: datetime = NOW, status: str = "ok") -> dict:
    data: dict = {"status": status, "last_heartbeat_at": beat.isoformat()}
    if arm is not None:
        data["arm"] = arm
    return data


def run_steps(checks, state=None):
    posts: list[str] = []
    state = state or {"consecutive_failures": 0, "alert_open": False}
    for i, check in enumerate(checks):
        state = alert.step(state, check, NOW + timedelta(minutes=i), lambda t: posts.append(t) or True)
    return state, posts


class ArmTextTests(unittest.TestCase):
    def test_unreadable_health_file_names_the_cause(self):
        check = alert.evaluate(RUNNING, None, NOW)
        self.assertEqual(check.arm, "not readable (health file unreadable)")
        self.assertIsNone(check.arm_state)

    def test_missing_arm_block_names_the_cause(self):
        check = alert.evaluate(RUNNING, health(), NOW)
        self.assertEqual(check.arm, "not reported by the node (no arm block in the health file)")
        self.assertIsNone(check.arm_state)

    def test_arm_block_without_state_names_the_cause(self):
        for arm in ({}, {"state": ""}, {"state": None}, {"state": 7}):
            check = alert.evaluate(RUNNING, health(arm), NOW)
            self.assertEqual(check.arm, "missing in the health file (arm block has no state)", arm)
            self.assertIsNone(check.arm_state)

    def test_reported_arm_state_is_kept(self):
        check = alert.evaluate(RUNNING, health({"state": "disarmed"}), NOW)
        self.assertTrue(check.ok)
        self.assertEqual((check.arm, check.arm_state), ("disarmed", "disarmed"))

    def test_no_text_says_unknown(self):
        for state, data in ((RUNNING, None), (RUNNING, health()), (RUNNING, health({})),
                            ({"Running": True, "Health": None}, health())):
            check = alert.evaluate(state, data, NOW)
            self.assertNotIn("unknown", check.arm + check.detail)


class DockerHealthTests(unittest.TestCase):
    def test_no_health_status_cannot_be_verified(self):
        for container in ({"Running": True}, {"Running": True, "Health": None}, {"Running": True, "Health": {}}):
            check = alert.evaluate(container, health({"state": "disarmed"}), NOW)
            self.assertFalse(check.ok)
            self.assertEqual(check.kind, "cannot-verify")
            self.assertEqual(check.detail, "docker reports no health status for the container")

    def test_docker_answers_are_named(self):
        cases = {None: ("down", "container missing (docker lists no nautilus-trader container)"),
                 alert.DOCKER_UNREADABLE: ("cannot-verify", "docker not readable (docker ps or inspect failed)"),
                 alert.DOCKER_AMBIGUOUS: ("cannot-verify", "more than one nautilus-trader container")}
        for state, expected in cases.items():
            check = alert.evaluate(state, health({"state": "disarmed"}), NOW)
            self.assertEqual((check.kind, check.detail), expected, state)

    def test_unhealthy_stays_down(self):
        check = alert.evaluate({"Running": True, "Health": {"Status": "unhealthy"}}, health({"state": "armed"}), NOW)
        self.assertEqual((check.kind, check.detail), ("down", "docker health unhealthy"))

    def test_cannot_verify_alert_headline(self):
        check = alert.evaluate({"Running": True}, health({"state": "disarmed"}), NOW)
        _state, posts = run_steps([check] * 3)
        self.assertEqual(len(posts), 1)
        self.assertIn("(QuantVPS) cannot be verified: docker reports no health status for the container;", posts[0])
        self.assertIn("Arm state: disarmed.", posts[0])

    def test_down_alert_headline_is_unchanged(self):
        check = alert.evaluate(None, health({"state": "disarmed"}), NOW)
        _state, posts = run_steps([check] * 3)
        self.assertIn("(QuantVPS) is down: container missing (docker lists no nautilus-trader container); "
                      "3 failed checks in a row.", posts[0])


class FakeRun:
    """Answers docker ps, then docker inspect, from a list of (returncode, stdout) or an exception."""

    def __init__(self, *replies):
        self.replies = list(replies)

    def __call__(self, argv, **kwargs):
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        code, out = reply
        return type("Done", (), {"returncode": code, "stdout": out})()


class DockerStateTests(unittest.TestCase):
    def test_answers(self):
        cid = "a" * 12
        self.assertIsNone(alert.docker_state(FakeRun((0, ""))))
        self.assertEqual(alert.docker_state(FakeRun((1, ""))), alert.DOCKER_UNREADABLE)
        self.assertEqual(alert.docker_state(FakeRun((0, cid + "\n" + "b" * 12))), alert.DOCKER_AMBIGUOUS)
        self.assertEqual(alert.docker_state(FakeRun((0, cid), (1, ""))), alert.DOCKER_UNREADABLE)
        self.assertEqual(alert.docker_state(FakeRun((0, cid), (0, "not json"))), alert.DOCKER_UNREADABLE)
        self.assertEqual(alert.docker_state(FakeRun((0, cid), (0, "[]"))), alert.DOCKER_UNREADABLE)
        self.assertEqual(alert.docker_state(FakeRun(OSError("no docker"))), alert.DOCKER_UNREADABLE)
        self.assertEqual(alert.docker_state(FakeRun((0, cid), (0, '{"Running": true}'))), {"Running": True})


class LastKnownTests(unittest.TestCase):
    def test_down_message_without_history(self):
        check = alert.evaluate(None, None, NOW)
        _state, posts = run_steps([check] * 3)
        self.assertIn(
            "Arm state: not readable (health file unreadable); no earlier arm state recorded; "
            "no healthy check recorded.",
            posts[0],
        )

    def test_down_message_names_last_known_arm_and_last_healthy_check(self):
        good = alert.evaluate(RUNNING, health({"state": "disarmed"}), NOW)
        bad = alert.evaluate(None, None, NOW)
        state, posts = run_steps([good, bad, bad, bad])
        self.assertEqual(state["last_known_arm"], "disarmed")
        self.assertEqual(state["last_known_arm_at"], "2026-11-15T12:00:00Z")
        self.assertIn(
            "Arm state: not readable (health file unreadable); last known: disarmed at 2026-11-15T12:00:00Z; "
            "last healthy check: 2026-11-15T12:00:00Z.",
            posts[0],
        )

    def test_indefinite_arm_does_not_overwrite_last_known(self):
        good = alert.evaluate(RUNNING, health({"state": "armed"}), NOW)
        bad = alert.evaluate(RUNNING, health(), NOW)  # healthy, but no arm block
        state, _posts = run_steps([good, bad, bad])
        self.assertEqual(state["last_known_arm"], "armed")
        self.assertEqual(state["arm"], "not reported by the node (no arm block in the health file)")

    def test_recovered_message_uses_the_arm_text(self):
        bad = alert.evaluate(None, health({"state": "disarmed"}), NOW)
        good = alert.evaluate(RUNNING, health({"state": "disarmed"}), NOW)
        state, posts = run_steps([bad, bad, bad, good])
        self.assertEqual(len(posts), 2)
        self.assertIn("recovered: healthy, arm state disarmed.", posts[1])
        self.assertFalse(state["alert_open"])

    def test_recovered_without_arm_names_the_cause(self):
        bad = alert.evaluate(None, None, NOW)
        good = alert.evaluate(RUNNING, health(), NOW)
        _state, posts = run_steps([bad, bad, bad, good])
        self.assertIn(
            "recovered: healthy, arm state not reported by the node (no arm block in the health file); "
            "no earlier arm state recorded; no healthy check recorded.",
            posts[1],
        )


def api(detail: str):
    return alert.GatewayResult(alert.API, detail)


class GatewayCheckTests(unittest.TestCase):
    """Card ibkr-drop-1845: the Sunday IBC auto-restart left the gateway logged out for hours and
    nobody was told. The watchdog saw it; this alert reads the watchdog's ib_gateway check."""

    def test_reads_the_watchdog_check(self):
        bad = '{"ok": false, "required": true, "checked_at": "2026-11-15T11:59:30Z", "detail": "RuntimeError: ibapi handshake timeout"}'
        self.assertEqual(
            (False, "RuntimeError: ibapi handshake timeout"),
            alert.gateway_check(NOW, FakeRun((0, "abc\n"), (0, bad))),
        )
        good = '{"ok": true, "required": true, "checked_at": "2026-11-15T11:59:30Z", "detail": "socket_open; ibapi_connected"}'
        self.assertEqual(
            (True, "socket_open; ibapi_connected"), alert.gateway_check(NOW, FakeRun((0, "abc"), (0, good)))
        )

    def test_stale_watchdog_check_cannot_verify(self):
        old = '{"ok": true, "required": true, "checked_at": "2026-11-15T11:50:00Z"}'
        ok, detail = alert.gateway_check(NOW, FakeRun((0, "a"), (0, old)))
        self.assertFalse(ok)
        self.assertIn("stale", detail)

    def test_not_required_is_ok(self):
        ok, detail = alert.gateway_check(NOW, FakeRun((0, "a"), (0, '{"ok": false, "required": false}')))
        self.assertTrue(ok)
        self.assertIn("not required", detail)

    def test_unreadable_watchdog_is_not_ok(self):
        cases = [
            FakeRun((1, "")),
            FakeRun((0, "")),
            FakeRun((0, "a b")),
            FakeRun(OSError("no docker")),
            FakeRun((0, "a"), (1, "")),
            FakeRun((0, "a"), (0, "not json")),
            FakeRun((0, "a"), (0, "null")),
        ]
        for run in cases:
            self.assertEqual((False, "cannot verify: watchdog status not readable"), alert.gateway_check(NOW, run))

    def test_one_alert_after_five_failures_then_one_recovery(self):
        posts: list[str] = []

        def accept(text: str) -> bool:
            posts.append(text)
            return True

        state: dict = {"last_ok_at": "2026-11-15T11:50:00Z"}
        for minute in range(8):
            now = NOW + timedelta(minutes=minute)
            state = alert.gateway_step(state, api("ibapi handshake timeout"), now, accept)
        self.assertEqual(1, len(posts))
        self.assertIn("not reachable since 2026-11-15T12:00:00Z", posts[0])
        self.assertIn("5 failed checks", posts[0])
        self.assertIn("IBKR 2FA request button", posts[0])
        state = alert.gateway_step(state, alert.GatewayResult(alert.OK, "ok"), NOW + timedelta(minutes=9), accept)
        self.assertEqual(2, len(posts))
        self.assertIn("passes again: ok. Failing since 2026-11-15T12:00:00Z", posts[1])
        self.assertFalse(state["alert_open"])

    def test_cannot_verify_has_no_2fa_step(self):
        posts: list[str] = []

        def accept(text: str) -> bool:
            posts.append(text)
            return True

        detail = "cannot verify: watchdog status not readable"
        result = alert.GatewayResult(alert.UNVERIFIED, detail)
        state = alert.gateway_step({"consecutive_failures": 4}, result, NOW, accept)
        self.assertTrue(state["alert_open"])
        self.assertIn("cannot be verified", posts[0])
        self.assertNotIn("2FA", posts[0])

    def test_failed_post_is_retried(self):
        state = alert.gateway_step({"consecutive_failures": 4}, api("x"), NOW, lambda t: False)
        self.assertFalse(state.get("alert_open"))
        sent: list[str] = []

        def post(text: str) -> bool:
            sent.append(text)
            return True

        state = alert.gateway_step(state, api("x"), NOW, post)
        self.assertTrue(state["alert_open"])
        self.assertEqual(1, len(sent))


class Host:
    """QuantVPS for the gateway check: the watchdog, the portfolio monitor's unit and its state file.

    ``api_down`` and ``data_down`` are (start, end) outages in seconds from ``base``.
    """

    def __init__(self, folder: str, base: datetime, api_down=(), data_down=()):
        self.base, self.api_down, self.data_down = base, api_down, data_down
        self.db = str(Path(folder) / "account-mode.sqlite")
        self.service = "active"
        self.now = base
        store = portfolio.SqliteModeStore(self.db)
        self.tracker = portfolio.ModeTracker(configured="live", store=store, clock=lambda: self.now.timestamp())
        self.tracker.set_live(True)
        self.posts: list[tuple[int, str]] = []

    def run(self, argv, **kwargs):
        code, out = 0, "abc\n"
        if argv[0] == alert.SYSTEMCTL:
            assert argv[1:] == ["is-active", "vertex-portfolio"], argv  # the script never changes a unit
            code, out = (0 if self.service == "active" else 3), self.service + "\n"
        elif argv[1] != "ps":
            assert argv[1] == "exec", argv
            ok = not self._in(self.api_down)
            detail = "socket_open; ibapi_connected" if ok else "RuntimeError: ibapi handshake timeout"
            out = json.dumps({"ok": ok, "required": True, "checked_at": self.now.isoformat(), "detail": detail})
        return type("Done", (), {"returncode": code, "stdout": out})()

    def _in(self, spans) -> bool:
        at = (self.now - self.base).total_seconds()
        return any(start <= at < end for start, end in spans)

    def replay(self, seconds: int, offset: int = 0, state: dict | None = None) -> dict:
        """One check per minute, the first ``offset`` seconds after ``base``. The monitor sees every second."""
        state = state or {}
        for at in range(seconds):
            self.now = self.base + timedelta(seconds=at)
            down = self._in(self.data_down)
            if down != (self.tracker.live_since is None):
                self.tracker.set_live(not down)
            if at % 60 == offset:
                result = alert.gateway_result(self.now, state, self.run, self.db)
                state = alert.gateway_step(state, result, self.now, lambda t, at=at: self.posts.append((at, t)) or True)
        return state


class LostIbkrTests(unittest.TestCase):
    """Card vertex-gateway-alert-lost-ibkr: the gateway answers the handshake without IBKR."""

    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name

    def host(self, **outages) -> Host:
        return Host(tempfile.mkdtemp(dir=self.folder), NOW, **outages)

    def test_main_alerts_when_the_handshake_passes_without_ibkr(self):
        # 2026-12-30: socket open, handshake passes, IBKR connection lost. The old script stayed green.
        now = datetime.now(timezone.utc)
        host = Host(self.folder, now)
        host.now = now - timedelta(minutes=10)
        host.tracker.set_live(False)
        posts: list[str] = []
        out: list[str] = []
        with (
            mock.patch.object(alert, "docker_state", return_value=RUNNING),
            mock.patch.object(alert, "read_health", return_value=health("disarmed", beat=now)),
            mock.patch.object(alert, "gateway_check", return_value=(True, "socket_open; ibapi_connected")),
            mock.patch.object(alert, "PORTFOLIO_STATE_DB", host.db, create=True),
            mock.patch.object(alert.subprocess, "run", host.run),
            mock.patch.object(alert, "post_message", side_effect=lambda u, c, text: posts.append(text) or True),
            mock.patch("builtins.print", side_effect=out.append),
        ):
            for _ in range(4):
                alert.main(["--state-file", str(Path(self.folder) / "state.json"), "--health-file", "x"])
        self.assertEqual(1, len(posts))
        self.assertIn("lost its connection to IBKR", posts[0])
        self.assertIs(False, json.loads(out[-1])["gateway_ok"])

    def test_replay_of_2026_12_30(self):
        # Seconds after 13:15:38 UTC: the 2FA restart broke the API from 14:32:28 to 14:46:00.
        for offset in range(0, 60, 5):
            host = self.host(data_down=[(0, 5493)], api_down=[(4610, 5422)])
            state = host.replay(6000, offset)
            self.assertEqual(2, len(host.posts), host.posts)
            (at, lost), (_, back) = host.posts
            self.assertTrue(360 <= at < 420, at)
            self.assertIn("lost its connection to IBKR: no account data since 2026-11-15T12:00:00Z", lost)
            self.assertIn("3 failed checks in a row", lost)
            self.assertIn("Send IBKR 2FA request", lost)
            self.assertIn("vertex-portfolio", lost)
            self.assertIn("passes again", back)
            self.assertIn("Failing since 2026-11-15T12:00:00Z", back)
            self.assertFalse(state["alert_open"])

    def test_loss_that_ends_without_a_restart(self):
        host = self.host(data_down=[(0, 1522)])  # 2026-12-30 23:19:53 to 23:45:15 UTC
        host.replay(2400)
        self.assertEqual(["⚠", "✅"], [text[0] for _, text in host.posts])

    def test_short_outages_send_nothing(self):
        cases = {
            "night reset": {"data_down": [(0, 112)]},
            "daily gateway restart": {"data_down": [(0, 32)], "api_down": [(0, 20)]},
            "4 minute restart, first new session fails": {"data_down": [(0, 500)], "api_down": [(0, 240)]},
        }
        for name, outages in cases.items():
            for offset in range(0, 60, 4):
                host = self.host(**outages)
                host.replay(900, offset)
                self.assertEqual([], host.posts, (name, offset))

    def test_grace_boundary_and_waiting_keeps_the_counters(self):
        host = self.host()
        host.tracker.set_live(False)
        state = {"consecutive_failures": 2, "kind_failures": 2, "failure_kind": alert.API}
        host.now = NOW + timedelta(seconds=239)
        waiting = alert.gateway_result(host.now, state, host.run, host.db)
        self.assertEqual(alert.WAITING, waiting.kind)
        after = alert.gateway_step(state, waiting, NOW, lambda t: self.fail(t))
        self.assertEqual((2, 2), (after["consecutive_failures"], after["kind_failures"]))
        host.now = NOW + timedelta(seconds=240)
        lost = alert.gateway_result(host.now, state, host.run, host.db)
        self.assertEqual(alert.LINK, lost.kind)

    def test_monitor_states(self):
        def result(service="active", live=True, mode="live", db=None):
            host = self.host()
            host.service = service
            host.tracker.observe(mode)
            host.tracker.set_live(live and not host.tracker.mismatch)
            now = NOW + timedelta(minutes=10)
            return alert.ibkr_link_check(now, None, host.run, db or host.db)

        self.assertEqual((alert.OK, "portfolio_monitor_live"), (result().kind, result().detail))
        self.assertEqual(alert.LINK, result(live=False).kind)
        self.assertEqual(alert.LINK, result("activating", live=False).kind)
        cases = [
            (result("activating"), "vertex-portfolio is activating"),
            (result("inactive", live=False), "vertex-portfolio is inactive"),
            (result(mode="paper"), "wrong account type"),
            (result(db=self.folder + "/missing.sqlite"), "state not readable"),
        ]
        for got, text in cases:
            self.assertEqual(alert.UNVERIFIED, got.kind, text)
            self.assertIn(text, got.detail)
        self.assertFalse(Path(self.folder, "missing.sqlite").exists())  # the check never creates the file
        host = self.host()
        with mock.patch.object(alert.sqlite3, "connect", side_effect=alert.sqlite3.Error) as connect:
            alert.ibkr_link_check(NOW, None, host.run, host.db)
        self.assertTrue(connect.call_args.args[0].endswith("?mode=ro"))

    def test_a_second_outage_between_two_checks_starts_a_new_count(self):
        # The monitor is live again from 310 to 350 s, between two checks. Each outage has 2 failed checks.
        host = self.host(data_down=[(0, 310), (350, 690)])
        host.replay(900)
        self.assertEqual([], host.posts)
        host = self.host(data_down=[(0, 310), (350, 1200)])  # the second outage lasts: it has its own start
        host.replay(1500)
        self.assertEqual(2, len(host.posts))
        for _, text in host.posts:
            self.assertIn("since 2026-11-15T12:05:50Z", text)

    def test_open_alert_of_the_old_script_gets_one_recovery(self):
        old = {"alert_open": True, "consecutive_failures": 9, "incident_started_at": "2026-11-15T11:00:00Z"}
        host = self.host()
        state = host.replay(180, state=old)
        self.assertEqual(1, len(host.posts))
        self.assertIn("Failing since 2026-11-15T11:00:00Z", host.posts[0][1])
        self.assertFalse(state["alert_open"])

    def test_bad_outage_time_and_missing_systemctl_cannot_verify(self):
        host = self.host()
        for value in ("soon", "nan", "1e99"):
            portfolio.SqliteModeStore(host.db).save("downSince", value)
            self.assertEqual(alert.UNVERIFIED, alert.ibkr_link_check(NOW, None, host.run, host.db).kind, value)
        broken = mock.Mock(side_effect=OSError("no systemctl"))
        self.assertEqual(alert.UNVERIFIED, alert.ibkr_link_check(NOW, None, broken, host.db).kind)

    def test_not_required_gateway_skips_the_monitor(self):
        run = FakeRun((0, "a"), (0, '{"ok": false, "required": false, "detail": "phase01"}'))
        self.assertEqual(alert.OK, alert.gateway_result(NOW, {}, run, "/missing").kind)

    def test_stopped_monitor_names_its_own_check_and_does_not_hide_a_gateway_failure(self):
        host = self.host(api_down=[(1200, 2400)])
        host.service = "inactive"
        host.replay(2400)
        self.assertEqual(2, len(host.posts), host.posts)
        (first, unverified), (second, down) = host.posts
        self.assertEqual(240, first)
        self.assertIn("vertex-portfolio is inactive", unverified)
        self.assertIn("journalctl -u vertex-portfolio", unverified)
        self.assertNotIn("2FA", unverified)
        self.assertEqual(1200 + 240, second)
        self.assertIn("not reachable", down)

    def test_failed_post_of_a_lost_connection_is_retried(self):
        lost = alert.GatewayResult(alert.LINK, "x", "2026-11-15T12:00:00Z")
        state: dict = {}
        for _ in range(3):
            state = alert.gateway_step(state, lost, NOW, lambda t: False)
        self.assertFalse(state.get("alert_open"))
        posts: list[str] = []
        state = alert.gateway_step(state, lost, NOW, lambda t: posts.append(t) or True)
        self.assertTrue(state["alert_open"])
        self.assertEqual(1, len(posts))


def stops_health(enabled: bool, arm: dict | None, detail: str = "armed") -> dict:
    data = health(arm)
    data["synthetic_stops"] = {"enabled": enabled, "required": False, "armed": False, "detail": detail}
    return data


DISARMED = {"armed": False, "state": "disarmed", "detail": "no_arm_record", "close_only": False}
ARMED = {"armed": True, "state": "armed", "detail": "armed", "close_only": False}
CLOSE_ONLY = {"armed": False, "state": "disarmed", "detail": "arm_record_expired", "close_only": True}


class ProtectionTests(unittest.TestCase):
    """Synthetic stops enabled and the node disarmed: health stays ok, this alert fires."""

    def test_check(self):
        self.assertIsNone(alert.protection_check(None))
        self.assertIsNone(alert.protection_check(health(DISARMED)))
        self.assertEqual(alert.protection_check(stops_health(False, DISARMED, "disabled")),
                         (True, "synthetic stops not enabled"))
        ok, detail = alert.protection_check(stops_health(True, DISARMED, "disarmed"))
        self.assertFalse(ok)
        self.assertEqual(detail, "synthetic stops enabled, node disarmed (arm state disarmed, no_arm_record)")
        ok, detail = alert.protection_check(stops_health(True, None, "disarmed"))
        self.assertFalse(ok)
        self.assertIn("arm state not reported, no detail", detail)
        ok, detail = alert.protection_check(stops_health(True, ARMED, "disarmed"))
        self.assertFalse(ok)
        self.assertIn("disarmed at start", detail)
        self.assertEqual(alert.protection_check(stops_health(True, ARMED)), (True, "synthetic stops enabled, node armed"))
        self.assertTrue(alert.protection_check(stops_health(True, CLOSE_ONLY))[0])

    def test_disarmed_node_is_healthy(self):
        check = alert.evaluate(RUNNING, stops_health(True, DISARMED, "disarmed"), NOW)
        self.assertTrue(check.ok)

    def test_one_alert_after_three_checks_then_one_recovery(self):
        posts: list[str] = []
        state: dict = {}
        for i in range(4):
            state = alert.protection_step(state, False, "synthetic stops enabled, node disarmed (x)",
                                          NOW + timedelta(minutes=i), lambda t: posts.append(t) or True)
        self.assertEqual(len(posts), 1)
        self.assertTrue(posts[0].startswith("⚠️ Nautilus node (QuantVPS) unprotected: synthetic stops enabled"))
        self.assertIn("3 checks in a row", posts[0])
        self.assertIn("Open positions, if any, have no synthetic stop.", posts[0])
        self.assertTrue(state["alert_open"])
        state = alert.protection_step(state, True, "synthetic stops enabled, node armed", NOW, lambda t: posts.append(t) or True)
        self.assertEqual(len(posts), 2)
        self.assertTrue(posts[1].startswith("✅ Nautilus node (QuantVPS) synthetic stops: synthetic stops enabled, node armed."))
        self.assertFalse(state["alert_open"])
        self.assertNotIn("incident_started_at", state)

    def test_failed_post_is_retried(self):
        state: dict = {}
        for _ in range(3):
            state = alert.protection_step(state, False, "x", NOW, lambda _t: False)
        self.assertFalse(state.get("alert_open"))
        state = alert.protection_step(state, False, "x", NOW, lambda _t: True)
        self.assertTrue(state["alert_open"])

    def test_main_alerts_for_enabled_and_disarmed(self):
        posted: list[str] = []
        fresh = stops_health(True, DISARMED, "disarmed")
        fresh["last_heartbeat_at"] = datetime.now(timezone.utc).isoformat()
        with tempfile.TemporaryDirectory() as tmp:
            state_file = Path(tmp) / "state.json"
            out: list[str] = []
            for _ in range(3):
                with (
                    mock.patch.object(alert, "docker_state", return_value=RUNNING),
                    mock.patch.object(alert, "read_health", return_value=fresh),
                    mock.patch.object(alert, "gateway_result", return_value=alert.GatewayResult(alert.OK, "ok")),
                    mock.patch.object(alert, "post_message", side_effect=lambda _u, _c, t: posted.append(t) or True),
                    mock.patch("builtins.print", side_effect=out.append),
                ):
                    self.assertEqual(0, alert.main(["--state-file", str(state_file), "--health-file", "x"]))
            saved = json.loads(state_file.read_text())
            self.assertEqual(0, saved["consecutive_failures"])
            self.assertTrue(saved["protection"]["alert_open"])
            self.assertEqual(len(posted), 1)
            self.assertIn("unprotected", posted[0])
            last = json.loads(out[-1])
            self.assertTrue(last["ok"])
            self.assertFalse(last["protection_ok"])
            self.assertTrue(last["protection_alert_open"])


class MainTests(unittest.TestCase):
    def test_gateway_error_keeps_the_nautilus_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_file = Path(tmp) / "state.json"
            for fake in (mock.Mock(side_effect=RuntimeError("boom")), mock.Mock(return_value=(False, "cannot verify: x"))):
                with (
                    mock.patch.object(alert, "docker_state", return_value=RUNNING),
                    mock.patch.object(alert, "read_health", return_value=health("disarmed", beat=datetime.now(timezone.utc))),
                    mock.patch.object(alert, "gateway_check", fake),
                    mock.patch.object(alert, "post_message", return_value=True),
                    mock.patch("builtins.print"),
                ):
                    self.assertEqual(0, alert.main(["--state-file", str(state_file), "--health-file", "x"]))
            saved = json.loads(state_file.read_text())
            self.assertEqual(0, saved["consecutive_failures"])
            self.assertIn("last_ok_at", saved)
            self.assertEqual(2, saved["gateway"]["consecutive_failures"])
            self.assertTrue(saved["gateway"]["last_detail"].startswith("cannot verify"))


if __name__ == "__main__":
    unittest.main()
