import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type { CrossAssetOutput } from "../contracts/cross-asset.ts";
import {
  CROSS_ASSET_INPUT_IDS,
  CROSS_ASSET_READ_FROM,
  computeCrossAssetReadouts,
  unavailableCrossAssetReadouts,
} from "../cross-asset-readouts.ts";
import type { ApiContext } from "./context.ts";
import { newYorkDate } from "./gex-context.ts";
import { requireOperator } from "./operator-access.ts";

// crossAsset.get: the six @figuringoutmoney cross-asset readouts from stored daily series
// (design docs/vertex-rebuild/designs/fom-cross-asset-series). One loadSeries call; a missing
// repository or a failed read makes every readout unavailable with a fixed reason (never the
// upstream error text). Research context only.

export type CrossAssetOptions = Readonly<{ now?: () => Date }>;

let crossAssetOptions: CrossAssetOptions = {};

/** Test seam: injects the request clock. */
export const setCrossAssetOptionsForTesting = (
  options: CrossAssetOptions | null
): void => {
  crossAssetOptions = options ?? {};
};

const api = implement(appContract).$context<ApiContext>();

const get = api.crossAsset.get
  .use(requireOperator)
  .handler(async ({ context }): Promise<CrossAssetOutput> => {
    const asOf = newYorkDate((crossAssetOptions.now ?? (() => new Date()))());
    const repo = context.repositories.marketDailySeries;
    if (repo === undefined)
      return unavailableCrossAssetReadouts(
        asOf,
        "Missing: daily price series storage is not configured."
      );
    try {
      const series = await repo.loadSeries(CROSS_ASSET_INPUT_IDS, {
        from: CROSS_ASSET_READ_FROM,
      });
      return computeCrossAssetReadouts(series, asOf);
    } catch {
      return unavailableCrossAssetReadouts(
        asOf,
        "Missing: daily price series read failed."
      );
    }
  });

export const crossAssetRouter = { get };
