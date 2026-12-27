"use client";

import {
  type ApiClient,
  createApiClient,
  type FinvizIndustriesOutput,
  type FinvizListInput,
  type FinvizListOutput,
  type FinvizStockInput,
  type FinvizStockOutput,
} from "@darkfactory/api";

// Read-only Finviz pages (finviz.stock, finviz.list, finviz.industries), operator and agent viewer
// sessions only.
export interface FinvizGateway {
  readonly industries: () => Promise<FinvizIndustriesOutput>;
  readonly list: (input: FinvizListInput) => Promise<FinvizListOutput>;
  readonly stock: (input: FinvizStockInput) => Promise<FinvizStockOutput>;
}

export const createBrowserFinvizGateway = (): FinvizGateway => {
  let client: ApiClient | undefined;
  const finviz = () => {
    client ??= createApiClient({ baseUrl: window.location.origin });
    return client.finviz;
  };
  return Object.freeze({
    industries: () => finviz().industries(),
    list: (input: FinvizListInput) => finviz().list(input),
    stock: (input: FinvizStockInput) => finviz().stock(input),
  });
};

/** One Finviz read runs at a time on the server: while it answers BUSY, the tab asks again. */
export const FINVIZ_BUSY_RETRY_MS = 3000;
export const FINVIZ_BUSY_RETRIES = 5;

const isBusy = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "BUSY";

/** The answer of `read`, asked again while another Finviz read runs, until `signal` ends it. */
export const loadFinviz = async <T>(
  read: () => Promise<T>,
  signal: AbortSignal
): Promise<T> => {
  for (let left = FINVIZ_BUSY_RETRIES; left > 0; left -= 1) {
    try {
      return await read();
    } catch (error) {
      if (!isBusy(error)) throw error;
      // Promise.withResolvers is outside the ES2023 lib of this package.
      await new Promise((resolve) => {
        window.setTimeout(resolve, FINVIZ_BUSY_RETRY_MS);
      });
      // The page is gone or asks again: another request would only use one of the daily reads.
      signal.throwIfAborted();
    }
  }
  return await read();
};
