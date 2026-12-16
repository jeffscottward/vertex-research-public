"use client";

import {
  type ApiClient,
  createApiClient,
  type MacroReentryCompositeStatus,
  type MacroReentryDxySignal,
  type MacroReentryHyOasSignal,
  type MacroReentryKreVsSpySignal,
  type MacroReentryOutput,
  type MacroReentrySignalStatus,
} from "@darkfactory/api";
import { Button, cn, StatusBadge } from "@darkfactory/ui";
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

// Weekly broad macro re-entry checklist (macroReentry.get) on /markets: DXY 1w lower, FRED HY_OAS
// (BAMLH0A0HYM2) 1w narrower, and KRE 1w positive & outperforming SPY on exact paired dates.
// Research context only; never places, sizes, or authorizes an order. Broad bullish re-entry
// context applies only to defined-risk option structures under the 2% max-loss gate, never shares.

export interface MacroReentryGateway {
  readonly get: () => Promise<MacroReentryOutput>;
}

export const createBrowserMacroReentryGateway = (): MacroReentryGateway => {
  let client: ApiClient | undefined;
  return Object.freeze({
    get: () => {
      client ??= createApiClient({ baseUrl: window.location.origin });
      return client.macroReentry.get({});
    },
  });
};

export const MACRO_REENTRY_REFRESH_MS = 300_000;

type BadgeTone = "neutral" | "success" | "warning" | "destructive";

const COMPOSITE_TONE: Readonly<Record<MacroReentryCompositeStatus, BadgeTone>> =
  {
    incomplete: "destructive",
    not_aligned: "neutral",
    reentry_aligned: "success",
    stale: "warning",
  };

const COMPOSITE_BORDER: Readonly<Record<MacroReentryCompositeStatus, string>> =
  {
    incomplete: "border-destructive/50",
    not_aligned: "border-border",
    reentry_aligned: "border-emerald-600/70",
    stale: "border-amber-500/70",
  };

const SIGNAL_META: Readonly<
  Record<MacroReentrySignalStatus, Readonly<{ label: string; tone: BadgeTone }>>
> = {
  fail: { label: "Fail", tone: "neutral" },
  missing: { label: "Missing", tone: "destructive" },
  pass: { label: "Pass", tone: "success" },
  stale: { label: "Stale", tone: "warning" },
};

const compositeLabel = (data: MacroReentryOutput): string => {
  if (data.status === "reentry_aligned") {
    return `${data.passedCount}/${data.totalCount} Turn / Risk-On Re-Entry`;
  }
  if (data.status === "not_aligned") {
    return `${data.passedCount}/${data.totalCount} Not Aligned`;
  }
  if (data.status === "stale") {
    return `Stale (${data.passedCount}/${data.totalCount})`;
  }
  return `Incomplete (${data.passedCount}/${data.totalCount})`;
};

const NOT_COMPUTED = "not computed";

const fixed = (value: number | null, digits = 2): string =>
  value === null ? NOT_COMPUTED : value.toFixed(digits);

const signed = (value: number | null, digits = 2, suffix = ""): string =>
  value === null
    ? NOT_COMPUTED
    : `${value > 0 ? "+" : ""}${value.toFixed(digits)}${suffix}`;

const dateWindow = (
  priorDate: string | null,
  observationDate: string | null,
  prefix: string
): string => {
  if (observationDate === null) return `${prefix}: no stored observation`;
  if (priorDate === null) return `${prefix}: ${observationDate} (no 1w prior)`;
  return `${prefix}: ${priorDate} → ${observationDate}`;
};

const freshnessText = (
  ageDays: number | null,
  stale: boolean,
  limitDays: number
): string => {
  if (ageDays === null) return "No observation date stored";
  const dayUnit = ageDays === 1 ? "day" : "days";
  return stale
    ? `Stale (${ageDays} ${dayUnit} old; limit ${limitDays}d)`
    : `Fresh (${ageDays} ${dayUnit} old)`;
};

type State =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{
      type: "ready";
      data: MacroReentryOutput;
      refreshError?: string;
    }>;

const SignalBox = ({
  children,
  id,
  rule,
  status,
  title,
}: Readonly<{
  children: ReactNode;
  id: string;
  rule: string;
  status: MacroReentrySignalStatus;
  title: string;
}>) => {
  const meta = SIGNAL_META[status];
  return (
    <article
      className="min-w-0 space-y-2 rounded-md border border-border bg-muted/30 p-3"
      data-reentry-signal={id}
      data-reentry-status={status}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-foreground text-sm">{title}</h3>
          <p className="text-muted-foreground text-xs">{rule}</p>
        </div>
        <StatusBadge className="shrink-0" status={meta.tone}>
          {meta.label}
        </StatusBadge>
      </div>
      {children}
    </article>
  );
};

const DxyPanel = ({
  limitDays,
  signal,
}: Readonly<{ limitDays: number; signal: MacroReentryDxySignal }>) => (
  <SignalBox
    id="dxy"
    rule="1w change < 0 (weaker dollar)"
    status={signal.status}
    title="1. Dollar (DXY)"
  >
    <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
      <span className="font-semibold text-base text-foreground">
        {fixed(signal.latestValue)}
      </span>
      <span className="text-muted-foreground text-sm">
        1w {signed(signal.change)} ({signed(signal.changePct, 2, "%")})
      </span>
    </div>
    <p className="text-muted-foreground text-xs tabular-nums">
      Prior {fixed(signal.priorValue)} ·{" "}
      {dateWindow(signal.priorDate, signal.observationDate, "Obs")}
    </p>
    <p className="text-muted-foreground text-xs">
      {freshnessText(signal.ageDays, signal.stale, limitDays)}
    </p>
    {signal.reason === null ? null : (
      <p className="wrap-anywhere text-amber-600 text-xs dark:text-amber-400">
        {signal.reason}
      </p>
    )}
  </SignalBox>
);

const HyOasPanel = ({
  limitDays,
  signal,
}: Readonly<{ limitDays: number; signal: MacroReentryHyOasSignal }>) => (
  <SignalBox
    id="hy-oas"
    rule={`1w change < 0 (narrower) · FRED ${signal.fredSeriesId}`}
    status={signal.status}
    title="2. Credit Spread (HY_OAS)"
  >
    <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
      <span className="font-semibold text-base text-foreground">
        {signal.latestValue === null
          ? NOT_COMPUTED
          : `${fixed(signal.latestValue)}%`}
      </span>
      <span className="text-muted-foreground text-sm">
        1w {signed(signal.changeBps, 1, " bps")} (
        {signed(signal.changePctPts, 3, "% pts")})
      </span>
    </div>
    <p className="text-muted-foreground text-xs tabular-nums">
      Prior{" "}
      {signal.priorValue === null
        ? NOT_COMPUTED
        : `${fixed(signal.priorValue)}%`}{" "}
      · {dateWindow(signal.priorDate, signal.observationDate, "FRED obs")}
    </p>
    <p className="text-muted-foreground text-xs">
      {freshnessText(signal.ageDays, signal.stale, limitDays)}
    </p>
    {signal.reason === null ? null : (
      <p className="wrap-anywhere text-amber-600 text-xs dark:text-amber-400">
        {signal.reason}
      </p>
    )}
  </SignalBox>
);

const KreVsSpyPanel = ({
  limitDays,
  signal,
}: Readonly<{ limitDays: number; signal: MacroReentryKreVsSpySignal }>) => (
  <SignalBox
    id="kre-vs-spy"
    rule="KRE 1w > 0% and KRE 1w > SPY 1w (paired dates)"
    status={signal.status}
    title="3. Regional Banks vs Market (KRE vs SPY)"
  >
    <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
      <span className="font-semibold text-base text-foreground">
        KRE {signed(signal.kreReturnPct, 2, "%")}
      </span>
      <span className="text-muted-foreground text-sm">
        SPY {signed(signal.spyReturnPct, 2, "%")} · Rel{" "}
        {signed(signal.relativeReturnPct, 2, "%")}
      </span>
    </div>
    <p className="text-muted-foreground text-xs tabular-nums">
      KRE {fixed(signal.krePrior)} → {fixed(signal.kreLatest)} · SPY{" "}
      {fixed(signal.spyPrior)} → {fixed(signal.spyLatest)}
    </p>
    <p className="text-muted-foreground text-xs tabular-nums">
      {dateWindow(signal.priorDate, signal.observationDate, "Paired")} ·{" "}
      {freshnessText(signal.ageDays, signal.stale, limitDays)}
    </p>
    {signal.kreLastDate === signal.spyLastDate ? null : (
      <p className="text-amber-600 text-xs tabular-nums dark:text-amber-400">
        Latest stored dates differ: KRE {signal.kreLastDate ?? "none"} vs SPY{" "}
        {signal.spyLastDate ?? "none"}.
      </p>
    )}
    {signal.reason === null ? null : (
      <p className="wrap-anywhere text-amber-600 text-xs dark:text-amber-400">
        {signal.reason}
      </p>
    )}
  </SignalBox>
);

const Shell = ({
  actions,
  badge,
  borderClass = "border-border",
  children,
  compositeStatus,
}: Readonly<{
  actions?: ReactNode;
  badge?: ReactNode;
  borderClass?: string;
  children: ReactNode;
  compositeStatus: string;
}>) => (
  <section
    aria-labelledby="macro-reentry-title"
    className={cn(
      "space-y-4 rounded-lg border bg-card p-4 shadow-sm",
      borderClass
    )}
    data-macro-reentry-status={compositeStatus}
    data-workspace="macro-reentry"
  >
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2
          className="font-heading font-semibold text-foreground text-lg"
          id="macro-reentry-title"
        >
          Macro Re-Entry Checklist
        </h2>
        {badge}
      </div>
      {actions}
    </div>
    {children}
  </section>
);

export const MacroReentryCard = ({
  gateway: supplied,
}: Readonly<{ gateway?: MacroReentryGateway }>) => {
  const [gateway] = useState(
    () => supplied ?? createBrowserMacroReentryGateway()
  );
  const [state, setState] = useState<State>({ type: "loading" });
  const [busy, setBusy] = useState(true);
  const latest = useRef(0);

  const load = useCallback(async () => {
    latest.current += 1;
    const request = latest.current;
    setBusy(true);
    try {
      const data = await gateway.get();
      if (request === latest.current) {
        setState({ data, type: "ready" });
      }
    } catch (error) {
      if (request !== latest.current) return;
      const failure = describeApiFailure(error);
      if (failure.kind === "forbidden") {
        setState({ type: "forbidden" });
      } else {
        const message = `${failure.code}: ${failure.message}`;
        setState((previous) =>
          previous.type === "ready"
            ? { data: previous.data, refreshError: message, type: "ready" }
            : { message, type: "error" }
        );
      }
    } finally {
      if (request === latest.current) setBusy(false);
    }
  }, [gateway]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(
      () => void load(),
      MACRO_REENTRY_REFRESH_MS
    );
    return () => window.clearInterval(timer);
  }, [load]);

  if (state.type === "loading") {
    return (
      <Shell compositeStatus="loading">
        <p
          aria-busy="true"
          className="text-muted-foreground text-sm"
          role="status"
        >
          Loading weekly macro re-entry checklist…
        </p>
      </Shell>
    );
  }

  if (state.type === "forbidden") {
    return (
      <Shell compositeStatus="forbidden">
        <OperatorAccessRequired feature="market-context" />
      </Shell>
    );
  }

  if (state.type === "error") {
    return (
      <Shell compositeStatus="error">
        <p className="text-sm" role="alert">
          Macro re-entry checklist did not load: {state.message}
        </p>
        <Button
          className="min-h-11"
          onClick={() => void load()}
          variant="outline"
        >
          <RotateCcw aria-hidden="true" className="size-4" />
          Retry now
        </Button>
      </Shell>
    );
  }

  const { data } = state;
  return (
    <Shell
      actions={
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() => void load()}
          variant="outline"
        >
          <RotateCcw aria-hidden="true" className="size-4" />
          Refresh
        </Button>
      }
      badge={
        <StatusBadge
          data-macro-reentry-composite={data.status}
          status={COMPOSITE_TONE[data.status]}
        >
          {compositeLabel(data)}
        </StatusBadge>
      }
      borderClass={COMPOSITE_BORDER[data.status]}
      compositeStatus={data.status}
    >
      {state.refreshError === undefined ? null : (
        <p className="text-destructive text-sm" role="alert">
          Refresh failed; showing the last loaded data. {state.refreshError}
        </p>
      )}
      {data.skewReason === null ? null : (
        <p
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-700 text-xs dark:text-amber-300"
          data-macro-reentry-skew=""
          role="status"
        >
          {data.skewReason}
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <DxyPanel limitDays={data.staleLimitDays} signal={data.signals.dxy} />
        <HyOasPanel
          limitDays={data.staleLimitDays}
          signal={data.signals.hyOas}
        />
        <KreVsSpyPanel
          limitDays={data.staleLimitDays}
          signal={data.signals.kreVsSpy}
        />
      </div>
      <div className="space-y-1 border-border border-t pt-3 text-muted-foreground text-xs">
        <p className="tabular-nums">
          As of {data.asOf} · Freshness limit {data.staleLimitDays} calendar
          days · Research grade: {data.researchGrade} · Source: Jay Medrow
          3-signal weekly turn checklist.
        </p>
        <p data-macro-reentry-guardrail="">{data.researchOnlyNote}</p>
      </div>
    </Shell>
  );
};
