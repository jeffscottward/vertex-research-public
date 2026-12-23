import type {
  MarginAlertMessage,
  MarginDataState,
  MarginUseLevel,
} from "./contracts/margin-alert.ts";
import type { PortfolioMonitorOutput } from "./contracts/portfolio-monitor.ts";
import {
  isNyseTradingDay,
  nyseCloseMinute,
  utcDayOfIso,
} from "./nyse-calendar.ts";
import { newYorkClock } from "./signal-alerts.ts";

// Pure margin assessment and incident transitions for the read-only margin alert
// (docs/vertex-rebuild/margin-alert.md). The Portfolio page uses the same assessment. These are
// alert thresholds only: no order gate, size, cap or kill switch reads them.

export const MARGIN_ALERT_MONITOR = "margin-use";
const MARGIN_ALERT_IN_FLIGHT_LEASE_MS = 60_000;

/** Maintenance margin as a percent of equity with loan value. IBKR can liquidate at 100%. */
const MARGIN_WARNING_PCT = 50;
const MARGIN_WARNING_CLEAR_PCT = 45;
const MARGIN_CRITICAL_PCT = 80;
const MARGIN_CRITICAL_CLEAR_PCT = 75;

/**
 * IBKR sends changed account values about every 3 minutes, so with open positions this many
 * minutes without one in the regular session means that the feed stopped.
 */
const MARGIN_STALE_MINUTES = 20;

const SESSION_OPEN_MINUTE = 9 * 60 + 30;
const SESSION_CLOSE_MINUTE = 16 * 60;
const MINUTE_MS = 60_000;

const WARNING_KEY = "margin-use:warning";
const CRITICAL_KEY = "margin-use:critical";
const STALE_KEY = "margin-data:stale";

export type MarginAssessment = Readonly<{
  accountMode: PortfolioMonitorOutput["account"]["mode"];
  asOf: string | null;
  dataState: MarginDataState;
  staleReason: string | null;
  /** False: some account sent no margin values, so the real use can be higher than `usePct`. */
  useComplete: boolean;
  useLevel: MarginUseLevel | null;
  usePct: number | null;
}>;

/** True when IBKR must have sent account values: open + the stale limit until the NYSE close. */
const isMarginDataDue = (now: Date): boolean => {
  const { day, minute } = newYorkClock(now);
  const utcDay = utcDayOfIso(day);
  return (
    isNyseTradingDay(utcDay) &&
    minute >= SESSION_OPEN_MINUTE + MARGIN_STALE_MINUTES &&
    minute < nyseCloseMinute(utcDay, SESSION_CLOSE_MINUTE)
  );
};

const minutesBetween = (from: string, to: string): number =>
  Math.floor((Date.parse(to) - Date.parse(from)) / MINUTE_MS);

const useOf = (
  maintenance: number,
  equity: number
): Pick<MarginAssessment, "useLevel" | "usePct"> => {
  if (maintenance <= 0) return { useLevel: "ok", usePct: 0 };
  // No equity left behind a margin requirement: worse than 100%, but not a finite percentage.
  if (equity <= 0) return { useLevel: "critical", usePct: null };
  const usePct = (maintenance / equity) * 100;
  if (usePct >= MARGIN_CRITICAL_PCT) return { useLevel: "critical", usePct };
  return { useLevel: usePct >= MARGIN_WARNING_PCT ? "warning" : "ok", usePct };
};

type NoData = Omit<MarginAssessment, "accountMode" | "asOf">;

/** Outside the regular session a missing feed is normal (IBKR resets every night). */
const noData = (staleReason: string, due: boolean): NoData => ({
  dataState: due ? "stale" : "off-hours",
  staleReason: due ? staleReason : null,
  useComplete: false,
  useLevel: null,
  usePct: null,
});

/** No data for `minutes` (null: unknown for how long). A gap below the stale limit waits. */
const outage = (
  reason: string,
  minutes: number | null,
  due: boolean
): NoData =>
  due && minutes !== null && minutes < MARGIN_STALE_MINUTES
    ? { ...noData(reason, false), dataState: "waiting" }
    : noData(minutes === null ? reason : `${reason} (${minutes} min)`, due);

/** The reader gave no usable snapshot since `failedSince`, for example while it restarts. */
export const assessReaderFailure = (
  reason: string,
  failedSince: Date,
  now: Date
): MarginAssessment => ({
  accountMode: null,
  asOf: null,
  ...outage(
    reason,
    minutesBetween(failedSince.toISOString(), now.toISOString()),
    isMarginDataDue(now)
  ),
});

/**
 * Margin use and margin data age of one portfolio snapshot. Ages use the reader's own clock. Stale
 * or missing data has an unknown use, never zero.
 */
export const assessMargin = (
  snapshot: PortfolioMonitorOutput,
  now: Date
): MarginAssessment => {
  const due = isMarginDataDue(now);
  const base = {
    accountMode: snapshot.account.mode,
    asOf: snapshot.status.marginAsOf ?? null,
  };
  const { status, summary } = snapshot;
  if (!status.connected)
    return {
      ...base,
      ...outage(
        snapshot.account.modeError === "mismatch"
          ? "the gateway is logged in to the wrong kind of account"
          : "the IBKR gateway is not connected",
        status.since === null
          ? null
          : minutesBetween(status.since, status.generatedAt),
        due
      ),
    };
  // IBKR applies margin to each account, so a total can hide an account near its limit.
  // Null: no account sent values. Absent: an old reader that sends only totals.
  const values =
    snapshot.highestMarginUse === undefined
      ? summary
      : snapshot.highestMarginUse;
  const equity = values?.equityWithLoanValue ?? null;
  const maintenance = values?.maintMarginReq ?? null;
  if (maintenance === null || equity === null || status.marginAsOf === null)
    return { ...base, ...noData("IBKR sent no margin values", due) };

  const useComplete = snapshot.highestMarginUse?.complete ?? true;
  const use = { ...useOf(maintenance, equity), useComplete };
  // A known high use still counts when another account sent no values; a low one proves nothing.
  if (!useComplete && use.useLevel === "ok")
    return {
      ...base,
      ...noData("IBKR sent no margin values for one of the accounts", due),
    };
  if (status.marginAsOf === undefined)
    return { ...base, dataState: "not-reported", staleReason: null, ...use };
  const age = minutesBetween(status.marginAsOf, status.generatedAt);
  if (age < MARGIN_STALE_MINUTES)
    return { ...base, dataState: "fresh", staleReason: null, ...use };
  if (!due)
    return { ...base, dataState: "off-hours", staleReason: null, ...use };
  // In an account without positions the values can stay the same all day: IBKR sends only changes.
  // `positions` covers one account, so with more accounts an old zero is unknown.
  if (
    maintenance <= 0 &&
    snapshot.positions.length === 0 &&
    snapshot.account.count === 1
  )
    return { ...base, dataState: "fresh", staleReason: null, ...use };
  return {
    ...base,
    ...noData(`the last IBKR account update is ${age} min old`, due),
  };
};

/** Next active keys. Each limit has a lower clear level, and unknown values keep what is active. */
const nextKeysOf = (
  assessment: MarginAssessment,
  activeKeys: readonly string[]
): Readonly<{ next: string[]; raised: string[] }> => {
  const { dataState, useComplete, useLevel, usePct } = assessment;
  const raised: string[] = [];
  const cleared = new Set<string>();
  if (dataState === "stale") raised.push(STALE_KEY);
  if (useComplete && (dataState === "fresh" || dataState === "not-reported"))
    cleared.add(STALE_KEY);
  if (useLevel === "critical") raised.push(CRITICAL_KEY);
  if (useLevel === "critical" || useLevel === "warning")
    raised.push(WARNING_KEY);
  if (useComplete && usePct !== null) {
    if (usePct < MARGIN_CRITICAL_CLEAR_PCT) cleared.add(CRITICAL_KEY);
    if (usePct < MARGIN_WARNING_CLEAR_PCT) cleared.add(WARNING_KEY);
  }
  const kept = activeKeys.filter((key) => !cleared.has(key));
  return {
    next: [...new Set([...kept, ...raised])].sort(),
    raised: raised.filter((key) => !activeKeys.includes(key)),
  };
};

const useText = (assessment: MarginAssessment): string => {
  if (assessment.usePct !== null)
    return `${assessment.useComplete ? "" : "at least "}${assessment.usePct.toFixed(1)}% of equity`;
  return "above equity";
};

/** One printable-ASCII message: percentages and times, never money amounts or account codes. */
export const formatMarginAlert = (
  kind: MarginAlertMessage["kind"],
  assessment: MarginAssessment
): MarginAlertMessage => {
  const { accountMode, asOf, staleReason, useLevel } = assessment;
  const use = useText(assessment);
  const footer = [
    ...(asOf === null
      ? []
      : [`Margin data as of ${asOf.slice(0, 16).replace("T", " ")} UTC.`]),
    `Account: ${accountMode ?? "mode not reported by the reader"}. Read-only alert: no order was changed. Details: /portfolio`,
  ];
  if (kind === "recovery")
    return {
      body: [`Maintenance margin: ${use}.`, ...footer].join("\n"),
      kind,
      title: "Vertex: margin alert cleared",
    };
  if (staleReason !== null)
    return {
      body: [
        `No current margin values: ${staleReason}.`,
        "Check the IBKR gateway before you rely on the margin numbers.",
        ...footer,
      ].join("\n"),
      kind,
      title: "Vertex: margin data is stale",
    };
  return {
    body: [
      `Maintenance margin: ${use} (warning at ${MARGIN_WARNING_PCT}%, critical at ${MARGIN_CRITICAL_PCT}%).`,
      "At 100% IBKR can liquidate positions.",
      ...(assessment.useComplete
        ? []
        : [
            "One of the accounts sent no margin values, so the real use can be higher.",
          ]),
      ...footer,
    ].join("\n"),
    kind,
    title: `Vertex: margin use ${use} (${useLevel})`,
  };
};

export type MarginAlertDiff =
  | Readonly<{
      action: "alert" | "recovery";
      message: MarginAlertMessage;
      nextActiveKeys: string[];
    }>
  | Readonly<{
      action: "noop" | "in-flight" | "prune-active" | "clear-pending";
      message: null;
      nextActiveKeys: string[];
    }>;

/**
 * Incident transition on the shared monitor state: one alert per newly crossed limit, silence while
 * it stays active, and one recovery when everything is clear. An undelivered alert is sent again.
 */
export const diffMarginAlert = (
  assessment: MarginAssessment,
  state: Readonly<{
    activeKeys: readonly string[];
    pendingEventId: string | null;
    updatedAt: Date;
  }> | null,
  now: Date
): MarginAlertDiff => {
  const active = [...(state?.activeKeys ?? [])].sort();
  const pending = state !== null && state.pendingEventId !== null;
  if (
    pending &&
    now.getTime() - state.updatedAt.getTime() < MARGIN_ALERT_IN_FLIGHT_LEASE_MS
  )
    return { action: "in-flight", message: null, nextActiveKeys: active };
  const { next, raised } = nextKeysOf(assessment, active);
  if (raised.length > 0)
    return {
      action: "alert",
      message: formatMarginAlert("alert", assessment),
      nextActiveKeys: next,
    };
  if (next.length === 0 && active.length > 0)
    return {
      action: "recovery",
      message: formatMarginAlert("recovery", assessment),
      nextActiveKeys: [],
    };
  if (next.length < active.length)
    return { action: "prune-active", message: null, nextActiveKeys: next };
  return {
    action: pending ? "clear-pending" : "noop",
    message: null,
    nextActiveKeys: active,
  };
};
