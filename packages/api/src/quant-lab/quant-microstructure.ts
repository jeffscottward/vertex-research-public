import {
  type MicrostructureInput,
  type MicrostructureOutput,
  RESEARCH_RIGOR_VERSION,
} from "../contracts/research-rigor.ts";

// Quantitative market microstructure and execution-impact analytics adapted from hft.md
// (/formulas/market-making/ and /formulas/time-series/) and electronic-trading research.
// Pure, deterministic, read-only calculations.

export class MicrostructureInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MicrostructureInputError";
  }
}

export const orderBookImbalance = (bidQty: number, askQty: number): number => {
  const total = bidQty + askQty;
  if (total <= 0) return 0;
  return (bidQty - askQty) / total;
};

export const microprice = (
  bid: number,
  ask: number,
  bidQty: number,
  askQty: number
): number => {
  const total = bidQty + askQty;
  if (total <= 0) return (bid + ask) / 2;
  return (bid * askQty + ask * bidQty) / total;
};

export type KyleLambdaResult = Readonly<{
  lambda: number;
  rSquared: number;
  sampleSize: number;
}>;

export const estimateKyleLambda = (
  priceChanges: readonly number[],
  signedOrderFlow: readonly number[]
): KyleLambdaResult => {
  if (priceChanges.length !== signedOrderFlow.length) {
    throw new MicrostructureInputError(
      "priceChanges and signedOrderFlow must have the same length"
    );
  }
  const n = priceChanges.length;
  if (n < 2) {
    throw new MicrostructureInputError(
      "At least 2 observations are required to estimate Kyle lambda"
    );
  }

  const pairs: readonly (readonly [number, number])[] = signedOrderFlow.map(
    (flow, index) => [flow, priceChanges[index] as number] as const
  );
  let sumX = 0;
  let sumY = 0;
  for (const [flow, deltaPrice] of pairs) {
    sumX += flow;
    sumY += deltaPrice;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let covXY = 0;
  let varX = 0;
  let varY = 0;
  for (const [flow, deltaPrice] of pairs) {
    const dx = flow - meanX;
    const dy = deltaPrice - meanY;
    covXY += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  if (varX === 0) {
    return { lambda: 0, rSquared: 0, sampleSize: n };
  }
  const lambda = covXY / varX;
  const rSquared =
    varY === 0 ? 0 : Math.min(1, Math.max(0, (covXY * covXY) / (varX * varY)));
  return {
    lambda: Number(lambda.toFixed(8)),
    rSquared: Number(rSquared.toFixed(6)),
    sampleSize: n,
  };
};

export type SquareRootImpactResult = Readonly<{
  expectedImpactBps: number;
  participationRate: number;
}>;

export const squareRootMarketImpact = (
  input: Readonly<{
    dailyVolatility: number;
    dailyVolume: number;
    impactCoeff?: number | undefined;
    orderQuantity: number;
  }>
): SquareRootImpactResult => {
  const coeff = input.impactCoeff ?? 0.5;
  const participationRate = input.orderQuantity / input.dailyVolume;
  const expectedImpactFraction =
    coeff * input.dailyVolatility * Math.sqrt(participationRate);
  return {
    expectedImpactBps: Number((expectedImpactFraction * 10_000).toFixed(2)),
    participationRate: Number(participationRate.toFixed(6)),
  };
};

export type ImplementationShortfallResult = Readonly<{
  delayCostBps: number;
  feeCostBps: number;
  opportunityCostBps: number;
  totalShortfallBps: number;
  tradingCostBps: number;
}>;

export const decomposeImplementationShortfall = (
  input: Readonly<{
    arrivalPrice: number;
    closePrice: number;
    decisionPrice: number;
    executionPrice: number;
    fees: number;
    filledQty: number;
    side: "buy" | "sell";
    targetQty: number;
  }>
): ImplementationShortfallResult => {
  if (input.filledQty > input.targetQty) {
    throw new MicrostructureInputError("filledQty cannot exceed targetQty");
  }
  const direction = input.side === "buy" ? 1 : -1;
  const notionalBenchmark = input.targetQty * input.decisionPrice;
  const fillFraction = input.filledQty / input.targetQty;
  const unfilledFraction = 1 - fillFraction;

  // Perold decomposition expressed in basis points of decision notional:
  // Delay cost (decision -> arrival on filled share)
  const delayCostBps =
    fillFraction *
    ((direction * (input.arrivalPrice - input.decisionPrice)) /
      input.decisionPrice) *
    10_000;
  // Market impact / trading cost (arrival -> execution on filled share)
  const tradingCostBps =
    fillFraction *
    ((direction * (input.executionPrice - input.arrivalPrice)) /
      input.decisionPrice) *
    10_000;
  // Opportunity cost on unfilled portion (decision -> close)
  const opportunityCostBps =
    unfilledFraction *
    ((direction * (input.closePrice - input.decisionPrice)) /
      input.decisionPrice) *
    10_000;
  // Explicit commissions & exchange fees
  const feeCostBps = (input.fees / notionalBenchmark) * 10_000;

  const totalShortfallBps =
    delayCostBps + tradingCostBps + opportunityCostBps + feeCostBps;

  return {
    delayCostBps: Number(delayCostBps.toFixed(2)),
    feeCostBps: Number(feeCostBps.toFixed(2)),
    opportunityCostBps: Number(opportunityCostBps.toFixed(2)),
    totalShortfallBps: Number(totalShortfallBps.toFixed(2)),
    tradingCostBps: Number(tradingCostBps.toFixed(2)),
  };
};

export type MeanReversionHalfLifeResult = Readonly<{
  beta: number;
  halfLifePeriods: number | null;
  isMeanReverting: boolean;
}>;

export const meanReversionHalfLife = (
  series: readonly number[]
): MeanReversionHalfLifeResult => {
  if (series.length < 3) {
    throw new MicrostructureInputError(
      "At least 3 series observations are required to estimate mean-reversion half-life"
    );
  }
  const steps: readonly (readonly [number, number])[] = series
    .slice(0, -1)
    .map((level, index) => [level, (series[index + 1] as number) - level]);
  const n = steps.length;
  let sumX = 0;
  let sumY = 0;
  for (const [level, diff] of steps) {
    sumX += level;
    sumY += diff;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let covXY = 0;
  let varX = 0;
  for (const [level, diff] of steps) {
    const dx = level - meanX;
    const dy = diff - meanY;
    covXY += dx * dy;
    varX += dx * dx;
  }

  if (varX === 0) {
    return { beta: 0, halfLifePeriods: null, isMeanReverting: false };
  }
  const beta = covXY / varX;
  const isMeanReverting = beta < -1e-9 && beta > -1;
  const halfLifePeriods = isMeanReverting
    ? Number((-Math.LN2 / Math.log1p(beta)).toFixed(4))
    : null;
  const roundedBeta = Number(beta.toFixed(6));

  return {
    beta: roundedBeta === 0 ? 0 : roundedBeta,
    halfLifePeriods,
    isMeanReverting,
  };
};

export const validateMicrostructureInput = (
  input: MicrostructureInput
): string | null => {
  if (
    input.bookSnapshot !== undefined &&
    input.bookSnapshot.ask < input.bookSnapshot.bid
  ) {
    return "ask price must be >= bid price";
  }
  if (
    input.kyleLambdaSample !== undefined &&
    input.kyleLambdaSample.priceChanges.length !==
      input.kyleLambdaSample.signedOrderFlow.length
  ) {
    return "priceChanges and signedOrderFlow must have the same length";
  }
  if (
    input.implementationShortfall !== undefined &&
    input.implementationShortfall.filledQty >
      input.implementationShortfall.targetQty
  ) {
    return "filledQty cannot exceed targetQty";
  }
  return null;
};

export const analyzeMicrostructure = (
  input: MicrostructureInput
): MicrostructureOutput => {
  let bookMetrics: MicrostructureOutput["bookMetrics"] = null;
  if (input.bookSnapshot !== undefined) {
    const { ask, askQty, bid, bidQty } = input.bookSnapshot;
    if (ask < bid) {
      throw new MicrostructureInputError("ask price must be >= bid price");
    }
    const midPrice = (bid + ask) / 2;
    const bidAskSpread = ask - bid;
    bookMetrics = {
      bidAskSpread: Number(bidAskSpread.toFixed(6)),
      bidAskSpreadBps: Number(((bidAskSpread / midPrice) * 10_000).toFixed(2)),
      microprice: Number(microprice(bid, ask, bidQty, askQty).toFixed(6)),
      midPrice: Number(midPrice.toFixed(6)),
      orderBookImbalance: Number(orderBookImbalance(bidQty, askQty).toFixed(6)),
    };
  }

  const kyleLambda =
    input.kyleLambdaSample === undefined
      ? null
      : estimateKyleLambda(
          input.kyleLambdaSample.priceChanges,
          input.kyleLambdaSample.signedOrderFlow
        );

  const squareRootImpact =
    input.squareRootImpact === undefined
      ? null
      : squareRootMarketImpact(input.squareRootImpact);

  const implementationShortfall =
    input.implementationShortfall === undefined
      ? null
      : decomposeImplementationShortfall(input.implementationShortfall);

  const meanReversion =
    input.meanReversionSeries === undefined
      ? null
      : meanReversionHalfLife(input.meanReversionSeries);

  return {
    bookMetrics,
    implementationShortfall,
    kyleLambda,
    meanReversion,
    squareRootImpact,
    version: RESEARCH_RIGOR_VERSION,
  };
};
