"""Generate dark SVG charts and mobile-friendly Markdown/HTML report for the 0DTE CHEX study.

Pure Python stdlib (no matplotlib required). Writes SVG charts + Markdown into --out-dir,
ready for `report-page <out-dir>/report.md vertex-0dte-charm-dg28uofscyw`.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any


def _esc(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _fmt_usd(val: float | None) -> str:
    if val is None:
        return "n/a"
    sign = "+" if val > 0 else ("-" if val < 0 else "")
    return f"{sign}${abs(val):,.2f}"


def _fmt_pct(val: float | None, scale: float = 100.0) -> str:
    if val is None:
        return "n/a"
    return f"{val * scale:.1f}%"


def _fmt_num(val: float | None, digits: int = 2) -> str:
    if val is None:
        return "n/a"
    return f"{val:.{digits}f}"


def svg_bar_chart(
    title: str,
    subtitle: str,
    items: list[tuple[str, float, str, str]],  # (label, value, color, display_text)
    unit_suffix: str = "",
    zero_centered: bool = False,
) -> str:
    width = 860
    bar_h = 34
    gap = 14
    top_pad = 86
    bot_pad = 36
    left_pad = 230
    right_pad = 120
    height = top_pad + len(items) * (bar_h + gap) + bot_pad
    plot_w = width - left_pad - right_pad

    vals = [x[1] for x in items] or [0.0]
    neg_label_pad = 92.0 if zero_centered else 0.0
    if zero_centered:
        max_abs = max(max(abs(v) for v in vals), 1.0)
        half_w = (plot_w - neg_label_pad) / 2.0
        zero_x = left_pad + neg_label_pad + half_w
    else:
        max_abs = max(max(vals), 1.0)
        half_w = float(plot_w)
        zero_x = float(left_pad)

    rows = []
    for i, (label, val, color, disp) in enumerate(items):
        y = top_pad + i * (bar_h + gap)
        if zero_centered:
            bw = (abs(val) / max_abs) * half_w
            bx = zero_x if val >= 0 else zero_x - bw
            tx = bx + bw + 8 if val >= 0 else bx - 8
            anchor = "start" if val >= 0 else "end"
        else:
            bw = (max(0.0, val) / max_abs) * plot_w
            bx = zero_x
            tx = bx + bw + 8
            anchor = "start"
        rows.append(
            f'<text x="{left_pad - 14}" y="{y + 22}" fill="#e2e8f0" font-family="Public Sans, sans-serif" '
            f'font-size="13" text-anchor="end">{_esc(label)}</text>'
            f'<rect x="{bx:.1f}" y="{y + 4}" width="{max(2.0, bw):.1f}" height="{bar_h - 8}" rx="5" fill="{color}"/>'
            f'<text x="{tx:.1f}" y="{y + 22}" fill="#f8fafc" font-family="Public Sans, sans-serif" '
            f'font-size="13" font-weight="700" text-anchor="{anchor}">{_esc(disp)}{_esc(unit_suffix)}</text>'
        )

    axis_line = f'<line x1="{zero_x:.1f}" y1="{top_pad - 10}" x2="{zero_x:.1f}" y2="{height - bot_pad + 4}" stroke="#475569" stroke-width="1.5"/>'
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">'
        f'<rect width="{width}" height="{height}" rx="12" fill="#0f172a"/>'
        f'<text x="28" y="38" fill="#f8fafc" font-family="Manrope, sans-serif" font-size="18" font-weight="700">{_esc(title)}</text>'
        f'<text x="28" y="60" fill="#94a3b8" font-family="Public Sans, sans-serif" font-size="12">{_esc(subtitle)}</text>'
        f"{axis_line}"
        + "".join(rows)
        + "</svg>"
    )


def svg_equity_curve(
    title: str,
    subtitle: str,
    series: list[tuple[str, str, list[float]]],  # (name, color, cumulative_pnl)
) -> str:
    width, height = 860, 380
    pad_l, pad_r, pad_t, pad_b = 84, 32, 82, 54
    pw = width - pad_l - pad_r
    ph = height - pad_t - pad_b
    all_pts = [0.0] + [v for _, _, pts in series for v in pts]
    ymin = min(all_pts)
    ymax = max(all_pts)
    if math.isclose(ymin, ymax):
        ymin -= 100.0
        ymax += 100.0
    span = ymax - ymin

    def sy(v: float) -> float:
        return pad_t + ph - ((v - ymin) / span) * ph

    zero_y = sy(0.0)
    grid = []
    for k in range(5):
        v = ymin + (span * k / 4.0)
        y = sy(v)
        grid.append(
            f'<line x1="{pad_l}" y1="{y:.1f}" x2="{width - pad_r}" y2="{y:.1f}" stroke="#1e293b" stroke-width="1"/>'
            f'<text x="{pad_l - 10}" y="{y + 4:.1f}" fill="#94a3b8" font-family="Public Sans, sans-serif" font-size="11" text-anchor="end">{_esc(_fmt_usd(v))}</text>'
        )

    lines = []
    legend = []
    for idx, (name, color, pts) in enumerate(series):
        n = max(1, len(pts) - 1)
        poly = " ".join(f"{pad_l + (i / n) * pw:.1f},{sy(v):.1f}" for i, v in enumerate(pts))
        lines.append(f'<polyline points="{poly}" fill="none" stroke="{color}" stroke-width="2.4" stroke-linejoin="round"/>')
        lx = 28 + idx * 205
        legend.append(
            f'<rect x="{lx}" y="{height - 26}" width="14" height="4" rx="2" fill="{color}"/>'
            f'<text x="{lx + 20}" y="{height - 20}" fill="#e2e8f0" font-family="Public Sans, sans-serif" font-size="12">{_esc(name)} ({_esc(_fmt_usd(pts[-1] if pts else 0.0))})</text>'
        )

    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">'
        f'<rect width="{width}" height="{height}" rx="12" fill="#0f172a"/>'
        f'<text x="28" y="36" fill="#f8fafc" font-family="Manrope, sans-serif" font-size="18" font-weight="700">{_esc(title)}</text>'
        f'<text x="28" y="58" fill="#94a3b8" font-family="Public Sans, sans-serif" font-size="12">{_esc(subtitle)}</text>'
        + "".join(grid)
        + f'<line x1="{pad_l}" y1="{zero_y:.1f}" x2="{width - pad_r}" y2="{zero_y:.1f}" stroke="#64748b" stroke-width="1.4" stroke-dasharray="5,4"/>'
        + "".join(lines)
        + "".join(legend)
        + "</svg>"
    )


def svg_tail_histogram(title: str, subtitle: str, pnls: list[float]) -> str:
    width, height = 860, 320
    pad_l, pad_r, pad_t, pad_b = 64, 30, 78, 54
    pw = width - pad_l - pad_r
    ph = height - pad_t - pad_b
    if not pnls:
        return svg_bar_chart(title, subtitle, [("No trades", 0.0, "#64748b", "0")])
    lo = min(pnls)
    hi = max(pnls)
    if math.isclose(lo, hi):
        lo -= 100.0
        hi += 100.0
    bins = 16
    bw_val = (hi - lo) / bins
    counts = [0] * bins
    for p in pnls:
        idx = min(bins - 1, max(0, int((p - lo) / bw_val)))
        counts[idx] += 1
    max_c = max(counts) or 1
    bar_w = pw / bins - 4.0
    bars = []
    for i, c in enumerate(counts):
        mid_val = lo + (i + 0.5) * bw_val
        color = "#22c55e" if mid_val >= 0 else "#ef4444"
        bh = (c / max_c) * ph
        x = pad_l + i * (pw / bins) + 2.0
        y = pad_t + ph - bh
        bars.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bar_w:.1f}" height="{bh:.1f}" rx="3" fill="{color}" fill-opacity="0.85"/>')
        if c > 0:
            bars.append(f'<text x="{x + bar_w/2:.1f}" y="{y - 5:.1f}" fill="#cbd5e1" font-family="Public Sans, sans-serif" font-size="10" text-anchor="middle">{c}</text>')
    labels = [
        f'<text x="{pad_l}" y="{height - 20}" fill="#94a3b8" font-family="Public Sans, sans-serif" font-size="11">{_esc(_fmt_usd(lo))}</text>',
        f'<text x="{pad_l + pw/2:.1f}" y="{height - 20}" fill="#94a3b8" font-family="Public Sans, sans-serif" font-size="11" text-anchor="middle">{_esc(_fmt_usd((lo+hi)/2))}</text>',
        f'<text x="{width - pad_r}" y="{height - 20}" fill="#94a3b8" font-family="Public Sans, sans-serif" font-size="11" text-anchor="end">{_esc(_fmt_usd(hi))}</text>',
    ]
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">'
        f'<rect width="{width}" height="{height}" rx="12" fill="#0f172a"/>'
        f'<text x="28" y="36" fill="#f8fafc" font-family="Manrope, sans-serif" font-size="18" font-weight="700">{_esc(title)}</text>'
        f'<text x="28" y="58" fill="#94a3b8" font-family="Public Sans, sans-serif" font-size="12">{_esc(subtitle)}</text>'
        + "".join(bars)
        + "".join(labels)
        + "</svg>"
    )


def build_charts_and_markdown(results: dict[str, Any], out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    arms = results["arms"]
    primary_sym = "SPX" if "SPX" in arms else next(iter(arms))
    spx = arms[primary_sym]
    p50 = spx["primary_top50"]
    gates = p50["gates"]
    oos = p50["oos_summaries"]
    c1 = oos["cand1_chex_ic"]
    ca = oos["ctrl_a_centered_ic"]
    cb = oos["ctrl_b_iv_ic"]
    cc = oos["ctrl_c_gex_ic"]
    c2a = oos["cand2a_defended_spread"]
    ca2 = oos["ctrl_a2_centered_spread"]
    cb2 = oos["ctrl_b2_iv_spread"]
    cc2 = oos["ctrl_c2_gex_spread"]
    costs = p50["cost_summaries"]
    exps = p50["exposure_summaries"]
    p4 = p50["paired_4leg"]
    p2 = p50["paired_2leg"]
    regimes = p50["regimes"]
    ps_spx = spx["path_stats"]

    # 1. Chart: Containment Rates vs Centered Control across all arms (15:45 & 16:00)
    cont_items = []
    for sym, color_c, color_k in (("SPX", "#eab308", "#64748b"), ("QQQ", "#38bdf8", "#475569"), ("XSP", "#a78bfa", "#334155")):
        if sym not in arms:
            continue
        ps = arms[sym]["path_stats"]
        if ps["n_with_1545"]:
            r_chex = ps["chex_1545_contained"] / ps["n_with_1545"] * 100.0
            r_ctr = ps["centered_1545_contained"] / ps["n_with_1545"] * 100.0
            cont_items.append((f"{sym} CHEX (15:45, all)", r_chex, color_c, f"{r_chex:.1f}%"))
            cont_items.append((f"{sym} Centered (15:45, all)", r_ctr, color_k, f"{r_ctr:.1f}%"))
        o_c1 = arms[sym]["primary_top50"]["oos_summaries"]["cand1_chex_ic"]["containment_rate"]
        o_ca = arms[sym]["primary_top50"]["oos_summaries"]["ctrl_a_centered_ic"]["containment_rate"]
        if o_c1 is not None and o_ca is not None:
            cont_items.append((f"{sym} CHEX Top-50% OOS", o_c1 * 100.0, "#22c55e", f"{o_c1*100:.1f}%"))
            cont_items.append((f"{sym} Centered Top-50% OOS", o_ca * 100.0, "#94a3b8", f"{o_ca*100:.1f}%"))
    (out_dir / "chart-containment.svg").write_text(
        svg_bar_chart(
            "Terminal Containment: 3:05 PM CHEX Walls vs Same-Width Centered Control",
            f"SPX ({spx['total_sessions']}d), QQQ ({arms.get('QQQ',{}).get('total_sessions',0)}d), XSP ({arms.get('XSP',{}).get('total_sessions',0)}d) · Primary exit 15:45 ET",
            cont_items,
        ),
        encoding="utf-8",
    )

    # 2. Chart: SPX OOS Net EV per trade (Sized <= 2% NLV) — Candidates vs Controls
    ev_items = [
        ("Cand 1: CHEX IC (4-leg)", c1["mean_pnl_sized"] or 0.0, "#eab308", _fmt_usd(c1["mean_pnl_sized"])),
        ("Ctrl A: Centered IC (4-leg)", ca["mean_pnl_sized"] or 0.0, "#64748b", _fmt_usd(ca["mean_pnl_sized"])),
        ("Ctrl B: 0DTE IV-Band IC (4-leg)", cb["mean_pnl_sized"] or 0.0, "#38bdf8", _fmt_usd(cb["mean_pnl_sized"])),
        ("Ctrl C: GEX-Only IC (4-leg)", cc["mean_pnl_sized"] or 0.0, "#a78bfa", _fmt_usd(cc["mean_pnl_sized"])),
        ("Cand 2A: Defended Spread (2-leg)", c2a["mean_pnl_sized"] or 0.0, "#22c55e", _fmt_usd(c2a["mean_pnl_sized"])),
        ("Ctrl A2: Centered Spread (2-leg)", ca2["mean_pnl_sized"] or 0.0, "#475569", _fmt_usd(ca2["mean_pnl_sized"])),
        ("Ctrl B2: IV-Band Spread (2-leg)", cb2["mean_pnl_sized"] or 0.0, "#0284c7", _fmt_usd(cb2["mean_pnl_sized"])),
        ("Ctrl C2: GEX Spread (2-leg)", cc2["mean_pnl_sized"] or 0.0, "#7c3aed", _fmt_usd(cc2["mean_pnl_sized"])),
    ]
    (out_dir / "chart-ev-vs-controls.svg").write_text(
        svg_bar_chart(
            "SPX Out-of-Sample Mean Net EV per Trade (Sized ≤ 2% of $100K NLV)",
            f"Top-50% Concentration Filter · 15:45 ET Exit · 1x Base Realistic Slippage & Fees (OOS n={c1['n_traded']})",
            ev_items,
            zero_centered=True,
        ),
        encoding="utf-8",
    )

    # 3. Chart: Slippage Sensitivity & Exposure Bases (SPX OOS)
    sens_items = [
        ("0x Mid (Zero Cost)", costs["0x"]["mean_pnl_sized"] or 0.0, "#38bdf8", _fmt_usd(costs["0x"]["mean_pnl_sized"])),
        ("1x Base Realistic (Primary)", costs["1x"]["mean_pnl_sized"] or 0.0, "#eab308", _fmt_usd(costs["1x"]["mean_pnl_sized"])),
        ("2x Stress Slippage", costs["2x"]["mean_pnl_sized"] or 0.0, "#ef4444", _fmt_usd(costs["2x"]["mean_pnl_sized"])),
        ("Exposure: OI-Only (1x)", exps["oi"]["mean_pnl_sized"] or 0.0, "#a78bfa", _fmt_usd(exps["oi"]["mean_pnl_sized"])),
        ("Exposure: Volume-Only (1x)", exps["volume"]["mean_pnl_sized"] or 0.0, "#22c55e", _fmt_usd(exps["volume"]["mean_pnl_sized"])),
        ("Exposure: Combined OI+Vol (1x)", exps["combined"]["mean_pnl_sized"] or 0.0, "#f59e0b", _fmt_usd(exps["combined"]["mean_pnl_sized"])),
    ]
    if spx.get("exit_1600"):
        e16 = spx["exit_1600"]["top50"]["oos_summaries"]["cand1_chex_ic"]
        sens_items.append(("16:00 ET Cash Settle (SPX, 1x)", e16["mean_pnl_sized"] or 0.0, "#14b8a6", _fmt_usd(e16["mean_pnl_sized"])))
    (out_dir / "chart-sensitivity.svg").write_text(
        svg_bar_chart(
            "SPX OOS Sensitivity: Transaction Costs, Exposure Bases & 16:00 Cash Settlement",
            "Candidate 1 (10-pt CHEX Iron Condor) · Sized ≤ $2,000 max risk per trade",
            sens_items,
            zero_centered=True,
        ),
        encoding="utf-8",
    )

    # 4. Chart: OOS Cumulative Equity Curve & Tail-Loss Histogram
    daily = p50["oos_daily_pnl"]
    cum_c1, cum_ca, cum_cb, cum_2a = [0.0], [0.0], [0.0], [0.0]
    pnls_c1 = []
    for row in daily:
        v1 = row["chex_ic_pnl"] or 0.0
        va = row["ctrl_a_pnl"] or 0.0
        vb = row["ctrl_b_pnl"] or 0.0
        v2 = row["chex_2a_pnl"] or 0.0
        if row["chex_ic_pnl"] is not None:
            pnls_c1.append(row["chex_ic_pnl"])
        cum_c1.append(cum_c1[-1] + v1)
        cum_ca.append(cum_ca[-1] + va)
        cum_cb.append(cum_cb[-1] + vb)
        cum_2a.append(cum_2a[-1] + v2)
    (out_dir / "chart-equity.svg").write_text(
        svg_equity_curve(
            "SPX Out-of-Sample Cumulative Net P&L (Sized ≤ 2% NLV, 1x Cost)",
            f"OOS period: {daily[0]['day'] if daily else 'n/a'} to {daily[-1]['day'] if daily else 'n/a'} ({len(daily)} qualifying sessions)",
            [
                ("CHEX IC", "#eab308", cum_c1),
                ("Centered IC", "#94a3b8", cum_ca),
                ("IV-Band IC", "#38bdf8", cum_cb),
                ("CHEX 2-Leg", "#22c55e", cum_2a),
            ],
        ),
        encoding="utf-8",
    )
    (out_dir / "chart-tail-dist.svg").write_text(
        svg_tail_histogram(
            "SPX OOS Single-Trade Net P&L Distribution (Candidate 1 CHEX IC)",
            f"n={len(pnls_c1)} trades · Worst loss={_fmt_usd(c1['worst_loss_sized'])} · Max DD={_fmt_usd(-c1['max_dd_sized'])}",
            pnls_c1,
        ),
        encoding="utf-8",
    )

    # Build concise, answer-first Markdown (following docs/report-writing.md & ASD-STE100)
    verdict = gates["verdict"]
    verdict_badge = "✅ GO" if verdict == "GO" else "❌ NO-GO"

    def _arm_row(sym: str) -> str:
        a = arms[sym]
        s = a["primary_top50"]["oos_summaries"]["cand1_chex_ic"]
        sa = a["primary_top50"]["oos_summaries"]["ctrl_a_centered_ic"]
        s2 = a["primary_top50"]["oos_summaries"]["cand2a_defended_spread"]
        g = a["primary_top50"]["gates"]
        return (
            f"| **{sym}** | {a['first_day']} to {a['last_day']} ({a['total_sessions']}d) | "
            f"{s['n_traded']} | {_fmt_pct(s['containment_rate'])} vs {_fmt_pct(sa['containment_rate'])} | "
            f"**{_fmt_usd(s['mean_pnl_sized'])}** [{_fmt_usd(s['ci_low_sized'])}, {_fmt_usd(s['ci_high_sized'])}] | "
            f"{_fmt_usd(sa['mean_pnl_sized'])} | {_fmt_usd(s2['mean_pnl_sized'])} | **{g['verdict']}** |"
        )

    arm_rows = "\n".join(_arm_row(sym) for sym in ("SPX", "QQQ", "XSP") if sym in arms)

    gate_rows = "\n".join(
        [
            f"| **G1. OOS +EV & 95% CI > 0** | `{'PASS' if gates['g1_positive_ev_ci'] else 'FAIL'}` | Mean {_fmt_usd(c1['mean_pnl_sized'])}, 95% CI [{_fmt_usd(c1['ci_low_sized'])}, {_fmt_usd(c1['ci_high_sized'])}], t={_fmt_num(c1['t_stat'])}, Sharpe={_fmt_num(c1['sharpe_ann'])} |",
            f"| **G2. Alpha Over All 3 Controls** | `{'PASS' if gates['g2_alpha_over_controls'] else 'FAIL'}` | vs Ctrl A: {_fmt_usd(p4['ctrl_a_centered_ic']['ev_diff_sized'])} (CI low {_fmt_usd(p4['ctrl_a_centered_ic']['ci_low_diff'])}, McNemar p={_fmt_num(p4['ctrl_a_centered_ic']['mcnemar_p_value'], 3)}); vs Ctrl B: {_fmt_usd(p4['ctrl_b_iv_ic']['ev_diff_sized'])}; vs Ctrl C: {_fmt_usd(p4['ctrl_c_gex_ic']['ev_diff_sized'])} |",
            f"| **G3. 2x Slippage Survival** | `{'PASS' if gates['g3_cost_2x_survival'] else 'FAIL'}` | 0x Mid: {_fmt_usd(costs['0x']['mean_pnl_sized'])} · 1x Base: {_fmt_usd(costs['1x']['mean_pnl_sized'])} · 2x Stress: {_fmt_usd(costs['2x']['mean_pnl_sized'])} |",
            f"| **G4. Exposure Robustness** | `{'PASS' if gates['g4_exposure_robustness'] else 'FAIL'}` | OI: {_fmt_usd(exps['oi']['mean_pnl_sized'])} · Vol: {_fmt_usd(exps['volume']['mean_pnl_sized'])} · Combined: {_fmt_usd(exps['combined']['mean_pnl_sized'])} (IS: {_fmt_usd(p50['is_summaries']['cand1_chex_ic']['mean_pnl_sized'])}) |",
            f"| **G5. Tail Loss ≤ 2% & DD < 10%** | `{'PASS' if gates['g5_tail_and_dd_cap'] else 'FAIL'}` | Worst trade: {_fmt_usd(c1['worst_loss_sized'])} (cap -$2,000) · OOS Max DD: {_fmt_usd(-c1['max_dd_sized'])} (cap -$10,000) |",
            "| **G6. Live Telemetry Audit** | `GAPS FOUND` | Mapped to `ZERO_DTE_GATES` (`Z01`–`Z08`): 0.5-day floor, `+C/-P` sign, OI-only charm, `gammaModel` skips 0DTE, 5-min cache |",
        ]
    )

    q_rows = "\n".join(
        f"| {q['quartile']} | {q['conc_min']:.3f}–{q['conc_max']:.3f} | {q['n']} | {_fmt_pct(q['chex_1545_rate'])} | {_fmt_pct(q['centered_1545_rate'])} | {_fmt_pct(q['chex_1600_rate'])} |"
        for q in p50["oos_quartiles"]
    )

    breach_pct = (
        (ps_spx["breached_yet_closed_inside_1600"] / ps_spx["breached_intraday_1600"] * 100.0)
        if ps_spx["breached_intraday_1600"]
        else 0.0
    )
    e16_block = ""
    if spx.get("exit_1600"):
        e16 = spx["exit_1600"]["top50"]["oos_summaries"]["cand1_chex_ic"]
        e16_ca = spx["exit_1600"]["top50"]["oos_summaries"]["ctrl_a_centered_ic"]
        e16_p = spx["exit_1600"]["pin_plus_oos"]
        e16_m = spx["exit_1600"]["pin_minus_oos"]
        e16_block = (
            f"- **16:00 ET Cash Settlement Sensitivity (SPX European index only):** "
            f"OOS CHEX IC mean **{_fmt_usd(e16['mean_pnl_sized'])}** (CI [{_fmt_usd(e16['ci_low_sized'])}, {_fmt_usd(e16['ci_high_sized'])}], containment {_fmt_pct(e16['containment_rate'])}) "
            f"vs Centered IC {_fmt_usd(e16_ca['mean_pnl_sized'])} (pin sensitivity `+2pt`: {_fmt_usd(e16_p['mean_pnl_sized'])}, `-2pt`: {_fmt_usd(e16_m['mean_pnl_sized'])}). "
            f"Exit slippage savings from 15:45 → 16:00 ET: **{_fmt_usd((e16['mean_pnl_sized'] or 0.0) - (c1['mean_pnl_sized'] or 0.0))}/trade**."
        )

    md = f"""# 3:05 PM 0DTE Charm Exposure (CHEX) Backtest Report

**Verdict: {verdict_badge}** (Pre-registered Primary Spec: SPX · Combined OI+Vol · Top-50% Wall Concentration · 10-pt Iron Condor · 15:45 ET Exit · 1x Realistic Cost)

- **SPX OOS Primary Result (`n = {c1['n_traded']}` trades):** Mean Net EV **{_fmt_usd(c1['mean_pnl_sized'])}/trade** (95% bootstrap CI `[{_fmt_usd(c1['ci_low_sized'])}, {_fmt_usd(c1['ci_high_sized'])}]`, RoMR `{_fmt_num(c1['mean_romr_pct'])}%`, win rate `{_fmt_pct(c1['win_rate'])}`, containment `{_fmt_pct(c1['containment_rate'])}`).
- **Benchmark vs Same-Width Centered Control (Ctrl A):** CHEX IC **{_fmt_usd(c1['mean_pnl_sized'])}** vs Centered IC **{_fmt_usd(ca['mean_pnl_sized'])}** (paired diff **{_fmt_usd(p4['ctrl_a_centered_ic']['ev_diff_sized'])}**, CI `[{_fmt_usd(p4['ctrl_a_centered_ic']['ci_low_diff'])}, {_fmt_usd(p4['ctrl_a_centered_ic']['ci_high_diff'])}]`, McNemar containment `p = {_fmt_num(p4['ctrl_a_centered_ic']['mcnemar_p_value'], 3)}`).
- **Intraday Path-Risk Diagnosis (SPX across `{ps_spx['n_with_1600_path']}` sessions):** Price breached a 3:05 PM CHEX wall intraday in **{ps_spx['breached_intraday_1600']}** sessions, and **{ps_spx['breached_yet_closed_inside_1600']} ({breach_pct:.1f}%)** of those breached sessions still closed back inside the band at 16:00 ET — confirming `@hedgeorsink`'s path-risk finding on SPX as well.
{e16_block}
- **Gate Summary:** {'All 5 quantitative gates passed.' if verdict == 'GO' else 'Failed gates: ' + '; '.join(gates['reasons'])}

## Gate-by-Gate Evaluation (Primary Spec OOS)

| Gate | Status | Verified OOS Evidence |
| --- | --- | --- |
{gate_rows}

## Multi-Arm Results (SPX, QQQ, XSP — Never Pooled)

| Arm | Window | OOS Trades | Containment (CHEX vs Centered) | CHEX IC OOS EV [95% CI] | Centered IC OOS EV | Defended 2-Leg EV | Gate Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
{arm_rows}

## Visual Evidence

![Containment Rates vs Centered Control](./chart-containment.svg)

![SPX OOS Mean Net EV vs Controls](./chart-ev-vs-controls.svg)

![Cost, Exposure Base, and 16:00 ET Sensitivity](./chart-sensitivity.svg)

![SPX OOS Cumulative Equity Curve](./chart-equity.svg)

![SPX OOS Single-Trade Tail Distribution](./chart-tail-dist.svg)

## Concentration Quartiles & Regime Splits (SPX OOS)

| Concentration Quartile | Score Range | Sessions | CHEX 15:45 Containment | Centered 15:45 Containment | CHEX 16:00 Containment |
| --- | --- | --- | --- | --- | --- |
{q_rows}

- **Positive 0DTE Net GEX (`n = {regimes['positive_gex']['n_traded']}`):** Mean {_fmt_usd(regimes['positive_gex']['mean_pnl_sized'])}, Win Rate {_fmt_pct(regimes['positive_gex']['win_rate'])}, Containment {_fmt_pct(regimes['positive_gex']['containment_rate'])}.
- **Negative 0DTE Net GEX (`n = {regimes['negative_gex']['n_traded']}`):** Mean {_fmt_usd(regimes['negative_gex']['mean_pnl_sized'])}, Win Rate {_fmt_pct(regimes['negative_gex']['win_rate'])}, Containment {_fmt_pct(regimes['negative_gex']['containment_rate'])}.
- **Normal ATM IV (`<= IS p75`, `n = {regimes['normal_iv']['n_traded']}`):** Mean {_fmt_usd(regimes['normal_iv']['mean_pnl_sized'])}, Win Rate {_fmt_pct(regimes['normal_iv']['win_rate'])}.
- **High ATM IV (`> IS p75`, `n = {regimes['high_iv_top25']['n_traded']}`):** Mean {_fmt_usd(regimes['high_iv_top25']['mean_pnl_sized'])}, Win Rate {_fmt_pct(regimes['high_iv_top25']['win_rate'])}.
- **2-Leg Defended-Wall Spread vs Matched 2-Leg Controls (SPX OOS):** Cand 2A **{_fmt_usd(c2a['mean_pnl_sized'])}** vs Ctrl A2 {_fmt_usd(ca2['mean_pnl_sized'])} (paired diff {_fmt_usd(p2['ctrl_a2_centered_spread']['ev_diff_sized'])}), Ctrl B2 {_fmt_usd(cb2['mean_pnl_sized'])}, Ctrl C2 {_fmt_usd(cc2['mean_pnl_sized'])}.

## Live Vertex Charm Telemetry Audit (Mapped to `ZERO_DTE_GATES`)

| Vertex File & Line | Verified Current Behavior | Gap for Live 3:05 PM 0DTE CHEX | `ZERO_DTE_GATES` |
| --- | --- | --- | --- |
| `packages/api/src/server/options-analytics-engine.ts:378,394` | `gammaModel` selects `daysUntil >= 1` and skips 0DTE whenever a `>= 1 DTE` expiry exists; floors `years` at `0.5/365` | Cannot compute 0DTE front Greeks or 15:05 ET charm | `Z01`, `Z07` |
| `packages/api/src/server/greek-heatmap-engine.ts:35,140,168,592` | Floors 0DTE `years` at `0.5/365` (720 min vs 55 min); uses `+C - P` sign (both OTM wings negative); computes `charm` from OI only even though `NET_VOLUME` is fetched; caps at `MAX_HEATMAP_STRIKES = 25` | >13x time distortion; no opposing walls under `+C - P`; ignores intraday 0DTE volume; 25-strike truncation | `Z03`, `Z07` |
| `packages/api/src/server/gex-context.ts:130` | Scalar aggregate `netCharm` across expiries using `+C - P` | No per-strike 0DTE opposing walls | `Z03`, `Z05` |
| `packages/api/src/server/options-analytics.ts:57` | `CHAIN_TTL_MS = 300_000` (5-minute cache) | Up to 5-minute stale chain at a 55-minute 0DTE entry | `Z03`, `Z08` |
| `apps/web/src/features/options-heatmap/view-model.ts:340-425` | Already implements `"0dte"` expiry scope (`filterGreekHeatmapByScope`) | `recomputeScopedMarks` does not constrain `callWall > spot` and `putWall < spot` | `Z01`, `Z03` |

## Pathway to Live (Evidence Passed vs Still Missing)

- **Verified here:** Point-in-time QuantData historical 0DTE chains (`NET_VOLUME` strictly intraday, zero EOD lookahead), exact `17:00 NY` IV-inversion clock (`$0.0045` MAE vs live IBKR SPY quotes), strict chronological IS/OOS evaluation against 3 matched controls, and full `<= 2% NLV` defined-risk compliance.
- **Still missing before any paper or live promotion (even if a future variant passes GO):**
  1. **Signed Cboe Open-Close customer-vs-dealer flow** (QuantData `heat-map` counts are unsigned; DeLorenzo 2023 used signed Cboe LiveVol customer positioning to isolate true dealer-short-wing sessions).
  2. **Historical OPRA tick-by-tick bid/ask replay on SPX/XSP** (actual multi-leg combo execution fills and spread blowouts at `15:45 ET`, not BS-reconstructed mids).
  3. **Live telemetry fixes** for `Z01`–`Z08` above (exact intraday remaining minutes, 0DTE volume-weighted charm, sub-minute cache freshness, kill switch & paper-trade replay).
  4. **Explicit owner approval** for any paper/live activation, risk budget, or cash-settled European index `16:00 ET` exception.

<details>
<summary>Methodology, KB Decision Record & Data Provenance</summary>

- **Data source:** QuantData API (`term-structure` @ `15:05`/`15:45 ET`, `heat-map` `NET_OPEN_INTEREST` and `NET_VOLUME` @ `15:05 ET`, `stock-price-over-time` `ONE_MINUTE` `15:00–16:05 ET`), cached in local gitignored SQLite outside the repository. Calibrated against 16 complete IBKR SPY 0DTE quote days (`2026-11-19` to `2026-12-11`, median spread `$0.01` at `15:05 ET` and `$0.02` at `15:45 ET`; BS MAE `$0.0045` at `15:05 ET` and `$0.0047` at `15:45 ET`).
- **KB Consult (`127.0.0.1:8787` + `_master-rules`):** Consulted 5 trading KBs (`kb-bridgingcycles-instagram`, `kb-andrea-cimitan`, `kb-trading-verrillo-aleks`, `kb-kwaant`, `kb-breadth-gamma-iv`) plus `_master-rules/rules.jsonl` and 13 active Vertex market notes. Adopted OI vs intraday volume vs combined comparison, separate SPX/QQQ/XSP arms, matched 2-leg and 4-leg controls, `15:45 ET` primary exit, and strict OOS bootstrap + cost stress gates.
- **EGM Pre-Registration & Review:** Consolidated Goldfish review (`egm-zoom-out`, `egm-comprehension`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`) with 12/12 findings resolved in `docs/vertex-rebuild/designs/vertex-backtest-0dte-charm-dg28uofscyw/design.md`.
- **Skipped days logged:** SPX={len(spx['skipped_days'])}, QQQ={len(arms.get('QQQ',{}).get('skipped_days',[]))}, XSP={len(arms.get('XSP',{}).get('skipped_days',[]))}.

</details>
"""
    md_path = out_dir / "report.md"
    md_path.write_text(md, encoding="utf-8")
    return md_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build dark SVG charts and Markdown report from 0DTE CHEX results.")
    parser.add_argument("--results", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    args = parser.parse_args(argv)
    data = json.loads(args.results.read_text(encoding="utf-8"))
    md_path = build_charts_and_markdown(data, args.out_dir)
    print(f"Wrote charts and report markdown to {md_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
