import { describe, expect, it } from "vitest";

import {
  SYSTEM_ENTITY_GROUPS,
  SYSTEM_ENTITY_STATES,
  SYSTEM_SERVICE_GROUPS,
  SYSTEM_SERVICE_STATES,
  SYSTEM_STATUS_API_ERRORS,
  SYSTEM_STATUS_OVERALL_STATES,
  SYSTEM_STATUS_TONES,
  SystemEntityItemSchema,
  SystemServiceItemSchema,
  SystemStatusOverviewInputSchema,
  SystemStatusOverviewOutputSchema,
  systemStatusContract,
} from "./system-status.ts";

const service = {
  group: "control_plane" as const,
  href: null,
  id: "postgres-storage",
  metrics: [{ label: "Answered reads", value: "9/9" }],
  name: "PostgreSQL & governed stores",
  nextStep: "No action needed",
  reason: "9 of 9 governed record reads answered",
  since: null,
  state: "operational" as const,
  subItems: [
    {
      detail: "Query answered",
      id: "repo-agent-ops",
      name: "Agent ops ledger",
      since: null,
      state: "operational" as const,
    },
  ],
};

const readEntity = {
  active: 2,
  attention: 1,
  breakdown: [
    { count: 2, label: "Running", tone: "info" as const },
    { count: 1, label: "Needs review", tone: "warning" as const },
  ],
  failed: 0,
  group: "operations" as const,
  href: "/agents",
  id: "agent-tasks",
  name: "Agent tasks",
  state: "attention" as const,
  summary:
    "2 active, 1 needing review or blocked, 0 failed in the last 24 hours",
  total: 3,
  updatedAt: "2026-11-29T02:58:00.000Z",
};

const unreadEntity = {
  ...readEntity,
  active: null,
  attention: null,
  breakdown: [],
  failed: null,
  id: "strategies",
  state: "unread" as const,
  summary: "Not read: Strategy counts read failed",
  total: null,
  updatedAt: null,
};

const overview = {
  checkedAt: "2026-11-29T03:00:00.000Z",
  entities: [readEntity, unreadEntity],
  overall: {
    counts: {
      degraded: 0,
      idle: 0,
      notProbed: 1,
      operational: 1,
      outage: 0,
      total: 2,
      unconfigured: 0,
    },
    entityTotals: {
      active: 2,
      attention: 1,
      failed: 0,
      totalRecords: 3,
      trackedTypes: 2,
      unreadTypes: 1,
    },
    headline: "The 1 probed service is operational; 1 not probed",
    state: "operational" as const,
  },
  services: [
    service,
    {
      ...service,
      href: "/portfolio",
      id: "feed-portfolio-monitor",
      state: "not_probed" as const,
      subItems: [],
    },
  ],
};

describe("system-status contract", () => {
  it("exposes GET /system-status/overview and declares no storage error", () => {
    const meta = systemStatusContract.overview["~orpc"];
    expect(meta.route.method).toBe("GET");
    expect(meta.route.path).toBe("/system-status/overview");
    expect(meta.route.operationId).toBe("systemStatus.overview");
    // A failed probe is a state inside a 200 answer, so only request and access errors exist.
    expect(SYSTEM_STATUS_API_ERRORS).toEqual({
      BAD_REQUEST: { message: "Invalid system status request", status: 400 },
      FORBIDDEN: { message: "Forbidden", status: 403 },
      UNAUTHORIZED: { message: "Authentication required", status: 401 },
    });
  });

  it("names the states of v2: not_probed for a service and unread for a record type", () => {
    expect(SYSTEM_STATUS_OVERALL_STATES).toEqual([
      "operational",
      "degraded",
      "outage",
    ]);
    expect(SYSTEM_SERVICE_STATES).toEqual([
      "operational",
      "degraded",
      "outage",
      "not_probed",
      "idle",
      "unconfigured",
    ]);
    expect(SYSTEM_ENTITY_STATES).toEqual([
      "healthy",
      "attention",
      "failed",
      "unread",
      "idle",
      "unconfigured",
    ]);
    expect(SYSTEM_SERVICE_GROUPS).toEqual([
      "control_plane",
      "execution_infra",
      "market_feeds",
      "engines_timers",
      "capabilities",
    ]);
    expect(SYSTEM_ENTITY_GROUPS).toEqual([
      "operations",
      "strategies",
      "research",
      "alerts",
      "portfolio",
    ]);
    expect(SYSTEM_STATUS_TONES).toEqual([
      "neutral",
      "info",
      "success",
      "warning",
      "destructive",
    ]);
  });

  it("accepts an overview with a service without a link and a record type without counts", () => {
    expect(SystemStatusOverviewInputSchema.safeParse({}).success).toBe(true);
    expect(
      SystemStatusOverviewInputSchema.safeParse({ extra: 1 }).success
    ).toBe(false);
    expect(SystemStatusOverviewOutputSchema.parse(overview)).toEqual(overview);
  });

  it("refuses a link that leaves the portal", () => {
    const withHref = (href: unknown): boolean =>
      SystemServiceItemSchema.safeParse({ ...service, href }).success;

    expect(withHref("/deployments?view=requests")).toBe(true);
    expect(withHref(null)).toBe(true);
    expect(withHref("https://evil.example/phish")).toBe(false);
    // A browser reads `//host` as another site.
    expect(withHref("//evil.example")).toBe(false);
    expect(withHref("")).toBe(false);
    // The record type link is never null: every record type has a page.
    expect(
      SystemEntityItemSchema.safeParse({ ...readEntity, href: null }).success
    ).toBe(false);
  });

  it("refuses the removed and the malformed fields", () => {
    expect(
      SystemServiceItemSchema.safeParse({
        ...service,
        lastCheckedAt: "2026-11-29T03:00:00.000Z",
      }).success
    ).toBe(false);
    expect(
      SystemEntityItemSchema.safeParse({ ...readEntity, total: -1 }).success
    ).toBe(false);
    // Every count is exact: the row limit flag and its total are gone.
    expect(
      SystemEntityItemSchema.safeParse({ ...readEntity, capped: false }).success
    ).toBe(false);
    expect(
      SystemStatusOverviewOutputSchema.safeParse({
        ...overview,
        overall: {
          ...overview.overall,
          entityTotals: { ...overview.overall.entityTotals, cappedTypes: 0 },
        },
      }).success
    ).toBe(false);
    // A six-digit year is not an ISO time of this contract.
    expect(
      SystemEntityItemSchema.safeParse({
        ...readEntity,
        updatedAt: "+010000-01-01T00:00:00.000Z",
      }).success
    ).toBe(false);
  });

  it("bounds the lists at 24 services and 16 record types", () => {
    const services = (count: number) =>
      Array.from({ length: count }, () => service);
    const entities = (count: number) =>
      Array.from({ length: count }, () => readEntity);

    expect(
      SystemStatusOverviewOutputSchema.safeParse({
        ...overview,
        entities: entities(16),
        services: services(24),
      }).success
    ).toBe(true);
    expect(
      SystemStatusOverviewOutputSchema.safeParse({
        ...overview,
        services: services(25),
      }).success
    ).toBe(false);
    expect(
      SystemStatusOverviewOutputSchema.safeParse({
        ...overview,
        entities: entities(17),
      }).success
    ).toBe(false);
  });
});
