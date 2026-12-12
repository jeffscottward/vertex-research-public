"""Forward paper scenario configuration, bounce-entry triggers, and YAML/TOML loader.

Supports stdlib ``tomllib`` (``.toml``), JSON text, and a strict bounded pure-Python
YAML subset (``.yaml``/``.yml``, max 256 KiB, no external PyYAML dependency).
Every scenario enforces standing options-only and risk ceilings at load time.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import tomllib
from typing import Any, Literal

from .request import MAX_LOSS_PCT_CEILING, STRUCTURES, OptionsBlock, PaperRequest, RequestLimits, structure_legs
from .venue import PaperVenueModel

MAX_SCENARIO_BYTES = 256 * 1024
SHORT_DTE_PREMIUM_CAP_CEILING = Decimal("2")
LEAPS_PREMIUM_CAP_CEILING = Decimal("6")
TOTAL_OPEN_RISK_CAP_CEILING = Decimal("10")
DEFAULT_LEAPS_MIN_DTE = 365
_ZERO = Decimal("0")
_ONE = Decimal("1")

TriggerDirection = Literal["rebound_to_or_above", "pullback_to_or_below"]


class ScenarioError(ValueError):
    """Raised when a scenario file or config fails validation."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"scenario invalid ({code}): {detail}")
        self.code = code
        self.detail = detail


def _dec(value: object, field: str, *, positive: bool = False, nonnegative: bool = False) -> Decimal:
    if isinstance(value, bool) or value is None:
        raise ScenarioError("field_invalid", f"{field} must be a number")
    try:
        parsed = value if isinstance(value, Decimal) else Decimal(str(value).strip())
    except (InvalidOperation, AttributeError) as error:
        raise ScenarioError("field_invalid", f"{field} is not a valid Decimal") from error
    if not parsed.is_finite():
        raise ScenarioError("field_invalid", f"{field} must be finite")
    if positive and parsed <= _ZERO:
        raise ScenarioError("field_invalid", f"{field} must be positive")
    if nonnegative and parsed < _ZERO:
        raise ScenarioError("field_invalid", f"{field} must be zero or more")
    return parsed


def _int(value: object, field: str, *, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ScenarioError("field_invalid", f"{field} must be a whole number")
    if value < minimum:
        raise ScenarioError("field_invalid", f"{field} must be at least {minimum}")
    return value


def _strip_yaml_comment(line: str) -> str:
    in_single = False
    in_double = False
    escaped = False
    for index, ch in enumerate(line):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_double:
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if index == 0 or line[index - 1].isspace():
                return line[:index].rstrip()
    return line.rstrip()


def _parse_yaml_scalar(token: str, line_no: int) -> Any:
    text = token.strip()
    if not text:
        return None
    if text[0] in ("&", "*", "!", "|", ">"):
        raise ScenarioError("yaml_unsupported", f"line {line_no}: unsupported YAML token {text[0]!r}")
    if (text.startswith('"') and text.endswith('"')) or (text.startswith("'") and text.endswith("'")):
        if len(text) < 2:
            raise ScenarioError("yaml_syntax", f"line {line_no}: unterminated quoted string")
        if text[0] == '"':
            try:
                return json.loads(text)
            except json.JSONDecodeError as error:
                raise ScenarioError("yaml_syntax", f"line {line_no}: invalid double-quoted string") from error
        return text[1:-1].replace("''", "'")
    if text.startswith("[") and text.endswith("]"):
        inner = text[1:-1].strip()
        if not inner:
            return []
        return [_parse_yaml_scalar(part, line_no) for part in inner.split(",")]
    if text in ("null", "~"):
        return None
    if text == "true":
        return True
    if text == "false":
        return False
    if text.lower() in ("yes", "no", "on", "off"):
        raise ScenarioError(
            "yaml_unsupported",
            f"line {line_no}: ambiguous YAML 1.1 boolean {text!r}; use true/false or quote as string",
        )
    try:
        if text.startswith(("+", "-")) or text[0].isdigit():
            if "." not in text and "e" not in text.lower():
                return int(text)
            Decimal(text)
            return text  # keep exact decimal text for downstream Decimal parsing
    except (ValueError, InvalidOperation):
        pass
    return text


def _split_key_value(content: str, line_no: int) -> tuple[str, str]:
    in_single = False
    in_double = False
    for index, ch in enumerate(content):
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == ":" and not in_single and not in_double:
            if index + 1 == len(content) or content[index + 1].isspace():
                key = content[:index].strip()
                if not key:
                    raise ScenarioError("yaml_syntax", f"line {line_no}: empty mapping key")
                if (key.startswith('"') and key.endswith('"')) or (key.startswith("'") and key.endswith("'")):
                    key = str(_parse_yaml_scalar(key, line_no))
                return key, content[index + 1 :].strip()
    raise ScenarioError("yaml_syntax", f"line {line_no}: expected 'key: value'")


def parse_simple_yaml(text: str) -> dict[str, Any]:
    """Parse a strict, bounded YAML subset (mappings, sequences, scalars, comments).

    Rejects tabs, anchors/aliases, block scalars, duplicate keys, and YAML 1.1 booleans.
    """

    lines: list[tuple[int, int, str]] = []
    for line_no, raw in enumerate(text.splitlines(), start=1):
        if "\t" in raw:
            raise ScenarioError("yaml_syntax", f"line {line_no}: tabs are forbidden in YAML indentation")
        cleaned = _strip_yaml_comment(raw)
        if not cleaned.strip():
            continue
        indent = len(cleaned) - len(cleaned.lstrip(" "))
        lines.append((line_no, indent, cleaned[indent:]))

    if not lines:
        raise ScenarioError("yaml_syntax", "empty YAML document")

    def parse_block(index: int, expected_indent: int) -> tuple[Any, int]:
        line_no, indent, content = lines[index]
        if indent != expected_indent:
            raise ScenarioError("yaml_syntax", f"line {line_no}: unexpected indentation {indent}, expected {expected_indent}")
        if content.startswith("- ") or content == "-":
            items: list[Any] = []
            while index < len(lines):
                ln, ind, text_line = lines[index]
                if ind < expected_indent:
                    break
                if ind > expected_indent:
                    raise ScenarioError("yaml_syntax", f"line {ln}: unexpected indentation inside sequence")
                if not (text_line.startswith("- ") or text_line == "-"):
                    break
                rest = text_line[2:].strip() if text_line.startswith("- ") else ""
                index += 1
                if not rest:
                    if index >= len(lines) or lines[index][1] <= expected_indent:
                        items.append(None)
                    else:
                        child, index = parse_block(index, lines[index][1])
                        items.append(child)
                elif ":" in rest and not rest.startswith(('"', "'")):
                    item_indent = expected_indent + 2
                    key, val_str = _split_key_value(rest, ln)
                    mapping: dict[str, Any] = {}
                    if val_str:
                        mapping[key] = _parse_yaml_scalar(val_str, ln)
                    elif index < len(lines) and lines[index][1] > item_indent:
                        mapping[key], index = parse_block(index, lines[index][1])
                    else:
                        mapping[key] = None
                    if index < len(lines) and lines[index][1] == item_indent:
                        extra, index = parse_mapping(index, item_indent, existing=mapping)
                        mapping = extra
                    items.append(mapping)
                else:
                    items.append(_parse_yaml_scalar(rest, ln))
            return items, index
        return parse_mapping(index, expected_indent)

    def parse_mapping(
        index: int, expected_indent: int, *, existing: dict[str, Any] | None = None
    ) -> tuple[dict[str, Any], int]:
        mapping: dict[str, Any] = {} if existing is None else existing
        while index < len(lines):
            ln, ind, text_line = lines[index]
            if ind < expected_indent:
                break
            if ind > expected_indent:
                raise ScenarioError("yaml_syntax", f"line {ln}: unexpected indentation {ind} in mapping")
            if text_line.startswith("- ") or text_line == "-":
                break
            key, val_str = _split_key_value(text_line, ln)
            if key in mapping:
                raise ScenarioError("yaml_duplicate_key", f"line {ln}: duplicate key {key!r}")
            index += 1
            if val_str:
                mapping[key] = _parse_yaml_scalar(val_str, ln)
            elif index < len(lines) and lines[index][1] > expected_indent:
                mapping[key], index = parse_block(index, lines[index][1])
            else:
                mapping[key] = None
        return mapping, index

    root, next_index = parse_block(0, lines[0][1])
    if next_index != len(lines):
        raise ScenarioError("yaml_syntax", f"line {lines[next_index][0]}: trailing unparsed content")
    if not isinstance(root, dict):
        raise ScenarioError("yaml_syntax", "top-level YAML document must be a mapping")
    return root


@dataclass(frozen=True)
class BounceEntryRule:
    """Trigger condition for entering a sleeve spread on a read-only spot quote."""

    trigger_spot: Decimal
    direction: TriggerDirection = "rebound_to_or_above"
    require_cross: bool = False
    cooldown_trading_days: int = 1
    max_open_positions: int = 1

    def __post_init__(self) -> None:
        if not self.trigger_spot.is_finite() or self.trigger_spot <= _ZERO:
            raise ScenarioError("field_invalid", "bounce_entry.trigger_spot must be positive")
        if self.direction not in ("rebound_to_or_above", "pullback_to_or_below"):
            raise ScenarioError("field_invalid", f"unsupported bounce direction {self.direction!r}")
        if type(self.require_cross) is not bool:
            raise ScenarioError("field_invalid", "bounce_entry.require_cross must be bool")
        if type(self.cooldown_trading_days) is not int or self.cooldown_trading_days < 0:
            raise ScenarioError("field_invalid", "bounce_entry.cooldown_trading_days must be >= 0")
        if type(self.max_open_positions) is not int or self.max_open_positions <= 0:
            raise ScenarioError("field_invalid", "bounce_entry.max_open_positions must be >= 1")

    def matches_spot(self, spot: Decimal) -> bool:
        if self.direction == "rebound_to_or_above":
            return spot >= self.trigger_spot
        return spot <= self.trigger_spot

    def is_opposite_side(self, spot: Decimal) -> bool:
        if self.direction == "rebound_to_or_above":
            return spot < self.trigger_spot
        return spot > self.trigger_spot

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> BounceEntryRule:
        if not isinstance(raw, Mapping):
            raise ScenarioError("field_invalid", "bounce_entry must be a mapping")
        require_cross = raw.get("require_cross", False)
        if type(require_cross) is not bool:
            raise ScenarioError("field_invalid", "bounce_entry.require_cross must be true or false")
        return cls(
            trigger_spot=_dec(raw.get("trigger_spot"), "bounce_entry.trigger_spot", positive=True),
            direction=str(raw.get("direction", "rebound_to_or_above")),  # type: ignore[arg-type]
            require_cross=require_cross,
            cooldown_trading_days=_int(raw.get("cooldown_trading_days", 1), "bounce_entry.cooldown_trading_days", minimum=0),
            max_open_positions=_int(raw.get("max_open_positions", 1), "bounce_entry.max_open_positions", minimum=1),
        )


@dataclass(frozen=True)
class ForwardRiskConfig:
    """Standing options risk caps enforced by the forward paper runner."""

    max_loss_pct_per_spread: Decimal = Decimal("2")
    short_dte_premium_cap_pct: Decimal = Decimal("2")
    leaps_premium_cap_pct: Decimal = Decimal("6")
    total_open_risk_cap_pct: Decimal = Decimal("10")
    leaps_min_dte: int = DEFAULT_LEAPS_MIN_DTE

    def __post_init__(self) -> None:
        if not (_ZERO < self.max_loss_pct_per_spread <= MAX_LOSS_PCT_CEILING):
            raise ScenarioError(
                "risk_cap_above_ceiling",
                f"max_loss_pct_per_spread {self.max_loss_pct_per_spread} exceeds {MAX_LOSS_PCT_CEILING}% ceiling",
            )
        if not (_ZERO < self.short_dte_premium_cap_pct <= SHORT_DTE_PREMIUM_CAP_CEILING):
            raise ScenarioError(
                "risk_cap_above_ceiling",
                f"short_dte_premium_cap_pct {self.short_dte_premium_cap_pct} exceeds {SHORT_DTE_PREMIUM_CAP_CEILING}% ceiling",
            )
        if not (_ZERO < self.leaps_premium_cap_pct <= LEAPS_PREMIUM_CAP_CEILING):
            raise ScenarioError(
                "risk_cap_above_ceiling",
                f"leaps_premium_cap_pct {self.leaps_premium_cap_pct} exceeds {LEAPS_PREMIUM_CAP_CEILING}% ceiling",
            )
        if not (_ZERO < self.total_open_risk_cap_pct <= TOTAL_OPEN_RISK_CAP_CEILING):
            raise ScenarioError(
                "risk_cap_above_ceiling",
                f"total_open_risk_cap_pct {self.total_open_risk_cap_pct} exceeds {TOTAL_OPEN_RISK_CAP_CEILING}% ceiling",
            )
        if type(self.leaps_min_dte) is not int or self.leaps_min_dte < 365:
            raise ScenarioError("field_invalid", "leaps_min_dte must be at least 365")

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any] | None) -> ForwardRiskConfig:
        if raw is None:
            return cls()
        if not isinstance(raw, Mapping):
            raise ScenarioError("field_invalid", "risk must be a mapping")
        return cls(
            max_loss_pct_per_spread=_dec(raw.get("max_loss_pct_per_spread", "2"), "risk.max_loss_pct_per_spread", positive=True),
            short_dte_premium_cap_pct=_dec(raw.get("short_dte_premium_cap_pct", "2"), "risk.short_dte_premium_cap_pct", positive=True),
            leaps_premium_cap_pct=_dec(raw.get("leaps_premium_cap_pct", "6"), "risk.leaps_premium_cap_pct", positive=True),
            total_open_risk_cap_pct=_dec(raw.get("total_open_risk_cap_pct", "10"), "risk.total_open_risk_cap_pct", positive=True),
            leaps_min_dte=_int(raw.get("leaps_min_dte", DEFAULT_LEAPS_MIN_DTE), "risk.leaps_min_dte", minimum=365),
        )


@dataclass(frozen=True)
class SleeveSpec:
    """One defined-risk vertical option sleeve with bounce-entry trigger rules."""

    request_id: str
    strategy_id: str
    symbol: str
    structure: str
    dte_min: int
    dte_target: int
    dte_max: int
    width_unit: Literal["price", "sigma"]
    width_value: Decimal
    anchor_delta: Decimal
    budget_pct_of_account: Decimal
    max_loss_pct_of_account: Decimal
    max_order_size: int
    max_position: int
    bounce_entry: BounceEntryRule
    max_orders_per_minute: int = 2
    daily_loss_limit: Decimal = Decimal("5000")
    max_net_debit_pct_of_width: Decimal = Decimal("0.75")
    min_net_credit_pct_of_width: Decimal = Decimal("0.15")

    def __post_init__(self) -> None:
        if self.structure not in STRUCTURES:
            raise ScenarioError("structure_not_defined_risk", f"unsupported structure {self.structure!r}")
        if self.dte_min < 1 or self.dte_target < self.dte_min or self.dte_max < self.dte_target:
            raise ScenarioError("field_invalid", "dte_min <= dte_target <= dte_max with dte_min >= 1 required")
        if self.width_unit not in ("price", "sigma"):
            raise ScenarioError("field_invalid", f"width_unit must be 'price' or 'sigma', got {self.width_unit!r}")
        if not (_ZERO < self.max_net_debit_pct_of_width < _ONE):
            raise ScenarioError("field_invalid", "max_net_debit_pct_of_width must be between 0 and 1")
        if not (_ZERO < self.min_net_credit_pct_of_width < _ONE):
            raise ScenarioError("field_invalid", "min_net_credit_pct_of_width must be between 0 and 1")
        # Validate eagerly against PaperRequest invariants
        self.to_paper_request()

    def to_paper_request(self) -> PaperRequest:
        return PaperRequest(
            request_id=self.request_id,
            strategy_id=self.strategy_id,
            symbol=self.symbol.upper(),
            mode="paper",
            status="approved",
            timeframe="1d",
            limits=RequestLimits(
                max_order_size=Decimal(self.max_order_size),
                max_position=Decimal(self.max_position),
                max_orders_per_minute=self.max_orders_per_minute,
                daily_loss_limit=self.daily_loss_limit,
            ),
            options=OptionsBlock(
                structure=self.structure,
                dte_target=self.dte_target,
                dte_min=self.dte_min,
                width_unit=self.width_unit,
                width_value=self.width_value,
                anchor_delta=self.anchor_delta,
                legs=structure_legs(self.structure),
                budget_pct_of_account=self.budget_pct_of_account,
                max_loss_pct_of_account=self.max_loss_pct_of_account,
                group=None,
            ),
        )

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> SleeveSpec:
        if not isinstance(raw, Mapping):
            raise ScenarioError("field_invalid", "sleeve entry must be a mapping")
        return cls(
            request_id=str(raw.get("request_id", "")).strip(),
            strategy_id=str(raw.get("strategy_id", "")).strip(),
            symbol=str(raw.get("symbol", "")).strip().upper(),
            structure=str(raw.get("structure", "")).strip(),
            dte_min=_int(raw.get("dte_min"), "sleeve.dte_min", minimum=1),
            dte_target=_int(raw.get("dte_target"), "sleeve.dte_target", minimum=1),
            dte_max=_int(raw.get("dte_max"), "sleeve.dte_max", minimum=1),
            width_unit=str(raw.get("width_unit", "price")).strip(),  # type: ignore[arg-type]
            width_value=_dec(raw.get("width_value"), "sleeve.width_value", positive=True),
            anchor_delta=_dec(raw.get("anchor_delta"), "sleeve.anchor_delta", positive=True),
            budget_pct_of_account=_dec(raw.get("budget_pct_of_account"), "sleeve.budget_pct_of_account", positive=True),
            max_loss_pct_of_account=_dec(raw.get("max_loss_pct_of_account"), "sleeve.max_loss_pct_of_account", positive=True),
            max_order_size=_int(raw.get("max_order_size"), "sleeve.max_order_size", minimum=1),
            max_position=_int(raw.get("max_position"), "sleeve.max_position", minimum=1),
            bounce_entry=BounceEntryRule.from_mapping(raw.get("bounce_entry")),  # type: ignore[arg-type]
            max_orders_per_minute=_int(raw.get("max_orders_per_minute", 2), "sleeve.max_orders_per_minute", minimum=1),
            daily_loss_limit=_dec(raw.get("daily_loss_limit", "5000"), "sleeve.daily_loss_limit", positive=True),
            max_net_debit_pct_of_width=_dec(raw.get("max_net_debit_pct_of_width", "0.75"), "sleeve.max_net_debit_pct_of_width", positive=True),
            min_net_credit_pct_of_width=_dec(raw.get("min_net_credit_pct_of_width", "0.15"), "sleeve.min_net_credit_pct_of_width", positive=True),
        )


def _venue_model_from_mapping(raw: Mapping[str, Any]) -> PaperVenueModel:
    if not isinstance(raw, Mapping):
        raise ScenarioError("field_invalid", "venue_model must be a mapping")
    return PaperVenueModel(
        tick_size=_dec(raw.get("tick_size", "0.01"), "venue_model.tick_size", positive=True),
        fee_per_contract=_dec(raw.get("fee_per_contract", "0.65"), "venue_model.fee_per_contract", nonnegative=True),
        fee_rate=_dec(raw.get("fee_rate", "0"), "venue_model.fee_rate", nonnegative=True),
        minimum_fee=_dec(raw.get("minimum_fee", "0"), "venue_model.minimum_fee", nonnegative=True),
        slippage_bps=_dec(raw.get("slippage_bps", "0"), "venue_model.slippage_bps", nonnegative=True),
        slippage_ticks=_int(raw.get("slippage_ticks", 1), "venue_model.slippage_ticks", minimum=0),
        quote_ttl_ns=_int(raw.get("quote_ttl_ns", 60_000_000_000), "venue_model.quote_ttl_ns", minimum=1),
        submit_latency_ns=_int(raw.get("submit_latency_ns", 0), "venue_model.submit_latency_ns", minimum=0),
        depth_fraction=_dec(raw.get("depth_fraction", "1"), "venue_model.depth_fraction", positive=True),
        participation_rate=_dec(raw.get("participation_rate", "1"), "venue_model.participation_rate", positive=True),
        max_fill_contracts=_int(raw.get("max_fill_contracts", 1000), "venue_model.max_fill_contracts", minimum=1),
    )


@dataclass(frozen=True)
class ForwardScenario:
    """Validated broker-free forward paper scenario."""

    name: str
    venue_model: PaperVenueModel
    risk: ForwardRiskConfig
    sleeves: tuple[SleeveSpec, ...]
    provenance_id: str = "nautilus-forward-paper"

    def __post_init__(self) -> None:
        if not isinstance(self.name, str) or not self.name.strip():
            raise ScenarioError("field_invalid", "scenario name must be non-empty text")
        if not self.sleeves:
            raise ScenarioError("field_invalid", "scenario must define at least one sleeve")
        ids = [s.request_id for s in self.sleeves]
        if len(set(ids)) != len(ids):
            raise ScenarioError("duplicate_request_id", "sleeve request_id values must be unique")

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> ForwardScenario:
        if not isinstance(raw, Mapping):
            raise ScenarioError("field_invalid", "scenario must be a mapping")
        raw_sleeves = raw.get("sleeves")
        if not isinstance(raw_sleeves, list) or not raw_sleeves:
            raise ScenarioError("field_invalid", "sleeves must be a non-empty list")
        return cls(
            name=str(raw.get("name", "")).strip(),
            provenance_id=str(raw.get("provenance_id", "nautilus-forward-paper")).strip(),
            venue_model=_venue_model_from_mapping(raw.get("venue_model", {})),
            risk=ForwardRiskConfig.from_mapping(raw.get("risk")),
            sleeves=tuple(SleeveSpec.from_mapping(item) for item in raw_sleeves),
        )


def load_scenario_from_file(path: str | Path) -> ForwardScenario:
    """Load a ``ForwardScenario`` from a YAML, TOML, or UTF-8 JSON-object file."""

    file_path = Path(path)
    if not file_path.is_file():
        raise ScenarioError("scenario_file_missing", f"scenario file does not exist: {file_path}")
    size = file_path.stat().st_size
    if size > MAX_SCENARIO_BYTES:
        raise ScenarioError("scenario_too_large", f"scenario file is {size} bytes; limit is {MAX_SCENARIO_BYTES}")
    try:
        text = file_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise ScenarioError("scenario_read_error", f"cannot read scenario file: {error}") from error

    suffix = file_path.suffix.lower()
    if suffix == ".toml":
        try:
            raw = tomllib.loads(text)
        except tomllib.TOMLDecodeError as error:
            raise ScenarioError("toml_parse_error", f"cannot parse TOML scenario: {error}") from error
    elif suffix in (".yaml", ".yml"):
        raw = parse_simple_yaml(text)
    elif text.lstrip().startswith("{"):
        try:
            raw = json.loads(text)
        except json.JSONDecodeError as error:
            raise ScenarioError("parse_error", f"cannot parse scenario object: {error}") from error
    else:
        raw = parse_simple_yaml(text)

    return ForwardScenario.from_mapping(raw)
