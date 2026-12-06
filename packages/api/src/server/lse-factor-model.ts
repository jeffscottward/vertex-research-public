import type {
  LseFactorModelInput,
  LseFactorModelOutput,
} from "../contracts/lse-data.ts";

// Deterministic local implementation of LSE's `/compute/factor-investing` portfolio tilt model.
// Computes expected excess return, portfolio return, tracking error, total volatility (including
// optional market-factor correlation), Sharpe ratio, and information ratio with zero-variance
// and non-PSD variance guards. Research math only.

export class LseFactorModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LseFactorModelError";
  }
}

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

export const computeLseFactorModel = (
  input: LseFactorModelInput
): LseFactorModelOutput => {
  let totalExcess = 0;
  let activeVariance = 0;
  let crossCovariance = 0;
  let correlationNormSq = 0;

  const contributions = input.factors.map((factor) => {
    const excessReturn = factor.tilt * factor.premium;
    const activeRisk = Math.abs(factor.tilt) * factor.vol;
    totalExcess += excessReturn;
    activeVariance += activeRisk * activeRisk;
    crossCovariance +=
      2 * input.marketVol * factor.correlation * factor.tilt * factor.vol;
    if (factor.vol > 0) {
      correlationNormSq += factor.correlation * factor.correlation;
    }
    return {
      activeRisk: round6(activeRisk),
      excessReturn: round6(excessReturn),
      name: factor.name,
    };
  });

  if (correlationNormSq > 1 + 1e-9) {
    throw new LseFactorModelError(
      "Factor correlations with the market exceed the orthogonal non-PSD bound (sum of squared correlations > 1)"
    );
  }

  const rawVariance =
    input.marketVol * input.marketVol + activeVariance + crossCovariance;
  // With sum(rho_i^2) <= 1 + 1e-9, any negative rawVariance is floating-point cancellation
  // or within the 1e-9 PSD tolerance band; clamp cleanly to 0 so sqrt never yields NaN.
  const portfolioVariance = Math.max(0, rawVariance);
  const portfolioReturn = input.marketReturn + totalExcess;
  const trackingError = Math.sqrt(activeVariance);
  const portfolioVol = Math.sqrt(portfolioVariance);

  const sharpe =
    portfolioVol === 0
      ? null
      : round6((portfolioReturn - input.riskFreeRate) / portfolioVol);
  const informationRatio =
    trackingError === 0 ? null : round6(totalExcess / trackingError);

  return {
    contributions,
    informationRatio,
    portfolioReturn: round6(portfolioReturn),
    portfolioVol: round6(portfolioVol),
    researchOnly: true,
    sharpe,
    totalExcess: round6(totalExcess),
    trackingError: round6(trackingError),
  };
};
