"use client";

import {
  type ApiClient,
  createApiClient,
  type ValuationScanListInput,
  type ValuationScanListOutput,
} from "@darkfactory/api";

// Whole-market valuation scan gateway: reads the newest stored scan (valuationScan.list,
// read-only). No order path.
export interface ValuationScanGateway {
  readonly list: (
    input: ValuationScanListInput
  ) => Promise<ValuationScanListOutput>;
}

export const createValuationScanGateway = (
  client: ApiClient
): ValuationScanGateway => ({
  list: (input) => client.valuationScan.list(input),
});

export const createBrowserValuationScanGateway = (): ValuationScanGateway => {
  let gateway: ValuationScanGateway | undefined;
  return Object.freeze({
    list: (input: ValuationScanListInput) => {
      gateway ??= createValuationScanGateway(
        createApiClient({ baseUrl: window.location.origin })
      );
      return gateway.list(input);
    },
  });
};
