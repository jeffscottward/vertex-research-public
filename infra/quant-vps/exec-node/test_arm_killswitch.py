"""Kill switch and the signed arm record: the watchdog void mark.

While the kill switch exists, the watchdog raises its void mark to now, so
removing the kill switch never re-arms the node: every arm record issued so
far stays void. The watchdog never reads or deletes an arm record. The gate
side (node void mark, signature, lifetime) is tested in test_arm_record.py.
"""

from __future__ import annotations

import dataclasses
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "runtime"))
from watchdog import arm_record_common as common  # noqa: E402
from watchdog import watchdog as wd  # noqa: E402

T0 = 1_900_000_000


class WatchdogKillSwitchTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.kill = self.tmp / "data" / "KILL_SWITCH"
        self.kill.parent.mkdir(parents=True)
        self.mark = self.tmp / "arm-state" / "watchdog" / "VOID_BEFORE"
        self.mark.parent.mkdir(parents=True)
        self.now = [float(T0)]
        self.config = wd.WatchdogConfig(
            kill_switch_path=self.kill, arm_void_mark_path=self.mark, log_dir=self.tmp / "logs"
        )
        self.service = wd.WatchdogService(self.config, wall_clock=lambda: self.now[0])

    def read_mark(self) -> int | None:
        value, readable = common.read_void_mark(self.mark, int(self.now[0]))
        self.assertTrue(readable)
        return value

    def events(self) -> list[dict]:
        log = self.tmp / "logs" / "watchdog.log"
        if not log.exists():
            return []
        return [json.loads(line) for line in log.read_text().splitlines()]

    def cycle(self) -> None:
        with mock.patch("builtins.print"):
            self.service.advance_arm_void_mark_on_kill_switch()

    def test_watchdog_advances_void_mark_while_kill_switch_exists(self) -> None:
        self.kill.write_text("reason=test\n")
        self.cycle()
        self.assertEqual(self.read_mark(), T0)
        self.now[0] += 30
        self.cycle()
        self.assertEqual(self.read_mark(), T0 + 30)
        self.assertEqual(self.mark.read_text(), common.format_utc(T0 + 30) + "\n")

    def test_watchdog_writes_nothing_without_kill_switch(self) -> None:
        self.cycle()
        self.assertFalse(self.mark.exists())
        self.assertEqual(self.events(), [])

    def test_watchdog_mark_never_moves_back(self) -> None:
        self.mark.write_text(common.format_utc(T0 + 1) + "\n")
        self.kill.write_text("x\n")
        self.cycle()
        self.assertEqual(self.read_mark(), T0 + 1)

    def test_watchdog_mark_time_is_taken_before_kill_switch_check(self) -> None:
        calls: list[str] = []
        real_present = wd.kill_switch_present

        def clock() -> float:
            calls.append("clock")
            return float(T0)

        def present(path):
            calls.append("kill")
            return real_present(path)

        self.service.wall_clock = clock
        self.kill.write_text("x\n")
        with mock.patch.object(wd, "kill_switch_present", side_effect=present):
            self.cycle()
        self.assertEqual(calls[:2], ["clock", "kill"])
        self.assertEqual(self.read_mark(), T0)

    def test_watchdog_overwrites_unparseable_own_mark_and_keeps_a_later_one(self) -> None:
        self.mark.write_text("garbage\n")
        self.kill.write_text("x\n")
        self.cycle()
        self.assertEqual(self.read_mark(), T0)
        later = common.format_utc(T0 + 3600) + "\n"  # written before the clock stepped back
        self.mark.write_text(later)
        self.cycle()
        self.assertEqual(self.mark.read_text(), later)

    def test_watchdog_logs_once_per_kill_switch_episode(self) -> None:
        self.kill.write_text("x\n")
        for _ in range(3):
            self.now[0] += 1
            self.cycle()
        self.kill.unlink()
        self.cycle()
        self.kill.write_text("x\n")
        self.now[0] += 1
        self.cycle()
        advanced = [e for e in self.events() if e["event"] == "arm_void_mark_advanced"]
        self.assertEqual(len(advanced), 2)
        with mock.patch.object(wd, "raise_void_mark", side_effect=OSError("void mark lock busy")):
            self.cycle()
        self.assertEqual(self.events()[-1]["event"], "arm_void_mark_write_failed")

    def test_watchdog_never_touches_an_arm_record(self) -> None:
        armed = self.tmp / "arm" / "ARMED"
        armed.parent.mkdir()
        armed.write_text("{}\n")
        legacy = self.tmp / "data" / "nautilus" / "ARMED"
        legacy.parent.mkdir()
        legacy.write_text("{}\n")
        self.kill.write_text("x\n")
        self.cycle()
        self.assertTrue(armed.exists())
        self.assertTrue(legacy.exists())
        source = (HERE / "runtime" / "watchdog" / "watchdog.py").read_text()
        self.assertNotIn("ARMED", source)
        self.assertNotIn("nautilus_armed_path", source)

    def test_void_mark_path_comes_from_env(self) -> None:
        config = wd.WatchdogConfig.from_env(
            {"NAUTILUS_ARM_WATCHDOG_VOID_PATH": "/app/arm-state/watchdog/VOID_BEFORE"}
        )
        self.assertEqual(config.arm_void_mark_path, Path("/app/arm-state/watchdog/VOID_BEFORE"))
        self.assertEqual(
            wd.WatchdogConfig.from_env({}).arm_void_mark_path, Path("./arm-state/watchdog/VOID_BEFORE")
        )

    def test_created_kill_switch_is_followed_by_mark_in_same_cycle(self) -> None:
        config = dataclasses.replace(
            self.config, create_kill_switch_on_critical=True, kill_switch_failure_threshold=1
        )
        service = wd.WatchdogService(config, wall_clock=lambda: float(T0))
        failing = wd.CheckResult(name="redis", ok=False, required=True, detail="down")
        with mock.patch.object(service, "check_redis", return_value=failing), mock.patch.object(
            service, "check_postgres", return_value=wd.CheckResult(name="postgres", ok=True, detail="ok")
        ), mock.patch.object(
            service, "check_nautilus_health", return_value=wd.CheckResult(name="nautilus_health", ok=True, detail="ok")
        ), mock.patch.object(service, "check_container_states", return_value=[]), mock.patch.object(
            service, "check_ib_gateway", return_value=wd.CheckResult(name="ib_gateway", ok=True, detail="ok")
        ), mock.patch.object(
            service, "push_uptime_kuma", return_value=wd.CheckResult(name="uptime_kuma", ok=True, detail="ok")
        ), mock.patch("builtins.print"):
            service.run_check_cycle()
        self.assertTrue(self.kill.exists())
        self.assertEqual(self.read_mark(), T0)


class WatchdogGatewayRequirementTest(unittest.TestCase):
    """A live Nautilus order path (live mode plus live trading or risk orders) needs the IB gateway."""

    LIVE = {
        "TRADING_MODE": "live",
        "ENABLE_LIVE_TRADING": "true",
        "I_UNDERSTAND_LIVE_TRADING_RISK": "true",
        "IBKR_ACCOUNT_ID": "U0000001",
        "LIVE_TRADING_ACCOUNT_ALLOWLIST": "U0000001",
    }

    def required(self, **env: str) -> bool:
        return wd.WatchdogConfig.from_env({"WATCHDOG_HEALTH_PORT": "8081", **env}).ib_gateway_required

    def required_unvalidated(self, **env: str) -> bool:
        # Each term of the live order path alone, without the live-mode safety validation.
        with mock.patch.object(wd, "validate_safe_mode"):
            return self.required(**env)

    def test_valid_live_config_requires_the_gateway(self) -> None:
        self.assertTrue(self.required(**self.LIVE))
        self.assertTrue(self.required(**self.LIVE, NAUTILUS_RISK_ORDERS_ENABLED="true"))

    def test_each_live_order_term_requires_the_gateway(self) -> None:
        self.assertTrue(self.required_unvalidated(TRADING_MODE="live", ENABLE_LIVE_TRADING="true"))
        self.assertTrue(self.required_unvalidated(TRADING_MODE="live", NAUTILUS_RISK_ORDERS_ENABLED="true"))
        self.assertFalse(self.required_unvalidated(TRADING_MODE="live"))

    def test_paper_mode_does_not_require_the_gateway(self) -> None:
        self.assertFalse(self.required(TRADING_MODE="paper"))
        self.assertFalse(self.required(TRADING_MODE="paper", NAUTILUS_RISK_ORDERS_ENABLED="true"))

    def test_explicit_gateway_flags_still_require_it(self) -> None:
        self.assertTrue(self.required(IB_GATEWAY_REQUIRED="true"))
        self.assertTrue(self.required(WATCHDOG_REQUIRE_IB_GATEWAY="true"))
        self.assertTrue(self.required(IBKR_GATEWAY_ENABLED="true"))

    def test_config_has_no_signal_intake_settings(self) -> None:
        names = {field.name for field in dataclasses.fields(wd.WatchdogConfig)}
        self.assertFalse([name for name in names if "charan" in name or "trade_intent" in name])


if __name__ == "__main__":
    unittest.main()
