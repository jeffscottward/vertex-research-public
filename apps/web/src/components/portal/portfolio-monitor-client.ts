"use client";

import {
  type ApiClient,
  createApiClient,
  type PortfolioMonitorOutput,
  type PortfolioRiskReportOutput,
  type RoundHandleCheckOutput,
} from "@darkfactory/api";

// Read-only IBKR portfolio snapshot (portfolioMonitor.snapshot). No write procedure exists.
export interface PortfolioMonitorGateway {
  readonly snapshot: () => Promise<PortfolioMonitorOutput>;
  // Only the ibkr-monitor source has the round-number (.00/.50) check of open orders.
  readonly roundHandles?: () => Promise<RoundHandleCheckOutput>;
}

export const createPortfolioMonitorGateway = (
  client: ApiClient
): PortfolioMonitorGateway => ({
  snapshot: () => client.portfolioMonitor.snapshot({}),
});

export const createBrowserPortfolioMonitorGateway =
  (): PortfolioMonitorGateway => {
    let gateway: PortfolioMonitorGateway | undefined;
    const current = (): PortfolioMonitorGateway => {
      gateway ??= createPortfolioMonitorGateway(
        createApiClient({ baseUrl: window.location.origin })
      );
      return gateway;
    };
    return Object.freeze({
      snapshot: () => current().snapshot(),
    });
  };

export type IbkrMonitorGateway = PortfolioMonitorGateway &
  Readonly<{ roundHandles: () => Promise<RoundHandleCheckOutput> }>;

// Portfolio tab: the same view, read from the ibkr-monitor service through ibkrMonitor.snapshot.
export const createIbkrMonitorGateway = (
  client: ApiClient
): IbkrMonitorGateway => ({
  snapshot: () => client.ibkrMonitor.snapshot({}),
  roundHandles: () => client.ibkrMonitor.roundHandles({}),
});

export const createBrowserIbkrMonitorGateway = (): IbkrMonitorGateway => {
  let gateway: IbkrMonitorGateway | undefined;
  const current = (): IbkrMonitorGateway => {
    gateway ??= createIbkrMonitorGateway(
      createApiClient({ baseUrl: window.location.origin })
    );
    return gateway;
  };
  return Object.freeze({
    snapshot: () => current().snapshot(),
    roundHandles: () => current().roundHandles(),
  });
};

// Portfolio "Risk" tab: read-only risk report of the ibkr-monitor positions (ibkrMonitor.riskReport).
export interface PortfolioRiskGateway {
  readonly report: () => Promise<PortfolioRiskReportOutput>;
}

const createPortfolioRiskGateway = (
  client: ApiClient
): PortfolioRiskGateway => ({
  report: () => client.ibkrMonitor.riskReport({}),
});

export const createBrowserPortfolioRiskGateway = (): PortfolioRiskGateway => {
  let gateway: PortfolioRiskGateway | undefined;
  return Object.freeze({
    report: () => {
      gateway ??= createPortfolioRiskGateway(
        createApiClient({ baseUrl: window.location.origin })
      );
      return gateway.report();
    },
  });
};
