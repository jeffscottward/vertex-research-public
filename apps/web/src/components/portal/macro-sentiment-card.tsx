"use client";

import {
  type ApiClient,
  type BuffettIndicatorReadout,
  type BuffettValuationBand,
  type ConsumerStressReadout,
  createApiClient,
  type MacroSentimentOutput,
  type NaaimExposureBand,
  type NaaimExposureReadout,
  type YieldCurveTiming,
  type YieldCurveTimingState,
} from "@darkfactory/api";
import { Button, StatusBadge } from "@darkfactory/ui";
import { RotateCcw } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import { describeApiFailure } from "./api-failure.ts";

// Macro valuation, consumer stress & yield-curve timing, and NAAIM Exposure Index readouts
// (macroSentiment.get) on /markets (@figuringoutmoney #15, #16, #21). Research context only:
// nothing here opens, sizes, arms, or routes orders.

export interface MacroSentimentGateway {
  readonly get: () => Promise<MacroSentimentOutput>;
}

export const createBrowserMacroSentimentGateway = (): MacroSentimentGateway => {
  let client: ApiClient | undefined;
  return Object.freeze({
    get: () => {
      client ??= createApiClient({ baseUrl: window.location.origin });
      return client.macroSentiment.get({});
    },
  });
};

const MACRO_SENTIMENT_REFRESH_MS = 300_000;

type BadgeTone = "neutral" | "success" | "warning" | "destructive";

const BUFFETT_BAND_META: Readonly<
  Record<BuffettValuationBand, Readonly<{ label: string; tone: BadgeTone }>>
> = {
  below_80: { label: "Undervalued (<80%)", tone: "success" },
  extreme_above_200: { label: "Extreme (>=200%)", tone: "destructive" },
  fair_80_120: { label: "Fair value (80-120%)", tone: "neutral" },
  overvalued_120_200: { label: "Overvalued (120-200%)", tone: "warning" },
};

const NAAIM_BAND_META: Readonly<
  Record<NaaimExposureBand, Readonly<{ label: string; tone: BadgeTone }>>
> = {
  extreme_bearish: { label: "Extreme Bearish (<50)", tone: "success" },
  extreme_bullish: { label: "Extreme Bullish (>100)", tone: "warning" },
  neutral: { label: "Neutral (50-100)", tone: "neutral" },
};

const YIELD_STATE_META: Readonly<
  Record<YieldCurveTimingState, Readonly<{ label: string; tone: BadgeTone }>>
> = {
  inverted: { label: "Inverted", tone: "destructive" },
  no_reading: { label: "No reading", tone: "neutral" },
  normal: { label: "Normal", tone: "neutral" },
  uninverted_recently: { label: "Un-inverted <=365d", tone: "warning" },
};

type State =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{
      type: "ready";
      data: MacroSentimentOutput;
      refreshError?: string;
    }>;

const NOT_COMPUTED = "not computed";

const fixed = (value: number | null, digits = 2, suffix = ""): string =>
  value === null ? NOT_COMPUTED : `${value.toFixed(digits)}${suffix}`;

const signed = (value: number | null, digits = 2, suffix = ""): string =>
  value === null
    ? NOT_COMPUTED
    : `${value > 0 ? "+" : ""}${value.toFixed(digits)}${suffix}`;

const formatTimingDetail = (timing: YieldCurveTiming): string => {
  if (timing.state === "no_reading") return "No spread series stored yet.";
  const spread = signed(timing.latestSpread, 2, " pp");
  if (
    timing.state === "inverted" &&
    timing.invertedSince !== null &&
    timing.daysInState !== null
  ) {
    const qualifier = timing.windowTruncated ? "at least " : "";
    return `${spread} · inverted since ${qualifier}${timing.invertedSince} (${timing.daysInState}d)`;
  }
  if (timing.uninvertedOn !== null && timing.daysSinceUninversion !== null) {
    return `${spread} · un-inverted ${timing.uninvertedOn} (${timing.daysSinceUninversion}d ago)`;
  }
  return `${spread} · ${timing.latestDate === null ? "no observation date" : `as of ${timing.latestDate}`}`;
};

const BuffettSection = ({
  buffett,
}: Readonly<{ buffett: BuffettIndicatorReadout }>) => {
  const bandMeta =
    buffett.band === null ? null : BUFFETT_BAND_META[buffett.band];
  return (
    <article
      className="min-w-0 space-y-2 rounded-md border border-border bg-muted/30 p-3"
      data-macro-sentiment-section="buffett"
      data-macro-sentiment-status={buffett.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-foreground text-sm">
            #15 Buffett Indicator (Fed Z.1 / GDP)
          </h3>
          <p className="text-muted-foreground text-xs">{buffett.proxyNote}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {bandMeta === null ? null : (
            <StatusBadge status={bandMeta.tone}>{bandMeta.label}</StatusBadge>
          )}
          {buffett.stale ? (
            <StatusBadge status="warning">Stale</StatusBadge>
          ) : null}
        </div>
      </div>
      {buffett.status === "ok" ? (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
            <span className="font-semibold text-base text-foreground">
              {fixed(buffett.ratioPct, 2, "%")}
            </span>
            <span className="text-muted-foreground text-sm">
              {buffett.percentile === null
                ? `Percentile needs 20 quarters (${buffett.alignedQuarters} stored)`
                : `${fixed(buffett.percentile, 1)}th percentile (${buffett.alignedQuarters} qtrs)`}
            </span>
          </div>
          <p className="text-muted-foreground text-xs tabular-nums">
            Equities ${fixed(buffett.equitiesUsdTrillions, 2, "T")} · GDP $
            {fixed(buffett.gdpUsdTrillions, 2, "T")} · Quarter{" "}
            {buffett.latestDate}
          </p>
        </>
      ) : (
        <p className="wrap-anywhere text-muted-foreground text-sm">
          {buffett.reason}
        </p>
      )}
    </article>
  );
};

const IndicatorTile = ({
  badge,
  detail,
  id,
  stale,
  status,
  title,
  value,
}: Readonly<{
  badge?: Readonly<{ label: string; tone: BadgeTone }> | null;
  detail: string;
  id: string;
  stale: boolean;
  status: "ok" | "insufficient_data";
  title: string;
  value: string;
}>) => (
  <div
    className="min-w-0 space-y-1 rounded border border-border bg-background/60 p-2.5"
    data-consumer-indicator={id}
    data-consumer-status={status}
  >
    <div className="flex flex-wrap items-center justify-between gap-1">
      <span className="font-medium text-foreground text-xs">{title}</span>
      <div className="flex flex-wrap items-center gap-1">
        {badge ? (
          <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
        ) : null}
        {stale ? <StatusBadge status="warning">Stale</StatusBadge> : null}
      </div>
    </div>
    <p className="font-semibold text-foreground text-sm tabular-nums">
      {value}
    </p>
    <p className="wrap-anywhere text-muted-foreground text-xs tabular-nums">
      {detail}
    </p>
  </div>
);

const YieldTimingRow = ({
  id,
  label,
  timing,
}: Readonly<{ id: string; label: string; timing: YieldCurveTiming }>) => {
  const meta = YIELD_STATE_META[timing.state];
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-background/60 px-2.5 py-2"
      data-yield-timing={id}
      data-yield-timing-state={timing.state}
    >
      <div className="min-w-0 flex-1">
        <span className="font-medium text-foreground text-xs">{label}</span>
        <p className="text-muted-foreground text-xs tabular-nums">
          {formatTimingDetail(timing)}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <StatusBadge status={meta.tone}>{meta.label}</StatusBadge>
        {timing.stale ? (
          <StatusBadge status="warning">Stale</StatusBadge>
        ) : null}
      </div>
    </div>
  );
};

const ConsumerIndicatorsGrid = ({
  consumerStress,
}: Readonly<{ consumerStress: ConsumerStressReadout }>) => {
  const {
    bankDeposits,
    creditCardDelinquency,
    revolvingCredit,
    umichSentiment,
    unemployment,
  } = consumerStress;
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
      <IndicatorTile
        badge={
          umichSentiment.depressed === true
            ? { label: "Depressed (<65)", tone: "warning" }
            : null
        }
        detail={
          umichSentiment.status === "ok"
            ? `YoY ${signed(umichSentiment.yoyChange, 2, " pts")} · ${umichSentiment.latestDate}`
            : (umichSentiment.reason ?? NOT_COMPUTED)
        }
        id="umich"
        stale={umichSentiment.stale}
        status={umichSentiment.status}
        title="UMich Sentiment"
        value={fixed(umichSentiment.value, 1)}
      />
      <IndicatorTile
        badge={
          unemployment.turningUp === true
            ? { label: "+0.5 pp off 12m low", tone: "warning" }
            : null
        }
        detail={
          unemployment.status === "ok"
            ? `12m low ${fixed(unemployment.min12m, 1, "%")} (${signed(unemployment.riseFrom12mLow, 2, " pp")}) · ${unemployment.latestDate}`
            : (unemployment.reason ?? NOT_COMPUTED)
        }
        id="unrate"
        stale={unemployment.stale}
        status={unemployment.status}
        title="Unemployment (UNRATE)"
        value={fixed(unemployment.value, 1, "%")}
      />
      <IndicatorTile
        detail={
          creditCardDelinquency.status === "ok"
            ? `YoY ${signed(creditCardDelinquency.yoyChange, 2, " pp")} · ${creditCardDelinquency.latestDate}`
            : (creditCardDelinquency.reason ?? NOT_COMPUTED)
        }
        id="drcclacbs"
        stale={creditCardDelinquency.stale}
        status={creditCardDelinquency.status}
        title="Card Delinquency"
        value={fixed(creditCardDelinquency.value, 2, "%")}
      />
      <IndicatorTile
        detail={
          revolvingCredit.status === "ok"
            ? `YoY ${signed(revolvingCredit.yoyChangePct, 2, "%")} · ${revolvingCredit.latestDate}`
            : (revolvingCredit.reason ?? NOT_COMPUTED)
        }
        id="revolsl"
        stale={revolvingCredit.stale}
        status={revolvingCredit.status}
        title="Revolving Credit"
        value={
          revolvingCredit.value === null
            ? NOT_COMPUTED
            : `$${fixed(revolvingCredit.value, 1, "B")}`
        }
      />
      <IndicatorTile
        badge={
          bankDeposits.decliningYoy === true
            ? { label: "YoY contracting", tone: "warning" }
            : null
        }
        detail={
          bankDeposits.status === "ok"
            ? `YoY ${signed(bankDeposits.yoyChangePct, 2, "%")} · ${bankDeposits.latestDate}`
            : (bankDeposits.reason ?? NOT_COMPUTED)
        }
        id="deposits"
        stale={bankDeposits.stale}
        status={bankDeposits.status}
        title="Bank Deposits"
        value={
          bankDeposits.value === null
            ? NOT_COMPUTED
            : `$${fixed(bankDeposits.value, 1, "B")}`
        }
      />
    </div>
  );
};

const ConsumerStressSection = ({
  consumerStress,
}: Readonly<{ consumerStress: ConsumerStressReadout }>) => {
  const { yieldCurve } = consumerStress;
  return (
    <article
      className="min-w-0 space-y-3 rounded-md border border-border bg-muted/30 p-3"
      data-macro-sentiment-section="consumer-stress"
      data-macro-sentiment-status={consumerStress.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-foreground text-sm">
            #16 Consumer Stress, Unemployment &amp; Yield-Curve Timing
          </h3>
          <p className="text-muted-foreground text-xs">
            {yieldCurve.contextNote}
          </p>
        </div>
      </div>

      {consumerStress.status === "ok" ? (
        <>
          <ConsumerIndicatorsGrid consumerStress={consumerStress} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <YieldTimingRow
              id="t10y2y"
              label="10Y − 2Y Spread (T10Y2Y)"
              timing={yieldCurve.spread2s10s}
            />
            <YieldTimingRow
              id="t10y3m"
              label="10Y − 3M Spread (T10Y3M)"
              timing={yieldCurve.spread3m10y}
            />
          </div>
        </>
      ) : (
        <p className="wrap-anywhere text-muted-foreground text-sm">
          {consumerStress.reason}
        </p>
      )}
    </article>
  );
};

const NaaimSection = ({ naaim }: Readonly<{ naaim: NaaimExposureReadout }>) => {
  const bandMeta = naaim.band === null ? null : NAAIM_BAND_META[naaim.band];
  return (
    <article
      className="min-w-0 space-y-2 rounded-md border border-border bg-muted/30 p-3"
      data-macro-sentiment-section="naaim"
      data-macro-sentiment-status={naaim.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-foreground text-sm">
            #21 NAAIM Exposure Index
          </h3>
          <p className="text-muted-foreground text-xs">{naaim.delayNote}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status="neutral">
            {naaim.publicDelayDays}d public delay
          </StatusBadge>
          {bandMeta === null ? null : (
            <StatusBadge status={bandMeta.tone}>{bandMeta.label}</StatusBadge>
          )}
          {naaim.stale ? (
            <StatusBadge status="warning">Stale</StatusBadge>
          ) : null}
        </div>
      </div>
      {naaim.status === "ok" ? (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
            <span className="font-semibold text-base text-foreground">
              {fixed(naaim.value, 2)}
            </span>
            <span className="text-muted-foreground text-sm">
              4w change {signed(naaim.change4w, 2)}
              {naaim.priorDate4w === null
                ? ""
                : ` (${naaim.priorDate4w} → ${naaim.latestDate})`}
            </span>
          </div>
          <p className="text-muted-foreground text-xs tabular-nums">
            Bearish {fixed(naaim.bearish, 1)} · Bullish{" "}
            {fixed(naaim.bullish, 1)} · Std dev {fixed(naaim.stdDev, 2)} · Week
            of {naaim.latestDate}
          </p>
        </>
      ) : (
        <p className="wrap-anywhere text-muted-foreground text-sm">
          {naaim.reason}
        </p>
      )}
    </article>
  );
};

const Shell = ({
  children,
  headerAction,
}: Readonly<{ children: ReactNode; headerAction?: ReactNode }>) => (
  <section
    aria-labelledby="macro-sentiment-title"
    className="space-y-3 rounded-lg border border-border bg-card p-4 shadow-sm"
    data-workspace="macro-sentiment"
  >
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 flex-1">
        <h2
          className="font-semibold text-base text-foreground"
          id="macro-sentiment-title"
        >
          Macro valuation, consumer stress &amp; sentiment
        </h2>
        <p className="text-muted-foreground text-xs">
          Buffett Indicator (#15), consumer stress &amp; yield-curve timing
          (#16), and NAAIM exposure (#21) from stored OpenBB series.
        </p>
      </div>
      {headerAction}
    </div>
    {children}
  </section>
);

export const MacroSentimentCard = ({
  gateway,
  refreshMs = MACRO_SENTIMENT_REFRESH_MS,
}: Readonly<{
  gateway?: MacroSentimentGateway;
  refreshMs?: number;
}>) => {
  const gatewayRef = useRef<MacroSentimentGateway>(
    gateway ?? createBrowserMacroSentimentGateway()
  );
  const requestIdRef = useRef(0);
  const [state, setState] = useState<State>({ type: "loading" });
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (gateway !== undefined) gatewayRef.current = gateway;
  }, [gateway]);

  const load = useCallback(async (isManual: boolean) => {
    requestIdRef.current += 1;
    const requestId = requestIdRef.current;
    if (isManual) setRefreshing(true);
    try {
      const data = await gatewayRef.current.get();
      if (requestId !== requestIdRef.current) return;
      setState({ data, type: "ready" });
    } catch (error) {
      if (requestId !== requestIdRef.current) return;
      const failure = describeApiFailure(error);
      if (failure.kind === "forbidden") {
        setState({ type: "forbidden" });
      } else {
        setState((prev) =>
          prev.type === "ready"
            ? { ...prev, refreshError: failure.message }
            : { message: failure.message, type: "error" }
        );
      }
    } finally {
      if (isManual && requestId === requestIdRef.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const id = window.setInterval(() => {
      void load(false);
    }, refreshMs);
    return () => {
      requestIdRef.current += 1;
      window.clearInterval(id);
    };
  }, [load, refreshMs]);

  const refreshButton = (
    <Button
      aria-label="Refresh macro and sentiment readouts"
      className="min-h-11 min-w-11"
      disabled={refreshing}
      onClick={() => void load(true)}
      size="sm"
      type="button"
      variant="outline"
    >
      <RotateCcw aria-hidden="true" className="h-4 w-4" />
    </Button>
  );

  if (state.type === "loading") {
    return (
      <Shell>
        <p
          aria-busy="true"
          className="text-muted-foreground text-sm"
          role="status"
        >
          Loading macro and sentiment readouts…
        </p>
      </Shell>
    );
  }

  if (state.type === "forbidden") {
    return (
      <Shell>
        <OperatorAccessRequired feature="market-context" />
      </Shell>
    );
  }

  if (state.type === "error") {
    return (
      <Shell headerAction={refreshButton}>
        <p className="text-destructive text-sm" role="alert">
          {state.message}
        </p>
      </Shell>
    );
  }

  const { data, refreshError } = state;
  return (
    <Shell headerAction={refreshButton}>
      {refreshError === undefined ? null : (
        <p className="text-warning-foreground text-xs" role="status">
          Refresh failed (showing previous values): {refreshError}
        </p>
      )}
      <div className="space-y-3">
        <BuffettSection buffett={data.buffett} />
        <ConsumerStressSection consumerStress={data.consumerStress} />
        <NaaimSection naaim={data.naaim} />
      </div>
      <p className="text-muted-foreground text-xs">
        As of {data.asOf} · research grade: {data.researchGrade} ·{" "}
        {data.researchOnlyNote}
      </p>
    </Shell>
  );
};
