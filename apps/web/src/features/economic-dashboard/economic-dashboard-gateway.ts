"use client";

import {
  type ApiClient,
  createApiClient,
  type EconomicDashboardOutput,
} from "@darkfactory/api";

export interface EconomicDashboardGateway {
  readonly get: () => Promise<EconomicDashboardOutput>;
}

export const createBrowserEconomicDashboardGateway =
  (): EconomicDashboardGateway => {
    let client: ApiClient | undefined;
    return Object.freeze({
      get: () => {
        client ??= createApiClient({ baseUrl: window.location.origin });
        return client.economicDashboard.get({});
      },
    });
  };
