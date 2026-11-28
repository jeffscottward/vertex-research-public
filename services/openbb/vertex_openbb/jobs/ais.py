"""Live public AIS vessel tracking job (`ais-vessels`, Fintraffic Digitraffic Marine AIS, CC BY 4.0).

Coverage is explicitly regional (Baltic Sea / Nordic waters). Global worldwide satellite/chokepoint
AIS requires a keyed or commercial provider.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from ..context import ArgumentError, Context
from ..upstream import UpstreamError
from ..values import label, num, rounded

DIGITRAFFIC_LOCATIONS_URL = "https://meri.digitraffic.fi/api/ais/v1/locations"
DIGITRAFFIC_VESSELS_URL = "https://meri.digitraffic.fi/api/ais/v1/vessels"
DIGITRAFFIC_HEADERS = {
    "Accept": "application/json",
    "Accept-Encoding": "gzip",
    "Digitraffic-User": "VertexResearch/1.0",
}
# Cap rows per snapshot well below OPENBB_MAX_INGEST_ROWS (2,000), newest observations first.
MAX_AIS_VESSELS = 500
MAX_INT4 = 2_147_483_647
MOVING_SOG_THRESHOLD_KNOTS = 0.5


def ship_category_of(ship_type_code: int | None) -> str:
    """Map ITU-R M.1371 AIS ship type code (0-255) to a normalized category."""
    if ship_type_code is None:
        return "other"
    if 70 <= ship_type_code <= 79:
        return "cargo"
    if 80 <= ship_type_code <= 89:
        return "tanker"
    if 60 <= ship_type_code <= 69:
        return "passenger"
    if ship_type_code == 30:
        return "fishing"
    if ship_type_code in (31, 32, 52):
        return "tug"
    if ship_type_code in (36, 37):
        return "pleasure"
    if 40 <= ship_type_code <= 49:
        return "high_speed"
    return "other"


def _ms_to_iso_utc(ms: Any) -> str | None:
    if isinstance(ms, bool) or not isinstance(ms, (int, float)) or ms <= 0:
        return None
    try:
        dt = datetime.fromtimestamp(float(ms) / 1000.0, tz=timezone.utc)
    except (OverflowError, OSError, ValueError):
        return None
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _mmsi_str(raw: Any) -> str | None:
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None
    if raw <= 0 or raw > 999_999_999:
        return None
    return f"{raw:09d}"


def _clean_ais_label(raw: Any, limit: int) -> str | None:
    if raw is None:
        return None
    cleaned = str(raw).replace("\x00", "")
    return label(cleaned, limit)


def _clean_int_range(raw: Any, low: int, high: int) -> int | None:
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None
    return raw if low <= raw <= high else None


def parse_ais_snapshot(
    locations_text: str, vessels_text: str | None, max_vessels: int = MAX_AIS_VESSELS
) -> list[dict[str, Any]]:
    """Join Digitraffic AIS GeoJSON locations with vessel metadata into ais_vessels rows."""
    loc_payload = json.loads(locations_text)
    features = loc_payload.get("features") if isinstance(loc_payload, dict) else None
    if not isinstance(features, list):
        return []

    meta_by_mmsi: dict[str, dict[str, Any]] = {}
    if vessels_text:
        try:
            vessels_payload = json.loads(vessels_text)
        except ValueError:
            vessels_payload = None
        if isinstance(vessels_payload, list):
            for vessel in vessels_payload:
                if not isinstance(vessel, dict):
                    continue
                mmsi = _mmsi_str(vessel.get("mmsi"))
                if mmsi is not None:
                    meta_by_mmsi[mmsi] = vessel

    rows: list[dict[str, Any]] = []
    for feat in features:
        if not isinstance(feat, dict):
            continue
        geom = feat.get("geometry")
        props = feat.get("properties")
        if not isinstance(geom, dict) or not isinstance(props, dict):
            continue
        coords = geom.get("coordinates")
        if not isinstance(coords, list) or len(coords) < 2:
            continue
        lon = rounded(coords[0], 6)
        lat = rounded(coords[1], 6)
        if lat is None or lon is None or not (-90.0 <= lat <= 90.0) or not (-180.0 <= lon <= 180.0):
            continue
        mmsi = _mmsi_str(props.get("mmsi") if props.get("mmsi") is not None else feat.get("mmsi"))
        observed_at = _ms_to_iso_utc(props.get("timestampExternal"))
        if mmsi is None or observed_at is None:
            continue

        sog_raw = num(props.get("sog"))
        # AIS encodes 102.3 knots as "not available".
        sog = rounded(sog_raw, 2) if sog_raw is not None and 0.0 <= sog_raw < 102.2 else None

        cog_raw = num(props.get("cog"))
        # AIS encodes 360.0 degrees as "not available".
        cog = rounded(cog_raw, 2) if cog_raw is not None and 0.0 <= cog_raw < 360.0 else None

        heading = _clean_int_range(props.get("heading"), 0, 359)
        nav_status = _clean_int_range(props.get("navStat"), 0, 15)

        meta = meta_by_mmsi.get(mmsi, {})
        ship_type_code = _clean_int_range(meta.get("shipType"), 0, 255)
        imo_raw = meta.get("imo")
        imo = imo_raw if isinstance(imo_raw, int) and not isinstance(imo_raw, bool) and 1 <= imo_raw <= MAX_INT4 else None
        draught_raw = num(meta.get("draught"))
        # AIS static draught is in decimeters (0.1 m); 0 means unknown.
        draught = rounded(draught_raw / 10.0, 2) if draught_raw is not None and draught_raw > 0 else None

        rows.append(
            {
                "callSign": _clean_ais_label(meta.get("callSign"), 32),
                "cogDegrees": cog,
                "coverageRegion": "baltic_nordic",
                "destination": _clean_ais_label(meta.get("destination"), 120),
                "draughtMeters": draught,
                "headingDegrees": heading,
                "imo": imo,
                "isMoving": bool(sog is not None and sog >= MOVING_SOG_THRESHOLD_KNOTS),
                "latitude": lat,
                "longitude": lon,
                "mmsi": mmsi,
                "navStatus": nav_status,
                "observedAt": observed_at,
                "shipCategory": ship_category_of(ship_type_code),
                "shipTypeCode": ship_type_code,
                "sogKnots": sog,
                "source": "digitraffic",
                "vesselName": _clean_ais_label(meta.get("name"), 120),
            }
        )

    # Deduplicate by MMSI keeping newest observation, then cap to max_vessels.
    by_mmsi: dict[str, dict[str, Any]] = {}
    for row in rows:
        prev = by_mmsi.get(row["mmsi"])
        if prev is None or row["observedAt"] > prev["observedAt"]:
            by_mmsi[row["mmsi"]] = row
    deduped = sorted(by_mmsi.values(), key=lambda r: (r["observedAt"], r["mmsi"]), reverse=True)
    return deduped[:max_vessels]


async def ais_vessels(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """Digitraffic Marine AIS live vessel snapshot (Baltic/Nordic) -> ais_vessels."""
    if ctx.symbols is not None:
        raise ArgumentError("ais-vessels takes no --symbols")
    rows = ctx.table("ais_vessels")

    try:
        loc_text = await ctx.up.http_text(DIGITRAFFIC_LOCATIONS_URL, headers=DIGITRAFFIC_HEADERS)
        if not loc_text:
            ctx.failed("digitraffic ais locations", UpstreamError("error", "empty locations response"))
            return {"ais_vessels": rows}
    except UpstreamError as exc:
        ctx.failed("digitraffic ais locations", exc)
        return {"ais_vessels": rows}

    vessels_text: str | None = None
    try:
        vessels_text = await ctx.up.http_text(DIGITRAFFIC_VESSELS_URL, headers=DIGITRAFFIC_HEADERS)
        if vessels_text is None:
            ctx.warn("digitraffic ais vessels metadata: HTTP 404 (continuing without static metadata)")
    except UpstreamError as exc:
        ctx.warn(f"digitraffic ais vessels metadata: {exc}")

    ctx.take(
        "digitraffic ais locations",
        [loc_text],
        lambda: parse_ais_snapshot(loc_text, vessels_text),
        rows,
        expect_rows=False,
    )
    return {"ais_vessels": rows}
