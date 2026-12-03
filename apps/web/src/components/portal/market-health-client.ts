"use client";

import {
  type ApiClient,
  createApiClient,
  type MarketHealthSnapshotOutput,
} from "@darkfactory/api";

// Read-only Main Tickers & Futures Market Health snapshot (marketHealth.snapshot).
export interface MarketHealthGateway {
  readonly snapshot: () => Promise<MarketHealthSnapshotOutput>;
}

const createMarketHealthGateway = (client: ApiClient): MarketHealthGateway => ({
  snapshot: () => client.marketHealth.snapshot({}),
});

export const createBrowserMarketHealthGateway = (): MarketHealthGateway => {
  let gateway: MarketHealthGateway | undefined;
  const current = (): MarketHealthGateway => {
    gateway ??= createMarketHealthGateway(
      createApiClient({ baseUrl: window.location.origin })
    );
    return gateway;
  };
  return Object.freeze({
    snapshot: () => current().snapshot(),
  });
};
