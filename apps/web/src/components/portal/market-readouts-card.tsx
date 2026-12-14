"use client";

import {
  type ApiClient,
  createApiClient,
  type MarketReadoutGrade,
  type MarketReadoutsGetOutput,
  type NdxCorrectionsReadout,
  type PostMidtermReadout,
  type QqqIvHvReadout,
  type SantaClausReadout,
  type SpyTrendReadout,
} from "@darkfactory/api";
import { Button } from "@darkfactory/ui";
import { RotateCcw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import { isOperatorAccessDenied } from "./agent-ops-client.tsx";

// Seasonal and volatility readouts (marketReadouts.get) on /markets: QQQ IV/HV, the Santa Claus
// window, the post-midterm window, Nasdaq-100 10% corrections this year and the SPY 5-day MA slope
// next to the gamma flip. Each row shows its state, numbers, data date and the evidence grade of
// its historical check. Research only: nothing here creates or routes an order.

export interface MarketReadoutsGateway {
  readonly get: () => Promise<MarketReadoutsGetOutput>;
}

export const createBrowserMarketReadoutsGateway = (): MarketReadoutsGateway => {
  let client: ApiClient | undefined;
  return Object.freeze({
    get: () => {
      client ??= createApiClient({ baseUrl: window.location.origin });
      return client.marketReadouts.get({});
    },
  });
};

const GRADE_LABEL: Readonly<Record<MarketReadoutGrade, string>> = {
  descriptive: "Evidence: descriptive (no test)",
  not_supported: "Evidence: not supported",
  not_tested: "Evidence: not tested",
  strong: "Evidence: strong",
  weak: "Evidence: weak (fewer than 20 events)",
};

const signedPct = (value: number): string =>
  `${value > 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
const fixed = (value: number | null): string =>
  value === null ? "not received" : value.toFixed(2);

const errorMessage = (error: unknown): string => {
  const message =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "message")
      : undefined;
  return typeof message === "string" && message.trim() !== ""
    ? message.trim()
    : "Request failed.";
};

type Common = Readonly<{
  asOf: string | null;
  grade: MarketReadoutGrade;
  reason: string | null;
  stale: boolean;
}>;

const Row = ({
  children,
  id,
  readout,
  stateLabel,
  title,
}: Readonly<{
  children?: ReactNode;
  id: string;
  readout: Common;
  stateLabel: string;
  title: string;
}>) => (
  <li className="min-w-0 space-y-1 border-t pt-3" data-readout={id}>
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h3 className="font-medium text-sm">{title}</h3>
      <span
        className="rounded-full border bg-muted px-2 py-0.5 font-semibold text-xs"
        data-readout-state=""
      >
        {stateLabel}
      </span>
      <span className="text-muted-foreground text-xs" data-readout-grade="">
        {GRADE_LABEL[readout.grade]}
      </span>
    </div>
    {children}
    {readout.reason === null ? null : (
      <p className="wrap-anywhere text-muted-foreground text-sm">
        {readout.reason}
      </p>
    )}
    <p className="text-muted-foreground text-xs">
      {readout.asOf === null ? "No data date." : `Data to ${readout.asOf}.`}
      {readout.stale ? (
        <span className="text-destructive" data-readout-stale="">
          {" "}
          Stale: older than the previous NYSE session.
        </span>
      ) : null}
    </p>
  </li>
);

const QQQ_STATE: Readonly<Record<QqqIvHvReadout["state"], string>> = {
  at_or_above: "At or above 0.65",
  below_threshold: "Below 0.65",
  unavailable: "No reading",
};

const QqqIvHvRow = ({ readout }: Readonly<{ readout: QqqIvHvReadout }>) => (
  <Row
    id="qqq-iv-hv"
    readout={readout}
    stateLabel={QQQ_STATE[readout.state]}
    title="QQQ implied / realized volatility"
  >
    {readout.ratio === null ? null : (
      <p className="text-sm">
        VXN {fixed(readout.vxn)} / QQQ 21-day realized{" "}
        {fixed(readout.realizedVol)}% = <strong>{fixed(readout.ratio)}</strong>{" "}
        (line {readout.threshold})
      </p>
    )}
  </Row>
);

const santaState = (readout: SantaClausReadout): string => {
  if (readout.state === "closed")
    return readout.result === "rally" ? "Closed: rally" : "Closed: no rally";
  return {
    open: "Open",
    unavailable: "No reading",
    upcoming: "Upcoming",
  }[readout.state];
};

const SantaClausRow = ({
  readout,
}: Readonly<{ readout: SantaClausReadout }>) => (
  <Row
    id="santa-claus"
    readout={readout}
    stateLabel={santaState(readout)}
    title="Santa Claus rally (S&P 500 via SPY)"
  >
    <p className="text-sm">
      Season {readout.season}: from the {readout.anchorDate} close, window{" "}
      {readout.firstDate} to {readout.endDate}.
      {readout.returnPct === null
        ? null
        : ` ${readout.state === "open" ? "Return so far" : "Return"} ${signedPct(readout.returnPct)}.`}
    </p>
    {readout.result === "no_rally" ? (
      <p className="text-muted-foreground text-sm">
        A missing rally as a warning: {GRADE_LABEL[readout.warningGrade]}.
      </p>
    ) : null}
  </Row>
);

const MIDTERM_STATE: Readonly<Record<PostMidtermReadout["state"], string>> = {
  active: "Active",
  inactive: "Inactive",
  unavailable: "No reading",
};

const PostMidtermRow = ({
  readout,
}: Readonly<{ readout: PostMidtermReadout }>) => (
  <Row
    id="post-midterm"
    readout={readout}
    stateLabel={MIDTERM_STATE[readout.state]}
    title="Post-midterm window (S&P 500 via SPY)"
  >
    <p className="text-sm">
      {readout.state === "inactive" ? "Next window" : "Window"}{" "}
      {readout.startDate} to {readout.endDate}.
      {readout.returnPct === null || readout.anchorDate === null
        ? null
        : ` Since the ${readout.anchorDate} close: ${signedPct(readout.returnPct)}.`}
    </p>
  </Row>
);

const NDX_STATE: Readonly<Record<NdxCorrectionsReadout["state"], string>> = {
  fewer_than_three: "Fewer than 3",
  three_or_more: "3 or more",
  unavailable: "No reading",
};

const NdxCorrectionsRow = ({
  readout,
}: Readonly<{ readout: NdxCorrectionsReadout }>) => (
  <Row
    id="ndx-corrections"
    readout={readout}
    stateLabel={NDX_STATE[readout.state]}
    title="Nasdaq-100 10% corrections this year (QQQ)"
  >
    {readout.count === null ? null : (
      <>
        <p className="text-sm">
          {readout.year}: {readout.count} correction
          {readout.count === 1 ? "" : "s"} of 10% or more.
        </p>
        {readout.corrections.length === 0 ? null : (
          <ul className="space-y-0.5 text-muted-foreground text-xs">
            {readout.corrections.map((item) => (
              <li key={item.topDate}>
                Top {item.topDate} at {fixed(item.topClose)}, confirmed{" "}
                {item.confirmedDate}
              </li>
            ))}
          </ul>
        )}
      </>
    )}
  </Row>
);

const SPY_STATE: Readonly<Record<SpyTrendReadout["state"], string>> = {
  falling: "Falling",
  flat: "Flat",
  rising: "Rising",
  unavailable: "No reading",
};

const SpyTrendRow = ({ readout }: Readonly<{ readout: SpyTrendReadout }>) => {
  const { gammaFlip } = readout;
  return (
    <Row
      id="spy-trend"
      readout={readout}
      stateLabel={SPY_STATE[readout.state]}
      title="SPY 5-day MA slope and gamma flip"
    >
      {readout.slopePct === null ? null : (
        <p className="text-sm">
          5-day average {fixed(readout.sma5)} vs {fixed(readout.sma5Previous)}{" "}
          one session before ({signedPct(readout.slopePct)}).
        </p>
      )}
      <p className="text-sm" data-readout-gamma="">
        {gammaFlip.spotVsFlip === null
          ? `Gamma flip: ${gammaFlip.reason ?? "no reading"}`
          : `SPY spot ${fixed(gammaFlip.spot)} is ${gammaFlip.spotVsFlip} the gamma flip ${fixed(gammaFlip.flip)}${gammaFlip.asOf === null ? "" : ` (gamma ${gammaFlip.asOf.slice(0, 16).replace("T", " ")} UTC)`}.`}
        {gammaFlip.stale ? (
          <span className="text-destructive"> Market context is stale.</span>
        ) : null}
      </p>
    </Row>
  );
};

const Shell = ({ children }: Readonly<{ children: ReactNode }>) => (
  <section
    aria-labelledby="market-readouts-title"
    className="space-y-3 rounded-lg border bg-card p-4 shadow-sm"
    data-market-readouts=""
  >
    <h2
      className="font-heading font-semibold text-lg"
      id="market-readouts-title"
    >
      Seasonal and volatility readouts
    </h2>
    {children}
  </section>
);

type State =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; data: MarketReadoutsGetOutput }>;

export const MarketReadoutsCard = ({
  gateway: supplied,
}: Readonly<{ gateway?: MarketReadoutsGateway }>) => {
  const [gateway] = useState(
    () => supplied ?? createBrowserMarketReadoutsGateway()
  );
  const [state, setState] = useState<State>({ type: "loading" });
  const load = useCallback(async () => {
    // A retry shows the busy state again, so the button cannot start parallel requests.
    setState({ type: "loading" });
    try {
      setState({ data: await gateway.get(), type: "ready" });
    } catch (error) {
      setState(
        isOperatorAccessDenied(error)
          ? { type: "forbidden" }
          : { message: errorMessage(error), type: "error" }
      );
    }
  }, [gateway]);
  useEffect(() => {
    void load();
  }, [load]);

  if (state.type === "loading")
    return (
      <Shell>
        <p
          aria-busy="true"
          className="text-muted-foreground text-sm"
          role="status"
        >
          Loading readouts…
        </p>
      </Shell>
    );
  if (state.type === "forbidden")
    return (
      <Shell>
        <p className="text-muted-foreground text-sm" role="status">
          Operator access required.
        </p>
      </Shell>
    );
  if (state.type === "error")
    return (
      <Shell>
        <p className="text-sm" role="alert">
          Readouts could not load: {state.message}
        </p>
        <Button onClick={() => void load()} variant="outline">
          <RotateCcw aria-hidden="true" className="size-4" />
          Retry now
        </Button>
      </Shell>
    );

  const { data } = state;
  return (
    <Shell>
      <ul className="space-y-3">
        <QqqIvHvRow readout={data.qqqIvHv} />
        <SantaClausRow readout={data.santaClaus} />
        <PostMidtermRow readout={data.postMidterm} />
        <NdxCorrectionsRow readout={data.ndxCorrections} />
        <SpyTrendRow readout={data.spyTrend} />
      </ul>
      <p className="text-muted-foreground text-xs">
        Research readouts only. Not a trade signal. Grades from the historical
        check of {data.gradesAsOf}; SPY stands in for the S&amp;P 500 and QQQ
        for the Nasdaq-100. Computed for {data.today}.
      </p>
    </Shell>
  );
};
