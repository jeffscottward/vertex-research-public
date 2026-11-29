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

const LAB_STATUS_TIME = `${labDaysAgo(0)}T14:30:00.000Z`;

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
      failed: 0,
      group: "operations",
      href: "/agents",
      id: "agent-tasks",
      name: "Agent tasks",
      state: "attention",
      summary: "2 active, 1 needing review or blocked, 0 failed in last 24h",
      total: 11,
      updatedAt: LAB_STATUS_TIME,
    },
    {
      active: 4,
      attention: 0,
      breakdown: [
        { count: 2, label: "Live candidate", tone: "success" },
        { count: 2, label: "Paper", tone: "info" },
        { count: 3, label: "Backtested", tone: "info" },
      ],
      failed: 0,
      group: "strategies",
      href: "/library",
      id: "strategies",
      name: "Strategies",
      state: "healthy",
      summary: "7 strategies (2 live candidate, 2 paper, 3 backtested)",
      total: 7,
      updatedAt: LAB_STATUS_TIME,
    },
    {
      active: 3,
      attention: 0,
      breakdown: [{ count: 3, label: "Active", tone: "success" }],
      failed: 0,
      group: "alerts",
      href: "/price-alerts",
      id: "price-alerts",
      name: "Price alerts",
      state: "healthy",
      summary: "3 active, 0 triggered, 0 with delivery failures",
      total: 3,
      updatedAt: LAB_STATUS_TIME,
    },
  ],
  overall: {
    counts: {
      degraded: 1,
      idle: 1,
      operational: 3,
      outage: 0,
      total: 5,
      unconfigured: 0,
    },
    entityTotals: {
      active: 9,
      attention: 1,
      failed: 0,
      totalRecords: 21,
      trackedTypes: 3,
    },
    headline: "1 service degraded: QuantData options & flow feed",
    state: "degraded",
  },
  services: [
    {
      group: "control_plane",
      href: "/connections",
      id: "postgres-storage",
      lastCheckedAt: LAB_STATUS_TIME,
      metrics: [
        { label: "Healthy repos", value: "9/9" },
        { label: "Max latency", value: "4 ms" },
      ],
      name: "PostgreSQL & governed stores",
      nextStep: "No action needed",
      reason: "9 of 9 governed repositories answered (max 4 ms)",
      since: LAB_STATUS_TIME,
      state: "operational",
      subItems: [],
    },
    {
      group: "execution_infra",
      href: "/deployments",
      id: "quantvps-stack",
      lastCheckedAt: LAB_STATUS_TIME,
      metrics: [
        { label: "Host", value: "demo-quantvps" },
        { label: "Running", value: "2/2" },
        { label: "Snapshot age", value: "10s" },
      ],
      name: "QuantVPS execution stack",
      nextStep: "No action needed",
      reason: "2/2 QuantVPS services running on demo-quantvps (age 10s)",
      since: LAB_STATUS_TIME,
      state: "operational",
      subItems: [
        {
          detail: "Running (healthy)",
          id: "deploy-exec-node",
          name: "exec-node",
          since: LAB_STATUS_TIME,
          state: "operational",
        },
        {
          detail: "Running (healthy)",
          id: "deploy-vertex-web",
          name: "vertex-web",
          since: LAB_STATUS_TIME,
          state: "operational",
        },
      ],
    },
    {
      group: "market_feeds",
      href: "/connections",
      id: "feed-quantdata",
      lastCheckedAt: LAB_STATUS_TIME,
      metrics: [
        { label: "Configured", value: "Yes" },
        { label: "Issues", value: "1" },
      ],
      name: "QuantData options & flow feed",
      nextStep: "Inspect failing samples and rate limits on /connections",
      reason: "1 flow collector is pacing after HTTP 429",
      since: LAB_STATUS_TIME,
      state: "degraded",
      subItems: [
        {
          detail: "HTTP 429 pacing on gex collector",
          id: "issue-gex",
          name: "gex",
          since: LAB_STATUS_TIME,
          state: "degraded",
        },
      ],
    },
    {
      group: "engines_timers",
      href: "/engines",
      id: "rig-engines",
      lastCheckedAt: LAB_STATUS_TIME,
      metrics: [
        { label: "Active OK", value: "3/3" },
        { label: "Failed", value: "0" },
      ],
      name: "Rig trading engine timers",
      nextStep: "No action needed",
      reason: "All 3 rig trading-engine timers active and healthy",
      since: LAB_STATUS_TIME,
      state: "operational",
      subItems: [],
    },
    {
      group: "capabilities",
      href: "/modules",
      id: "capability-analytics",
      lastCheckedAt: LAB_STATUS_TIME,
      metrics: [
        { label: "Port", value: "Product analytics port" },
        { label: "Mode", value: "Disabled" },
      ],
      name: "Product analytics",
      nextStep:
        "Enable capability credentials when required for this deployment",
      reason:
        "Product analytics port is disabled in current environment configuration",
      since: null,
      state: "idle",
      subItems: [],
    },
  ],
};
