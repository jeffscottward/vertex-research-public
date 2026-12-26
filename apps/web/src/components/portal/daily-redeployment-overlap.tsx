"use client";

// The read-only "Overlap with holdings" column of the redeployment plan: the highest correlation of
// one year of daily returns with a held name, and the beta to SPY. It loads after the plan and on
// its own, so a slow or failed history read never delays or changes the plan.
import type {
  DailyRedeploymentHoldingsOverlapOutput,
  RedeploymentIdeaOverlap,
} from "@darkfactory/api";
import { useCallback, useEffect, useRef, useState } from "react";

import type { DailyRedeploymentGateway } from "./daily-redeployment-client.ts";

export type HoldingsOverlapState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ message: string; status: "error" }>
  | Readonly<{
      overlap: DailyRedeploymentHoldingsOverlapOutput;
      status: "ready";
    }>;

const LOADING: HoldingsOverlapState = { status: "loading" };

/** Overlap of the plan of `planDate` (null: no plan, no request) and a function to read it again. */
export const useHoldingsOverlap = (
  gateway: DailyRedeploymentGateway,
  planDate: string | null
): Readonly<{ reload: () => void; state: HoldingsOverlapState }> => {
  const [state, setState] = useState<HoldingsOverlapState>(LOADING);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    if (planDate === null) return;
    setState(LOADING);
    let next: HoldingsOverlapState;
    try {
      next = {
        overlap: await gateway.holdingsOverlap(planDate),
        status: "ready",
      };
    } catch (error) {
      next = {
        message:
          error instanceof Error ? error.message : "The overlap read failed",
        status: "error",
      };
    }
    if (requestSeqRef.current === seq) setState(next);
  }, [gateway, planDate]);

  useEffect(() => {
    void load();
  }, [load]);

  return { reload: () => void load(), state };
};

const NoEstimate = ({
  label,
  reason,
}: {
  readonly label: string;
  readonly reason: string;
}) => (
  <p className="break-words text-muted-foreground">
    <span className="font-medium text-foreground">{`${label}: no estimate`}</span>
    {` (${reason})`}
  </p>
);

const IdeaOverlap = ({
  heldNames,
  idea,
}: {
  readonly heldNames: number | null;
  readonly idea: RedeploymentIdeaOverlap;
}) => {
  const { beta, correlation } = idea;
  const sharedReason =
    correlation.status === "no_estimate" &&
    beta.status === "no_estimate" &&
    correlation.reason === beta.reason
      ? beta.reason
      : null;
  return (
    <>
      {sharedReason === null ? null : (
        <NoEstimate label="Correlation and beta" reason={sharedReason} />
      )}
      {correlation.status === "estimate" ? (
        <p className="text-muted-foreground">
          <span className="font-mono font-semibold text-foreground">
            {`${correlation.correlation.toFixed(2)} ${correlation.heldSymbol}`}
          </span>
          {` · ${correlation.observations} returns`}
          {correlation.comparedNames === heldNames
            ? ""
            : ` · ${correlation.comparedNames} of ${heldNames} held names compared`}
        </p>
      ) : sharedReason === null ? (
        <NoEstimate label="Correlation" reason={correlation.reason} />
      ) : null}
      {beta.status === "estimate" ? (
        <p className="text-muted-foreground">
          {"Beta to SPY "}
          <span className="font-mono font-semibold text-foreground">
            {beta.beta.toFixed(2)}
          </span>
          {` · ${beta.observations} returns`}
        </p>
      ) : sharedReason === null ? (
        <NoEstimate label="Beta to SPY" reason={beta.reason} />
      ) : null}
      {idea.alreadyHeld === true ? (
        <p className="text-foreground">Name already held</p>
      ) : null}
    </>
  );
};

/** One table cell; it keeps its size while the overlap loads. */
export const HoldingsOverlapCell = ({
  state,
  symbol,
}: {
  readonly state: HoldingsOverlapState;
  readonly symbol: string;
}) => {
  const idea =
    state.status === "ready"
      ? state.overlap.ideas.find((entry) => entry.symbol === symbol)
      : undefined;
  return (
    <div className="min-h-9 w-48 space-y-0.5 text-xs">
      {state.status === "loading" ? (
        <p className="text-muted-foreground">Checking daily returns...</p>
      ) : idea === undefined || state.status === "error" ? (
        <NoEstimate
          label="Overlap"
          reason={
            state.status === "error"
              ? state.message
              : "the stored plan changed; load it again"
          }
        />
      ) : (
        <IdeaOverlap heldNames={state.overlap.holdings.names} idea={idea} />
      )}
    </div>
  );
};

const holdingsText = ({
  holdings,
}: DailyRedeploymentHoldingsOverlapOutput): string => {
  if (holdings.names === null) return `${holdings.reason}.`;
  const time =
    holdings.dataAsOf === null
      ? "(no IBKR data time)"
      : `at ${holdings.dataAsOf.slice(0, 16).replace("T", " ")} UTC`;
  return [
    `Held stock and option names ${time}: ${holdings.names}.`,
    holdings.connected
      ? ""
      : "IBKR is not connected, so these are the last known names.",
    holdings.notCompared === 0
      ? ""
      : `Other held rows, not compared: ${holdings.notCompared}.`,
  ]
    .filter((part) => part !== "")
    .join(" ");
};

const hasGap = (state: HoldingsOverlapState): boolean =>
  state.status === "error" ||
  (state.status === "ready" &&
    (state.overlap.holdings.names === null ||
      state.overlap.holdings.missingHistory.length > 0 ||
      state.overlap.ideas.some(
        (idea) =>
          idea.beta.status === "no_estimate" ||
          idea.correlation.status === "no_estimate"
      )));

/** How to read the column, what was compared, and a button to try again when something is missing. */
export const HoldingsOverlapNotes = ({
  onReload,
  state,
}: {
  readonly onReload: () => void;
  readonly state: HoldingsOverlapState;
}) => {
  const overlap = state.status === "ready" ? state.overlap : null;
  const missing = overlap?.holdings.missingHistory ?? [];
  return (
    <div className="space-y-1.5 text-muted-foreground text-xs">
      <p>
        Overlap with holdings: the held name whose daily returns over one year
        move most with the idea&apos;s underlying (1.00 = move together), and
        the beta to SPY. It compares share prices, not option direction: a put
        gains when its underlying falls. Information only; it does not change
        rank, size or gates.
      </p>
      {overlap === null ? null : <p>{holdingsText(overlap)}</p>}
      {missing.length === 0 ? null : (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center">
            {`Held names without enough history (${missing.length})`}
          </summary>
          <ul className="space-y-1">
            {missing.map((entry) => (
              <li className="break-words" key={entry.symbol}>
                <span className="font-mono text-foreground">
                  {entry.symbol}
                </span>
                {`: ${entry.reason}`}
              </li>
            ))}
          </ul>
        </details>
      )}
      {hasGap(state) ? (
        <button
          className="min-h-11 rounded-md border border-border bg-background px-3 font-medium text-foreground text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          onClick={onReload}
          type="button"
        >
          Check overlap again
        </button>
      ) : null}
    </div>
  );
};
