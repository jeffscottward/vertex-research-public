#!/usr/bin/env python3
"""Host arm signer: the only writer of the signed Nautilus arm record.

Runs as root on the trading host (Python 3.10 or later, standard library and
the ``openssl`` binary only). The Ed25519 private key lives in
``/etc/vertex-arm`` (root-only, outside every container mount). The node reads
the record ``<root>/arm/ARMED`` through a read-only mount and checks its
signature, its 7-day lifetime and the void marks.

Commands (one JSON line on stdout; exit 0 done, 2 refused, 3 failed, 4 the arm
record was written but the node status could not be read back):

  init-key [--rotate] --json
  arm --by <actor> --reason <text> --confirm-image-version <version> --json
  disarm --by <actor> --reason <text> --json

``arm`` renews the record when the node is already armed: the new record
replaces the old one and the host void mark makes every earlier record void.
``disarm`` needs no key, no running node and no signer lock.

Run as: /usr/bin/python3 -I -W ignore /opt/vertex-ibkr-recovery/vertex_arm_signer.py ...
"""

from __future__ import annotations

import argparse
import base64
import binascii
import fcntl
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

# -I leaves the script directory out of sys.path; the shared module is installed next to this file.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import arm_record_common as common  # noqa: E402

RUNTIME_ROOT = Path("/opt/vertex-exec-node")
DOCKER = "/usr/bin/docker"
OPENSSL = "/usr/bin/openssl"
TOOL_ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C.UTF-8"}

ARM_DEADLINE_SECONDS = 11.0
DISARM_DEADLINE_SECONDS = 10.0
DISARM_READBACK_MIN_SECONDS = 7.0
SIGNER_LOCK_WAIT_SECONDS = 5.0
MARK_LOCK_WAIT_SECONDS = 2.0
ARM_MARK_WAIT_SECONDS = 2.0
MARK_POLL_SECONDS = 0.2
LIFETIME_SECONDS = 604800
DOCKER_PS_TIMEOUT = 3.0
DOCKER_EXEC_TIMEOUT = 3.5
OPENSSL_TIMEOUT = 2.0
OUTPUT_MAX_BYTES = 65536
RECORD_MAX_BYTES = 16384

SIGNING_CONTEXT = b"vertex-nautilus-arm-record-v2\n"
RECORD_SCHEMA = "nautilus-arm-record-v2"
STATUS_SCHEMA = "nautilus-arm-status-v1"
ERROR_SCHEMA = "nautilus-arm-error-v1"
KEY_SCHEMA = "vertex-arm-signer-key-v1"
AUDIT_SCHEMA = "vertex-arm-signer-audit-v1"

ACTOR_RE = re.compile(r"[A-Za-z0-9_.@][A-Za-z0-9_.@-]{0,63}")
IMAGE_VERSION_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+:-]{0,63}")
CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")
CID_RE = re.compile(r"[0-9a-f]{12,64}")
ARM_REASON_MIN = 10
DISARM_REASON_MIN = 1
REASON_MAX = 280

NODE_PS_ARGV = (
    DOCKER, "ps", "-a",
    "--filter", "label=com.docker.compose.service=nautilus-trader",
    "--filter", "label=com.docker.compose.oneoff=False",
    "--format", "{{.ID}} {{.State}}",
)
NODE_STATUS_TAIL = ("python", "-m", "nautilus.arm_cli", "status", "--json")


@dataclass(frozen=True)
class Paths:
    key_dir: Path
    private_key: Path
    arm_dir: Path
    record: Path
    public_key: Path
    host_void: Path
    audit: Path
    node_void: Path
    watchdog_void: Path
    kill_switch: Path
    legacy_record: Path
    lock: Path
    mark_owner: tuple[int, int]
    key_owner_uid: int


def paths_for(root: Path, key_dir: Path, lock: Path, *, mark_owner: tuple[int, int],
              key_owner_uid: int) -> Paths:
    arm_dir = root / "arm"
    return Paths(
        key_dir=key_dir,
        private_key=key_dir / "signing-key.pem",
        arm_dir=arm_dir,
        record=arm_dir / "ARMED",
        public_key=arm_dir / "arm-signing-public.pem",
        host_void=arm_dir / "VOID_BEFORE",
        audit=arm_dir / "arm-audit.log",
        node_void=root / "arm-state" / "node" / "VOID_BEFORE",
        watchdog_void=root / "arm-state" / "watchdog" / "VOID_BEFORE",
        kill_switch=root / "data" / "KILL_SWITCH",
        legacy_record=root / "data" / "nautilus" / "ARMED",
        lock=lock,
        mark_owner=mark_owner,
        key_owner_uid=key_owner_uid,
    )


DEFAULT_PATHS = paths_for(
    RUNTIME_ROOT, Path("/etc/vertex-arm"), Path("/run/lock/vertex-arm-signer.lock"),
    mark_owner=(10001, 10001), key_owner_uid=0,
)

DockerRun = Callable[[list, float], "tuple[int, str]"]


@dataclass(frozen=True)
class Context:
    paths: Paths
    docker: DockerRun
    openssl: str
    clock: Callable[[], float]
    euid: Callable[[], int]
    started: float

    def left(self, deadline: float) -> float:
        return self.started + deadline - self.clock()


class SignerError(Exception):
    """A refusal (exit 2) or a failure (exit 3 or 4) with a stable code."""

    def __init__(self, code: str, detail: str, exit_code: int = 2) -> None:
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail
        self.exit_code = exit_code


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> None:  # type: ignore[override]
        raise SignerError("usage", message, 2)


# -- validation ---------------------------------------------------------------

def valid_actor(value: object) -> bool:
    return isinstance(value, str) and bool(ACTOR_RE.fullmatch(value))


def valid_reason(value: object, minimum: int) -> bool:
    return (
        isinstance(value, str)
        and minimum <= len(value) <= REASON_MAX
        and not CTRL_RE.search(value)
        and value == value.strip()
        and not value.startswith("-")
    )


def valid_image_version(value: object) -> bool:
    return isinstance(value, str) and bool(IMAGE_VERSION_RE.fullmatch(value))


# -- record bytes ---------------------------------------------------------------

def build_payload(*, record_id: str, issued_at: int, armed_by: str, reason: str,
                  image_version: str, audit_id: str) -> bytes:
    payload = {
        "armed_by": armed_by,
        "audit_id": audit_id,
        "expires_at": common.format_utc(issued_at + LIFETIME_SECONDS),
        "image_version": image_version,
        "issued_at": common.format_utc(issued_at),
        "reason": reason,
        "record_id": record_id,
    }
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def build_record(key_id: str, payload: bytes, signature: bytes) -> bytes:
    envelope = {
        "key_id": key_id,
        "payload": base64.b64encode(payload).decode("ascii"),
        "schema": RECORD_SCHEMA,
        "signature": base64.b64encode(signature).decode("ascii"),
    }
    return json.dumps(envelope, sort_keys=True, separators=(",", ":")).encode("ascii") + b"\n"


def record_issued_at(path: Path) -> int | None:
    """``issued_at`` of the record at ``path`` when it decodes (signature not checked)."""

    try:
        with open(path, "rb") as handle:
            raw = handle.read(RECORD_MAX_BYTES + 1)
        envelope = json.loads(raw)
        payload = json.loads(base64.b64decode(envelope["payload"], validate=True))
        return common.parse_utc(payload["issued_at"])
    except (OSError, ValueError, TypeError, KeyError, binascii.Error):
        return None


# -- external programs ----------------------------------------------------------

def openssl_genpkey(openssl: str, out: Path, timeout: float) -> None:
    result = subprocess.run(
        [openssl, "genpkey", "-algorithm", "ed25519", "-out", str(out)],
        shell=False, stdin=subprocess.DEVNULL, capture_output=True,
        env=dict(TOOL_ENV), timeout=timeout, check=False,
    )
    if result.returncode != 0:
        raise SignerError("sign_failed", "openssl genpkey failed", 3)


def openssl_pubout(openssl: str, key: Path, timeout: float) -> bytes:
    result = subprocess.run(
        [openssl, "pkey", "-in", str(key), "-pubout"],
        shell=False, stdin=subprocess.DEVNULL, capture_output=True,
        env=dict(TOOL_ENV), timeout=timeout, check=False,
    )
    if result.returncode != 0:
        raise SignerError("sign_failed", "openssl pkey failed", 3)
    return result.stdout


def sign(openssl: str, private_key: Path, message: bytes, timeout: float) -> bytes:
    with tempfile.TemporaryDirectory(prefix="vertex-arm-sign-") as work:
        message_path = Path(work) / "message"
        _write_private(message_path, message)
        result = subprocess.run(
            [openssl, "pkeyutl", "-sign", "-inkey", str(private_key), "-rawin", "-in", str(message_path)],
            shell=False, stdin=subprocess.DEVNULL, capture_output=True,
            env=dict(TOOL_ENV), timeout=timeout, check=False,
        )
    if result.returncode != 0 or len(result.stdout) != 64:
        raise SignerError("sign_failed", "openssl pkeyutl -sign failed", 3)
    return result.stdout


def verify(openssl: str, public_key: Path, message: bytes, signature: bytes, timeout: float) -> bool | None:
    try:
        with tempfile.TemporaryDirectory(prefix="vertex-arm-verify-") as work:
            message_path = Path(work) / "message"
            signature_path = Path(work) / "signature"
            _write_private(message_path, message)
            _write_private(signature_path, signature)
            result = subprocess.run(
                [openssl, "pkeyutl", "-verify", "-pubin", "-inkey", str(public_key), "-rawin",
                 "-in", str(message_path), "-sigfile", str(signature_path)],
                shell=False, stdin=subprocess.DEVNULL, capture_output=True,
                env=dict(TOOL_ENV), timeout=timeout, check=False,
            )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode == 0 and b"Signature Verified Successfully" in result.stdout:
        return True
    if result.returncode == 1 and b"Signature Verification Failure" in result.stdout:
        return False
    return None


def is_docker_argv(argv: object) -> bool:
    """True only for the two fixed docker forms the signer uses."""

    if not isinstance(argv, list) or not all(isinstance(item, str) for item in argv):
        return False
    if tuple(argv) == NODE_PS_ARGV:
        return True
    return (
        len(argv) == 3 + len(NODE_STATUS_TAIL)
        and argv[0] == DOCKER
        and argv[1] == "exec"
        and bool(CID_RE.fullmatch(argv[2]))
        and tuple(argv[3:]) == NODE_STATUS_TAIL
    )


def run_docker(argv: list, timeout: float) -> tuple[int, str]:
    if not is_docker_argv(argv):
        raise SignerError("node_unreadable", "docker command refused")
    result = subprocess.run(
        list(argv), shell=False, stdin=subprocess.DEVNULL, capture_output=True,
        env=dict(TOOL_ENV), timeout=timeout, check=False,
    )
    return result.returncode, result.stdout[:OUTPUT_MAX_BYTES].decode("utf-8", "replace")


def find_node(docker: DockerRun, timeout: float) -> str:
    try:
        code, out = docker(list(NODE_PS_ARGV), max(0.1, min(DOCKER_PS_TIMEOUT, timeout)))
    except Exception as exc:  # any docker fault reads as an unreadable node
        raise SignerError("node_unreadable", f"docker ps failed ({type(exc).__name__})") from exc
    if code != 0:
        raise SignerError("node_unreadable", "docker ps failed")
    rows = [line.split() for line in out.splitlines() if line.strip()]
    if not rows:
        raise SignerError("not_running", "no nautilus-trader container")
    if len(rows) > 1:
        raise SignerError("node_unreadable", "more than one nautilus-trader container")
    row = rows[0]
    if len(row) != 2 or not CID_RE.fullmatch(row[0]):
        raise SignerError("node_unreadable", "unexpected docker ps output")
    if row[1] != "running":
        raise SignerError("not_running", f"nautilus-trader is {row[1][:20]}")
    return row[0]


def node_status(docker: DockerRun, cid: str, timeout: float) -> dict:
    argv = [DOCKER, "exec", cid, *NODE_STATUS_TAIL]
    try:
        code, out = docker(argv, max(0.1, min(DOCKER_EXEC_TIMEOUT, timeout)))
    except Exception as exc:
        raise SignerError("node_unreadable", f"docker exec failed ({type(exc).__name__})") from exc
    try:
        data = json.loads(out)
    except ValueError:
        data = None
    if (
        code != 0
        or not isinstance(data, dict)
        or data.get("schema") != STATUS_SCHEMA
        or not isinstance(data.get("image_version"), str)
    ):
        raise SignerError("node_unreadable", "arm_cli status gave no status")
    return data


# -- files ----------------------------------------------------------------------

def _write_private(path: Path, data: bytes) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)


def _fsync_dir(directory: Path) -> None:
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_atomic(path: Path, data: bytes, mode: int, owner: tuple[int, int] | None = None) -> None:
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, mode)
        if owner is not None:
            os.chown(temporary, owner[0], owner[1])
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise
    _fsync_dir(path.parent)


def append_audit(path: Path, event: dict) -> None:
    line = json.dumps(
        {"schema": AUDIT_SCHEMA, "at": common.format_utc(int(time.time())), **event},
        sort_keys=True, separators=(",", ":"),
    )
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with os.fdopen(fd, "a", encoding="utf-8") as handle:
        handle.write(line + "\n")
        handle.flush()
        os.fsync(handle.fileno())


def _audit(ctx: Context, event: dict) -> None:
    """Best effort: a missing arm directory must not hide the result."""

    try:
        append_audit(ctx.paths.audit, {"audit_id": str(uuid.uuid4()), **event})
    except OSError:
        pass


class _SignerLock:
    def __init__(self, path: Path, wait: float) -> None:
        self.path = path
        self.wait = wait
        self.fd: int | None = None

    def __enter__(self) -> _SignerLock:
        try:
            self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        except OSError as exc:
            raise SignerError("busy", f"signer lock unavailable ({type(exc).__name__})") from exc
        deadline = time.monotonic() + self.wait
        while True:
            try:
                fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return self
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    os.close(self.fd)
                    self.fd = None
                    raise SignerError("busy", "another arm or init-key is running") from None
                time.sleep(0.05)

    def __exit__(self, *exc: object) -> None:
        if self.fd is not None:
            os.close(self.fd)


def _require_root(ctx: Context) -> None:
    if ctx.euid() != 0:
        raise SignerError("not_root", "the arm signer must run as root")


def _safe_dir(path: Path, mode: int, owner_uid: int) -> None:
    if not os.path.lexists(path):
        os.mkdir(path, mode)
        os.chmod(path, mode)
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode) or info.st_uid != owner_uid:
        raise SignerError("write_failed", f"{path.name} is not a directory owned by the key owner", 3)


def _now(ctx: Context) -> int:
    return int(ctx.clock())


def _raise_mark(path: Path, value: int) -> bool:
    """Raise the host void mark. The signer never writes the node or watchdog marks: their
    directories belong to the containers, and the host mark alone voids every record."""
    return common.raise_void_mark(path, value, lock_timeout=MARK_LOCK_WAIT_SECONDS)


def _mark_dir(path: Path, owner: tuple[int, int], key_owner_uid: int) -> None:
    """Create or fix one container void mark directory: a real directory of ``owner``, mode 0755.

    Docker creates a missing bind-mount source as root:root, where uid 10001 cannot write its
    mark; such a directory (owned by the key owner) is handed to ``owner``. Any other owner, a
    symlink or a non-directory is refused. Only the directory is touched, never a file in it.
    """
    if not os.path.lexists(path):
        os.mkdir(path, 0o700)
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if info.st_uid not in (owner[0], key_owner_uid):
            raise SignerError("write_failed", f"{path.name} void mark directory has another owner", 3)
        if (info.st_uid, info.st_gid) != owner:
            os.fchown(fd, owner[0], owner[1])
        os.fchmod(fd, 0o755)
    finally:
        os.close(fd)


# -- commands -------------------------------------------------------------------

def cmd_init_key(args: argparse.Namespace, ctx: Context) -> tuple[int, dict]:
    paths = ctx.paths
    _require_root(ctx)
    with _SignerLock(paths.lock, SIGNER_LOCK_WAIT_SECONDS):
        exists = os.path.lexists(paths.private_key)
        if not args.rotate and exists:
            raise SignerError("key_exists", "a signing key already exists; use --rotate to replace it")
        if args.rotate and not exists:
            raise SignerError("key_missing", "no signing key to rotate")
        try:
            _safe_dir(paths.key_dir, 0o700, paths.key_owner_uid)
            _safe_dir(paths.arm_dir, 0o755, paths.key_owner_uid)
            _safe_dir(paths.node_void.parent.parent, 0o755, paths.key_owner_uid)
            for mark in (paths.node_void, paths.watchdog_void):
                _mark_dir(mark.parent, paths.mark_owner, paths.key_owner_uid)
        except OSError as exc:
            raise SignerError("write_failed", f"key directories ({type(exc).__name__})", 3) from exc
        old_key_id = None
        if args.rotate:
            try:
                old_key_id = common.public_key_id(paths.public_key.read_bytes())
            except OSError:
                old_key_id = None
        new_key = paths.key_dir / ".signing-key.pem.new"
        try:
            new_key.unlink(missing_ok=True)
            previous = os.umask(0o077)
            try:
                openssl_genpkey(ctx.openssl, new_key, OPENSSL_TIMEOUT)
            finally:
                os.umask(previous)
            os.chmod(new_key, 0o600)
            public_pem = openssl_pubout(ctx.openssl, new_key, OPENSSL_TIMEOUT)
        except (OSError, subprocess.SubprocessError) as exc:
            new_key.unlink(missing_ok=True)
            raise SignerError("sign_failed", f"key generation failed ({type(exc).__name__})", 3) from exc
        except SignerError:
            new_key.unlink(missing_ok=True)
            raise
        key_id = common.public_key_id(public_pem)
        if key_id is None:
            new_key.unlink(missing_ok=True)
            raise SignerError("sign_failed", "the new key is not an Ed25519 key", 3)
        try:
            if args.rotate:
                _raise_mark(paths.host_void, _now(ctx))
                paths.record.unlink(missing_ok=True)
            write_atomic(paths.public_key, public_pem, 0o644)
            os.replace(new_key, paths.private_key)
            if not args.rotate:
                _raise_mark(paths.host_void, _now(ctx))
        except OSError as exc:
            raise SignerError("write_failed", f"key files ({type(exc).__name__})", 3) from exc
        event = {"event": "key_rotated" if args.rotate else "key_created", "key_id": key_id}
        if args.rotate:
            event["old_key_id"] = old_key_id
        _audit(ctx, event)
    return 0, {"schema": KEY_SCHEMA, "key_id": key_id, "public_key": str(paths.public_key),
               "rotated": bool(args.rotate)}


def _check_keys(paths: Paths) -> str:
    try:
        info = os.lstat(paths.private_key)
    except OSError as exc:
        raise SignerError("key_missing", "no signing key") from exc
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_uid != paths.key_owner_uid
        or stat.S_IMODE(info.st_mode) != 0o600
    ):
        raise SignerError("key_missing", "the signing key file is not a 0600 file of the key owner")
    try:
        with open(paths.public_key, "rb") as handle:
            pem = handle.read(4097)
    except OSError as exc:
        raise SignerError("key_missing", "no public key") from exc
    key_id = common.public_key_id(pem) if len(pem) <= 4096 else None
    if key_id is None:
        raise SignerError("key_missing", "the public key is not an Ed25519 key")
    return key_id


def _check_mark_dirs(paths: Paths) -> None:
    """Refuse unless the node and watchdog can write their own void marks."""

    for name, path in (("node", paths.node_void), ("watchdog", paths.watchdog_void)):
        try:
            st = os.lstat(path.parent)
        except OSError:
            raise SignerError("void_mark_unreadable", f"{name} void mark directory is missing") from None
        if (not stat.S_ISDIR(st.st_mode)
                or (st.st_uid, st.st_gid) != paths.mark_owner
                or (stat.S_IMODE(st.st_mode) & 0o700) != 0o700):
            raise SignerError("void_mark_unreadable",
                              f"{name} void mark directory must be a rwx directory owned by "
                              f"{paths.mark_owner[0]}:{paths.mark_owner[1]}")


def _read_marks_by_name(paths: Paths, now: int) -> dict[str, int | None]:
    marks: dict[str, int | None] = {}
    for name, path in (("host", paths.host_void), ("node", paths.node_void), ("watchdog", paths.watchdog_void)):
        value, readable = common.read_void_mark(path, now)
        if not readable:
            raise SignerError("void_mark_unreadable", f"{name} void mark cannot be read")
        marks[name] = value
    return marks


def cmd_arm(args: argparse.Namespace, ctx: Context) -> tuple[int, dict]:
    paths = ctx.paths
    if not valid_actor(args.by):
        raise SignerError("invalid_actor", "actor must match ^[A-Za-z0-9_.@][A-Za-z0-9_.@-]{0,63}$")
    if not valid_reason(args.reason, ARM_REASON_MIN):
        raise SignerError("invalid_reason", f"reason must be one line of {ARM_REASON_MIN}..{REASON_MAX} characters")
    if not valid_image_version(args.confirm_image_version):
        raise SignerError("invalid_image_version", "image version is not valid")
    _require_root(ctx)
    try:
        return _arm(args, ctx)
    except SignerError as exc:
        if exc.exit_code == 2:
            _audit(ctx, {"event": "arm_refused", "actor": args.by, "error": exc.code,
                         "image_version": args.confirm_image_version})
        raise


def _arm(args: argparse.Namespace, ctx: Context) -> tuple[int, dict]:
    paths = ctx.paths
    with _SignerLock(paths.lock, SIGNER_LOCK_WAIT_SECONDS):
        key_id = _check_keys(paths)
        _check_mark_dirs(paths)
        # Snapshot void marks ONCE before the initial kill-switch check and external
        # docker subprocess calls so an ABA kill-switch create+remove during docker
        # execution is still detected by watchdog/node void-mark advance.
        initial_marks = _read_marks_by_name(paths, _now(ctx))
        initial_watchdog_void = initial_marks["watchdog"]
        initial_node_void = initial_marks["node"]
        if common.kill_switch_present(paths.kill_switch):
            raise SignerError("kill_switch_active", "remove the kill switch first")
        cid = find_node(ctx.docker, ctx.left(ARM_DEADLINE_SECONDS))
        status = node_status(ctx.docker, cid, ctx.left(ARM_DEADLINE_SECONDS))
        if status["image_version"] != args.confirm_image_version:
            raise SignerError("version_mismatch", "confirmed image version does not match the running node")
        floor_values = [v for v in initial_marks.values() if v is not None]
        current = record_issued_at(paths.record)
        if current is not None:
            floor_values.append(current)
        floor = max(floor_values) if floor_values else None
        issued_at = _now(ctx)
        waits = 0
        while floor is not None and issued_at <= floor:
            if common.kill_switch_present(paths.kill_switch):
                raise SignerError("kill_switch_active", "remove the kill switch first")
            if waits * MARK_POLL_SECONDS >= ARM_MARK_WAIT_SECONDS:
                raise SignerError("void_mark_ahead", "a void mark or the current record is ahead of the clock")
            time.sleep(MARK_POLL_SECONDS)
            waits += 1
            issued_at = _now(ctx)
        record_id = str(uuid.uuid4())
        audit_id = str(uuid.uuid4())
        payload = build_payload(record_id=record_id, issued_at=issued_at, armed_by=args.by,
                                reason=args.reason, image_version=args.confirm_image_version,
                                audit_id=audit_id)
        message = SIGNING_CONTEXT + payload
        try:
            signature = sign(ctx.openssl, paths.private_key, message,
                             max(0.1, min(OPENSSL_TIMEOUT, ctx.left(ARM_DEADLINE_SECONDS))))
        except (OSError, subprocess.SubprocessError) as exc:
            raise SignerError("sign_failed", f"openssl sign failed ({type(exc).__name__})", 3) from exc
        checked = verify(ctx.openssl, paths.public_key, message, signature,
                         max(0.1, min(OPENSSL_TIMEOUT, ctx.left(ARM_DEADLINE_SECONDS))))
        if checked is not True:
            raise SignerError("key_mismatch", "the public key does not verify the new signature", 3)
        def _kill_switch_or_void_changed() -> bool:
            if common.kill_switch_present(paths.kill_switch):
                return True
            check_now = _now(ctx)
            cur_wd, wd_ok = common.read_void_mark(paths.watchdog_void, check_now)
            cur_nd, nd_ok = common.read_void_mark(paths.node_void, check_now)
            return (
                not wd_ok or not nd_ok
                or cur_wd != initial_watchdog_void
                or cur_nd != initial_node_void
            )

        # Re-check kill switch and watchdog/node void marks right before mutating disk
        # state: even an ABA kill-switch create+remove during the wait/sign window
        # advances watchdog_void/node_void and must abort this arm (TLA+ KillSwitchNeverRearms).
        if _kill_switch_or_void_changed():
            raise SignerError("kill_switch_active", "remove the kill switch first")
        if ctx.left(ARM_DEADLINE_SECONDS) <= 0:
            raise SignerError("deadline", "arm deadline passed before the write; nothing written", 3)
        fields = json.loads(payload)
        # Raise host_void BEFORE writing ARMED so an OSError on the void mark
        # never returns write_failed while leaving a live ARMED record on disk
        # (TLA+ ArmFailureLeavesDisarmed).
        try:
            _raise_mark(paths.host_void, issued_at - 1)
        except OSError as exc:
            _audit(ctx, {"event": "arm_failed", "actor": args.by, "error": "write_failed",
                         "record_id": record_id, "key_id": key_id})
            raise SignerError("write_failed", "host void mark", 3) from exc
        if _kill_switch_or_void_changed():
            raise SignerError("kill_switch_active", "remove the kill switch first")
        try:
            write_atomic(paths.record, build_record(key_id, payload, signature), 0o644)
        except OSError as exc:
            raise SignerError("write_failed", f"arm record ({type(exc).__name__})", 3) from exc
        # Post-write race guard: if KILL_SWITCH or watchdog/node void mark fired
        # concurrently during write_atomic, immediately void (>= issued_at) and
        # unlink ARMED so removing KILL_SWITCH can never re-arm this record.
        if _kill_switch_or_void_changed():
            voided = False
            unlinked = False
            try:
                _raise_mark(paths.host_void, max(_now(ctx), issued_at))
                voided = True
            except OSError:
                pass
            try:
                paths.record.unlink(missing_ok=True)
                unlinked = True
            except OSError:
                pass
            if not voided and not unlinked:
                _audit(ctx, {"event": "arm_failed", "actor": args.by, "error": "write_failed",
                             "record_id": record_id, "key_id": key_id})
                raise SignerError(
                    "write_failed",
                    "kill switch appeared during arm write; failed to revoke arm record",
                    3,
                )
            raise SignerError("kill_switch_active", "kill switch appeared during arm write; record revoked")
        append_event = {"event": "armed", "actor": args.by, "key_id": key_id,
                        **{k: v for k, v in fields.items() if k != "armed_by"}}
        try:
            append_audit(paths.audit, append_event)
        except OSError:
            pass
        try:
            if ctx.left(ARM_DEADLINE_SECONDS) <= 0:
                raise SignerError("deadline", "no time left for the read-back")
            cid = find_node(ctx.docker, ctx.left(ARM_DEADLINE_SECONDS))
            result = node_status(ctx.docker, cid, ctx.left(ARM_DEADLINE_SECONDS))
        except SignerError as exc:
            raise SignerError("readback_failed", f"record written; node status unreadable ({exc.code})", 4) from exc
    return 0, {**result, "audit_id": audit_id}


def cmd_disarm(args: argparse.Namespace, ctx: Context) -> tuple[int, dict]:
    paths = ctx.paths
    if not valid_actor(args.by):
        raise SignerError("invalid_actor", "actor must match ^[A-Za-z0-9_.@][A-Za-z0-9_.@-]{0,63}$")
    if not valid_reason(args.reason, DISARM_REASON_MIN):
        raise SignerError("invalid_reason", f"reason must be one line of {DISARM_REASON_MIN}..{REASON_MAX} characters")
    _require_root(ctx)
    now = _now(ctx)
    try:
        _raise_mark(paths.host_void, now)
    except OSError as exc:
        raise SignerError("write_failed", "host void mark", 3) from exc
    for path in (paths.record, paths.legacy_record):
        try:
            path.unlink(missing_ok=True)
        except OSError as exc:
            raise SignerError("write_failed", f"cannot delete {path.name} ({type(exc).__name__})", 3) from exc
    audit_id = str(uuid.uuid4())
    try:
        append_audit(paths.audit, {"event": "disarmed", "audit_id": audit_id, "actor": args.by,
                                   "reason": args.reason, "void_before": common.format_utc(now)})
    except OSError:
        pass
    if ctx.left(DISARM_DEADLINE_SECONDS) >= DISARM_READBACK_MIN_SECONDS:
        try:
            cid = find_node(ctx.docker, ctx.left(DISARM_DEADLINE_SECONDS))
            status = node_status(ctx.docker, cid, ctx.left(DISARM_DEADLINE_SECONDS))
            return 0, {**status, "audit_id": audit_id}
        except SignerError:
            pass
    return 0, {
        "schema": STATUS_SCHEMA,
        "armed": False,
        "state": "disarmed",
        "detail": "no_arm_record",
        "image_version": "",
        "kill_switch_active": common.kill_switch_present(paths.kill_switch),
        "record": None,
        "audit_id": audit_id,
        "readback": False,
    }


def _parser() -> argparse.ArgumentParser:
    parser = _Parser(prog="vertex_arm_signer.py", add_help=False)
    sub = parser.add_subparsers(dest="command", required=True, parser_class=_Parser)
    init = sub.add_parser("init-key", add_help=False)
    init.add_argument("--rotate", action="store_true")
    arm = sub.add_parser("arm", add_help=False)
    arm.add_argument("--by", required=True)
    arm.add_argument("--reason", required=True)
    arm.add_argument("--confirm-image-version", required=True)
    disarm = sub.add_parser("disarm", add_help=False)
    disarm.add_argument("--by", required=True)
    disarm.add_argument("--reason", required=True)
    for command in (init, arm, disarm):
        command.add_argument("--json", action="store_true", required=True)
    return parser


def main(argv: list[str] | None = None, *, paths: Paths = DEFAULT_PATHS, docker: DockerRun = run_docker,
         openssl: str = OPENSSL, clock: Callable[[], float] = time.time,
         euid: Callable[[], int] = os.geteuid) -> int:
    ctx = Context(paths=paths, docker=docker, openssl=openssl, clock=clock, euid=euid, started=clock())
    try:
        args = _parser().parse_args(sys.argv[1:] if argv is None else argv)
        handler = {"init-key": cmd_init_key, "arm": cmd_arm, "disarm": cmd_disarm}[args.command]
        code, payload = handler(args, ctx)
    except SignerError as exc:
        code, payload = exc.exit_code, {"schema": ERROR_SCHEMA, "error": exc.code, "detail": exc.detail[:200]}
    except Exception as exc:  # never a traceback on stdout; the bridge reads one JSON line
        code, payload = 3, {"schema": ERROR_SCHEMA, "error": "unexpected", "detail": type(exc).__name__}
    print(json.dumps(payload, sort_keys=True, separators=(",", ":")))
    return code


if __name__ == "__main__":
    sys.exit(main())
