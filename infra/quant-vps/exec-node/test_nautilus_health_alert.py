"""The Nautilus health alert names each state it cannot decide (card vertex-status-b1-quantvps).

Owner rule 2026-11-11 (card vertex-no-unknown-status): a status shows a definite state, its cause,
since when, and the last known value. ``scripts/nautilus_health_alert.py`` posted "Arm state:
unknown" and "docker health unknown"; it now names the cause, the last known arm state and the
last healthy check from its state file. Standard library only; no Docker, no network.
"""

from __future__ import annotations

import importlib.util
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "runtime" / "scripts" / "nautilus_health_alert.py"
_spec = importlib.util.spec_from_file_location("nautilus_health_alert", SCRIPT)
assert _spec is not None and _spec.loader is not None
alert = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = alert  # dataclasses look the module up by name
_spec.loader.exec_module(alert)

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
            state = alert.gateway_step(state, False, "ibapi handshake timeout", now, accept)
        self.assertEqual(1, len(posts))
        self.assertIn("not reachable since 2026-11-15T12:00:00Z", posts[0])
        self.assertIn("5 failed checks", posts[0])
        self.assertIn("IBKR 2FA request button", posts[0])
        state = alert.gateway_step(state, True, "ok", NOW + timedelta(minutes=9), accept)
        self.assertEqual(2, len(posts))
        self.assertIn("passes again: ok. Failing since 2026-11-15T12:00:00Z", posts[1])
        self.assertFalse(state["alert_open"])

    def test_cannot_verify_has_no_2fa_step(self):
        posts: list[str] = []

        def accept(text: str) -> bool:
            posts.append(text)
            return True

        detail = "cannot verify: watchdog status not readable"
        state = alert.gateway_step({"consecutive_failures": 4}, False, detail, NOW, accept)
        self.assertTrue(state["alert_open"])
        self.assertIn("cannot be verified", posts[0])
        self.assertNotIn("2FA", posts[0])

    def test_failed_post_is_retried(self):
        state = alert.gateway_step({"consecutive_failures": 4}, False, "x", NOW, lambda t: False)
        self.assertFalse(state.get("alert_open"))
        sent: list[str] = []

        def post(text: str) -> bool:
            sent.append(text)
            return True

        state = alert.gateway_step(state, False, "x", NOW, post)
        self.assertTrue(state["alert_open"])
        self.assertEqual(1, len(sent))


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
        import json
        import tempfile
        from unittest import mock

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
                    mock.patch.object(alert, "gateway_check", return_value=(True, "ok")),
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
        import json
        import tempfile
        from unittest import mock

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
