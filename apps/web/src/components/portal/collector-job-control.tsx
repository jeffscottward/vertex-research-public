// What: Compact async collector status and "Collect now" control for /sector-rotation and /flow.
// Enqueues background jobs via collectorJobs.enqueue (<50 ms), polls collectorJobs.latest every
// 3 s only while an operator-triggered job is active, pauses when tab is hidden, stops after 60 s
// if queued with no worker, hides cleanly for guests (403), and hides enqueue for read-only viewers.
// Research only: no order path, no arming, no risk-gate mutations.
// Used by: sector-rotation-workspace.tsx, flow-workspace.tsx.
// See: docs/vertex-rebuild/designs/vertex-arch-f8x9-p2-async-collectors/design.md.
"use client";

import type { CollectorJob, CollectorKind } from "@darkfactory/api";
import { Button, StatusBadge } from "@darkfactory/ui";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  COLLECTOR_MAX_TRANSIENT_ERRORS,
  COLLECTOR_POLL_INTERVAL_MS,
  type CollectorJobsGateway,
  collectorJobBadge,
  collectorJobSummary,
  completedCollectorsBetween,
  createBrowserCollectorJobsGateway,
  describeCollectorError,
  isForbiddenCollectorError,
  isJobActive,
  isQueuedOffline,
} from "../../features/collector-jobs/polling.ts";

export interface CollectorJobControlProps {
  readonly chainBreadth?: boolean | undefined;
  readonly collector: CollectorKind;
  readonly gateway?: CollectorJobsGateway | undefined;
  readonly label?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly onCompleted: (collector: CollectorKind) => void;
  readonly pollIntervalMs?: number | undefined;
  readonly trackedCollectors: readonly CollectorKind[];
}

const EMPTY_JOBS: Readonly<Record<CollectorKind, CollectorJob | null>> =
  Object.freeze({
    flow: null,
    sector_breadth: null,
    sector_rotation: null,
  });

export const CollectorJobControl = ({
  chainBreadth,
  collector,
  gateway: supplied,
  label = "Collect now",
  now: suppliedNow,
  onCompleted,
  pollIntervalMs = COLLECTOR_POLL_INTERVAL_MS,
  trackedCollectors,
}: CollectorJobControlProps) => {
  const [gateway] = useState(
    () => supplied ?? createBrowserCollectorJobsGateway()
  );
  const nowFn = suppliedNow ?? Date.now;
  const [jobs, setJobs] =
    useState<Readonly<Record<CollectorKind, CollectorJob | null>>>(EMPTY_JOBS);
  const [hidden, setHidden] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [offline, setOffline] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const onCompletedRef = useRef(onCompleted);
  onCompletedRef.current = onCompleted;
  const transientErrorsRef = useRef(0);
  const trackedKey = trackedCollectors.join(",");

  const fetchLatest = useCallback(
    async (notifyCompletion: boolean) => {
      try {
        const response = await gateway.latest({
          collectors: [...trackedCollectors],
        });
        transientErrorsRef.current = 0;
        setErrorMessage(null);
        const nextJobs = response.jobs;
        if (notifyCompletion) {
          const finished = completedCollectorsBetween(
            jobsRef.current,
            nextJobs,
            trackedCollectors
          );
          for (const doneCollector of finished) {
            onCompletedRef.current(doneCollector);
          }
        }
        jobsRef.current = nextJobs;
        setJobs(nextJobs);
        if (notifyCompletion) {
          const anyActive = trackedCollectors.some((item) =>
            isJobActive(nextJobs[item])
          );
          const anyOffline = trackedCollectors.some((item) =>
            isQueuedOffline(nextJobs[item], nowFn())
          );
          if (anyOffline) {
            setOffline(true);
            setTracking(false);
          } else if (!anyActive) {
            setOffline(false);
            setTracking(false);
          }
        }
      } catch (error) {
        if (isForbiddenCollectorError(error)) {
          setHidden(true);
          setTracking(false);
          return;
        }
        if (!notifyCompletion) return;
        transientErrorsRef.current += 1;
        if (transientErrorsRef.current >= COLLECTOR_MAX_TRANSIENT_ERRORS) {
          setTracking(false);
          setErrorMessage(describeCollectorError(error));
        }
      }
    },
    [gateway, nowFn, trackedKey]
  );

  // Initial status fetch once on mount (never starts 3 s polling for routine background ticks).
  useEffect(() => {
    void fetchLatest(false);
  }, [fetchLatest]);

  // Poll every pollIntervalMs ONLY while tracking an operator-triggered run, paused when hidden.
  useEffect(() => {
    if (!tracking || hidden) return;
    let timer: number | undefined;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (!document.hidden) {
          void fetchLatest(true);
        }
        schedule();
      }, pollIntervalMs);
    };
    schedule();
    const onVisibility = () => {
      if (!document.hidden) void fetchLatest(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [fetchLatest, hidden, pollIntervalMs, tracking]);

  if (hidden) return null;

  const primaryJob = jobs[collector];
  const anyActive = trackedCollectors.some((item) => isJobActive(jobs[item]));
  const badge = collectorJobBadge(primaryJob, offline);
  const summary = errorMessage ?? collectorJobSummary(primaryJob, offline);

  const handleEnqueue = async () => {
    setSubmitting(true);
    setErrorMessage(null);
    setOffline(false);
    transientErrorsRef.current = 0;
    try {
      const input =
        collector === "sector_rotation"
          ? {
              ...(chainBreadth === undefined ? {} : { chainBreadth }),
              collector: "sector_rotation" as const,
            }
          : collector === "sector_breadth"
            ? { collector: "sector_breadth" as const }
            : { collector: "flow" as const };
      const outcome = await gateway.enqueue(input);
      const updated = { ...jobsRef.current, [collector]: outcome.job };
      jobsRef.current = updated;
      setJobs(updated);
      setTracking(true);
    } catch (error) {
      if (isForbiddenCollectorError(error)) {
        setReadOnly(true);
      } else {
        setErrorMessage(describeCollectorError(error));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/20 px-2.5 py-1.5 text-xs"
      data-collector-job-control={collector}
    >
      <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
      <span
        aria-live="polite"
        className="text-muted-foreground"
        role={errorMessage === null ? "status" : "alert"}
      >
        {summary}
      </span>
      {readOnly ? null : (
        <Button
          className="min-h-11 min-w-11"
          data-collector-enqueue={collector}
          disabled={submitting || (tracking && anyActive)}
          onClick={() => void handleEnqueue()}
          size="sm"
          variant="outline"
        >
          <RefreshCw aria-hidden="true" className="size-4" />
          {label}
        </Button>
      )}
    </div>
  );
};
