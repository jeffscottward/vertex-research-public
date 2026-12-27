"use client";

import {
  type ApiClient,
  createApiClient,
  type FinvizStockInput,
  type FinvizStockOutput,
} from "@darkfactory/api";

// Read-only Finviz detail of one symbol (finviz.stock), operator and agent viewer sessions only.
export interface FinvizGateway {
  readonly stock: (input: FinvizStockInput) => Promise<FinvizStockOutput>;
}

export const createBrowserFinvizGateway = (): FinvizGateway => {
  let client: ApiClient | undefined;
  return Object.freeze({
    stock: (input: FinvizStockInput) => {
      client ??= createApiClient({ baseUrl: window.location.origin });
      return client.finviz.stock(input);
    },
  });
};

/** One Finviz read runs at a time on the server: while it answers BUSY, the tab asks again. */
export const FINVIZ_BUSY_RETRY_MS = 3000;
export const FINVIZ_BUSY_RETRIES = 5;

const isBusy = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "BUSY";

/** The detail of `symbol`, asked again while another read runs, until `signal` ends it. */
export const loadFinvizStock = async (
  gateway: FinvizGateway,
  symbol: string,
  signal: AbortSignal
): Promise<FinvizStockOutput> => {
  for (let left = FINVIZ_BUSY_RETRIES; left > 0; left -= 1) {
    try {
      return await gateway.stock({ symbol });
    } catch (error) {
      if (!isBusy(error)) throw error;
      // Promise.withResolvers is outside the ES2023 lib of this package.
      await new Promise((resolve) => {
        window.setTimeout(resolve, FINVIZ_BUSY_RETRY_MS);
      });
      // The tab is gone or asks again: another request would only use one of the daily reads.
      signal.throwIfAborted();
    }
  }
  return await gateway.stock({ symbol });
};
