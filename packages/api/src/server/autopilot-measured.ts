import type {
  AutopilotCampaignRecord,
  Repositories,
} from "@darkfactory/db/server";

import {
  type MeasuredPrices,
  measureCandidate,
  outOfSampleOf,
} from "../autopilot-measured.ts";
import type {
  AutopilotCandidateDetailOutput,
  AutopilotMeasuredOutput,
} from "../contracts/autopilot.ts";
import { PORTFOLIO_RISK_BENCHMARK } from "../contracts/portfolio-risk.ts";
import { loadBars } from "./autopilot-runner.ts";
import { loadBenchmark, type PriceSeries } from "./benchmark-prices.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";
import { storageReadRequestFailedMessage } from "./storage-request-failed.ts";

// Loads the prices for the read-only numbers of a candidate (autopilot-measured.ts). Every failure
// becomes the reason of a missing number: the tearsheet itself never fails because of them.

type Stores = Pick<Repositories, "marketBars" | "marketDailySeries">;

/** Closes of the stored bars that the campaign itself ran on. */
const loadUnderlying = async (
  { marketBars }: Stores,
  campaign: AutopilotCampaignRecord
): Promise<PriceSeries> => {
  if (marketBars === undefined)
    return { points: null, reason: storageNotConfiguredMessage("Market bar") };
  try {
    const bars = await loadBars({ marketBars }, campaign);
    if (bars === null)
      return {
        points: null,
        reason: `No stored ${campaign.timeframe} bars for ${campaign.symbol}.`,
      };
    return {
      points: Array.from(bars.t, (t, index) => ({
        t,
        value: bars.c[index] as number,
      })),
      reason: null,
    };
  } catch {
    return {
      points: null,
      reason: storageReadRequestFailedMessage("Market bar"),
    };
  }
};

export const loadMeasured = async (
  stores: Stores,
  campaign: AutopilotCampaignRecord,
  curve: AutopilotCandidateDetailOutput["curve"],
  splitT: string | null
): Promise<AutopilotMeasuredOutput> => {
  const { points, reason } = outOfSampleOf(curve, splitT);
  const { symbol, timeframe } = campaign;
  const load = async (
    of: string,
    read: () => Promise<PriceSeries>
  ): Promise<MeasuredPrices> => ({
    symbol: of,
    ...(reason === null ? await read() : { points: null, reason }),
  });
  const underlying = load(symbol, () => loadUnderlying(stores, campaign));
  const market =
    symbol === PORTFOLIO_RISK_BENCHMARK
      ? underlying
      : load(PORTFOLIO_RISK_BENCHMARK, () =>
          loadBenchmark(
            stores.marketDailySeries,
            points.map((point) => point.t)
          )
        );
  return measureCandidate(points, await underlying, await market, timeframe);
};
