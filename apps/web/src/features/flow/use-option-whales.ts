// What: loads flow.optionWhales for the Whale view and drops answers that are no longer wanted.
import type {
  ApiClient,
  FlowOptionTicker,
  FlowOptionWhales,
} from "@darkfactory/api";
import { useEffect, useState } from "react";

/** `current` is null until the selected ticker has an answer. A new `refresh` value reads again. */
export const useOptionWhales = (
  loadWhales: ApiClient["flow"]["optionWhales"],
  ticker: FlowOptionTicker,
  refresh: number
): Readonly<{ current: FlowOptionWhales | null; error: string | null }> => {
  const [data, setData] = useState<FlowOptionWhales | null>(null);
  const [error, setError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` only asks for a new read.
  useEffect(() => {
    let active = true;
    setError(null);
    loadWhales({ ticker }).then(
      (result) => {
        if (active) setData(result);
      },
      (cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not load the whale contracts."
          );
      }
    );
    return () => {
      active = false;
    };
  }, [loadWhales, refresh, ticker]);

  return { current: data?.ticker === ticker ? data : null, error };
};
