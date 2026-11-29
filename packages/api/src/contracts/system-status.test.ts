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

describe("system-status contract", () => {
  it("exposes GET /system-status/overview with strict schemas", () => {
    const meta = systemStatusContract.overview["~orpc"];
    expect(meta.route.method).toBe("GET");
    expect(meta.route.path).toBe("/system-status/overview");
    expect(meta.route.operationId).toBe("systemStatus.overview");
    expect(SYSTEM_STATUS_API_ERRORS.FORBIDDEN.status).toBe(403);
    expect(SYSTEM_STATUS_OVERALL_STATES).toEqual([
      "operational",
      "degraded",
      "outage",
    ]);
    expect(SYSTEM_SERVICE_STATES).toContain("unconfigured");
    expect(SYSTEM_SERVICE_GROUPS).toContain("execution_infra");
    expect(SYSTEM_ENTITY_STATES).toContain("attention");
    expect(SYSTEM_ENTITY_GROUPS).toContain("strategies");
    expect(SYSTEM_STATUS_TONES).toContain("destructive");
  });

  it("validates a complete overview payload and rejects malformed hrefs or extra keys", () => {
    expect(SystemStatusOverviewInputSchema.safeParse({}).success).toBe(true);
    expect(
      SystemStatusOverviewInputSchema.safeParse({ extra: 1 }).success
    ).toBe(false);

    const sample = {
      checkedAt: "2026-11-29T03:00:00.000Z",
      entities: [
        {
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
          summary: "2 running, 1 waiting for review",
          total: 3,
          updatedAt: "2026-11-29T02:58:00.000Z",
        },
      ],
      overall: {
        counts: {
          degraded: 0,
          idle: 0,
          operational: 1,
          outage: 0,
          total: 1,
          unconfigured: 0,
        },
        entityTotals: {
          active: 2,
          attention: 1,
          failed: 0,
          totalRecords: 3,
          trackedTypes: 1,
        },
        headline: "All 1 active service operational",
        state: "operational" as const,
      },
      services: [
        {
          group: "control_plane" as const,
          href: "/connections",
          id: "postgres-storage",
          lastCheckedAt: "2026-11-29T03:00:00.000Z",
          metrics: [{ label: "Probe latency", value: "4 ms" }],
          name: "PostgreSQL storage",
          nextStep: "No action needed",
          reason: "All configured repositories responded within 4 ms",
          since: "2026-11-29T03:00:00.000Z",
          state: "operational" as const,
          subItems: [
            {
              detail: "Queried 10 repositories with zero failures",
              id: "repo-probe",
              name: "Repository pool",
              since: "2026-11-29T03:00:00.000Z",
              state: "operational" as const,
            },
          ],
        },
      ],
    };

    expect(SystemStatusOverviewOutputSchema.parse(sample)).toEqual(sample);

    expect(
      SystemServiceItemSchema.safeParse({
        ...sample.services[0],
        href: "https://evil.example/phish",
      }).success
    ).toBe(false);

    expect(
      SystemEntityItemSchema.safeParse({
        ...sample.entities[0],
        total: -1,
      }).success
    ).toBe(false);
  });
});
