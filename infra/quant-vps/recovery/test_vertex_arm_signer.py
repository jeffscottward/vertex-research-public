"""Tests for the host arm signer (vertex_arm_signer.py).

Standard library plus the real ``openssl`` binary. Temporary directories, a
fake docker and an injected clock only; nothing reaches Docker or the host.
Passes as root and as a normal user. Run:

  python3 -B -I -W ignore test_vertex_arm_signer.py
"""

from __future__ import annotations

import ast
import base64
import contextlib
import fcntl
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import arm_record_common as common  # noqa: E402
import vertex_arm_signer as signer  # noqa: E402

OPENSSL = shutil.which("openssl")
if OPENSSL is None:
    raise SystemExit("openssl binary required for the arm record tests")

CID = "0123456789ab"
VERSION = "phase01+0123456789ab0123456789ab"
REASON = "weekly arm for the approved plan"


class FakeDocker:
    """Answers the two docker forms; records every call."""

    def __init__(self, *, rows: str | None = None, version: str = VERSION) -> None:
        self.rows = f"{CID} running\n" if rows is None else rows
        self.version = version
        self.calls: list[list[str]] = []
        self.fail_exec_after = None  # number of successful exec calls before failing
        self.delay = 0.0
        self.raise_on_ps: Exception | None = None

    def status(self) -> dict:
        return {"schema": "nautilus-arm-status-v1", "armed": True, "state": "armed", "detail": "armed",
                "image_version": self.version, "kill_switch_active": False, "record": None}

    def __call__(self, argv: list, timeout: float) -> tuple[int, str]:
        assert signer.is_docker_argv(argv), argv
        self.calls.append(list(argv))
        if self.delay:
            time.sleep(min(self.delay, timeout))
            if self.delay > timeout:
                raise subprocess.TimeoutExpired(argv[0], timeout)
        if argv[1] == "ps":
            if self.raise_on_ps is not None:
                raise self.raise_on_ps
            return 0, self.rows
        execs = sum(1 for call in self.calls if call[1] == "exec")
        if self.fail_exec_after is not None and execs > self.fail_exec_after:
            return 1, ""
        return 0, json.dumps(self.status())


class Clock:
    """Real elapsed time on top of a fixed base, so sleeps advance it."""

    def __init__(self, base: float = 1_900_000_000.0) -> None:
        self.base = base
        self.start = time.monotonic()
        self.offset = 0.0

    def __call__(self) -> float:
        return self.base + self.offset + (time.monotonic() - self.start)


class SignerCase(unittest.TestCase):
    key_dir_template: Path
    _class_tmp: tempfile.TemporaryDirectory

    @classmethod
    def setUpClass(cls) -> None:
        cls._class_tmp = tempfile.TemporaryDirectory(prefix="arm-signer-keys-")
        template = Path(cls._class_tmp.name) / "keys"
        template.mkdir(mode=0o700)
        signer.openssl_genpkey(OPENSSL, template / "signing-key.pem", 5)
        os.chmod(template / "signing-key.pem", 0o600)
        (template / "public.pem").write_bytes(signer.openssl_pubout(OPENSSL, template / "signing-key.pem", 5))
        cls.key_dir_template = template

    @classmethod
    def tearDownClass(cls) -> None:
        cls._class_tmp.cleanup()

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="arm-signer-")
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp / "R"
        for sub in ("arm", "arm-state/node", "arm-state/watchdog", "data/nautilus"):
            (self.root / sub).mkdir(parents=True)
        self.paths = signer.paths_for(
            self.root, self.tmp / "etc-vertex-arm", self.tmp / "signer.lock",
            mark_owner=(os.getuid(), os.getgid()), key_owner_uid=os.getuid(),
        )
        self.docker = FakeDocker()
        self.clock = Clock()

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def install_keys(self) -> None:
        self.paths.key_dir.mkdir(mode=0o700, exist_ok=True)
        shutil.copy(self.key_dir_template / "signing-key.pem", self.paths.private_key)
        os.chmod(self.paths.private_key, 0o600)
        shutil.copy(self.key_dir_template / "public.pem", self.paths.public_key)

    def run_signer(self, *argv: str, **overrides) -> tuple[int, dict, str]:
        kwargs = {"paths": self.paths, "docker": self.docker, "openssl": OPENSSL,
                  "clock": self.clock, "euid": lambda: 0}
        kwargs.update(overrides)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = signer.main(list(argv), **kwargs)
        text = out.getvalue()
        lines = text.splitlines()
        self.assertEqual(len(lines), 1, text)
        return code, json.loads(lines[0]), text

    def arm(self, **overrides) -> tuple[int, dict, str]:
        return self.run_signer("arm", "--by", "owner-cli", "--reason", REASON,
                               "--confirm-image-version", VERSION, "--json", **overrides)

    def disarm(self, **overrides) -> tuple[int, dict, str]:
        return self.run_signer("disarm", "--by", "owner-cli", "--reason", "stop now", "--json", **overrides)

    def mark(self, path: Path) -> int | None:
        value, readable = common.read_void_mark(path, int(self.clock()) + 10)
        self.assertTrue(readable)
        return value

    def payload(self) -> dict:
        envelope = json.loads(self.paths.record.read_bytes())
        return json.loads(base64.b64decode(envelope["payload"]))

    def audit_events(self) -> list[dict]:
        if not self.paths.audit.exists():
            return []
        return [json.loads(line) for line in self.paths.audit.read_text().splitlines()]

    def assert_error(self, result: tuple[int, dict, str], code: int, error: str) -> None:
        self.assertEqual(result[0], code, result[2])
        self.assertEqual(result[1]["schema"], "nautilus-arm-error-v1")
        self.assertEqual(result[1]["error"], error, result[2])


class ArgsTest(SignerCase):
    def test_invalid_actor(self) -> None:
        for actor in ("-owner", "own er", "x" * 65, ""):
            result = self.run_signer("arm", "--by", actor, "--reason", REASON,
                                     "--confirm-image-version", VERSION, "--json")
            self.assertEqual(result[0], 2)
            self.assertIn(result[1]["error"], ("invalid_actor", "usage"))

    def test_invalid_reason(self) -> None:
        for reason in ("x" * 9, "x" * 281, "two\nlines here", " leading space", "trailing space ",
                       "-dash first reason"):
            result = self.run_signer("arm", "--by", "owner", f"--reason={reason}",
                                     "--confirm-image-version", VERSION, "--json")
            self.assert_error(result, 2, "invalid_reason")
        result = self.run_signer("disarm", "--by", "owner", "--reason=", "--json")
        self.assert_error(result, 2, "invalid_reason")

    def test_invalid_image_version(self) -> None:
        for version in ("has space", "", "-x", "x" * 65):
            result = self.run_signer("arm", "--by", "owner", "--reason", REASON,
                                     f"--confirm-image-version={version}", "--json")
            self.assert_error(result, 2, "invalid_image_version")

    def test_not_root(self) -> None:
        self.install_keys()
        for argv in (["init-key", "--json"],
                     ["arm", "--by", "o", "--reason", REASON, "--confirm-image-version", VERSION, "--json"],
                     ["disarm", "--by", "o", "--reason", "stop", "--json"]):
            self.assert_error(self.run_signer(*argv, euid=lambda: 1000), 2, "not_root")
        self.assertEqual(self.audit_events(), [])

    def test_json_flag_required(self) -> None:
        self.assert_error(self.run_signer("disarm", "--by", "o", "--reason", "stop"), 2, "usage")


class InitKeyTest(SignerCase):
    def test_creates_key_pair_and_host_mark(self) -> None:
        code, out, _ = self.run_signer("init-key", "--json")
        self.assertEqual(code, 0)
        self.assertEqual(out["schema"], "vertex-arm-signer-key-v1")
        self.assertFalse(out["rotated"])
        self.assertEqual(out["key_id"], common.public_key_id(self.paths.public_key.read_bytes()))
        self.assertEqual(os.stat(self.paths.private_key).st_mode & 0o777, 0o600)
        self.assertEqual(os.stat(self.paths.key_dir).st_mode & 0o777, 0o700)
        self.assertEqual(os.stat(self.paths.public_key).st_mode & 0o777, 0o644)
        self.assertIsNotNone(self.mark(self.paths.host_void))
        self.assertEqual(self.audit_events()[-1]["event"], "key_created")
        self.assertFalse(list(self.paths.key_dir.glob(".*")))

    def test_refuses_existing_key(self) -> None:
        self.install_keys()
        self.assert_error(self.run_signer("init-key", "--json"), 2, "key_exists")

    def test_rotate_replaces_key_and_voids_record(self) -> None:
        self.run_signer("init-key", "--json")
        old = self.paths.public_key.read_bytes()
        self.assertEqual(self.arm()[0], 0)
        self.clock.offset += 1
        code, out, _ = self.run_signer("init-key", "--rotate", "--json")
        self.assertEqual(code, 0)
        self.assertTrue(out["rotated"])
        self.assertNotEqual(self.paths.public_key.read_bytes(), old)
        self.assertFalse(self.paths.record.exists())
        events = self.audit_events()
        self.assertEqual(events[-1]["event"], "key_rotated")
        self.assertEqual(events[-1]["old_key_id"], common.public_key_id(old))

    def test_rotate_without_key_is_refused(self) -> None:
        self.assert_error(self.run_signer("init-key", "--rotate", "--json"), 2, "key_missing")

    def test_key_dir_with_wrong_owner_fails(self) -> None:
        self.paths = signer.paths_for(self.root, self.tmp / "etc-vertex-arm", self.tmp / "signer.lock",
                                      mark_owner=(os.getuid(), os.getgid()), key_owner_uid=os.getuid() + 1)
        self.assert_error(self.run_signer("init-key", "--json"), 3, "write_failed")
        self.assertFalse(self.paths.private_key.exists())

    def test_openssl_missing(self) -> None:
        result = self.run_signer("init-key", "--json", openssl=str(self.tmp / "no-openssl"))
        self.assert_error(result, 3, "sign_failed")

    def assert_mark_dir(self, path: Path) -> None:
        info = os.lstat(path)
        self.assertTrue(stat.S_ISDIR(info.st_mode))
        self.assertEqual((info.st_uid, info.st_gid), self.paths.mark_owner)
        self.assertEqual(info.st_mode & 0o777, 0o755)

    def test_creates_container_mark_directories(self) -> None:
        shutil.rmtree(self.root / "arm-state")
        self.assertEqual(self.run_signer("init-key", "--json")[0], 0)
        state = os.lstat(self.root / "arm-state")
        self.assertEqual((state.st_uid, state.st_mode & 0o777), (self.paths.key_owner_uid, 0o755))
        for mark in (self.paths.node_void, self.paths.watchdog_void):
            self.assert_mark_dir(mark.parent)
            self.assertEqual(list(mark.parent.iterdir()), [])

    def test_hands_docker_created_directories_to_the_mark_owner(self) -> None:
        for mark in (self.paths.node_void, self.paths.watchdog_void):
            os.chmod(mark.parent, 0o700)
        self.paths.node_void.write_text("garbage")
        self.assertEqual(self.run_signer("init-key", "--json")[0], 0)
        for mark in (self.paths.node_void, self.paths.watchdog_void):
            self.assert_mark_dir(mark.parent)
        self.assertEqual(self.paths.node_void.read_text(), "garbage")  # never a file in it

    def test_symlinked_mark_directory_is_refused(self) -> None:
        outside = self.tmp / "outside-dir"
        outside.mkdir(mode=0o700)
        shutil.rmtree(self.paths.node_void.parent)
        os.symlink(outside, self.paths.node_void.parent)
        self.assert_error(self.run_signer("init-key", "--json"), 3, "write_failed")
        self.assertEqual(os.stat(outside).st_mode & 0o777, 0o700)
        self.assertFalse(self.paths.private_key.exists())

    def test_mark_directory_of_another_owner_is_refused(self) -> None:
        real_fstat = os.fstat
        stranger = os.getuid() + 12345

        def fstat(fd: int) -> os.stat_result:
            info = real_fstat(fd)
            if not stat.S_ISDIR(info.st_mode):
                return info
            fields = list(info)
            fields[stat.ST_UID] = stranger
            return os.stat_result(fields)

        with mock.patch.object(signer.os, "fstat", fstat):
            self.assert_error(self.run_signer("init-key", "--json"), 3, "write_failed")
        self.assertFalse(self.paths.private_key.exists())


class ArmTest(SignerCase):
    def setUp(self) -> None:
        super().setUp()
        self.install_keys()

    def test_arm_writes_signed_record(self) -> None:
        code, out, text = self.arm()
        self.assertEqual(code, 0, text)
        self.assertEqual(os.stat(self.paths.record).st_mode & 0o777, 0o644)
        raw = self.paths.record.read_bytes()
        self.assertTrue(raw.endswith(b"\n") and raw.count(b"\n") == 1)
        envelope = json.loads(raw)
        payload_bytes = base64.b64decode(envelope["payload"])
        signature = base64.b64decode(envelope["signature"])
        self.assertEqual(len(signature), 64)
        self.assertTrue(signer.verify(OPENSSL, self.paths.public_key, signer.SIGNING_CONTEXT + payload_bytes,
                                      signature, 5))
        payload = json.loads(payload_bytes)
        self.assertEqual(sorted(payload), ["armed_by", "audit_id", "expires_at", "image_version", "issued_at",
                                           "reason", "record_id"])
        self.assertEqual(payload["armed_by"], "owner-cli")
        self.assertEqual(payload["reason"], REASON)
        self.assertEqual(payload["image_version"], VERSION)
        issued = common.parse_utc(payload["issued_at"])
        self.assertEqual(common.parse_utc(payload["expires_at"]) - issued, 604800)
        self.assertEqual(self.mark(self.paths.host_void), issued - 1)
        self.assertEqual(out["audit_id"], payload["audit_id"])
        self.assertEqual(out["schema"], "nautilus-arm-status-v1")
        armed = [event for event in self.audit_events() if event["event"] == "armed"]
        self.assertEqual(armed[0]["record_id"], payload["record_id"])
        self.assertFalse([p for p in self.paths.arm_dir.iterdir() if p.name.startswith(".")])

    def test_issued_at_is_now_after_marks(self) -> None:
        now = int(self.clock())
        for path in (self.paths.host_void, self.paths.node_void, self.paths.watchdog_void):
            common.raise_void_mark(path, now - 1)
        self.assertEqual(self.arm()[0], 0)
        self.assertEqual(common.parse_utc(self.payload()["issued_at"]), now)

    def test_waits_for_mark_at_now(self) -> None:
        now = int(self.clock())
        common.raise_void_mark(self.paths.node_void, now)
        self.assertEqual(self.arm()[0], 0)
        self.assertEqual(common.parse_utc(self.payload()["issued_at"]), now + 1)

    def test_mark_ahead_is_refused(self) -> None:
        self.clock.base = float(int(self.clock.base))  # start of a second: t+2 stays ahead for over 2 s
        now = int(self.clock())
        self.paths.node_void.write_text(common.format_utc(now + 2) + "\n")
        result = self.arm()
        self.assert_error(result, 2, "void_mark_ahead")
        self.assertFalse(self.paths.record.exists())

    def test_unreadable_mark_is_refused(self) -> None:
        for name, path in (("host", self.paths.host_void), ("node", self.paths.node_void),
                           ("watchdog", self.paths.watchdog_void)):
            path.write_text("garbage\n")
            result = self.arm()
            self.assert_error(result, 2, "void_mark_unreadable")
            self.assertIn(name, result[1]["detail"])
            path.unlink()
        self.assertFalse(self.paths.record.exists())

    def test_symlinked_mark_directory_is_refused_at_arm(self) -> None:
        for name, path in (("node", self.paths.node_void), ("watchdog", self.paths.watchdog_void)):
            real = path.parent.with_name(path.parent.name + "-real")
            path.parent.rename(real)
            path.parent.symlink_to(real)
            result = self.arm()
            self.assert_error(result, 2, "void_mark_unreadable")
            self.assertIn(name, result[1]["detail"])
            path.parent.unlink()
            real.rename(path.parent)
        self.assertFalse(self.paths.record.exists())

    def test_missing_mark_directory_is_refused_at_arm(self) -> None:
        self.paths.watchdog_void.parent.rmdir()
        self.assert_error(self.arm(), 2, "void_mark_unreadable")
        self.assertFalse(self.paths.record.exists())

    def test_non_writable_mark_directory_is_refused_at_arm(self) -> None:
        self.run_signer("init-key", "--json")
        for mark in (self.paths.node_void, self.paths.watchdog_void):
            mark.parent.chmod(0o555)
            try:
                code, out, _ = self.arm()
                self.assertEqual((code, out["error"]), (2, "void_mark_unreadable"))
                self.assertFalse(self.paths.record.exists())
            finally:
                mark.parent.chmod(0o755)

    def test_mark_directory_of_another_owner_is_refused_at_arm(self) -> None:
        real_lstat = os.lstat
        for name, path in (("node", self.paths.node_void), ("watchdog", self.paths.watchdog_void)):
            target = str(path.parent)

            def lstat(p, *a, _target=target, **k):
                info = real_lstat(p, *a, **k)
                if os.fspath(p) != _target:
                    return info
                fields = list(info)
                fields[stat.ST_UID] = 0 if os.getuid() else 10001
                return os.stat_result(fields)

            with mock.patch.object(signer.os, "lstat", lstat):
                result = self.arm()
            self.assert_error(result, 2, "void_mark_unreadable")
            self.assertIn(name, result[1]["detail"])
        self.assertFalse(self.paths.record.exists())

    def test_symlinked_mark_file_is_not_followed(self) -> None:
        target = self.tmp / "elsewhere"
        target.write_text(common.format_utc(int(self.clock()) - 10) + "\n")
        self.paths.node_void.symlink_to(target)
        self.assert_error(self.arm(), 2, "void_mark_unreadable")
        self.assertFalse(self.paths.record.exists())

    def test_fifo_mark_file_does_not_block(self) -> None:
        os.mkfifo(self.paths.watchdog_void)
        started = time.monotonic()
        self.assert_error(self.arm(), 2, "void_mark_unreadable")
        self.assertLess(time.monotonic() - started, 5)
        self.assertFalse(self.paths.record.exists())

    def test_kill_switch_refuses(self) -> None:
        self.paths.kill_switch.write_text("")
        self.assert_error(self.arm(), 2, "kill_switch_active")
        self.assertEqual(self.audit_events()[-1]["event"], "arm_refused")

    def test_version_mismatch(self) -> None:
        self.docker.version = "other+version"
        self.assert_error(self.arm(), 2, "version_mismatch")

    def test_node_not_running(self) -> None:
        self.docker.rows = ""
        self.assert_error(self.arm(), 2, "not_running")
        self.docker.rows = f"{CID} exited\n"
        self.assert_error(self.arm(), 2, "not_running")

    def test_two_node_containers(self) -> None:
        self.docker.rows = f"{CID} running\nabcdefabcdef running\n"
        self.assert_error(self.arm(), 2, "node_unreadable")

    def test_docker_exception_is_node_unreadable(self) -> None:
        self.docker.raise_on_ps = subprocess.TimeoutExpired("docker", 3)
        self.assert_error(self.arm(), 2, "node_unreadable")

    def test_lock_busy(self) -> None:
        fd = os.open(self.paths.lock, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            started = time.monotonic()
            self.assert_error(self.arm(), 2, "busy")
            self.assertLess(time.monotonic() - started, 6.0)
        finally:
            os.close(fd)

    def test_key_missing(self) -> None:
        os.chmod(self.paths.private_key, 0o644)
        self.assert_error(self.arm(), 2, "key_missing")
        self.paths.private_key.unlink()
        self.assert_error(self.arm(), 2, "key_missing")

    def test_public_key_from_other_pair(self) -> None:
        other = self.tmp / "other.pem"
        signer.openssl_genpkey(OPENSSL, other, 5)
        self.paths.public_key.write_bytes(signer.openssl_pubout(OPENSSL, other, 5))
        self.assert_error(self.arm(), 3, "key_mismatch")
        self.assertFalse(self.paths.record.exists())

    def test_openssl_missing(self) -> None:
        self.assert_error(self.arm(openssl=str(self.tmp / "no-openssl")), 3, "sign_failed")

    def test_deadline_before_write(self) -> None:
        real_verify = signer.verify

        def slow_verify(*args, **kwargs):
            self.clock.offset += signer.ARM_DEADLINE_SECONDS
            return real_verify(*args, **kwargs)

        with mock.patch.object(signer, "verify", side_effect=slow_verify):
            self.assert_error(self.arm(), 3, "deadline")
        self.assertFalse(self.paths.record.exists())

    def test_record_write_failure_keeps_old_record(self) -> None:
        self.assertEqual(self.arm()[0], 0)
        before = self.paths.record.read_bytes()
        with mock.patch.object(signer, "write_atomic", side_effect=OSError("disk full")):
            self.assert_error(self.arm(), 3, "write_failed")
        self.assertEqual(self.paths.record.read_bytes(), before)

    def test_mark_failure_leaves_disarmed(self) -> None:
        with mock.patch.object(common, "raise_void_mark", side_effect=OSError("void mark lock busy")):
            result = self.arm()
        self.assert_error(result, 3, "write_failed")
        self.assertEqual(result[1]["detail"], "host void mark")
        # TLA+ ArmFailureLeavesDisarmed: ARMED must never be written on host_void failure.
        self.assertFalse(self.paths.record.exists())
        self.assertEqual(self.audit_events()[-1]["event"], "arm_failed")

    def test_kill_switch_created_during_signing_window_refuses_arm(self) -> None:
        # TLA+ KillSwitchNeverRearms: if Watchdog creates KILL_SWITCH + watchdog_void
        # after the initial check while cmd_arm waits/signs, ARMED must not be written.
        real_sign = signer.sign

        def sign_while_kill_switch_fires(*args, **kwargs):
            now = int(self.clock())
            self.paths.kill_switch.write_text("watchdog\n")
            common.raise_void_mark(self.paths.watchdog_void, now)
            self.clock.offset += 1.0
            return real_sign(*args, **kwargs)

        with mock.patch.object(signer, "sign", side_effect=sign_while_kill_switch_fires):
            self.assert_error(self.arm(), 2, "kill_switch_active")
        self.assertFalse(self.paths.record.exists())

    def test_kill_switch_created_during_write_atomic_revokes_arm_and_raises_void(self) -> None:
        # TLA+ KillSwitchNeverRearms (post-write race): even if KILL_SWITCH appears
        # concurrently with write_atomic(ARMED), cmd_arm unlinks ARMED and advances
        # host_void >= issued_at so removing KILL_SWITCH can never re-arm the node.
        real_write = signer.write_atomic

        def write_then_kill_switch(path, data, mode):
            real_write(path, data, mode)
            if path == self.paths.record:
                self.paths.kill_switch.write_text("watchdog\n")

        with mock.patch.object(signer, "write_atomic", side_effect=write_then_kill_switch):
            self.assert_error(self.arm(), 2, "kill_switch_active")
        self.assertFalse(self.paths.record.exists())
        self.assertIsNotNone(self.mark(self.paths.host_void))

    def test_kill_switch_created_after_host_void_before_record_write_refuses_arm(self) -> None:
        real_raise = common.raise_void_mark

        def raise_then_kill_switch(path, *args, **kwargs):
            result = real_raise(path, *args, **kwargs)
            if path == self.paths.host_void:
                self.paths.kill_switch.write_text("watchdog\n")
            return result

        with mock.patch.object(common, "raise_void_mark", side_effect=raise_then_kill_switch):
            self.assert_error(self.arm(), 2, "kill_switch_active")
        self.assertFalse(self.paths.record.exists())

    def test_kill_switch_aba_created_and_removed_during_signing_refuses_arm(self) -> None:
        # TLA+ KillSwitchNeverRearms (ABA race): Watchdog creates KILL_SWITCH and
        # advances watchdog_void during signing, then operator removes KILL_SWITCH
        # before write_atomic. cmd_arm detects the watchdog_void advance and refuses.
        real_sign = signer.sign

        def sign_during_aba_kill_switch(*args, **kwargs):
            now = int(self.clock())
            self.paths.kill_switch.write_text("watchdog\n")
            common.raise_void_mark(self.paths.watchdog_void, now)
            self.clock.offset += 1.0
            self.paths.kill_switch.unlink()
            return real_sign(*args, **kwargs)

        with mock.patch.object(signer, "sign", side_effect=sign_during_aba_kill_switch):
            self.assert_error(self.arm(), 2, "kill_switch_active")
        self.assertFalse(self.paths.record.exists())

    def test_kill_switch_aba_during_docker_status_refuses_arm(self) -> None:
        # TLA+ KillSwitchNeverRearms (docker-window ABA race): Watchdog creates
        # KILL_SWITCH + advances watchdog_void and operator removes KILL_SWITCH
        # during docker calls; initial_watchdog_void snapshot before docker catches it.
        real_docker = self.docker

        def docker_during_aba_kill_switch(argv, timeout):
            if argv[1] == "exec":
                now = int(self.clock())
                self.paths.kill_switch.write_text("watchdog\n")
                common.raise_void_mark(self.paths.watchdog_void, now)
                self.clock.offset += 1.0
                self.paths.kill_switch.unlink()
            return real_docker(argv, timeout)

        self.docker = docker_during_aba_kill_switch  # type: ignore[assignment]
        self.assert_error(self.arm(), 2, "kill_switch_active")
        self.assertFalse(self.paths.record.exists())

    def test_post_write_kill_switch_double_revoke_failure_exits_write_failed(self) -> None:
        # If KILL_SWITCH appears during write_atomic AND both host_void raise and
        # ARMED unlink fail with OSError, report exit 3 write_failed + arm_failed audit.
        real_write = signer.write_atomic
        real_raise = common.raise_void_mark
        raise_calls = 0

        def write_then_ks(path, data, mode):
            real_write(path, data, mode)
            if path == self.paths.record:
                self.paths.kill_switch.write_text("watchdog\n")

        def fail_second_raise(path, *args, **kwargs):
            nonlocal raise_calls
            raise_calls += 1
            if raise_calls >= 2:
                raise OSError("void mark write failed")
            return real_raise(path, *args, **kwargs)

        with (
            mock.patch.object(signer, "write_atomic", side_effect=write_then_ks),
            mock.patch.object(common, "raise_void_mark", side_effect=fail_second_raise),
            mock.patch.object(Path, "unlink", side_effect=OSError("unlink failed")),
        ):
            self.assert_error(self.arm(), 3, "write_failed")
        self.assertEqual(self.audit_events()[-1]["event"], "arm_failed")

    def test_readback_failure_after_write(self) -> None:
        self.docker.fail_exec_after = 1
        result = self.arm()
        self.assert_error(result, 4, "readback_failed")
        self.assertTrue(self.paths.record.exists())

    def test_renew_while_armed_same_second(self) -> None:
        self.clock.base = float(int(self.clock.base))
        self.assertEqual(self.arm()[0], 0)
        first = self.payload()
        first_raw = self.paths.record.read_bytes()
        self.assertEqual(self.arm()[0], 0)
        second = self.payload()
        self.assertEqual(common.parse_utc(second["issued_at"]), common.parse_utc(first["issued_at"]) + 1)
        # The first record is void: its issued_at is at or before the host mark.
        self.assertLessEqual(common.parse_utc(first["issued_at"]), self.mark(self.paths.host_void))
        self.assertNotEqual(first_raw, self.paths.record.read_bytes())


class DisarmTest(SignerCase):
    def test_disarm_without_key_or_node(self) -> None:
        self.paths.record.write_text("x")
        self.paths.legacy_record.write_text("{}")
        self.docker.rows = ""
        now = int(self.clock())
        code, out, text = self.disarm()
        self.assertEqual(code, 0, text)
        self.assertFalse(self.paths.record.exists())
        self.assertFalse(self.paths.legacy_record.exists())
        self.assertIn(self.mark(self.paths.host_void), (now, now + 1))
        self.assertFalse(out["readback"])
        self.assertEqual(self.audit_events()[-1]["event"], "disarmed")
        import vertex_ibkr_recovery as bridge

        parsed = bridge.parse_cli_status(text)
        self.assertIsNotNone(parsed)
        self.assertFalse(parsed["armed"])

    def test_disarm_reads_back_node_status(self) -> None:
        code, out, _ = self.disarm()
        self.assertEqual(code, 0)
        self.assertNotIn("readback", out)
        self.assertIn("audit_id", out)

    def test_disarm_never_lowers_host_mark(self) -> None:
        now = int(self.clock())
        self.paths.host_void.write_text(common.format_utc(now + 1) + "\n")
        self.assertEqual(self.disarm()[0], 0)
        self.assertEqual(self.mark(self.paths.host_void), now + 1)

    def test_disarm_keeps_a_host_mark_ahead_of_the_clock(self) -> None:
        later = int(self.clock()) + 3600  # the host clock stepped back by an hour
        self.paths.host_void.write_text(common.format_utc(later) + "\n")
        self.assertEqual(self.disarm()[0], 0)
        self.assertEqual(self.paths.host_void.read_text(), common.format_utc(later) + "\n")

    def test_disarm_never_touches_node_or_watchdog_marks(self) -> None:
        now = int(self.clock())
        outside = self.tmp / "outside-file"
        outside.write_bytes(b"precious\n")
        os.chmod(outside, 0o600)
        self.paths.node_void.write_text("garbage")
        self.paths.watchdog_void.write_text(common.format_utc(now + 3600) + "\n")
        planted = []
        for mark in (self.paths.node_void, self.paths.watchdog_void):
            for name in ("VOID_BEFORE.lock", f".VOID_BEFORE.{os.getpid()}.tmp"):
                os.symlink(outside, mark.with_name(name))
                planted.append(mark.with_name(name))
        self.assertEqual(self.disarm()[0], 0)
        self.assertEqual(outside.read_bytes(), b"precious\n")
        self.assertEqual(os.stat(outside).st_mode & 0o777, 0o600)
        self.assertTrue(all(path.is_symlink() for path in planted))
        self.assertEqual(self.paths.node_void.read_text(), "garbage")
        self.assertEqual(self.paths.watchdog_void.read_text(), common.format_utc(now + 3600) + "\n")
        self.assertIn(self.mark(self.paths.host_void), (now, now + 1))
        self.assertNotIn("void_mark_repaired", [event["event"] for event in self.audit_events()])

    def test_host_mark_write_refuses_symlinks(self) -> None:
        outside = self.tmp / "outside-file"
        outside.write_bytes(b"precious\n")
        os.symlink(outside, self.paths.host_void.with_name("VOID_BEFORE.lock"))
        self.assert_error(self.disarm(), 3, "write_failed")
        self.assertEqual(outside.read_bytes(), b"precious\n")

    def test_disarm_ignores_signer_lock(self) -> None:
        fd = os.open(self.paths.lock, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.assertEqual(self.disarm()[0], 0)
            self.assertIsNotNone(self.mark(self.paths.host_void))
        finally:
            os.close(fd)

    def test_disarm_with_lock_held_raises_host_mark_within_bridge_timeout(self) -> None:
        self.docker.delay = 4.0  # beyond the docker ps timeout: the read-back gives up
        fd = os.open(self.paths.lock, os.O_RDWR | os.O_CREAT, 0o600)
        seen: list[float] = []
        started = time.monotonic()

        def watch() -> None:
            while time.monotonic() - started < 5:
                if self.paths.host_void.exists():
                    seen.append(time.monotonic() - started)
                    return
                time.sleep(0.01)

        watcher = threading.Thread(target=watch)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            watcher.start()
            code, out, _ = self.disarm()
            elapsed = time.monotonic() - started
        finally:
            os.close(fd)
            watcher.join()
        self.assertEqual(code, 0)
        self.assertTrue(seen and seen[0] < 1.0, seen)
        self.assertLess(elapsed, signer.DISARM_DEADLINE_SECONDS)
        self.assertFalse(out["readback"])

    def test_disarm_write_failure(self) -> None:
        with mock.patch.object(common, "raise_void_mark", side_effect=OSError("void mark lock busy")):
            self.assert_error(self.disarm(), 3, "write_failed")

    def test_concurrent_arm_is_void(self) -> None:
        self.install_keys()
        real_sign = signer.sign

        def sign_after_disarm(*args, **kwargs):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                signer.main(["disarm", "--by", "owner", "--reason", "stop now", "--json"], paths=self.paths,
                            docker=self.docker, openssl=OPENSSL, clock=self.clock, euid=lambda: 0)
            return real_sign(*args, **kwargs)

        with mock.patch.object(signer, "sign", side_effect=sign_after_disarm):
            self.assertEqual(self.arm()[0], 0)
        self.assertTrue(self.paths.record.exists())
        issued = common.parse_utc(self.payload()["issued_at"])
        self.assertLessEqual(issued, self.mark(self.paths.host_void))


class SafetyTest(SignerCase):
    SOURCE = (HERE / "vertex_arm_signer.py").read_text(encoding="utf-8")

    def functions(self) -> dict[str, ast.FunctionDef]:
        tree = ast.parse(self.SOURCE)
        return {node.name: node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef)}

    def test_subprocess_argv_forms(self) -> None:
        tree = ast.parse(self.SOURCE)
        owners: dict[str, list[ast.Call]] = {}
        for function in (n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)):
            for node in ast.walk(function):
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) \
                        and isinstance(node.func.value, ast.Name) and node.func.value.id == "subprocess":
                    owners.setdefault(function.name, []).append(node)
                    self.assertEqual(node.func.attr, "run", function.name)
        self.assertEqual(sorted(owners), ["openssl_genpkey", "openssl_pubout", "run_docker", "sign", "verify"])
        for name, calls in owners.items():
            for call in calls:
                shell = [kw for kw in call.keywords if kw.arg == "shell"]
                self.assertTrue(shell and isinstance(shell[0].value, ast.Constant) and shell[0].value.value is False)
                argv = call.args[0]
                if name == "run_docker":
                    continue
                self.assertIsInstance(argv, ast.List)
                self.assertIsInstance(argv.elts[0], ast.Name)
                self.assertEqual(argv.elts[0].id, "openssl")
        guard = self.functions()["run_docker"].body[0]
        self.assertIsInstance(guard, ast.If)
        self.assertIn("is_docker_argv", ast.unparse(guard.test))
        self.assertIsInstance(guard.body[0], ast.Raise)
        self.assertEqual(signer.NODE_PS_ARGV[1], "ps")
        self.assertEqual(signer.NODE_STATUS_TAIL, ("python", "-m", "nautilus.arm_cli", "status", "--json"))
        self.assertFalse(signer.is_docker_argv([signer.DOCKER, "exec", CID, "python", "-m", "nautilus.arm_cli",
                                                "disarm", "--json"]))
        self.assertFalse(signer.is_docker_argv([signer.DOCKER, "run", CID]))
        for banned in ("os.system", "Popen", "import socket", "import urllib", "import http", "shell=True"):
            self.assertNotIn(banned, self.SOURCE)

    def test_source_runs_on_python_310(self) -> None:
        for path in (HERE / "vertex_arm_signer.py", HERE / "arm_record_common.py"):
            source = path.read_text(encoding="utf-8")
            for banned in ("datetime.UTC", "from datetime import UTC", "tomllib", "except*", "ExceptionGroup"):
                self.assertNotIn(banned, source, path.name)
            ast.parse(source, feature_version=(3, 10))

    def test_output_never_contains_key_or_record_bytes(self) -> None:
        _, _, init_text = self.run_signer("init-key", "--json")
        _, _, arm_text = self.arm()
        private_body = b"".join(self.paths.private_key.read_bytes().splitlines()[1:-1]).decode()
        payload_b64 = json.loads(self.paths.record.read_bytes())["payload"]
        audit = self.paths.audit.read_text()
        for text in (init_text, arm_text, audit):
            self.assertNotIn(private_body, text)
            self.assertNotIn(payload_b64, text)
        self.assertEqual(os.stat(self.paths.audit).st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
