"use client";

import type { PortfolioRiskReportOutput } from "@darkfactory/api";
import { useCallback, useEffect, useRef, useState } from "react";

import { type ApiFailure, describeApiFailure } from "./api-failure.ts";
import type { PortfolioRiskGateway } from "./portfolio-monitor-client.ts";

export type PortfolioRiskState = Readonly<{
  // The last report that loaded; kept while a refresh runs or fails.
  report: PortfolioRiskReportOutput | null;
  failure: ApiFailure | null;
  loading: boolean;
}>;

/**
 * Loads the read-only portfolio risk report once on mount and again on each `refresh()`. Only the
 * newest request may set state: an older reply that arrives late, or any reply after unmount, is
 * dropped.
 */
export const usePortfolioRiskReport = (
  gateway: PortfolioRiskGateway
): Readonly<{ state: PortfolioRiskState; refresh: () => void }> => {
  const [state, setState] = useState<PortfolioRiskState>({
    report: null,
    failure: null,
    loading: true,
  });
  const [round, setRound] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    generation.current += 1;
    const mine = generation.current;
    setState((current) =>
      current.loading ? current : { ...current, loading: true }
    );
    gateway.report().then(
      (report) => {
        if (generation.current === mine)
          setState({ report, failure: null, loading: false });
      },
      (error: unknown) => {
        if (generation.current === mine)
          setState((current) => ({
            ...current,
            failure: describeApiFailure(error),
            loading: false,
          }));
      }
    );
    return () => {
      // A newer round or unmount: this request's reply is stale.
      generation.current += 1;
    };
  }, [gateway, round]);

  const refresh = useCallback(() => setRound((value) => value + 1), []);
  return { state, refresh };
};
