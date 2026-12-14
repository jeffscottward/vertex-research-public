"""Off-hours QuantData historical fetcher, SQLite cache, and 0DTE CHEX study runner.

Research only: read-only QuantData queries, local gitignored SQLite cache, zero order paths.
Reads QUANTDATA_API_KEY from environment (or explicit --env-file); never logs or prints keys.

Usage:
  PYTHONPATH=services/research python research/backtests/chex-0dte/fetch_and_run.py \
      --symbols SPX QQQ XSP \
      --spx-days 300 --qqq-days 150 --xsp-days 100 \
      --cache-db ~/.local/share/vertex/chex-backtest-cache/cache.sqlite \
      --out-file /tmp/chex-0dte-results.out
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request
from dataclasses import asdict, replace
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

from strategies.chex_0dte_backtest import (
    SessionSnapshot,
    StrikeQuote,
    StudyConfig,
    Symbol,
    run_study,
)
from strategies.imom.data import is_closed, is_early_close

NEW_YORK = ZoneInfo("America/New_York")
UTC = ZoneInfo("UTC")
QUANTDATA_ORIGIN = "https://api.quantdata.us"
QUOTA_RESERVE = 60
MAX_WAIT_SECONDS = 65.0

SYMBOL_DEFAULTS: dict[Symbol, tuple[float, float, float]] = {
    # (primary_wing_width, sensitivity_wing_width, strike_step)
    "SPX": (10.0, 20.0, 5.0),
    "QQQ": (2.0, 3.0, 1.0),
    "XSP": (2.0, 3.0, 1.0),
}


def load_api_key(env_file: Path | None = None) -> str:
    """Load QUANTDATA_API_KEY from os.environ or an explicit --env-file; never print it."""
    key = os.environ.get("QUANTDATA_API_KEY", "").strip()
    if key:
        return key
    if env_file is not None:
        if not env_file.exists():
            raise SystemExit(f"env file not found: {env_file}")
        for raw in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw.strip()
            if line.startswith("QUANTDATA_API_KEY="):
                val = line.split("=", 1)[1].strip().strip('"').strip("'")
                if val:
                    return val
    raise SystemExit("QUANTDATA_API_KEY not set in environment or --env-file")


def full_session_days(end_day: date, count: int) -> list[str]:
    """Return `count` chronological NYSE full-session trading days ending on or before `end_day`."""
    days: list[str] = []
    cur = end_day
    while len(days) < count:
        if not is_closed(cur) and not is_early_close(cur):
            days.append(cur.isoformat())
        cur -= timedelta(days=1)
    days.reverse()
    return days


def et_to_utc_iso(day_str: str, hhmm: str) -> str:
    dt_ny = datetime.fromisoformat(f"{day_str}T{hhmm}:00").replace(tzinfo=NEW_YORK)
    return dt_ny.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def ensure_outside_repo(path: Path, repo_root: Path) -> None:
    resolved = path.expanduser().resolve()
    root = repo_root.resolve()
    if resolved == root or root in resolved.parents:
        raise ValueError(f"Cache path must live outside the repository: {resolved}")


class SnapshotCache:
    """SQLite local cache for immutable raw QuantData snapshots and 1-minute bar chunks."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path.expanduser()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        try:
            os.chmod(self.db_path, 0o600)
        except OSError:
            pass
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS qd_snapshots (
                symbol TEXT NOT NULL,
                day TEXT NOT NULL,
                endpoint TEXT NOT NULL,
                payload TEXT NOT NULL,
                fetched_at TEXT NOT NULL,
                PRIMARY KEY (symbol, day, endpoint)
            )
            """
        )
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS qd_bars (
                symbol TEXT NOT NULL,
                day TEXT NOT NULL,
                payload TEXT NOT NULL,
                fetched_at TEXT NOT NULL,
                PRIMARY KEY (symbol, day)
            )
            """
        )
        self.conn.commit()

    def get_snapshot(self, symbol: str, day: str, endpoint: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT payload FROM qd_snapshots WHERE symbol=? AND day=? AND endpoint=?",
            (symbol, day, endpoint),
        ).fetchone()
        return json.loads(row[0]) if row else None

    def put_snapshot(self, symbol: str, day: str, endpoint: str, payload: dict[str, Any]) -> None:
        now_iso = datetime.now(UTC).isoformat()
        self.conn.execute(
            "INSERT OR REPLACE INTO qd_snapshots(symbol, day, endpoint, payload, fetched_at) VALUES (?, ?, ?, ?, ?)",
            (symbol, day, endpoint, json.dumps(payload, separators=(",", ":")), now_iso),
        )
        self.conn.commit()

    def get_day_bars(self, symbol: str, day: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT payload FROM qd_bars WHERE symbol=? AND day=?",
            (symbol, day),
        ).fetchone()
        return json.loads(row[0]) if row else None

    def put_day_bars(self, symbol: str, day: str, payload: dict[str, Any]) -> None:
        now_iso = datetime.now(UTC).isoformat()
        self.conn.execute(
            "INSERT OR REPLACE INTO qd_bars(symbol, day, payload, fetched_at) VALUES (?, ?, ?, ?)",
            (symbol, day, json.dumps(payload, separators=(",", ":")), now_iso),
        )
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()


class QuantDataFetcher:
    """Rate-limited read-only QuantData client with falling-counter quota reserve."""

    def __init__(
        self,
        api_key: str,
        min_interval: float = 1.25,
        sleep_fn: Callable[[float], None] = time.sleep,
        monotonic_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._api_key = api_key
        self.min_interval = min_interval
        self._sleep = sleep_fn
        self._monotonic = monotonic_fn
        self._last_start = 0.0
        self._prev_remaining: int | None = None
        self.request_count = 0

    def _pace(self) -> None:
        now = self._monotonic()
        wait = self.min_interval - (now - self._last_start)
        if self._last_start > 0.0 and wait > 0.0:
            self._sleep(wait)
        self._last_start = self._monotonic()

    def _handle_quota_headers(self, remaining_raw: str | None, reset_raw: str | None) -> None:
        if remaining_raw is None or not remaining_raw.strip().isdigit():
            return
        rem = int(remaining_raw.strip())
        # Falling-counter guard (quantdata-client.ts): ignore constant stuck "remaining: 19"
        fell = self._prev_remaining is not None and rem < self._prev_remaining
        self._prev_remaining = rem
        if fell and rem < QUOTA_RESERVE:
            reset_s = float(reset_raw) if (reset_raw and reset_raw.strip().isdigit()) else 60.0
            self._sleep(min(MAX_WAIT_SECONDS, max(1.0, reset_s)))

    def post(self, path: str, payload: dict[str, Any], retries: int = 3) -> dict[str, Any]:
        url = QUANTDATA_ORIGIN + path
        body_bytes = json.dumps(payload).encode("utf-8")
        for attempt in range(retries):
            self._pace()
            self.request_count += 1
            req = urllib.request.Request(
                url,
                data=body_bytes,
                headers={
                    "Authorization": f"Bearer {self._api_key}",
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    self._handle_quota_headers(
                        resp.headers.get("X-RateLimit-Remaining"),
                        resp.headers.get("X-RateLimit-Reset"),
                    )
                    return json.loads(resp.read().decode("utf-8", errors="replace"))
            except urllib.error.HTTPError as exc:
                if exc.code == 429 and attempt + 1 < retries:
                    ra = exc.headers.get("Retry-After")
                    wait = min(MAX_WAIT_SECONDS, float(ra)) if (ra and ra.isdigit()) else 60.0
                    self._sleep(wait)
                    continue
                if exc.code == 422:
                    return {"data": {}, "httpStatus": 422}
                if exc.code >= 500 and attempt + 1 < retries:
                    self._sleep(3.0 * (attempt + 1))
                    continue
                raise RuntimeError(f"QuantData HTTP {exc.code} on {path}") from None
            except Exception as exc:
                if attempt + 1 < retries:
                    self._sleep(3.0 * (attempt + 1))
                    continue
                raise RuntimeError(f"QuantData request error on {path}: {type(exc).__name__}") from None
        raise RuntimeError(f"QuantData exhausted retries on {path}")


def _extract_0dte_chain(
    ts_payload: dict[str, Any],
    day: str,
    oi_payload: dict[str, Any] | None = None,
    vol_payload: dict[str, Any] | None = None,
) -> tuple[float | None, tuple[StrikeQuote, ...]]:
    spot_raw = ts_payload.get("stockPrice")
    spot = float(spot_raw) if isinstance(spot_raw, (int, float)) and spot_raw > 0 else None
    ts_day = (ts_payload.get("data") or {}).get(day)
    if not isinstance(ts_day, dict) or not ts_day:
        return spot, ()
    def _index_by_strike(raw_day: Any) -> dict[float, dict[str, Any]]:
        indexed: dict[float, dict[str, Any]] = {}
        if not isinstance(raw_day, dict):
            return indexed
        for rk, cell in raw_day.items():
            if not isinstance(cell, dict):
                continue
            try:
                indexed[round(float(rk), 4)] = cell
            except (TypeError, ValueError):
                continue
        return indexed

    oi_day = _index_by_strike(((oi_payload or {}).get("data") or {}).get(day))
    vol_day = _index_by_strike(((vol_payload or {}).get("data") or {}).get(day))

    def _iv_dec(side_obj: Any) -> float | None:
        if not isinstance(side_obj, dict):
            return None
        v = side_obj.get("iv")
        if not isinstance(v, (int, float)) or v <= 0:
            return None
        return float(v) / 100.0

    def _cnt(day_map: dict[float, dict[str, Any]], strike_key: float, field: str) -> int:
        cell = day_map.get(strike_key)
        if not isinstance(cell, dict):
            return 0
        v = cell.get(field)
        return int(round(abs(float(v)))) if isinstance(v, (int, float)) and v >= 0 else 0

    rows: list[StrikeQuote] = []
    for sk, sides in ts_day.items():
        try:
            k = float(sk)
        except (TypeError, ValueError):
            continue
        if not isinstance(sides, dict) or k <= 0:
            continue
        k_norm = round(k, 4)
        rows.append(
            StrikeQuote(
                strike=k,
                call_iv=_iv_dec(sides.get("CALL")),
                put_iv=_iv_dec(sides.get("PUT")),
                call_oi=_cnt(oi_day, k_norm, "callValue"),
                put_oi=_cnt(oi_day, k_norm, "putValue"),
                call_vol=_cnt(vol_day, k_norm, "callValue"),
                put_vol=_cnt(vol_day, k_norm, "putValue"),
            )
        )
    rows.sort(key=lambda r: r.strike)
    return spot, tuple(rows)


def _atm_iv(chain: tuple[StrikeQuote, ...], spot: float) -> float | None:
    best: tuple[float, float] | None = None
    for q in chain:
        ivs = [x for x in (q.call_iv, q.put_iv) if x is not None and 0.0 < x <= 5.0]
        if not ivs:
            continue
        dist = abs(q.strike - spot)
        val = sum(ivs) / len(ivs)
        if best is None or dist < best[0]:
            best = (dist, val)
    return best[1] if best else None


def _summarize_1m_bars(day: str, bars_map: dict[str, Any]) -> tuple[float | None, float | None, float | None, float | None, float | None]:
    """Return (spot_1600, high_1506_1545, low_1506_1545, high_1506_1600, low_1506_1600)."""
    if not isinstance(bars_map, dict) or not bars_map:
        return None, None, None, None, None
    t_1506 = int(datetime.fromisoformat(f"{day}T15:06:00").replace(tzinfo=NEW_YORK).timestamp() * 1000)
    t_1545 = int(datetime.fromisoformat(f"{day}T15:45:00").replace(tzinfo=NEW_YORK).timestamp() * 1000)
    t_1559 = int(datetime.fromisoformat(f"{day}T15:59:00").replace(tzinfo=NEW_YORK).timestamp() * 1000)
    t_1600 = int(datetime.fromisoformat(f"{day}T16:00:00").replace(tzinfo=NEW_YORK).timestamp() * 1000)

    hi_45: float | None = None
    lo_45: float | None = None
    hi_60: float | None = None
    lo_60: float | None = None
    close_1600: tuple[int, float] | None = None

    for ts_key, row in bars_map.items():
        if not isinstance(row, dict):
            continue
        try:
            ms = int(ts_key)
        except (TypeError, ValueError):
            continue
        h = row.get("highPrice", row.get("high"))
        lo = row.get("lowPrice", row.get("low"))
        c = row.get("closePrice", row.get("close"))
        if not all(isinstance(v, (int, float)) for v in (h, lo, c)):
            continue
        hf, lf, cf = float(h), float(lo), float(c)
        if t_1506 <= ms <= t_1545:
            hi_45 = hf if hi_45 is None else max(hi_45, hf)
            lo_45 = lf if lo_45 is None else min(lo_45, lf)
        if t_1506 <= ms <= t_1600:
            hi_60 = hf if hi_60 is None else max(hi_60, hf)
            lo_60 = lf if lo_60 is None else min(lo_60, lf)
        if t_1559 <= ms <= t_1600:
            if close_1600 is None or ms > close_1600[0]:
                close_1600 = (ms, cf)

    return (close_1600[1] if close_1600 else None), hi_45, lo_45, hi_60, lo_60


def fetch_symbol_sessions(
    symbol: Symbol,
    days: list[str],
    cache: SnapshotCache,
    fetcher: QuantDataFetcher | None,
    offline: bool = False,
) -> tuple[list[SessionSnapshot], list[dict[str, str]]]:
    """Fetch (or load from SQLite cache) all snapshots + 1-min bars for `symbol` across `days`."""
    # Per-day 4 QuantData option snapshots + 1-min equity bars (15:00-16:05 ET)
    sessions: list[SessionSnapshot] = []
    skipped_days: list[dict[str, str]] = []
    t0 = time.monotonic()

    for idx, day in enumerate(days, start=1):
        snap_specs = (
            ("ts_1505", "/v1/options/tool/term-structure", {"filter": {"ticker": symbol}, "snapshotTime": et_to_utc_iso(day, "15:05")}),
            ("ts_1545", "/v1/options/tool/term-structure", {"filter": {"ticker": symbol}, "snapshotTime": et_to_utc_iso(day, "15:45")}),
            ("hm_oi_1505", "/v1/options/tool/heat-map", {"filter": {"ticker": symbol}, "dataMode": "NET_OPEN_INTEREST", "snapshotTime": et_to_utc_iso(day, "15:05")}),
            ("hm_vol_1505", "/v1/options/tool/heat-map", {"filter": {"ticker": symbol}, "dataMode": "NET_VOLUME", "snapshotTime": et_to_utc_iso(day, "15:05")}),
        )
        snaps: dict[str, dict[str, Any]] = {}
        missing_offline = False
        for key, ep, payload in snap_specs:
            cached = cache.get_snapshot(symbol, day, key)
            if cached is None:
                if offline:
                    missing_offline = True
                    break
                assert fetcher is not None
                raw = fetcher.post(ep, payload)
                # Store compact 0DTE-only slice so cache stays small & fast
                compact: dict[str, Any] = {"data": {day: (raw.get("data") or {}).get(day, {})}}
                if "stockPrice" in raw:
                    compact["stockPrice"] = raw["stockPrice"]
                cache.put_snapshot(symbol, day, key, compact)
                cached = compact
            snaps[key] = cached

        if missing_offline:
            skipped_days.append({"day": day, "reason": "not_in_offline_cache"})
            continue
        bars_map = cache.get_day_bars(symbol, day)
        if bars_map is None:
            if offline:
                bars_map = {}
            else:
                assert fetcher is not None
                raw_bars = fetcher.post(
                    "/v1/equities/tool/stock-price-over-time",
                    {
                        "filter": {"ticker": symbol},
                        "timeRange": {"startTime": et_to_utc_iso(day, "15:00"), "endTime": et_to_utc_iso(day, "16:05")},
                        "aggregationPeriod": "ONE_MINUTE",
                    },
                )
                bars_map = raw_bars.get("data") if isinstance(raw_bars.get("data"), dict) else {}
                cache.put_day_bars(symbol, day, bars_map)
        spot_1505, chain_1505 = _extract_0dte_chain(snaps["ts_1505"], day, snaps["hm_oi_1505"], snaps["hm_vol_1505"])
        spot_1545, chain_1545 = _extract_0dte_chain(snaps["ts_1545"], day)
        if spot_1505 is None or spot_1545 is None or not chain_1505 or not chain_1545:
            skipped_days.append({"day": day, "reason": "empty_0dte_chain_or_spot"})
            continue
        atm = _atm_iv(chain_1505, spot_1505)
        if atm is None:
            skipped_days.append({"day": day, "reason": "missing_atm_iv"})
            continue

        spot_1600, hi_45, lo_45, hi_60, lo_60 = _summarize_1m_bars(day, bars_map)

        sessions.append(
            SessionSnapshot(
                symbol=symbol,
                day=day,
                spot_1505=spot_1505,
                spot_1545=spot_1545,
                spot_1600=spot_1600,
                atm_iv_1505=atm,
                chain_1505=chain_1505,
                chain_1545=chain_1545,
                high_1506_1545=hi_45,
                low_1506_1545=lo_45,
                high_1506_1600=hi_60,
                low_1506_1600=lo_60,
            )
        )
        if idx % 25 == 0 or idx == len(days):
            elapsed = time.monotonic() - t0
            reqs = fetcher.request_count if fetcher else 0
            print(
                f"[{symbol}] {idx}/{len(days)} days processed (usable={len(sessions)}, skipped={len(skipped_days)}, api_reqs={reqs}, {elapsed:.1f}s)",
                flush=True,
            )

    return sessions, skipped_days


def _containment_by_quartile(evals: list[Any]) -> list[dict[str, Any]]:
    valid = [e for e in evals if e.walls.k_dn is not None and e.walls.k_up is not None and e.closed_inside_chex_1545 is not None]
    valid.sort(key=lambda e: e.walls.conc_score)
    n = len(valid)
    if n < 4:
        return []
    out = []
    for q in range(4):
        chunk = valid[(q * n) // 4 : ((q + 1) * n) // 4]
        if not chunk:
            continue
        chex_1545 = sum(1 for e in chunk if e.closed_inside_chex_1545) / len(chunk)
        ctr_flags = [e.closed_inside_centered_1545 for e in chunk if e.closed_inside_centered_1545 is not None]
        ctr_1545 = (sum(1 for f in ctr_flags if f) / len(ctr_flags)) if ctr_flags else None
        c16 = [e.closed_inside_chex_1600 for e in chunk if e.closed_inside_chex_1600 is not None]
        chex_1600 = (sum(1 for f in c16 if f) / len(c16)) if c16 else None
        out.append(
            {
                "quartile": f"Q{q+1}",
                "n": len(chunk),
                "conc_min": round(chunk[0].walls.conc_score, 4),
                "conc_max": round(chunk[-1].walls.conc_score, 4),
                "chex_1545_rate": round(chex_1545, 4),
                "centered_1545_rate": round(ctr_1545, 4) if ctr_1545 is not None else None,
                "chex_1600_rate": round(chex_1600, 4) if chex_1600 is not None else None,
            }
        )
    return out


def _serialize_study(study: dict[str, Any]) -> dict[str, Any]:
    return {
        "config": asdict(study["config"]),
        "filter_mode": study["filter_mode"],
        "is_threshold_tau": study["is_threshold_tau"],
        "iv_p75_is": study["iv_p75_is"],
        "is_total": study["is_total"],
        "oos_total": study["oos_total"],
        "is_filtered_count": study["is_filtered_count"],
        "oos_filtered_count": study["oos_filtered_count"],
        "is_summaries": {k: asdict(v) for k, v in study["is_summaries"].items()},
        "oos_summaries": {k: asdict(v) for k, v in study["oos_summaries"].items()},
        "paired_4leg": {k: asdict(v) for k, v in study["paired_4leg"].items()},
        "paired_2leg": {k: asdict(v) for k, v in study["paired_2leg"].items()},
        "cost_summaries": {k: asdict(v) for k, v in study["cost_summaries"].items()},
        "exposure_summaries": {k: asdict(v) for k, v in study["exposure_summaries"].items()},
        "regimes": {k: asdict(v) for k, v in study["regimes"].items()},
        "gates": asdict(study["gates"]),
        "oos_quartiles": _containment_by_quartile(study["oos_evals_all"]),
        "oos_daily_pnl": [
            {
                "day": e.day,
                "chex_ic_pnl": round(e.trades["cand1_chex_ic"].pnl_sized, 2) if not e.trades["cand1_chex_ic"].skipped else None,
                "ctrl_a_pnl": round(e.trades["ctrl_a_centered_ic"].pnl_sized, 2) if not e.trades["ctrl_a_centered_ic"].skipped else None,
                "ctrl_b_pnl": round(e.trades["ctrl_b_iv_ic"].pnl_sized, 2) if not e.trades["ctrl_b_iv_ic"].skipped else None,
                "ctrl_c_pnl": round(e.trades["ctrl_c_gex_ic"].pnl_sized, 2) if not e.trades["ctrl_c_gex_ic"].skipped else None,
                "chex_2a_pnl": round(e.trades["cand2a_defended_spread"].pnl_sized, 2) if not e.trades["cand2a_defended_spread"].skipped else None,
                "conc_score": round(e.walls.conc_score, 4),
                "k_dn": e.walls.k_dn,
                "k_up": e.walls.k_up,
                "spot_1505": e.spot_1505,
                "spot_1545": e.spot_1545,
                "spot_1600": e.spot_1600,
                "breached_1600": e.path_breached_chex_1600,
                "closed_inside_1545": e.closed_inside_chex_1545,
                "closed_inside_1600": e.closed_inside_chex_1600,
                "closed_centered_1600": e.closed_inside_centered_1600,
            }
            for e in study["oos_evals_filtered"]
        ],
    }


def analyze_symbol(symbol: Symbol, sessions: list[SessionSnapshot], skipped_days: list[dict[str, str]]) -> dict[str, Any]:
    w_primary, w_sens, step = SYMBOL_DEFAULTS[symbol]
    is_count = len(sessions) // 2
    cfg_primary = StudyConfig(symbol=symbol, wing_width=w_primary, strike_step=step)

    primary_top50 = run_study(sessions, is_count, cfg_primary, filter_mode="top50")
    all_sessions = run_study(sessions, is_count, cfg_primary, filter_mode="all")
    top33 = run_study(sessions, is_count, cfg_primary, filter_mode="top33")
    wide_wings = run_study(sessions, is_count, replace(cfg_primary, wing_width=w_sens), filter_mode="top50")
    clock_115m = run_study(sessions, is_count, replace(cfg_primary, signal_minutes_to_close=115.0), filter_mode="top50")
    forced_wing_close = run_study(sessions, is_count, replace(cfg_primary, force_close_long_wings=True), filter_mode="top50")

    # Path-risk diagnostic across ALL sessions (matching @hedgeorsink's 159/258 audit)
    all_evals = primary_top50["is_evals_all"] + primary_top50["oos_evals_all"]
    path_stats = {
        "n_with_1600_path": 0,
        "chex_1600_contained": 0,
        "centered_1600_contained": 0,
        "breached_intraday_1600": 0,
        "breached_yet_closed_inside_1600": 0,
        "chex_1545_contained": 0,
        "centered_1545_contained": 0,
        "n_with_1545": 0,
    }
    for e in all_evals:
        if e.closed_inside_chex_1545 is not None and e.closed_inside_centered_1545 is not None:
            path_stats["n_with_1545"] += 1
            if e.closed_inside_chex_1545:
                path_stats["chex_1545_contained"] += 1
            if e.closed_inside_centered_1545:
                path_stats["centered_1545_contained"] += 1
        if e.closed_inside_chex_1600 is not None and e.closed_inside_centered_1600 is not None and e.path_breached_chex_1600 is not None:
            path_stats["n_with_1600_path"] += 1
            if e.closed_inside_chex_1600:
                path_stats["chex_1600_contained"] += 1
            if e.closed_inside_centered_1600:
                path_stats["centered_1600_contained"] += 1
            if e.path_breached_chex_1600:
                path_stats["breached_intraday_1600"] += 1
                if e.closed_inside_chex_1600:
                    path_stats["breached_yet_closed_inside_1600"] += 1

    # 16:00 ET cash settlement sensitivity (SPX & XSP ONLY; explicitly excluded for QQQ)
    exit_1600: dict[str, Any] | None = None
    if symbol in ("SPX", "XSP"):
        pin_shift = 2.0 if symbol == "SPX" else 0.20
        s1600 = run_study(sessions, is_count, replace(cfg_primary, exit_mode="1600_et"), filter_mode="top50")
        s1600_all = run_study(sessions, is_count, replace(cfg_primary, exit_mode="1600_et"), filter_mode="all")
        s1600_plus = run_study(sessions, is_count, replace(cfg_primary, exit_mode="1600_et", settlement_pin_shift=pin_shift), filter_mode="top50")
        s1600_minus = run_study(sessions, is_count, replace(cfg_primary, exit_mode="1600_et", settlement_pin_shift=-pin_shift), filter_mode="top50")
        exit_1600 = {
            "top50": _serialize_study(s1600),
            "all": _serialize_study(s1600_all),
            "pin_plus_oos": asdict(s1600_plus["oos_summaries"]["cand1_chex_ic"]),
            "pin_minus_oos": asdict(s1600_minus["oos_summaries"]["cand1_chex_ic"]),
        }

    return {
        "symbol": symbol,
        "total_sessions": len(sessions),
        "first_day": sessions[0].day if sessions else None,
        "last_day": sessions[-1].day if sessions else None,
        "is_count": is_count,
        "oos_count": len(sessions) - is_count,
        "skipped_days": skipped_days,
        "path_stats": path_stats,
        "primary_top50": _serialize_study(primary_top50),
        "all_sessions": _serialize_study(all_sessions),
        "top33": _serialize_study(top33),
        "wide_wings_top50": _serialize_study(wide_wings),
        "clock_115m_top50": _serialize_study(clock_115m),
        "forced_wing_close_top50": _serialize_study(forced_wing_close),
        "exit_1600": exit_1600,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch QuantData 0DTE history into SQLite cache and run CHEX backtest.")
    parser.add_argument("--symbols", nargs="+", default=["SPX", "QQQ", "XSP"], choices=["SPX", "QQQ", "XSP"])
    parser.add_argument("--end-day", default="2026-12-11")
    parser.add_argument("--spx-days", type=int, default=300)
    parser.add_argument("--qqq-days", type=int, default=150)
    parser.add_argument("--xsp-days", type=int, default=100)
    parser.add_argument("--min-interval", type=float, default=1.25)
    parser.add_argument("--cache-db", type=Path, default=Path("~/.local/share/vertex/chex-backtest-cache/cache.sqlite"))
    parser.add_argument("--env-file", type=Path, default=None)
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--out-file", type=Path, default=Path("/tmp/chex-0dte-results.out"))
    args = parser.parse_args(argv)
    args.cache_db = args.cache_db.expanduser().resolve()
    args.out_file = args.out_file.expanduser().resolve()

    repo_root = Path(__file__).resolve().parents[3]
    ensure_outside_repo(args.cache_db, repo_root)
    ensure_outside_repo(args.out_file, repo_root)

    fetcher: QuantDataFetcher | None = None
    if not args.offline:
        api_key = load_api_key(args.env_file)
        fetcher = QuantDataFetcher(api_key=api_key, min_interval=args.min_interval)

    end_date = date.fromisoformat(args.end_day)
    day_counts = {"SPX": args.spx_days, "QQQ": args.qqq_days, "XSP": args.xsp_days}
    cache = SnapshotCache(args.cache_db)

    try:
        output: dict[str, Any] = {
            "generated_at": datetime.now(UTC).isoformat(),
            "end_day": args.end_day,
            "arms": {},
        }
        for sym in args.symbols:
            days = full_session_days(end_date, day_counts[sym])
            print(f"=== {sym}: target {len(days)} full-session days ({days[0]} .. {days[-1]}) ===", flush=True)
            sessions, skipped = fetch_symbol_sessions(sym, days, cache, fetcher, offline=args.offline)
            if len(sessions) < 10:
                raise SystemExit(f"Insufficient usable sessions for {sym}: {len(sessions)}")
            output["arms"][sym] = analyze_symbol(sym, sessions, skipped)
            gates = output["arms"][sym]["primary_top50"]["gates"]
            oos_c1 = output["arms"][sym]["primary_top50"]["oos_summaries"]["cand1_chex_ic"]
            print(
                f"==> {sym} DONE: usable={len(sessions)} OOS_traded={oos_c1['n_traded']} "
                f"OOS_EV=${oos_c1['mean_pnl_sized']} CI=[{oos_c1['ci_low_sized']}, {oos_c1['ci_high_sized']}] "
                f"verdict={gates['verdict']}",
                flush=True,
            )

        args.out_file.parent.mkdir(parents=True, exist_ok=True)
        args.out_file.write_text(json.dumps(output, indent=2), encoding="utf-8")
        print(f"Wrote study results to {args.out_file}", flush=True)
        return 0
    finally:
        cache.close()


if __name__ == "__main__":
    raise SystemExit(main())
