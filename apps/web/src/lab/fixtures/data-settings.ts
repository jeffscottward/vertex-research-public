// What: UI lab fixtures for Data & Ops and Settings pages: audit projections, gateways, modules,
// the Demo Analyst account (profile, addresses, preferences, sessions) and a fictional user directory.
// Every value is deterministic and obviously fake. Never put real account data here.
// Used by: apps/web/src/lab/entries/data-settings.tsx.
import type {
  AccountProfileOutput,
  AddressOutput,
  AdminUserSummaryOutput,
  AdminUsersListOutput,
  PreferencesOutput,
  SystemStatusOverviewOutput,
} from "@darkfactory/api";
import {
  type BrokerRecoveryStatus,
  computeExecutionProjectionHash,
  type ExecutionProjection,
  type ModuleManifest,
  ModuleManifestSchema,
  type VertexGatewayBinding,
} from "@darkfactory/api/vertex";

import type { SecuritySessions } from "../../components/account/security-client.ts";
import type { ExperienceScope } from "../../features/experience/ports.ts";
import { LAB_ACCOUNT, labDaysAgo } from "./core.ts";

/** Nanosecond Vertex timestamp on a lab day, e.g. labStamp(2, "14:30:00"). */
const labStamp = (daysAgo: number, time: string): string =>
  `${labDaysAgo(daysAgo)}T${time}.000000000Z`;

const labDate = (daysAgo: number): Date =>
  new Date(`${labDaysAgo(daysAgo)}T12:00:00.000Z`);

export const LAB_SCOPE: ExperienceScope = {
  accountAlias: LAB_ACCOUNT.id,
  environment: "paper",
};

// --- Audit ------------------------------------------------------------------

type AuditDraft = Readonly<{
  symbolIntent: string;
  status: "filled" | "partially-filled" | "submitted" | "cancelled";
  quantity: string;
  filled: string;
  day: number;
  time: string;
}>;

const AUDIT_DRAFTS: readonly AuditDraft[] = [
  {
    day: 3,
    filled: "4",
    quantity: "4",
    status: "filled",
    symbolIntent: "spy-call-spread",
    time: "14:31:05",
  },
  {
    day: 2,
    filled: "2",
    quantity: "6",
    status: "partially-filled",
    symbolIntent: "qqq-put-spread",
    time: "15:02:44",
  },
  {
    day: 1,
    filled: "0",
    quantity: "2",
    status: "submitted",
    symbolIntent: "nvda-iron-condor",
    time: "16:45:10",
  },
  {
    day: 0,
    filled: "0",
    quantity: "3",
    status: "cancelled",
    symbolIntent: "gld-call-spread",
    time: "13:15:30",
  },
];

const PLACEHOLDER_HASH = "0".repeat(64);

const auditDraft = (
  draft: AuditDraft,
  index: number,
  previousEventHash: string | null
): ExecutionProjection => {
  const sequence = String(index + 1);
  const occurredAt = labStamp(draft.day, draft.time);
  return {
    projectionId: `demo-projection-${sequence}`,
    schemaVersion: "1.0.0",
    ...LAB_SCOPE,
    actorId: "demo-analyst",
    admissionId: `demo-admission-${sequence}`,
    authoritative: false,
    eventHash: PLACEHOLDER_HASH,
    expiresAt: labStamp(draft.day - 1, draft.time),
    idempotencyKey: `demo-key-${sequence}`,
    occurredAt,
    ownerEpoch: "1",
    policyVersion: "1.0.0",
    previousEventHash,
    receipt: {
      auditEventIds: [`demo-event-${sequence}`],
      brokerOrderRef: `demo-order-${sequence}`,
      environment: "paper",
      errorClass: null,
      filledQuantity: draft.filled,
      intentId: `demo-intent-${draft.symbolIntent}`,
      lastReconciledAt: occurredAt,
      observationOnly: true,
      remainingQuantity: String(Number(draft.quantity) - Number(draft.filled)),
      schemaVersion: "1.0.0",
      status: draft.status,
      submissionKey: `demo-submission-${sequence}`,
      totalQuantity: draft.quantity,
    },
    receivedAt: occurredAt,
    reservationAuthority: "native-owner-only",
    reviewedArtifactSha256: "d".repeat(64),
    sequence,
    sourceKind: "paper-simulation",
    strategyVersion: "demo-momentum-v1",
    streamId: "demo-stream-1",
  };
};

/** A hash-chained paper execution stream (the guard verifies every eventHash). */
export const labAuditProjections = async (): Promise<
  readonly ExecutionProjection[]
> => {
  const chain: ExecutionProjection[] = [];
  for (const [index, draft] of AUDIT_DRAFTS.entries()) {
    const value = auditDraft(draft, index, chain.at(-1)?.eventHash ?? null);
    chain.push({
      ...value,
      eventHash: await computeExecutionProjectionHash(value),
    });
  }
  return chain;
};

// --- Connections ------------------------------------------------------------

export const LAB_GATEWAYS: readonly VertexGatewayBinding[] = [
  {
    accountAlias: LAB_ACCOUNT.id,
    environment: "paper",
    gatewayId: "demo-gateway-paper",
  },
  {
    accountAlias: LAB_ACCOUNT.id,
    environment: "paper",
    gatewayId: "demo-gateway-backup",
  },
];

export const labGatewayStatus = (
  gateway: Readonly<{ gatewayId: string; environment: "paper" | "live" }>
): BrokerRecoveryStatus => ({
  brokerHandshake: "authenticated",
  environment: gateway.environment,
  gatewayId: gateway.gatewayId,
  infrastructure: "observed",
  lastHumanRequestId: "demo-request-1",
  observedAt: labStamp(0, "19:58:12"),
  reasonCodes: ["connectivity-observed"],
  recovery: "completed",
  schemaVersion: "1.0.0",
  statusId: `demo-status-${gateway.gatewayId}`,
  trading: "disabled",
});

// --- Modules ----------------------------------------------------------------

const moduleManifest = (
  moduleId: string,
  capability: "research" | "market-data-read" | "backtest" | "chart-render",
  lifecycleState: "active-read-only" | "shadow" | "candidate",
  runtime: "civet-cloudflare" | "python-external" | "rust-external",
  digit: string
): ModuleManifest =>
  ModuleManifestSchema.parse({
    artifactDigest: digit.repeat(64),
    capabilities: [capability],
    dataRequirements: [
      {
        entitlementPolicyId: "demo-policy-1",
        kind: "candles",
        maximumAgeMs: 60_000,
        pointInTimeRequired: true,
      },
    ],
    inputSchemaVersion: "1.0.0",
    lifecycleState,
    moduleId,
    outputSchemaVersion: "1.0.0",
    reasonCodes: ["demo-fixture"],
    riskPolicyVersion: "1.0.0",
    runtime,
    schemaVersion: "1.0.0",
    supportedInstruments: ["etf", "option"],
    version: "1.2.0",
  });

export const LAB_MODULES: readonly ModuleManifest[] = [
  moduleManifest(
    "demo-momentum-scanner",
    "research",
    "active-read-only",
    "civet-cloudflare",
    "a"
  ),
  moduleManifest(
    "demo-bars-reader",
    "market-data-read",
    "active-read-only",
    "rust-external",
    "b"
  ),
  moduleManifest(
    "demo-spread-backtester",
    "backtest",
    "shadow",
    "python-external",
    "c"
  ),
  moduleManifest(
    "demo-chart-renderer",
    "chart-render",
    "candidate",
    "civet-cloudflare",
    "e"
  ),
];

// --- Account ----------------------------------------------------------------

export const LAB_PROFILE: AccountProfileOutput = {
  identity: { email: "demo@example.test", emailVerified: true },
  profile: {
    avatarUrl: null,
    biography: "Fictional analyst used by the Vertex UI lab.",
    businessName: LAB_ACCOUNT.name,
    dateOfBirth: null,
    displayName: "Demo Analyst",
    firstName: "Demo",
    jobTitle: "Research analyst",
    lastName: "Analyst",
    locale: "en-US",
    phone: "+1 555 0100",
    timezone: "America/New_York",
    updatedAt: labDate(12),
  },
};

export const LAB_ADDRESSES: readonly AddressOutput[] = [
  {
    city: "Demo City",
    country: "US",
    createdAt: labDate(90),
    id: "demo-address-1",
    isPrimary: true,
    line1: "100 Example Avenue",
    line2: "Suite 200",
    postalCode: "10001",
    region: "NY",
    type: "work",
    updatedAt: labDate(30),
  },
  {
    city: "Fixture Falls",
    country: "US",
    createdAt: labDate(60),
    id: "demo-address-2",
    isPrimary: false,
    line1: "42 Sample Street",
    line2: null,
    postalCode: "07001",
    region: "NJ",
    type: "home",
    updatedAt: labDate(60),
  },
];

export const LAB_PREFERENCES: PreferencesOutput = {
  analyticsConsent: false,
  density: "default",
  emailNotifications: true,
  fontSize: "default",
  personalizationConsent: true,
  productUpdates: false,
  profileVisibility: "members",
  radius: "small",
  theme: "default-dark",
  updatedAt: labDate(5),
};

export const LAB_SESSIONS: SecuritySessions = {
  currentSessionId: "demo-session-1",
  sessions: [
    {
      createdAt: labDate(1),
      expiresAt: labDate(-6),
      id: "demo-session-1",
      isCurrent: true,
      updatedAt: labDate(0),
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) DemoBrowser/1.0",
    },
    {
      createdAt: labDate(4),
      expiresAt: labDate(-3),
      id: "demo-session-2",
      isCurrent: false,
      updatedAt: labDate(2),
      userAgent: "Mozilla/5.0 (Macintosh) DemoBrowser/1.0",
    },
  ],
};

// --- Administration ---------------------------------------------------------

const labUser = (
  index: number,
  name: string,
  role: "member" | "admin",
  status: "active" | "suspended" | "deactivated",
  jobTitle: string
): AdminUserSummaryOutput => ({
  createdAt: labDate(200 - index * 20),
  email: `${name.toLowerCase().replaceAll(" ", ".")}@example.test`,
  emailVerified: status === "active",
  id: `demo-user-${index}`,
  image: null,
  name,
  profile: {
    avatarUrl: null,
    businessName: LAB_ACCOUNT.name,
    displayName: name,
    jobTitle,
  },
  role,
  status,
});

export const LAB_USERS: AdminUsersListOutput = {
  items: [
    labUser(1, "Demo Analyst", "admin", "active", "Research analyst"),
    labUser(2, "Demo Trader", "member", "active", "Options trader"),
    labUser(3, "Demo Reviewer", "member", "active", "Risk reviewer"),
    labUser(4, "Demo Intern", "member", "suspended", "Summer intern"),
    labUser(5, "Demo Alumni", "member", "deactivated", "Former analyst"),
  ],
  nextCursor: null,
};

// --- System status ----------------------------------------------------------
// Fictional names, with the states, counts and text forms that the evaluator
// (packages/api/src/system-status.ts) writes: the overall counts tally the services below, the
// record sums cover the three record types that were read, and the record type that was not read
// shows as a failed read of the demo store. As in the evaluator, a breakdown has no line with
// count 0, and a snapshot time or a last failure time is a metric: `since` is set only where the
// source reports the start of the state (the demo containers).

const LAB_STATUS_DAY = labDaysAgo(0);
const LAB_STATUS_TIME = `${LAB_STATUS_DAY}T14:30:00.000Z`;
// The evaluator's text form of a time in a metric or a detail text.
const LAB_STATUS_MINUTE = `${LAB_STATUS_DAY} 14:30 UTC`;
const LAB_STATUS_LAST_FAILURE = `${LAB_STATUS_DAY} 14:20 UTC`;

export const LAB_SYSTEM_STATUS: SystemStatusOverviewOutput = {
  checkedAt: LAB_STATUS_TIME,
  entities: [
    {
      active: 2,
      attention: 1,
      breakdown: [
        { count: 2, label: "Running", tone: "info" },
        { count: 1, label: "Needs review", tone: "warning" },
        { count: 8, label: "Succeeded", tone: "success" },
      ],
      capped: false,
      failed: 0,
      group: "operations",
      href: "/agents",
      id: "demo-agent-tasks",
      name: "Demo agent tasks",
      state: "attention",
      summary:
        "2 active, 1 needing review or blocked, 0 failed in the last 24 hours",
      total: 11,
      updatedAt: LAB_STATUS_TIME,
    },
    {
      active: 3,
      attention: 0,
      breakdown: [
        { count: 3, label: "Running", tone: "info" },
        { count: 97, label: "Succeeded", tone: "success" },
      ],
      capped: true,
      failed: 0,
      group: "strategies",
      href: "/backtests",
      id: "demo-backtest-runs",
      name: "Demo backtest runs",
      state: "healthy",
      summary:
        "100 runs read (3 active, 97 succeeded, 0 failed in the last 24 hours); latest 100 rows counted; older rows are not counted",
      total: 100,
      updatedAt: LAB_STATUS_TIME,
    },
    {
      active: null,
      attention: null,
      breakdown: [],
      capped: false,
      failed: null,
      group: "research",
      href: "/research",
      id: "demo-research-papers",
      name: "Demo research papers",
      state: "unread",
      summary: "Not read: Demo research papers list read failed",
      total: null,
      updatedAt: null,
    },
    {
      active: 3,
      attention: 0,
      breakdown: [{ count: 3, label: "Active rules", tone: "success" }],
      capped: false,
      failed: 0,
      group: "alerts",
      href: "/price-alerts",
      id: "demo-price-alerts",
      name: "Demo price alerts",
      state: "healthy",
      summary: "3 active price alert rules of operators",
      total: 3,
      updatedAt: LAB_STATUS_TIME,
    },
    {
      active: null,
      attention: null,
      breakdown: [],
      capped: false,
      failed: null,
      group: "portfolio",
      href: "/drafts",
      id: "demo-order-drafts",
      name: "Demo order drafts",
      state: "unconfigured",
      summary: "The demo order drafts repository is not wired on this server",
      total: null,
      updatedAt: null,
    },
  ],
  overall: {
    counts: {
      degraded: 2,
      idle: 1,
      notProbed: 2,
      operational: 1,
      outage: 0,
      total: 7,
      unconfigured: 1,
    },
    entityTotals: {
      active: 8,
      attention: 1,
      cappedTypes: 1,
      failed: 0,
      totalRecords: 114,
      trackedTypes: 5,
      unreadTypes: 1,
    },
    headline: "2 services degraded: Demo ledger store, Demo options feed",
    state: "degraded",
  },
  services: [
    {
      group: "control_plane",
      href: null,
      id: "demo-ledger-store",
      metrics: [
        { label: "Answered reads", value: "3/5" },
        { label: "Failed reads", value: "1" },
        { label: "Repositories not wired", value: "1" },
      ],
      name: "Demo ledger store",
      nextStep: "Review the failed sub-items and the database migrations",
      reason: "1 record read failed while 3 answered",
      since: null,
      state: "degraded",
      subItems: [
        {
          detail: "Query answered",
          id: "repo-demo-agent-tasks",
          name: "Demo agent tasks",
          since: null,
          state: "operational",
        },
        {
          detail: "Query answered",
          id: "repo-demo-backtest-runs",
          name: "Demo backtest runs",
          since: null,
          state: "operational",
        },
        {
          detail: "Demo research papers list read failed",
          id: "repo-demo-research-papers",
          name: "Demo research papers",
          since: null,
          state: "outage",
        },
        {
          detail: "Query answered",
          id: "repo-demo-price-alerts",
          name: "Demo price alerts",
          since: null,
          state: "operational",
        },
        {
          detail:
            "The demo order drafts repository is not wired on this server",
          id: "repo-demo-order-drafts",
          name: "Demo order drafts",
          since: null,
          state: "unconfigured",
        },
      ],
    },
    {
      group: "execution_infra",
      href: "/deployments",
      id: "demo-execution-host",
      metrics: [
        { label: "Running", value: "2/2" },
        { label: "Snapshot age", value: "10 s" },
        { label: "Snapshot time", value: LAB_STATUS_MINUTE },
        { label: "Freshness", value: "Current" },
        {
          label: "Reported restarts",
          value: "0 in 2 of 2 containers reporting",
        },
        { label: "Log error lines", value: "0 in 2 of 2 logs read" },
      ],
      name: "Demo execution host",
      nextStep: "No action needed",
      reason: "2/2 demo containers running; the snapshot is 10 s old",
      since: null,
      state: "operational",
      subItems: [
        {
          detail: `Running since ${LAB_STATUS_MINUTE} (healthy); 0 restarts, 0 log error lines`,
          id: "deploy-demo-exec-node",
          name: "demo-exec-node",
          since: null,
          state: "operational",
        },
        {
          detail: `Running since ${LAB_STATUS_MINUTE} (healthy); 0 restarts, 0 log error lines`,
          id: "deploy-demo-web",
          name: "demo-web",
          since: null,
          state: "operational",
        },
      ],
    },
    {
      group: "market_feeds",
      href: "/connections",
      id: "demo-options-feed",
      metrics: [
        { label: "Server configuration", value: "Present" },
        { label: "Records read", value: "4" },
        { label: "Newest record", value: LAB_STATUS_MINUTE },
        { label: "Recorded issues", value: "1" },
        { label: "Last failure", value: LAB_STATUS_LAST_FAILURE },
      ],
      name: "Demo options feed",
      nextStep: "Review the failing samples and rate limits on /connections",
      reason:
        "1 demo collector reports a rate limit (4 collector records of this feed read)",
      since: null,
      state: "degraded",
      subItems: [
        {
          detail: `Last failure ${LAB_STATUS_LAST_FAILURE}: HTTP 429 on the demo gex collector`,
          id: "issue-demo-gex",
          name: "demo-gex",
          since: null,
          state: "degraded",
        },
      ],
    },
    {
      group: "market_feeds",
      href: "/portfolio",
      id: "demo-broker-snapshot",
      metrics: [{ label: "Server configuration", value: "Present" }],
      name: "Demo broker snapshot endpoint",
      nextStep: "Open /portfolio to read the live snapshot",
      reason:
        "DEMO_BROKER_URL is configured; this page has no check for the broker snapshot endpoint",
      since: null,
      state: "not_probed",
      subItems: [],
    },
    {
      group: "engines_timers",
      href: "/engines",
      id: "demo-engine-timers",
      metrics: [
        { label: "In order", value: "0/0" },
        { label: "Failed", value: "0" },
        { label: "Timer off", value: "0" },
        { label: "Freshness", value: "Current" },
        { label: "Snapshot time", value: LAB_STATUS_MINUTE },
      ],
      name: "Demo engine timers",
      nextStep: "Check the unit list of the demo engine-status collector",
      reason: "The demo engine status snapshot lists no unit",
      since: null,
      state: "idle",
      subItems: [],
    },
    {
      group: "capabilities",
      href: null,
      id: "demo-capability-mail",
      metrics: [
        { label: "Switch", value: "On" },
        { label: "Probe", value: "None on this page" },
      ],
      name: "Demo mail capability",
      nextStep: "Use the capability once to confirm that it works",
      reason:
        "Demo mail capability is switched on in capabilities.yaml; this page has no check for it",
      since: null,
      state: "not_probed",
      subItems: [],
    },
    {
      group: "capabilities",
      href: null,
      id: "demo-capability-metrics",
      metrics: [
        { label: "Switch", value: "Off" },
        { label: "Probe", value: "None on this page" },
      ],
      name: "Demo metrics capability",
      nextStep:
        "Switch the capability on in capabilities.yaml when this deployment needs it",
      reason: "Demo metrics capability is switched off in capabilities.yaml",
      since: null,
      state: "unconfigured",
      subItems: [],
    },
  ],
};
