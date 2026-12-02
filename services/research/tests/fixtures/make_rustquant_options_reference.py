"""Regenerate rustquant-options-reference.json from RustQuant_instruments 0.3.1.

Not a test and not a runtime dependency. Run it only when refreshing the
committed option-pricing oracle fixture, with Python 3.12+ and Cargo on PATH:

    python3 services/research/tests/fixtures/make_rustquant_options_reference.py
    bunx --bun --no-install biome format --write services/research/tests/fixtures/rustquant-options-reference.json

Pass ``--cargo-dir /tmp/rustquant-oracle-cache`` to reuse the throwaway Cargo
build directory across repeated local runs; by default a temporary directory is
created and deleted after generation.

The crate ``RustQuant_instruments`` (dual-licensed MIT OR Apache-2.0) is compiled
only inside that throwaway Cargo project and is never added to the repository's
runtime or workspace dependencies. Because upstream marks RustQuant early-stage,
every oracle output is cross-checked against an independent closed-form
Black-Scholes-Merton implementation (Python ``math.erfc``) plus put-call, delta,
gamma, and vega parity before the fixture is written.

All inputs are deterministic synthetic or published textbook option parameters
(no market data, no provider).
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

CRATE_NAME = "RustQuant_instruments"
CRATE_VERSION = "0.3.1"
CRATE_LICENSE = "MIT OR Apache-2.0"
GENERATOR_PATH = "services/research/tests/fixtures/make_rustquant_options_reference.py"
OUT = Path(__file__).resolve().parent / "rustquant-options-reference.json"


@dataclass(frozen=True)
class Scenario:
    name: str
    spot: float
    strike: float
    years: float
    rate: float
    dividend_yield: float
    volatility: float


# 17 deterministic scenarios (34 call/put cases) spanning textbook benchmarks,
# US equity/ETF regimes, short-dated and LEAPS tenors, negative carry (q > r),
# deep OTM/ITM tails, low/high volatility, and zero interest rates.
SCENARIOS: tuple[Scenario, ...] = (
    Scenario("atm_textbook", 100.0, 100.0, 1.0, 0.05, 0.0, 0.20),
    Scenario("hull_ch15", 42.0, 40.0, 0.5, 0.10, 0.0, 0.20),
    Scenario("hull_ch19", 49.0, 50.0, 0.3846, 0.05, 0.0, 0.20),
    Scenario("haug_bs73", 60.0, 65.0, 0.25, 0.08, 0.0, 0.30),
    Scenario("haug_merton73", 100.0, 95.0, 0.5, 0.10, 0.05, 0.20),
    Scenario("spy_like_div", 512.3, 520.0, 0.21, 0.043, 0.015, 0.17),
    Scenario("qqq_like_otm", 450.0, 415.0, 0.12, 0.045, 0.007, 0.24),
    Scenario("low_price_high_vol", 18.5, 20.0, 0.15, 0.04, 0.0, 0.65),
    Scenario("short_dated", 100.0, 102.0, 0.01, 0.04, 0.01, 0.25),
    Scenario("leaps_18m_div", 100.0, 110.0, 1.5, 0.045, 0.025, 0.22),
    Scenario("leaps_3y_high_div", 250.0, 225.0, 3.0, 0.04, 0.06, 0.30),
    Scenario("deep_otm_put_tail", 100.0, 70.0, 0.08, 0.04, 0.0, 0.25),
    Scenario("deep_otm_call_tail", 100.0, 145.0, 0.25, 0.04, 0.012, 0.18),
    Scenario("low_vol", 100.0, 100.0, 0.5, 0.03, 0.01, 0.05),
    Scenario("high_vol", 100.0, 120.0, 1.0, 0.05, 0.0, 1.20),
    Scenario("zero_rate_zero_div", 100.0, 100.0, 0.5, 0.0, 0.0, 0.25),
    Scenario("zero_rate_pos_div", 100.0, 95.0, 1.0, 0.0, 0.03, 0.20),
)

CARGO_TOML = f"""[package]
name = "rustquant-options-oracle-gen"
version = "0.1.0"
edition = "2021"

[dependencies]
{CRATE_NAME} = "={CRATE_VERSION}"
serde = {{ version = "1", features = ["derive"] }}
serde_json = "1"
"""

MAIN_RS = """use serde::{Deserialize, Serialize};
use std::io::{self, Read};
use RustQuant_instruments::options::{GeneralisedBlackScholesMerton, Merton73, TypeFlag};

#[derive(Deserialize)]
struct CaseInput {
    id: String,
    right: String,
    spot: f64,
    strike: f64,
    years: f64,
    rate: f64,
    #[serde(rename = "dividendYield")]
    dividend_yield: f64,
    volatility: f64,
}

#[derive(Serialize)]
struct CaseExpected {
    price: f64,
    delta: f64,
    gamma: f64,
    #[serde(rename = "thetaAnnual")]
    theta_annual: f64,
    #[serde(rename = "vegaUnit")]
    vega_unit: f64,
    #[serde(rename = "rhoUnit")]
    rho_unit: f64,
    lambda: Option<f64>,
}

#[derive(Serialize)]
struct CaseOutput {
    id: String,
    expected: CaseExpected,
}

fn main() {
    let mut buf = String::new();
    io::stdin().read_to_string(&mut buf).expect("read stdin");
    let inputs: Vec<CaseInput> = serde_json::from_str(&buf).expect("parse inputs");
    let mut outputs = Vec::with_capacity(inputs.len());
    for c in inputs {
        let flag = match c.right.as_str() {
            "call" => TypeFlag::Call,
            "put" => TypeFlag::Put,
            other => panic!("unexpected right: {other}"),
        };
        let model = Merton73::new(c.spot, c.rate, c.dividend_yield, c.volatility);
        let price = model.price(c.strike, c.years, flag);
        let delta = model.delta(c.strike, c.years, flag);
        let gamma = model.gamma(c.strike, c.years, flag);
        let theta_annual = model.theta(c.strike, c.years, flag);
        let vega_unit = model.vega(c.strike, c.years, flag);
        let rho_unit = model.rho(c.strike, c.years, flag);
        let lam_raw = model.lambda(c.strike, c.years, flag);
        let lambda = if price > 0.0 && lam_raw.is_finite() {
            Some(lam_raw)
        } else {
            None
        };
        outputs.push(CaseOutput {
            id: c.id,
            expected: CaseExpected {
                price,
                delta,
                gamma,
                theta_annual,
                vega_unit,
                rho_unit,
                lambda,
            },
        });
    }
    println!(
        "{}",
        serde_json::to_string(&outputs).expect("serialize outputs")
    );
}
"""


def build_inputs() -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    for scenario in SCENARIOS:
        for right in ("call", "put"):
            cases.append(
                {
                    "id": f"{scenario.name}_{right}",
                    "scenario": scenario.name,
                    "right": right,
                    "spot": scenario.spot,
                    "strike": scenario.strike,
                    "years": scenario.years,
                    "rate": scenario.rate,
                    "dividendYield": scenario.dividend_yield,
                    "volatility": scenario.volatility,
                }
            )
    return cases


def _norm_cdf(x: float) -> float:
    return 0.5 * math.erfc(-x / math.sqrt(2.0))


def _norm_pdf(x: float) -> float:
    return math.exp(-0.5 * x * x) / math.sqrt(2.0 * math.pi)


def independent_bsm(case: dict[str, Any]) -> dict[str, float | None]:
    """Independent closed-form Merton (1973) BSM using math.erfc for second-source validation."""
    s = float(case["spot"])
    k = float(case["strike"])
    t = float(case["years"])
    r = float(case["rate"])
    q = float(case["dividendYield"])
    v = float(case["volatility"])
    is_call = case["right"] == "call"

    sqrt_t = math.sqrt(t)
    vol_t = v * sqrt_t
    d1 = (math.log(s / k) + (r - q + 0.5 * v * v) * t) / vol_t
    d2 = d1 - vol_t
    carry = math.exp(-q * t)
    discount = math.exp(-r * t)
    pdf_d1 = _norm_pdf(d1)

    if is_call:
        nd1 = _norm_cdf(d1)
        nd2 = _norm_cdf(d2)
        price = s * carry * nd1 - k * discount * nd2
        delta = carry * nd1
        theta = -(s * carry * pdf_d1 * v) / (2.0 * sqrt_t) + q * s * carry * nd1 - r * k * discount * nd2
        rho = k * t * discount * nd2
    else:
        n_neg_d1 = _norm_cdf(-d1)
        n_neg_d2 = _norm_cdf(-d2)
        price = k * discount * n_neg_d2 - s * carry * n_neg_d1
        delta = -carry * n_neg_d1
        theta = -(s * carry * pdf_d1 * v) / (2.0 * sqrt_t) - q * s * carry * n_neg_d1 + r * k * discount * n_neg_d2
        rho = -k * t * discount * n_neg_d2

    gamma = carry * pdf_d1 / (s * vol_t)
    vega = s * carry * pdf_d1 * sqrt_t
    lam = (delta * s) / price if price > 0.0 and math.isfinite((delta * s) / price) else None
    return {
        "price": price,
        "delta": delta,
        "gamma": gamma,
        "thetaAnnual": theta,
        "vegaUnit": vega,
        "rhoUnit": rho,
        "lambda": lam,
    }


def verify_against_second_source(cases: list[dict[str, Any]]) -> dict[str, float]:
    """Compare every RustQuant output against independent math.erfc BSM and parity identities."""
    max_rel_diff = 0.0
    max_abs_diff = 0.0
    by_scenario: dict[str, dict[str, dict[str, Any]]] = {}

    for case in cases:
        exp = case["expected"]
        ref = independent_bsm(case)
        for field, ref_val in ref.items():
            got_val = exp[field]
            if ref_val is None:
                if got_val is not None:
                    raise ValueError(f"{case['id']}.{field}: expected None, got {got_val}")
                continue
            if got_val is None or not math.isfinite(got_val):
                raise ValueError(f"{case['id']}.{field}: non-finite RustQuant value {got_val}")
            abs_diff = abs(got_val - ref_val)
            rel_diff = abs_diff / max(abs(ref_val), 1e-30)
            max_abs_diff = max(max_abs_diff, abs_diff)
            max_rel_diff = max(max_rel_diff, rel_diff)
            if not math.isclose(got_val, ref_val, rel_tol=1e-9, abs_tol=1e-12):
                raise ValueError(
                    f"Second-source mismatch for {case['id']}.{field}: "
                    f"RustQuant={got_val!r} vs erfc={ref_val!r} (abs={abs_diff:.3e}, rel={rel_diff:.3e})"
                )
        by_scenario.setdefault(case["scenario"], {})[case["right"]] = case

    for scenario_name, pair in by_scenario.items():
        call = pair["call"]
        put = pair["put"]
        s = call["spot"]
        k = call["strike"]
        t = call["years"]
        r = call["rate"]
        q = call["dividendYield"]
        parity_rhs = s * math.exp(-q * t) - k * math.exp(-r * t)
        if not math.isclose(call["expected"]["price"] - put["expected"]["price"], parity_rhs, rel_tol=1e-11, abs_tol=1e-11):
            raise ValueError(f"Put-call parity failed on RustQuant output for {scenario_name}")
        if not math.isclose(call["expected"]["delta"] - put["expected"]["delta"], math.exp(-q * t), rel_tol=1e-11, abs_tol=1e-11):
            raise ValueError(f"Delta parity failed on RustQuant output for {scenario_name}")
        if not math.isclose(call["expected"]["gamma"], put["expected"]["gamma"], rel_tol=1e-12, abs_tol=1e-12):
            raise ValueError(f"Call/put gamma mismatch on RustQuant output for {scenario_name}")
        if not math.isclose(call["expected"]["vegaUnit"], put["expected"]["vegaUnit"], rel_tol=1e-12, abs_tol=1e-12):
            raise ValueError(f"Call/put vega mismatch on RustQuant output for {scenario_name}")

    return {"maxAbsDiff": max_abs_diff, "maxRelDiff": max_rel_diff}


def run_rustquant(inputs: list[dict[str, Any]], cargo_dir: Path) -> dict[str, dict[str, Any]]:
    src_dir = cargo_dir / "src"
    src_dir.mkdir(parents=True, exist_ok=True)
    cargo_toml = cargo_dir / "Cargo.toml"
    main_rs = src_dir / "main.rs"
    if not cargo_toml.exists() or cargo_toml.read_text(encoding="utf-8") != CARGO_TOML:
        cargo_toml.write_text(CARGO_TOML, encoding="utf-8")
    if not main_rs.exists() or main_rs.read_text(encoding="utf-8") != MAIN_RS:
        main_rs.write_text(MAIN_RS, encoding="utf-8")

    proc = subprocess.run(
        ["cargo", "run", "--release", "--quiet"],
        cwd=cargo_dir,
        input=json.dumps(inputs),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"cargo run failed ({proc.returncode}):\n{proc.stderr}")
    outputs = json.loads(proc.stdout)
    return {row["id"]: row["expected"] for row in outputs}


def generate(cargo_dir: Path | None = None) -> dict[str, Any]:
    inputs = build_inputs()
    if cargo_dir is not None:
        expected_by_id = run_rustquant(inputs, cargo_dir)
    else:
        with tempfile.TemporaryDirectory(prefix="rustquant-oracle-") as tmp:
            expected_by_id = run_rustquant(inputs, Path(tmp))

    cases: list[dict[str, Any]] = []
    for item in inputs:
        case = dict(item)
        case["expected"] = expected_by_id[item["id"]]
        cases.append(case)

    stats = verify_against_second_source(cases)
    return {
        "source": f"{CRATE_NAME} {CRATE_VERSION} (Merton73 / GeneralisedBlackScholesMerton; {CRATE_LICENSE})",
        "crate": CRATE_NAME,
        "crateVersion": CRATE_VERSION,
        "license": CRATE_LICENSE,
        "model": "Merton73 (GeneralisedBlackScholesMerton)",
        "generator": GENERATOR_PATH,
        "secondSourceCheck": (
            "Independent Python math.erfc closed-form BSM + put-call/delta/gamma/vega parity "
            f"(maxAbsDiff={stats['maxAbsDiff']:.3e}, maxRelDiff={stats['maxRelDiff']:.3e})"
        ),
        "conventions": {
            "price": "per 1 underlying unit",
            "delta": "per $1 underlying move",
            "gamma": "per $1 underlying move squared",
            "thetaAnnual": "per 1.0 year (divide by 365 for calendar-day theta)",
            "vegaUnit": "per 1.0 volatility (divide by 100 for 1 volatility point)",
            "rhoUnit": "per 1.0 rate (divide by 100 for 1 rate point)",
            "lambda": "delta * spot / price (null when price <= 0 or non-finite)",
        },
        "cases": cases,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Regenerate rustquant-options-reference.json from RustQuant.")
    parser.add_argument(
        "--cargo-dir",
        type=Path,
        default=None,
        help="Optional throwaway Cargo directory to reuse across runs (default: fresh temp dir).",
    )
    args = parser.parse_args()
    reference = generate(cargo_dir=args.cargo_dir)
    OUT.write_text(json.dumps(reference, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {OUT} ({len(reference['cases'])} cases); {reference['secondSourceCheck']}")


if __name__ == "__main__":
    main()
