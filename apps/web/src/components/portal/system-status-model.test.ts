import type { SystemStatusOverviewOutput } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  ENTITY_GROUP_META,
  ENTITY_STATE_BADGE,
  OVERALL_BADGE,
  SECTION_VIEW_LABELS,
  SERVICE_GROUP_META,
  SERVICE_STATE_BADGE,
  STATE_FILTER_LABELS,
  filterBucketCounts,
  filterEntities,
  filterServices,
  groupEntities,
  groupServices,
} from "./system-status-model.ts";

const NOW = "2026-11-29T03:00:00.000Z";

const SAMPLE: SystemStatusOverviewOutput = {
  checkedAt: NOW,
  entities: [
    {
      active: 2,
      attention: 1,
      breakdown: [
        { count: 2, label: "Running", tone: "info" },
        { count: 1, label: "Needs review", tone: "warning" },
      ],
      failed: 0,
      group: "operations",
      href: "/agents",
      id: "agent-tasks",
      name: "Agent tasks",
      state: "attention",
      summary: "2 active, 1 needing review",
      total: 3,
      updatedAt: NOW,
    },
    {
      active: 4,
      attention: 0,
      breakdown: [{ count: 4, label: "Live candidate", tone: "success" }],
      failed: 0,
      group: "strategies",
      href: "/library",
      id: "strategies",
      name: "Strategies",
      state: "healthy",
      summary: "4 strategies tracked",
      total: 4,
      updatedAt: NOW,
    },
    {
      active: 0,
      attention: 0,
      breakdown: [],
      failed: 0,
      group: "portfolio",
      href: "/drafts",
      id: "golive-drafts",
      name: "Go-live order drafts",
      state: "idle",
      summary: "No drafts for today",
      total: 0,
      updatedAt: null,
    },
  ],
  overall: {
    counts: {
      degraded: 1,
      idle: 0,
      operational: 1,
      outage: 0,
      total: 3,
      unconfigured: 1,
    },
    entityTotals: {
      active: 6,
      attention: 1,
      failed: 0,
      totalRecords: 7,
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
      lastCheckedAt: NOW,
      metrics: [{ label: "Healthy repos", value: "9/9" }],
      name: "PostgreSQL & governed stores",
      nextStep: "No action needed",
      reason: "All 9 repositories answered in 4 ms",
      since: NOW,
      state: "operational",
      subItems: [],
    },
    {
      group: "market_feeds",
      href: "/connections",
      id: "feed-quantdata",
      lastCheckedAt: NOW,
      metrics: [{ label: "Issues", value: "1" }],
      name: "QuantData options & flow feed",
      nextStep: "Inspect /connections",
      reason: "Rate limit pacing active",
      since: NOW,
      state: "degraded",
      subItems: [
        {
          detail: "HTTP 429 on gex collector",
          id: "issue-gex",
          name: "gex",
          since: NOW,
          state: "degraded",
        },
      ],
    },
    {
      group: "execution_infra",
      href: "/deployments",
      id: "quantvps-stack",
      lastCheckedAt: NOW,
      metrics: [{ label: "Status", value: "Not configured" }],
      name: "QuantVPS execution stack",
      nextStep: "Set VERTEX_DEPLOY_STATUS_URL",
      reason: "Endpoint not configured",
      since: null,
      state: "unconfigured",
      subItems: [],
    },
  ],
};

describe("system-status-model", () => {
  it("exposes labels and badge maps for every state and group", () => {
    expect(OVERALL_BADGE.operational.tone).toBe("success");
    expect(SERVICE_STATE_BADGE.outage.tone).toBe("destructive");
    expect(ENTITY_STATE_BADGE.attention.tone).toBe("warning");
    expect(SERVICE_GROUP_META.control_plane.label).toBe(
      "Control plane & storage"
    );
    expect(ENTITY_GROUP_META.operations.label).toBe("Operations & approvals");
    expect(STATE_FILTER_LABELS.issues).toBe("Needs attention");
    expect(SECTION_VIEW_LABELS.services).toBe("Services");
  });

  it("filters services by state bucket and query including sub-items", () => {
    expect(filterServices(SAMPLE.services, "all", "")).toHaveLength(3);
    expect(
      filterServices(SAMPLE.services, "issues", "").map((s) => s.id)
    ).toEqual(["feed-quantdata"]);
    expect(
      filterServices(SAMPLE.services, "healthy", "").map((s) => s.id)
    ).toEqual(["postgres-storage"]);
    expect(
      filterServices(SAMPLE.services, "inactive", "").map((s) => s.id)
    ).toEqual(["quantvps-stack"]);
    expect(
      filterServices(SAMPLE.services, "all", "429").map((s) => s.id)
    ).toEqual(["feed-quantdata"]);
    expect(filterServices(SAMPLE.services, "all", "nonexistent")).toEqual([]);
  });

  it("filters entities by state bucket and query including breakdown labels", () => {
    expect(filterEntities(SAMPLE.entities, "all", "")).toHaveLength(3);
    expect(
      filterEntities(SAMPLE.entities, "issues", "").map((e) => e.id)
    ).toEqual(["agent-tasks"]);
    expect(
      filterEntities(SAMPLE.entities, "healthy", "").map((e) => e.id)
    ).toEqual(["strategies"]);
    expect(
      filterEntities(SAMPLE.entities, "inactive", "").map((e) => e.id)
    ).toEqual(["golive-drafts"]);
    expect(
      filterEntities(SAMPLE.entities, "all", "live candidate").map((e) => e.id)
    ).toEqual(["strategies"]);
    expect(filterEntities(SAMPLE.entities, "all", "missing")).toEqual([]);
  });

  it("groups services and entities in canonical order and counts filter buckets", () => {
    expect(groupServices(SAMPLE.services).map((g) => g.group)).toEqual([
      "control_plane",
      "execution_infra",
      "market_feeds",
    ]);
    expect(groupEntities(SAMPLE.entities).map((g) => g.group)).toEqual([
      "operations",
      "strategies",
      "portfolio",
    ]);
    expect(filterBucketCounts(SAMPLE)).toEqual({
      all: 6,
      healthy: 2,
      inactive: 2,
      issues: 2,
    });
  });
});
