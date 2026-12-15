import { vi } from "vitest";

/**
 * Unmounts mounted React roots and settles pending async operations after
 * removing `window`, matching Vitest's jsdom teardown boundary. Returns any
 * `unhandledRejection` reasons emitted while draining microtasks.
 */
export const settleAfterTeardown = async (
  unmount: () => Promise<void>,
  settlers: readonly (() => void)[]
): Promise<unknown[]> => {
  await unmount();
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", record);
  const page = window;
  vi.stubGlobal("window", undefined);
  try {
    for (const settle of settlers) settle();
    // Node reports an unhandled rejection after the microtask queue drains.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  } finally {
    // Restore only `window` so any file-level `fetch` stub stays active.
    vi.stubGlobal("window", page);
    process.off("unhandledRejection", record);
  }
  return unhandled;
};
