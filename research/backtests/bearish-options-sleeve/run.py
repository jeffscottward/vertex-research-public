"""CLI runner for the bearish/downtrend defined-risk options sleeve backtest (research only).

Reads `~/.local/share/vertex/golive-data/` (override with `--data`), runs the pre-registered
K = 7 SPY/QQQ bearish candidates + isolated 3-ETF +GLD comparison arm + 4 baselines +
2x/vol-scaled/16.7% cost stress + NautilusTrader 1.227.0 parity, and writes JSON, dark SVG
charts, and markdown report strictly outside the repository (default:
`~/Documents/reports/web/vertex-bearish-options-sleeve/work/`).
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))

from strategies.bearish_options_sleeve import study as st  # noqa: E402

DEFAULT_OUT = Path.home() / "Documents" / "reports" / "web" / "vertex-bearish-options-sleeve" / "work" / "results.json"


def _fmt_pct(value: float | None, digits: int = 1, *, signed: bool = True) -> str:
    if value is None or not math.isfinite(value):
        return "N/A"
    fmt = f"+.{digits}f" if signed else f".{digits}f"
    return f"{value * 100:{fmt}}%"


def _fmt_usd(value: float) -> str:
    return f"-${abs(value):,.2f}" if value < 0 else f"${value:,.2f}"


def _fmt_num(value: float | None, digits: int = 2) -> str:
    if value is None or not math.isfinite(value):
        return "N/A"
    return f"{value:.{digits}f}"


def _esc(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _build_equity_svg(data: dict) -> str:
    w, h = 1080, 480
    left, right, top, bottom = 78, 28, 74, 72
    plot_w, plot_h = w - left - right, h - top - bottom

    series_defs = [
        ("RB-PUT-TP50", "#10b981", "RB-PUT-TP50 (50% TP)"),
        ("RB-PUT-TP65", "#38bdf8", "RB-PUT-TP65 (65% TP)"),
        ("RB-PUT-HOLD", "#60a5fa", "RB-PUT-HOLD (Owner Hold)"),
        ("RB-BCALL-HOLD", "#a855f7", "RB-BCALL-HOLD (Bear Call)"),
        ("M6-VOL-PUT-HOLD", "#f59e0b", "M6-VOL-PUT-HOLD (Funnel A 60d)"),
        ("BASE-PUT-45", "#64748b", "BASE-PUT-45 (Always-On Put)"),
    ]
    curves: list[tuple[str, str, str, list[dict]]] = []
    all_dates: list[str] = []
    all_eq: list[float] = []
    for cid, color, label in series_defs:
        src = data["baselines"][cid] if cid in data["baselines"] else data["candidates"][cid]
        pts = src["equityCurve"]
        if not pts:
            continue
        curves.append((cid, color, label, pts))
        if not all_dates:
            all_dates = [p["date"] for p in pts]
        all_eq.extend(p["equity"] for p in pts)

    y_min = min(all_eq) * 0.96 if all_eq else 80_000.0
    y_max = max(all_eq) * 1.04 if all_eq else 120_000.0
    if y_max <= y_min:
        y_max = y_min + 10_000.0

    def x_for_date(day: str) -> float:
        if not all_dates:
            return left
        # Binary-like nearest index by date string comparison
        lo, hi = 0, len(all_dates) - 1
        while lo < hi:
            mid = (lo + hi) // 2
            if all_dates[mid] < day:
                lo = mid + 1
            else:
                hi = mid
        return left + (lo / max(1, len(all_dates) - 1)) * plot_w

    def y_for_eq(eq: float) -> float:
        return top + plot_h - ((eq - y_min) / (y_max - y_min)) * plot_h

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" font-family="ui-sans-serif, system-ui, sans-serif">',
        '  <title>20-Year Bearish Options Sleeve Equity Curves</title>',
        f'  <rect width="{w}" height="{h}" fill="#0b101b" rx="14"/>',
        '  <text x="30" y="34" fill="#f8fafc" font-size="19" font-weight="700">20-Year Bearish Options Sleeve Equity Curves ($100k Normalized, 2007-2026)</text>',
        '  <text x="30" y="54" fill="#94a3b8" font-size="12">Liquid SPY/QQQ measured 20d half-spreads (0.45%-0.48%) · &lt;=2% NLV max loss · Shaded bands mark major bear regimes</text>',
    ]

    # Bear regime shaded bands
    bands = [
        ("2008-01-02", "2009-03-09", "2008 GFC"),
        ("2018-10-01", "2018-12-31", "2018"),
        ("2020-02-19", "2020-03-23", "2020"),
        ("2022-01-03", "2022-10-14", "2022 Bear"),
        ("2026-10-01", "2026-12-14", "2026"),
    ]
    for s_day, e_day, b_lbl in bands:
        x1, x2 = x_for_date(s_day), x_for_date(e_day)
        bw = max(6.0, x2 - x1)
        lines.append(f'  <rect x="{x1:.1f}" y="{top}" width="{bw:.1f}" height="{plot_h}" fill="#7f1d1d" fill-opacity="0.28"/>')
        lines.append(f'  <text x="{x1 + bw / 2:.1f}" y="{top + 14}" text-anchor="middle" fill="#fda4af" font-size="9.5" font-weight="600">{_esc(b_lbl)}</text>')

    # Horizontal grid + $100k baseline
    for step_i in range(5):
        val = y_min + (y_max - y_min) * step_i / 4.0
        yy = y_for_eq(val)
        lines.append(f'  <line x1="{left}" y1="{yy:.1f}" x2="{w - right}" y2="{yy:.1f}" stroke="#1f2937" stroke-dasharray="3,3"/>')
        lines.append(f'  <text x="{left - 8}" y="{yy + 4:.1f}" text-anchor="end" fill="#94a3b8" font-size="10.5">${val / 1000:.0f}k</text>')

    y100 = y_for_eq(data["meta"]["capital"])
    lines.append(f'  <line x1="{left}" y1="{y100:.1f}" x2="{w - right}" y2="{y100:.1f}" stroke="#475569" stroke-width="1.2" stroke-dasharray="6,4"/>')

    # X axis ticks
    for yr in ("2007", "2010", "2013", "2016", "2018", "2020", "2022", "2024", "2026"):
        xx = x_for_date(f"{yr}-01-02")
        lines.append(f'  <text x="{xx:.1f}" y="{top + plot_h + 18}" text-anchor="middle" fill="#94a3b8" font-size="10.5">{yr}</text>')

    # Plot lines
    for cid, color, _label, pts in curves:
        path_pts = " ".join(f"{x_for_date(p['date']):.1f},{y_for_eq(p['equity']):.1f}" for p in pts)
        dash = ' stroke-dasharray="5,4"' if cid.startswith("BASE") else ""
        sw = "1.6" if cid.startswith("BASE") else "2.2"
        lines.append(f'  <polyline fill="none" stroke="{color}" stroke-width="{sw}"{dash} points="{path_pts}"/>')

    # Legend at bottom
    lx = 34
    ly = h - 22
    for idx, (_cid, color, label, _pts) in enumerate(curves):
        col = idx % 3
        row = idx // 3
        x0 = lx + col * 345
        y0 = ly - (1 - row) * 18
        lines.append(f'  <line x1="{x0}" y1="{y0 - 4}" x2="{x0 + 18}" y2="{y0 - 4}" stroke="{color}" stroke-width="2.5"/>')
        lines.append(f'  <text x="{x0 + 24}" y="{y0}" fill="#cbd5e1" font-size="11">{_esc(label)}</text>')

    lines.append("</svg>")
    return "\n".join(lines)


def _build_regime_heatmap_svg(data: dict) -> str:
    rows = [*st.CANDIDATE_IDS, st.ISOLATED_3ETF_ID]
    cols = [
        ("gfc_2008", "2008 GFC"),
        ("bear_2018_q4", "2018 Q4"),
        ("covid_2020", "2020 Shock"),
        ("bear_2022", "2022 Bear"),
        ("downtrend_2026_q4", "2026 Q4"),
        ("full_sharpe", "1x Sharpe"),
        ("stress_2x", "2x Sharpe"),
    ]
    w = 1080
    row_h = 38
    top = 98
    h = top + len(rows) * row_h + 44
    label_w = 205
    col_w = (w - label_w - 30) / len(cols)

    def cell_color(val: float | None, is_sharpe: bool = False) -> str:
        if val is None or not math.isfinite(val):
            return "#1e293b"
        scale = 0.7 if is_sharpe else 0.15
        norm = max(-1.0, min(1.0, val / scale))
        if norm >= 0:
            g = int(50 + 115 * norm)
            return f"rgb(12,{g},72)"
        r = int(70 + 125 * abs(norm))
        return f"rgb({r},24,42)"

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" font-family="ui-sans-serif, system-ui, sans-serif">',
        '  <title>Bear-Regime Return Matrix and 2x Cost-Stress Sharpe</title>',
        f'  <rect width="{w}" height="{h}" fill="#0b101b" rx="14"/>',
        '  <text x="28" y="34" fill="#f8fafc" font-size="19" font-weight="700">Bear-Regime Return Matrix &amp; 2x Cost-Stress Sharpe</text>',
        '  <text x="28" y="54" fill="#94a3b8" font-size="12">Primary K=7 SPY/QQQ (2007-2026) + Isolated 3-ETF +GLD (2009-06-02..2026-12-14, 2008 GFC N/A)</text>',
    ]
    for ci, (_ck, ctitle) in enumerate(cols):
        cx = label_w + ci * col_w + col_w / 2
        lines.append(f'  <text x="{cx:.1f}" y="84" text-anchor="middle" fill="#cbd5e1" font-size="11.5" font-weight="700">{_esc(ctitle)}</text>')

    for ri, cid in enumerate(rows):
        rec = data["isolated3Etf"] if cid == st.ISOLATED_3ETF_ID else data["candidates"][cid]
        ry = top + ri * row_h
        lines.append(f'  <text x="{label_w - 12}" y="{ry + 23}" text-anchor="end" fill="#e2e8f0" font-size="12" font-weight="600">{_esc(cid)}</text>')
        for ci, (ck, _ctitle) in enumerate(cols):
            cx = label_w + ci * col_w
            is_sh = ck in ("full_sharpe", "stress_2x")
            if ck == "full_sharpe":
                val = rec["summary"]["sharpe"]
                txt = _fmt_num(val, 2)
            elif ck == "stress_2x":
                val = data["costStress2x"][cid]["sharpe"]
                txt = _fmt_num(val, 2)
            else:
                reg = rec["regimes"].get(ck)
                val = None if reg is None else reg["return"]
                txt = "N/A" if reg is None else _fmt_pct(val, 1)
            fill = cell_color(val, is_sharpe=is_sh)
            lines.append(f'  <rect x="{cx + 3:.1f}" y="{ry + 3}" width="{col_w - 6:.1f}" height="{row_h - 6}" rx="6" fill="{fill}" stroke="#0f172a"/>')
            lines.append(f'  <text x="{cx + col_w / 2:.1f}" y="{ry + 23}" text-anchor="middle" fill="#f8fafc" font-size="11.5" font-weight="600">{_esc(txt)}</text>')

    lines.append("</svg>")
    return "\n".join(lines)


def _build_spread_and_gates_svg(data: dict) -> str:
    w, h = 1080, 440
    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" font-family="ui-sans-serif, system-ui, sans-serif">',
        '  <title>Spread-Drag Counterfactual and Vertex Gate Scorecard</title>',
        f'  <rect width="{w}" height="{h}" fill="#0b101b" rx="14"/>',
        '  <text x="28" y="34" fill="#f8fafc" font-size="19" font-weight="700">Spread-Drag Counterfactual &amp; Vertex Gate Scorecard (G3-G8)</text>',
        f'  <text x="28" y="54" fill="#94a3b8" font-size="12">Primary K=7 N_eff = {_fmt_num(data["neffPrimary"]["nEff"], 2)} (mean |corr| = {_fmt_num(data["neffPrimary"]["meanAbsCorr"], 2)}) · Top candidate spread sensitivity vs 16.7% thin ETF median</text>',
    ]

    # Left panel: Spread sensitivity of top candidate
    lines.append('  <rect x="28" y="72" width="430" height="340" rx="12" fill="#111827" stroke="#1f2937"/>')
    top_id = data["thinSpread167"]["candidateId"]
    top_rec = data["candidates"][top_id]
    s_bars = [
        ("1x Measured (0.45-0.48%)", top_rec["summary"]["sharpe"], "#10b981"),
        ("2x Floor-Scaled Stress", data["costStress2x"][top_id]["sharpe"], "#38bdf8"),
        ("Vol-Scaled Crisis Spread", data["volScaledStress"][top_id]["sharpe"], "#f59e0b"),
        ("16.7% Thin-ETF Counterfactual", data["thinSpread167"]["thin167Sharpe"], "#f43f5e"),
    ]
    lines.append(f'  <text x="48" y="100" fill="#e2e8f0" font-size="13.5" font-weight="700">Cost-Stress Sharpe: {_esc(top_id)}</text>')
    vals = [v for _, v, _ in s_bars if v is not None and math.isfinite(v)]
    max_abs = max([1.0, *(abs(v) for v in vals)])
    zero_x = 250.0
    span = 150.0
    lines.append(f'  <line x1="{zero_x}" y1="120" x2="{zero_x}" y2="365" stroke="#475569" stroke-width="1.2"/>')
    for idx, (lbl, val, color) in enumerate(s_bars):
        by = 140 + idx * 58
        lines.append(f'  <text x="48" y="{by - 6}" fill="#cbd5e1" font-size="11.5">{_esc(lbl)}</text>')
        if val is not None and math.isfinite(val):
            bw = (val / max_abs) * span
            rx = zero_x if bw >= 0 else zero_x + bw
            lines.append(f'  <rect x="{rx:.1f}" y="{by}" width="{max(2.0, abs(bw)):.1f}" height="22" rx="4" fill="{color}"/>')
            tx = (rx + abs(bw) + 6) if bw >= 0 else (rx - 6)
            anchor = "start" if bw >= 0 else "end"
            lines.append(f'  <text x="{tx:.1f}" y="{by + 15}" text-anchor="{anchor}" fill="#f8fafc" font-size="11.5" font-weight="700">{val:+.2f}</text>')
        else:
            lines.append(f'  <text x="{zero_x + 6}" y="{by + 15}" fill="#94a3b8" font-size="11">N/A</text>')

    # Right panel: Gate matrix G3-G8 for all 8 candidates
    lines.append('  <rect x="478" y="72" width="574" height="340" rx="12" fill="#111827" stroke="#1f2937"/>')
    lines.append('  <text x="498" y="100" fill="#e2e8f0" font-size="13.5" font-weight="700">Vertex Gates G3-G8 &amp; DSR(N_eff)</text>')
    gate_cols = ["G3", "G4", "G5", "G6", "G7", "G8", "DSR"]
    gx0 = 670
    gcw = 52
    for gi, gn in enumerate(gate_cols):
        lines.append(f'  <text x="{gx0 + gi * gcw + gcw / 2:.1f}" y="124" text-anchor="middle" fill="#94a3b8" font-size="11" font-weight="700">{gn}</text>')

    all_ids = [*st.CANDIDATE_IDS, st.ISOLATED_3ETF_ID]
    for ri, cid in enumerate(all_ids):
        rec = data["isolated3Etf"] if cid == st.ISOLATED_3ETF_ID else data["candidates"][cid]
        ry = 136 + ri * 32
        lines.append(f'  <text x="{gx0 - 10}" y="{ry + 18}" text-anchor="end" fill="#e2e8f0" font-size="11" font-weight="600">{_esc(cid)}</text>')
        for gi, chk in enumerate(rec["gates"]["checks"]):
            cx = gx0 + gi * gcw
            ok = chk["pass"]
            fill = "#065f46" if ok else "#7f1d1d"
            stroke = "#10b981" if ok else "#f43f5e"
            mark = "PASS" if ok else "FAIL"
            lines.append(f'  <rect x="{cx + 3}" y="{ry + 2}" width="{gcw - 6}" height="22" rx="4" fill="{fill}" stroke="{stroke}" stroke-width="0.8"/>')
            lines.append(f'  <text x="{cx + gcw / 2:.1f}" y="{ry + 17}" text-anchor="middle" fill="#f8fafc" font-size="9.5" font-weight="700">{mark}</text>')
        dsr_val = rec["dsr"]["dsrNeff"]
        dsr_txt = _fmt_num(dsr_val, 2)
        lines.append(f'  <text x="{gx0 + 6 * gcw + gcw / 2:.1f}" y="{ry + 17}" text-anchor="middle" fill="#cbd5e1" font-size="11" font-weight="600">{dsr_txt}</text>')

    lines.append("</svg>")
    return "\n".join(lines)


def _build_report_md(data: dict) -> str:
    meta = data["meta"]
    np7 = data["neffPrimary"]
    np8 = data["neffAligned8"]
    all_recs = [data["candidates"][cid] for cid in st.CANDIDATE_IDS] + [data["isolated3Etf"]]
    passers = [r["id"] for r in all_recs if r["gates"]["allPass"]]
    top_thin = data["thinSpread167"]
    parity_checked = sum(1 for v in data["nautilusParity"].values() if v.get("checked"))
    parity_all = parity_checked > 0 and all(
        v.get("pass") is True for v in data["nautilusParity"].values() if v.get("checked")
    )

    lines = [
        "# Bearish / Downtrend Defined-Risk Options Sleeve Backtest",
        "",
        f"**Verdict:** `{len(passers)} / {len(all_recs)}` candidates pass all Vertex gates `G3`–`G8` "
        + (f"(Passing: {', '.join(passers)})" if passers else "(0 candidates pass all gates; no candidate advances to live trading)")
        + ".",
        f"**Window:** Primary `SPY`/`QQQ` (`K = 7`): `{meta['primaryStart']}` to `{meta['endDate']}` (20 years) · Isolated `+GLD` 3-ETF arm: `{meta['threeEtfStart']}` to `{meta['endDate']}` · Capital: `$100,000` normalized · **No shares ever**, defined-risk verticals only, `<= 2.0%` NLV max loss.",
        f"**NautilusTrader Parity:** `{parity_checked}` candidates checked (`nautilus-trader==1.227.0`), parity `<= 1e-6` relative equity: `{'PASS' if parity_all else 'NOT CHECKED / FAIL'}`.",
        "",
        "![20-Year Bearish Options Sleeve Equity Curves](equity-curves.svg)",
        "",
        "![Bear-Regime Return Matrix and 2x Cost Stress](regime-heatmap.svg)",
        "",
        "![Spread-Drag Counterfactual and Vertex Gate Scorecard](spread-and-gates.svg)",
        "",
        "## 1. Candidate Summary & Vertex Gates (`G3`–`G8`)",
        "",
        "| Candidate | Trades | 1x Sharpe | Auto OOS (40%) | Holdout 17-26 | 2x Stress SR | Vol-Scaled SR | Max DD | MC P(prof) | DSR(N_eff) | DSR(Raw) | Gates | Verdict |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ]

    for r in all_recs:
        cid = r["id"]
        s = r["summary"]
        ho = r["holdouts"]
        mc = r["monteCarlo"] or {}
        dsr = r["dsr"]
        g = r["gates"]
        s2 = data["costStress2x"][cid]
        sv = data["volScaledStress"][cid]
        lines.append(
            f"| `{cid}` | {s['trades']} | {_fmt_num(s['sharpe'])} | {_fmt_num(ho['autopilotOosSharpe'])} | "
            f"{_fmt_num(ho['stitchedHoldoutSharpe'])} | {_fmt_num(s2['sharpe'])} | {_fmt_num(sv['sharpe'])} | "
            f"{_fmt_pct(s['maxDrawdown'])} | {_fmt_pct(mc.get('probabilityOfProfit'), 0, signed=False)} | "
            f"{_fmt_num(dsr['dsrNeff'])} | {_fmt_num(dsr['dsrRaw'])} | {g['passed']}/{g['total']} | **{g['verdict']}** |"
        )

    lines.extend([
        "",
        "## 2. Bear-Regime & Chronological Holdout Attribution",
        "",
        "| Candidate | 2008 GFC | 2018 Q4 | 2020 Shock | 2022 Bear | 2026 Q4 | 17-19 OOS | 20-23 OOS | 24-26 OOS* | Active-Regime SR |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ])
    for r in all_recs:
        reg = r["regimes"]
        w = r["holdouts"]["windows"]
        def _rg(k: str) -> str:
            return "N/A" if reg.get(k) is None else _fmt_pct(reg[k]["return"])
        def _hw(k: str) -> str:
            return "N/A" if w.get(k) is None else _fmt_num(w[k]["sharpe"])
        lines.append(
            f"| `{r['id']}` | {_rg('gfc_2008')} | {_rg('bear_2018_q4')} | {_rg('covid_2020')} | "
            f"{_rg('bear_2022')} | {_rg('downtrend_2026_q4')} | {_hw('holdout_2017_2019')} | "
            f"{_hw('holdout_2020_2023')} | {_hw('holdout_2024_2026')} | {_fmt_num(r['diagnostics'].get('activeRegimeSharpe'))} |"
        )

    lines.extend([
        "",
        "*Note: Holdout Window 3 (`2024–2026`) overlaps the `2026-11-11..2026-12-09` option-chain spread/skew calibration window; Windows 1 (`2017–2019`) and 2 (`2020–2023`) are strictly outside the calibration dates.*",
        "",
        "## 3. Always-On Baselines (`G7` Benchmark) & Thin-ETF `16.7%` Spread Counterfactual",
        "",
        "| Baseline | Window | Trades | Sharpe | Total Return | Max DD | 2008 GFC | 2018 Q4 | 2022 Bear |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ])
    for bid in st.BASELINE_IDS:
        b = data["baselines"][bid]
        s = b["summary"]
        reg = b["regimes"]
        lines.append(
            f"| `{bid}` | `{s['start']}`..`{s['end']}` | {s['trades']} | {_fmt_num(s['sharpe'])} | "
            f"{_fmt_pct(s['totalReturn'])} | {_fmt_pct(s['maxDrawdown'])} | "
            f"{'N/A' if reg['gfc_2008'] is None else _fmt_pct(reg['gfc_2008']['return'])} | "
            f"{'N/A' if reg['bear_2018_q4'] is None else _fmt_pct(reg['bear_2018_q4']['return'])} | "
            f"{'N/A' if reg['bear_2022'] is None else _fmt_pct(reg['bear_2022']['return'])} |"
        )

    lines.extend([
        "",
        f"- **Thin-ETF `16.7%` Counterfactual on `{top_thin['candidateId']}`:** "
        f"Sharpe drops from `{_fmt_num(top_thin['baseline1xSharpe'])}` (`{_fmt_pct(top_thin['baseline1xTotalReturn'])}` total return) "
        f"at measured `0.45%–0.48%` SPY/QQQ half-spreads to `{_fmt_num(top_thin['thin167Sharpe'])}` (`{_fmt_pct(top_thin['thin167TotalReturn'])}` total return) at `16.7%` half-spread.",
        "- **5-ETF Core Options Funnel Universe Audit:** `SPY` (`0.45%`, 20d) and `QQQ` (`0.48%`, 20d) provide tight measured spreads and full 20-year history; `GLD` (`1.86%`, 20d, `GVZ` from `2008-06-03`) runs in the isolated 3-ETF arm; `TLT` (`2.48%`, 3d only, no `VXTLT`, bars end `2026-11-24`) and `SMH` (`0` snapshots, 374 bars `2025-06`..`2026-11`) are excluded until full measured chain and macro histories exist.",
        "",
        "## 4. `N_eff`-Aware DSR & Bear-Call Inversion Diagnostics",
        "",
        f"- **Primary `SPY`/`QQQ` (`K = 7`, `2007-01-03..2026-12-14`):** `N_eff = {_fmt_num(np7['nEff'], 2)}` active trials (`{np7['nActive']}/{np7['nRaw']}` active, mean `|corr| = {_fmt_num(np7['meanAbsCorr'], 2)}`, max `corr = {_fmt_num(np7['maxCorr'], 2)}`, daily `Var[SR] = {_fmt_num(np7['dailySharpeVariance'], 6)}`).",
        f"- **Aligned `K = 8` (`2009-06-02..2026-12-14`, incl. `+GLD`):** `N_eff = {_fmt_num(np8['nEff'], 2)}` (`{np8['nActive']}/{np8['nRaw']}` active, mean `|corr| = {_fmt_num(np8['meanAbsCorr'], 2)}`).",
        f"- **Cumulative disclosure:** `N_raw + 2` prior bearish studies (`bearish-put-spread`, `nautilus-bear-replay-202612`) is stored in `results.json` for every candidate.",
    ])

    for cid in ("RB-BCALL-HOLD", "RB-BCALL-TP50"):
        attr = data["candidates"][cid]["diagnostics"].get("inversionAttribution")
        if attr:
            inv = attr["inverted"]
            bel = attr["belowThreshold"]
            lines.append(
                f"- **`{cid}` when `VIX/VIX3M >= 1.15`:** `{inv['trades']}` trades, win rate `{_fmt_pct(inv['winRate'], 0, signed=False)}`, "
                f"total P&L `{_fmt_usd(inv['totalPnl'])}` (vs `< 1.15`: `{bel['trades']}` trades, win rate `{_fmt_pct(bel['winRate'], 0, signed=False)}`, P&L `{_fmt_usd(bel['totalPnl'])}`)."
            )

    lines.extend([
        "",
        "## 5. Methodology, KB Sources & Pathway to Proving",
        "",
        "- **Trading KB Consult (`kb-decision-record.md`):** Consulted `DefineYourRisk Instagram` (decision order: view -> max loss -> defined-risk structure), `Breadth Washouts / Dealer Gamma / Inverted IV` (debit verticals over single legs in inverted vol), `Kwaant` (per-leg spread realism and `N_eff`), and `_master-rules` (`bridgingcycles-instagram:options_structure:4`, `matteo-conti:regime:2`).",
        "- **Active Market Notes Input:** Checked `vertex-market-note list` (19 active owner notes as of `2026-12-15`, including `2026-12-13` risk-off Warsh Fed hike / AI capex note — unverified claims, research context only; notes never alter sizing, gates, or orders).",
        "- **Limits & Mandatory Next Step Before Any Paper/Live Use:** Synthetic BSM option prices (not historical OPRA chains); European BSM does not model American short-call ex-dividend early assignment on `SPY`/`QQQ` (mandatory cum-dividend close guard before paper/live use). Live eligibility requires passing all `G3`–`G8` gates, real-chain verification, IBKR paper-forward rehearsal, and explicit owner arming.",
        "",
    ])
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run bearish defined-risk options sleeve backtest.")
    parser.add_argument("--data", type=Path, default=st.DEFAULT_DATA_DIR, help="Path to golive-data directory")
    parser.add_argument("--capital", type=float, default=st.DEFAULT_CAPITAL, help="Normalized starting capital")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="Output JSON path (outside repository)")
    parser.add_argument("--no-nautilus", action="store_true", help="Skip NautilusTrader 1.227.0 parity verification")
    args = parser.parse_args(argv)

    result = st.run_study(args.data, capital=args.capital, check_nautilus=not args.no_nautilus)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")

    (args.out.parent / "equity-curves.svg").write_text(_build_equity_svg(result), encoding="utf-8")
    (args.out.parent / "regime-heatmap.svg").write_text(_build_regime_heatmap_svg(result), encoding="utf-8")
    (args.out.parent / "spread-and-gates.svg").write_text(_build_spread_and_gates_svg(result), encoding="utf-8")
    (args.out.parent / "report.md").write_text(_build_report_md(result), encoding="utf-8")

    print(f"Wrote results to {args.out}")
    print(f"Primary N_eff = {result['neffPrimary']['nEff']:.2f} (active {result['neffPrimary']['nActive']}/{result['neffPrimary']['nRaw']})")
    for cid in (*st.CANDIDATE_IDS, st.ISOLATED_3ETF_ID):
        rec = result["isolated3Etf"] if cid == st.ISOLATED_3ETF_ID else result["candidates"][cid]
        s = rec["summary"]
        g = rec["gates"]
        par = result["nautilusParity"][cid]
        print(
            f"  {cid:19s} trades={s['trades']:3d} SR={_fmt_num(s['sharpe']):>5s} "
            f"OOS40={_fmt_num(rec['holdouts']['autopilotOosSharpe']):>5s} "
            f"2xSR={_fmt_num(result['costStress2x'][cid]['sharpe']):>5s} "
            f"DSR(Neff)={_fmt_num(rec['dsr']['dsrNeff']):>5s} "
            f"gates={g['passed']}/{g['total']} ({g['verdict']}) "
            f"naut={par.get('pass')}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
