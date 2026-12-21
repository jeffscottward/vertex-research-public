// What: Request database admission per isolate: a cap, FIFO waiters, and leases that end at a maximum age.
// Used by: packages/db/src/server/client.ts#createRequestDatabase.
// See: docs/debugging.md#symptom--where-to-look (DATABASE_CAPACITY, request-database.slot-reclaimed);
// docs/vertex-rebuild/designs/vertex-web-request-slot-leak-cancel/plan.md (Design, Layer 2).

/** Concurrent request database clients per isolate. */
export const REQUEST_DATABASE_POOL_MAX_CONNECTIONS = 8;

/** How long a request waits for a released slot before RequestDatabaseCapacityError. */
export const REQUEST_DATABASE_CAPACITY_WAIT_MILLISECONDS = 2000;

/**
 * A request holds its slot at most this long: then it ends its own client (client.ts). Longer
 * than an order placement (two order-bridge calls of 160 s each plus 30 s,
 * `vertex-orders.ts#PLACEMENT_LEASE_MS` = 350 s). Batch collectors (`sectorRotation`,
 * `sectorBreadth`, `flow`) now run out-of-band in `vertex-collector-worker` via `collector_jobs`.
 */
export const REQUEST_DATABASE_SLOT_MAX_AGE_MILLISECONDS = 420_000;

/**
 * Another request takes a slot back when it is this old: its owner did not end it at the
 * maximum age, so the owner's request context has ended (its timers never run). In workerd a
 * request cannot end another request's socket; a context that ended takes its sockets with it.
 */
export const REQUEST_DATABASE_SLOT_RECLAIM_AFTER_MILLISECONDS =
  REQUEST_DATABASE_SLOT_MAX_AGE_MILLISECONDS + 10_000;

/**
 * Maximum time a queued hand-off lease may sit unadopted before another request reclaims it.
 * If workerd drops a cancelled waiter's request context before handOff() runs without firing
 * AbortSignal, its continuation never calls adoptRequestSlot(); reclaiming unadopted leases
 * after 1 s prevents 430 s slot leaks (TLA+ RequestSlotPool).
 */
export const REQUEST_DATABASE_SLOT_ADOPTION_MILLISECONDS = 1000;

// A waiter whose own wait timer is this late has a request context that ended: skip it.
const STALE_WAITER_MARGIN_MILLISECONDS = 1000;

/** One taken slot. */
export interface RequestSlotLease {
  readonly acquiredAt: number;
  adopted: boolean;
  released: boolean;
  readonly route: string;
}

/** What a reclaim reports: the route of the lease and how old it was. */
export type RequestSlotReclaim = Readonly<{
  route: string;
  ageSeconds: number;
}>;

export type AcquireRequestSlotOptions = Readonly<{
  /** URL path of the request (no query); reported when its lease is reclaimed. */
  route: string;
  /** Receives each reclaim this acquisition makes; runs in the acquiring request. Must not throw. */
  onReclaim: (reclaim: RequestSlotReclaim) => void;
  /** Optional request abort signal: aborted waiters leave the queue immediately and never receive a slot. */
  signal?: AbortSignal | undefined;
}>;

interface Waiter {
  /** Ends the wait without a slot (the request then answers DATABASE_CAPACITY). */
  readonly expire: () => void;
  readonly grant: (lease: RequestSlotLease) => void;
  readonly route: string;
  settled: boolean;
  readonly signal: AbortSignal | undefined;
  readonly since: number;
}

const leases = new Set<RequestSlotLease>();
const waiters: Waiter[] = [];

const takeSlot = (
  route: string,
  now: number,
  adopted: boolean
): RequestSlotLease => {
  const lease: RequestSlotLease = {
    acquiredAt: now,
    adopted,
    released: false,
    route,
  };
  leases.add(lease);
  return lease;
};

/**
 * Confirms that the waking request context is alive and taking ownership of a handed-off lease.
 * Returns false (releasing the lease if still active) if it was already reclaimed or aborted.
 */
export const adoptRequestSlot = (
  lease: RequestSlotLease,
  signal?: AbortSignal
): boolean => {
  if (lease.released) return false;
  if (signal?.aborted === true) {
    releaseRequestSlot(lease);
    return false;
  }
  lease.adopted = true;
  return true;
};

// A freed slot goes to the first live waiter whose request still runs; with none, it stays free.
const handOff = (now: number): void => {
  for (;;) {
    const next = waiters.shift();
    if (next === undefined) return;
    next.settled = true;
    const aborted = next.signal?.aborted === true;
    const late =
      now - next.since >
      REQUEST_DATABASE_CAPACITY_WAIT_MILLISECONDS +
        STALE_WAITER_MARGIN_MILLISECONDS;
    // Its signal aborted or its own timer did not run: in workerd its request context ended and
    // could never use the slot. Skip it instead of leaking a 430 s lease.
    if (aborted || late) {
      next.expire();
      continue;
    }
    // Handed-off leases start unadopted until the waking request confirms liveness via adoptRequestSlot.
    next.grant(takeSlot(next.route, now, false));
    return;
  }
};

/** Frees the slot once; a later call (for example a late close of a reclaimed lease) does nothing. */
export const releaseRequestSlot = (lease: RequestSlotLease): void => {
  if (lease.released) return;
  lease.released = true;
  leases.delete(lease);
  handOff(Date.now());
};

// Takes back every lease whose owner did not adopt it within REQUEST_DATABASE_SLOT_ADOPTION_MILLISECONDS
// or did not end an adopted lease within REQUEST_DATABASE_SLOT_RECLAIM_AFTER_MILLISECONDS.
const reclaimStale = (
  now: number,
  onReclaim: AcquireRequestSlotOptions["onReclaim"]
): void => {
  for (const lease of leases) {
    const age = now - lease.acquiredAt;
    const limit = lease.adopted
      ? REQUEST_DATABASE_SLOT_RECLAIM_AFTER_MILLISECONDS
      : REQUEST_DATABASE_SLOT_ADOPTION_MILLISECONDS;
    if (age < limit) continue;
    // `onReclaim` must not throw (client.ts reports through a guarded diagnostic sink).
    onReclaim({ ageSeconds: Math.floor(age / 1000), route: lease.route });
    releaseRequestSlot(lease);
  }
};

/**
 * Takes a slot, or waits FIFO for one up to REQUEST_DATABASE_CAPACITY_WAIT_MILLISECONDS.
 * Resolves the lease, or null when the wait ended without a slot (or the AbortSignal aborted).
 * Stale and unadopted leases are reclaimed first, and again when the wait ends.
 */
export const acquireRequestSlot = (
  options: AcquireRequestSlotOptions
): Promise<RequestSlotLease | null> => {
  const now = Date.now();
  reclaimStale(now, options.onReclaim);
  if (options.signal?.aborted === true) {
    return Promise.resolve(null);
  }
  // A free slot means no waiter: a release hands its slot straight to the first one.
  if (leases.size < REQUEST_DATABASE_POOL_MAX_CONNECTIONS) {
    return Promise.resolve(takeSlot(options.route, now, true));
  }
  // Executor form: the ES2023 lib has no Promise.withResolvers.
  return new Promise((resolve) => {
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", settleWithoutSlot);
    };
    const waiter: Waiter = {
      expire: () => {
        cleanup();
        resolve(null);
      },
      grant: (lease) => {
        // From another request this clearTimeout does nothing in workerd; `settled` covers it.
        cleanup();
        resolve(lease);
      },
      route: options.route,
      settled: false,
      signal: options.signal,
      since: now,
    };
    const settleWithoutSlot = () => {
      waiter.settled = true;
      cleanup();
      const index = waiters.indexOf(waiter);
      if (index !== -1) waiters.splice(index, 1);
      resolve(null);
    };
    const timer = setTimeout(() => {
      if (waiter.settled) return;
      // A lease may have passed the maximum or adoption age while this request waited.
      reclaimStale(Date.now(), options.onReclaim);
      if (waiter.settled) return;
      settleWithoutSlot();
    }, REQUEST_DATABASE_CAPACITY_WAIT_MILLISECONDS);
    options.signal?.addEventListener("abort", settleWithoutSlot, {
      once: true,
    });
    waiters.push(waiter);
  });
};

/** Test seam: forgets every lease and waiter of this isolate. */
export const resetRequestSlotsForTesting = (): void => {
  leases.clear();
  waiters.length = 0;
};
