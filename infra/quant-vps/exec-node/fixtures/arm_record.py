"""Test support: signed arm records made with the host signer's own functions.

One key pair per test class (``ArmFixture.setup_class_keys()`` in
``setUpClass``), one ``ArmFixture`` per test case. Signing and verification
use the real ``openssl`` binary; without it the import stops the run (a
skipped test would hide the main check).
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, ClassVar

sys.dont_write_bytecode = True
EXEC_NODE = Path(__file__).resolve().parents[1]
RECOVERY = EXEC_NODE.parent / "recovery"
for _path in (EXEC_NODE / "runtime" / "nautilus", RECOVERY):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

import arm_gate  # noqa: E402
import arm_record_common as common  # noqa: E402
import vertex_arm_signer  # noqa: E402

OPENSSL = shutil.which("openssl") or ""
if not OPENSSL:
    raise SystemExit("openssl binary required for the arm record tests")

SIGNING_CONTEXT = vertex_arm_signer.SIGNING_CONTEXT
LIFETIME = vertex_arm_signer.LIFETIME_SECONDS
RECORD_ID = "0b7e5f4a-1c2d-4e3f-8a9b-0c1d2e3f4a5b"
AUDIT_ID = "6f1c2b9e-0d4e-4a8f-9b1c-2a3d4e5f6a7b"


class ArmFixture:
    KEYS: ClassVar[dict[str, Path]] = {}
    _KEY_DIR: ClassVar[tempfile.TemporaryDirectory | None] = None

    @classmethod
    def setup_class_keys(cls) -> None:
        """Make the key pair once; call from ``setUpClass``."""

        if cls.KEYS:
            return
        cls._KEY_DIR = tempfile.TemporaryDirectory(prefix="arm-fixture-keys-")
        base = Path(cls._KEY_DIR.name)
        for name in ("main", "other"):
            private = base / f"{name}.pem"
            vertex_arm_signer.openssl_genpkey(OPENSSL, private, 10)
            os.chmod(private, 0o600)
            public = base / f"{name}.pub.pem"
            public.write_bytes(vertex_arm_signer.openssl_pubout(OPENSSL, private, 10))
            cls.KEYS[name] = private
            cls.KEYS[f"{name}.pub"] = public

    def __init__(
        self, root: Path, image_version: str, *, clock: Callable[[], float] = time.time
    ) -> None:
        self.setup_class_keys()
        self.root = Path(root)
        self.image_version = image_version
        self.clock = clock
        for sub in ("arm", "arm-state/node", "arm-state/watchdog", "data/nautilus"):
            (self.root / sub).mkdir(parents=True, exist_ok=True)
        self.armed_path = self.root / "arm" / "ARMED"
        self.public_key_path = self.root / "arm" / "arm-signing-public.pem"
        self.host_void_path = self.root / "arm" / "VOID_BEFORE"
        self.node_void_path = self.root / "arm-state" / "node" / "VOID_BEFORE"
        self.watchdog_void_path = self.root / "arm-state" / "watchdog" / "VOID_BEFORE"
        self.kill_switch_path = self.root / "data" / "KILL_SWITCH"
        self.audit_path = self.root / "data" / "nautilus" / "arm-audit.jsonl"
        shutil.copy(self.KEYS["main.pub"], self.public_key_path)

    def gate(self, **overrides: Any) -> arm_gate.ArmGate:
        kwargs: dict[str, Any] = {
            "audit_path": self.audit_path,
            "kill_switch_path": self.kill_switch_path,
            "public_key_path": self.public_key_path,
            "host_void_path": self.host_void_path,
            "node_void_path": self.node_void_path,
            "watchdog_void_path": self.watchdog_void_path,
            "clock": self.clock,
        }
        kwargs.update(overrides)
        armed_path = kwargs.pop("armed_path", self.armed_path)
        image_version = kwargs.pop("image_version", self.image_version)
        return arm_gate.ArmGate(armed_path, image_version, **kwargs)

    def payload(
        self,
        *,
        issued_at: int | None = None,
        expires_at: int | None = None,
        image_version: str | None = None,
        armed_by: str = "owner-test",
        reason: str = "fixture arm for tests",
        payload_overrides: dict[str, Any] | None = None,
    ) -> bytes:
        issued = int(self.clock()) if issued_at is None else issued_at
        fields: dict[str, Any] = {
            "armed_by": armed_by,
            "audit_id": AUDIT_ID,
            "expires_at": common.format_utc(issued + LIFETIME if expires_at is None else expires_at),
            "image_version": self.image_version if image_version is None else image_version,
            "issued_at": common.format_utc(issued),
            "reason": reason,
            "record_id": RECORD_ID,
        }
        fields.update(payload_overrides or {})
        fields = {key: value for key, value in fields.items() if value is not None}
        return json.dumps(fields, sort_keys=True, separators=(",", ":")).encode("ascii")

    def sign(
        self,
        *,
        raw_payload: bytes | None = None,
        key: Path | None = None,
        context: bytes = SIGNING_CONTEXT,
        key_id: str | None = None,
        **payload_kwargs: Any,
    ) -> bytes:
        """A complete ``ARMED`` file. ``raw_payload`` replaces the payload bytes."""

        payload = raw_payload if raw_payload is not None else self.payload(**payload_kwargs)
        private = key or self.KEYS["main"]
        signature = vertex_arm_signer.sign(OPENSSL, private, context + payload, 10)
        if key_id is None:
            public = vertex_arm_signer.openssl_pubout(OPENSSL, private, 10)
            key_id = common.public_key_id(public)
        assert key_id is not None
        return vertex_arm_signer.build_record(key_id, payload, signature)

    def write(self, record: bytes) -> None:
        self.armed_path.write_bytes(record)

    def arm(self, **kwargs: Any) -> bytes:
        record = self.sign(**kwargs)
        self.write(record)
        return record

    def other_key(self) -> Path:
        return self.KEYS["other"]

    def env(self, *, with_record: bool = True) -> dict[str, str]:
        if not with_record:
            self.armed_path.unlink(missing_ok=True)
        return {
            "NAUTILUS_ARMED_PATH": str(self.armed_path),
            "NAUTILUS_ARM_PUBLIC_KEY_PATH": str(self.public_key_path),
            "NAUTILUS_ARM_HOST_VOID_PATH": str(self.host_void_path),
            "NAUTILUS_ARM_NODE_VOID_PATH": str(self.node_void_path),
            "NAUTILUS_ARM_WATCHDOG_VOID_PATH": str(self.watchdog_void_path),
            "KILL_SWITCH_PATH": str(self.kill_switch_path),
            "NAUTILUS_ARM_AUDIT_PATH": str(self.audit_path),
        }


def envelope_of(record: bytes) -> dict[str, Any]:
    return json.loads(record)


def with_envelope(record: bytes, **changes: Any) -> bytes:
    data = envelope_of(record)
    data.update(changes)
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode("ascii") + b"\n"


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")
