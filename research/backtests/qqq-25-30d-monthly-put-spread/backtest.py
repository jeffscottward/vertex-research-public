#!/usr/bin/env python3
"""Reproducible 20-year modeled backtest: QQQ 25-30d monthly short put vs defined-risk bull put credit spreads.

Data: Yahoo Finance daily bars for QQQ, ^VIX, ^VXN (2005-01-03 to 2026-12-04; 2005 is 200-SMA warmup).
Pricing: MODELED Black-Scholes with VXN-anchored ATM IV, +0.35 vol pts per 1% OTM put skew,
         $0.05/share bid-ask friction per leg, and 2.5% annualized risk-free carry on idle cash.
"""
import datetime
import json
import math
import urllib.request
import numpy as np


def fetch_yahoo(symbol: str):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?period1=1104537600&period2=1800000000&interval=1d"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    res = data["chart"]["result"][0]
    ts = res["timestamp"]
    q = res["indicators"]["quote"][0]
    adj = res["indicators"].get("adjclose", [{}])[0].get("adjclose", q["close"])
    rows = []
    for i, t in enumerate(ts):
        c = q["close"][i]
        a = adj[i] if adj and i < len(adj) and adj[i] is not None else c
        if c is None:
            continue
        dt = datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%d")
        rows.append({"date": dt, "close": c, "adjclose": a})
    return rows


def norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def skew_iv(base_iv: float, s: float, k: float) -> float:
    m = (s - k) / s
    return min(1.50, base_iv + 0.35 * m) if m > 0 else max(0.08, base_iv + 0.10 * m)


def bs_put(s: float, k: float, t: float, r: float, sigma: float) -> float:
    if t <= 1e-6:
        return max(0.0, k - s)
    d1 = (math.log(s / k) + (r + 0.5 * sigma * sigma) * t) / (sigma * math.sqrt(t))
    d2 = d1 - sigma * math.sqrt(t)
    return k * math.exp(-r * t) * norm_cdf(-d2) - s * norm_cdf(-d1)


def bs_call(s: float, k: float, t: float, r: float, sigma: float) -> float:
    if t <= 1e-6:
        return max(0.0, s - k)
    d1 = (math.log(s / k) + (r + 0.5 * sigma * sigma) * t) / (sigma * math.sqrt(t))
    d2 = d1 - sigma * math.sqrt(t)
    return s * norm_cdf(d1) - k * math.exp(-r * t) * norm_cdf(d2)


def put_delta(s: float, k: float, t: float, r: float, sigma: float) -> float:
    if t <= 1e-6:
        return -1.0 if s < k else 0.0
    d1 = (math.log(s / k) + (r + 0.5 * sigma * sigma) * t) / (sigma * math.sqrt(t))
    return norm_cdf(d1) - 1.0


def find_put_strike(s: float, t: float, r: float, base_iv: float, target_abs_delta: float) -> float:
    lo, hi = 0.45 * s, 1.05 * s
    for _ in range(30):
        mid = 0.5 * (lo + hi)
        if abs(put_delta(s, mid, t, r, skew_iv(base_iv, s, mid))) < target_abs_delta:
            lo = mid
        else:
            hi = mid
    return round(0.5 * (lo + hi), 2)


def find_call_strike(s: float, t: float, r: float, base_iv: float, target_delta: float) -> float:
    lo, hi = 0.50 * s, 1.50 * s
    for _ in range(30):
        mid = 0.5 * (lo + hi)
        iv = skew_iv(base_iv, s, mid)
        d1 = (math.log(s / mid) + (r + 0.5 * iv * iv) * t) / (iv * math.sqrt(t))
        if norm_cdf(d1) > target_delta:
            lo = mid
        else:
            hi = mid
    return round(0.5 * (lo + hi), 2)


def main():
    qqq = fetch_yahoo("QQQ")
    vix = {r["date"]: r["close"] for r in fetch_yahoo("%5EVIX")}
    vxn = {r["date"]: r["close"] for r in fetch_yahoo("%5EVXN")}
    dates = [r["date"] for r in qqq]
    closes = np.array([r["adjclose"] for r in qqq], dtype=float)
    vxn_arr = np.array([vxn.get(d, vix.get(d, 20.0)) / 100.0 for d in dates], dtype=float)
    sma200 = np.full(len(closes), np.nan)
    for i in range(199, len(closes)):
        sma200[i] = np.mean(closes[i - 199 : i + 1])

    by_ym = {}
    for i, d in enumerate(dates):
        if d >= "2006-01-01":
            by_ym.setdefault(d[:7], []).append((i, d))
    expiries = []
    for ym in sorted(by_ym.keys()):
        y, m = int(ym[:4]), int(ym[5:7])
        first = datetime.date(y, m, 1)
        third_fri = first + datetime.timedelta(days=((4 - first.weekday()) % 7) + 14)
        cands = [idx for idx, ds in by_ym[ym] if ds <= third_fri.strftime("%Y-%m-%d")]
        if cands:
            expiries.append(cands[-1])

    start_idx, end_idx = expiries[0], expiries[-1]
    r_rf, slip = 0.025, 0.05

    def sim_put(mode, short_d=0.275, long_d=0.10, fixed_w=None, cap=0.02, owner_exit=True, mgmt21=False, regime=False):
        nav = 1.0
        eq = np.ones(end_idx - start_idx + 1)
        t_rets = []
        for c in range(len(expiries) - 1):
            e0, e1 = expiries[c], expiries[c + 1]
            if e1 <= e0 + 5:
                continue
            s0, iv0, t0 = closes[e0], vxn_arr[e0], (e1 - e0) / 252.0
            if regime and (np.isnan(sma200[e0]) or s0 < sma200[e0] or iv0 > 0.35):
                for idx in range(e0, e1 + 1):
                    eq[idx - start_idx] = nav * (1.0 + r_rf * (idx - e0) / 252.0)
                nav = eq[e1 - start_idx]
                continue
            ks = find_put_strike(s0, t0, r_rf, iv0, short_d)
            ps0 = max(0.05, bs_put(s0, ks, t0, r_rf, skew_iv(iv0, s0, ks)) - slip)
            if mode == "naked_csp":
                credit, qty, kl = ps0, nav / ks, 0.0
            else:
                kl = round(ks * (1.0 - fixed_w), 2) if fixed_w else find_put_strike(s0, t0, r_rf, iv0, long_d)
                if kl >= ks - 0.5:
                    kl = round(ks * 0.95, 2)
                pl0 = bs_put(s0, kl, t0, r_rf, skew_iv(iv0, s0, kl)) + slip
                credit, width = ps0 - pl0, ks - kl
                if credit <= 0.02 or width <= credit:
                    for idx in range(e0, e1 + 1):
                        eq[idx - start_idx] = nav
                    continue
                qty = min((cap * nav) / (width - credit), nav / ks)
            closed = False
            for idx in range(e0, e1 + 1):
                s, iv, dte = closes[idx], vxn_arr[idx], e1 - idx
                t = max(0.0, dte / 252.0)
                if not closed:
                    ps = bs_put(s, ks, t, r_rf, skew_iv(iv, s, ks))
                    pl = bs_put(s, kl, t, r_rf, skew_iv(iv, s, kl)) if mode != "naked_csp" else 0.0
                    debit = ps - pl
                    mtm = qty * (credit - debit)
                    do_close = (
                        (debit <= 0.50 * credit or dte <= 14)
                        if mgmt21
                        else ((dte == 3 and mtm < 0) or dte == 0 if owner_exit else dte == 0)
                    )
                    carry = nav * r_rf * ((idx - e0) / 252.0)
                    if do_close:
                        pnl = qty * (credit - (debit + slip * (1 if mode == "naked_csp" else 2)))
                        nav = max(1e-6, nav + pnl + carry)
                        t_rets.append(pnl / max(1e-6, nav - pnl))
                        closed = True
                        eq[idx - start_idx] = nav
                    else:
                        eq[idx - start_idx] = max(1e-6, nav + mtm + carry)
                else:
                    eq[idx - start_idx] = nav
        return eq, t_rets

    def sim_leaps():
        nav = 1.0
        eq = np.ones(end_idx - start_idx + 1)
        t_rets = []
        idx = start_idx
        while idx < end_idx:
            re = min(end_idx, idx + 126)
            s0, iv0 = closes[idx], vxn_arr[idx]
            k = find_call_strike(s0, 1.0, r_rf, iv0, 0.70)
            c0 = bs_call(s0, k, 1.0, r_rf, skew_iv(iv0, s0, k)) + slip
            alloc = 0.06 * nav
            qty = alloc / c0
            for j in range(idx, re + 1):
                t = max(0.01, 1.0 - (j - idx) / 252.0)
                cv = bs_call(closes[j], k, t, r_rf, skew_iv(vxn_arr[j], closes[j], k))
                eq[j - start_idx] = nav - alloc + qty * cv + (nav - alloc) * r_rf * ((j - idx) / 252.0)
            te = max(0.01, 1.0 - (re - idx) / 252.0)
            ce = max(0.0, bs_call(closes[re], k, te, r_rf, skew_iv(vxn_arr[re], closes[re], k)) - slip)
            pnl = qty * (ce - c0)
            t_rets.append(pnl / nav)
            nav = max(1e-6, nav + pnl + (nav - alloc) * r_rf * ((re - idx) / 252.0))
            eq[re - start_idx] = nav
            idx = re
        return eq, t_rets

    variants = [
        ("1. Raw 25-30d Short Put (CSP)", *sim_put("naked_csp", 0.275, owner_exit=False)),
        ("2. Defined-Risk 27.5d/10d Spread", *sim_put("spread", 0.275, 0.10, owner_exit=True)),
        ("3. Defined-Risk 27.5d/15d Spread", *sim_put("spread", 0.275, 0.15, owner_exit=True)),
        ("4. Defined-Risk 27.5d/5% Width", *sim_put("spread", 0.275, fixed_w=0.05, owner_exit=True)),
        ("5. Defined-Risk 27.5d/10d (21-DTE)", *sim_put("spread", 0.275, 0.10, owner_exit=False, mgmt21=True)),
        ("6. Regime-Filtered 27.5d/10d", *sim_put("spread", 0.275, 0.10, owner_exit=True, regime=True)),
        ("7. QQQ Buy-and-Hold", closes[start_idx : end_idx + 1] / closes[start_idx], []),
        ("8. QQQ Long LEAPS Call (6% Cap)", *sim_leaps()),
    ]
    print(f"Window: {dates[start_idx]} -> {dates[end_idx]} ({len(expiries)-1} cycles, {end_idx - start_idx + 1} trading days)")
    for name, eq, _ in variants:
        rets = np.diff(eq) / eq[:-1]
        cagr = (eq[-1] / eq[0]) ** (252.0 / len(rets)) - 1.0
        vol = np.std(rets, ddof=1) * math.sqrt(252.0)
        sh = (np.mean(rets) * 252.0 - r_rf) / vol if vol > 1e-9 else 0.0
        peak = np.maximum.accumulate(eq)
        mdd = float(np.min((eq - peak) / peak))
        print(f"{name:<36} | CAGR={cagr*100:5.1f}% | Vol={vol*100:5.1f}% | Sh={sh:5.2f} | MaxDD={mdd*100:6.1f}%")


if __name__ == "__main__":
    main()
