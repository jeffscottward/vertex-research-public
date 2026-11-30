"""Shared rules for the signed arm record: UTC times, void marks and key IDs.

Standard library only; runs on Python 3.10 or later. Three byte-equal copies
exist: ``exec-node/runtime/nautilus/`` (the node gate),
``exec-node/runtime/watchdog/`` (the watchdog image) and ``recovery/`` (the
host arm signer). A test keeps them equal.

A void mark is a small file holding one UTC time ``YYYY-MM-DDTHH:MM:SSZ``. An
arm record whose ``issued_at`` is at or before the largest readable mark is
void. Writers only move a mark later (never below an existing parseable time,
even one ahead of the clock), under the sibling lock ``<path>.lock``, and
only in a directory owned by the writer.
"""

from __future__ import annotations

import base64
import binascii
import calendar
import fcntl
import hashlib
import os
import re
import stat
import time
from pathlib import Path

CLOCK_SKEW_SECONDS = 2
UTC_RE = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")
ED25519_SPKI_PREFIX = bytes.fromhex("302a300506032b6570032100")
MARK_MAX_BYTES = 64
LOCK_POLL_SECONDS = 0.05
_PEM_BEGIN = b"-----BEGIN PUBLIC KEY-----"
_PEM_END = b"-----END PUBLIC KEY-----"


def format_utc(seconds: int) -> str:
    """``YYYY-MM-DDTHH:MM:SSZ`` for whole UTC seconds."""

    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(int(seconds)))


def parse_utc(text: object) -> int | None:
    """Whole UTC seconds of a ``YYYY-MM-DDTHH:MM:SSZ`` string, or None."""

    if not isinstance(text, str) or len(text) != 20 or not UTC_RE.fullmatch(text):
        return None
    try:
        parsed = time.strptime(text, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return None
    return calendar.timegm(parsed)


def public_key_id(pem: bytes) -> str | None:
    """First 16 hex characters of SHA-256 over the Ed25519 SubjectPublicKeyInfo DER.

    None when ``pem`` is not one PEM public key holding a 44-byte Ed25519 key.
    """

    if not isinstance(pem, bytes):
        return None
    text = pem.strip()
    if not text.startswith(_PEM_BEGIN) or not text.endswith(_PEM_END):
        return None
    body = b"".join(text[len(_PEM_BEGIN) : -len(_PEM_END)].split())
    try:
        der = base64.b64decode(body, validate=True)
    except (binascii.Error, ValueError):
        return None
    if len(der) != 44 or not der.startswith(ED25519_SPKI_PREFIX):
        return None
    return hashlib.sha256(der).hexdigest()[:16]


def read_void_mark(path: Path | None, now: int) -> tuple[int | None, bool]:
    """``(value, readable)`` of one mark.

    No path or a missing file in an existing directory: ``(None, True)``. A
    missing directory, a symlink or non-regular file, any other read error, a
    file over 64 bytes, bad content or a time more than ``CLOCK_SKEW_SECONDS``
    ahead of ``now``: ``(None, False)``.
    """

    if path is None:
        return None, True
    path = Path(path)
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    try:
        fd = os.open(path, flags)
    except FileNotFoundError:
        return (None, True) if path.parent.is_dir() else (None, False)
    except OSError:
        return None, False
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None, False
        raw = os.read(fd, MARK_MAX_BYTES + 1)
    except OSError:
        return None, False
    finally:
        os.close(fd)
    if len(raw) > MARK_MAX_BYTES:
        return None, False
    if raw.endswith(b"\n"):
        raw = raw[:-1]
    try:
        text = raw.decode("ascii")
    except UnicodeDecodeError:
        return None, False
    value = parse_utc(text)
    if value is None or value > int(now) + CLOCK_SKEW_SECONDS:
        return None, False
    return value, True


def _take_lock(fd: int, lock_timeout: float) -> None:
    deadline = time.monotonic() + lock_timeout
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            if time.monotonic() >= deadline:
                raise OSError("void mark lock busy") from None
            time.sleep(LOCK_POLL_SECONDS)


def _refuse(what: str) -> OSError:
    return OSError(f"void mark refused: {what}")


def _temp_token() -> str:
    return os.urandom(8).hex()


def _read_existing_mark(dir_fd: int, name: str, uid: int) -> int | None:
    """Parsed time of an existing mark, regardless of the clock; None when missing or unparseable."""

    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=dir_fd)
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != uid:
            raise _refuse("the mark is not a regular file of the expected owner")
        raw = os.read(fd, MARK_MAX_BYTES + 1)
    finally:
        os.close(fd)
    if len(raw) > MARK_MAX_BYTES:
        return None
    if raw.endswith(b"\n"):
        raw = raw[:-1]
    try:
        return parse_utc(raw.decode("ascii"))
    except UnicodeDecodeError:
        return None


def _write_mark(dir_fd: int, name: str, value: int, owner: tuple[int, int] | None) -> None:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
    for _attempt in range(8):
        temporary = f".{name}.{_temp_token()}.tmp"
        try:
            fd = os.open(temporary, flags, 0o600, dir_fd=dir_fd)
            break
        except FileExistsError:
            continue
    else:
        raise _refuse("no free temporary name")
    try:
        try:
            data = (format_utc(value) + "\n").encode("ascii")
            while data:
                data = data[os.write(fd, data):]
            os.fsync(fd)
            os.fchmod(fd, 0o644)
            if owner is not None:
                os.fchown(fd, owner[0], owner[1])
        finally:
            os.close(fd)
        os.replace(temporary, name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
    except BaseException:
        try:
            os.unlink(temporary, dir_fd=dir_fd)
        except OSError:
            pass
        raise


def raise_void_mark(
    path: Path,
    value: int,
    *,
    owner: tuple[int, int] | None = None,
    lock_timeout: float = 2.0,
) -> bool:
    """Move the mark at ``path`` to ``value`` unless it already holds that time or a later one.

    A mark never moves earlier: an existing parseable time is compared
    regardless of the clock, so a mark in the future (after a clock step back)
    stays and the gate stays disarmed until the clock passes it. A missing or
    unparseable mark is replaced.

    The directory, the lock and an existing mark must belong to ``owner`` (by
    default this process's effective uid). No name in the directory is followed
    through a symlink, the temporary file is created exclusively, and mode and
    owner are set on open descriptors. Returns True when written. Raises
    ``OSError`` on a refusal, a write error or when the lock stays busy.
    """

    path = Path(path)
    uid = os.geteuid() if owner is None else owner[0]
    dir_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        if os.fstat(dir_fd).st_uid != uid:
            raise _refuse("the mark directory is not owned by the expected owner")
        fd = os.open(
            path.name + ".lock",
            os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC,
            0o600,
            dir_fd=dir_fd,
        )
        try:
            info = os.fstat(fd)
            if owner is not None and stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() != uid:
                os.fchown(fd, owner[0], owner[1])  # a lock this process just created
                info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != uid:
                raise _refuse("the lock is not a single-link regular file of the expected owner")
            _take_lock(fd, lock_timeout)
            current = _read_existing_mark(dir_fd, path.name, uid)
            if current is not None and current >= value:
                return False
            _write_mark(dir_fd, path.name, value, owner)
            os.fsync(dir_fd)
            return True
        finally:
            os.close(fd)  # closing the descriptor releases the flock
    finally:
        os.close(dir_fd)


def kill_switch_present(path: Path | None) -> bool:
    """True when the kill switch file exists or cannot be checked (fail closed)."""

    if path is None:
        return False
    try:
        os.stat(path)
    except (FileNotFoundError, NotADirectoryError):
        return False
    except OSError:
        return True
    return True
