"""Shared rules for the signed arm record: UTC times, void marks and key IDs.

Standard library only; runs on Python 3.10 or later. Three byte-equal copies
exist: ``exec-node/runtime/nautilus/`` (the node gate),
``exec-node/runtime/watchdog/`` (the watchdog image) and ``recovery/`` (the
host arm signer). A test keeps them equal.

A void mark is a small file holding one UTC time ``YYYY-MM-DDTHH:MM:SSZ``. An
arm record whose ``issued_at`` is at or before the largest readable mark is
void. Writers only move a mark later, under the sibling lock ``<path>.lock``.
"""

from __future__ import annotations

import base64
import binascii
import calendar
import fcntl
import hashlib
import os
import re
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
    missing directory, any other read error, a file over 64 bytes, bad content
    or a time more than ``CLOCK_SKEW_SECONDS`` ahead of ``now``: ``(None, False)``.
    """

    if path is None:
        return None, True
    path = Path(path)
    try:
        with open(path, "rb") as handle:
            raw = handle.read(MARK_MAX_BYTES + 1)
    except FileNotFoundError:
        return (None, True) if path.parent.is_dir() else (None, False)
    except OSError:
        return None, False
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


def _fsync_dir(directory: Path) -> None:
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def raise_void_mark(
    path: Path,
    value: int,
    *,
    now: int,
    owner: tuple[int, int] | None = None,
    lock_timeout: float = 2.0,
) -> bool:
    """Move the mark at ``path`` to ``value`` unless it already holds a later time.

    A missing or unreadable mark is replaced. Returns True when written. Raises
    ``OSError`` on a write error or when the lock stays busy.
    """

    path = Path(path)
    lock_path = path.with_name(path.name + ".lock")
    fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        if owner is not None:
            os.chown(lock_path, owner[0], owner[1])
        _take_lock(fd, lock_timeout)
        current, readable = read_void_mark(path, now)
        if readable and current is not None and current >= value:
            return False
        temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        try:
            with open(temporary, "w", encoding="ascii") as handle:
                handle.write(format_utc(value) + "\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(temporary, 0o644)
            if owner is not None:
                os.chown(temporary, owner[0], owner[1])
            os.replace(temporary, path)
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
        _fsync_dir(path.parent)
        return True
    finally:
        os.close(fd)  # closing the descriptor releases the flock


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
