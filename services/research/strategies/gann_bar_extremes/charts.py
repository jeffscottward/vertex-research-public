"""Dark-mode SVG visual charts and mobile-friendly HTML report builder (pure stdlib).

Generates crisp vector charts in Vertex's dark gray/gold/white visual identity (`#0b0f17`
canvas, `#151b26` card surface, `#eab308` gold, `#22c55e` emerald, `#f43f5e` rose,
`#38bdf8` sky) with zero external plotting dependencies.
"""

from __future__ import annotations

import html
from collections.abc import Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class TickerBarDatum:
    """One market's three directional values for grouped bar visualization."""

    symbol: str
    short_val: float
    long_val: float
    combined_val: float


@dataclass(frozen=True)
class IsOosDatum:
    """In-sample vs out-of-sample metric pair for one market."""

    symbol: str
    is_val: float
    oos_val: float


@dataclass(frozen=True)
class StressPoint:
    """One point on a cost/delay stress curve."""

    label: str
    futures_long_sharpe: float
    futures_combined_sharpe: float
    etf_long_sharpe: float


@dataclass(frozen=True)
class OptionsBarDatum:
    """Underlying ETF vs defined-risk options structures for one market."""

    symbol: str
    underlying_sharpe: float
    long_option_sharpe: float
    debit_spread_sharpe: float


def _esc(text: str) -> str:
    return html.escape(text, quote=True)


def render_expectancy_by_ticker_svg(
    data: Sequence[TickerBarDatum],
    *,
    title: str = "Net Expectancy (R) by Core 7 Market — Short vs Long vs Combined",
    subtitle: str = "Daily bars, fixed 1:3 RR, causal next-bar open, 2 bps/side friction",
) -> str:
    """Grouped vertical bar chart showing Short / Long / Combined expectancy across Core 7."""
    w, h = 860, 390
    pad_l, pad_r, pad_t, pad_b = 64, 28, 74, 62
    plot_w = w - pad_l - pad_r
    plot_h = h - pad_t - pad_b

    all_vals = [v for d in data for v in (d.short_val, d.long_val, d.combined_val)] + [0.0]
    vmin = min(-0.30, min(all_vals) * 1.15)
    vmax = max(0.30, max(all_vals) * 1.15)
    span = max(1e-6, vmax - vmin)

    def y_of(val: float) -> float:
        return pad_t + (vmax - val) / span * plot_h

    y_zero = y_of(0.0)
    parts: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-label="{_esc(title)}">',
        f'<rect width="{w}" height="{h}" rx="12" fill="#0d1117" stroke="#263042"/>',
        f'<text x="{pad_l}" y="30" fill="#f8fafc" font-family="Manrope,system-ui,sans-serif" font-size="16" font-weight="700">{_esc(title)}</text>',
        f'<text x="{pad_l}" y="50" fill="#94a3b8" font-family="Public Sans,system-ui,sans-serif" font-size="12">{_esc(subtitle)}</text>',
        # Legend
        f'<rect x="{w - 295}" y="20" width="11" height="11" rx="2" fill="#f43f5e"/>',
        f'<text x="{w - 278}" y="30" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="11">Short</text>',
        f'<rect x="{w - 220}" y="20" width="11" height="11" rx="2" fill="#22c55e"/>',
        f'<text x="{w - 203}" y="30" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="11">Long</text>',
        f'<rect x="{w - 150}" y="20" width="11" height="11" rx="2" fill="#eab308"/>',
        f'<text x="{w - 133}" y="30" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="11">Combined</text>',
    ]

    # Horizontal gridlines
    ticks = 6
    for i in range(ticks + 1):
        tv = vmin + (span * i / ticks)
        yy = y_of(tv)
        parts.append(
            f'<line x1="{pad_l}" y1="{yy:.1f}" x2="{w - pad_r}" y2="{yy:.1f}" stroke="#1e293b" stroke-dasharray="3,4"/>'
        )
        parts.append(
            f'<text x="{pad_l - 8}" y="{yy + 4:.1f}" text-anchor="end" fill="#64748b" font-family="ui-monospace,monospace" font-size="11">{tv:+.2f}R</text>'
        )

    parts.append(
        f'<line x1="{pad_l}" y1="{y_zero:.1f}" x2="{w - pad_r}" y2="{y_zero:.1f}" stroke="#475569" stroke-width="1.5"/>'
    )

    n = max(1, len(data))
    group_w = plot_w / n
    bar_w = min(22.0, group_w * 0.23)
    gap = 4.0

    for idx, d in enumerate(data):
        cx = pad_l + group_w * (idx + 0.5)
        series = [
            (d.short_val, "#f43f5e", -bar_w - gap),
            (d.long_val, "#22c55e", 0.0),
            (d.combined_val, "#eab308", bar_w + gap),
        ]
        for val, color, dx in series:
            bx = cx + dx - bar_w / 2.0
            yv = y_of(val)
            top = min(yv, y_zero)
            bh = max(1.5, abs(y_zero - yv))
            parts.append(
                f'<rect x="{bx:.1f}" y="{top:.1f}" width="{bar_w:.1f}" height="{bh:.1f}" rx="3" fill="{color}" fill-opacity="0.9"/>'
            )
            lbl_y = top - 5.0 if val >= 0.0 else top + bh + 12.0
            parts.append(
                f'<text x="{bx + bar_w / 2.0:.1f}" y="{lbl_y:.1f}" text-anchor="middle" fill="#cbd5e1" font-family="ui-monospace,monospace" font-size="9.5">{val:+.2f}</text>'
            )
        parts.append(
            f'<text x="{cx:.1f}" y="{h - 24}" text-anchor="middle" fill="#e2e8f0" font-family="Manrope,system-ui,sans-serif" font-size="12" font-weight="600">{_esc(d.symbol)}</text>'
        )

    parts.append("</svg>")
    return "\n".join(parts)


def render_is_vs_oos_svg(
    data: Sequence[IsOosDatum],
    *,
    title: str = "In-Sample (60%) vs Out-of-Sample (40%) Annualized Sharpe",
    subtitle: str = "Chronological split with zero tuning overlap — Gann Fixed 3R Combined vs Long-only",
) -> str:
    """Dumbbell / grouped comparison chart of IS vs OOS Sharpe across Core 7."""
    w, h = 860, 360
    pad_l, pad_r, pad_t, pad_b = 76, 36, 70, 52
    plot_w = w - pad_l - pad_r
    plot_h = h - pad_t - pad_b

    all_vals = [v for d in data for v in (d.is_val, d.oos_val)] + [0.0, 0.5]
    vmin = min(-0.8, min(all_vals) - 0.15)
    vmax = max(0.8, max(all_vals) + 0.15)
    span = max(1e-6, vmax - vmin)

    def x_of(val: float) -> float:
        return pad_l + (val - vmin) / span * plot_w

    x_zero = x_of(0.0)
    x_gate = x_of(0.50)

    parts: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-label="{_esc(title)}">',
        f'<rect width="{w}" height="{h}" rx="12" fill="#0d1117" stroke="#263042"/>',
        f'<text x="24" y="30" fill="#f8fafc" font-family="Manrope,system-ui,sans-serif" font-size="16" font-weight="700">{_esc(title)}</text>',
        f'<text x="24" y="50" fill="#94a3b8" font-family="Public Sans,system-ui,sans-serif" font-size="12">{_esc(subtitle)}</text>',
        f'<circle cx="{w - 230}" cy="26" r="5" fill="#38bdf8"/>',
        f'<text x="{w - 218}" y="30" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="11">In-Sample</text>',
        f'<circle cx="{w - 132}" cy="26" r="5" fill="#eab308"/>',
        f'<text x="{w - 120}" y="30" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="11">Out-of-Sample</text>',
    ]

    # Gate zone shading (Sharpe >= 0.50)
    if x_gate < w - pad_r:
        parts.append(
            f'<rect x="{x_gate:.1f}" y="{pad_t}" width="{w - pad_r - x_gate:.1f}" height="{plot_h}" fill="#22c55e" fill-opacity="0.06"/>'
        )
        parts.append(
            f'<line x1="{x_gate:.1f}" y1="{pad_t}" x2="{x_gate:.1f}" y2="{pad_t + plot_h}" stroke="#22c55e" stroke-dasharray="4,4" stroke-opacity="0.65"/>'
        )
        parts.append(
            f'<text x="{x_gate + 6:.1f}" y="{pad_t + 14}" fill="#4ade80" font-family="ui-monospace,monospace" font-size="10">Vertex OOS Gate (0.50)</text>'
        )

    parts.append(
        f'<line x1="{x_zero:.1f}" y1="{pad_t}" x2="{x_zero:.1f}" y2="{pad_t + plot_h}" stroke="#475569" stroke-width="1.5"/>'
    )

    n = max(1, len(data))
    row_h = plot_h / n
    for i, d in enumerate(data):
        cy = pad_t + row_h * (i + 0.5)
        xis = x_of(d.is_val)
        xoos = x_of(d.oos_val)
        stroke_col = "#22c55e" if d.oos_val >= d.is_val else "#f43f5e"
        parts.append(
            f'<line x1="{pad_l}" y1="{cy:.1f}" x2="{w - pad_r}" y2="{cy:.1f}" stroke="#1e293b" stroke-width="1"/>'
        )
        parts.append(
            f'<line x1="{xis:.1f}" y1="{cy:.1f}" x2="{xoos:.1f}" y2="{cy:.1f}" stroke="{stroke_col}" stroke-width="3" stroke-opacity="0.8"/>'
        )
        parts.append(
            f'<circle cx="{xis:.1f}" cy="{cy:.1f}" r="6" fill="#38bdf8" stroke="#0d1117" stroke-width="1.5"/>'
        )
        parts.append(
            f'<circle cx="{xoos:.1f}" cy="{cy:.1f}" r="6" fill="#eab308" stroke="#0d1117" stroke-width="1.5"/>'
        )
        parts.append(
            f'<text x="{pad_l - 12}" y="{cy + 4:.1f}" text-anchor="end" fill="#e2e8f0" font-family="Manrope,system-ui,sans-serif" font-size="12" font-weight="600">{_esc(d.symbol)}</text>'
        )
        lbl_x = max(xis, xoos) + 12.0
        parts.append(
            f'<text x="{min(lbl_x, w - pad_r - 92):.1f}" y="{cy + 4:.1f}" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="10">IS {d.is_val:+.2f} -> OOS {d.oos_val:+.2f}</text>'
        )

    # X axis labels
    for tick in (-0.8, -0.4, 0.0, 0.4, 0.8):
        if vmin <= tick <= vmax:
            xx = x_of(tick)
            parts.append(
                f'<text x="{xx:.1f}" y="{h - 18}" text-anchor="middle" fill="#64748b" font-family="ui-monospace,monospace" font-size="11">{tick:+.1f}</text>'
            )

    parts.append("</svg>")
    return "\n".join(parts)


def render_stress_and_options_svg(
    stress: Sequence[StressPoint],
    options: Sequence[OptionsBarDatum],
) -> str:
    """Dual-panel dark SVG: (Left) Cost/Delay Stress Curve, (Right) Options-Twin Sharpe Drag."""
    w, h = 880, 370
    parts: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-label="Cost stress and options-twin drag">',
        f'<rect width="{w}" height="{h}" rx="12" fill="#0d1117" stroke="#263042"/>',
        '<text x="24" y="30" fill="#f8fafc" font-family="Manrope,system-ui,sans-serif" font-size="15" font-weight="700">Cost / Delay Stress Sensitivity</text>',
        '<text x="24" y="48" fill="#94a3b8" font-family="Public Sans,system-ui,sans-serif" font-size="11">Mean Core 7 Sharpe across friction multiples &amp; +1-bar delay</text>',
        '<text x="464" y="30" fill="#f8fafc" font-family="Manrope,system-ui,sans-serif" font-size="15" font-weight="700">Defined-Risk Options-Twin Drag (Long 3R)</text>',
        '<text x="464" y="48" fill="#94a3b8" font-family="Public Sans,system-ui,sans-serif" font-size="11">ETF Underlying vs 60d Long Option vs 50/25d Debit Spread</text>',
        '<line x1="442" y1="20" x2="442" y2="350" stroke="#1e293b" stroke-width="1"/>',
    ]

    # Left panel: stress line chart
    lx, ly, lw, lh = 56, 76, 360, 232
    s_vals = [
        v
        for p in stress
        for v in (p.futures_long_sharpe, p.futures_combined_sharpe, p.etf_long_sharpe)
    ] + [0.0]
    smin = min(-0.4, min(s_vals) - 0.1)
    smax = max(0.5, max(s_vals) + 0.1)
    sspan = max(1e-6, smax - smin)

    def sy(val: float) -> float:
        return ly + (smax - val) / sspan * lh

    y0 = sy(0.0)
    parts.append(
        f'<line x1="{lx}" y1="{y0:.1f}" x2="{lx + lw}" y2="{y0:.1f}" stroke="#475569" stroke-width="1.2" stroke-dasharray="3,3"/>'
    )
    parts.append(
        f'<text x="{lx - 6}" y="{y0 + 4:.1f}" text-anchor="end" fill="#64748b" font-family="ui-monospace,monospace" font-size="10">0.0</text>'
    )

    ns = max(1, len(stress))
    xs = [lx + (lw * i / max(1, ns - 1)) for i in range(ns)]

    for color, key, label, ly_off in [
        ("#22c55e", lambda p: p.futures_long_sharpe, "Fut Long", 0),
        ("#38bdf8", lambda p: p.etf_long_sharpe, "ETF Long", 1),
        ("#eab308", lambda p: p.futures_combined_sharpe, "Fut Comb", 2),
    ]:
        pts = " ".join(f"{xs[i]:.1f},{sy(key(stress[i])):.1f}" for i in range(ns))
        parts.append(
            f'<polyline fill="none" stroke="{color}" stroke-width="2.4" points="{pts}"/>'
        )
        for i in range(ns):
            px, py = xs[i], sy(key(stress[i]))
            parts.append(f'<circle cx="{px:.1f}" cy="{py:.1f}" r="3.5" fill="{color}"/>')
        lx_leg = lx + ly_off * 112
        parts.append(
            f'<rect x="{lx_leg}" y="338" width="10" height="10" rx="2" fill="{color}"/>'
        )
        parts.append(
            f'<text x="{lx_leg + 15}" y="347" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="11">{label}</text>'
        )

    for i, p in enumerate(stress):
        parts.append(
            f'<text x="{xs[i]:.1f}" y="{ly + lh + 18}" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="10">{_esc(p.label)}</text>'
        )

    # Right panel: Options-twin grouped bars
    rx, ry, rw, rh = 492, 76, 364, 232
    o_vals = [
        v
        for o in options
        for v in (o.underlying_sharpe, o.long_option_sharpe, o.debit_spread_sharpe)
    ] + [0.0]
    omin = min(-1.0, min(o_vals) - 0.15)
    omax = max(0.6, max(o_vals) + 0.15)
    ospan = max(1e-6, omax - omin)

    def oy(val: float) -> float:
        return ry + (omax - val) / ospan * rh

    oy0 = oy(0.0)
    parts.append(
        f'<line x1="{rx}" y1="{oy0:.1f}" x2="{rx + rw}" y2="{oy0:.1f}" stroke="#475569" stroke-width="1.2"/>'
    )
    parts.append(
        f'<text x="{rx - 6}" y="{oy0 + 4:.1f}" text-anchor="end" fill="#64748b" font-family="ui-monospace,monospace" font-size="10">0.0</text>'
    )

    no = max(1, len(options))
    gw = rw / no
    bw = min(13.0, gw * 0.26)
    for i, o in enumerate(options):
        cx = rx + gw * (i + 0.5)
        for val, col, dx in [
            (o.underlying_sharpe, "#38bdf8", -bw - 2),
            (o.long_option_sharpe, "#eab308", 0.0),
            (o.debit_spread_sharpe, "#f43f5e", bw + 2),
        ]:
            bx = cx + dx - bw / 2.0
            yv = oy(val)
            top = min(yv, oy0)
            bh = max(1.5, abs(oy0 - yv))
            parts.append(
                f'<rect x="{bx:.1f}" y="{top:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="2" fill="{col}" fill-opacity="0.9"/>'
            )
        parts.append(
            f'<text x="{cx:.1f}" y="{ry + rh + 18}" text-anchor="middle" fill="#e2e8f0" font-family="Manrope,system-ui,sans-serif" font-size="10.5" font-weight="600">{_esc(o.symbol)}</text>'
        )

    for idx, (col, lbl) in enumerate(
        [("#38bdf8", "ETF Spot"), ("#eab308", "60d Long Opt"), ("#f43f5e", "50/25d Spread")]
    ):
        lx_leg = rx + idx * 120
        parts.append(f'<rect x="{lx_leg}" y="338" width="10" height="10" rx="2" fill="{col}"/>')
        parts.append(
            f'<text x="{lx_leg + 15}" y="347" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="11">{lbl}</text>'
        )

    parts.append("</svg>")
    return "\n".join(parts)


def render_pr_summary_infographic_svg(
    *,
    short_sharpe: float,
    long_sharpe: float,
    combined_sharpe: float,
    intraday_combined_sharpe: float,
    options_spread_sharpe: float,
    options_long_sharpe: float,
    max_dsr: float,
    futures_ticker_bars: Sequence[TickerBarDatum],
) -> str:
    """Visual-first dark PR summary graphic: candlestick anatomy + verified Core 7 results."""
    w, h = 1040, 480
    parts: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-label="Gann Bar-Extremes Reversal Backtest Visual Summary">',
        f'<rect width="{w}" height="{h}" rx="14" fill="#0b0f17" stroke="#263042" stroke-width="1.5"/>',
        # Header banner
        '<text x="28" y="36" fill="#f8fafc" font-family="Manrope,system-ui,sans-serif" font-size="20" font-weight="800">Gann Bar-Extremes Reversal (Reel De9W58xtMNw) — Core 7 Research Audit</text>',
        '<text x="28" y="57" fill="#94a3b8" font-family="Public Sans,system-ui,sans-serif" font-size="12.5">26-Year Causal Backtest (2000–2026) · 7 Futures + 7 ETF Twins + 60m Intraday + Defined-Risk Options · Verdict: REJECT</text>',
        '<rect x="860" y="18" width="152" height="34" rx="8" fill="#4c0519" stroke="#f43f5e" stroke-width="1.5"/>',
        '<text x="936" y="40" text-anchor="middle" fill="#fda4af" font-family="Manrope,system-ui,sans-serif" font-size="14" font-weight="800">VERDICT: REJECT</text>',
        # Left visual: Candlestick setup pictogram (Short "Lowest Tick of Highest Bar")
        '<rect x="24" y="76" width="330" height="270" rx="10" fill="#111827" stroke="#1e293b"/>',
        '<text x="40" y="100" fill="#eab308" font-family="Manrope,system-ui,sans-serif" font-size="13" font-weight="700">SIGNAL ANATOMY (CAUSAL SHORT)</text>',
        # Uptrend candles rising to H_max
        '<line x1="65" y1="225" x2="65" y2="275" stroke="#22c55e" stroke-width="2"/>',
        '<rect x="57" y="236" width="16" height="28" rx="2" fill="#22c55e"/>',
        '<line x1="100" y1="190" x2="100" y2="245" stroke="#22c55e" stroke-width="2"/>',
        '<rect x="92" y="202" width="16" height="32" rx="2" fill="#22c55e"/>',
        # Highest bar H_max (gold outline)
        '<line x1="142" y1="122" x2="142" y2="198" stroke="#eab308" stroke-width="2.5"/>',
        '<rect x="132" y="138" width="20" height="44" rx="2" fill="#22c55e" stroke="#eab308" stroke-width="2"/>',
        '<text x="142" y="116" text-anchor="middle" fill="#eab308" font-family="ui-monospace,monospace" font-size="10" font-weight="700">H_max</text>',
        # Stop line above H_max
        '<line x1="125" y1="120" x2="338" y2="120" stroke="#f43f5e" stroke-width="1.4" stroke-dasharray="4,3"/>',
        '<text x="336" y="114" text-anchor="end" fill="#fda4af" font-family="ui-monospace,monospace" font-size="9.5">STOP (+5 bps)</text>',
        # Trigger level = Lowest tick of H_max
        '<line x1="125" y1="198" x2="338" y2="198" stroke="#38bdf8" stroke-width="1.6" stroke-dasharray="5,3"/>',
        '<text x="336" y="192" text-anchor="end" fill="#7dd3fc" font-family="ui-monospace,monospace" font-size="9.5">LOWEST TICK TRIGGER</text>',
        # Holding bar (wick touches but closes above)
        '<line x1="184" y1="150" x2="184" y2="206" stroke="#94a3b8" stroke-width="2"/>',
        '<rect x="176" y="162" width="16" height="24" rx="2" fill="#64748b"/>',
        '<text x="184" y="218" text-anchor="middle" fill="#64748b" font-family="ui-monospace,monospace" font-size="8.5">wick ok</text>',
        # Breakdown trigger candle (closes strictly below trigger)
        '<line x1="228" y1="168" x2="228" y2="236" stroke="#f43f5e" stroke-width="2.2"/>',
        '<rect x="219" y="176" width="18" height="48" rx="2" fill="#f43f5e"/>',
        '<text x="228" y="250" text-anchor="middle" fill="#fda4af" font-family="ui-monospace,monospace" font-size="9">CLOSE &lt;</text>',
        # Next bar open entry + drop toward TP
        '<circle cx="272" cy="226" r="5" fill="#eab308"/>',
        '<line x1="272" y1="222" x2="272" y2="306" stroke="#f43f5e" stroke-width="2.2"/>',
        '<rect x="264" y="226" width="16" height="66" rx="2" fill="#f43f5e" fill-opacity="0.85"/>',
        '<text x="308" y="230" fill="#eab308" font-family="ui-monospace,monospace" font-size="9.5">OPEN t+1</text>',
        # TP line
        '<line x1="240" y1="312" x2="338" y2="312" stroke="#22c55e" stroke-width="1.4" stroke-dasharray="4,3"/>',
        '<text x="336" y="326" text-anchor="end" fill="#4ade80" font-family="ui-monospace,monospace" font-size="9.5">TP (3R / Prior Low)</text>',
        # Right visual: Core 7 Expectancy mini-bar chart
        '<rect x="372" y="76" width="644" height="270" rx="10" fill="#111827" stroke="#1e293b"/>',
        '<text x="392" y="100" fill="#f8fafc" font-family="Manrope,system-ui,sans-serif" font-size="13" font-weight="700">CORE 7 FUTURES DAILY — NET EXPECTANCY (R) BY MARKET (FIXED 3R)</text>',
        '<rect x="820" y="88" width="10" height="10" rx="2" fill="#f43f5e"/>',
        '<text x="835" y="97" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="10.5">Short</text>',
        '<rect x="880" y="88" width="10" height="10" rx="2" fill="#22c55e"/>',
        '<text x="895" y="97" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="10.5">Long</text>',
        '<rect x="936" y="88" width="10" height="10" rx="2" fill="#eab308"/>',
        '<text x="951" y="97" fill="#cbd5e1" font-family="Public Sans,system-ui,sans-serif" font-size="10.5">Comb</text>',
    ]

    # Plot Core 7 mini bars inside [410..995, 118..315]
    px0, py0, pw, ph = 420, 122, 570, 186
    vals = [v for d in futures_ticker_bars for v in (d.short_val, d.long_val, d.combined_val)] + [
        0.0
    ]
    vmin = min(-0.30, min(vals) * 1.15)
    vmax = max(0.45, max(vals) * 1.12)
    span = max(1e-6, vmax - vmin)

    def py_of(v: float) -> float:
        return py0 + (vmax - v) / span * ph

    yz = py_of(0.0)
    parts.append(
        f'<line x1="{px0}" y1="{yz:.1f}" x2="{px0 + pw}" y2="{yz:.1f}" stroke="#475569" stroke-width="1.3"/>'
    )
    parts.append(
        f'<text x="{px0 - 6}" y="{yz + 4:.1f}" text-anchor="end" fill="#64748b" font-family="ui-monospace,monospace" font-size="10">0R</text>'
    )

    n = max(1, len(futures_ticker_bars))
    gw = pw / n
    bw = min(17.0, gw * 0.24)
    for idx, d in enumerate(futures_ticker_bars):
        cx = px0 + gw * (idx + 0.5)
        for v, col, dx in [
            (d.short_val, "#f43f5e", -bw - 3),
            (d.long_val, "#22c55e", 0.0),
            (d.combined_val, "#eab308", bw + 3),
        ]:
            bx = cx + dx - bw / 2.0
            yv = py_of(v)
            top = min(yv, yz)
            bh = max(1.5, abs(yz - yv))
            parts.append(
                f'<rect x="{bx:.1f}" y="{top:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="2.5" fill="{col}"/>'
            )
        parts.append(
            f'<text x="{cx:.1f}" y="{py0 + ph + 20}" text-anchor="middle" fill="#e2e8f0" font-family="Manrope,system-ui,sans-serif" font-size="11.5" font-weight="700">{_esc(d.symbol)}</text>'
        )

    # Bottom visual gate strip: 5 funnel gauges showing where the strategy fails
    gauges = [
        ("Daily Short", f"{short_sharpe:+.2f} Sh", "#f43f5e", "7/7 negative"),
        ("Daily Combined", f"{combined_sharpe:+.2f} Sh", "#f43f5e", "No net edge"),
        ("60m Intraday", f"{intraday_combined_sharpe:+.2f} Sh", "#f43f5e", "Drift gone -> neg"),
        ("Max DSR (All)", f"{max_dsr*100:.0f}%", "#f59e0b" if max_dsr < 0.95 else "#22c55e", "Gate >= 95%"),
        ("ETF Opt Spread", f"{options_spread_sharpe:+.2f} Sh", "#f43f5e", f"Long opt {options_long_sharpe:+.2f}"),
    ]
    gx = 24
    g_w = 188
    for idx, (label, metric, col, note) in enumerate(gauges):
        x = gx + idx * (g_w + 13)
        parts.append(
            f'<rect x="{x}" y="362" width="{g_w}" height="96" rx="10" fill="#111827" stroke="{col}" stroke-opacity="0.55"/>'
        )
        parts.append(
            f'<text x="{x + 14}" y="386" fill="#94a3b8" font-family="Public Sans,system-ui,sans-serif" font-size="11" font-weight="600">{_esc(label)}</text>'
        )
        parts.append(
            f'<text x="{x + 14}" y="422" fill="{col}" font-family="Manrope,system-ui,sans-serif" font-size="24" font-weight="800">{_esc(metric)}</text>'
        )
        parts.append(
            f'<text x="{x + 14}" y="445" fill="#64748b" font-family="ui-monospace,monospace" font-size="10.5">{_esc(note)}</text>'
        )
        if idx < len(gauges) - 1:
            ax = x + g_w + 2
            parts.append(
                f'<path d="M{ax} 410 L{ax + 9} 410 M{ax + 6} 406 L{ax + 10} 410 L{ax + 6} 414" stroke="#475569" stroke-width="1.6" fill="none"/>'
            )

    parts.append("</svg>")
    return "\n".join(parts)


def build_dark_html_report(
    *,
    title: str,
    subtitle: str,
    verdict_badge: str,
    verdict_summary_html: str,
    kpi_cards: Sequence[tuple[str, str, str]],
    svgs: Sequence[tuple[str, str]],
    sections_html: Sequence[tuple[str, str]],
) -> str:
    """Assemble a self-contained dark mobile-friendly HTML report (375px & 1440px responsive)."""
    kpi_html = "\n".join(
        f'<div class="kpi"><div class="kpi-label">{_esc(lbl)}</div>'
        f'<div class="kpi-val">{_esc(val)}</div>'
        f'<div class="kpi-sub">{_esc(sub)}</div></div>'
        for lbl, val, sub in kpi_cards
    )
    charts_html = "\n".join(
        f'<section class="card"><h2>{_esc(ctitle)}</h2><div class="svg-wrap">{svg}</div></section>'
        for ctitle, svg in svgs
    )
    body_sections = "\n".join(
        f'<section class="card"><h2>{_esc(stitle)}</h2>{sbody}</section>'
        for stitle, sbody in sections_html
    )

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>{_esc(title)}</title>
<style>
  :root {{
    --bg: #0b0f17;
    --surface: #131a26;
    --border: #243044;
    --text: #e2e8f0;
    --muted: #94a3b8;
    --gold: #eab308;
    --green: #22c55e;
    --red: #f43f5e;
    --sky: #38bdf8;
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    padding: 16px;
    background: var(--bg);
    color: var(--text);
    font-family: "Public Sans", system-ui, -apple-system, sans-serif;
    line-height: 1.55;
  }}
  main {{ max-width: 1120px; margin: 0 auto; }}
  header {{
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 20px;
    margin-bottom: 16px;
  }}
  .badge {{
    display: inline-block;
    padding: 4px 10px;
    border-radius: 999px;
    font-weight: 700;
    font-size: 12px;
    letter-spacing: 0.04em;
    background: #4c0519;
    color: #fda4af;
    border: 1px solid var(--red);
    margin-bottom: 10px;
  }}
  h1 {{
    margin: 0 0 6px 0;
    font-family: "Manrope", system-ui, sans-serif;
    font-size: clamp(20px, 3vw, 28px);
    color: #f8fafc;
  }}
  h2 {{
    margin: 0 0 12px 0;
    font-family: "Manrope", system-ui, sans-serif;
    font-size: 17px;
    color: var(--gold);
  }}
  .sub {{ color: var(--muted); font-size: 13.5px; margin: 0; }}
  .kpi-grid {{
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(165px, 1fr));
    gap: 12px;
    margin-bottom: 16px;
  }}
  .kpi {{
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 14px;
  }}
  .kpi-label {{ font-size: 11.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }}
  .kpi-val {{ font-family: "Manrope", sans-serif; font-size: 22px; font-weight: 800; color: #f8fafc; margin: 4px 0; }}
  .kpi-sub {{ font-size: 11.5px; color: var(--muted); }}
  .card {{
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 18px;
    margin-bottom: 16px;
  }}
  .svg-wrap {{ width: 100%; overflow-x: auto; }}
  .svg-wrap svg {{ width: 100%; height: auto; display: block; }}
  .table-wrap {{ width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }}
  th, td {{ padding: 8px 10px; border-bottom: 1px solid #1e293b; text-align: right; white-space: nowrap; }}
  th:first-child, td:first-child {{ text-align: left; font-weight: 600; color: #f8fafc; }}
  th {{ color: var(--muted); font-weight: 600; background: #0f1623; }}
  .pos {{ color: var(--green); font-weight: 600; }}
  .neg {{ color: var(--red); font-weight: 600; }}
  ul {{ padding-left: 18px; margin: 8px 0; }}
  li {{ margin-bottom: 6px; }}
  code {{ background: #0d1117; padding: 2px 5px; border-radius: 4px; font-size: 12px; color: var(--sky); }}
</style>
</head>
<body>
<main>
  <header>
    <div class="badge">{_esc(verdict_badge)}</div>
    <h1>{_esc(title)}</h1>
    <p class="sub">{_esc(subtitle)}</p>
    <div style="margin-top:12px;">{verdict_summary_html}</div>
  </header>
  <div class="kpi-grid">{kpi_html}</div>
  {charts_html}
  {body_sections}
</main>
</body>
</html>
"""
