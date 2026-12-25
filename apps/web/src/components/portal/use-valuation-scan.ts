"use client";

// What: React hook that reads the newest whole-market valuation scan for the chosen filters.
// Each filter change refetches; an answer for older filters, or one after unmount, is dropped.
// The last answer stays on screen while the next one loads, so the table keeps its size.
// Research only: no order path.
// Used by: components/portal/valuation-scan-section.tsx.

import type { ValuationScanListOutput } from "@darkfactory/api";
import { useEffect, useState } from "react";

import {
  describeResearchLensFailure,
  isRetryableResearchLensFailure,
} from "./research-lenses-client.ts";
import type { ValuationScanGateway } from "./valuation-scan-client.ts";
import {
  DEFAULT_SCAN_FILTERS,
  scanListInput,
  type ValuationScanFilters,
} from "./valuation-scan-model.ts";

export type ValuationScanState = Readonly<{
  loading: boolean;
  /** The newest answer, kept while the next one loads; null before the first answer. */
  output: ValuationScanListOutput | null;
  /** The filters the answer belongs to; null before the first answer. */
  outputFilters: ValuationScanFilters | null;
  error: Readonly<{ message: string; retryable: boolean }> | null;
}>;

export type ValuationScanView = Readonly<{
  filters: ValuationScanFilters;
  state: ValuationScanState;
  /** The answer on screen belongs to other filters (the next one is loading or failed). */
  stale: boolean;
  setFilters: (patch: Partial<ValuationScanFilters>) => void;
  retry: () => void;
}>;

export const useValuationScan = ({
  gateway,
}: Readonly<{ gateway: ValuationScanGateway }>): ValuationScanView => {
  // A new object per filter change and per retry: each one starts one request.
  const [request, setRequest] = useState<
    Readonly<{ filters: ValuationScanFilters }>
  >({ filters: DEFAULT_SCAN_FILTERS });
  const [state, setState] = useState<ValuationScanState>({
    error: null,
    loading: true,
    output: null,
    outputFilters: null,
  });

  useEffect(() => {
    // Cleared when the filters change again, on retry and at unmount: a late answer is dropped.
    let current = true;
    gateway.list(scanListInput(request.filters)).then(
      (output) => {
        if (current)
          setState({
            error: null,
            loading: false,
            output,
            outputFilters: request.filters,
          });
      },
      (error: unknown) => {
        if (current)
          setState((previous) => ({
            error: {
              message: describeResearchLensFailure(error),
              retryable: isRetryableResearchLensFailure(error),
            },
            loading: false,
            output: previous.output,
            outputFilters: previous.outputFilters,
          }));
      }
    );
    return () => {
      current = false;
    };
  }, [gateway, request]);

  const startLoading = () =>
    setState((previous) => ({ ...previous, error: null, loading: true }));

  const shown = state.outputFilters;
  return {
    filters: request.filters,
    retry: () => {
      startLoading();
      setRequest((previous) => ({ filters: previous.filters }));
    },
    setFilters: (patch) => {
      startLoading();
      setRequest((previous) => ({
        filters: { ...previous.filters, ...patch },
      }));
    },
    stale:
      shown !== null &&
      (Object.keys(shown) as (keyof ValuationScanFilters)[]).some(
        (key) => shown[key] !== request.filters[key]
      ),
    state,
  };
};
