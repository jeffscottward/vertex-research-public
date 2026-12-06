import type {
  ConnectivityHealthOutput,
  ConnectivityIssue,
} from "../contracts/connectivity.ts";
import type { CapabilityProjection } from "../contracts/dashboard.ts";
import type {
  SystemServiceItem,
  SystemServiceState,
  SystemServiceSubItem,
  SystemStatusMetric,
} from "../contracts/system-status.ts";
import { ibkrGatewayHealth } from "../service-health.ts";
import type {
  SystemStatusConnectivitySample,
  SystemStatusFeedRecords,
  SystemStatusIbkrMonitorSample,
  SystemStatusProbe,
} from "../system-status.ts";
import {
  clampText,
  dateToIsoOrNull,
  FEED_RECORD_MAX_AGE_HOURS,
  HOUR_MS,
  inactiveService,
  NO_ACTION,
  newestIso,
  plural,
  SUB_ITEM_LIMIT,
  toIsoOrNull,
  utcMinuteText,
} from "./helpers.ts";

type RecordFeedSpec = Readonly<{
  id: string;
  name: string;
  providerId: string;
  repository: "flow" | "openbb";
}>;

export const RECORD_FEEDS: readonly RecordFeedSpec[] = [
  {
    id: "feed-quantdata",
    name: "QuantData options & flow feed",
    providerId: "quantdata",
    repository: "flow",
  },
  {
    id: "feed-openbb",
    name: "OpenBB research ingestion",
    providerId: "openbb",
    repository: "openbb",
  },
  {
    id: "feed-ibkr-history",
    name: "IBKR history & order flow feed",
    providerId: "ibkr-history",
    repository: "flow",
  },
];

const NO_FEED_RECORDS: SystemStatusFeedRecords = { count: 0, newestAt: null };

const issueSubItem = (issue: ConnectivityIssue): SystemServiceSubItem => ({
  // The message is a stored collector error text. Operators already read it on the Connections
  // page. The time is the last failure, not the start of the failing state, so it is text here.
  detail: clampText(
    `Last failure ${utcMinuteText(dateToIsoOrNull(issue.lastFailureAt))}: ${issue.message}`,
    280
  ),
  id: clampText(`issue-${issue.key}`, 120),
  name: clampText(issue.source, 120),
  since: null,
  state: issue.category === "auth_failed" ? "outage" : "degraded",
});

type FeedVerdict = Readonly<{
  nextStep: string;
  reason: string;
  state: SystemServiceState;
}>;

// The state of a record feed whose provider is in the connectivity result. Recorded problems
// come first; then the feed needs a record of its own that is not older than the limit.
const recordFeedVerdict = (
  provider: ConnectivityHealthOutput["providers"][number],
  records: SystemStatusFeedRecords,
  newestRecord: string | null,
  checkedAtMs: number,
  repositoryName: string
): FeedVerdict => {
  // A stored collector summary. Operators already read it on the Connections page.
  const reason = `${provider.summary} (${plural(records.count, "collector record")} of this feed read)`;
  if (provider.status === "not_configured") {
    return {
      nextStep: "Add the provider credentials to the server configuration",
      reason,
      state: "unconfigured",
    };
  }
  if (provider.status === "auth_failed") {
    return {
      nextStep: "Rotate the provider credentials, then check /connections",
      reason,
      state: "outage",
    };
  }
  if (provider.status === "degraded") {
    return {
      nextStep: "Review the failing samples and rate limits on /connections",
      reason,
      state: "degraded",
    };
  }
  if (records.count === 0) {
    return {
      nextStep: "Check that the collector timer of this feed runs",
      reason: `The ${repositoryName} repository answered with no collector record of this feed; no result of this feed is recorded`,
      state: "idle",
    };
  }
  if (newestRecord === null) {
    // The real repositories always return a date; a source that does not is named, not hidden.
    return {
      nextStep: "Check that the collector of this feed writes a record time",
      reason: `${plural(records.count, "collector record")} of this feed read, none with a readable time`,
      state: "idle",
    };
  }
  if (
    checkedAtMs - Date.parse(newestRecord) >
    FEED_RECORD_MAX_AGE_HOURS * HOUR_MS
  ) {
    return {
      nextStep: "Check that the collector timer of this feed runs",
      reason: `No collector record in the last ${FEED_RECORD_MAX_AGE_HOURS} hours (newest: ${utcMinuteText(newestRecord)})`,
      state: "idle",
    };
  }
  return { nextStep: NO_ACTION, reason, state: "operational" };
};

export const buildRecordFeedService = (
  spec: RecordFeedSpec,
  connectivity: SystemStatusProbe<SystemStatusConnectivitySample>,
  checkedAtMs: number
): SystemServiceItem => {
  const base = {
    group: "market_feeds",
    href: "/connections",
    id: spec.id,
    name: spec.name,
  } as const;
  if (connectivity.kind !== "ok") {
    return inactiveService(
      {
        ...base,
        errorNextStep:
          "Open /connections and check the connectivity storage reads",
        errorState: "degraded",
        unconfiguredNextStep:
          "Wire the connectivity read in the request-scope database bindings",
      },
      connectivity
    );
  }

  const sample = connectivity.value;
  const repositoryName = spec.repository === "flow" ? "flow" : "OpenBB";
  // Each flow feed reads the records of its own provider, never the sum of the repository.
  const records =
    spec.repository === "openbb"
      ? sample.openbbRuns
      : sample.flowRecords === null
        ? null
        : (sample.flowRecords[spec.providerId] ?? NO_FEED_RECORDS);
  if (records === null) {
    return {
      ...base,
      metrics: [{ label: "Repository", value: "Not wired" }],
      nextStep: `Wire the ${repositoryName} repository in the request-scope database bindings`,
      reason: `The ${repositoryName} repository is not wired on this server; no collector record of this feed was read`,
      since: null,
      state: "unconfigured",
      subItems: [],
    };
  }

  const provider = sample.health.providers.find(
    (entry) => entry.id === spec.providerId
  );
  const issues = sample.health.issues.filter(
    (issue) => issue.provider === spec.providerId
  );
  const newestRecord = toIsoOrNull(records.newestAt);
  const verdict: FeedVerdict =
    provider === undefined
      ? {
          nextStep: "Open /connections to review the feed diagnostics",
          reason: `The connectivity result has no entry for provider ${spec.providerId}; ${plural(records.count, "collector record")} of this feed read`,
          state: "not_probed",
        }
      : recordFeedVerdict(
          provider,
          records,
          newestRecord,
          checkedAtMs,
          repositoryName
        );

  const metrics: SystemStatusMetric[] = [
    {
      label: "Server configuration",
      value:
        provider === undefined
          ? "Not reported by the connectivity result"
          : provider.configured
            ? "Present"
            : "Absent",
    },
    { label: "Records read", value: String(records.count) },
    {
      label: "Newest record",
      value: records.count === 0 ? "None read" : utcMinuteText(newestRecord),
    },
    { label: "Recorded issues", value: String(issues.length) },
  ];
  if (issues.length > 0) {
    metrics.push({
      label: "Last failure",
      value: utcMinuteText(
        newestIso(issues.map((issue) => dateToIsoOrNull(issue.lastFailureAt)))
      ),
    });
  }

  return {
    ...base,
    metrics,
    nextStep: verdict.nextStep,
    reason: clampText(verdict.reason, 380),
    // The records report the last failure, not the start of the failing state.
    since: null,
    state: verdict.state,
    subItems: issues.slice(0, SUB_ITEM_LIMIT).map(issueSubItem),
  };
};

// The first four steps are `ibkrGatewayHealth` (service-health.ts), the rule of the Portfolio
// page: mode mismatch, gateway starting, gateway disconnected, stale data. The fifth step is a
// rule of this page only: a live gateway with current data and no stated account mode is degraded.
export const buildIbkrMonitorService = (
  probe: SystemStatusProbe<SystemStatusIbkrMonitorSample>
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep:
          "Check the ibkr-monitor loopback service and the IB Gateway connection",
        errorState: "outage",
        group: "market_feeds",
        href: "/portfolio",
        id: "feed-ibkr-monitor",
        name: "IBKR read-only monitor",
        unconfiguredNextStep:
          "Configure IBKR_MONITOR_URL to read the IBKR gateway state",
      },
      probe
    );
  }

  const data = probe.value;
  const modeText =
    data.mode ?? `not stated (${data.modeError ?? "no reason reported"})`;
  const gatewaySince = toIsoOrNull(data.since);
  let state: SystemServiceState = "operational";
  let reason = `Gateway live (${modeText} account); the last IBKR data is at most ${data.staleAfterSeconds} s old`;
  let nextStep = NO_ACTION;
  // `data.since` is the start of the gateway state. It is the start of the shown state only when
  // the gateway state alone decides it (connecting, disconnected). A mode problem, stale data or
  // their end may come after the gateway start, so the other states have no `since`.
  let gatewayStateShown = false;
  const health = ibkrGatewayHealth(data);
  if (health === "mode_mismatch") {
    state = "outage";
    reason =
      "IBKR account mode mismatch: the configured mode and the IBKR account list disagree; account data is withheld";
    nextStep =
      "Open /portfolio and check the IBKR gateway trading mode before any session";
  } else if (health === "starting") {
    state = "degraded";
    gatewayStateShown = true;
    reason = "The IBKR gateway is connecting; the bridge retries";
    nextStep = "Open /portfolio to follow the gateway connection";
  } else if (health === "disconnected") {
    state = "outage";
    gatewayStateShown = true;
    reason = "The IBKR gateway is disconnected; the bridge retries";
    nextStep =
      "Open /portfolio for the gateway state and the human recovery step";
  } else if (health === "stale") {
    state = "degraded";
    reason = `The gateway is live and the last IBKR data is older than ${data.staleAfterSeconds} s, or the bridge reports no data time`;
    nextStep = "Check the IBKR bridge on /portfolio";
  } else if (data.mode === null) {
    state = "degraded";
    reason = `The gateway is live and the IBKR account mode is ${modeText}`;
    nextStep = "Check the IBKR monitor mode configuration on /portfolio";
  }

  return {
    group: "market_feeds",
    href: "/portfolio",
    id: "feed-ibkr-monitor",
    metrics: [
      { label: "Gateway", value: data.gateway },
      { label: "Account mode", value: clampText(modeText, 120) },
      { label: "Freshness", value: data.stale ? "Stale" : "Current" },
      { label: "Gateway state since", value: utcMinuteText(gatewaySince) },
    ],
    name: "IBKR read-only monitor",
    nextStep,
    reason,
    since: gatewayStateShown ? gatewaySince : null,
    state,
    subItems: [],
  };
};

// The portfolio snapshot endpoint has no recorded result and this page does not call it.
export const buildPortfolioSnapshotService = (
  configured: boolean
): SystemServiceItem => ({
  group: "market_feeds",
  href: "/portfolio",
  id: "feed-portfolio-monitor",
  metrics: [
    { label: "Server configuration", value: configured ? "Present" : "Absent" },
  ],
  name: "IBKR portfolio snapshot service",
  nextStep: configured
    ? "Open /portfolio to read the live snapshot"
    : "Set VERTEX_PORTFOLIO_URL in the server environment to enable this endpoint",
  reason: configured
    ? "VERTEX_PORTFOLIO_URL is configured; this page has no check for the portfolio snapshot endpoint"
    : "VERTEX_PORTFOLIO_URL is not configured on this server",
  since: null,
  state: configured ? "not_probed" : "unconfigured",
  subItems: [],
});

export const buildCapabilityServices = (
  capabilities: CapabilityProjection
): readonly SystemServiceItem[] => {
  const entries: readonly Readonly<{
    enabled: boolean;
    id: string;
    name: string;
  }>[] = [
    {
      enabled: capabilities.ai,
      id: "capability-ai",
      name: "AI research assistant",
    },
    {
      enabled: capabilities.emailDelivery,
      id: "capability-email",
      name: "Email delivery",
    },
    {
      enabled: capabilities.analytics,
      id: "capability-analytics",
      name: "Product analytics",
    },
    {
      enabled: capabilities.telemetryExport,
      id: "capability-telemetry",
      name: "Telemetry export",
    },
  ];

  return entries.map((entry) => ({
    group: "capabilities",
    // No portal page shows the capability switches.
    href: null,
    id: entry.id,
    metrics: [
      { label: "Switch", value: entry.enabled ? "On" : "Off" },
      { label: "Probe", value: "None on this page" },
    ],
    name: entry.name,
    nextStep: entry.enabled
      ? "Use the capability once to confirm that it works"
      : "Switch the capability on in capabilities.yaml when this deployment needs it",
    reason: entry.enabled
      ? `${entry.name} is switched on in capabilities.yaml; this page has no check for it`
      : `${entry.name} is switched off in capabilities.yaml`,
    since: null,
    state: entry.enabled ? "not_probed" : "unconfigured",
    subItems: [],
  }));
};
