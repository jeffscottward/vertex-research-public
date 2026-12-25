"use client";

import { useEffect, useState } from "react";

import { describePlannerFailure } from "./intraday-planner-client.ts";

export type PlannerRead<Output> =
  | Readonly<{ kind: "loading"; previous: Output | null }>
  | Readonly<{ kind: "error"; message: string }>
  | Readonly<{ kind: "ready"; output: Output }>;

/** The output on screen: a second change during a read keeps showing it. */
const outputOf = <Output>(state: PlannerRead<Output>): Output | null => {
  if (state.kind === "ready") return state.output;
  return state.kind === "loading" ? state.previous : null;
};

/**
 * Reads again whenever `input` changes identity and drops the answer of an older request. While a
 * read runs, `previous` holds the output it replaces. Pass a stable `read`.
 */
export const usePlannerRead = <Input, Output>(
  read: (input: Input) => Promise<Output>,
  input: Input
): PlannerRead<Output> => {
  const [state, setState] = useState<PlannerRead<Output>>({
    kind: "loading",
    previous: null,
  });
  useEffect(() => {
    let live = true;
    setState((current) => ({
      kind: "loading",
      previous: outputOf(current),
    }));
    read(input).then(
      (output) => {
        if (live) setState({ kind: "ready", output });
      },
      (error: unknown) => {
        if (live)
          setState({ kind: "error", message: describePlannerFailure(error) });
      }
    );
    return () => {
      live = false;
    };
  }, [read, input]);
  return state;
};
