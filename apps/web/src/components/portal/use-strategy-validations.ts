import type {
  StrategyValidationRun,
  StrategyValidationSummary,
} from "@darkfactory/api";
import { useCallback, useEffect, useState } from "react";

import {
  describeAgentOpsFailure,
  isOperatorAccessDenied,
} from "./agent-ops-client.tsx";
import type { StrategyValidationsGateway } from "./strategy-validations.tsx";

const RUN_PARAM = "validation";

/** Keeps the open run in the address bar, so its report can be linked. */
const writeRunParam = (id: string | null): void => {
  const url = new URL(window.location.href);
  if (id === null) url.searchParams.delete(RUN_PARAM);
  else url.searchParams.set(RUN_PARAM, id);
  window.history.replaceState(window.history.state, "", url);
};

export type ValidationListState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; runs: readonly StrategyValidationSummary[] }>;

/**
 * The list of validations and the open one (`?validation=`). While a run is queued or running, the
 * list is read again every `pollMs`; a new state of the open run loads that run again.
 */
export const useStrategyValidations = (
  gateway: StrategyValidationsGateway,
  pollMs: number
) => {
  const [list, setList] = useState<ValidationListState>({ type: "loading" });
  const [openId, setOpenId] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  const [run, setRun] = useState<StrategyValidationRun | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setList({ runs: await gateway.list(), type: "ready" });
    } catch (error) {
      const failure: ValidationListState = isOperatorAccessDenied(error)
        ? { type: "forbidden" }
        : { message: describeAgentOpsFailure(error), type: "error" };
      // A failed poll (a web restart, for example) keeps the shown list; the next poll tries again.
      setList((current) =>
        current.type === "ready" && failure.type === "error" ? current : failure
      );
    }
  }, [gateway]);

  useEffect(() => {
    setOpenId(new URLSearchParams(window.location.search).get(RUN_PARAM));
    void refresh();
  }, [refresh]);

  const runs = list.type === "ready" ? list.runs : null;
  const openStatus = runs?.find((item) => item.id === openId)?.status;
  const listed = runs !== null;
  useEffect(() => {
    // `openStatus` and `loads` are dependencies: the run is loaded with the list, on each new state and
    // on each click on Open.
    if (openId === null || !listed) return;
    let current = true;
    gateway.get(openId).then(
      (loaded) => {
        if (!current) return;
        setProblem(null);
        setRun(loaded);
      },
      (error: unknown) => {
        if (current) setProblem(describeAgentOpsFailure(error));
      }
    );
    return () => {
      current = false;
    };
  }, [gateway, openId, openStatus, listed, loads]);

  const active = runs?.some(
    ({ status }) => status === "queued" || status === "running"
  );
  useEffect(() => {
    if (active !== true) return;
    const timer = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(timer);
  }, [active, pollMs, refresh]);

  /** Opens one run, or closes the open one with null. */
  const open = (id: string | null) => {
    setProblem(null);
    setRun(null);
    setOpenId(id);
    setLoads((count) => count + 1);
    writeRunParam(id);
  };

  return { list, open, problem, refresh, run };
};
