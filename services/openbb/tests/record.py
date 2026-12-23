"""Record the test fixtures from real upstream runs (developer tool; needs network, never run in CI).

    cd services/openbb
    set -a; . ~/.config/vertex/openbb.env; set +a      # SEC contact for the sec-* jobs
    python tests/record.py [job ...]                    # default: every job
    python tests/record.py --replay [job ...]           # offline: rebuild the documents only

For each job it runs the fetcher live with a RecordingUpstream, trims the recorded upstream payloads
(TRIM rules below; the trimmed payloads are still real upstream data), then replays the trimmed
recording through the same job code and writes:

- tests/fixtures/upstream/<job>.json: today, argv and the trimmed upstream calls (test input);
- tests/fixtures/<job>.json: the openbb-batch.v1 document of the replay (shared fixture: the
  expected output of the Python tests and a valid sample document for the TypeScript side).

The contact address is replaced in every recorded value and the files are checked to not hold it.

The upstream fixtures of the jobs in MADE_UP (congress-house, congress-senate, daily-prices,
cme-futures-oi) are
written by hand in the recorded format and are never recorded live: edit the upstream file, then run
`--replay <job>`.
"""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from vertex_openbb import cli  # noqa: E402
from vertex_openbb.context import CORE7, STOCKS  # noqa: E402
from vertex_openbb.jobs.sec import CUSIPS  # noqa: E402
from vertex_openbb.sec_guard import CONTACT_ENV  # noqa: E402
from vertex_openbb.upstream import RecordingUpstream, ReplayUpstream  # noqa: E402

FIXTURES = HERE / "fixtures"
TEST_CONTACT = "fixtures@example.invalid"

# argv per job: small symbol sets keep the fixtures small; everything else is the job default.
ARGV: dict[str, list[str]] = {
    "cboe-vol-indices": ["cboe-vol-indices"],
    "daily-prices": ["daily-prices"],
    "cboe-vx-curve": ["cboe-vx-curve"],
    "cboe-option-iv": ["cboe-option-iv", "--symbols", "SPY,GLD"],
    "cftc-cot": ["cftc-cot", "--symbols", "ES,VX,GC,CL"],
    "fed-rates": ["fed-rates"],
    "fed-regime": ["fed-regime"],
    "fed-events": ["fed-events"],
    "treasury-tga": ["treasury-tga"],
    "oecd-cli": ["oecd-cli"],
    "fred-keyless": ["fred-keyless"],
    "finra-otc": ["finra-otc", "--symbols", "SPY,AAPL,GLD"],
    "finra-short-interest": ["finra-short-interest", "--symbols", "SPY,AAPL"],
    "finra-short-volume": ["finra-short-volume"],
    "sec-filings": ["sec-filings", "--symbols", "AAPL,NVDA"],
    "sec-ftd": ["sec-ftd"],
    "sec-13f": ["sec-13f", "--filers", "1067983,1423053"],
    "famafrench": ["famafrench"],
    # Congress and cme-futures-oi fixtures are synthetic (fictional members and documents, and
    # made-up CME figures under the real header texts, written in the recorded format; a live
    # recording would hold real filings and real CME figures): edit the upstream file, then --replay.
    "congress-house": ["congress-house", "--since", "2025-12-20", "--until", "2026-01-10"],
    "congress-senate": ["congress-senate", "--since", "2026-11-01"],
    "cme-futures-oi": ["cme-futures-oi", "--since", "2026-09-03", "--until", "2026-09-09"],
    "sovereign-yields": ["sovereign-yields", "--since", "2026-09-01"],
    "global-macro": ["global-macro", "--since", "2024-01-01"],
    "sec-fundamentals": ["sec-fundamentals", "--since", "2026-01-01", "--symbols", "AAPL"],
    "yahoo-dividends": ["yahoo-dividends", "--since", "2024-01-01", "--symbols", "AAPL,NVDA"],
    "cross-asset-prices": ["cross-asset-prices", "--since", "2026-11-02", "--symbols", "BTC-USD,HGX"],
    "ais-vessels": ["ais-vessels"],
    "macro-dashboard-fred": ["macro-dashboard-fred", "--since", "2024-01-01"],
    "macro-sentiment": ["macro-sentiment", "--since", "2024-01-01"],
    "naaim-exposure": ["naaim-exposure", "--since", "2026-07-01"],
    "fed-fomc-text": ["fed-fomc-text", "--since", "2026-01-01"],
    "sec-forensic-filings": ["sec-forensic-filings", "--since", "2025-01-01", "--symbols", "AAPL"],
    "sec-equity-catalysts": ["sec-equity-catalysts", "--since", "2026-01-01", "--symbols", "EXMP"],
}
# Jobs with made-up fixtures: no live recording.
MADE_UP = (
    "congress-house",
    "congress-senate",
    "daily-prices",
    "cme-futures-oi",
    "yahoo-dividends",
    "cross-asset-prices",
    "macro-dashboard-fred",
    "macro-sentiment",
    "naaim-exposure",
    "fed-fomc-text",
    "sec-forensic-filings",
    "sec-equity-catalysts",
)
DATE_KEYS = ("date", "week_start_date", "settlement_date", "filing_date", "auction_date", "period_ending", "month")
MAX_LIST = 60
UNIVERSE_CUSIPS = set(CUSIPS.values())
UNIVERSE_SYMBOLS = set(CORE7) | set(STOCKS)


def _date_of(row: Any) -> str:
    if isinstance(row, dict):
        for key in DATE_KEYS:
            if row.get(key):
                return str(row[key])
    return ""


def _drop_nulls(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _drop_nulls(v) for k, v in value.items() if v is not None}
    if isinstance(value, list):
        return [_drop_nulls(v) for v in value]
    return value


def _newest(rows: list[Any], limit: int) -> list[Any]:
    """Keep the `limit` newest rows (by their date field), in their original order."""
    if len(rows) <= limit:
        return rows
    keep = set(sorted(range(len(rows)), key=lambda i: _date_of(rows[i]), reverse=True)[:limit])
    return [row for i, row in enumerate(rows) if i in keep]


CHAIN_FIELDS = (
    "option",
    "iv",
    "delta",
    "gamma",
    "open_interest",
    "volume",
    "bid",
    "ask",
    "last_trade_price",
)


def _trim_chain(payload: dict[str, Any]) -> dict[str, Any]:
    """Keep the two nearest expirations, the two around 30 days and one near 60 days, strikes within
    4% of spot, the fields the job reads, and a few non-OCC rows (B1SPY...) for the skip path."""
    data = payload.get("data") or {}
    spot = float(data.get("current_price") or data.get("close") or 0)
    parsed, odd = [], []
    for option in data.get("options") or []:
        symbol = str(option.get("option") or "")
        head, tail = symbol[:-15], symbol[-15:]
        slim = {k: option.get(k) for k in CHAIN_FIELDS}
        if not head.isalpha():
            odd.append(slim)
            continue
        try:
            expiry = date(2000 + int(tail[0:2]), int(tail[2:4]), int(tail[4:6]))
            strike = int(tail[7:15]) / 1000
        except ValueError:
            continue
        parsed.append((expiry, strike, slim))
    expiries = sorted({e for e, _, _ in parsed if e >= TODAY})
    days = {e: (e - TODAY).days for e in expiries}
    keep = set(expiries[:2])
    keep |= {max((e for e in expiries if days[e] <= 30), default=None), min((e for e in expiries if days[e] >= 30), default=None)}
    keep.add(min(expiries, key=lambda e: abs(days[e] - 60), default=None))
    kept = [slim for e, k, slim in parsed if e in keep and abs(k - spot) <= 0.04 * spot]
    return {**payload, "data": {**{k: v for k, v in data.items() if k != "options"}, "options": odd[:4] + kept}}

YAHOO_CONTRACT_FIELDS = (
    "contractSymbol",
    "strike",
    "impliedVolatility",
    "openInterest",
    "volume",
    "bid",
    "ask",
    "lastPrice",
)

def _trim_yahoo(payload: dict[str, Any]) -> dict[str, Any]:
    """Keep the _trim_chain expiration selection (two nearest, the two around 30 days, one near
    60 days), strikes within 4% of spot, the fields the conversion reads, and one non-OCC row for
    the skip path. The quote stays intact; `expirations` and `chains` stay consistent."""
    quote = payload.get("quote") or {}
    spot = float(quote.get("regularMarketPrice") or 0)
    chains = payload.get("chains") or {}
    expiries = sorted(e for e in chains if e >= TODAY.isoformat())
    days = {e: (date.fromisoformat(e) - TODAY).days for e in expiries}
    keep = set(expiries[:2])
    keep |= {max((e for e in expiries if days[e] <= 30), default=None), min((e for e in expiries if days[e] >= 30), default=None)}
    keep.add(min(expiries, key=lambda e: abs(days[e] - 60), default=None))
    kept: dict[str, Any] = {}
    odd_added = False
    for expiry in expiries:
        if expiry not in keep:
            continue
        sides = {}
        for side in ("calls", "puts"):
            rows = []
            for row in (chains[expiry].get(side) or []):
                slim = {k: row.get(k) for k in YAHOO_CONTRACT_FIELDS}
                strike = float(slim.get("strike") or 0)
                if spot and abs(strike - spot) <= 0.04 * spot:
                    rows.append(slim)
            sides[side] = rows
        if not odd_added and sides["calls"]:
            odd = dict(sides["calls"][0])
            odd["contractSymbol"] = "B1" + str(odd.get("contractSymbol") or "")
            sides["calls"] = [odd] + sides["calls"]
            odd_added = True
        kept[expiry] = sides
    return {"quote": quote, "expirations": sorted(kept), "chains": kept}


def _trim_text_tail(text: str, lines: int) -> str:
    rows = text.splitlines()
    return "\n".join(rows[:1] + rows[1:][-lines:]) + "\n"


def _trim_regsho(text: str) -> str:
    rows = text.splitlines()
    kept = rows[:1]
    others = 0
    for line in rows[1:]:
        parts = line.split("|")
        if len(parts) > 1 and parts[1] in UNIVERSE_SYMBOLS:
            kept.append(line)
        elif others < 3:
            kept.append(line)
            others += 1
    return "\n".join(kept) + "\n"


def _trim_13f(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ranked = sorted(rows, key=lambda r: -float(r.get("value") or 0))
    top = {id(r) for r in ranked[:60]}
    tail = {id(r) for r in ranked[60:80]}
    return [r for r in rows if r.get("cusip") in UNIVERSE_CUSIPS or id(r) in top or id(r) in tail]


def trim(key: str, result: Any) -> Any:
    if key.startswith("helper:cboe:options_chain:"):
        return _trim_chain(result)
    if key.startswith("helper:yahoo:options_chain:"):
        return _trim_yahoo(result)
    if key.startswith("http:https://cdn.finra.org/"):
        return None if result is None else _trim_regsho(result)
    if key.startswith("http:https://www.sec.gov/data-research/"):
        links = [line.strip() for line in (result or "").splitlines() if "cnsfails" in line]
        return "\n".join(links[:8]) + "\n"
    if key.startswith("http:https://www.treasurydirect.gov/"):
        fields = ("cusip", "securityType", "securityTerm", "auctionDate", "competitiveAuctionCloseDate",
                  "announcementDate", "issueDate", "offeringAmount", "reopening", "closingTimeCompetitive",
                  "highYield", "highRate", "highInvestmentRate", "interestRate", "bidToCoverRatio", "totalAccepted")
        return json.dumps([{k: r[k] for k in fields if k in r} for r in json.loads(result or "[]")])
    if key.startswith("http:https://fred.stlouisfed.org/"):
        lines = 6 if ("IRLTLT01" in key or "IR3TIB01" in key) else 25
        return None if result is None else _trim_text_tail(result, lines)
    if key.startswith("http:https://data-api.ecb.europa.eu/"):
        return None if result is None else _trim_text_tail(result, 5)
    if key.startswith("http:https://api.worldbank.org/"):
        if not result:
            return result
        payload = json.loads(result)
        if isinstance(payload, list) and len(payload) >= 2 and isinstance(payload[1], list):
            kept = [r for r in payload[1] if isinstance(r, dict) and r.get("value") is not None][:30]
            return json.dumps([payload[0], kept])
        return result
    if key == "http:https://www.sec.gov/files/company_tickers.json":
        payload = json.loads(result or "{}")
        kept = {k: v for k, v in payload.items() if isinstance(v, dict) and v.get("ticker") in ("AAPL", "MSFT")}
        return json.dumps(kept)
    if key.startswith("http:https://data.sec.gov/api/xbrl/companyfacts/"):
        from vertex_openbb.jobs.fundamentals import METRIC_TAGS

        payload = json.loads(result or "{}")
        facts = payload.get("facts") or {}
        trimmed_facts: dict[str, dict[str, Any]] = {}
        for _metric, (unit, _is_flow, candidates) in METRIC_TAGS.items():
            for ns, tag in candidates:
                tag_obj = (facts.get(ns) or {}).get(tag)
                if not isinstance(tag_obj, dict):
                    continue
                entries = (tag_obj.get("units") or {}).get(unit)
                if not isinstance(entries, list):
                    continue
                # Retain one quarter prior to --since (2026-01-01) so Q2 6M YTD cash flows
                # can be differenced against Q1 3M when re-recording live SEC fixtures.
                recent = [
                    e for e in entries
                    if isinstance(e, dict) and str(e.get("end") or "") >= "2025-10-01" and e.get("form") in ("10-K", "10-Q")
                ][-10:]
                if recent:
                    trimmed_facts.setdefault(ns, {})[tag] = {"units": {unit: recent}}
        return json.dumps({"cik": payload.get("cik"), "entityName": payload.get("entityName"), "facts": trimmed_facts})
    if key == "http:https://meri.digitraffic.fi/api/ais/v1/locations":
        payload = json.loads(result or "{}")
        feats = sorted(
            (payload.get("features") or []),
            key=lambda f: int((f.get("properties") or {}).get("timestampExternal") or 0),
            reverse=True,
        )[:12]
        _AIS_KEPT_MMSI.clear()
        _AIS_KEPT_MMSI.update(int((f.get("properties") or {}).get("mmsi") or f.get("mmsi") or 0) for f in feats)
        return json.dumps({"type": "FeatureCollection", "features": feats})
    if key == "http:https://meri.digitraffic.fi/api/ais/v1/vessels":
        items = json.loads(result or "[]")
        matched = [v for v in items if isinstance(v, dict) and v.get("mmsi") in _AIS_KEPT_MMSI]
        return json.dumps(matched if matched else items[:20])
    if key == "helper:federal_reserve:release_schedule":
        low, high = (TODAY - timedelta(days=35)).isoformat(), (TODAY + timedelta(days=30)).isoformat()
        return [r for r in result if low <= str(r.get("date")) <= high]
    if key == "helper:federal_reserve:events_calendar":
        low = (TODAY - timedelta(days=62)).isoformat()[:7]
        return [e for e in result if str(e.get("month") or "") >= low]
    if key.startswith("helper:famafrench:"):
        return result[-90:] if ":daily" in key else result[-6:]
    if key.startswith("helper:sec:13f:"):
        return _drop_nulls(_trim_13f(result))
    if key.startswith("fetcher:sec:CompanyFilings:"):
        return _drop_nulls(result[:12])
    if key.startswith("fetcher:finra:"):
        return _drop_nulls(_newest(result, 12))
    if key.startswith("helper:sec:ftd:"):
        return _newest(result, 150)
    if isinstance(result, list):
        return _drop_nulls(_newest(result, MAX_LIST))
    return result


def scrub(value: Any, secret: str) -> Any:
    text = json.dumps(value)
    if secret:
        text = text.replace(secret, TEST_CONTACT)
    return json.loads(text)


TODAY = date.today()
_AIS_KEPT_MMSI: set[int] = set()


def record(job: str, env: dict[str, str]) -> None:
    global TODAY  # noqa: PLW0603 - one recording day per run
    TODAY = cli.new_york_today()
    if job in MADE_UP:
        # daily-prices: price rows of IBKR and Yahoo are not redistributed, so the fixture holds made-up numbers.
        raise SystemExit(f"{job}: the fixture is synthetic; edit tests/fixtures/upstream/{job}.json and run --replay")
    argv = ARGV[job]
    secret = env.get(CONTACT_ENV, "")
    live = RecordingUpstream(scrub=(secret,))
    if job.startswith("sec-"):  # cli.run installs the guard only for its own live Upstream
        from vertex_openbb import sec_guard

        sec_guard.install(sec_guard.user_agent(env))
    out, err = io.StringIO(), io.StringIO()
    code = cli.run(argv, env=env, up=live, today=TODAY, stdout=out, stderr=err)
    if code not in (0, 3):
        raise SystemExit(f"{job}: live run exited {code}: {err.getvalue()[-2000:]}")
    calls = []
    for item in live.records:
        entry = dict(item)
        if "result" in entry:
            entry["result"] = trim(entry["key"], entry["result"])
        calls.append(scrub(entry, secret))
    replay_env = {CONTACT_ENV: TEST_CONTACT} if job.startswith(cli.CONTACT_JOBS) else {}
    replay_out, replay_err = io.StringIO(), io.StringIO()
    replay_code = cli.run(argv, env=replay_env, up=ReplayUpstream(calls), today=TODAY, stdout=replay_out, stderr=replay_err)
    if replay_code != 0:
        raise SystemExit(f"{job}: replay exited {replay_code}: {replay_err.getvalue()[-2000:]}")
    document = json.loads(replay_out.getvalue())
    upstream = {"job": job, "today": TODAY.isoformat(), "argv": argv, "env": replay_env, "exitCode": replay_code, "calls": calls}
    (FIXTURES / "upstream").mkdir(parents=True, exist_ok=True)
    for path, value in ((FIXTURES / "upstream" / f"{job}.json", upstream), (FIXTURES / f"{job}.json", document)):
        text = json.dumps(value, indent=1, ensure_ascii=False, allow_nan=False) + "\n"
        if secret and secret in text:
            raise SystemExit(f"{job}: contact address would be written to {path}")
        path.write_text(text, encoding="utf-8")
    counts = ", ".join(f"{t['table']}={len(t['rows'])}" for t in document["tables"])
    print(f"{job}: live exit {code}, {len(calls)} calls; fixture {counts}; warnings {len(document['warnings'])}")


def replay(job: str) -> None:
    """Rebuild tests/fixtures/<job>.json from the recorded upstream calls (no network)."""
    upstream = json.loads((FIXTURES / "upstream" / f"{job}.json").read_text(encoding="utf-8"))
    out, err = io.StringIO(), io.StringIO()
    code = cli.run(
        upstream["argv"], env=upstream["env"], up=ReplayUpstream(upstream["calls"]),
        today=date.fromisoformat(upstream["today"]), stdout=out, stderr=err,
    )
    if code != 0:
        raise SystemExit(f"{job}: replay exited {code}: {err.getvalue()[-2000:]}")
    document = json.loads(out.getvalue())
    (FIXTURES / f"{job}.json").write_text(json.dumps(document, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{job}: replayed")


def main(jobs: list[str]) -> None:
    env = dict(os.environ)
    if jobs[:1] == ["--replay"]:  # code change only: re-derive the expected documents offline
        for job in jobs[1:] or list(ARGV):
            replay(job)
    else:
        for job in jobs or [j for j in ARGV if j not in MADE_UP]:
            record(job, env)
    # The repository formats every JSON file with Biome; write the fixtures in that format.
    biome = HERE.parents[2] / "node_modules" / ".bin" / "biome"
    if biome.exists():
        subprocess.run([str(biome), "format", "--write", str(FIXTURES)], check=True, capture_output=True)
    else:
        print("biome not found: run `biome format --write services/openbb/tests/fixtures`")


if __name__ == "__main__":
    main(sys.argv[1:])
