"""qc-ports option model: Black-Scholes against published values, RustQuant oracle, IV and cost model."""
import json
import math
from pathlib import Path

import pytest

from strategies.qc_ports import options as om

RUSTQUANT_FIXTURE = Path(__file__).resolve().parent / "fixtures" / "rustquant-options-reference.json"


@pytest.mark.parametrize(("right", "spot", "strike", "t", "r", "q", "sigma", "expected"), [
    # Hull (Options, Futures and Other Derivatives) BSM worked example: c = 4.76, p = 0.81.
    ("call", 42, 40, 0.5, 0.10, 0.0, 0.2, 4.7594),
    ("put", 42, 40, 0.5, 0.10, 0.0, 0.2, 0.8086),
    # Textbook ATM case: S = K = 100, r = 5%, sigma = 20%, T = 1.
    ("call", 100, 100, 1.0, 0.05, 0.0, 0.2, 10.4506),
    ("put", 100, 100, 1.0, 0.05, 0.0, 0.2, 5.5735),
    # Hull index option worked example: S = 930, K = 900, r = 8%, q = 3%, sigma = 20%, T = 2 months: c = 51.83.
    ("call", 930, 900, 2 / 12, 0.08, 0.03, 0.2, 51.8330),
])
def test_black_scholes_matches_published_values(right, spot, strike, t, r, q, sigma, expected):
    assert om.bs_price(right, spot, strike, t, r, q, sigma) == pytest.approx(expected, abs=5e-5)


def test_rustquant_oracle_fixture_invariants():
    fixture = json.loads(RUSTQUANT_FIXTURE.read_text(encoding="utf-8"))
    assert fixture["crate"] == "RustQuant_instruments"
    assert fixture["crateVersion"] == "0.3.1"
    assert "Apache-2.0" in fixture["license"]
    cases = fixture["cases"]
    assert len(cases) >= 30

    by_scenario: dict[str, dict[str, dict]] = {}
    for case in cases:
        exp = case["expected"]
        for key in ("price", "delta", "gamma", "thetaAnnual", "vegaUnit", "rhoUnit"):
            assert math.isfinite(exp[key]), (case["id"], key)
        if exp["lambda"] is not None:
            assert math.isfinite(exp["lambda"]), (case["id"], "lambda")
        by_scenario.setdefault(case["scenario"], {})[case["right"]] = case

    for scenario, pair in by_scenario.items():
        assert set(pair) == {"call", "put"}, scenario
        call, put = pair["call"], pair["put"]
        s, k, t, r, q = call["spot"], call["strike"], call["years"], call["rate"], call["dividendYield"]
        # Put-call parity, delta parity, and equal call/put gamma & vega on the oracle itself.
        parity = s * math.exp(-q * t) - k * math.exp(-r * t)
        assert call["expected"]["price"] - put["expected"]["price"] == pytest.approx(parity, rel=1e-11, abs=1e-11)
        assert call["expected"]["delta"] - put["expected"]["delta"] == pytest.approx(
            math.exp(-q * t), rel=1e-11, abs=1e-11
        )
        assert call["expected"]["gamma"] == pytest.approx(put["expected"]["gamma"], rel=1e-12, abs=1e-12)
        assert call["expected"]["vegaUnit"] == pytest.approx(put["expected"]["vegaUnit"], rel=1e-12, abs=1e-12)


def test_black_scholes_matches_rustquant_oracle():
    fixture = json.loads(RUSTQUANT_FIXTURE.read_text(encoding="utf-8"))
    cases = fixture["cases"]
    assert len(cases) >= 30
    for case in cases:
        price = om.bs_price(
            case["right"],
            case["spot"],
            case["strike"],
            case["years"],
            case["rate"],
            case["dividendYield"],
            case["volatility"],
        )
        delta = om.bs_delta(
            case["right"],
            case["spot"],
            case["strike"],
            case["years"],
            case["rate"],
            case["dividendYield"],
            case["volatility"],
        )
        # qc_ports uses math.erfc; RustQuant uses errorfunctions::erfc, with put_delta = N(d1) - 1.0
        # (~3e-10 relative tail cancellation at d1 ~ 5.1).
        assert price == pytest.approx(case["expected"]["price"], rel=1e-11, abs=1e-12), case["id"]
        assert delta == pytest.approx(case["expected"]["delta"], rel=1e-9, abs=1e-12), case["id"]


def test_put_call_parity_with_dividends():
    spot, strike, t, r, q, sigma = 512.3, 520.0, 0.21, 0.043, 0.015, 0.17
    call = om.bs_price("call", spot, strike, t, r, q, sigma)
    put = om.bs_price("put", spot, strike, t, r, q, sigma)
    assert call - put == pytest.approx(spot * math.exp(-q * t) - strike * math.exp(-r * t), abs=1e-10)


def test_delta_values():
    # N(d1), d1 = (0.05 + 0.02) / 0.2 = 0.35 -> 0.63683
    assert om.bs_delta("call", 100, 100, 1.0, 0.05, 0.0, 0.2) == pytest.approx(0.636831, abs=1e-6)
    assert om.bs_delta("put", 100, 100, 1.0, 0.05, 0.0, 0.2) == pytest.approx(0.636831 - 1, abs=1e-6)
    # Dividend yield scales delta by exp(-qT).
    with_q = om.bs_delta("call", 100, 100, 1.0, 0.05, 0.02, 0.2)
    assert with_q == pytest.approx(math.exp(-0.02) * om.norm_cdf((0.05 - 0.02 + 0.02) / 0.2), abs=1e-12)


def test_a_price_far_out_of_the_money_is_not_negative():
    # The two terms are near 1e-320 here: without the floor their difference was -2e-322, and half_spread refused it.
    price = om.bs_price("call", 307.4, 349.0, 1 / 365, 0.04, 0.015, 0.063)
    assert price == 0
    assert om.half_spread("SPY", price) == 0.01


def test_expiry_values_are_intrinsic():
    assert om.bs_price("call", 105, 100, 0, 0.05, 0, 0.2) == 5
    assert om.bs_price("put", 105, 100, 0, 0.05, 0, 0.2) == 0
    assert om.bs_price("put", 95, 100, 0, 0.05, 0, 0.2) == 5
    assert om.bs_delta("call", 105, 100, 0, 0, 0, 0.2) == 1.0
    assert om.bs_delta("call", 95, 100, 0, 0, 0, 0.2) == 0.0
    assert om.bs_delta("put", 95, 100, 0, 0, 0, 0.2) == -1.0
    assert om.bs_delta("put", 105, 100, 0, 0, 0, 0.2) == 0.0


@pytest.mark.parametrize("args", [
    (math.nan, 100, 0.1, 0.05, 0, 0.2), (100, 100, math.nan, 0.05, 0, 0.2), (100, 100, -0.01, 0.05, 0, 0.2),
    (100, 100, 0.1, -0.01, 0, 0.2), (100, 100, 0.1, 0.05, -0.01, 0.2), (100, 100, 0.1, 0.05, 0, math.inf),
    (100, 100, 0.1, math.nan, 0, 0.2), (-1, 100, 0.1, 0.05, 0, 0.2), (100, 100, 0.1, 0.05, 0, 0.0),
])
def test_nonfinite_and_negative_inputs_are_refused(args):
    with pytest.raises(ValueError):
        om.bs_price("call", *args)
    with pytest.raises(ValueError):
        om.bs_delta("put", *args)


@pytest.mark.parametrize(("args", "message"), [
    (("straddle", 100, 100, 1, 0, 0, 0.2), "right"),
    (("call", 0, 100, 1, 0, 0, 0.2), "spot and strike"),
    (("call", 100, -1, 1, 0, 0, 0.2), "spot and strike"),
    (("call", 100, 100, 1, 0, 0, 0), "sigma"),
])
def test_bad_inputs_are_refused(args, message):
    with pytest.raises(ValueError, match=message):
        om.bs_price(*args)
    with pytest.raises(ValueError, match=message):
        om.bs_delta(*args)


def test_atm_iv_factors():
    assert om.atm_iv("VIX", 20) == pytest.approx(0.18)
    assert om.atm_iv("VXN", 30) == pytest.approx(0.27)
    assert om.atm_iv("GVZ", 20) == pytest.approx(0.19)
    assert om.atm_iv("VXSLV", 40) == pytest.approx(0.38)
    with pytest.raises(ValueError, match="ATM factor"):
        om.atm_iv("SPY", 20)
    with pytest.raises(ValueError, match="above 0"):
        om.atm_iv("VIX", 0)


def test_smile_iv():
    atm, t = 0.2, 0.25
    # ATM strike and zero slope keep the ATM vol.
    assert om.smile_iv(atm, 100, 100, t, -0.3) == atm
    assert om.smile_iv(atm, 100, 90, t, 0.0) == atm
    assert om.smile_iv(atm, 100, 90, 0, -0.3) == atm
    # x = ln(0.9) / (0.2 * 0.5) = -1.05361 -> 0.2 * (1 + 0.3 * 1.05361) = 0.263217
    assert om.smile_iv(atm, 100, 90, t, -0.3) == pytest.approx(0.2 * (1 + 0.3 * -math.log(0.9) / 0.1))
    # Clamped at 3 standard units and floored at half the ATM vol.
    assert om.smile_iv(atm, 100, 10, t, -0.3) == pytest.approx(0.2 * 1.9)
    assert om.smile_iv(atm, 100, 1000, t, -0.3) == pytest.approx(0.1)
    with pytest.raises(ValueError, match="ATM IV"):
        om.smile_iv(0, 100, 100, t, 0)


def test_strike_step_and_costs():
    assert om.strike_step(25) == 1.0
    assert om.strike_step(24.99) == 0.5
    # Half-spread = max(0.01, pct * mid); leg cost = 0.65 + 100 * half-spread.
    assert om.half_spread("SPY", 2.5) == pytest.approx(0.0045 * 2.5)
    assert om.half_spread("SPY", 0.5) == 0.01
    assert om.half_spread("SLV", 1.0) == pytest.approx(0.0208)
    assert om.leg_cost("SPY", 2.5) == pytest.approx(0.65 + 100 * 0.0045 * 2.5)
    assert om.leg_cost("DIA", 0.2) == pytest.approx(0.65 + 100 * 0.0512 * 0.2)
    assert om.leg_cost("USO", 1.0) == pytest.approx(0.65 + 100 * 0.0552)
    with pytest.raises(ValueError, match="spread model"):
        om.half_spread("TLT", 1.0)


def test_core7_skew_uses_calibrated_wing_slopes():
    assert set(om.SKEW) == set(om.HALF_SPREAD_PCT)
    for symbol, slope in om.SKEW.items():
        assert isinstance(slope, om.WingSlope), symbol
    assert (float(om.SKEW["SPY"]), om.SKEW["SPY"].call) == pytest.approx((-0.293, -0.236))
    assert (float(om.SKEW["USO"]), om.SKEW["USO"].call) == pytest.approx((-0.044, 0.070))

def test_wing_slope_applies_call_slope_above_spot_and_put_slope_at_or_below():
    atm, t = 0.2, 0.25
    wing = om.WingSlope(-0.30, -0.10)
    assert float(wing) == pytest.approx(-0.30) and wing.call == pytest.approx(-0.10)
    assert repr(wing) == "WingSlope(put=-0.3, call=-0.1)"
    assert om.smile_iv(atm, 100, 90, t, wing) == pytest.approx(om.smile_iv(atm, 100, 90, t, -0.30))
    assert om.smile_iv(atm, 100, 110, t, wing) == pytest.approx(om.smile_iv(atm, 100, 110, t, -0.10))
    assert om.smile_iv(atm, 100, 100, t, wing) == atm
    assert om.smile_iv(atm, 100, 110, t, om.WingSlope(-0.30, 0.0)) == atm
    assert om.smile_iv(atm, 100, 90, t, om.WingSlope(0.0, -0.10)) == atm
    assert om.WingSlope(-0.25).call == pytest.approx(-0.25)
    for bad in ((math.nan, -0.1), (-0.2, math.inf), (True, -0.1)):
        with pytest.raises(ValueError):
            om.WingSlope(*bad)
    with pytest.raises(ValueError, match="finite number"):
        om.smile_iv(atm, 100, "bad", t, wing)  # type: ignore[arg-type]
