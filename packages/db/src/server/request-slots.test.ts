import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  acquireRequestSlot,
  adoptRequestSlot,
  REQUEST_DATABASE_POOL_MAX_CONNECTIONS,
  REQUEST_DATABASE_SLOT_ADOPTION_MILLISECONDS,
  REQUEST_DATABASE_SLOT_RECLAIM_AFTER_MILLISECONDS,
  type RequestSlotLease,
  releaseRequestSlot,
  resetRequestSlotsForTesting,
} from "./request-slots.ts";

const acquire = (route: string, onReclaim = vi.fn()) =>
  acquireRequestSlot({ onReclaim, route });

describe("request slots", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    resetRequestSlotsForTesting();
  });

  afterEach(() => {
    resetRequestSlotsForTesting();
    vi.useRealTimers();
  });

  it("reclaims slots that their owners did not end (their request contexts ended)", async () => {
    const leases = await Promise.all(
      Array.from(
        { length: REQUEST_DATABASE_POOL_MAX_CONNECTIONS },
        (_, index) => acquire(`/route-${index}`)
      )
    );
    await vi.advanceTimersByTimeAsync(
      REQUEST_DATABASE_SLOT_RECLAIM_AFTER_MILLISECONDS
    );
    const onReclaim = vi.fn();
    const lease = await acquire("/fresh", onReclaim);
    expect(lease).toMatchObject({ released: false, route: "/fresh" });
    expect(onReclaim).toHaveBeenCalledTimes(
      REQUEST_DATABASE_POOL_MAX_CONNECTIONS
    );
    expect(leases.every((stale) => stale?.released === true)).toBe(true);
    return expect(onReclaim).toHaveBeenCalledWith({
      ageSeconds: REQUEST_DATABASE_SLOT_RECLAIM_AFTER_MILLISECONDS / 1000,
      route: "/route-0",
    });
  });

  it("releases a slot once, and the reset seam forgets every slot", async () => {
    const leases = (await Promise.all(
      Array.from({ length: REQUEST_DATABASE_POOL_MAX_CONNECTIONS }, () =>
        acquire("/held")
      )
    )) as RequestSlotLease[];
    const first = leases[0] as RequestSlotLease;
    releaseRequestSlot(first);
    releaseRequestSlot(first);
    // One release frees one slot: the next request gets it, the one after that waits.
    await expect(acquire("/next")).resolves.toMatchObject({ route: "/next" });
    const waiting = acquire("/waits");
    // The seam also forgets the waiter: its own timer still ends its wait with null.
    resetRequestSlotsForTesting();
    await vi.advanceTimersByTimeAsync(2000);
    await expect(waiting).resolves.toBeNull();
    return expect(acquire("/after-reset")).resolves.toMatchObject({
      route: "/after-reset",
    });
  });

  it("evicts aborted waiters immediately and skips aborted signals during handOff (TLA+ NoLeakedSlotToCancelledWaiter)", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      acquireRequestSlot({
        onReclaim: vi.fn(),
        route: "/already-aborted",
        signal: preAborted.signal,
      })
    ).resolves.toBeNull();

    // Saturate the pool.
    const active = (await Promise.all(
      Array.from(
        { length: REQUEST_DATABASE_POOL_MAX_CONNECTIONS },
        (_, index) => acquire(`/active-${index}`)
      )
    )) as RequestSlotLease[];

    // Queue a waiter that aborts via AbortSignal, plus a live waiter behind it.
    const cancelledCtrl = new AbortController();
    const cancelledWaiter = acquireRequestSlot({
      onReclaim: vi.fn(),
      route: "/cancelled-waiter",
      signal: cancelledCtrl.signal,
    });
    const liveWaiter = acquire("/live-waiter");

    cancelledCtrl.abort();
    await expect(cancelledWaiter).resolves.toBeNull();

    // Releasing one active slot hands off directly to the live waiter, never the cancelled one.
    releaseRequestSlot(active[0] as RequestSlotLease);
    const liveLease = (await liveWaiter) as RequestSlotLease;
    expect(liveLease.route).toBe("/live-waiter");
    expect(liveLease.adopted).toBe(false);
    expect(adoptRequestSlot(liveLease)).toBe(true);
    expect(liveLease.adopted).toBe(true);

    // Also test a silent-abort signal (aborted becomes true without firing an event) skipped in handOff().
    let silentAborted = false;
    const silentSignal = {
      get aborted() {
        return silentAborted;
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as AbortSignal;
    const silentWaiter = acquireRequestSlot({
      onReclaim: vi.fn(),
      route: "/silent-aborted",
      signal: silentSignal,
    });
    const afterSilent = acquire("/after-silent");
    silentAborted = true;
    releaseRequestSlot(active[1] as RequestSlotLease);
    await expect(silentWaiter).resolves.toBeNull();
    const afterLease = (await afterSilent) as RequestSlotLease;
    expect(afterLease.route).toBe("/after-silent");
    // Adopting with an aborted signal releases the slot and returns false.
    expect(adoptRequestSlot(afterLease, preAborted.signal)).toBe(false);
    expect(afterLease.released).toBe(true);
    // Adopting an already-released lease returns false.
    expect(adoptRequestSlot(afterLease)).toBe(false);
  });

  it("reclaims unadopted handed-off slots after 1s instead of leaking for 430s (TLA+ PoolNotExhaustedByLeaks)", async () => {
    const active = (await Promise.all(
      Array.from(
        { length: REQUEST_DATABASE_POOL_MAX_CONNECTIONS },
        (_, index) => acquire(`/active-${index}`)
      )
    )) as RequestSlotLease[];

    // Queue N waiters whose workerd contexts silently die (no AbortSignal fired, never call adoptRequestSlot).
    const deadWaiters = Array.from(
      { length: REQUEST_DATABASE_POOL_MAX_CONNECTIONS },
      (_, index) => acquire(`/dead-waiter-${index}`)
    );

    // Release all active slots: handOff grants unadopted leases to the dead waiters.
    for (const lease of active) releaseRequestSlot(lease);
    const leaked = (await Promise.all(deadWaiters)) as RequestSlotLease[];
    expect(leaked.every((lease) => lease.adopted === false)).toBe(true);

    // After only 1s (REQUEST_DATABASE_SLOT_ADOPTION_MILLISECONDS), all unadopted leases are reclaimed.
    await vi.advanceTimersByTimeAsync(
      REQUEST_DATABASE_SLOT_ADOPTION_MILLISECONDS
    );
    const onReclaim = vi.fn();
    const fresh = await acquire("/fresh-after-dead-waiters", onReclaim);
    expect(fresh).toMatchObject({
      adopted: true,
      released: false,
      route: "/fresh-after-dead-waiters",
    });
    expect(onReclaim).toHaveBeenCalledTimes(
      REQUEST_DATABASE_POOL_MAX_CONNECTIONS
    );
    expect(leaked.every((lease) => lease.released === true)).toBe(true);
  });
});
