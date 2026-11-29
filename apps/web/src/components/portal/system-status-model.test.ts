import type { SystemStatusOverviewOutput } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  CAPPED_NOTE_TEXT,
  ENTITY_GROUP_META,
  ENTITY_STATE_BADGE,
  entityTotalText,
  filterBucketCounts,
  filterEntities,
  filterServices,
  groupEntities,
  groupServices,
  isStatusStale,
  NOT_READ_TEXT,
  OVERALL_BADGE,
  SECTION_VIEW_LABELS,
  SERVICE_GROUP_META,
  SERVICE_STATE_BADGE,
  STATE_FILTER_LABELS,
  type SystemEntityItem,
  type SystemEntityState,
  type SystemServiceItem,
  type SystemServiceState,
  statusSummaryCards,
  visibleStatusItems,
} from "./system-status-model.ts";

const NOW = "2026-11-29T03:00:00.000Z";

const service = (
  id: string,
  state: SystemServiceState,
  overrides: Partial<SystemServiceItem> = {}
): SystemServiceItem => ({
  group: "control_plane",
  href: "/connections",
  id,
  metrics: [],
  name: `Service ${id}`,
  nextStep: "No action needed",
  reason: `Reason of ${id}`,
  since: NOW,
  state,
  subItems: [],
  ...overrides,
});

const entity = (
  id: string,
  state: SystemEntityState,
  overrides: Partial<SystemEntityItem> = {}
): SystemEntityItem => ({
  active: 1,
  attention: 0,
  breakdown: [],
  capped: false,
  failed: 0,
  group: "operations",
  href: "/agents",
  id,
  name: `Record type ${id}`,
  state,
  summary: `Summary of ${id}`,
  total: 1,
  updatedAt: NOW,
  ...overrides,
});

const SERVICES: readonly SystemServiceItem[] = [
  service("store", "operational"),
  service("feed", "degraded", {
    group: "market_feeds",
    subItems: [
      {
        detail: "HTTP 429 on gex collector",
        id: "issue-gex",
        name: "gex",
        since: NOW,
        state: "degraded",
      },
    ],
  }),
  service("stack", "outage", { group: "execution_infra" }),
  service("portfolio", "not_probed", { group: "market_feeds" }),
  service("engines", "idle", { group: "engines_timers" }),
  service("mail", "unconfigured", { group: "capabilities", href: null }),
];

const ENTITIES: readonly SystemEntityItem[] = [
  entity("tasks", "attention", {
    breakdown: [{ count: 1, label: "Needs review", tone: "warning" }],
  }),
  entity("runs", "failed", { group: "strategies" }),
  entity("strategies", "healthy", {
    breakdown: [{ count: 4, label: "Live candidate", tone: "success" }],
    group: "strategies",
  }),
  entity("papers", "unread", {
    active: null,
    attention: null,
    failed: null,
    group: "research",
    total: null,
  }),
  entity("drafts", "idle", { active: 0, group: "portfolio", total: 0 }),
  entity("alerts", "unconfigured", {
    active: null,
    attention: null,
    failed: null,
    group: "alerts",
    total: null,
  }),
];

const overviewOf = (
  entities: readonly SystemEntityItem[],
  entityTotals: Partial<
    SystemStatusOverviewOutput["overall"]["entityTotals"]
  > = {}
): SystemStatusOverviewOutput => ({
  checkedAt: NOW,
  entities: [...entities],
  overall: {
    counts: {
      degraded: 1,
      idle: 1,
      notProbed: 1,
      operational: 1,
      outage: 1,
      total: 6,
      unconfigured: 1,
    },
    entityTotals: {
      active: 3,
      attention: 1,
      cappedTypes: 0,
      failed: 2,
      totalRecords: 12,
      trackedTypes: entities.length,
      unreadTypes: 0,
      ...entityTotals,
    },
    headline: "1 service in outage: Service stack",
    state: "outage",
  },
  services: [...SERVICES],
});

const SAMPLE = overviewOf(ENTITIES, { unreadTypes: 1 });

describe("system-status-model", () => {
  it("names every state as the evidence allows", () => {
    expect(OVERALL_BADGE).toEqual({
      degraded: { label: "Degraded", tone: "warning" },
      operational: { label: "Probed services operational", tone: "success" },
      outage: { label: "Service outage", tone: "destructive" },
    });
    expect(
      Object.fromEntries(
        Object.entries(SERVICE_STATE_BADGE).map(([state, badge]) => [
          state,
          badge.label,
        ])
      )
    ).toEqual({
      degraded: "Degraded",
      idle: "Idle",
      not_probed: "Not probed",
      operational: "Operational",
      outage: "Outage",
      unconfigured: "Not configured",
    });
    expect(
      Object.fromEntries(
        Object.entries(ENTITY_STATE_BADGE).map(([state, badge]) => [
          state,
          badge.label,
        ])
      )
    ).toEqual({
      attention: "Needs review",
      failed: "Failures (24h)",
      healthy: "Active",
      idle: "Empty",
      unconfigured: "Not configured",
      unread: "Not read",
    });
    // Only a state with a confirmed good answer is green.
    expect(SERVICE_STATE_BADGE.not_probed.tone).toBe("neutral");
    expect(ENTITY_STATE_BADGE.unread.tone).toBe("warning");
    expect(STATE_FILTER_LABELS).toEqual({
      all: "All",
      healthy: "Operational or active",
      inactive: "Not probed or off",
      issues: "Needs attention",
    });
    expect(SECTION_VIEW_LABELS.entities).toBe("Records");
    expect(SERVICE_GROUP_META.control_plane.label).toBe(
      "Control plane & storage"
    );
    expect(ENTITY_GROUP_META.operations.label).toBe("Operations & approvals");
  });

  it("puts a service without a check with the idle and unconfigured ones", () => {
    const idsOf = (filter: "all" | "issues" | "healthy" | "inactive") =>
      filterServices(SERVICES, filter, "").map((item) => item.id);
    expect(idsOf("all")).toHaveLength(6);
    expect(idsOf("issues")).toEqual(["feed", "stack"]);
    expect(idsOf("healthy")).toEqual(["store"]);
    expect(idsOf("inactive")).toEqual(["portfolio", "engines", "mail"]);
  });

  it("searches service texts and sub-item texts without regard to case or outer spaces", () => {
    expect(filterServices(SERVICES, "all", "  429 ").map((s) => s.id)).toEqual([
      "feed",
    ]);
    expect(
      filterServices(SERVICES, "all", "REASON OF STACK").map((s) => s.id)
    ).toEqual(["stack"]);
    expect(filterServices(SERVICES, "healthy", "429")).toEqual([]);
    expect(filterServices(SERVICES, "all", "no-such-text")).toEqual([]);
  });

  it("counts a record type that was not read as needing attention", () => {
    const idsOf = (filter: "all" | "issues" | "healthy" | "inactive") =>
      filterEntities(ENTITIES, filter, "").map((item) => item.id);
    expect(idsOf("all")).toHaveLength(6);
    expect(idsOf("issues")).toEqual(["tasks", "runs", "papers"]);
    expect(idsOf("healthy")).toEqual(["strategies"]);
    expect(idsOf("inactive")).toEqual(["drafts", "alerts"]);
    expect(
      filterEntities(ENTITIES, "all", "live candidate").map((e) => e.id)
    ).toEqual(["strategies"]);
    expect(filterEntities(ENTITIES, "all", "no-such-text")).toEqual([]);
  });

  it("groups in canonical order and leaves empty groups out", () => {
    expect(
      groupServices(SERVICES).map((g) => [g.group, g.items.length])
    ).toEqual([
      ["control_plane", 1],
      ["execution_infra", 1],
      ["market_feeds", 2],
      ["engines_timers", 1],
      ["capabilities", 1],
    ]);
    expect(
      groupEntities(ENTITIES).map((g) => [g.group, g.items.length])
    ).toEqual([
      ["operations", 1],
      ["strategies", 2],
      ["research", 1],
      ["alerts", 1],
      ["portfolio", 1],
    ]);
    expect(groupServices([])).toEqual([]);
    expect(groupEntities([])).toEqual([]);
  });

  it("applies the section view to the visible rows", () => {
    const all = visibleStatusItems(SAMPLE, "all", "issues", "");
    expect(all.services).toHaveLength(2);
    expect(all.entities).toHaveLength(3);
    const services = visibleStatusItems(SAMPLE, "services", "issues", "");
    expect(services.services).toHaveLength(2);
    expect(services.entities).toEqual([]);
    const entities = visibleStatusItems(SAMPLE, "entities", "issues", "");
    expect(entities.services).toEqual([]);
    expect(entities.entities).toHaveLength(3);
  });

  it("counts each bucket as a click on it would show it", () => {
    expect(filterBucketCounts(SAMPLE, "all", "")).toEqual({
      all: 12,
      healthy: 2,
      inactive: 5,
      issues: 5,
    });
    // The section view and the query narrow the counters too.
    expect(filterBucketCounts(SAMPLE, "services", "")).toEqual({
      all: 6,
      healthy: 1,
      inactive: 3,
      issues: 2,
    });
    expect(filterBucketCounts(SAMPLE, "all", "429")).toEqual({
      all: 1,
      healthy: 0,
      inactive: 0,
      issues: 1,
    });
  });

  it("never prints a number for a total that was not read", () => {
    expect(entityTotalText(entity("a", "unread", { total: null }))).toBe(
      NOT_READ_TEXT
    );
    expect(entityTotalText(entity("b", "unconfigured", { total: null }))).toBe(
      "Not read"
    );
    expect(entityTotalText(entity("c", "idle", { total: 0 }))).toBe("0");
    expect(entityTotalText(entity("d", "healthy", { total: 42 }))).toBe("42");
    expect(
      entityTotalText(entity("e", "healthy", { capped: true, total: 100 }))
    ).toBe("100+");
    expect(CAPPED_NOTE_TEXT).toBe(
      "Latest rows only; older rows are not counted"
    );
  });

  it("writes the summary cards from the service counts and the read record types", () => {
    expect(statusSummaryCards(overviewOf(ENTITIES))).toEqual([
      {
        description: "1 not probed, 1 idle, 1 not configured",
        label: "Operational services",
        value: "1/6",
      },
      {
        description: "1 outage, 1 degraded",
        label: "Service problems",
        value: "2",
      },
      {
        description: "3 active in 6 record types",
        label: "Records",
        value: "12",
      },
      {
        description: "1 needing review, 2 failed in the last 24 hours",
        label: "Records needing review",
        value: "3",
      },
    ]);
  });

  it("marks record sums as lower bounds and names the types that were not read", () => {
    const cards = statusSummaryCards(
      overviewOf(ENTITIES, { cappedTypes: 1, unreadTypes: 2 })
    );
    expect(cards[2]).toEqual({
      description:
        "3+ active in 6 record types; 2 types not read; 1 type with latest rows only",
      label: "Records",
      value: "12+",
    });
    expect(cards[3]).toEqual({
      description:
        "1 needing review, 2 failed in the last 24 hours; 2 types not read; 1 type with latest rows only",
      label: "Records needing review",
      value: "3+",
    });
    expect(
      statusSummaryCards(overviewOf(ENTITIES, { unreadTypes: 1 }))[2]
    ).toMatchObject({
      description: "3 active in 6 record types; 1 type not read",
      value: "12",
    });
  });

  it("prints no record sum when no record type was read", () => {
    const unreadOnly = [
      entity("a", "unread", { total: null }),
      entity("b", "unconfigured", { total: null }),
    ];
    const cards = statusSummaryCards(
      overviewOf(unreadOnly, {
        active: 0,
        attention: 0,
        failed: 0,
        totalRecords: 0,
        unreadTypes: 1,
      })
    );
    expect(cards[2]).toEqual({
      description: "0 of 2 record types read; 1 type not read",
      label: "Records",
      value: "Not read",
    });
    expect(cards[3]).toEqual({
      description: "0 of 2 record types read; 1 type not read",
      label: "Records needing review",
      value: "Not read",
    });
    expect(
      statusSummaryCards(
        overviewOf([entity("only", "unconfigured", { total: null })])
      )[2]
    ).toMatchObject({
      description: "0 of 1 record type read",
      value: "Not read",
    });
  });

  it("calls the status stale after two refresh intervals and never without an interval", () => {
    const loadedAt = Date.parse(NOW);
    expect(isStatusStale(loadedAt, loadedAt, 60_000)).toBe(false);
    expect(isStatusStale(loadedAt, loadedAt + 120_000, 60_000)).toBe(false);
    expect(isStatusStale(loadedAt, loadedAt + 120_001, 60_000)).toBe(true);
    expect(isStatusStale(loadedAt, loadedAt + 86_400_000, 0)).toBe(false);
  });
});
