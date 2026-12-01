"""The signed arm record in the node gate (arm_gate.py).

Signature (Ed25519 via the real openssl binary), envelope and payload rules,
7-day lifetime and the close-only state after it, void marks, derived paths,
the kill switch, the verification cache and the arm CLI. Temporary directories
and fake clients only; nothing reaches a broker, Docker or QuantVPS.

  python3 -B -I -W ignore test_arm_record.py
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "runtime" / "nautilus"))
sys.path.insert(0, str(HERE / "fixtures"))
sys.path.insert(0, str(HERE.parent / "recovery"))
import arm_gate  # noqa: E402
import arm_record_common as common  # noqa: E402
import vertex_arm_signer as signer  # noqa: E402
from arm_record import OPENSSL, ArmFixture, b64, envelope_of, with_envelope  # noqa: E402

T0 = 1_900_000_000
VERSION = "img-1"
LIFETIME = 604800


class Clock:
    def __init__(self, value: int = T0) -> None:
        self.value = float(value)

    def __call__(self) -> float:
        return self.value


class GateCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        ArmFixture.setup_class_keys()

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="arm-record-")
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp / "R"
        self.clock = Clock()
        self.fixture = ArmFixture(self.root, VERSION, clock=self.clock)
        self.counter = self.tmp / "openssl-count"
        self.gate = self.fixture.gate()
        previous = arm_gate.current()
        self.addCleanup(arm_gate.configure, previous)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def script(self, name: str, body: str) -> str:
        path = self.tmp / name
        path.write_text("#!/bin/sh\n" + body + "\n")
        path.chmod(0o755)
        return str(path)

    def counting_openssl(self) -> str:
        return self.script("count-openssl", f'echo x >> "{self.counter}"\nexec "{OPENSSL}" "$@"')

    def runs(self) -> int:
        return len(self.counter.read_text().splitlines()) if self.counter.exists() else 0

    def detail(self, gate: arm_gate.ArmGate | None = None) -> str:
        return (gate or self.gate).status().detail

    def tree(self) -> dict[str, bytes]:
        return {
            str(path.relative_to(self.root)): path.read_bytes()
            for path in sorted(self.root.rglob("*"))
            if path.is_file()
        }

    def audit_events(self) -> list[dict]:
        path = self.fixture.audit_path
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


class RecordFormatTest(GateCase):
    def test_signer_record_verifies_in_gate(self) -> None:
        payload = signer.build_payload(
            record_id="0b7e5f4a-1c2d-4e3f-8a9b-0c1d2e3f4a5b", issued_at=T0, armed_by="owner-cli",
            reason="weekly arm for the approved plan", image_version=VERSION,
            audit_id="6f1c2b9e-0d4e-4a8f-9b1c-2a3d4e5f6a7b",
        )
        self.fixture.write(self.fixture.sign(raw_payload=payload))
        status = self.gate.status()
        self.assertTrue(status.armed, status.detail)
        self.assertEqual(status.as_dict()["expires_at"], common.format_utc(T0 + LIFETIME))
        self.assertEqual(status.as_dict()["armed_at"], common.format_utc(T0))

    def test_envelope_layout(self) -> None:
        raw = self.fixture.arm()
        self.assertTrue(raw.endswith(b"\n"))
        self.assertEqual(raw.count(b"\n"), 1)
        text = raw[:-1].decode("ascii")
        self.assertNotIn(" ", text)
        envelope = json.loads(text)
        self.assertEqual(list(envelope), ["key_id", "payload", "schema", "signature"])
        self.assertEqual(envelope["schema"], "nautilus-arm-record-v2")
        der = subprocess.run(
            [OPENSSL, "pkey", "-pubin", "-in", str(self.fixture.public_key_path), "-outform", "DER"],
            capture_output=True, check=True,
        ).stdout
        self.assertEqual(len(der), 44)
        self.assertEqual(envelope["key_id"], hashlib.sha256(der).hexdigest()[:16])
        self.assertEqual(len(base64.b64decode(envelope["signature"])), 64)
        self.assertEqual(len(envelope["signature"]), 88)

    def test_message_is_context_plus_payload(self) -> None:
        raw = self.fixture.arm()
        envelope = envelope_of(raw)
        payload = base64.b64decode(envelope["payload"])
        signature = base64.b64decode(envelope["signature"])
        key = self.fixture.public_key_path
        self.assertTrue(signer.verify(OPENSSL, key, b"vertex-nautilus-arm-record-v2\n" + payload, signature, 5))
        self.assertFalse(signer.verify(OPENSSL, key, payload, signature, 5))

    def test_payload_has_exactly_seven_keys(self) -> None:
        good = json.loads(self.fixture.payload())
        extra = json.dumps({**good, "extra": "x"}, sort_keys=True).encode()
        missing = json.dumps({k: v for k, v in good.items() if k != "reason"}, sort_keys=True).encode()
        duplicate = self.fixture.payload()[:-1] + b',"reason":"another fixture reason"}'
        for name, payload in (("extra", extra), ("missing", missing), ("duplicate", duplicate)):
            with self.subTest(name):
                self.fixture.write(self.fixture.sign(raw_payload=payload))
                self.assertEqual(self.detail(), "invalid_arm_record")
                self.assertIsNone(self.gate.status().record)

    def test_common_module_copies_are_equal(self) -> None:
        copies = (
            HERE / "runtime" / "nautilus" / "arm_record_common.py",
            HERE / "runtime" / "watchdog" / "arm_record_common.py",
            HERE.parent / "recovery" / "arm_record_common.py",
        )
        digests = {hashlib.sha256(path.read_bytes()).hexdigest() for path in copies}
        self.assertEqual(len(digests), 1)

    def test_payload_field_rules(self) -> None:
        for field, value in (
            ("record_id", "0B7E5F4A-1C2D-4E3F-8A9B-0C1D2E3F4A5B"),
            ("audit_id", "not-a-uuid"),
            ("armed_by", "-owner"),
            ("reason", "short"),
            ("reason", " leading space reason"),
            ("reason", "-dash first reason"),
            ("reason", "line one\nline two"),
            ("image_version", "has space"),
            ("issued_at", "2030-03-17T17:46:40+00:00"),
        ):
            with self.subTest(field=field, value=value):
                self.fixture.arm(payload_overrides={field: value})
                self.assertEqual(self.detail(), "invalid_arm_record")
        self.fixture.write(self.fixture.sign(raw_payload=b"\xff\xfe"))
        self.assertEqual(self.detail(), "invalid_arm_record")
        self.fixture.write(self.fixture.sign(raw_payload=b'{"a":1}'))
        self.assertEqual(self.detail(), "invalid_arm_record")


class SignatureTest(GateCase):
    def test_changed_payload_byte_is_invalid(self) -> None:
        raw = self.fixture.arm()
        payload = bytearray(base64.b64decode(envelope_of(raw)["payload"]))
        payload[payload.index(b"fixture")] = ord("F")
        self.fixture.write(with_envelope(raw, payload=b64(bytes(payload))))
        self.assertEqual(self.detail(), "invalid_arm_record")

    def test_changed_signature_byte_is_invalid(self) -> None:
        raw = self.fixture.arm()
        signature = bytearray(base64.b64decode(envelope_of(raw)["signature"]))
        signature[0] ^= 1
        self.fixture.write(with_envelope(raw, signature=b64(bytes(signature))))
        self.assertEqual(self.detail(), "invalid_arm_record")

    def test_record_from_other_key_is_invalid(self) -> None:
        self.fixture.arm(key=self.fixture.other_key())
        gate = self.fixture.gate(openssl=self.counting_openssl())
        self.assertEqual(self.detail(gate), "invalid_arm_record")
        self.assertEqual(self.runs(), 0)

    def test_other_key_with_copied_key_id_is_invalid(self) -> None:
        key_id = common.public_key_id(self.fixture.public_key_path.read_bytes())
        self.fixture.arm(key=self.fixture.other_key(), key_id=key_id)
        self.assertEqual(self.detail(), "invalid_arm_record")

    def test_signature_without_context_is_invalid(self) -> None:
        self.fixture.arm(context=b"")
        self.assertEqual(self.detail(), "invalid_arm_record")

    def test_bad_base64_and_short_signature_are_invalid(self) -> None:
        raw = self.fixture.arm()
        for change in (
            {"payload": "not base64!"},
            {"signature": "AAAA"},
            {"signature": b64(b"x" * 63)},
            {"schema": "nautilus-arm-record-v1"},
            {"key_id": "ABCDEF0123456789"},
            {"payload": ""},
            {"extra": 1},
        ):
            with self.subTest(change=change):
                self.fixture.write(with_envelope(raw, **change))
                self.assertEqual(self.detail(), "invalid_arm_record")
        self.fixture.write(b"[]\n")
        self.assertEqual(self.detail(), "invalid_arm_record")
        self.fixture.write(b"{not json\n")
        self.assertEqual(self.detail(), "invalid_arm_record")

    def test_oversize_record_is_invalid(self) -> None:
        self.fixture.write(b"x" * 16385)
        self.assertEqual(self.detail(), "invalid_arm_record")
        self.fixture.armed_path.unlink()
        self.fixture.armed_path.mkdir()
        self.assertEqual(self.detail(), "invalid_arm_record")

    def test_public_key_missing_is_signature_unchecked(self) -> None:
        self.fixture.arm()
        self.fixture.public_key_path.unlink()
        self.assertEqual(self.detail(), "arm_signature_unchecked")

    def test_public_key_not_ed25519_is_signature_unchecked(self) -> None:
        self.fixture.arm()
        for content in (b"not a key", b"-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
                        b"-----BEGIN PUBLIC KEY-----\n!!\n-----END PUBLIC KEY-----\n", b"k" * 5000):
            with self.subTest(content=content[:20]):
                self.fixture.public_key_path.write_bytes(content)
                self.assertEqual(self.detail(), "arm_signature_unchecked")


class LifetimeTest(GateCase):
    def test_expired_at_expires_at(self) -> None:
        self.fixture.arm()
        self.clock.value = T0 + LIFETIME - 1
        self.assertTrue(self.gate.status().armed)
        self.clock.value = T0 + LIFETIME
        status = self.gate.status()
        self.assertEqual(status.detail, "arm_record_expired")
        self.assertTrue(status.close_only)
        self.assertFalse(status.armed)
        data = status.as_dict()
        self.assertTrue(data["close_only"])
        self.assertEqual(data["expires_at"], common.format_utc(T0 + LIFETIME))
        self.assertEqual(data["record_id"], status.record["record_id"])

    def test_lifetime_over_seven_days_is_invalid(self) -> None:
        self.fixture.arm(expires_at=T0 + LIFETIME + 1)
        self.assertEqual(self.detail(), "invalid_arm_record")
        self.fixture.arm(expires_at=T0 + LIFETIME)
        self.assertEqual(self.detail(), "armed")

    def test_zero_and_negative_lifetime_are_invalid(self) -> None:
        for expires in (T0, T0 - 1):
            self.fixture.arm(expires_at=expires)
            self.assertEqual(self.detail(), "invalid_arm_record")

    def test_issued_after_now_is_invalid(self) -> None:
        self.fixture.arm(issued_at=T0 + 1)
        self.assertEqual(self.detail(), "invalid_arm_record")
        self.fixture.arm(issued_at=T0)
        self.assertEqual(self.detail(), "armed")

    def test_bad_time_format_is_invalid(self) -> None:
        for value in ("2030-03-17 17:46:40Z", "2030-13-17T17:46:40Z", "2030-03-17T17:46:40.5Z", ""):
            with self.subTest(value=value):
                self.fixture.arm(payload_overrides={"expires_at": value})
                self.assertEqual(self.detail(), "invalid_arm_record")


class FakeClient:
    def __init__(self) -> None:
        self.clientId = 21  # noqa: N815 - ibapi EClient attribute
        self.placed: list[int] = []
        self.cancelled: list[int] = []

    def isConnected(self) -> bool:  # noqa: N802 - ibapi name
        return True

    def orderStatus(self, *_args) -> None:  # noqa: N802 - ibapi name
        return None

    def placeOrder(self, order_id, contract, order) -> None:  # noqa: N802 - IBKR API name
        self.placed.append(order_id)

    def cancelOrder(self, order_id, manual_cancel_time="") -> None:  # noqa: N802 - IBKR API name
        self.cancelled.append(order_id)


class ExpiryOrderTest(GateCase):
    """Past expires_at only cancels and closing or reducing orders pass (policy decision faked)."""

    def setUp(self) -> None:
        super().setUp()
        arm_gate.configure(self.gate)
        self.client = FakeClient()
        env = mock.patch.dict(os.environ, {arm_gate.RESERVATIONS_ENV: str(self.tmp / "reservations.json")})
        env.start()
        self.addCleanup(env.stop)
        self.allowance = arm_gate.ALLOW_LONG_OPTION
        for name, value in (
            ("_evaluate_order", lambda *a, **k: SimpleNamespace(allowance=self.allowance, max_loss=None, notes=())),
            ("_record_placement", lambda *a, **k: None),
        ):
            patcher = mock.patch.object(arm_gate, name, side_effect=value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.contract = SimpleNamespace(symbol="AAPL", secType="OPT")
        self.order = SimpleNamespace(action="BUY", totalQuantity=1, orderType="LMT", lmtPrice=1.0)
        self.fixture.arm()
        self.clock.value = T0 + LIFETIME

    def place(self, order_id: int = 7) -> None:
        arm_gate.place_order(self.client, order_id, self.contract, self.order, source="test")

    def test_expired_allows_cancel(self) -> None:
        self.assertIsNotNone(arm_gate.require_armed("cancelOrder", "test", allow_expired=True))
        arm_gate.cancel_order(self.client, 3, source="test")
        self.assertEqual(self.client.cancelled, [3])
        with self.assertRaises(arm_gate.DisarmedError):
            arm_gate.require_armed("placeOrder", "test")

    def test_expired_refuses_risk_adding_place(self) -> None:
        with self.assertRaises(arm_gate.OrderPolicyError) as caught:
            self.place()
        self.assertEqual(caught.exception.code, "disarmed")
        self.assertIn("disarmed (arm_record_expired)", str(caught.exception))
        self.assertEqual(self.client.placed, [])

    def test_expired_allows_close_place(self) -> None:
        for allowance in (arm_gate.ALLOW_POSITION_CLOSE, arm_gate.ALLOW_SPREAD_CLOSE):
            self.allowance = allowance
            self.place()
        self.assertEqual(self.client.placed, [7, 7])

    def test_expired_with_kill_switch_refuses_everything(self) -> None:
        self.fixture.kill_switch_path.write_text("stop\n")
        self.allowance = arm_gate.ALLOW_POSITION_CLOSE
        with self.assertRaises(arm_gate.DisarmedError):
            self.place()
        with self.assertRaises(arm_gate.DisarmedError):
            arm_gate.cancel_order(self.client, 3, source="test")
        self.assertEqual((self.client.placed, self.client.cancelled), ([], []))

    def test_protection_runs_past_expiry(self) -> None:
        self.allowance = arm_gate.ALLOW_POSITION_CLOSE
        for now in (T0 + LIFETIME - 10, T0 + LIFETIME + 10):
            self.clock.value = now
            self.place(order_id=11)
            arm_gate.cancel_order(self.client, 11, source="synthetic-stops")
        self.assertEqual((self.client.placed, self.client.cancelled), ([11, 11], [11, 11]))
        self.assertFalse(self.fixture.kill_switch_path.exists())

    def test_preview_of_a_close_would_transmit_when_close_only(self) -> None:
        self.allowance = arm_gate.ALLOW_POSITION_CLOSE
        result = arm_gate.preview_order(self.contract, self.order, status=self.gate.status())
        self.assertEqual((result["would_transmit"], result["transmit_refusal"]), (True, None))
        self.allowance = arm_gate.ALLOW_LONG_OPTION
        result = arm_gate.preview_order(self.contract, self.order, status=self.gate.status())
        self.assertEqual((result["would_transmit"], result["transmit_refusal"]), (False, "engine_disarmed"))


class ImageVersionTest(GateCase):
    def test_other_image_version(self) -> None:
        self.fixture.arm(image_version="img-0")
        self.assertEqual(self.detail(), "image_version_changed")

    def test_observe_voids_record_of_other_version_and_rollback_stays_disarmed(self) -> None:
        self.fixture.arm(image_version="img-0")
        self.clock.value += 5
        self.assertEqual(self.gate.observe().detail, "image_version_changed")
        self.assertEqual(common.read_void_mark(self.fixture.node_void_path, int(self.clock()))[0], T0 + 5)
        rollback = self.fixture.gate(image_version="img-0")
        self.assertEqual(self.detail(rollback), "arm_record_voided")
        voided = [e for e in self.audit_events() if e["event"] == "arm_voided"]
        self.assertEqual(voided[0]["reason"], "image_version_changed")


class VoidMarkTest(GateCase):
    def put_mark(self, path: Path, value: int) -> None:
        path.write_text(common.format_utc(value) + "\n")

    def test_issued_at_equal_to_mark_is_void(self) -> None:
        self.fixture.arm()
        self.put_mark(self.fixture.host_void_path, T0)
        self.assertEqual(self.detail(), "arm_record_voided")

    def test_one_second_after_mark_is_armed(self) -> None:
        self.fixture.arm()
        self.put_mark(self.fixture.host_void_path, T0 - 1)
        self.assertEqual(self.detail(), "armed")

    def test_each_mark_voids(self) -> None:
        self.fixture.arm()
        for path in (self.fixture.host_void_path, self.fixture.node_void_path, self.fixture.watchdog_void_path):
            with self.subTest(mark=str(path)):
                self.put_mark(path, T0)
                self.assertEqual(self.detail(), "arm_record_voided")
                path.unlink()
                self.assertEqual(self.detail(), "armed")

    def test_missing_mark_files_are_no_marks(self) -> None:
        self.fixture.arm()
        self.assertEqual(self.detail(), "armed")

    def test_missing_mark_directory_is_unreadable(self) -> None:
        self.fixture.arm()
        for path in (self.fixture.node_void_path, self.fixture.watchdog_void_path):
            with self.subTest(mark=str(path)):
                shutil.rmtree(path.parent)
                self.assertEqual(self.detail(), "void_mark_unreadable")
                path.parent.mkdir()
        self.assertEqual(self.detail(), "armed")

    def test_unreadable_mark_disarms(self) -> None:
        self.fixture.arm()
        for path in (self.fixture.host_void_path, self.fixture.node_void_path, self.fixture.watchdog_void_path):
            for content in (b"garbage\n", b"x" * 65, (common.format_utc(T0 + 3) + "\n").encode(), b"\xff" * 20):
                with self.subTest(mark=path.name, content=content[:10]):
                    path.write_bytes(content)
                    self.assertEqual(self.detail(), "void_mark_unreadable")
            path.unlink()
            path.mkdir()
            self.assertEqual(self.detail(), "void_mark_unreadable")
            path.rmdir()
        self.put_mark(self.fixture.host_void_path, T0 + 2)  # within the 2 s skew: readable, voids
        self.assertEqual(self.detail(), "arm_record_voided")

    def test_symlinked_node_mark_directory_disarms(self) -> None:
        self.fixture.arm()
        target = self.fixture.root / "other-dir"
        target.mkdir(mode=0o755)
        node_dir = self.fixture.node_void_path.parent
        node_dir.rmdir()
        node_dir.symlink_to(target)
        try:
            self.assertEqual(self.detail(), "void_mark_unreadable")
        finally:
            node_dir.unlink()
            node_dir.mkdir(mode=0o755)

    def test_unwritable_node_mark_directory_disarms(self) -> None:
        self.fixture.arm()
        directory = self.fixture.node_void_path.parent
        real_access = os.access

        def access(path, mode, *a, **k):
            if os.fspath(path) == os.fspath(directory) and mode & os.W_OK:
                return False
            return real_access(path, mode, *a, **k)

        with mock.patch.object(arm_gate.os, "access", access):
            self.assertEqual(self.detail(), "void_mark_unreadable")
        self.assertEqual(self.detail(), "armed")

    @unittest.skipIf(os.geteuid() == 0, "root can write any directory")
    def test_read_only_node_mark_directory_disarms_after_kill_switch(self) -> None:
        self.fixture.arm()
        directory = self.fixture.node_void_path.parent
        os.chmod(directory, 0o555)
        try:
            self.assertEqual(self.detail(), "void_mark_unreadable")
            self.fixture.kill_switch_path.write_text("stop\n")
            self.assertEqual(self.detail(), "kill_switch_active")
            self.fixture.kill_switch_path.unlink()
            self.assertEqual(self.detail(), "void_mark_unreadable")
        finally:
            os.chmod(directory, 0o755)

    def test_symlinked_mark_file_is_unreadable(self) -> None:
        target = self.fixture.node_void_path.parent / "elsewhere"
        target.write_text(common.format_utc(T0 - 10) + "\n")
        self.fixture.watchdog_void_path.symlink_to(target)
        self.assertEqual(common.read_void_mark(self.fixture.watchdog_void_path, T0), (None, False))
        self.fixture.arm()
        self.assertEqual(self.detail(), "void_mark_unreadable")

    def test_fifo_mark_file_is_unreadable_without_blocking(self) -> None:
        os.mkfifo(self.fixture.host_void_path)
        started = time.monotonic()
        self.assertEqual(common.read_void_mark(self.fixture.host_void_path, T0), (None, False))
        self.assertLess(time.monotonic() - started, 2)
        self.fixture.arm()
        self.assertEqual(self.detail(), "void_mark_unreadable")

    def test_mark_written_is_read_back(self) -> None:
        path = self.fixture.node_void_path
        self.assertTrue(common.raise_void_mark(path, T0))
        self.assertEqual(path.read_bytes(), (common.format_utc(T0) + "\n").encode())
        self.assertFalse(common.raise_void_mark(path, T0 - 5))
        self.assertEqual(common.read_void_mark(path, T0), (T0, True))
        self.assertEqual(sorted(p.name for p in path.parent.iterdir()), ["VOID_BEFORE", "VOID_BEFORE.lock"])
        self.assertEqual(common.read_void_mark(None, T0), (None, True))

    def test_restored_old_record_stays_void(self) -> None:
        old = self.fixture.arm()
        self.gate.disarm(actor="owner", reason="end the arm")
        self.clock.value += 1
        self.fixture.arm()
        self.assertEqual(self.detail(), "armed")
        self.fixture.write(old)
        self.assertEqual(self.detail(), "arm_record_voided")

    def signer_paths(self) -> signer.Paths:
        return signer.paths_for(
            self.root, self.tmp / "etc-vertex-arm", self.tmp / "signer.lock",
            mark_owner=(os.getuid(), os.getgid()), key_owner_uid=os.getuid(),
        )

    def run_signer(self, paths: signer.Paths, *argv: str) -> tuple[int, dict]:
        docker_status = {"schema": "nautilus-arm-status-v1", "image_version": VERSION}

        def docker(argv, timeout):
            return (0, "0123456789ab running\n") if argv[1] == "ps" else (0, json.dumps(docker_status))

        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = signer.main(list(argv), paths=paths, docker=docker, openssl=OPENSSL,
                               clock=lambda: self.clock.value + (time.monotonic() - self.started),
                               euid=lambda: 0)
        return code, json.loads(out.getvalue())

    def test_signer_arm_voids_previous_record_without_disarm(self) -> None:
        paths = self.signer_paths()
        paths.key_dir.mkdir(mode=0o700)
        shutil.copy(ArmFixture.KEYS["main"], paths.private_key)
        os.chmod(paths.private_key, 0o600)
        self.started = time.monotonic()
        argv = ("arm", "--by", "owner-cli", "--reason", "weekly arm for the approved plan",
                "--confirm-image-version", VERSION, "--json")
        self.assertEqual(self.run_signer(paths, *argv)[0], 0)
        first = self.fixture.armed_path.read_bytes()
        self.assertEqual(self.detail(self.fixture.gate(clock=lambda: self.clock.value + 5)), "armed")
        self.assertEqual(self.run_signer(paths, *argv)[0], 0)  # waits for the next second
        gate = self.fixture.gate(clock=lambda: self.clock.value + 5)
        self.assertEqual(self.detail(gate), "armed")
        self.fixture.write(first)
        self.assertEqual(self.detail(gate), "arm_record_voided")

    def test_signer_disarm_leaves_node_and_watchdog_marks_alone(self) -> None:
        paths = self.signer_paths()
        self.fixture.node_void_path.write_text("garbage")
        future = (common.format_utc(T0 + 3600) + "\n").encode()
        self.fixture.watchdog_void_path.write_bytes(future)
        self.started = time.monotonic()
        code, _ = self.run_signer(paths, "disarm", "--by", "owner", "--reason", "stop now", "--json")
        self.assertEqual(code, 0)
        self.assertEqual(self.fixture.node_void_path.read_text(), "garbage")
        self.assertEqual(self.fixture.watchdog_void_path.read_bytes(), future)
        self.assertFalse(self.fixture.node_void_path.with_name("VOID_BEFORE.lock").exists())
        self.assertFalse(self.fixture.watchdog_void_path.with_name("VOID_BEFORE.lock").exists())
        self.assertIsNotNone(common.read_void_mark(self.fixture.host_void_path, int(self.clock()) + 10)[0])


class VoidMarkWriteSafetyTest(GateCase):
    """raise_void_mark follows no symlink in the mark directory and never moves a mark earlier."""

    def setUp(self) -> None:
        super().setUp()
        self.path = self.fixture.node_void_path
        self.outside = self.tmp / "outside-file"
        self.outside.write_bytes(b"precious\n")
        os.chmod(self.outside, 0o600)

    def assert_outside_untouched(self) -> None:
        self.assertEqual(self.outside.read_bytes(), b"precious\n")
        self.assertEqual(os.stat(self.outside).st_mode & 0o777, 0o600)

    def test_symlink_at_lock_is_refused(self) -> None:
        os.symlink(self.outside, self.path.with_name("VOID_BEFORE.lock"))
        with self.assertRaises(OSError):
            common.raise_void_mark(self.path, T0)
        self.assert_outside_untouched()
        self.assertFalse(self.path.exists())

    def test_symlink_at_temp_name_is_skipped(self) -> None:
        planted = self.path.with_name(".VOID_BEFORE.planted.tmp")
        os.symlink(self.outside, planted)
        tokens = iter(["planted", "fresh"])
        with mock.patch.object(common, "_temp_token", lambda: next(tokens)):
            self.assertTrue(common.raise_void_mark(self.path, T0))
        self.assert_outside_untouched()
        self.assertTrue(planted.is_symlink())
        self.assertEqual(common.read_void_mark(self.path, T0), (T0, True))
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o644)
        self.assertFalse(self.path.with_name(".VOID_BEFORE.fresh.tmp").exists())

    def test_no_free_temp_name_is_refused(self) -> None:
        os.symlink(self.outside, self.path.with_name(".VOID_BEFORE.planted.tmp"))
        with mock.patch.object(common, "_temp_token", lambda: "planted"):
            with self.assertRaises(OSError):
                common.raise_void_mark(self.path, T0)
        self.assert_outside_untouched()
        self.assertFalse(self.path.exists())

    def test_symlink_at_mark_is_refused(self) -> None:
        os.symlink(self.outside, self.path)
        with self.assertRaises(OSError):
            common.raise_void_mark(self.path, T0)
        self.assert_outside_untouched()
        self.assertTrue(self.path.is_symlink())

    def test_symlinked_mark_directory_is_refused(self) -> None:
        target = self.tmp / "elsewhere"
        target.mkdir()
        shutil.rmtree(self.path.parent)
        os.symlink(target, self.path.parent)
        with self.assertRaises(OSError):
            common.raise_void_mark(self.path, T0)
        self.assertEqual(list(target.iterdir()), [])

    def test_hard_linked_lock_is_refused(self) -> None:
        os.link(self.outside, self.path.with_name("VOID_BEFORE.lock"))
        with self.assertRaises(OSError):
            common.raise_void_mark(self.path, T0)
        self.assert_outside_untouched()

    def test_directory_of_another_owner_is_refused(self) -> None:
        with self.assertRaises(OSError):
            common.raise_void_mark(self.path, T0, owner=(os.getuid() + 1, os.getgid()))
        self.assertEqual(list(self.path.parent.iterdir()), [])

    def test_owner_is_set_on_descriptors(self) -> None:
        owner = (os.getuid(), os.getgid())
        self.assertTrue(common.raise_void_mark(self.path, T0, owner=owner))
        for path in (self.path, self.path.with_name("VOID_BEFORE.lock")):
            info = os.stat(path)
            self.assertEqual((info.st_uid, info.st_gid), owner)
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o644)

    def test_unparseable_mark_is_replaced(self) -> None:
        for content in (b"garbage", b"x" * 65, b"\xff" * 20):
            with self.subTest(content=content[:8]):
                self.path.write_bytes(content)
                self.assertTrue(common.raise_void_mark(self.path, T0))
                self.assertEqual(common.read_void_mark(self.path, T0), (T0, True))

    def test_clock_step_back_keeps_the_later_mark(self) -> None:
        later = T0 + 3600  # written before the host clock stepped back by an hour
        self.path.write_text(common.format_utc(later) + "\n")
        self.assertFalse(common.raise_void_mark(self.path, T0))
        self.assertEqual(self.path.read_text(), common.format_utc(later) + "\n")
        self.assertTrue(common.raise_void_mark(self.path, later + 1))
        self.assertEqual(self.path.read_text(), common.format_utc(later + 1) + "\n")

    def test_gate_stays_disarmed_until_the_clock_passes_a_future_mark(self) -> None:
        later = T0 + 3600
        self.path.write_text(common.format_utc(later) + "\n")
        self.clock.value += 10
        self.fixture.arm(issued_at=T0 + 5)  # issued between the stepped-back clock and the mark
        status = self.gate.observe()
        self.assertFalse(status.armed)
        self.assertEqual(status.detail, "void_mark_unreadable")
        self.assertEqual(self.path.read_text(), common.format_utc(later) + "\n")
        events = [json.loads(line)["event"] for line in self.fixture.audit_path.read_text().splitlines()] \
            if self.fixture.audit_path.exists() else []
        self.assertNotIn("void_mark_repaired", events)
        self.clock.value = later + 10
        self.assertEqual(self.detail(), "arm_record_voided")


class DerivedPathTest(GateCase):
    def test_paths_derived_from_arm_directory(self) -> None:
        self.fixture.arm()
        gate = arm_gate.ArmGate(self.fixture.armed_path, VERSION, clock=self.clock)
        self.assertEqual(gate.kill_switch_path, self.fixture.kill_switch_path)
        self.assertEqual(gate.node_void_path, self.fixture.node_void_path)
        self.assertEqual(gate.watchdog_void_path, self.fixture.watchdog_void_path)
        self.assertEqual(gate.host_void_path, self.fixture.host_void_path)
        self.assertEqual(gate.public_key_path, self.fixture.public_key_path)
        self.assertTrue(gate.status().armed)

    def test_old_record_path_is_disarmed(self) -> None:
        old = self.root / "data" / "nautilus" / "ARMED"
        old.write_text(json.dumps({
            "schema": "nautilus-arm-record-v1", "armed": True, "armed_at": "2030-01-01T00:00:00Z",
            "armed_by": "owner", "reason": "old style record", "image_version": VERSION, "audit_id": "x",
        }))
        status = arm_gate.ArmGate(old, VERSION, clock=self.clock).status()
        self.assertFalse(status.armed)
        self.assertIn(status.detail, ("invalid_arm_record", "arm_signature_unchecked", "void_mark_unreadable"))
        self.fixture.write(self.fixture.sign())
        shutil.copy(self.fixture.armed_path, old)
        status = arm_gate.ArmGate(old, VERSION, clock=self.clock).status()
        self.assertIn(status.detail, ("arm_signature_unchecked", "void_mark_unreadable"))

    def test_ignored_void_mark_fails(self) -> None:
        self.fixture.arm()
        self.fixture.node_void_path.write_text(common.format_utc(T0) + "\n")
        gate = arm_gate.ArmGate(self.fixture.armed_path, VERSION, clock=self.clock)
        self.assertEqual(gate.status().detail, "arm_record_voided")

    def test_gate_from_env(self) -> None:
        self.fixture.arm()
        env = {**self.fixture.env(), "NAUTILUS_IMAGE_VERSION": "x"}
        gate = arm_gate.gate_from_env(env)
        self.assertEqual(gate.public_key_path, self.fixture.public_key_path)
        self.assertEqual(gate.node_void_path, self.fixture.node_void_path)
        gate = arm_gate.gate_from_env({"NAUTILUS_IMAGE_VERSION": "x"})
        self.assertEqual(gate.armed_path, Path("./arm/ARMED"))
        self.assertEqual(gate.kill_switch_path, Path("./data/KILL_SWITCH"))
        self.assertEqual(gate.node_void_path, Path("./arm-state/node/VOID_BEFORE"))
        source = (HERE / "runtime" / "nautilus" / "arm_gate.py").read_text()
        self.assertNotIn("./data/nautilus/ARMED", source)


class KillSwitchTest(GateCase):
    def kill(self) -> None:
        self.fixture.kill_switch_path.write_text("stop\n")

    def node_mark(self) -> int | None:
        return common.read_void_mark(self.fixture.node_void_path, int(self.clock()))[0]

    def test_kill_switch_detail(self) -> None:
        self.kill()
        self.assertEqual(self.detail(), "kill_switch_active")  # also without a record
        self.fixture.arm()
        status = self.gate.status()
        self.assertEqual((status.armed, status.detail, status.kill_switch_active), (False, "kill_switch_active", True))

    def test_status_writes_no_persistent_state(self) -> None:
        self.fixture.arm(image_version="img-0")
        self.kill()
        before = self.tree()
        for _ in range(3):
            self.gate.status()
        self.assertEqual(self.tree(), before)

    def test_observe_writes_node_mark_and_removal_does_not_rearm(self) -> None:
        self.fixture.arm()
        self.kill()
        self.clock.value += 3
        self.assertEqual(self.gate.observe().detail, "kill_switch_active")
        self.assertEqual(self.node_mark(), T0 + 3)
        self.fixture.kill_switch_path.unlink()
        self.assertEqual(self.detail(), "arm_record_voided")
        event = [e for e in self.audit_events() if e["event"] == "arm_voided"][0]
        self.assertEqual(event["reason"], "kill_switch_active")
        self.assertEqual(event["void_before"], common.format_utc(T0 + 3))

    def test_require_armed_writes_mark_under_kill_switch(self) -> None:
        self.fixture.arm()
        self.kill()
        with self.assertRaises(arm_gate.DisarmedError):
            self.gate.require_armed("placeOrder", "test", allow_expired=True)
        self.assertEqual(self.node_mark(), T0)

    def test_observe_writes_once_per_record(self) -> None:
        self.fixture.arm()
        self.kill()
        for _ in range(3):
            self.clock.value += 1
            self.gate.observe()
        self.assertEqual(self.node_mark(), T0 + 1)
        self.assertEqual(len([e for e in self.audit_events() if e["event"] == "arm_voided"]), 1)

    def test_kill_switch_stat_error_counts_as_active(self) -> None:
        self.fixture.arm()
        with mock.patch.object(common.os, "stat", side_effect=PermissionError("denied")):
            self.assertTrue(common.kill_switch_present(self.fixture.kill_switch_path))
        self.assertFalse(common.kill_switch_present(self.fixture.kill_switch_path / "below-a-file"))
        self.assertFalse(common.kill_switch_present(None))
        gate = self.fixture.gate(kill_switch_path=self.root / "data" / "ARMED-not-a-dir" / "KILL_SWITCH")
        self.assertEqual(self.detail(gate), "armed")

    def test_node_mark_unreadable_is_repaired_by_observe(self) -> None:
        self.fixture.arm()
        self.fixture.node_void_path.write_text("garbage")
        self.clock.value += 2
        self.assertEqual(self.gate.observe().detail, "void_mark_unreadable")
        self.assertEqual(self.node_mark(), T0 + 2)
        self.assertEqual(self.detail(), "arm_record_voided")
        self.assertIn("void_mark_repaired", [e["event"] for e in self.audit_events()])

    def test_mark_write_failure_is_audited(self) -> None:
        self.fixture.arm()
        self.kill()
        with mock.patch.object(common, "raise_void_mark", side_effect=OSError("void mark lock busy")):
            self.assertEqual(self.gate.observe().detail, "kill_switch_active")
        self.assertEqual(self.audit_events()[-1]["event"], "void_mark_write_failed")
        self.fixture.audit_path.unlink()
        self.fixture.audit_path.mkdir()  # the audit write fails too: still no exception
        with mock.patch.object(common, "raise_void_mark", side_effect=OSError("busy")):
            self.assertEqual(self.gate.observe().detail, "kill_switch_active")

    def test_kill_switch_during_verify_fault_voids(self) -> None:
        self.fixture.arm()
        self.kill()
        gate = self.fixture.gate(openssl=self.script("sleepy", "sleep 10"), verify_timeout=0.2)
        self.assertEqual(gate.observe().detail, "kill_switch_active")
        self.assertEqual(self.node_mark(), T0)
        self.fixture.kill_switch_path.unlink()
        self.clock.value += 1
        self.assertEqual(self.detail(), "arm_record_voided")

    def test_kill_switch_on_expired_record_voids(self) -> None:
        self.fixture.arm()
        self.clock.value = T0 + LIFETIME + 5
        self.kill()
        self.gate.observe()
        self.assertEqual(self.node_mark(), T0 + LIFETIME + 5)
        self.fixture.kill_switch_path.unlink()
        self.assertEqual(self.detail(), "arm_record_voided")

    def test_watchdog_mark_corrupted_while_protection_runs(self) -> None:
        arm_gate.configure(self.gate)
        self.fixture.arm()
        self.fixture.watchdog_void_path.write_text("garbage")
        client = FakeClient()
        with self.assertRaises(arm_gate.DisarmedError) as caught:
            arm_gate.cancel_order(client, 1, source="synthetic-stops")
        self.assertIn("void_mark_unreadable", str(caught.exception))
        with self.assertRaises(arm_gate.DisarmedError):
            arm_gate.place_order(client, 1, SimpleNamespace(), SimpleNamespace(), source="synthetic-stops")
        self.assertEqual((client.placed, client.cancelled), ([], []))


class VerifierTest(GateCase):
    def test_openssl_missing_is_disarmed(self) -> None:
        self.fixture.arm()
        for openssl in (None, str(self.tmp / "no-such-openssl")):
            with self.subTest(openssl=openssl):
                self.assertEqual(self.detail(self.fixture.gate(openssl=openssl)), "arm_signature_unchecked")

    def test_openssl_timeout_is_disarmed(self) -> None:
        self.fixture.arm()
        gate = self.fixture.gate(openssl=self.script("sleepy", "sleep 10"), verify_timeout=1.0)
        started = time.monotonic()
        self.assertEqual(self.detail(gate), "arm_signature_unchecked")
        self.assertLess(time.monotonic() - started, 1.5)

    def test_openssl_exit_zero_without_text_is_disarmed(self) -> None:
        self.fixture.arm()
        self.assertEqual(self.detail(self.fixture.gate(openssl=self.script("quiet", "exit 0"))),
                         "arm_signature_unchecked")

    def test_openssl_other_exit_is_disarmed(self) -> None:
        self.fixture.arm()
        self.assertEqual(self.detail(self.fixture.gate(openssl=self.script("three", "exit 3"))),
                         "arm_signature_unchecked")

    def test_fault_is_kept_for_back_off(self) -> None:
        self.fixture.arm()
        fake = self.script("count-fail", f'echo x >> "{self.counter}"\nexit 3')
        gate = self.fixture.gate(openssl=fake)
        self.assertEqual(self.detail(gate), "arm_signature_unchecked")
        self.clock.value += 9
        self.assertEqual(self.detail(gate), "arm_signature_unchecked")
        self.assertEqual(self.runs(), 1)
        self.clock.value += 1
        gate.status()
        self.assertEqual(self.runs(), 2)
        gate.retry_verify_now()
        gate.status()
        self.assertEqual(self.runs(), 3)

    def test_cache_hit_starts_no_process(self) -> None:
        self.fixture.arm()
        gate = self.fixture.gate(openssl=self.counting_openssl())
        for _ in range(3):
            self.assertTrue(gate.status().armed)
        self.assertEqual(self.runs(), 1)
        gate.retry_verify_now()  # nothing to retry: a clear answer stays cached
        gate.status()
        self.assertEqual(self.runs(), 1)

    def test_cache_key_includes_record_bytes(self) -> None:
        self.fixture.arm()
        gate = self.fixture.gate(openssl=self.counting_openssl())
        gate.status()
        self.clock.value += 1
        self.fixture.arm()
        self.assertTrue(gate.status().armed)
        self.assertEqual(self.runs(), 2)

    def test_cache_key_includes_public_key(self) -> None:
        self.fixture.arm()
        gate = self.fixture.gate(openssl=self.counting_openssl())
        gate.status()
        self.fixture.public_key_path.write_bytes(self.fixture.public_key_path.read_bytes() + b"\n")
        gate.status()
        self.assertEqual(self.runs(), 2)

    def test_failed_signature_is_cached_as_failure(self) -> None:
        raw = self.fixture.arm()
        signature = bytearray(base64.b64decode(envelope_of(raw)["signature"]))
        signature[5] ^= 0xFF
        self.fixture.write(with_envelope(raw, signature=b64(bytes(signature))))
        gate = self.fixture.gate(openssl=self.counting_openssl())
        for _ in range(3):
            self.clock.value += 20
            self.assertEqual(self.detail(gate), "invalid_arm_record")
        self.assertEqual(self.runs(), 1)

    def test_cached_result_still_checks_time_marks_and_kill_switch(self) -> None:
        self.fixture.arm()
        gate = self.fixture.gate(openssl=self.counting_openssl())
        self.assertEqual(self.detail(gate), "armed")
        self.fixture.kill_switch_path.write_text("x")
        self.assertEqual(self.detail(gate), "kill_switch_active")
        self.fixture.kill_switch_path.unlink()
        self.fixture.host_void_path.write_text(common.format_utc(T0) + "\n")
        self.assertEqual(self.detail(gate), "arm_record_voided")
        self.fixture.host_void_path.unlink()
        self.clock.value = T0 + LIFETIME
        self.assertEqual(self.detail(gate), "arm_record_expired")
        self.assertEqual(self.runs(), 1)

    def test_observe_runs_one_evaluation(self) -> None:
        self.fixture.arm()
        self.fixture.kill_switch_path.write_text("x")
        with mock.patch.object(self.gate, "_evaluate", wraps=self.gate._evaluate) as evaluate:
            self.gate.observe()
            self.gate.observe()
        self.assertEqual(evaluate.call_count, 2)

    def test_health_with_sleeping_openssl_answers_in_time(self) -> None:
        self.fixture.arm()
        arm_gate.configure(self.fixture.gate(openssl=self.script("sleepy", "sleep 10")))
        started = time.monotonic()
        status = arm_gate.current_observe()
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual(status.detail, "arm_signature_unchecked")
        arm_gate.configure(None)
        self.assertEqual(arm_gate.current_observe().detail, "gate_not_configured")


class OldPathTest(GateCase):
    def test_record_at_old_path_is_ignored(self) -> None:
        old = self.root / "data" / "nautilus" / "ARMED"
        shutil.copy(self.fixture.public_key_path, self.tmp / "keep.pem")
        old.write_bytes(self.fixture.sign())
        self.assertEqual(self.detail(), "no_arm_record")

    def test_v1_record_at_new_path_is_invalid(self) -> None:
        self.fixture.write(json.dumps({
            "schema": "nautilus-arm-record-v1", "armed": True, "armed_at": "2030-01-01T00:00:00Z",
            "armed_by": "owner", "reason": "old style record", "image_version": VERSION, "audit_id": "x",
        }).encode())
        self.assertEqual(self.detail(), "invalid_arm_record")


class CliTest(GateCase):
    def run_cli(self, *argv: str, env: dict | None = None) -> tuple[int, dict]:
        import importlib

        sys.modules.setdefault("nautilus.arm_gate", arm_gate)
        cli = importlib.import_module("arm_cli_under_test") if "arm_cli_under_test" in sys.modules else None
        if cli is None:
            source = (HERE / "runtime" / "nautilus" / "arm_cli.py").read_text()
            cli = type(sys)("arm_cli_under_test")
            nautilus = type(sys)("nautilus")
            nautilus.arm_gate = arm_gate
            with mock.patch.dict(sys.modules, {"nautilus": nautilus, "nautilus.arm_gate": arm_gate}):
                exec(compile(source, "arm_cli.py", "exec"), cli.__dict__)
            sys.modules["arm_cli_under_test"] = cli
        out = io.StringIO()
        code = 0
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            try:
                code = cli.main(list(argv), env=env if env is not None else self.env())
            except SystemExit as exc:
                code = int(exc.code)
        text = out.getvalue()
        return code, json.loads(text) if text.strip() else {}

    def env(self) -> dict[str, str]:
        return {**self.fixture.env(), "NAUTILUS_IMAGE_VERSION": "img-cli"}

    def cli_version(self) -> str:
        return arm_gate.resolve_image_version({"NAUTILUS_IMAGE_VERSION": "img-cli"})

    def test_arm_cli_has_no_arm_command(self) -> None:
        code, _ = self.run_cli("arm", "--by", "owner", "--reason", "a reason here", "--confirm-image-version",
                               "x", "--json")
        self.assertEqual(code, 2)
        source = (HERE / "runtime" / "nautilus" / "arm_cli.py").read_text()
        self.assertNotIn("gate.arm(", source)
        gate_source = (HERE / "runtime" / "nautilus" / "arm_gate.py").read_text()
        for removed in ("def arm(", "_write_record", "_clear_record_for_kill_switch", "invalidate_stale_record",
                        "nautilus-arm-record-v1"):
            self.assertNotIn(removed, gate_source)

    def test_arm_cli_status_is_pure_and_reports_expiry(self) -> None:
        issued = int(time.time()) - 10
        self.fixture.arm(issued_at=issued, image_version=self.cli_version())
        self.fixture.kill_switch_path.write_text("x")
        before = self.tree()
        code, out = self.run_cli("status", "--json")
        self.assertEqual(code, 0)
        self.assertEqual(self.tree(), before)
        self.assertEqual(out["detail"], "kill_switch_active")
        self.fixture.kill_switch_path.unlink()
        code, out = self.run_cli("status", "--json")
        self.assertEqual((out["armed"], out["close_only"]), (True, False))
        self.assertEqual(out["expires_at"], common.format_utc(issued + LIFETIME))
        self.assertIn("record_id", out)

    def test_arm_cli_disarm_writes_node_mark(self) -> None:
        issued = int(time.time()) - 10
        self.fixture.arm(issued_at=issued, image_version=self.cli_version())
        code, out = self.run_cli("disarm", "--by", "owner", "--json")
        self.assertEqual(code, 0)
        self.assertEqual(out["detail"], "arm_record_voided")
        self.assertIn("audit_id", out)
        self.assertTrue(self.fixture.node_void_path.exists())
        self.assertTrue(self.fixture.armed_path.exists())
        self.assertEqual(self.run_cli("disarm", "--by", "bad actor!", "--json")[1]["error"], "invalid_actor")

    def test_arm_cli_disarm_write_failure(self) -> None:
        with mock.patch.object(common, "raise_void_mark", side_effect=OSError("void mark lock busy")):
            code, out = self.run_cli("disarm", "--by", "owner", "--json")
        self.assertEqual((code, out["schema"], out["error"]), (2, "nautilus-arm-error-v1", "write_failed"))

    def test_arm_read_output(self) -> None:
        issued = int(time.time()) - 10
        self.fixture.arm(issued_at=issued, image_version=self.cli_version())
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = arm_gate.main(["arm-read", "--json"], env=self.env())
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out.getvalue()), {
            "schema": "vertex-exec-arm-read-v1", "armed": True, "kill_switch_active": False,
            "detail": "armed", "expires_at": common.format_utc(issued + LIFETIME),
        })
        out = io.StringIO()
        with contextlib.redirect_stdout(out), mock.patch.object(arm_gate, "arm_read", side_effect=RuntimeError):
            code = arm_gate.main(["arm-read", "--json"], env=self.env())
        self.assertEqual((code, json.loads(out.getvalue())), (3, {"error": "unexpected", "detail": "RuntimeError"}))


if __name__ == "__main__":
    unittest.main()
