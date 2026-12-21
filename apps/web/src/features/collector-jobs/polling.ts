// What: Pure state helpers and oRPC gateway for background collector job polling in portal UI.
// Keeps polling scoped to operator-triggered runs, pauses when hidden, detects offline workers
// after 60 s queued, and degrades cleanly for read-only viewers and guests.
// Used by: apps/web/src/components/portal/collector-job-control.tsx.
// See: docs/vertex-rebuild/designs/vertex-arch-f8x9-p2-async-collectors/design.md.
import {
  type ApiClient,
  type CollectorJob,
  type CollectorJobEnqueueInput,
  type CollectorJobEnqueueOutput,
  type CollectorJobsLatestInput,
  type CollectorJobsLatestOutput,
  type CollectorKind,
  createApiClient,
} from "@darkfactory/api";

export const COLLECTOR_POLL_INTERVAL_MS = 3000;
export const COLLECTOR_QUEUED_OFFLINE_MS = 60_000;
export const COLLECTOR_MAX_TRANSIENT_ERRORS = 3;

export interface CollectorJobsGateway {
  readonly enqueue: (
    input: CollectorJobEnqueueInput
  ) => Promise<CollectorJobEnqueueOutput>;
  readonly latest: (
    input: CollectorJobsLatestInput
  ) => Promise<CollectorJobsLatestOutput>;
}

export const createCollectorJobsGateway = (
  client: ApiClient
): CollectorJobsGateway => ({
  enqueue: (input) => client.collectorJobs.enqueue(input),
  latest: (input) => client.collectorJobs.latest(input),
});

export const createBrowserCollectorJobsGateway = (): CollectorJobsGateway => {
  let gateway: CollectorJobsGateway | undefined;
  const current = (): CollectorJobsGateway => {
    gateway ??= createCollectorJobsGateway(
      createApiClient({ baseUrl: window.location.origin })
    );
    return gateway;
  };
  return Object.freeze({
    enqueue: (input: CollectorJobEnqueueInput) => current().enqueue(input),
    latest: (input: CollectorJobsLatestInput) => current().latest(input),
  });
};

export const isJobActive = (job: CollectorJob | null): boolean =>
  job !== null && (job.status === "queued" || job.status === "running");

export const isQueuedOffline = (
  job: CollectorJob | null,
  nowMs: number
): boolean => {
  if (job === null || job.status !== "queued") return false;
  const createdMs = Date.parse(job.createdAt);
  return (
    Number.isFinite(createdMs) &&
    nowMs - createdMs >= COLLECTOR_QUEUED_OFFLINE_MS
  );
};

export const isForbiddenCollectorError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  if ("status" in error && error.status === 403) return true;
  if ("code" in error && error.code === "FORBIDDEN") return true;
  return false;
};

export const describeCollectorError = (error: unknown): string => {
  if (error instanceof Error && error.message.trim() !== "") {
    return error.message;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim() !== ""
  ) {
    return error.message;
  }
  return "Background collector request failed.";
};

export type CollectorBadgeTone =
  | "destructive"
  | "info"
  | "neutral"
  | "success"
  | "warning";

export const collectorJobBadge = (
  job: CollectorJob | null,
  offline: boolean
): Readonly<{ label: string; tone: CollectorBadgeTone }> => {
  if (offline) return { label: "Worker offline", tone: "warning" };
  if (job === null) return { label: "No recent run", tone: "neutral" };
  if (job.status === "queued") return { label: "Queued", tone: "info" };
  if (job.status === "running") return { label: "Collecting", tone: "info" };
  if (job.status === "succeeded")
    return { label: "Collected", tone: "success" };
  return { label: "Failed", tone: "destructive" };
};

export const collectorJobSummary = (
  job: CollectorJob | null,
  offline: boolean
): string => {
  if (offline) return "Worker offline — job still queued after 60 s.";
  if (job === null) return "Background worker ready.";
  if (job.status === "queued") return "Queued for background worker…";
  if (job.status === "running") return "Background worker collecting…";
  if (job.status === "succeeded") {
    const stamp = (job.finishedAt ?? job.updatedAt).slice(11, 16);
    return `Last background run finished at ${stamp} UTC.`;
  }
  return job.error ?? "Background collector run failed.";
};

export const completedCollectorsBetween = (
  previous: Readonly<Record<CollectorKind, CollectorJob | null>>,
  next: Readonly<Record<CollectorKind, CollectorJob | null>>,
  tracked: readonly CollectorKind[]
): CollectorKind[] => {
  const completed: CollectorKind[] = [];
  for (const collector of tracked) {
    const prev = previous[collector];
    const curr = next[collector];
    if (
      curr !== null &&
      curr.status === "succeeded" &&
      (prev === null ||
        prev.id !== curr.id ||
        prev.status !== "succeeded" ||
        prev.finishedAt !== curr.finishedAt)
    ) {
      completed.push(collector);
    }
  }
  return completed;
};
