import type {
  SystemServiceGroup,
  SystemServiceItem,
  SystemServiceState,
} from "../contracts/system-status.ts";
import type {
  SystemStatusProbe,
  SystemStatusStatusCounts,
} from "../system-status.ts";

export type FailedProbe = Exclude<SystemStatusProbe<unknown>, { kind: "ok" }>;

export const NO_ACTION = "No action needed";
export const SUB_ITEM_LIMIT = 120;
export const HOUR_MS = 60 * 60 * 1000;
// Failed backtest runs, campaigns and agent tasks count as failures for this window. The server
// passes its start to the count reads.
// A record feed whose newest collector record is older than this has no current evidence. The
// collectors run in market sessions, and 96 hours covers a three-day weekend: from the Friday
// close (16:00 New York time) to the Tuesday open (09:30) is 89.5 hours.
export const FEED_RECORD_MAX_AGE_HOURS = 96;
// `z.iso.datetime()` accepts four-digit years only. A time outside (0, year 10000) is not sent.
const ISO_END_MS = Date.UTC(10_000, 0, 1);

export const clampText = (value: string, max: number): string => {
  const clean = value.replace(/\s+/gu, " ").trim();
  if (clean.length === 0) return "No detail reported by source";
  return clean.length <= max ? clean : clean.slice(0, max);
};

const msToIsoOrNull = (ms: number): string | null =>
  ms > 0 && ms < ISO_END_MS ? new Date(ms).toISOString() : null;

export const toIsoOrNull = (value: string | null): string | null =>
  value === null ? null : msToIsoOrNull(Date.parse(value));

export const dateToIsoOrNull = (value: Date | null): string | null =>
  value === null ? null : msToIsoOrNull(value.getTime());

export const newestIso = (
  values: readonly (string | null)[]
): string | null => {
  let bestMs = 0;
  for (const value of values) {
    const ms = value === null ? 0 : Date.parse(value);
    if (ms > bestMs && ms < ISO_END_MS) bestMs = ms;
  }
  return msToIsoOrNull(bestMs);
};

// A time for a metric or a text: "2026-11-23 15:59 UTC".
export const utcMinuteText = (iso: string | null): string =>
  iso === null
    ? "no time reported"
    : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

export const plural = (
  count: number,
  singular: string,
  pluralWord?: string
): string =>
  `${count} ${count === 1 ? singular : (pluralWord ?? `${singular}s`)}`;

export const statusCountMap = (
  sample: SystemStatusStatusCounts
): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const entry of sample.counts) {
    counts.set(entry.status, (counts.get(entry.status) ?? 0) + entry.count);
  }
  return counts;
};

export const statusTotal = (sample: SystemStatusStatusCounts): number =>
  sample.counts.reduce((sum, entry) => sum + entry.count, 0);

export const statusNewest = (sample: SystemStatusStatusCounts): string | null =>
  newestIso(sample.counts.map((entry) => entry.newestAt));

export const PROBLEM_STATES: readonly SystemServiceState[] = [
  "degraded",
  "outage",
];

// A service is at least `degraded` while one of its own sub-items reports a problem.
export const withSubItemFloor = (
  service: SystemServiceItem
): SystemServiceItem => {
  const problems = service.subItems.filter((item) =>
    PROBLEM_STATES.includes(item.state)
  ).length;
  if (problems === 0 || PROBLEM_STATES.includes(service.state)) return service;
  return {
    ...service,
    nextStep:
      "Open the details of this row and review the sub-items that report a problem",
    reason: clampText(
      `${plural(problems, "sub-item reports", "sub-items report")} a problem. ${service.reason}`,
      380
    ),
    state: "degraded",
  };
};

export type ServiceMeta = Readonly<{
  errorNextStep: string;
  errorState: "degraded" | "outage";
  group: SystemServiceGroup;
  href: string | null;
  id: string;
  name: string;
  unconfiguredNextStep: string;
}>;

export const inactiveService = (
  meta: ServiceMeta,
  probe: FailedProbe
): SystemServiceItem => {
  const base = {
    group: meta.group,
    href: meta.href,
    id: meta.id,
    name: meta.name,
    since: null,
    subItems: [],
  };
  if (probe.kind === "unconfigured") {
    return {
      ...base,
      metrics: [{ label: "Server configuration", value: "Absent" }],
      nextStep: meta.unconfiguredNextStep,
      reason: clampText(probe.reason, 380),
      state: "unconfigured",
    };
  }
  return {
    ...base,
    metrics: [
      {
        label: "Probe",
        value: meta.errorState === "outage" ? "No answer" : "Read failed",
      },
    ],
    nextStep: meta.errorNextStep,
    reason: clampText(probe.message, 380),
    state: meta.errorState,
  };
};
