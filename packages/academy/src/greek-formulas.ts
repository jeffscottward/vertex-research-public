// What: Formulas of the higher-order option Greeks for the formula panel: MathML and a plain-text
// form. Black-Scholes-Merton with dividend yield q (Haug, "The Complete Guide to Option Pricing
// Formulas", 2nd ed., ch. 2.3). The same values are computed per contract in
// packages/api/src/options/options-chain-greeks.ts and shown in the options chain. The MathML
// shows the raw derivative; the plain text adds the display scaling the chain uses.
import type { Formula } from "./formulas.ts";
import type { GreekFormulaId } from "./greek-ids.ts";
import {
  frac,
  math,
  mi,
  mn,
  mo,
  paren,
  row,
  sqrt,
  sub,
  sup,
} from "./mathml.ts";

const d1 = sub(mi("d"), mn("1"));
const d2 = sub(mi("d"), mn("2"));
const sigma = mi("σ");
const T = mi("T");
const S = mi("S");
const K = mi("K");
const volT = row(sigma, sqrt(T));
const phi = (value: string): string => row(mi("φ"), paren(value));
const N = (value: string): string => row(mi("N"), paren(value));
const exp = (rate: string): string => sup(mi("e"), row(mo("−"), rate, T));
const named = (name: string, ...body: string[]): string =>
  math(row(mi(name), mo("="), ...body));
const minus = mo("−");

export const GREEK_FORMULAS: Readonly<Record<GreekFormulaId, Formula>> = {
  charm: {
    id: "charm",
    mathml: named(
      "Charm",
      mi("q"),
      exp(mi("q")),
      N(d1),
      minus,
      exp(mi("q")),
      phi(d1),
      frac(
        row(mn("2"), paren(row(mi("r"), minus, mi("q"))), T, minus, d2, volT),
        row(mn("2"), T, volT)
      )
    ),
    text: "Charm_call = q e^(-qT) N(d1) - e^(-qT) φ(d1) [2(r - q)T - d2 σ√T] / (2T σ√T), per day: / 365",
    title: "Charm (delta decay per day)",
  },
  color: {
    id: "color",
    mathml: named(
      "Color",
      mi("Γ"),
      paren(
        row(
          mi("q"),
          mo("+"),
          frac(row(paren(row(mi("r"), minus, mi("q"))), d1), volT),
          mo("+"),
          frac(row(mn("1"), minus, d1, d2), row(mn("2"), T))
        )
      )
    ),
    text: "Color = Γ [q + (r - q) d1 / (σ√T) + (1 - d1 d2) / (2T)], per day: / 365",
    title: "Color (gamma decay per day)",
  },
  dualDelta: {
    id: "dualDelta",
    mathml: math(
      row(
        frac(row(mi("∂"), mi("C")), row(mi("∂"), K)),
        mo("="),
        minus,
        exp(mi("r")),
        N(d2)
      )
    ),
    text: "∂C/∂K = -e^(-rT) N(d2); ∂P/∂K = e^(-rT) N(-d2)",
    title: "Dual delta (per $1 of strike)",
  },
  dualGamma: {
    id: "dualGamma",
    mathml: math(
      row(
        frac(
          row(sup(mi("∂"), mn("2")), mi("C")),
          row(mi("∂"), sup(K, mn("2")))
        ),
        mo("="),
        frac(row(exp(mi("r")), phi(d2)), row(K, volT))
      )
    ),
    text: "∂²C/∂K² = e^(-rT) φ(d2) / (K σ√T)",
    title: "Dual gamma",
  },
  epsilon: {
    id: "epsilon",
    mathml: math(
      row(sub(mi("ε"), mi("call")), mo("="), minus, S, T, exp(mi("q")), N(d1))
    ),
    text: "ε_call = -S T e^(-qT) N(d1); ε_put = S T e^(-qT) N(-d1); per point: × 0.01",
    title: "Epsilon / psi (per dividend-yield point)",
  },
  speed: {
    id: "speed",
    mathml: named(
      "Speed",
      minus,
      frac(mi("Γ"), S),
      paren(row(frac(d1, volT), mo("+"), mn("1")))
    ),
    text: "Speed = -(Γ / S) (d1 / (σ√T) + 1)",
    title: "Speed (gamma per $1 of the underlying)",
  },
  ultima: {
    id: "ultima",
    mathml: named(
      "Ultima",
      minus,
      frac(mi("ν"), sup(sigma, mn("2"))),
      paren(
        row(
          d1,
          d2,
          paren(row(mn("1"), minus, d1, d2)),
          mo("+"),
          sup(d1, mn("2")),
          mo("+"),
          sup(d2, mn("2"))
        )
      )
    ),
    text: "Ultima = -(ν / σ²) [d1 d2 (1 - d1 d2) + d1² + d2²] (ν = raw vega); per volatility point: × 0.000001",
    title: "Ultima (vomma per volatility point)",
  },
  vanna: {
    id: "vanna",
    mathml: named("Vanna", minus, frac(row(exp(mi("q")), phi(d1), d2), sigma)),
    text: "Vanna = -e^(-qT) φ(d1) d2 / σ; per volatility point: × 0.01",
    title: "Vanna (delta per volatility point)",
  },
  vera: {
    id: "vera",
    mathml: named(
      "Vera",
      minus,
      frac(row(K, T, exp(mi("r")), phi(d2), d1), sigma)
    ),
    text: "Vera = -K T e^(-rT) φ(d2) d1 / σ; per rate point and volatility point: × 0.0001",
    title: "Vera (rho per volatility point)",
  },
  veta: {
    id: "veta",
    mathml: named(
      "Veta",
      S,
      exp(mi("q")),
      phi(d1),
      sqrt(T),
      paren(
        row(
          mi("q"),
          mo("+"),
          frac(row(paren(row(mi("r"), minus, mi("q"))), d1), volT),
          minus,
          frac(row(mn("1"), mo("+"), d1, d2), row(mn("2"), T))
        )
      )
    ),
    text: "Veta = S e^(-qT) φ(d1) √T [q + (r - q) d1 / (σ√T) - (1 + d1 d2) / (2T)]; per volatility point and day: × 0.01 / 365",
    title: "Veta (vega decay per day)",
  },
  vomma: {
    id: "vomma",
    mathml: named("Vomma", frac(row(mi("ν"), d1, d2), sigma)),
    text: "Vomma = ν d1 d2 / σ (ν = raw vega S e^(-qT) φ(d1) √T); per volatility point: × 0.0001",
    title: "Vomma / volga (vega per volatility point)",
  },
  zomma: {
    id: "zomma",
    mathml: named(
      "Zomma",
      frac(row(mi("Γ"), paren(row(d1, d2, minus, mn("1")))), sigma)
    ),
    text: "Zomma = Γ (d1 d2 - 1) / σ; per volatility point: × 0.01",
    title: "Zomma (gamma per volatility point)",
  },
};
