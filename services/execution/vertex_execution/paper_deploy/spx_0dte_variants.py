"""Broker-free SPX 0DTE paper-variant runner and iterative parallel optimization loop.

Implements the approved paper-only SPX 0DTE variants from ``vertex-reel-dhn6hagl45``:

- Variant A (Primary): Regime-Switch Portfolio (``Edge 1`` Calm-Day ATM Iron Butterfly
  at 13:00 ET, ``MRR2 <= 0.75``, plus ``MRR2 <= 0.90`` sub-variant, +/-20-pt wings,
  ex-FOMC; ``Edge 2`` Trend-Day Away-Side Credit Spread at 10:30 ET 30m-ORB breakout,
  ``eff >= 0.45``, 20D short / 20-pt wing, ex-FOMC; exit at 16:00 ET European cash
  settlement, paper-only).
- Variant B (Standalone): ``Edge 2`` Trend-Day Away-Side Credit Spread (10:30 ET
  30m-ORB breakout, ``eff >= 0.45``, 20D/20-pt, ex-FOMC; exit at 15:45 ET under the
  standing ``owner_standing_rule_v1``).

Strictly paper-only and broker-free:
- Calls ``assert_no_broker_modules_loaded()`` and ``assert_broker_free_object()`` at
  construction and on every session step.
- Enforces defined-risk option structures only (``ironButterfly``, ``putCreditVertical``,
  ``callCreditVertical``), hard 2% running-NLV max-loss gate (including entry friction
  and closing-fee reserve), NYSE session/early-close calendar hygiene, and FOMC
  exclusions.
- Persists runs, trades, daily MTM, and optimization rounds in SQLite (no JSON data files).
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from hashlib import sha256
import json
import math
from pathlib import Path
import sqlite3
from typing import Any, Literal

from .broker_guard import assert_broker_free_object, assert_no_broker_modules_loaded
from .calendar import NEW_YORK, NYSE, NyseCalendar
from .scenario import MAX_SCENARIO_BYTES, ScenarioError, parse_simple_yaml

# Mirrors GOLIVE_PAPER_ONLY_PLAN_IDS in packages/api/src/contracts/golive-drafts.ts.
PAPER_ONLY_PLAN_IDS: frozenset[str] = frozenset(
    {
        "calendar-spread-c-paper",
        "spx-0dte-regime-switch-mrr075-paper",
        "spx-0dte-regime-switch-mrr090-paper",
        "spx-0dte-edge2-standalone-1545-paper",
    }
)

# Verified Federal Reserve scheduled FOMC decision days (source: federalreserve.gov).
# Fails closed for years outside FOMC_YEARS unless caller supplies an explicit calendar.
FOMC_YEARS: tuple[int, ...] = (2025, 2026)
FOMC_DECISION_DAYS: frozenset[str] = frozenset(
    {
        "2025-01-29",
        "2025-03-19",
        "2025-05-07",
        "2025-06-18",
        "2025-07-30",
        "2025-09-17",
        "2025-10-29",
        "2025-12-10",
        "2026-01-28",
        "2026-03-18",
        "2026-04-29",
        "2026-06-17",
        "2026-07-29",
        "2026-09-16",
        "2026-10-28",
        "2026-12-09",
    }
)

ALLOWED_STRUCTURES: frozenset[str] = frozenset(
    {"ironButterfly", "putCreditVertical", "callCreditVertical"}
)
EXIT_MODES: frozenset[str] = frozenset(
    {"cash_1600", "close_1545", "stop_2x", "tp_50", "stop_2x_1545", "tp_50_1545"}
)
PORTFOLIO_MODES: frozenset[str] = frozenset({"regime_switch", "edge2_only", "edge1_only"})

HARD_MAX_LOSS_PCT = 0.02
R_RATE = 0.0425
SPX_MULTIPLIER = 100.0
FEE_OPEN_LEG = 1.30
FEE_CLOSE_LEG = 1.30
FEE_SETTLE_ITM_LEG = 0.65
FEE_SETTLE_OTM_LEG = 0.00
SLOT_SCHEDULE: tuple[tuple[int, str], ...] = (
    (600, "1000"),
    (630, "1030"),
    (780, "1300"),
    (840, "1400"),
    (945, "1545"),
)


class Spx0dteError(ValueError):
    """Validation or execution error in the SPX 0DTE paper pipeline."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"spx0dte error ({code}): {detail}")
        self.code = code
        self.detail = detail


def is_fomc_decision_day(
    day: str,
    *,
    fomc_days: frozenset[str] | None = None,
    covered_years: Sequence[int] | None = None,
) -> bool:
    """True when ``day`` (YYYY-MM-DD) is a scheduled FOMC decision day; fails closed outside covered years."""

    year = int(day[:4])
    years = FOMC_YEARS if covered_years is None else tuple(covered_years)
    if year not in years:
        raise Spx0dteError(
            "fomc_calendar_uncovered",
            f"no verified FOMC calendar for {day}; covered years: {years}",
        )
    table = FOMC_DECISION_DAYS if fomc_days is None else fomc_days
    return day in table


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def bs_price(
    spot: float,
    strike: float,
    t_years: float,
    iv: float,
    right: Literal["CALL", "PUT"],
    r: float = R_RATE,
) -> float:
    """European Black-Scholes option price."""

    if t_years <= 1e-10 or iv <= 1e-6:
        return max(0.0, spot - strike) if right == "CALL" else max(0.0, strike - spot)
    sqrt_t = math.sqrt(t_years)
    d1 = (math.log(spot / strike) + (r + 0.5 * iv * iv) * t_years) / (iv * sqrt_t)
    d2 = d1 - iv * sqrt_t
    df = math.exp(-r * t_years)
    if right == "CALL":
        return max(0.0, spot * _norm_cdf(d1) - strike * df * _norm_cdf(d2))
    return max(0.0, strike * df * _norm_cdf(-d2) - spot * _norm_cdf(-d1))


def t_years_from_minutes(mins_left_to_1600: float) -> float:
    """QuantData OCC 17:00 ET expiry clock in 365-day calendar years (calibrated in reel-dhn6hagl45)."""

    if mins_left_to_1600 <= 0:
        return 0.0
    return (mins_left_to_1600 + 60.0) / (365.0 * 1440.0)


def half_spread_spx(mid: float, hour_et: int, cost_mult: float = 1.0) -> float:
    """Empirical SPX 0DTE per-leg half-spread calibrated from 57,668 IBKR 0DTE quotes."""

    if cost_mult <= 0.0:
        return 0.0
    if mid < 3.0:
        hs = max(0.05, 0.015 * mid)
    else:
        rel = 0.006 if hour_et < 15 else 0.009
        hs = min(0.35, max(0.10, rel * mid))
    return hs * cost_mult


@dataclass(frozen=True)
class Spx0dteVariantSpec:
    """Validated specification for one strictly paper-only SPX 0DTE variant."""

    variant_id: str
    plan_id: str
    label: str
    portfolio_mode: Literal["regime_switch", "edge2_only", "edge1_only"]
    exit_mode: Literal["cash_1600", "close_1545", "stop_2x", "tp_50", "stop_2x_1545", "tp_50_1545"]
    edge1_mrr2_max: float = 0.75
    edge1_wing_pts: float = 20.0
    edge1_entry_min: int = 780  # 13:00 ET
    edge2_short_delta: float = 0.20
    edge2_wing_pts: float = 20.0
    edge2_min_efficiency: float = 0.45
    edge2_entry_min: int = 630  # 10:30 ET
    exclude_fomc: bool = True
    max_loss_pct_nlv: float = HARD_MAX_LOSS_PCT
    paper_only: bool = True

    def __post_init__(self) -> None:
        if not isinstance(self.variant_id, str) or not self.variant_id.strip():
            raise Spx0dteError("variant_invalid", "variant_id must be non-empty")
        if not isinstance(self.plan_id, str) or not self.plan_id.strip():
            raise Spx0dteError("variant_invalid", "plan_id must be non-empty")
        if self.plan_id not in PAPER_ONLY_PLAN_IDS:
            raise Spx0dteError(
                "plan_not_paper_only",
                f"plan_id {self.plan_id!r} is not in PAPER_ONLY_PLAN_IDS",
            )
        if type(self.paper_only) is not bool or not self.paper_only:
            raise Spx0dteError("paper_only_required", "SPX 0DTE variants are strictly paper-only")
        if self.portfolio_mode not in PORTFOLIO_MODES:
            raise Spx0dteError("variant_invalid", f"unsupported portfolio_mode {self.portfolio_mode!r}")
        if self.exit_mode not in EXIT_MODES:
            raise Spx0dteError("variant_invalid", f"unsupported exit_mode {self.exit_mode!r}")
        if not (0.0 < self.max_loss_pct_nlv <= HARD_MAX_LOSS_PCT):
            raise Spx0dteError(
                "risk_cap_above_ceiling",
                f"max_loss_pct_nlv {self.max_loss_pct_nlv} exceeds hard 2% ceiling ({HARD_MAX_LOSS_PCT})",
            )
        if type(self.exclude_fomc) is not bool or not self.exclude_fomc:
            raise Spx0dteError("fomc_exclusion_required", "ex-FOMC filter is mandatory for SPX 0DTE short premium")
        if not (0.20 <= self.edge1_mrr2_max <= 1.50):
            raise Spx0dteError("variant_invalid", "edge1_mrr2_max must be between 0.20 and 1.50")
        if not (10.0 <= self.edge1_wing_pts <= 100.0 and int(round(self.edge1_wing_pts)) % 5 == 0):
            raise Spx0dteError("variant_invalid", "edge1_wing_pts must be a 5-pt multiple in [10, 100]")
        if type(self.edge1_entry_min) is not int or not (780 <= self.edge1_entry_min <= 900):
            raise Spx0dteError("variant_invalid", "edge1_entry_min must be an integer in [780, 900] (13:00-15:00 ET)")
        if not (0.05 <= self.edge2_short_delta <= 0.45):
            raise Spx0dteError("variant_invalid", "edge2_short_delta must be in [0.05, 0.45]")
        if not (10.0 <= self.edge2_wing_pts <= 100.0 and int(round(self.edge2_wing_pts)) % 5 == 0):
            raise Spx0dteError("variant_invalid", "edge2_wing_pts must be a 5-pt multiple in [10, 100]")
        if not (0.0 <= self.edge2_min_efficiency <= 0.95):
            raise Spx0dteError("variant_invalid", "edge2_min_efficiency must be in [0.0, 0.95]")
        if type(self.edge2_entry_min) is not int or not (630 <= self.edge2_entry_min <= 900):
            raise Spx0dteError("variant_invalid", "edge2_entry_min must be an integer in [630, 900] (10:30-15:00 ET)")

    def to_dict(self) -> dict[str, Any]:
        return {
            "variantId": self.variant_id,
            "planId": self.plan_id,
            "label": self.label,
            "portfolioMode": self.portfolio_mode,
            "exitMode": self.exit_mode,
            "edge1Mrr2Max": self.edge1_mrr2_max,
            "edge1WingPts": self.edge1_wing_pts,
            "edge1EntryMin": self.edge1_entry_min,
            "edge2ShortDelta": self.edge2_short_delta,
            "edge2WingPts": self.edge2_wing_pts,
            "edge2MinEfficiency": self.edge2_min_efficiency,
            "edge2EntryMin": self.edge2_entry_min,
            "excludeFomc": self.exclude_fomc,
            "maxLossPctNlv": self.max_loss_pct_nlv,
            "paperOnly": True,
        }


def default_approved_variants() -> tuple[Spx0dteVariantSpec, ...]:
    """The three owner-approved SPX 0DTE paper-test variants wired in parallel."""

    return (
        Spx0dteVariantSpec(
            variant_id="variant_a_mrr075_cash1600",
            plan_id="spx-0dte-regime-switch-mrr075-paper",
            label="Variant A Primary: E1(MRR2<=0.75, Fly20) + E2(20D/20w) Cash 16:00 ET",
            portfolio_mode="regime_switch",
            exit_mode="cash_1600",
            edge1_mrr2_max=0.75,
            edge1_wing_pts=20.0,
            edge2_short_delta=0.20,
            edge2_wing_pts=20.0,
            edge2_min_efficiency=0.45,
        ),
        Spx0dteVariantSpec(
            variant_id="variant_a_mrr090_cash1600",
            plan_id="spx-0dte-regime-switch-mrr090-paper",
            label="Variant A Expanded: E1(MRR2<=0.90, Fly20) + E2(20D/20w) Cash 16:00 ET",
            portfolio_mode="regime_switch",
            exit_mode="cash_1600",
            edge1_mrr2_max=0.90,
            edge1_wing_pts=20.0,
            edge2_short_delta=0.20,
            edge2_wing_pts=20.0,
            edge2_min_efficiency=0.45,
        ),
        Spx0dteVariantSpec(
            variant_id="variant_b_e2_1545",
            plan_id="spx-0dte-edge2-standalone-1545-paper",
            label="Variant B Standalone: Edge 2 (20D/20w) 15:45 ET Standing Exit",
            portfolio_mode="edge2_only",
            exit_mode="close_1545",
            edge2_short_delta=0.20,
            edge2_wing_pts=20.0,
            edge2_min_efficiency=0.45,
        ),
    )


@dataclass(frozen=True)
class Spx0dteSuiteConfig:
    """Validated YAML suite config for running SPX 0DTE paper variants."""

    name: str
    starting_nlv: float
    cost_mult: float
    variants: tuple[Spx0dteVariantSpec, ...]

    def __post_init__(self) -> None:
        if not self.name.strip():
            raise Spx0dteError("config_invalid", "suite name must be non-empty")
        if not (math.isfinite(self.starting_nlv) and self.starting_nlv >= 10_000.0):
            raise Spx0dteError("config_invalid", "starting_nlv must be finite and >= 10000")
        if not (math.isfinite(self.cost_mult) and 0.0 <= self.cost_mult <= 5.0):
            raise Spx0dteError("config_invalid", "cost_mult must be in [0.0, 5.0]")
        if not self.variants:
            raise Spx0dteError("config_invalid", "suite must declare at least one variant")
        ids = [v.variant_id for v in self.variants]
        if len(set(ids)) != len(ids):
            raise Spx0dteError("duplicate_variant_id", "variant_id values must be unique")


def _cfg_bool(value: object, field: str, default: bool) -> bool:
    if value is None:
        return default
    if type(value) is not bool:
        raise Spx0dteError("config_invalid", f"{field} must be a boolean true or false")
    return value


def _cfg_float(value: object, field: str, default: float) -> float:
    if value is None:
        return default
    if isinstance(value, bool):
        raise Spx0dteError("config_invalid", f"{field} must be a number, not boolean")
    try:
        parsed = float(str(value).strip())
    except (TypeError, ValueError) as error:
        raise Spx0dteError("config_invalid", f"{field} is not a valid number") from error
    if not math.isfinite(parsed):
        raise Spx0dteError("config_invalid", f"{field} must be finite")
    return parsed


def _cfg_int(value: object, field: str, default: int) -> int:
    if value is None:
        return default
    if type(value) is not int:
        raise Spx0dteError("config_invalid", f"{field} must be a whole number")
    return value


def load_spx_0dte_suite_config(path: str | Path) -> Spx0dteSuiteConfig:
    """Load and validate an SPX 0DTE YAML suite config using stdlib-only ``parse_simple_yaml``."""

    file_path = Path(path)
    if not file_path.is_file():
        raise Spx0dteError("config_missing", f"suite config does not exist: {file_path}")
    size = file_path.stat().st_size
    if size > MAX_SCENARIO_BYTES:
        raise Spx0dteError("config_too_large", f"suite config is {size} bytes; max is {MAX_SCENARIO_BYTES}")
    try:
        raw = parse_simple_yaml(file_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ScenarioError) as error:
        raise Spx0dteError("config_parse_error", str(error)) from error

    raw_variants = raw.get("variants")
    if not isinstance(raw_variants, list) or not raw_variants:
        raise Spx0dteError("config_invalid", "variants must be a non-empty list")

    variants: list[Spx0dteVariantSpec] = []
    for item in raw_variants:
        if not isinstance(item, Mapping):
            raise Spx0dteError("config_invalid", "each variant must be a mapping")
        variants.append(
            Spx0dteVariantSpec(
                variant_id=str(item.get("variant_id", "")).strip(),
                plan_id=str(item.get("plan_id", "")).strip(),
                label=str(item.get("label", "")).strip(),
                portfolio_mode=str(item.get("portfolio_mode", "")).strip(),  # type: ignore[arg-type]
                exit_mode=str(item.get("exit_mode", "")).strip(),  # type: ignore[arg-type]
                edge1_mrr2_max=_cfg_float(item.get("edge1_mrr2_max"), "edge1_mrr2_max", 0.75),
                edge1_wing_pts=_cfg_float(item.get("edge1_wing_pts"), "edge1_wing_pts", 20.0),
                edge1_entry_min=_cfg_int(item.get("edge1_entry_min"), "edge1_entry_min", 780),
                edge2_short_delta=_cfg_float(item.get("edge2_short_delta"), "edge2_short_delta", 0.20),
                edge2_wing_pts=_cfg_float(item.get("edge2_wing_pts"), "edge2_wing_pts", 20.0),
                edge2_min_efficiency=_cfg_float(item.get("edge2_min_efficiency"), "edge2_min_efficiency", 0.45),
                edge2_entry_min=_cfg_int(item.get("edge2_entry_min"), "edge2_entry_min", 630),
                exclude_fomc=_cfg_bool(item.get("exclude_fomc"), "exclude_fomc", True),
                max_loss_pct_nlv=_cfg_float(item.get("max_loss_pct_nlv"), "max_loss_pct_nlv", HARD_MAX_LOSS_PCT),
                paper_only=_cfg_bool(item.get("paper_only"), "paper_only", True),
            )
        )
    return Spx0dteSuiteConfig(
        name=str(raw.get("name", "")).strip(),
        starting_nlv=_cfg_float(raw.get("starting_nlv"), "starting_nlv", 100_000.0),
        cost_mult=_cfg_float(raw.get("cost_mult"), "cost_mult", 1.0),
        variants=tuple(variants),
    )


@dataclass(frozen=True)
class Spx0dteSessionData:
    """One full NYSE trading session of 1-minute SPX bars and intraday 0DTE IV/delta chains."""

    day: str  # YYYY-MM-DD
    bars: tuple[tuple[int, float, float, float, float], ...]  # (minute_et, o, h, l, c)
    bar_map: Mapping[int, tuple[float, float, float, float]]
    chains: Mapping[str, Mapping[float, Mapping[str, tuple[float, float]]]]
    vix_open: float | None = None

    def spot_at(self, minute_et: int) -> float | None:
        """Strictly causal spot price at or up to 3 minutes before ``minute_et`` (never reads future bars)."""
        if minute_et in self.bar_map:
            return self.bar_map[minute_et][3]
        for dt in (-1, -2, -3):
            if (minute_et + dt) in self.bar_map:
                return self.bar_map[minute_et + dt][3]
        return None

    def close_1600(self) -> float | None:
        if not self.bars:
            return None
        for m in (960, 959, 958):
            if m in self.bar_map:
                return self.bar_map[m][3]
        return self.bars[-1][4]

    def range_between(self, m_start: int, m_end: int) -> tuple[float, float, float, float] | None:
        """Strictly causal OHLC over bars with ``m_start <= m <= m_end``."""

        sub = [b for b in self.bars if m_start <= b[0] <= m_end]
        if not sub:
            return None
        return sub[0][1], max(b[2] for b in sub), min(b[3] for b in sub), sub[-1][4]


def _parse_chain(payload_str: str, day: str) -> dict[float, dict[str, tuple[float, float]]]:
    obj = json.loads(payload_str)
    exp0 = (obj.get("data") or {}).get(day) or {}
    out: dict[float, dict[str, tuple[float, float]]] = {}
    for k_str, legs in exp0.items():
        try:
            k = float(k_str)
        except ValueError:
            continue
        rec: dict[str, tuple[float, float]] = {}
        for right in ("CALL", "PUT"):
            info = legs.get(right)
            if not isinstance(info, dict):
                continue
            iv = info.get("iv")
            delta = info.get("delta")
            if iv is not None and delta is not None:
                iv_f = float(iv)
                if iv_f > 2.5:
                    iv_f = iv_f / 100.0
                if 0.01 <= iv_f <= 4.0:
                    rec[right] = (iv_f, float(delta))
        if rec:
            out[k] = rec
    return out


def load_sessions_from_cache_db(
    cache_db_path: str | Path,
    *,
    start_day: str = "2026-06-18",
    end_day: str = "2026-12-18",
    calendar: NyseCalendar = NYSE,
) -> tuple[Spx0dteSessionData, ...]:
    """Load read-only SPX 0DTE sessions from a SQLite cache database (QuantData format)."""

    db_file = Path(cache_db_path)
    if not db_file.is_file():
        raise Spx0dteError("cache_db_missing", f"cache SQLite database not found: {db_file}")

    conn = sqlite3.connect(f"file:{db_file}?mode=ro", uri=True)
    try:
        vix_by_day: dict[str, float | None] = {}
        for d, payload in conn.execute("SELECT day, payload FROM daily_bars WHERE symbol='VIX'"):
            bar = json.loads(payload)
            vix_by_day[d] = float(bar["openPrice"]) if bar.get("openPrice") is not None else None

        chains_by_day: dict[str, dict[str, dict[float, dict[str, tuple[float, float]]]]] = {}
        for day, slot, payload in conn.execute(
            "SELECT day, slot, payload FROM term_structure WHERE symbol='SPX' AND day >= ? AND day <= ?",
            (start_day, end_day),
        ):
            parsed = _parse_chain(payload, day)
            if parsed:
                chains_by_day.setdefault(day, {})[slot] = parsed

        sessions: list[Spx0dteSessionData] = []
        raw_1m = conn.execute(
            "SELECT day, payload FROM intraday_1m WHERE symbol='SPX' AND day >= ? AND day <= ? ORDER BY day",
            (start_day, end_day),
        ).fetchall()
        for day, payload in raw_1m:
            day_date = date.fromisoformat(day)
            if not calendar.is_session(day_date) or calendar.is_early_close(day_date):
                continue
            raw = json.loads(payload)
            if not raw:
                continue
            bars: list[tuple[int, float, float, float, float]] = []
            for ts_ms_str, b in raw.items():
                dt = datetime.fromtimestamp(int(ts_ms_str) / 1000.0, tz=NEW_YORK)
                if dt.strftime("%Y-%m-%d") != day:
                    continue
                m = dt.hour * 60 + dt.minute
                if 570 <= m <= 960:
                    bars.append(
                        (
                            m,
                            float(b["openPrice"]),
                            float(b["highPrice"]),
                            float(b["lowPrice"]),
                            float(b["closePrice"]),
                        )
                    )
            bars.sort(key=lambda x: x[0])
            if len(bars) < 350 or bars[-1][0] < 955:
                continue
            bmap = {b[0]: (b[1], b[2], b[3], b[4]) for b in bars}
            sessions.append(
                Spx0dteSessionData(
                    day=day,
                    bars=tuple(bars),
                    bar_map=bmap,
                    chains=chains_by_day.get(day, {}),
                    vix_open=vix_by_day.get(day),
                )
            )
    finally:
        conn.close()
    return tuple(sessions)


def _get_clean_iv(
    chain: Mapping[float, Mapping[str, tuple[float, float]]],
    spot: float,
    strike: float,
    right: Literal["CALL", "PUT"],
) -> float | None:
    otm_right = "PUT" if strike < spot else "CALL"
    for r_try in (otm_right, right):
        if strike in chain and r_try in chain[strike]:
            iv = chain[strike][r_try][0]
            if 0.03 <= iv <= 2.5:
                return iv
    candidates: list[tuple[float, float]] = []
    for k, legs in chain.items():
        if abs(k - strike) <= 20.0:
            r_use = "PUT" if k < spot else "CALL"
            if r_use in legs and 0.03 <= legs[r_use][0] <= 2.5:
                candidates.append((abs(k - strike), legs[r_use][0]))
    if candidates:
        candidates.sort(key=lambda item: item[0])
        return candidates[0][1]
    return None


def _find_strike_by_delta(
    chain: Mapping[float, Mapping[str, tuple[float, float]]],
    spot: float,
    right: Literal["CALL", "PUT"],
    target_abs_delta: float,
) -> float | None:
    best_k: float | None = None
    best_err = 999.0
    for k, legs in chain.items():
        if int(round(k)) % 5 != 0:
            continue
        if right == "CALL" and k < spot - 5.0:
            continue
        if right == "PUT" and k > spot + 5.0:
            continue
        if right in legs:
            iv, delta = legs[right]
            if not (0.03 <= iv <= 2.5):
                continue
            err = abs(abs(delta) - target_abs_delta)
            if err < best_err:
                best_err = err
                best_k = k
    return best_k


def _implied_em_1000(session: Spx0dteSessionData) -> float | None:
    chain = session.chains.get("1000")
    spot = session.spot_at(600)
    if not chain or spot is None:
        return None
    atm = round(spot / 5.0) * 5.0
    iv_c = _get_clean_iv(chain, spot, atm, "CALL")
    iv_p = _get_clean_iv(chain, spot, atm, "PUT")
    if iv_c is None or iv_p is None:
        return None
    t_y = t_years_from_minutes(360.0)
    return bs_price(spot, atm, t_y, iv_c, "CALL") + bs_price(spot, atm, t_y, iv_p, "PUT")


@dataclass(frozen=True)
class _OptionLeg:
    strike: float
    right: Literal["CALL", "PUT"]
    qty: int  # +1 long, -1 short
    entry_mid: float
    entry_iv: float


@dataclass(frozen=True)
class Spx0dteTradeRecord:
    """One simulated broker-free SPX 0DTE paper trade."""

    day: str
    variant_id: str
    edge: Literal["edge1_calm_fly", "edge2_trend_bull_put", "edge2_trend_bear_call"]
    structure: Literal["ironButterfly", "putCreditVertical", "callCreditVertical"]
    entry_min: int
    exit_min: int
    exit_reason: str
    contracts: int
    wing_pts: float
    gross_credit_pts: float
    max_loss_usd: float
    gross_pnl_usd: float
    cost_usd: float
    net_pnl_usd: float
    legs_desc: str
    mrr2: float | None = None
    efficiency: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "day": self.day,
            "variantId": self.variant_id,
            "edge": self.edge,
            "structure": self.structure,
            "entryMin": self.entry_min,
            "exitMin": self.exit_min,
            "exitReason": self.exit_reason,
            "contracts": self.contracts,
            "wingPts": self.wing_pts,
            "grossCreditPts": self.gross_credit_pts,
            "maxLossUsd": self.max_loss_usd,
            "grossPnlUsd": self.gross_pnl_usd,
            "costUsd": self.cost_usd,
            "netPnlUsd": self.net_pnl_usd,
            "legsDesc": self.legs_desc,
            "mrr2": self.mrr2,
            "efficiency": self.efficiency,
        }


@dataclass(frozen=True)
class Spx0dteDailyMtm:
    day: str
    nlv: float
    cumulative_pnl: float
    drawdown_usd: float
    drawdown_pct: float
    status: str  # "traded", "flat", "skipped_fomc", "skipped_early_close", "refused_risk_cap"

    def to_dict(self) -> dict[str, Any]:
        return {
            "day": self.day,
            "nlv": self.nlv,
            "cumulativePnl": self.cumulative_pnl,
            "drawdownUsd": self.drawdown_usd,
            "drawdownPct": self.drawdown_pct,
            "status": self.status,
        }


@dataclass(frozen=True)
class Spx0dteMetrics:
    """Summary risk and performance statistics for one paper variant run."""

    n_trades: int
    win_rate: float
    mean_ev_usd: float
    total_pnl_usd: float
    profit_factor: float
    max_drawdown_usd: float
    calmar: float
    sharpe_annualized: float
    worst_trade_usd: float
    excl_best_ev_usd: float
    max_loss_cap_breaches: int
    refused_risk_cap: int
    ending_nlv: float

    def to_dict(self) -> dict[str, Any]:
        return {
            "nTrades": self.n_trades,
            "winRate": round(self.win_rate, 4),
            "meanEvUsd": round(self.mean_ev_usd, 2),
            "totalPnlUsd": round(self.total_pnl_usd, 2),
            "profitFactor": round(self.profit_factor, 3),
            "maxDrawdownUsd": round(self.max_drawdown_usd, 2),
            "calmar": round(self.calmar, 3),
            "sharpeAnnualized": round(self.sharpe_annualized, 3),
            "worstTradeUsd": round(self.worst_trade_usd, 2),
            "exclBestEvUsd": round(self.excl_best_ev_usd, 2),
            "maxLossCapBreaches": self.max_loss_cap_breaches,
            "refusedRiskCap": self.refused_risk_cap,
            "endingNlv": round(self.ending_nlv, 2),
        }


def compute_metrics(
    trades: Sequence[Spx0dteTradeRecord],
    daily_mtm: Sequence[Spx0dteDailyMtm],
    starting_nlv: float,
    *,
    max_loss_pct: float = HARD_MAX_LOSS_PCT,
) -> Spx0dteMetrics:
    """Compute exact risk-adjusted return metrics over a sequence of paper trades and daily MTM."""

    n = len(trades)
    refused = sum(1 for row in daily_mtm if row.status == "refused_risk_cap")
    ending_nlv = daily_mtm[-1].nlv if daily_mtm else starting_nlv
    if n == 0:
        return Spx0dteMetrics(
            n_trades=0,
            win_rate=0.0,
            mean_ev_usd=0.0,
            total_pnl_usd=0.0,
            profit_factor=0.0,
            max_drawdown_usd=0.0,
            calmar=0.0,
            sharpe_annualized=0.0,
            worst_trade_usd=0.0,
            excl_best_ev_usd=0.0,
            max_loss_cap_breaches=0,
            refused_risk_cap=refused,
            ending_nlv=ending_nlv,
        )

    pnls = [t.net_pnl_usd for t in trades]
    total_pnl = sum(pnls)
    mean_ev = total_pnl / n
    wins = sum(1 for p in pnls if p > 0)
    gross_win = sum(p for p in pnls if p > 0)
    gross_loss = abs(sum(p for p in pnls if p < 0))
    pf = gross_win / gross_loss if gross_loss > 0 else (99.0 if gross_win > 0 else 0.0)

    # Running equity curve & max drawdown across daily MTM (or trade sequence if daily_mtm empty)
    if daily_mtm:
        max_dd = max(row.drawdown_usd for row in daily_mtm)
    else:
        eq = 0.0
        peak = 0.0
        max_dd = 0.0
        for p in pnls:
            eq += p
            peak = max(peak, eq)
            max_dd = max(max_dd, peak - eq)

    # Annualized Sharpe over daily session returns (252 trading days/year)
    if len(daily_mtm) >= 2:
        daily_rets: list[float] = []
        prev_nlv = starting_nlv
        for row in daily_mtm:
            daily_rets.append((row.nlv - prev_nlv) / prev_nlv if prev_nlv > 0 else 0.0)
            prev_nlv = row.nlv
        mean_r = sum(daily_rets) / len(daily_rets)
        var_r = sum((r - mean_r) ** 2 for r in daily_rets) / max(1, len(daily_rets) - 1)
        std_r = math.sqrt(var_r)
        sharpe = (mean_r / std_r) * math.sqrt(252.0) if std_r > 1e-12 else 0.0
    else:
        std_p = math.sqrt(sum((p - mean_ev) ** 2 for p in pnls) / max(1, n - 1))
        sharpe = (mean_ev / std_p) * math.sqrt(min(252.0, float(n))) if std_p > 1e-12 else 0.0

    # Calmar = total return / max drawdown (capped when max_dd is near 0)
    calmar = total_pnl / max(max_dd, 100.0)
    worst = min(pnls)
    if n > 1:
        best_idx = max(range(n), key=lambda i: pnls[i])
        excl_best = (total_pnl - pnls[best_idx]) / (n - 1)
    else:
        excl_best = 0.0

    # Verify zero trades exceeded running NLV * max_loss_pct
    nlv_before_day: dict[str, float] = {}
    running = starting_nlv
    for row in daily_mtm:
        nlv_before_day[row.day] = running
        running = row.nlv
    breaches = sum(
        1
        for t in trades
        if t.max_loss_usd > nlv_before_day.get(t.day, starting_nlv) * max_loss_pct + 1e-6
    )

    return Spx0dteMetrics(
        n_trades=n,
        win_rate=wins / n,
        mean_ev_usd=mean_ev,
        total_pnl_usd=total_pnl,
        profit_factor=pf,
        max_drawdown_usd=max_dd,
        calmar=calmar,
        sharpe_annualized=sharpe,
        worst_trade_usd=worst,
        excl_best_ev_usd=excl_best,
        max_loss_cap_breaches=breaches,
        refused_risk_cap=refused,
        ending_nlv=ending_nlv,
    )


def _latest_causal_slot(session: Spx0dteSessionData, minute_et: int) -> str | None:
    """Latest available chain snapshot strictly at or before ``minute_et`` (zero future lookahead)."""

    causal = [s for m_s, s in SLOT_SCHEDULE if m_s <= minute_et and s in session.chains]
    return causal[-1] if causal else None


def _causal_iv_for_leg(
    session: Spx0dteSessionData,
    minute_et: int,
    spot: float,
    lg: _OptionLeg,
) -> float:
    """Resolve leg IV strictly from causal chain snapshots (<= ``minute_et``), else ``lg.entry_iv``."""

    slot = _latest_causal_slot(session, minute_et)
    if slot is not None:
        iv = _get_clean_iv(session.chains[slot], spot, lg.strike, lg.right)
        if iv is not None:
            return iv
    return lg.entry_iv


def _price_legs_at_minute(
    session: Spx0dteSessionData,
    legs: Sequence[_OptionLeg],
    minute_et: int,
) -> float | None:
    spot = session.spot_at(minute_et)
    if spot is None:
        return None
    t_y = t_years_from_minutes(max(0, 960 - minute_et))
    return sum(
        lg.qty * bs_price(spot, lg.strike, t_y, _causal_iv_for_leg(session, minute_et, spot, lg), lg.right)
        for lg in legs
    )


def _build_iron_fly_legs(
    session: Spx0dteSessionData,
    entry_min: int,
    wing_pts: float,
) -> tuple[tuple[_OptionLeg, ...], float] | None:
    slot = _latest_causal_slot(session, entry_min)
    chain = session.chains.get(slot) if slot is not None else None
    spot = session.spot_at(entry_min)
    if not chain or spot is None:
        return None
    atm = round(spot / 5.0) * 5.0
    w = max(10.0, round(wing_pts / 5.0) * 5.0)
    t_y = t_years_from_minutes(960 - entry_min)
    specs: tuple[tuple[float, Literal["CALL", "PUT"], int], ...] = (
        (atm, "PUT", -1),
        (atm, "CALL", -1),
        (atm - w, "PUT", +1),
        (atm + w, "CALL", +1),
    )
    legs: list[_OptionLeg] = []
    for k, right, qty in specs:
        iv = _get_clean_iv(chain, spot, k, right)
        if iv is None:
            return None
        legs.append(_OptionLeg(k, right, qty, bs_price(spot, k, t_y, iv, right), iv))
    return tuple(legs), w


def _build_credit_spread_legs(
    session: Spx0dteSessionData,
    entry_min: int,
    right: Literal["CALL", "PUT"],
    short_delta: float,
    wing_pts: float,
) -> tuple[tuple[_OptionLeg, ...], float] | None:
    slot = _latest_causal_slot(session, entry_min)
    chain = session.chains.get(slot) if slot is not None else None
    spot = session.spot_at(entry_min)
    if not chain or spot is None:
        return None
    ks = _find_strike_by_delta(chain, spot, right, short_delta)
    if ks is None:
        return None
    w = max(10.0, round(wing_pts / 5.0) * 5.0)
    kl = ks - w if right == "PUT" else ks + w
    t_y = t_years_from_minutes(960 - entry_min)
    legs: list[_OptionLeg] = []
    for k, qty in ((ks, -1), (kl, +1)):
        iv = _get_clean_iv(chain, spot, k, right)
        if iv is None:
            return None
        legs.append(_OptionLeg(k, right, qty, bs_price(spot, k, t_y, iv, right), iv))
    return tuple(legs), w


def _simulate_position(
    *,
    session: Spx0dteSessionData,
    variant: Spx0dteVariantSpec,
    edge: Literal["edge1_calm_fly", "edge2_trend_bull_put", "edge2_trend_bear_call"],
    structure: Literal["ironButterfly", "putCreditVertical", "callCreditVertical"],
    legs: tuple[_OptionLeg, ...],
    wing_pts: float,
    entry_min: int,
    current_nlv: float,
    cost_mult: float,
    mrr2: float | None = None,
    efficiency: float | None = None,
) -> tuple[Spx0dteTradeRecord | None, str]:
    """Simulate one defined-risk 0DTE trade with strict running-NLV 2% max-loss gate."""

    if structure not in ALLOWED_STRUCTURES:
        return None, "refused_structure"

    entry_hour = entry_min // 60
    entry_val_pts = sum(lg.qty * lg.entry_mid for lg in legs)
    gross_credit_pts = -entry_val_pts
    if gross_credit_pts <= 0.0:
        return None, "flat"

    num_legs = sum(abs(lg.qty) for lg in legs)
    entry_slip_pts = sum(abs(lg.qty) * half_spread_spx(lg.entry_mid, entry_hour, cost_mult) for lg in legs)
    entry_fee_usd = (num_legs * FEE_OPEN_LEG) if cost_mult > 0 else 0.0
    net_credit_after_entry_usd = (gross_credit_pts - entry_slip_pts) * SPX_MULTIPLIER - entry_fee_usd
    if net_credit_after_entry_usd <= 0.0:
        return None, "flat"

    # Conservative closing-fee reserve included in max-loss gate check.
    closing_fee_reserve = (
        (num_legs * FEE_SETTLE_ITM_LEG) if variant.exit_mode == "cash_1600" else (num_legs * FEE_CLOSE_LEG)
    ) * (1.0 if cost_mult > 0 else 0.0)
    max_loss_per_contract = max(
        100.0,
        wing_pts * SPX_MULTIPLIER - net_credit_after_entry_usd + closing_fee_reserve,
    )

    cap_usd = current_nlv * min(variant.max_loss_pct_nlv, HARD_MAX_LOSS_PCT)
    if max_loss_per_contract > cap_usd + 1e-6:
        return None, "refused_risk_cap"

    # Determine exit timing (zero lookahead: walks forward minute by minute)
    exit_min = 960
    exit_reason = "cash_1600"
    is_cash_settle = True

    if variant.exit_mode == "close_1545":
        exit_min = 945
        exit_reason = "close_1545"
        is_cash_settle = False
    elif variant.exit_mode in ("stop_2x", "tp_50", "stop_2x_1545", "tp_50_1545"):
        fallback_1545 = variant.exit_mode.endswith("_1545")
        fallback_min = 945 if fallback_1545 else 960
        tp_frac = 0.50 if "tp_50" in variant.exit_mode else None
        stop_mult = 2.0 if "stop_2x" in variant.exit_mode else None
        hit_early = False
        for m in range(entry_min + 1, min(958, fallback_min + 1)):
            if m not in session.bar_map:
                continue
            cur_val_pts = _price_legs_at_minute(session, legs, m)
            if cur_val_pts is None:
                continue
            unreal_pts = cur_val_pts - entry_val_pts
            if tp_frac is not None and unreal_pts >= tp_frac * gross_credit_pts:
                exit_min = m
                exit_reason = "tp_50"
                is_cash_settle = False
                hit_early = True
                break
            if stop_mult is not None and unreal_pts <= -stop_mult * gross_credit_pts:
                exit_min = m
                exit_reason = "stop_2x"
                is_cash_settle = False
                hit_early = True
                break
        if not hit_early:
            exit_min = 945 if fallback_1545 else 960
            exit_reason = "close_1545" if fallback_1545 else "cash_1600"
            is_cash_settle = not fallback_1545

    exit_spot = session.close_1600() if is_cash_settle else session.spot_at(exit_min)
    if exit_spot is None:
        return None, "flat"

    if is_cash_settle:
        exit_val_pts = 0.0
        exit_fee_usd = 0.0
        for lg in legs:
            intr = max(0.0, exit_spot - lg.strike) if lg.right == "CALL" else max(0.0, lg.strike - exit_spot)
            exit_val_pts += lg.qty * intr
            if cost_mult > 0:
                exit_fee_usd += abs(lg.qty) * (FEE_SETTLE_ITM_LEG if intr > 0 else FEE_SETTLE_OTM_LEG)
        exit_slip_pts = 0.0
    else:
        exit_hour = exit_min // 60
        t_y = t_years_from_minutes(max(0, 960 - exit_min))
        exit_val_pts = 0.0
        exit_slip_pts = 0.0
        exit_fee_usd = 0.0
        for lg in legs:
            iv = _causal_iv_for_leg(session, exit_min, exit_spot, lg)
            mid_exit = bs_price(exit_spot, lg.strike, t_y, iv, lg.right)
            exit_val_pts += lg.qty * mid_exit
            exit_slip_pts += abs(lg.qty) * half_spread_spx(mid_exit, exit_hour, cost_mult)
            if cost_mult > 0:
                exit_fee_usd += abs(lg.qty) * FEE_CLOSE_LEG

    gross_pnl_usd = (exit_val_pts - entry_val_pts) * SPX_MULTIPLIER
    total_cost_usd = (entry_slip_pts + exit_slip_pts) * SPX_MULTIPLIER + entry_fee_usd + exit_fee_usd
    net_pnl_usd = gross_pnl_usd - total_cost_usd
    legs_desc = "/".join(f"{'+' if lg.qty > 0 else '-'}{int(lg.strike)}{lg.right[0]}" for lg in legs)

    return (
        Spx0dteTradeRecord(
            day=session.day,
            variant_id=variant.variant_id,
            edge=edge,
            structure=structure,
            entry_min=entry_min,
            exit_min=exit_min,
            exit_reason=exit_reason,
            contracts=1,
            wing_pts=wing_pts,
            gross_credit_pts=round(gross_credit_pts, 3),
            max_loss_usd=round(max_loss_per_contract, 2),
            gross_pnl_usd=round(gross_pnl_usd, 2),
            cost_usd=round(total_cost_usd, 2),
            net_pnl_usd=round(net_pnl_usd, 2),
            legs_desc=legs_desc,
            mrr2=round(mrr2, 4) if mrr2 is not None else None,
            efficiency=round(efficiency, 4) if efficiency is not None else None,
        ),
        "traded",
    )


class Spx0dteLedgerStore:
    """Durable SQLite ledger for one isolated SPX 0DTE paper variant (Rule 13 compliant)."""

    def __init__(self, db_path: str | Path) -> None:
        assert_no_broker_modules_loaded()
        self._path = Path(db_path)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(str(self._path))
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._init_schema()

    def _init_schema(self) -> None:
        self._conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS run_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS trades (
                day TEXT PRIMARY KEY,
                variant_id TEXT NOT NULL,
                edge TEXT NOT NULL,
                structure TEXT NOT NULL,
                entry_min INTEGER NOT NULL,
                exit_min INTEGER NOT NULL,
                exit_reason TEXT NOT NULL,
                contracts INTEGER NOT NULL,
                wing_pts REAL NOT NULL,
                gross_credit_pts REAL NOT NULL,
                max_loss_usd REAL NOT NULL,
                gross_pnl_usd REAL NOT NULL,
                cost_usd REAL NOT NULL,
                net_pnl_usd REAL NOT NULL,
                legs_desc TEXT NOT NULL,
                mrr2 REAL,
                efficiency REAL
            );
            CREATE TABLE IF NOT EXISTS daily_mtm (
                day TEXT PRIMARY KEY,
                nlv REAL NOT NULL,
                cumulative_pnl REAL NOT NULL,
                drawdown_usd REAL NOT NULL,
                drawdown_pct REAL NOT NULL,
                status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS optimization_rounds (
                round_num INTEGER NOT NULL,
                variant_id TEXT NOT NULL,
                split TEXT NOT NULL,
                score REAL NOT NULL,
                metrics_json TEXT NOT NULL,
                PRIMARY KEY (round_num, variant_id, split)
            );
            """
        )
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()

    def __enter__(self) -> Spx0dteLedgerStore:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def save_run(
        self,
        *,
        variant: Spx0dteVariantSpec,
        starting_nlv: float,
        cost_mult: float,
        trades: Sequence[Spx0dteTradeRecord],
        daily_mtm: Sequence[Spx0dteDailyMtm],
        metrics: Spx0dteMetrics,
        state_hash: str,
    ) -> None:
        with self._conn:
            meta = {
                "variant_id": variant.variant_id,
                "plan_id": variant.plan_id,
                "label": variant.label,
                "paper_only": "true",
                "starting_nlv": f"{starting_nlv:.2f}",
                "cost_mult": f"{cost_mult:.3f}",
                "state_hash": state_hash,
                "variant_spec": json.dumps(variant.to_dict(), sort_keys=True),
                "metrics": json.dumps(metrics.to_dict(), sort_keys=True),
            }
            for k, v in meta.items():
                self._conn.execute(
                    "INSERT OR REPLACE INTO run_meta (key, value) VALUES (?, ?)", (k, v)
                )
            self._conn.execute("DELETE FROM trades")
            for t in trades:
                self._conn.execute(
                    """
                    INSERT INTO trades VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        t.day,
                        t.variant_id,
                        t.edge,
                        t.structure,
                        t.entry_min,
                        t.exit_min,
                        t.exit_reason,
                        t.contracts,
                        t.wing_pts,
                        t.gross_credit_pts,
                        t.max_loss_usd,
                        t.gross_pnl_usd,
                        t.cost_usd,
                        t.net_pnl_usd,
                        t.legs_desc,
                        t.mrr2,
                        t.efficiency,
                    ),
                )
            self._conn.execute("DELETE FROM daily_mtm")
            for row in daily_mtm:
                self._conn.execute(
                    "INSERT INTO daily_mtm VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        row.day,
                        row.nlv,
                        row.cumulative_pnl,
                        row.drawdown_usd,
                        row.drawdown_pct,
                        row.status,
                    ),
                )

    def clear_optimization_rounds(self) -> None:
        with self._conn:
            self._conn.execute("DELETE FROM optimization_rounds")

    def save_optimization_row(
        self,
        *,
        round_num: int,
        variant_id: str,
        split: str,
        score: float,
        metrics: Mapping[str, Any],
    ) -> None:
        with self._conn:
            self._conn.execute(
                "INSERT OR REPLACE INTO optimization_rounds VALUES (?, ?, ?, ?, ?)",
                (round_num, variant_id, split, float(score), json.dumps(dict(metrics), sort_keys=True)),
            )

    def load_summary(self) -> dict[str, Any]:
        meta = dict(self._conn.execute("SELECT key, value FROM run_meta").fetchall())
        if "variant_id" not in meta:
            raise Spx0dteError("checkpoint_empty", f"checkpoint has no saved SPX 0DTE run: {self._path}")
        trades_count = int(self._conn.execute("SELECT COUNT(*) FROM trades").fetchone()[0])
        days_count = int(self._conn.execute("SELECT COUNT(*) FROM daily_mtm").fetchone()[0])
        opt_rows = self._conn.execute(
            "SELECT round_num, variant_id, split, score FROM optimization_rounds ORDER BY round_num, score DESC"
        ).fetchall()
        return {
            "variantId": meta["variant_id"],
            "planId": meta["plan_id"],
            "label": meta["label"],
            "paperOnly": meta.get("paper_only") == "true",
            "startingNlv": float(meta["starting_nlv"]),
            "costMult": float(meta["cost_mult"]),
            "stateHash": meta["state_hash"],
            "tradesCount": trades_count,
            "sessionsCount": days_count,
            "metrics": json.loads(meta["metrics"]),
            "optimizationRoundsCount": len(opt_rows),
        }


@dataclass(frozen=True)
class Spx0dteRunResult:
    variant: Spx0dteVariantSpec
    trades: tuple[Spx0dteTradeRecord, ...]
    daily_mtm: tuple[Spx0dteDailyMtm, ...]
    metrics: Spx0dteMetrics
    state_hash: str
    checkpoint_path: str | None = None

    def to_summary_dict(self) -> dict[str, Any]:
        return {
            "variantId": self.variant.variant_id,
            "planId": self.variant.plan_id,
            "label": self.variant.label,
            "paperOnly": True,
            "stateHash": self.state_hash,
            "checkpointPath": self.checkpoint_path,
            "metrics": self.metrics.to_dict(),
        }


class Spx0dtePaperRunner:
    """Strictly broker-free, zero-lookahead forward paper runner for one SPX 0DTE variant."""

    def __init__(
        self,
        variant: Spx0dteVariantSpec,
        *,
        starting_nlv: float = 100_000.0,
        cost_mult: float = 1.0,
        calendar: NyseCalendar = NYSE,
        fomc_days: frozenset[str] | None = None,
        covered_years: Sequence[int] | None = None,
    ) -> None:
        assert_no_broker_modules_loaded()
        assert_broker_free_object(calendar, role="calendar")
        if not (math.isfinite(starting_nlv) and starting_nlv > 0):
            raise Spx0dteError("nlv_invalid", "starting_nlv must be finite and positive")
        if not (math.isfinite(cost_mult) and cost_mult >= 0.0):
            raise Spx0dteError("cost_mult_invalid", "cost_mult must be finite and >= 0")
        self._variant = variant
        self._starting_nlv = starting_nlv
        self._cost_mult = cost_mult
        self._calendar = calendar
        self._fomc_days = fomc_days
        self._covered_years = covered_years

    def run_sessions(
        self,
        sessions: Sequence[Spx0dteSessionData],
        *,
        checkpoint_path: str | Path | None = None,
    ) -> Spx0dteRunResult:
        assert_no_broker_modules_loaded()
        current_nlv = self._starting_nlv
        peak_nlv = self._starting_nlv
        cum_pnl = 0.0
        trades: list[Spx0dteTradeRecord] = []
        daily_mtm: list[Spx0dteDailyMtm] = []

        for session in sorted(sessions, key=lambda s: s.day):
            assert_no_broker_modules_loaded()
            day_date = date.fromisoformat(session.day)
            if not self._calendar.is_session(day_date) or self._calendar.is_early_close(day_date):
                daily_mtm.append(
                    Spx0dteDailyMtm(
                        day=session.day,
                        nlv=round(current_nlv, 2),
                        cumulative_pnl=round(cum_pnl, 2),
                        drawdown_usd=round(peak_nlv - current_nlv, 2),
                        drawdown_pct=round(((peak_nlv - current_nlv) / peak_nlv) * 100.0, 4),
                        status="skipped_early_close",
                    )
                )
                continue

            if self._variant.exclude_fomc and is_fomc_decision_day(
                session.day,
                fomc_days=self._fomc_days,
                covered_years=self._covered_years,
            ):
                daily_mtm.append(
                    Spx0dteDailyMtm(
                        day=session.day,
                        nlv=round(current_nlv, 2),
                        cumulative_pnl=round(cum_pnl, 2),
                        drawdown_usd=round(peak_nlv - current_nlv, 2),
                        drawdown_pct=round(((peak_nlv - current_nlv) / peak_nlv) * 100.0, 4),
                        status="skipped_fomc",
                    )
                )
                continue

            trade, status = self._evaluate_session(session, current_nlv)
            if trade is not None:
                trades.append(trade)
                cum_pnl += trade.net_pnl_usd
                current_nlv += trade.net_pnl_usd
                peak_nlv = max(peak_nlv, current_nlv)

            dd_usd = max(0.0, peak_nlv - current_nlv)
            dd_pct = (dd_usd / peak_nlv) * 100.0 if peak_nlv > 0 else 0.0
            daily_mtm.append(
                Spx0dteDailyMtm(
                    day=session.day,
                    nlv=round(current_nlv, 2),
                    cumulative_pnl=round(cum_pnl, 2),
                    drawdown_usd=round(dd_usd, 2),
                    drawdown_pct=round(dd_pct, 4),
                    status=status,
                )
            )

        metrics = compute_metrics(
            trades,
            daily_mtm,
            self._starting_nlv,
            max_loss_pct=self._variant.max_loss_pct_nlv,
        )
        hash_payload = json.dumps(
            {
                "variant": self._variant.to_dict(),
                "startingNlv": round(self._starting_nlv, 2),
                "costMult": round(self._cost_mult, 4),
                "trades": [t.to_dict() for t in trades],
                "daily": [row.to_dict() for row in daily_mtm],
            },
            sort_keys=True,
        ).encode("utf-8")
        state_hash = sha256(hash_payload).hexdigest()

        saved_path: str | None = None
        if checkpoint_path is not None:
            with Spx0dteLedgerStore(checkpoint_path) as store:
                assert_broker_free_object(store, role="ledger_store")
                store.save_run(
                    variant=self._variant,
                    starting_nlv=self._starting_nlv,
                    cost_mult=self._cost_mult,
                    trades=trades,
                    daily_mtm=daily_mtm,
                    metrics=metrics,
                    state_hash=state_hash,
                )
            saved_path = str(checkpoint_path)

        return Spx0dteRunResult(
            variant=self._variant,
            trades=tuple(trades),
            daily_mtm=tuple(daily_mtm),
            metrics=metrics,
            state_hash=state_hash,
            checkpoint_path=saved_path,
        )

    def _evaluate_session(
        self,
        session: Spx0dteSessionData,
        current_nlv: float,
    ) -> tuple[Spx0dteTradeRecord | None, str]:
        # 1. Edge 2 (10:30 ET 30m-ORB breakout) runs first in regime_switch and edge2_only.
        if self._variant.portfolio_mode in ("regime_switch", "edge2_only"):
            e2_result = self._try_edge2(session, current_nlv)
            if e2_result is not None:
                return e2_result

        # 2. Edge 1 (13:00 ET Calm-Day ATM Iron Butterfly) runs only if Edge 2 did not trade.
        if self._variant.portfolio_mode in ("regime_switch", "edge1_only"):
            e1_result = self._try_edge1(session, current_nlv)
            if e1_result is not None:
                return e1_result

        return None, "flat"

    def _try_edge2(
        self,
        session: Spx0dteSessionData,
        current_nlv: float,
    ) -> tuple[Spx0dteTradeRecord | None, str] | None:
        entry_min = self._variant.edge2_entry_min
        orb = session.range_between(570, 600)  # 09:30–10:00 ET strictly causal
        pre = session.range_between(570, entry_min)  # 09:30–10:30 ET strictly causal
        if orb is None or pre is None:
            return None
        _, orh, orl, _ = orb
        op, hi, lo, spot = pre
        rng = hi - lo
        if rng <= 0.0:
            return None
        eff = abs(spot - op) / rng
        if eff < self._variant.edge2_min_efficiency:
            return None

        if spot > orh and spot > op:
            built = _build_credit_spread_legs(
                session,
                entry_min,
                "PUT",
                self._variant.edge2_short_delta,
                self._variant.edge2_wing_pts,
            )
            if built is None:
                return None
            legs, wing_pts = built
            return _simulate_position(
                session=session,
                variant=self._variant,
                edge="edge2_trend_bull_put",
                structure="putCreditVertical",
                legs=legs,
                wing_pts=wing_pts,
                entry_min=entry_min,
                current_nlv=current_nlv,
                cost_mult=self._cost_mult,
                efficiency=eff,
            )

        if spot < orl and spot < op:
            built = _build_credit_spread_legs(
                session,
                entry_min,
                "CALL",
                self._variant.edge2_short_delta,
                self._variant.edge2_wing_pts,
            )
            if built is None:
                return None
            legs, wing_pts = built
            return _simulate_position(
                session=session,
                variant=self._variant,
                edge="edge2_trend_bear_call",
                structure="callCreditVertical",
                legs=legs,
                wing_pts=wing_pts,
                entry_min=entry_min,
                current_nlv=current_nlv,
                cost_mult=self._cost_mult,
                efficiency=eff,
            )
        return None

    def _try_edge1(
        self,
        session: Spx0dteSessionData,
        current_nlv: float,
    ) -> tuple[Spx0dteTradeRecord | None, str] | None:
        entry_min = self._variant.edge1_entry_min
        rng = session.range_between(570, entry_min)  # 09:30–13:00 ET strictly causal
        if rng is None:
            return None
        _, hi, lo, _ = rng
        em = _implied_em_1000(session)
        if em is None or em <= 0.0:
            return None
        mrr2 = (hi - lo) / (2.0 * em)
        if mrr2 > self._variant.edge1_mrr2_max:
            return None

        built = _build_iron_fly_legs(session, entry_min, self._variant.edge1_wing_pts)
        if built is None:
            return None
        legs, wing_pts = built
        return _simulate_position(
            session=session,
            variant=self._variant,
            edge="edge1_calm_fly",
            structure="ironButterfly",
            legs=legs,
            wing_pts=wing_pts,
            entry_min=entry_min,
            current_nlv=current_nlv,
            cost_mult=self._cost_mult,
            mrr2=mrr2,
        )


def run_parallel_variants(
    variants: Sequence[Spx0dteVariantSpec],
    sessions: Sequence[Spx0dteSessionData],
    *,
    starting_nlv: float = 100_000.0,
    cost_mult: float = 1.0,
    checkpoint_dir: str | Path | None = None,
    calendar: NyseCalendar = NYSE,
    fomc_days: frozenset[str] | None = None,
    covered_years: Sequence[int] | None = None,
) -> tuple[Spx0dteRunResult, ...]:
    """Run multiple strictly isolated SPX 0DTE paper variants in parallel against the same sessions."""

    assert_no_broker_modules_loaded()
    results: list[Spx0dteRunResult] = []
    ckpt_root = Path(checkpoint_dir) if checkpoint_dir is not None else None
    for variant in variants:
        runner = Spx0dtePaperRunner(
            variant,
            starting_nlv=starting_nlv,
            cost_mult=cost_mult,
            calendar=calendar,
            fomc_days=fomc_days,
            covered_years=covered_years,
        )
        ckpt_path = (ckpt_root / f"{variant.variant_id}.sqlite3") if ckpt_root is not None else None
        results.append(runner.run_sessions(sessions, checkpoint_path=ckpt_path))
    return tuple(results)


def _dsr_haircut_sharpe(sharpe: float, n_trials: int, n_sessions: int) -> float:
    """Multiple-testing expected-max Sharpe haircut (Bailey & Lopez de Prado approximation)."""

    if n_trials <= 1 or n_sessions <= 2:
        return sharpe
    euler_gamma = 0.5772156649
    # Expected maximum of N standard normal draws scaled to annualized Sharpe noise
    z_max = (1.0 - euler_gamma) * math.sqrt(2.0 * math.log(max(2, n_trials)))
    sr_noise = z_max / math.sqrt(max(1.0, float(n_sessions) / 252.0)) * 0.15
    return sharpe - sr_noise


def _risk_adjusted_score(
    train_m: Spx0dteMetrics,
    val_m: Spx0dteMetrics,
    stress2x_m: Spx0dteMetrics,
    *,
    n_trials: int,
    n_tv_sessions: int,
) -> float:
    """Composite risk-adjusted return score (Calmar + DSR-adjusted Sharpe + 2x stress + OOS consistency)."""

    avg_sharpe = 0.5 * (train_m.sharpe_annualized + val_m.sharpe_annualized)
    dsr_sharpe = _dsr_haircut_sharpe(avg_sharpe, n_trials, n_tv_sessions)
    avg_calmar = 0.5 * (train_m.calmar + val_m.calmar)
    stress_bonus = 0.5 if stress2x_m.mean_ev_usd > 0 else -2.0
    consistency = 1.0 if (train_m.mean_ev_usd > 0 and val_m.mean_ev_usd > 0) else -3.0
    return round(0.45 * dsr_sharpe + 0.35 * avg_calmar + 0.20 * min(stress2x_m.profit_factor, 5.0) + stress_bonus + consistency, 4)


@dataclass(frozen=True)
class OptimizationCandidateResult:
    round_num: int
    variant: Spx0dteVariantSpec
    train_metrics: Spx0dteMetrics
    val_metrics: Spx0dteMetrics
    stress_2x_metrics: Spx0dteMetrics
    passed_gates: bool
    gate_failures: tuple[str, ...]
    score: float

    def to_dict(self) -> dict[str, Any]:
        return {
            "roundNum": self.round_num,
            "variantId": self.variant.variant_id,
            "planId": self.variant.plan_id,
            "label": self.variant.label,
            "exitMode": self.variant.exit_mode,
            "portfolioMode": self.variant.portfolio_mode,
            "passedGates": self.passed_gates,
            "gateFailures": list(self.gate_failures),
            "score": self.score,
            "train": self.train_metrics.to_dict(),
            "val": self.val_metrics.to_dict(),
            "stress2x": self.stress_2x_metrics.to_dict(),
        }


@dataclass(frozen=True)
class OptimizationReport:
    """Result of the 3-round strictly sealed-holdout parallel paper-optimization loop."""

    train_window: str
    val_window: str
    holdout_window: str
    total_candidates_tested: int
    round1_count: int
    round2_count: int
    survivors: tuple[OptimizationCandidateResult, ...]
    eliminated: tuple[OptimizationCandidateResult, ...]
    champion: OptimizationCandidateResult | None
    best_1545_variant: OptimizationCandidateResult | None
    holdout_evaluations: Mapping[str, Spx0dteMetrics]
    full_sample_baselines: Mapping[str, Spx0dteMetrics]

    def to_dict(self) -> dict[str, Any]:
        return {
            "trainWindow": self.train_window,
            "valWindow": self.val_window,
            "holdoutWindow": self.holdout_window,
            "totalCandidatesTested": self.total_candidates_tested,
            "round1Count": self.round1_count,
            "round2Count": self.round2_count,
            "champion": None if self.champion is None else self.champion.to_dict(),
            "best1545Variant": None if self.best_1545_variant is None else self.best_1545_variant.to_dict(),
            "survivors": [item.to_dict() for item in self.survivors],
            "eliminatedCount": len(self.eliminated),
            "holdoutEvaluations": {k: v.to_dict() for k, v in self.holdout_evaluations.items()},
            "fullSampleBaselines": {k: v.to_dict() for k, v in self.full_sample_baselines.items()},
        }


def _round1_candidate_grid() -> tuple[Spx0dteVariantSpec, ...]:
    """Round 1: 3 approved baselines + core sensitivity grid tested in parallel."""

    baselines = list(default_approved_variants())
    extras = [
        Spx0dteVariantSpec(
            variant_id="opt_r1_rs_mrr065_cash1600",
            plan_id="spx-0dte-regime-switch-mrr075-paper",
            label="R1: E1(MRR2<=0.65) + E2(20D/20w) Cash 16:00",
            portfolio_mode="regime_switch",
            exit_mode="cash_1600",
            edge1_mrr2_max=0.65,
        ),
        Spx0dteVariantSpec(
            variant_id="opt_r1_rs_mrr085_cash1600",
            plan_id="spx-0dte-regime-switch-mrr090-paper",
            label="R1: E1(MRR2<=0.85) + E2(20D/20w) Cash 16:00",
            portfolio_mode="regime_switch",
            exit_mode="cash_1600",
            edge1_mrr2_max=0.85,
        ),
        Spx0dteVariantSpec(
            variant_id="opt_r1_rs_mrr090_stop2x",
            plan_id="spx-0dte-regime-switch-mrr090-paper",
            label="R1: E1(MRR2<=0.90) + E2(20D/20w) 2x Credit Stop",
            portfolio_mode="regime_switch",
            exit_mode="stop_2x",
            edge1_mrr2_max=0.90,
        ),
        Spx0dteVariantSpec(
            variant_id="opt_r1_rs_mrr090_close1545",
            plan_id="spx-0dte-regime-switch-mrr090-paper",
            label="R1: E1(MRR2<=0.90) + E2(20D/20w) Close 15:45",
            portfolio_mode="regime_switch",
            exit_mode="close_1545",
            edge1_mrr2_max=0.90,
        ),
        Spx0dteVariantSpec(
            variant_id="opt_r1_rs_mrr075_d15_cash1600",
            plan_id="spx-0dte-regime-switch-mrr075-paper",
            label="R1: E1(MRR2<=0.75) + E2(15D/20w) Cash 16:00",
            portfolio_mode="regime_switch",
            exit_mode="cash_1600",
            edge1_mrr2_max=0.75,
            edge2_short_delta=0.15,
        ),
        Spx0dteVariantSpec(
            variant_id="opt_r1_rs_mrr090_w15_cash1600",
            plan_id="spx-0dte-regime-switch-mrr090-paper",
            label="R1: E1(MRR2<=0.90, 15w) + E2(20D/15w) Cash 16:00",
            portfolio_mode="regime_switch",
            exit_mode="cash_1600",
            edge1_mrr2_max=0.90,
            edge1_wing_pts=15.0,
            edge2_wing_pts=15.0,
        ),
        Spx0dteVariantSpec(
            variant_id="opt_r1_e2_20d_cash1600",
            plan_id="spx-0dte-regime-switch-mrr075-paper",
            label="R1: Edge 2 Standalone (20D/20w) Cash 16:00",
            portfolio_mode="edge2_only",
            exit_mode="cash_1600",
        ),
        Spx0dteVariantSpec(
            variant_id="opt_r1_e2_15d_close1545",
            plan_id="spx-0dte-edge2-standalone-1545-paper",
            label="R1: Edge 2 Standalone (15D/20w) Close 15:45",
            portfolio_mode="edge2_only",
            exit_mode="close_1545",
            edge2_short_delta=0.15,
        ),
        Spx0dteVariantSpec(
            variant_id="opt_r1_e2_20d_stop2x_1545",
            plan_id="spx-0dte-edge2-standalone-1545-paper",
            label="R1: Edge 2 Standalone (20D/20w) 2x Stop + 15:45",
            portfolio_mode="edge2_only",
            exit_mode="stop_2x_1545",
        ),
    ]
    return tuple(baselines + extras)


def _expand_round2_neighbors(
    leaders: Sequence[OptimizationCandidateResult],
    existing_keys: set[tuple[Any, ...]],
) -> tuple[Spx0dteVariantSpec, ...]:
    """Generate Round-2 neighborhood candidates strictly from Round-1 Train+Val leaders."""

    expanded: list[Spx0dteVariantSpec] = []
    idx = 0
    for leader in leaders[:3]:
        base = leader.variant
        for dmrr in (-0.05, 0.0, 0.05):
            for deff in (-0.05, 0.0, 0.05):
                mrr = round(base.edge1_mrr2_max + dmrr, 2)
                eff = round(base.edge2_min_efficiency + deff, 2)
                if not (0.55 <= mrr <= 1.00) or not (0.35 <= eff <= 0.60):
                    continue
                if base.portfolio_mode == "edge2_only" and dmrr != 0.0:
                    continue
                key = (
                    base.portfolio_mode,
                    base.exit_mode,
                    mrr,
                    base.edge1_wing_pts,
                    base.edge2_short_delta,
                    base.edge2_wing_pts,
                    eff,
                )
                if key in existing_keys:
                    continue
                existing_keys.add(key)
                idx += 1
                expanded.append(
                    Spx0dteVariantSpec(
                        variant_id=f"opt_r2_{idx:02d}_{base.portfolio_mode}_{base.exit_mode}",
                        plan_id=base.plan_id,
                        label=f"R2 Neighbor: {base.portfolio_mode} mrr={mrr:.2f} d={base.edge2_short_delta:.2f} eff={eff:.2f} {base.exit_mode}",
                        portfolio_mode=base.portfolio_mode,
                        exit_mode=base.exit_mode,
                        edge1_mrr2_max=mrr,
                        edge1_wing_pts=base.edge1_wing_pts,
                        edge2_short_delta=base.edge2_short_delta,
                        edge2_wing_pts=base.edge2_wing_pts,
                        edge2_min_efficiency=eff,
                    )
                )
    return tuple(expanded)


def _evaluate_candidate_tv(
    *,
    round_num: int,
    variant: Spx0dteVariantSpec,
    train_sessions: Sequence[Spx0dteSessionData],
    val_sessions: Sequence[Spx0dteSessionData],
    starting_nlv: float,
    n_trials_estimate: int,
    min_trades_train: int,
    min_trades_val: int,
    calendar: NyseCalendar,
    fomc_days: frozenset[str] | None,
    covered_years: Sequence[int] | None,
) -> OptimizationCandidateResult:
    tv_sessions = tuple(train_sessions) + tuple(val_sessions)
    train_run = Spx0dtePaperRunner(
        variant,
        starting_nlv=starting_nlv,
        cost_mult=1.0,
        calendar=calendar,
        fomc_days=fomc_days,
        covered_years=covered_years,
    ).run_sessions(train_sessions)
    val_run = Spx0dtePaperRunner(
        variant,
        starting_nlv=starting_nlv,
        cost_mult=1.0,
        calendar=calendar,
        fomc_days=fomc_days,
        covered_years=covered_years,
    ).run_sessions(val_sessions)
    stress2x_run = Spx0dtePaperRunner(
        variant,
        starting_nlv=starting_nlv,
        cost_mult=2.0,
        calendar=calendar,
        fomc_days=fomc_days,
        covered_years=covered_years,
    ).run_sessions(tv_sessions)

    failures: list[str] = []
    if train_run.metrics.max_loss_cap_breaches > 0 or val_run.metrics.max_loss_cap_breaches > 0:
        failures.append("max_loss_cap_breach")
    if train_run.metrics.n_trades < min_trades_train:
        failures.append(f"train_trades_lt_{min_trades_train}")
    if val_run.metrics.n_trades < min_trades_val:
        failures.append(f"val_trades_lt_{min_trades_val}")
    if train_run.metrics.mean_ev_usd <= 0.0:
        failures.append("train_ev_nonpositive")
    if val_run.metrics.mean_ev_usd <= 0.0:
        failures.append("val_ev_nonpositive")
    if stress2x_run.metrics.mean_ev_usd <= 0.0:
        failures.append("stress_2x_ev_nonpositive")
    if min(train_run.metrics.profit_factor, val_run.metrics.profit_factor) < 1.25:
        failures.append("profit_factor_lt_1_25")
    if train_run.metrics.excl_best_ev_usd <= 0.0 and val_run.metrics.excl_best_ev_usd <= 0.0:
        failures.append("top_day_dependent")

    score = _risk_adjusted_score(
        train_run.metrics,
        val_run.metrics,
        stress2x_run.metrics,
        n_trials=n_trials_estimate,
        n_tv_sessions=len(tv_sessions),
    )
    return OptimizationCandidateResult(
        round_num=round_num,
        variant=variant,
        train_metrics=train_run.metrics,
        val_metrics=val_run.metrics,
        stress_2x_metrics=stress2x_run.metrics,
        passed_gates=len(failures) == 0,
        gate_failures=tuple(failures),
        score=score,
    )


def run_parallel_optimization_loop(
    sessions: Sequence[Spx0dteSessionData],
    *,
    starting_nlv: float = 100_000.0,
    checkpoint_dir: str | Path | None = None,
    min_trades_train: int = 5,
    min_trades_val: int = 3,
    calendar: NyseCalendar = NYSE,
    fomc_days: frozenset[str] | None = None,
    covered_years: Sequence[int] | None = None,
) -> OptimizationReport:
    """Run the 3-round strictly sealed-holdout parallel paper-optimization loop.

    Splits ``sessions`` chronologically into Train (~50%), Validation (~25%), and Sealed
    Holdout (~25%). Rounds 1 and 2 inspect Train + Validation only (zero holdout leakage).
    Round 3 prunes failures, applies a multiple-testing DSR haircut across all tested
    candidates, and evaluates the pre-registered baselines + winning champion once on
    the Sealed Holdout slice.
    """

    assert_no_broker_modules_loaded()
    ordered = tuple(sorted(sessions, key=lambda s: s.day))
    if len(ordered) < 12:
        raise Spx0dteError("insufficient_sessions", f"need at least 12 sessions for 3-way split, got {len(ordered)}")

    n = len(ordered)
    i_val = max(4, int(n * 0.50))
    i_hold = max(i_val + 4, int(n * 0.75))
    train_s = ordered[:i_val]
    val_s = ordered[i_val:i_hold]
    holdout_s = ordered[i_hold:]

    # Round 1: Approved baselines + core sensitivity grid (Train + Validation only)
    r1_specs = _round1_candidate_grid()
    existing_keys: set[tuple[Any, ...]] = {
        (
            v.portfolio_mode,
            v.exit_mode,
            round(v.edge1_mrr2_max, 2),
            v.edge1_wing_pts,
            v.edge2_short_delta,
            v.edge2_wing_pts,
            round(v.edge2_min_efficiency, 2),
        )
        for v in r1_specs
    }
    r1_results = [
        _evaluate_candidate_tv(
            round_num=1,
            variant=spec,
            train_sessions=train_s,
            val_sessions=val_s,
            starting_nlv=starting_nlv,
            n_trials_estimate=len(r1_specs),
            min_trades_train=min_trades_train,
            min_trades_val=min_trades_val,
            calendar=calendar,
            fomc_days=fomc_days,
            covered_years=covered_years,
        )
        for spec in r1_specs
    ]

    r1_leaders = sorted(
        [r for r in r1_results if r.passed_gates] or r1_results,
        key=lambda r: r.score,
        reverse=True,
    )

    # Round 2: Focused neighborhood expansion around Round-1 Train+Val leaders only
    r2_specs = _expand_round2_neighbors(r1_leaders, existing_keys)
    total_tested = len(r1_specs) + len(r2_specs)
    r2_results = [
        _evaluate_candidate_tv(
            round_num=2,
            variant=spec,
            train_sessions=train_s,
            val_sessions=val_s,
            starting_nlv=starting_nlv,
            n_trials_estimate=total_tested,
            min_trades_train=min_trades_train,
            min_trades_val=min_trades_val,
            calendar=calendar,
            fomc_days=fomc_days,
            covered_years=covered_years,
        )
        for spec in r2_specs
    ]

    # Round 3: Re-score all tested candidates with final total N_trials haircut and prune
    n_tv = len(train_s) + len(val_s)
    rescored: list[OptimizationCandidateResult] = []
    for item in (*r1_results, *r2_results):
        final_score = _risk_adjusted_score(
            item.train_metrics,
            item.val_metrics,
            item.stress_2x_metrics,
            n_trials=total_tested,
            n_tv_sessions=n_tv,
        )
        rescored.append(
            OptimizationCandidateResult(
                round_num=item.round_num,
                variant=item.variant,
                train_metrics=item.train_metrics,
                val_metrics=item.val_metrics,
                stress_2x_metrics=item.stress_2x_metrics,
                passed_gates=item.passed_gates,
                gate_failures=item.gate_failures,
                score=final_score,
            )
        )

    survivors = tuple(sorted([c for c in rescored if c.passed_gates], key=lambda c: c.score, reverse=True))
    eliminated = tuple(sorted([c for c in rescored if not c.passed_gates], key=lambda c: c.score, reverse=True))
    champion = survivors[0] if survivors else None
    best_1545 = next(
        (c for c in survivors if c.variant.exit_mode in ("close_1545", "stop_2x_1545", "tp_50_1545")),
        None,
    )

    # Evaluate pre-registered baselines + winning champion + best 15:45 variant ONCE on Sealed Holdout
    holdout_targets: list[Spx0dteVariantSpec] = list(default_approved_variants())
    seen_ids = {v.variant_id for v in holdout_targets}
    for pick in (champion, best_1545):
        if pick is not None and pick.variant.variant_id not in seen_ids:
            holdout_targets.append(pick.variant)
            seen_ids.add(pick.variant.variant_id)

    holdout_evals: dict[str, Spx0dteMetrics] = {}
    for spec in holdout_targets:
        h_run = Spx0dtePaperRunner(
            spec,
            starting_nlv=starting_nlv,
            cost_mult=1.0,
            calendar=calendar,
            fomc_days=fomc_days,
            covered_years=covered_years,
        ).run_sessions(holdout_s)
        holdout_evals[spec.variant_id] = h_run.metrics

    # Full-sample checkpoints for the approved baselines + champion (written to SQLite if requested)
    full_runs = run_parallel_variants(
        holdout_targets,
        ordered,
        starting_nlv=starting_nlv,
        cost_mult=1.0,
        checkpoint_dir=checkpoint_dir,
        calendar=calendar,
        fomc_days=fomc_days,
        covered_years=covered_years,
    )
    full_baselines = {run.variant.variant_id: run.metrics for run in full_runs}

    if checkpoint_dir is not None:
        opt_db = Path(checkpoint_dir) / "optimization_summary.sqlite3"
        with Spx0dteLedgerStore(opt_db) as store:
            primary_run = full_runs[0]
            store.save_run(
                variant=primary_run.variant,
                starting_nlv=starting_nlv,
                cost_mult=1.0,
                trades=primary_run.trades,
                daily_mtm=primary_run.daily_mtm,
                metrics=primary_run.metrics,
                state_hash=primary_run.state_hash,
            )
            store.clear_optimization_rounds()
            for c in rescored:
                store.save_optimization_row(
                    round_num=c.round_num,
                    variant_id=c.variant.variant_id,
                    split="train_val",
                    score=c.score,
                    metrics=c.to_dict(),
                )
            for vid, hm in holdout_evals.items():
                store.save_optimization_row(
                    round_num=3,
                    variant_id=vid,
                    split="sealed_holdout",
                    score=hm.calmar,
                    metrics=hm.to_dict(),
                )

    return OptimizationReport(
        train_window=f"{train_s[0].day}..{train_s[-1].day} ({len(train_s)}d)",
        val_window=f"{val_s[0].day}..{val_s[-1].day} ({len(val_s)}d)",
        holdout_window=f"{holdout_s[0].day}..{holdout_s[-1].day} ({len(holdout_s)}d)",
        total_candidates_tested=total_tested,
        round1_count=len(r1_specs),
        round2_count=len(r2_specs),
        survivors=survivors,
        eliminated=eliminated,
        champion=champion,
        best_1545_variant=best_1545,
        holdout_evaluations=holdout_evals,
        full_sample_baselines=full_baselines,
    )
