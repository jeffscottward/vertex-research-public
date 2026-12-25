"use client";

import {
  type ApiClient,
  createApiClient,
  type IbkrScannerOutput,
  type IbkrScannerPreset,
  type ValuationScanSectorsOutput,
} from "@darkfactory/api";

export interface IbkrScannerGateway {
  /** One IBKR market scan (ibkrMonitor.scanner). */
  readonly scan: (preset: IbkrScannerPreset) => Promise<IbkrScannerOutput>;
  /** Stored sectors of the scanned symbols (valuationScan.sectors). */
  readonly sectors: (
    symbols: readonly string[]
  ) => Promise<ValuationScanSectorsOutput>;
}

export const createBrowserIbkrScannerGateway = (): IbkrScannerGateway => {
  let client: ApiClient | undefined;
  const api = () => {
    client ??= createApiClient({ baseUrl: window.location.origin });
    return client;
  };
  return Object.freeze({
    scan: (preset: IbkrScannerPreset) => api().ibkrMonitor.scanner({ preset }),
    sectors: (symbols: readonly string[]) =>
      api().valuationScan.sectors({ symbols: [...symbols] }),
  });
};
