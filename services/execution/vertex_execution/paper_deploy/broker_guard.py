"""Fail-closed zero-broker guard for the Nautilus-only forward paper runner.

Enforces at construction and runtime that no live or paper IBKR broker client
can be passed, imported, or invoked. Only ``SimulatedPaperVenue`` and verified
local Nautilus sandbox execution config/client types are admitted.
"""
from __future__ import annotations

from collections.abc import Mapping
import functools
import inspect
import sys
import types
from .venue import SimulatedPaperVenue

ERROR_BROKER_VENUE_FORBIDDEN = "broker_venue_forbidden"
ERROR_BROKER_OBJECT_FORBIDDEN = "broker_object_forbidden"
ERROR_BROKER_MODULE_LOADED = "broker_module_loaded"
ERROR_NAUTILUS_NOT_SANDBOX = "nautilus_client_not_sandbox"

FORBIDDEN_MODULE_PREFIXES: tuple[str, ...] = (
    "ibapi",
    "ib_insync",
    "ib_async",
    "nautilus_trader.adapters.interactive_brokers",
    "nautilus_trader.live.node",
    "ib_gateway",
    "vertex_gateway",
    "vertex_execution.live",
    "run_live",
)

FORBIDDEN_BROKER_ATTRS: frozenset[str] = frozenset(
    {
        "placeOrder",
        "place_order",
        "cancelOrder",
        "cancel_order",
        "reqIds",
        "reqOpenOrders",
        "ib_client",
        "broker_client",
        "execution_client",
    }
)

ALLOWED_SANDBOX_CLASSES: frozenset[tuple[str, str]] = frozenset(
    {
        ("nautilus_trader.adapters.sandbox.config", "SandboxExecutionClientConfig"),
        ("nautilus_trader.adapters.sandbox.execution", "SandboxExecutionClient"),
    }
)


class BrokerClientForbiddenError(RuntimeError):
    """Raised when any broker execution client, venue, or forbidden module is detected."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"broker-free guard refused ({code}): {detail}")
        self.code = code
        self.detail = detail


def _matches_forbidden_prefix(module_name: str, prefixes: tuple[str, ...]) -> str | None:
    for prefix in prefixes:
        if module_name == prefix or module_name.startswith(f"{prefix}."):
            return prefix
    return None


def _static_attrs(obj: object) -> set[str]:
    """Collect attribute names without triggering side-effecting ``__getattr__`` hooks."""

    found: set[str] = set()
    try:
        instance_dict = object.__getattribute__(obj, "__dict__")
        if isinstance(instance_dict, dict):
            found.update(instance_dict.keys())
    except AttributeError:
        pass
    for cls in type(obj).__mro__:
        found.update(cls.__dict__.keys())
    return found


def assert_no_broker_modules_loaded(
    modules: Mapping[str, object] | None = None,
    *,
    extra_forbidden: tuple[str, ...] = (),
) -> None:
    """Fail closed if any forbidden broker module is present in ``modules`` (default ``sys.modules``)."""

    source = sys.modules if modules is None else modules
    prefixes = FORBIDDEN_MODULE_PREFIXES + extra_forbidden
    for name, mod in tuple(source.items()):
        if mod is None or not isinstance(name, str):
            continue
        hit = _matches_forbidden_prefix(name, prefixes)
        if hit is not None:
            raise BrokerClientForbiddenError(
                ERROR_BROKER_MODULE_LOADED,
                f"forbidden broker module {name!r} (matches {hit!r}) is loaded in this process",
            )


def _assert_broker_free_recursive(obj: object, *, role: str, seen: set[int]) -> None:
    if obj is None or id(obj) in seen:
        return
    seen.add(id(obj))

    if isinstance(obj, functools.partial):
        _assert_broker_free_recursive(obj.func, role=role, seen=seen)
        for arg in obj.args:
            _assert_broker_free_recursive(arg, role=role, seen=seen)
        if obj.keywords:
            for value in obj.keywords.values():
                _assert_broker_free_recursive(value, role=role, seen=seen)

    if isinstance(obj, (types.MethodType, types.BuiltinMethodType)):
        _assert_broker_free_recursive(obj.__self__, role=role, seen=seen)
        if isinstance(obj, types.MethodType):
            _assert_broker_free_recursive(obj.__func__, role=role, seen=seen)

    try:
        wrapped = inspect.getattr_static(obj, "__wrapped__")
    except AttributeError:
        wrapped = None
    if wrapped is not None and wrapped is not obj:
        _assert_broker_free_recursive(wrapped, role=role, seen=seen)
    cls = type(obj)
    module_name = getattr(cls, "__module__", "")
    if isinstance(module_name, str):
        hit = _matches_forbidden_prefix(module_name, FORBIDDEN_MODULE_PREFIXES)
        if hit is not None:
            raise BrokerClientForbiddenError(
                ERROR_BROKER_OBJECT_FORBIDDEN,
                f"{role} {cls.__qualname__!r} comes from forbidden broker module {module_name!r}",
            )
    attrs = _static_attrs(obj)
    forbidden_hits = sorted(attrs.intersection(FORBIDDEN_BROKER_ATTRS))
    if forbidden_hits:
        raise BrokerClientForbiddenError(
            ERROR_BROKER_OBJECT_FORBIDDEN,
            f"{role} {cls.__qualname__!r} exposes forbidden broker attributes: {', '.join(forbidden_hits)}",
        )
    for attr in FORBIDDEN_BROKER_ATTRS:
        try:
            inspect.getattr_static(obj, attr)
        except AttributeError:
            continue
        raise BrokerClientForbiddenError(
            ERROR_BROKER_OBJECT_FORBIDDEN,
            f"{role} {cls.__qualname__!r} exposes forbidden broker attribute {attr!r}",
        )


def assert_broker_free_object(obj: object, *, role: str) -> None:
    """Reject any object (including bound methods/partials/wrappers) from a forbidden broker module or exposing broker attributes."""

    _assert_broker_free_recursive(obj, role=role, seen=set())

def assert_broker_free_venue(venue: object) -> SimulatedPaperVenue:
    """Require an exact ``SimulatedPaperVenue`` instance with zero broker attributes."""

    if type(venue) is not SimulatedPaperVenue:
        raise BrokerClientForbiddenError(
            ERROR_BROKER_VENUE_FORBIDDEN,
            f"expected exact SimulatedPaperVenue, got {type(venue).__module__}.{type(venue).__qualname__}",
        )
    assert_broker_free_object(venue, role="venue")
    return venue


def assert_nautilus_sandbox_only(obj: object) -> None:
    """Require an exact Nautilus ``SandboxExecutionClient`` or ``SandboxExecutionClientConfig``."""

    cls = type(obj)
    key = (cls.__module__, cls.__qualname__)
    if key not in ALLOWED_SANDBOX_CLASSES:
        raise BrokerClientForbiddenError(
            ERROR_NAUTILUS_NOT_SANDBOX,
            f"expected Nautilus SandboxExecutionClient or SandboxExecutionClientConfig, got {key[0]}.{key[1]}",
        )
    assert_broker_free_object(obj, role="nautilus_sandbox_client")
