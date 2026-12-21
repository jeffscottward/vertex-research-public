import { describe, expect, it } from "vitest";

import { appContract } from "./contract.ts";
import {
  COLLECTOR_BREADTH_BUDGET_MAX_MS,
  COLLECTOR_BREADTH_BUDGET_MIN_MS,
  COLLECTOR_JOB_STATUSES,
  COLLECTOR_JOB_TRIGGERS,
  COLLECTOR_KINDS,
  CollectorJobEnqueueInputSchema,
  CollectorJobEnqueueOutputSchema,
  CollectorJobsLatestInputSchema,
  CollectorJobsLatestOutputSchema,
} from "./contracts/collector-jobs.ts";

const sampleJob = {
  collector: "sector_rotation" as const,
  createdAt: "2026-12-21T05:00:00.000Z",
  error: null,
  finishedAt: null,
  id: "job-1",
  requestedBy: "operator@vertex.test",
  result: null,
  startedAt: null,
  status: "queued" as const,
  trigger: "operator" as const,
  updatedAt: "2026-12-21T05:00:00.000Z",
};

describe("collectorJobs contract", () => {
  it("registers enqueue (POST) and latest (GET) procedures on appContract", () => {
    expect(appContract.collectorJobs.enqueue["~orpc"].route).toMatchObject({
      method: "POST",
      operationId: "collectorJobs.enqueue",
      path: "/collector-jobs/enqueue",
    });
    expect(appContract.collectorJobs.latest["~orpc"].route).toMatchObject({
      method: "GET",
      operationId: "collectorJobs.latest",
      path: "/collector-jobs/latest",
    });
    expect(COLLECTOR_KINDS).toEqual([
      "sector_rotation",
      "sector_breadth",
      "flow",
    ]);
    expect(COLLECTOR_JOB_STATUSES).toEqual([
      "queued",
      "running",
      "succeeded",
      "failed",
    ]);
    expect(COLLECTOR_JOB_TRIGGERS).toEqual(["scheduled", "operator", "api"]);
  });

  it("validates strict discriminated enqueue inputs and rejects backfill/override flags", () => {
    expect(
      CollectorJobEnqueueInputSchema.parse({ collector: "sector_rotation" })
    ).toEqual({ collector: "sector_rotation" });
    expect(
      CollectorJobEnqueueInputSchema.parse({
        chainBreadth: true,
        collector: "sector_rotation",
      })
    ).toEqual({ chainBreadth: true, collector: "sector_rotation" });
    expect(
      CollectorJobEnqueueInputSchema.parse({
        budgetMs: COLLECTOR_BREADTH_BUDGET_MIN_MS,
        collector: "sector_breadth",
      })
    ).toEqual({
      budgetMs: COLLECTOR_BREADTH_BUDGET_MIN_MS,
      collector: "sector_breadth",
    });
    expect(CollectorJobEnqueueInputSchema.parse({ collector: "flow" })).toEqual(
      { collector: "flow" }
    );

    // Rejects unknown/abuse flags (seed, acceptMembershipChanges, out-of-range budgetMs)
    expect(
      CollectorJobEnqueueInputSchema.safeParse({
        collector: "flow",
        seed: true,
      }).success
    ).toBe(false);
    expect(
      CollectorJobEnqueueInputSchema.safeParse({
        acceptMembershipChanges: { revisionId: 1 },
        collector: "sector_breadth",
      }).success
    ).toBe(false);
    expect(
      CollectorJobEnqueueInputSchema.safeParse({
        budgetMs: COLLECTOR_BREADTH_BUDGET_MAX_MS + 1,
        collector: "sector_breadth",
      }).success
    ).toBe(false);
    expect(
      CollectorJobEnqueueInputSchema.safeParse({
        budgetMs: COLLECTOR_BREADTH_BUDGET_MIN_MS - 1,
        collector: "sector_breadth",
      }).success
    ).toBe(false);
  });

  it("validates enqueue and latest outputs and latest input bounds", () => {
    expect(
      CollectorJobEnqueueOutputSchema.parse({
        deduplicated: false,
        job: sampleJob,
      })
    ).toEqual({ deduplicated: false, job: sampleJob });

    expect(CollectorJobsLatestInputSchema.parse({})).toEqual({});
    expect(
      CollectorJobsLatestInputSchema.parse({
        collectors: ["sector_rotation", "sector_breadth"],
      })
    ).toEqual({ collectors: ["sector_rotation", "sector_breadth"] });
    expect(
      CollectorJobsLatestInputSchema.safeParse({ collectors: [] }).success
    ).toBe(false);

    expect(
      CollectorJobsLatestOutputSchema.parse({
        jobs: {
          flow: null,
          sector_breadth: null,
          sector_rotation: sampleJob,
        },
      }).jobs.sector_rotation?.id
    ).toBe("job-1");
  });
});
